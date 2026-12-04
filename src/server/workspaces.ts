import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_STORYBOARD_TRACK, PROJECT_FILE, PROJECT_FORMAT, TrackKind, applyOperations, compositionAssetIds, documentSchema, transitionKey, validateComposition,
} from "../shared/project";
import type { Asset, EditRequest, ProjectDocument, Timeline, WorkspaceView } from "../shared/project";
import { migrateProject } from "./project-migration";

export const CACHE_DIR = fileURLToPath(new URL("../../.workbench-cache/", import.meta.url));
const RECENT_FILE = join(CACHE_DIR, "workspaces.json");
const MEDIA_DIR = "media";
const OUTPUT_DIR = "exports";
const BATCH_CHANGE_COUNT = 3;
type ResolveShared = (id: string) => Promise<string>;

function changedItems<T extends { id: string }>(before: T[], after: T[]): number {
  const left = new Map(before.map((item) => [item.id, JSON.stringify(item)]));
  const right = new Map(after.map((item) => [item.id, JSON.stringify(item)]));
  return [...new Set([...left.keys(), ...right.keys()])].filter((id) => left.get(id) !== right.get(id)).length;
}

const transitionItems = (timeline: Timeline) => (timeline.transitions ?? []).map(({ clipIds, kind, range }) =>
  ({ id: transitionKey(...clipIds), kind, range }));

export class RequestError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

async function readJson(path: string): Promise<unknown | null> {
  try {
    return JSON.parse((await readFile(path, "utf8")).replace(/^\uFEFF/, ""));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

const serialize = (data: unknown): string => JSON.stringify(data, null, 2) + "\n";
const fileVersion = (text: string): string => createHash("sha256").update(text).digest("hex");

async function replaceJson(path: string, content: string, beforeReplace?: () => Promise<void>): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { flag: "wx" });
    await beforeReplace?.();
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

function newDocument(path: string): ProjectDocument {
  return {
    format: PROJECT_FORMAT, revision: 0, assets: [], versions: [],
    composition: {
      title: basename(path) || "未命名工程", brief: "", people: [], shots: [],
      timeline: {
        tracks: [
          { ...DEFAULT_STORYBOARD_TRACK },
          { id: "video-1", kind: TrackKind.Video, name: "V1", muted: false, disabled: false, locked: false },
          { id: "audio-1", kind: TrackKind.Audio, name: "A1", muted: false, disabled: false, locked: false },
          { id: "captions-1", kind: TrackKind.Captions, name: "字幕", muted: false, disabled: false, locked: false },
        ],
        clips: [],
      },
    },
    settings: {
      comfyUrl: "http://127.0.0.1:8188",
      workflows: {
        person: { graph: "", bindings: [] },
        frame: { graph: "", bindings: [] },
        video: { graph: "", bindings: [] },
      },
    },
  };
}

export function appendVersion(document: ProjectDocument, name: string): void {
  document.versions.unshift({
    id: randomUUID(), name, at: new Date().toISOString(), composition: structuredClone(document.composition),
  });
}

/** 本地工程文件是唯一数据源，HTTP 写入按工程排队并检查调用方读取的文件版本。 */
export class Workspace {
  private writes: Promise<unknown> = Promise.resolve();

  constructor(readonly id: string, readonly path: string, private readonly resolveShared: ResolveShared) {}

  private get manifestPath(): string {
    return join(this.path, PROJECT_FILE);
  }

  async read(): Promise<ProjectDocument> {
    return (await this.readSnapshot()).document;
  }

  async view(): Promise<WorkspaceView> {
    const { document, version } = await this.readSnapshot();
    return this.toView(document, version);
  }

  private async readSnapshot(): Promise<{ document: ProjectDocument; version: string }> {
    const content = await readFile(this.manifestPath, "utf8");
    let data: unknown;
    try {
      data = JSON.parse(content.replace(/^\uFEFF/, ""));
    } catch {
      throw new RequestError("工程文件不是有效的 JSON，请修复后重试");
    }
    const document = documentSchema.parse(data);
    validateComposition(document.composition, document.assets);
    return { document, version: fileVersion(content) };
  }

  private toView(document: ProjectDocument, version: string): WorkspaceView {
    const { revision, composition, assets, versions, settings } = document;
    return {
      id: this.id, path: this.path, revision, fileVersion: version, composition, assets, settings,
      versions: versions.map(({ id, name, at }) => ({ id, name, at })),
    };
  }

  update(mutate: (draft: ProjectDocument) => void, expectedVersion?: string): Promise<WorkspaceView> {
    const write = this.writes.then(async () => {
      const { document: draft, version } = await this.readSnapshot();
      const ensureVersion = (latest: string, expected: string) => {
        if (latest !== expected) throw new RequestError("工程文件已更新，请基于最新版本重试", 409);
      };
      if (expectedVersion) ensureVersion(version, expectedVersion);
      const before = serialize(draft);
      mutate(draft);
      if (draft.archivedSharedAssets?.length) {
        // 历史版本和撤销只保存剪辑。恢复引用时按原 ID 把对应素材带回工程素材库。
        const referenced = compositionAssetIds(draft.composition);
        const restored = draft.archivedSharedAssets.filter(({ id }) => referenced.has(id));
        if (restored.length) {
          draft.assets.push(...restored);
          draft.archivedSharedAssets = draft.archivedSharedAssets.filter(({ id }) => !referenced.has(id));
        }
      }
      const content = serialize(draft);
      if (before === content) return this.toView(draft, version);
      validateComposition(draft.composition, draft.assets);
      await replaceJson(this.manifestPath, content, async () => {
        ensureVersion(fileVersion(await readFile(this.manifestPath, "utf8")), version);
      });
      return this.toView(draft, fileVersion(content));
    });
    this.writes = write.catch(() => {});
    return write;
  }

  /** 从当前工程素材库移除共享引用，保留历史版本恢复时所需的 ID。 */
  removeSharedReference(id: string, expectedVersion: string): Promise<WorkspaceView> {
    return this.update((draft) => {
      const asset = draft.assets.find((item) => item.id === id);
      if (!asset) throw new RequestError("找不到素材", 404);
      if (!("sharedId" in asset)) throw new RequestError("请选择工程中的共享素材");
      if (compositionAssetIds(draft.composition).has(id)) {
        throw new RequestError("请先解除时间线或角色设定中的素材引用", 409);
      }
      draft.assets = draft.assets.filter((item) => item.id !== id);
      (draft.archivedSharedAssets ??= []).push(asset);
      draft.revision += 1;
    }, expectedVersion);
  }

  apply({ fileVersion: expected, operations, checkpoint }: EditRequest): Promise<WorkspaceView> {
    return this.update((draft) => {
      const before = draft.composition;
      const after = applyOperations(before, operations);
      if (JSON.stringify(before) === JSON.stringify(after)) return;
      const changes = [
        Number(before.title !== after.title || before.brief !== after.brief),
        changedItems(before.people, after.people),
        changedItems(before.shots, after.shots),
        changedItems(before.timeline.tracks, after.timeline.tracks) + changedItems(before.timeline.clips, after.timeline.clips) +
          changedItems(transitionItems(before.timeline), transitionItems(after.timeline)),
      ];
      if (checkpoint || changes.filter(Boolean).length > 1 || changes.reduce((a, b) => a + b, 0) >= BATCH_CHANGE_COUNT) {
        appendVersion(draft, checkpoint ?? "批量编辑前");
      }
      draft.composition = after;
      draft.revision += 1;
    }, expected);
  }

  /** 工程仅引用目录内的素材和成片，迁移整个目录即可重新打开。 */
  async mediaPath(asset: Asset): Promise<string> {
    return "sharedId" in asset ? this.resolveShared(asset.sharedId) : this.containedFile(asset.path);
  }

  async containedFile(path: string): Promise<string> {
    const absolute = await realpath(resolve(this.path, path));
    this.assertContained(absolute);
    return absolute;
  }

  private assertContained(path: string): void {
    const location = relative(this.path, path);
    if (!location || location.startsWith("..") || isAbsolute(location)) throw new RequestError("文件必须位于当前工程内");
  }

  async mediaDirectory(): Promise<string> {
    return this.outputDirectory(MEDIA_DIR);
  }

  async exportDirectory(): Promise<string> {
    return this.outputDirectory(OUTPUT_DIR);
  }

  private async outputDirectory(name: string): Promise<string> {
    const path = join(this.path, name);
    await mkdir(path, { recursive: true });
    const directory = await realpath(path);
    this.assertContained(directory);
    return directory;
  }
}

export class WorkspaceStore {
  private readonly openItems = new Map<string, Promise<Workspace>>();
  private recentWrites: Promise<unknown> = Promise.resolve();

  constructor(private readonly resolveShared: ResolveShared) {}

  async open(input: string, create: boolean): Promise<Workspace> {
    if (!isAbsolute(input)) throw new RequestError("请选择本机的绝对目录");
    const requested = resolve(input);
    if (create) await mkdir(requested, { recursive: true });
    const path = await realpath(requested);
    if (!(await stat(path)).isDirectory()) throw new RequestError("请选择目录");
    const key = process.platform === "win32" ? path.toLowerCase() : path;
    const id = createHash("sha256").update(key).digest("hex").slice(0, 24);
    let pending = this.openItems.get(id);
    if (!pending) {
      pending = this.load(id, path, create);
      this.openItems.set(id, pending);
      pending.catch(() => this.openItems.delete(id));
    }
    const workspace = await pending;
    await this.remember(path);
    return workspace;
  }

  async get(id: string): Promise<Workspace> {
    const workspace = this.openItems.get(id);
    if (!workspace) throw new RequestError("请先打开本地工程", 404);
    return workspace;
  }

  async recent(): Promise<string[]> {
    return (await readJson(RECENT_FILE) ?? []) as string[];
  }

  private async load(id: string, path: string, create: boolean): Promise<Workspace> {
    const file = join(path, PROJECT_FILE);
    const saved = await readJson(file);
    if (saved !== null) {
      // 老工程在首次打开时投影到当前文件结构，保留素材、分镜和历史版本。
      const { document, migrated } = migrateProject(saved);
      validateComposition(document.composition, document.assets);
      if (migrated) document.versions.forEach(({ composition }) => validateComposition(composition, document.assets));
      const legacyFields = Object.entries(saved as Record<string, unknown>).filter(([key]) => !Object.hasOwn(document, key));
      if (migrated || legacyFields.length) {
        await replaceJson(file, serialize(document), async () => {
          if (JSON.stringify(await readJson(file)) !== JSON.stringify(saved)) {
            throw new RequestError("工程文件已更新，请重新打开", 409);
          }
          if (legacyFields.some(([, value]) => Array.isArray(value) ? value.length > 0 : value !== null)) {
            const backup = join(path, `media-workbench.pre-migration-${randomUUID()}.json`);
            await writeFile(backup, serialize(saved), { flag: "wx" });
          }
        });
      }
      return new Workspace(id, path, this.resolveShared);
    }
    if (!create) throw new RequestError("此目录没有工程，请使用「新建工程」", 404);
    const document = newDocument(path);
    await writeFile(file, serialize(document), { flag: "wx" });
    return new Workspace(id, path, this.resolveShared);
  }

  private remember(path: string): Promise<unknown> {
    const write = this.recentWrites.then(async () => {
      await mkdir(CACHE_DIR, { recursive: true });
      const paths = await this.recent();
      await replaceJson(RECENT_FILE, serialize([path, ...paths.filter((item) => item !== path)].slice(0, 12)));
    });
    this.recentWrites = write.catch(() => {});
    return write;
  }
}
