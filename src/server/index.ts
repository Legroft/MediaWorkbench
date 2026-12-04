import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import type { ErrorRequestHandler } from "express";
import multer from "multer";
import { z } from "zod";
import { exportOptionsSchema } from "../shared/export";
import { documentSchema, editRequestSchema, fileVersionSchema, generationRequestSchema, generationSchema, settingsSchema, workbenchSettingsChangeSchema } from "../shared/project";
import { generate, testComfy, validateSettings } from "./comfy";
import { pickProjectFolder } from "./folder-picker";
import { exportTimeline, importMedia, mediaPreview } from "./media";
import { SharedMedia } from "./shared-media";
import { appendVersion, CACHE_DIR, RequestError, WorkspaceStore } from "./workspaces";
import type { WorkspaceView } from "../shared/project";

type JobKind = "comfy" | "export";
type JobState = "running" | "completed" | "failed";
type JobResult = WorkspaceView | { file: string };
interface Job {
  id: string;
  workspaceId: string;
  kind: JobKind;
  status: JobState;
  result?: JobResult;
  error?: string;
}

const ports = [...new Set(z.array(z.coerce.number().int().min(1).max(65535)).parse([
  process.env.WORKBENCH_PORT || "4381",
  ...(process.env.WORKBENCH_PORT_ALIASES ?? "").split(",").map((value) => value.trim()).filter(Boolean),
]))];
const dist = fileURLToPath(new URL("../../dist/", import.meta.url));
const uploads = join(CACHE_DIR, "uploads");
const app = express();
const sharedMedia = new SharedMedia(process.env.WORKBENCH_SHARED_MEDIA);
const workspaces = new WorkspaceStore((id) => sharedMedia.mediaPath(id));
const jobs = new Map<string, Job>();
await mkdir(uploads, { recursive: true });

const hosts = new Set(ports.flatMap((port) => [`127.0.0.1:${port}`, `localhost:${port}`]));
app.disable("x-powered-by");
app.use((request, response, next) => {
  const host = request.get("host") ?? "";
  const origin = request.get("origin");
  if (!hosts.has(host) || (origin && origin !== `http://${host}`) ||
      request.get("sec-fetch-site") === "cross-site") {
    response.status(403).json({ error: "工作台仅接受本机访问" });
    return;
  }
  response.set("X-Content-Type-Options", "nosniff");
  next();
});
app.use(express.json({ limit: "10mb" }));

function startJob(workspaceId: string, kind: JobKind, run: () => Promise<JobResult>): Job {
  const job: Job = { id: randomUUID(), workspaceId, kind, status: "running" };
  jobs.set(job.id, job);
  void run().then(
    (result) => { Object.assign(job, { result, status: "completed" }); },
    (error: unknown) => { Object.assign(job, { error: errorText(error), status: "failed" }); },
  ).finally(() => {
    const expiry = setTimeout(() => jobs.delete(job.id), 30 * 60_000);
    expiry.unref();
  });
  return job;
}

app.get("/api/workspaces", async (_request, response) => {
  response.json(await workspaces.recent());
});
app.post("/api/workspaces/pick", async (request, response) => {
  const { create } = z.strictObject({ create: z.boolean() }).parse(request.body);
  const controller = new AbortController();
  response.once("close", () => controller.abort());
  const path = await pickProjectFolder(create, controller.signal);
  if (controller.signal.aborted) return;
  response.json(path === null ? null : await (await workspaces.open(path, create)).view());
});
app.post("/api/workspaces", async (request, response) => {
  const { path, create } = z.strictObject({ path: z.string().min(1), create: z.boolean() }).parse(request.body);
  response.json(await (await workspaces.open(path, create)).view());
});
app.get("/api/workspaces/:id", async (request, response) => {
  const view = await (await workspaces.get(request.params.id)).view();
  const etag = `"${view.fileVersion}"`;
  response.set({ ETag: etag, "Cache-Control": "no-cache" });
  if (request.get("If-None-Match") === etag) {
    response.status(304).end();
    return;
  }
  response.json(view);
});
app.get("/api/workspaces/:id/document", async (request, response) => {
  response.json(await (await workspaces.get(request.params.id)).read());
});
app.get("/api/schemas", (_request, response) => {
  response.json({
    project: z.toJSONSchema(documentSchema), edit: z.toJSONSchema(editRequestSchema),
    workbenchSettings: z.toJSONSchema(workbenchSettingsChangeSchema), export: z.toJSONSchema(exportOptionsSchema),
  });
});
app.post("/api/workspaces/:id/edits", async (request, response) => {
  response.json(await (await workspaces.get(request.params.id)).apply(editRequestSchema.parse(request.body)));
});
app.post("/api/workspaces/:id/versions", async (request, response) => {
  const { name } = z.strictObject({ name: z.string().trim().min(1).max(200) }).parse(request.body);
  response.json(await (await workspaces.get(request.params.id)).update((draft) => appendVersion(draft, name)));
});
app.post("/api/workspaces/:id/versions/:version/restore", async (request, response) => {
  const { version } = request.params;
  response.json(await (await workspaces.get(request.params.id)).update((draft) => {
    const match = draft.versions.find(({ id }) => id === version);
    if (!match) throw new RequestError("找不到该版本", 404);
    appendVersion(draft, "恢复版本前");
    draft.composition = match.composition;
    draft.revision += 1;
  }));
});

const upload = multer({ dest: uploads });
app.post("/api/workspaces/:id/assets", upload.array("media"), async (request, response) => {
  const files = (request.files ?? []) as Express.Multer.File[];
  try {
    if (!files.length) throw new RequestError("请选择素材");
    const workspace = await workspaces.get(String(request.params.id));
    await importMedia(workspace, files.map(({ path, originalname }) => ({
      path, name: Buffer.from(originalname, "latin1").toString("utf8"),
    })));
    response.json(await workspace.view());
  } finally {
    await Promise.all(files.map(({ path }) => rm(path, { force: true })));
  }
});
app.get("/api/workspaces/:id/assets/:asset", async (request, response) => {
  const workspace = await workspaces.get(request.params.id);
  const asset = (await workspace.read()).assets.find(({ id }) => id === request.params.asset);
  if (!asset) throw new RequestError("找不到素材", 404);
  response.sendFile(await workspace.mediaPath(asset), { dotfiles: "allow" });
});
app.get("/api/workspaces/:id/assets/:asset/preview", async (request, response) => {
  const workspace = await workspaces.get(request.params.id);
  const asset = (await workspace.read()).assets.find(({ id }) => id === request.params.asset);
  if (!asset) throw new RequestError("找不到素材", 404);
  response.sendFile(await mediaPreview(await workspace.mediaPath(asset), asset, request.query.waveform === "1"), { dotfiles: "allow" });
});
app.patch("/api/workspaces/:id/assets/:asset", async (request, response) => {
  const { name, generation, fileVersion } = z.strictObject({
    name: z.string().trim().min(1).max(200).optional(), generation: generationSchema.optional(), fileVersion: fileVersionSchema,
  }).refine((value) => value.name !== undefined || value.generation !== undefined, "请选择要更新的素材属性").parse(request.body);
  response.json(await (await workspaces.get(request.params.id)).update((draft) => {
    const asset = draft.assets.find(({ id }) => id === request.params.asset);
    if (!asset) throw new RequestError("找不到素材", 404);
    if (name !== undefined) asset.name = name;
    if (generation !== undefined) asset.generation = generation;
  }, fileVersion));
});
app.delete("/api/workspaces/:id/assets/:asset", async (request, response) => {
  const { fileVersion } = z.strictObject({ fileVersion: fileVersionSchema }).parse(request.body);
  const workspace = await workspaces.get(request.params.id);
  response.json(await workspace.removeSharedReference(request.params.asset, fileVersion));
});
app.get("/api/shared-assets", async (_request, response) => { response.json(await sharedMedia.list()); });
app.get("/api/shared-assets/:asset", async (request, response) => {
  response.sendFile(await sharedMedia.mediaPath(request.params.asset, true), { dotfiles: "allow" });
});
app.get("/api/shared-assets/:asset/preview", async (request, response) => {
  const asset = await sharedMedia.get(request.params.asset);
  response.sendFile(await mediaPreview(await sharedMedia.mediaPath(asset.sharedId), asset, false), { dotfiles: "allow" });
});
app.delete("/api/shared-assets/:asset", async (request, response) => {
  await sharedMedia.unlist(request.params.asset);
  response.json({ ok: true });
});
app.post("/api/workspaces/:id/assets/:asset/share", async (request, response) => {
  const workspace = await workspaces.get(request.params.id);
  const asset = (await workspace.read()).assets.find(({ id }) => id === request.params.asset);
  if (!asset) throw new RequestError("找不到素材", 404);
  response.json(await sharedMedia.publish(workspace, asset));
});
app.post("/api/workspaces/:id/shared-assets/:asset", async (request, response) => {
  const workspace = await workspaces.get(request.params.id);
  response.json(await sharedMedia.addToProject(workspace, request.params.asset));
});

app.put("/api/workspaces/:id/settings", async (request, response) => {
  const settings = settingsSchema.parse(request.body);
  validateSettings(settings);
  response.json(await (await workspaces.get(request.params.id)).update((draft) => { draft.settings = settings; }));
});
app.patch("/api/workspaces/:id/settings", async (request, response) => {
  const { fileVersion, project, settings } = workbenchSettingsChangeSchema.parse(request.body);
  if (settings) validateSettings(settings);
  response.json(await (await workspaces.get(request.params.id)).update((draft) => {
    if (project && (project.title !== draft.composition.title || project.brief !== draft.composition.brief)) {
      Object.assign(draft.composition, project);
      draft.revision += 1;
    }
    if (settings) draft.settings = settings;
  }, fileVersion));
});
app.post("/api/workspaces/:id/comfy/test", async (request, response) => {
  await workspaces.get(request.params.id);
  const { url } = z.strictObject({ url: z.url() }).parse(request.body);
  await testComfy(url);
  response.json({ ok: true });
});
app.post("/api/workspaces/:id/comfy", async (request, response) => {
  const workspace = await workspaces.get(request.params.id);
  const input = generationRequestSchema.parse(request.body);
  response.status(202).json(startJob(workspace.id, "comfy", () => generate(workspace, input)));
});

app.post("/api/workspaces/:id/exports", async (request, response) => {
  const workspace = await workspaces.get(request.params.id);
  const options = exportOptionsSchema.parse(request.body ?? {});
  response.status(202).json(startJob(workspace.id, "export", async () => ({ file: await exportTimeline(workspace, options) })));
});
app.get("/api/workspaces/:id/exports/:file", async (request, response) => {
  const workspace = await workspaces.get(request.params.id);
  if (!/^成片-\d{4}-\d{2}-\d{2}-[a-f\d]{8}\.mp4$/.test(request.params.file)) {
    throw new RequestError("找不到成片", 404);
  }
  response.download(await workspace.containedFile(join("exports", request.params.file)), request.params.file, { dotfiles: "allow" });
});

app.get("/api/jobs/:id", (request, response) => {
  const job = jobs.get(request.params.id);
  if (!job) throw new RequestError("找不到任务", 404);
  response.json(job);
});
app.use("/api", (_request, response) => { response.status(404).json({ error: "接口不存在" }); });

if (process.argv.includes("--dev")) {
  const { createServer } = await import("vite");
  const vite = await createServer({ server: { middlewareMode: true } });
  app.use(vite.middlewares);
} else {
  app.use(express.static(dist));
  app.get("/", (_request, response) => response.sendFile(join(dist, "index.html")));
}

function errorText(error: unknown): string {
  if (error instanceof z.ZodError) return `数据格式有误：${error.issues.map((issue) => issue.path.join(".") || issue.message).join("、")}`;
  if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return "目录或文件不存在，请检查路径";
  if (["EPERM", "EACCES"].includes((error as NodeJS.ErrnoException)?.code ?? "")) return "无法访问该目录，请选择可写的位置";
  return error instanceof Error ? error.message : "操作失败";
}
const sendError: ErrorRequestHandler = (error, _request, response, next) => {
  if (response.headersSent) { next(error); return; }
  const status = error instanceof RequestError ? error.status : 400;
  response.status(status).json({ error: errorText(error) });
};
app.use(sendError);

// 旧入口和新入口共享同一份工程写队列、共享目录和导出任务。
const servers = ports.map((port) => app.listen(port, "127.0.0.1", (error) => {
  if (error) throw error;
  console.log(`Media Workbench  http://127.0.0.1:${port}`);
}));
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    for (const server of servers) server.close();
  });
}
