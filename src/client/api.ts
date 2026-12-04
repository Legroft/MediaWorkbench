import type { WorkspaceView } from "../shared/project";

export interface Job<T> {
  id: string;
  status: "running" | "completed" | "failed";
  result?: T;
  error?: string;
}

export async function api<T>(path: string, method = "GET", data?: unknown): Promise<T> {
  const init: RequestInit = { method };
  if (data instanceof FormData) {
    init.body = data;
  } else if (data !== undefined) {
    init.headers = { "Content-Type": "application/json" };
    init.body = JSON.stringify(data);
  }
  const response = await fetch(path, init);
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "操作失败");
  return body as T;
}

export const projectPath = (id: string, suffix = "") => `/api/workspaces/${id}${suffix}`;
export const assetUrl = (workspace: WorkspaceView, id: string) => projectPath(workspace.id, `/assets/${id}`);
export const sharedAssetUrl = (id: string) => `/api/shared-assets/${id}`;
export const assetPreviewUrl = (workspace: WorkspaceView, id: string) => `${assetUrl(workspace, id)}/preview`;
export const assetWaveformUrl = (workspace: WorkspaceView, id: string) => `${assetPreviewUrl(workspace, id)}?waveform=1`;

export async function fetchWorkspace(id: string, fileVersion?: string): Promise<WorkspaceView | undefined> {
  const response = await fetch(projectPath(id), {
    cache: "no-store",
    headers: fileVersion ? { "If-None-Match": `"${fileVersion}"` } : undefined,
  });
  if (response.status === 304) return undefined;
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "无法读取工程");
  return body as WorkspaceView;
}

export async function waitJob<T>(initial: Job<T>): Promise<T> {
  let job = initial;
  while (job.status === "running") {
    await new Promise((done) => setTimeout(done, 750));
    job = await api<Job<T>>(`/api/jobs/${job.id}`);
  }
  if (job.status === "failed" || job.result === undefined) throw new Error(job.error || "任务未完成");
  return job.result;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "操作失败";
}
