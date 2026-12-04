import { FPS, Operation, overlapSpan, PROJECT_FILE, TrackKind, transitionKey, transitionOptions, transitionSpan } from "../shared/project";
import type { Asset, Clip, Shot, WorkflowKind, WorkspaceView } from "../shared/project";
import { projectPath } from "./api";
import { SelectionKind } from "./project-edit";

export const ContextKind = {
  ...SelectionKind, RecentProject: "recentProject",
  Library: "library", Timeline: "timeline", Preview: "preview",
  Versions: "versions", Version: "version", Settings: "settings", Workflow: "workflow", Transition: "transition",
} as const;
export type ContextKind = (typeof ContextKind)[keyof typeof ContextKind];
export const ContextDetail = { Brief: "brief", Detailed: "detailed" } as const;
export type ContextDetail = (typeof ContextDetail)[keyof typeof ContextDetail];

export interface ContextTarget {
  kind: ContextKind;
  id?: string;
  control?: string;
  controlValue?: string | boolean;
  frame?: number;
  sourceFrame?: number;
  previewClipId?: string;
  comparisonTracks?: string[];
}

/** 标注交互区域的业务对象，右键始终使用点击对象的上下文。 */
export function contextTarget(kind: ContextKind, id?: string) {
  return { "data-ai-context": kind, "data-ai-context-id": id };
}

const COLLECTION = {
  [ContextKind.Asset]: "assets", [ContextKind.Person]: "composition.people", [ContextKind.Shot]: "composition.shots",
  [ContextKind.Track]: "composition.timeline.tracks", [ContextKind.Clip]: "composition.timeline.clips",
  [ContextKind.Version]: "versions", [ContextKind.Versions]: "versions", [ContextKind.Settings]: "settings",
  [ContextKind.Workflow]: "settings.workflows", [ContextKind.Project]: "composition",
  [ContextKind.Library]: "assets", [ContextKind.Timeline]: "composition.timeline", [ContextKind.Preview]: "composition.timeline",
  [ContextKind.Transition]: "composition.timeline.transitions",
} as const;

const basename = (directory: string) => directory.split(/[\\/]/).filter(Boolean).at(-1);
const byId = <T extends { id: string }>(items: T[] | undefined, id: string | null | undefined) =>
  items?.find((item) => item.id === id);

function projectFile(directory: string) {
  const separator = directory.includes("\\") ? "\\" : "/";
  return directory.replace(/[\\/]+$/, "") + separator + PROJECT_FILE;
}

/** 简版只保留当前控件的标签和值，或当前对象用于识别和定位的字段。 */
export function formatBriefContext(target: ContextTarget, workspace: WorkspaceView | undefined, sharedAssets: Asset[]): string {
  const { kind, id, control, controlValue, frame, sourceFrame } = target;
  const context = { kind, id: kind === ContextKind.RecentProject ? undefined : id, control };
  if (controlValue !== undefined) return JSON.stringify({ ...context, value: controlValue }, null, 2);

  const composition = workspace?.composition;
  const timeline = composition?.timeline;
  let data: object = {};
  switch (kind) {
    case ContextKind.RecentProject:
      data = { name: id && basename(id) };
      break;
    case ContextKind.Project:
      data = { name: composition?.title };
      break;
    case ContextKind.Asset:
    case ContextKind.SharedAsset: {
      const asset = byId(kind === ContextKind.Asset ? workspace?.assets : sharedAssets, id);
      data = { name: asset?.name, mediaType: asset?.kind, sourceFrame };
      break;
    }
    case ContextKind.Person:
      data = { name: byId(composition?.people, id)?.name };
      break;
    case ContextKind.Shot: {
      const shot = byId(composition?.shots, id);
      data = { name: shot?.title, startFrame: shot?.start, durationFrames: shot?.duration };
      break;
    }
    case ContextKind.Clip: {
      const clip = byId(timeline?.clips, id);
      data = { name: byId(workspace?.assets, clip?.assetId)?.name ?? clip?.caption,
        startFrame: clip?.start, durationFrames: clip?.duration };
      break;
    }
    case ContextKind.Track:
      data = { name: byId(timeline?.tracks, id)?.name };
      break;
    case ContextKind.Version:
      data = { name: byId(workspace?.versions, id)?.name };
      break;
    case ContextKind.Preview:
    case ContextKind.Timeline:
      data = { frame };
      break;
  }
  return JSON.stringify({ ...context, ...data }, null, 2);
}

/** 复制当前对象、关联数据和文件或 HTTP 入口，避免把完整工程和无关提示词塞进上下文。 */
export function formatDetailedContext(origin: string, target: ContextTarget, workspace: WorkspaceView | undefined, sharedAssets: Asset[]): string {
  const methodUrl = (method: string, path: string) => `${method} ${origin}${path}`;
  if (target.kind === ContextKind.RecentProject && target.id) {
    const directory = target.id;
    return contextMarkdown("工程可通过文件读取，也可先打开工程获取接口所需的工程 ID。", {
      project: { title: basename(directory), directory, file: projectFile(directory) },
      target: { kind: target.kind },
      api: { openProject: methodUrl("POST", "/api/workspaces"), openBody: { path: directory, create: false },
        schemas: methodUrl("GET", "/api/schemas") },
    });
  }
  if (!workspace) throw new Error("请先打开工程");

  const { id, path, revision, fileVersion, composition, assets, versions, settings } = workspace;
  const { title, brief, people, shots, timeline: { tracks, clips } } = composition;
  const findAsset = (assetId: string | null | undefined) => byId(assets, assetId);
  const findTrack = (trackId: string | undefined) => byId(tracks, trackId);
  const shotSummary = ({ id, title, trackId, start, duration }: Shot) => ({ id, title, trackId, start, duration });
  const clipSummary = ({ id, trackId, assetId, shotId, start, duration }: Clip) => ({ id, trackId, assetId, shotId, start, duration });
  const clipDetails = (clip: Clip) => ({ clip, track: findTrack(clip.trackId), asset: findAsset(clip.assetId) });
  const activeClips = (frame: number | undefined, trackIds: string[]) => frame === undefined ? [] :
    clips.filter((clip) => trackIds.includes(clip.trackId) && clip.start <= frame && frame < clip.start + clip.duration).map(clipDetails);
  const usages = (assetId: string | undefined) => clips.filter((clip) => clip.assetId === assetId).map(clipSummary);
  const inWorkspace = (method: string, suffix = "") => methodUrl(method, projectPath(id, suffix));
  const api = {
    read: inWorkspace("GET"), edit: inWorkspace("POST", "/edits"), schemas: methodUrl("GET", "/api/schemas"),
  };
  const { kind, id: targetId } = target;
  let data: object = {};
  let action: object = {};
  let field: string | undefined = kind in COLLECTION ? COLLECTION[kind as keyof typeof COLLECTION] : undefined;
  switch (kind) {
    case ContextKind.Asset: {
      const asset = findAsset(targetId);
      const source = findAsset(asset?.generation?.referenceAssetId);
      data = { asset, source, clips: usages(targetId),
        people: people.filter((person) => person.imageAssetId === targetId).map(({ id, name }) => ({ id, name })) };
      action = { media: inWorkspace("GET", `/assets/${targetId}`), updateAsset: inWorkspace("PATCH", `/assets/${targetId}`),
        removeReference: asset && "sharedId" in asset ? inWorkspace("DELETE", `/assets/${targetId}`) : undefined };
      break;
    }
    case ContextKind.SharedAsset: {
      const asset = byId(sharedAssets, targetId);
      const sharedId = asset && "sharedId" in asset ? asset.sharedId : targetId;
      const references = assets.filter((item) => "sharedId" in item && item.sharedId === sharedId);
      data = { asset, projectAssetIds: references.map((item) => item.id) };
      action = { sharedMedia: methodUrl("GET", `/api/shared-assets/${sharedId}`),
        addReference: inWorkspace("POST", `/shared-assets/${sharedId}`), unlist: methodUrl("DELETE", `/api/shared-assets/${sharedId}`) };
      break;
    }
    case ContextKind.Person: {
      const person = byId(people, targetId);
      data = { person, portrait: findAsset(person?.imageAssetId),
        shots: shots.filter((shot) => targetId && shot.personIds.includes(targetId)).map(shotSummary) };
      action = { operation: Operation.PutPeople };
      break;
    }
    case ContextKind.Shot: {
      const shot = byId(shots, targetId);
      data = { shot, track: findTrack(shot?.trackId),
        people: people.filter((person) => shot?.personIds.includes(person.id)).map(({ id, name, imageAssetId }) => ({ id, name, imageAssetId })),
        references: clips.filter((clip) => targetId && clip.shotId === targetId).map(clipDetails) };
      action = { operation: Operation.PutShots };
      break;
    }
    case ContextKind.Clip: {
      const clip = byId(clips, targetId);
      if (clip) {
        const shot = byId(shots, clip.shotId);
        data = { ...clipDetails(clip), shot: shot && shotSummary(shot),
          parentTrack: findTrack(findTrack(clip.trackId)?.parentTrackId) };
      }
      action = { operation: Operation.PutClips };
      break;
    }
    case ContextKind.Track: {
      const track = findTrack(targetId);
      const children = tracks.filter(({ parentTrackId }) => targetId && parentTrackId === targetId);
      const groupIds = track ? [track.id, ...children.map((child) => child.id)] : [];
      const preview = byId(clips, target.previewClipId);
      data = { track, parentTrack: findTrack(track?.parentTrackId), children,
        shots: shots.filter((shot) => shot.trackId === targetId).map(shotSummary),
        clips: clips.filter((clip) => groupIds.includes(clip.trackId)).map(clipSummary),
        preview: preview && clipDetails(preview) };
      action = { operation: Operation.PutTracks };
      break;
    }
    case ContextKind.Transition: {
      const [firstId, secondId] = targetId?.split(":") ?? [];
      const first = byId(clips, firstId), second = byId(clips, secondId);
      const track = findTrack(first?.trackId);
      const overlap = first && second ? overlapSpan(first, second) : undefined;
      const transition = composition.timeline.transitions?.find(({ clipIds }) => transitionKey(...clipIds) === targetId);
      data = { track, clipIds: [firstId, secondId], overlap,
        range: overlap && transitionSpan(overlap, transition?.range),
        kind: transition?.kind ?? (track && transitionOptions(track.kind)[0]) };
      action = { operation: Operation.Timeline };
      break;
    }
    case ContextKind.Library:
      data = { catalog: targetId, projectAssetCount: assets.length, sharedAssetCount: sharedAssets.length, personCount: people.length };
      action = { sharedAssets: methodUrl("GET", "/api/shared-assets") };
      break;
    case ContextKind.Preview: {
      const visibleTracks = tracks.filter(({ kind, disabled }) => !disabled &&
        kind !== TrackKind.Reference && kind !== TrackKind.Storyboard);
      data = { sequence: activeClips(target.frame, visibleTracks.map(({ id }) => id)),
        comparisonTracks: target.comparisonTracks?.flatMap((trackId) => findTrack(trackId) ?? []) };
      break;
    }
    case ContextKind.Timeline:
      data = { tracks, clipsAtFrame: activeClips(target.frame, tracks.map(({ id }) => id)),
        shotsAtFrame: shots.filter((shot) => target.frame !== undefined && shot.start <= target.frame &&
          target.frame < shot.start + shot.duration).map(shotSummary) };
      break;
    case ContextKind.Version:
    case ContextKind.Versions:
      data = kind === ContextKind.Version ? { version: byId(versions, targetId) } : { versions };
      action = { document: inWorkspace("GET", "/document") };
      break;
    case ContextKind.Workflow: {
      const workflow = settings.workflows[targetId as WorkflowKind];
      field = `settings.workflows.${targetId}`;
      data = { workflow: targetId, comfyUrl: settings.comfyUrl, configured: Boolean(workflow?.graph.trim()), bindings: workflow?.bindings };
      action = { updateSettings: inWorkspace("PATCH", "/settings") };
      break;
    }
    case ContextKind.Settings:
      data = { brief, comfyUrl: settings.comfyUrl };
      action = { updateSettings: inWorkspace("PATCH", "/settings") };
      break;
    default:
      data = { brief, tracks };
      action = { operation: Operation.Brief };
      break;
  }
  const context = {
    project: { id, title, directory: path, file: projectFile(path), revision, fileVersion, fps: FPS },
    target: { ...target, field },
    data,
    api: { ...api, ...action },
  };
  return contextMarkdown("请按后续需求修改下列对象。时间位置以帧为单位。通过 HTTP 保存前，请先读取最新的 fileVersion。", context);
}

function contextMarkdown(instructions: string, context: object) {
  const json = JSON.stringify(context, null, 2);
  return ["## 媒体工作台 AI 上下文", instructions, "```json\n" + json + "\n```"].join("\n\n");
}
