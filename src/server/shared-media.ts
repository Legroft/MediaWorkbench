import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { fileVersionSchema, projectAssetSchema, sharedAssetSchema } from "../shared/project";
import type { Asset, SharedAsset, WorkspaceView } from "../shared/project";
import { RequestError } from "./workspaces";
import type { Workspace } from "./workspaces";

const defaultDirectory = fileURLToPath(new URL("../../.workbench-shared/", import.meta.url));
const entrySchema = z.strictObject({
  asset: sharedAssetSchema, sourcePath: z.string().refine(isAbsolute), sha256: fileVersionSchema, unlisted: z.boolean().optional(),
});
type CatalogEntry = z.infer<typeof entrySchema>;
const idSchema = sharedAssetSchema.shape.sharedId;
const pathKey = (path: string) => process.platform === "win32" ? path.toLowerCase() : path;

/** 共享库只保存登记信息，所有工程通过相同的入口读取原件。 */
export class SharedMedia {
  private writes: Promise<unknown> = Promise.resolve();
  private readonly fingerprints = new Map<string, { signature: string; sha256: Promise<string> }>();

  constructor(private readonly directory = defaultDirectory) {}

  async list(): Promise<SharedAsset[]> {
    await mkdir(this.directory, { recursive: true });
    const ids = (await readdir(this.directory)).filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -5)).filter((id) => idSchema.safeParse(id).success);
    const assets = await Promise.all(ids.map((id) => this.get(id).catch((error) => {
      if (error instanceof RequestError && error.status === 404) return undefined;
      throw error;
    })));
    return assets.filter((asset) => asset !== undefined).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  }

  async get(id: string): Promise<SharedAsset> {
    return (await this.listedEntry(id)).asset;
  }

  async mediaPath(id: string, fromCatalog = false): Promise<string> {
    const entry = await (fromCatalog ? this.listedEntry(id) : this.readEntry(id));
    return this.verifyOriginal(entry);
  }

  publish(workspace: Workspace, asset: Asset): Promise<SharedAsset> {
    return this.write(async () => {
      if ("sharedId" in asset) return this.relist(await this.readEntry(asset.sharedId));
      const sourcePath = await workspace.mediaPath(asset);
      const sha256 = await this.fingerprint(sourcePath, asset.name);
      const id = createHash("sha256").update(JSON.stringify([pathKey(sourcePath), sha256])).digest("hex");
      try { return await this.relist(await this.readEntry(id)); }
      catch (error) { if (!(error instanceof RequestError && error.status === 404)) throw error; }
      const { path: _originalProjectPath, ...metadata } = asset;
      const linked = { ...metadata, id, sharedId: id };
      await this.saveEntry(id, { asset: linked, sourcePath, sha256 });
      return linked;
    });
  }

  /** 从共享区撤下登记，已引用的工程和版本仍用原 ID 解析原件。 */
  unlist(id: string): Promise<void> {
    return this.write(async () => {
      const entry = await this.readEntry(id);
      if (!entry.unlisted) await this.saveEntry(id, { ...entry, unlisted: true });
    });
  }

  addToProject(workspace: Workspace, id: string): Promise<{ workspace: WorkspaceView; assetId: string }> {
    return this.write(async () => {
      const entry = await this.listedEntry(id);
      const source = await this.verifyOriginal(entry);
      let assetId: string = randomUUID();
      const view = await workspace.update((document) => {
        const existing = document.assets.find((asset) => "sharedId" in asset ? asset.sharedId === id
          : pathKey(resolve(workspace.path, asset.path)) === pathKey(source));
        if (existing) {
          assetId = existing.id;
          return;
        }
        const archived = document.archivedSharedAssets?.find((asset) => asset.sharedId === id);
        if (archived) {
          assetId = archived.id;
          document.archivedSharedAssets = document.archivedSharedAssets!.filter((asset) => asset.id !== assetId);
        }
        document.assets.push(archived ?? { ...entry.asset, id: assetId });
      });
      return { workspace: view, assetId };
    });
  }

  private write<T>(action: () => Promise<T>): Promise<T> {
    const pending = this.writes.then(action);
    this.writes = pending.catch(() => {});
    return pending;
  }

  private async listedEntry(id: string): Promise<CatalogEntry> {
    const entry = await this.readEntry(id);
    if (entry.unlisted) throw new RequestError("该素材已移出共享库", 404);
    return entry;
  }

  private async relist(entry: CatalogEntry): Promise<SharedAsset> {
    if (entry.unlisted) await this.saveEntry(entry.asset.id, { ...entry, unlisted: undefined });
    return entry.asset;
  }

  private async readEntry(id: string): Promise<CatalogEntry> {
    if (!idSchema.safeParse(id).success) throw new RequestError("找不到共享素材", 404);
    let value: unknown;
    try {
      value = JSON.parse(await readFile(join(this.directory, `${id}.json`), "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new RequestError("找不到共享素材", 404);
      throw error;
    }
    const parsed = entrySchema.safeParse(value);
    if (parsed.success) {
      if (parsed.data.asset.id !== id || parsed.data.asset.sharedId !== id) throw new RequestError("共享素材登记信息不一致", 409);
      return parsed.data;
    }
    // 旧条目直接读取现有文件。下一次更新登记时才写入新结构，避免只读请求覆写撤下操作。
    const { path, ...asset } = projectAssetSchema.parse(value);
    const sourcePath = await this.originalPath(join(this.directory, basename(path)), asset.name);
    return { asset: { ...asset, id, sharedId: id }, sourcePath, sha256: await this.fingerprint(sourcePath, asset.name) };
  }

  private async saveEntry(id: string, entry: CatalogEntry): Promise<void> {
    const temp = join(this.directory, `publish-${randomUUID()}.tmp`);
    await mkdir(this.directory, { recursive: true });
    try {
      await writeFile(temp, JSON.stringify(entry, null, 2) + "\n", { flag: "wx" });
      await rename(temp, join(this.directory, `${id}.json`));
    } finally {
      await rm(temp, { force: true });
    }
  }

  private async verifyOriginal(entry: CatalogEntry): Promise<string> {
    const name = entry.asset.name;
    const source = await this.originalPath(entry.sourcePath, name);
    if (await this.fingerprint(source, name) !== entry.sha256) {
      throw new RequestError(`共享素材「${name}」的原件内容已变化，请恢复原件或重新登记`, 409);
    }
    return source;
  }

  private async originalPath(path: string, name: string): Promise<string> {
    try { return await realpath(path); }
    catch { throw new RequestError(`共享素材「${name}」的原件无法访问，请检查原路径`, 404); }
  }

  /** 首次登记计算指纹，读取时只在文件属性变化后重新校验。 */
  private async fingerprint(source: string, name: string): Promise<string> {
    try {
      const info = await stat(source, { bigint: true });
      if (!info.isFile()) throw new Error("共享源需要是文件");
      const signature = [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
      const cached = this.fingerprints.get(source);
      if (cached?.signature === signature) return await cached.sha256;
      const entry = { signature, sha256: this.hashFile(source) };
      this.fingerprints.set(source, entry);
      try { return await entry.sha256; }
      catch (error) {
        if (this.fingerprints.get(source) === entry) this.fingerprints.delete(source);
        throw error;
      }
    } catch {
      throw new RequestError(`共享素材「${name}」的原件无法访问，请检查原路径`, 404);
    }
  }

  private async hashFile(source: string): Promise<string> {
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(source)) hash.update(chunk);
    return hash.digest("hex");
  }
}
