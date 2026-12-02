import { randomInt, randomUUID } from "node:crypto";
import { createWriteStream, openAsBlob } from "node:fs";
import { basename, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { setTimeout as delay } from "node:timers/promises";
import { FPS, GenerationSource, MediaKind, WorkflowKind } from "../shared/project";
import type { GenerationRequest, Settings, Workflow, WorkflowInput, WorkspaceView } from "../shared/project";
import { addReferenceClips, shotAssets } from "../shared/references";
import { importMedia, withScratch } from "./media";
import { appendVersion, RequestError } from "./workspaces";
import type { Workspace } from "./workspaces";

type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;
interface ResultFile { filename: string; subfolder: string; type: string }
interface History {
  status?: { status_str?: string; completed?: boolean };
  outputs?: Record<string, Record<string, unknown>>;
}
const OUTPUT_FIELDS = new Set(["images", "videos", "gifs", "audio", "files"]);

function endpoint(base: string, path: string): URL {
  const url = new URL(base);
  if (!["http:", "https:"].includes(url.protocol) || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      || url.username || url.password || url.search || url.hash) {
    throw new RequestError("请输入本机 ComfyUI 地址，例如 http://127.0.0.1:8188");
  }
  return new URL(path, url);
}

async function call(base: string, path: string, init?: RequestInit): Promise<Response> {
  let response: Response;
  try {
    response = await fetch(endpoint(base, path), { ...init, redirect: "error", signal: AbortSignal.timeout(30_000) });
  } catch (error) {
    if (error instanceof RequestError) throw error;
    throw new RequestError("无法连接 ComfyUI，请检查本机服务和地址");
  }
  if (!response.ok) {
    const detail = await response.text();
    throw new RequestError(`ComfyUI 返回错误（${response.status}）${detail ? `：${detail.slice(0, 500)}` : ""}`);
  }
  return response;
}

function parseGraph(workflow: Workflow): Graph {
  let graph: Graph;
  try {
    graph = JSON.parse(workflow.graph);
  } catch {
    throw new RequestError("请选择 ComfyUI 的 API 格式 JSON");
  }
  if (!graph || Array.isArray(graph) || typeof graph !== "object" || !Object.keys(graph).length ||
      Object.values(graph).some((node) => !node?.class_type || !node.inputs || typeof node.inputs !== "object")) {
    throw new RequestError("请选择 ComfyUI 的 API 格式 JSON");
  }
  for (const binding of workflow.bindings) {
    const target = graph[binding.node];
    if (!target || !Object.hasOwn(target.inputs, binding.input)) throw new RequestError("工作流绑定指向了不存在的节点输入");
  }
  return graph;
}

export function validateSettings(settings: Settings): void {
  endpoint(settings.comfyUrl, "/");
  for (const workflow of Object.values(settings.workflows)) {
    if (workflow.graph.trim()) parseGraph(workflow);
  }
}

export async function testComfy(base: string): Promise<void> {
  const result = await (await call(base, "/system_stats")).json() as { system?: object };
  if (!result.system) throw new RequestError("此地址未返回 ComfyUI 状态");
}

/** 根据绑定将当前人物或镜头的输入送入已配置的 ComfyUI API 工作流。 */
export async function generate(workspace: Workspace, { kind, entityId, referenceAssetId }: GenerationRequest): Promise<WorkspaceView> {
  const { composition, assets, settings } = await workspace.read();
  const workflow = settings.workflows[kind];
  if (!workflow.graph.trim()) throw new RequestError("请先在工作流设置中导入 API JSON");
  const graph = parseGraph(workflow);
  const person = kind === WorkflowKind.Person ? composition.people.find(({ id }) => id === entityId) : undefined;
  const shot = kind !== WorkflowKind.Person ? composition.shots.find(({ id }) => id === entityId) : undefined;
  if (!person && !shot) throw new RequestError("请先选择人物或分镜");

  const prompt = person?.prompt || (kind === WorkflowKind.Video ? shot?.motionPrompt : shot?.prompt) || "";
  if (prompt.trim() && !/\p{Script=Han}/u.test(prompt) && workflow.bindings.some(({ source }) => source === "prompt")) {
    throw new RequestError("请填写中文提示词");
  }
  const seed = randomInt(0, 2 ** 31);
  const values: Partial<Record<WorkflowInput, string | number>> = {
    prompt, seed,
    filename: `workbench/${randomUUID()}`,
    duration: (shot?.duration ?? 3 * FPS) / FPS,
  };
  let usedReferenceId: string | undefined;
  if (workflow.bindings.some(({ source }) => source === "image")) {
    const images = shot ? shotAssets(composition.timeline, shot, assets).filter(({ kind }) => kind === MediaKind.Image) : [];
    const defaultImage = person?.imageAssetId ?? images[0]?.id ??
      composition.people.find(({ id, imageAssetId }) => imageAssetId && shot?.personIds.includes(id))?.imageAssetId;
    const reference = referenceAssetId
      ? images.find(({ id }) => id === referenceAssetId)
      : assets.find(({ id }) => id === defaultImage);
    if (!reference) throw new RequestError("该工作流需要先选择参考图");
    usedReferenceId = reference.id;
    const form = new FormData();
    const source = await workspace.mediaPath(reference);
    form.set("image", await openAsBlob(source), `${reference.id}-${basename(source)}`);
    const uploaded = await (await call(settings.comfyUrl, "/upload/image", { method: "POST", body: form })).json() as
      { name: string; subfolder?: string };
    values.image = uploaded.subfolder ? `${uploaded.subfolder}/${uploaded.name}` : uploaded.name;
  }
  for (const binding of workflow.bindings) graph[binding.node].inputs[binding.input] = values[binding.source];
  const queued = await (await call(settings.comfyUrl, "/prompt", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ prompt: graph, client_id: randomUUID() }),
  })).json() as { prompt_id?: string };
  if (!queued.prompt_id) throw new RequestError("ComfyUI 没有返回生成任务");
  const outputs = await waitForOutputs(settings.comfyUrl, queued.prompt_id);
  return withScratch(async (folder) => {
    const sources = [];
    for (const [index, output] of outputs.entries()) {
      const query = new URLSearchParams({ filename: output.filename, subfolder: output.subfolder ?? "", type: output.type ?? "output" });
      const response = await call(settings.comfyUrl, `/view?${query}`);
      if (!response.body) throw new RequestError("ComfyUI 返回了空素材");
      const name = basename(output.filename);
      const path = join(folder, `${index}-${name}`);
      await pipeline(Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(path));
      sources.push({ path, name });
    }
    await importMedia(workspace, sources, (document, imported) => {
      const generation = {
        source: GenerationSource.ComfyUI, workflow: kind, prompt, targetName: person?.name ?? shot!.title,
        seed: workflow.bindings.some(({ source }) => source === "seed") ? seed : undefined,
        referenceAssetId: usedReferenceId,
      };
      for (const asset of imported) asset.generation = generation;
      const kindForOutput = kind === WorkflowKind.Video ? MediaKind.Video : MediaKind.Image;
      const asset = imported.find((item) => item.kind === kindForOutput);
      if (kind === WorkflowKind.Person) {
        const target = document.composition.people.find(({ id }) => id === entityId);
        if (target && asset && !target.imageAssetId) {
          target.imageAssetId = asset.id;
          document.revision += 1;
        }
      } else {
        const target = document.composition.shots.find(({ id }) => id === entityId);
        if (!target) return;
        const { timeline } = document.composition;
        const references = addReferenceClips(timeline, imported, {
          parentTrackId: target.trackId, shotId: target.id, start: target.start, duration: target.duration,
        });
        if (!references.clips.length) return;
        appendVersion(document, "生成分镜素材前");
        timeline.tracks.push(...references.tracks);
        timeline.clips.push(...references.clips);
        document.revision += 1;
      }
    });
    return workspace.view();
  });
}

async function waitForOutputs(base: string, id: string): Promise<ResultFile[]> {
  const expires = Date.now() + 30 * 60_000;
  while (Date.now() < expires) {
    const result = await (await call(base, `/history/${encodeURIComponent(id)}`)).json() as Record<string, History>;
    const history = result[id];
    if (history?.status?.status_str === "error") throw new RequestError("ComfyUI 执行失败，请查看该工作流的节点错误");
    if (history?.status?.completed || history?.outputs) {
      const files = new Map<string, ResultFile>();
      for (const node of Object.values(history.outputs ?? {})) {
        for (const [field, value] of Object.entries(node)) {
          if (!OUTPUT_FIELDS.has(field) || !Array.isArray(value)) continue;
          for (const file of value as ResultFile[]) {
            if (typeof file?.filename === "string") files.set(`${file.type}/${file.subfolder}/${file.filename}`, file);
          }
        }
      }
      if (!files.size) throw new RequestError("工作流没有产生可导入的文件，请检查保存节点");
      return [...files.values()];
    }
    await delay(1500);
  }
  throw new RequestError("等待生成结果超时，请检查 ComfyUI 队列");
}
