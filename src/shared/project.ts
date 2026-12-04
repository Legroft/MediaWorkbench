import { z } from "zod";

export const FPS = 30;
export const PROJECT_FILE = "media-workbench.json";
export const OUTPUT_WIDTH = 1280;
export const OUTPUT_HEIGHT = 720;
export const PROJECT_FORMAT = 4;
export const WorkflowKind = { Person: "person", Frame: "frame", Video: "video" } as const;
export const workflowKindSchema = z.enum(WorkflowKind);
export type WorkflowKind = z.infer<typeof workflowKindSchema>;
export const WORKFLOW_LABEL: Record<WorkflowKind, string> = {
  person: "人设出图", frame: "分镜出图", video: "图生视频",
};
export const MediaKind = { Image: "image", Video: "video", Audio: "audio" } as const;
export const mediaKindSchema = z.enum(MediaKind);
export type MediaKind = z.infer<typeof mediaKindSchema>;
export const TrackKind = { Storyboard: "storyboard", Reference: "reference", Video: "video", Audio: "audio", Captions: "captions" } as const;
export const trackKindSchema = z.enum(TrackKind);
export type TrackKind = z.infer<typeof trackKindSchema>;
export const TransitionKind = {
  Cut: "cut", Dissolve: "dissolve", WipeLeft: "wipeLeft", WipeRight: "wipeRight", Mix: "mix", Crossfade: "crossfade",
} as const;
export type TransitionKind = (typeof TransitionKind)[keyof typeof TransitionKind];
export const VIDEO_TRANSITIONS = [TransitionKind.Cut, TransitionKind.Dissolve, TransitionKind.WipeLeft, TransitionKind.WipeRight];
export const AUDIO_TRANSITIONS = [TransitionKind.Mix, TransitionKind.Crossfade];

const id = z.string().regex(/^[\w-]{1,100}$/);
const frame = z.number().int().min(0);
const duration = z.number().int().min(1);
const label = z.string().trim().min(1).max(200);
export const GenerationSource = { ComfyUI: "comfyui", ImageGen: "imagegen", FFmpeg: "ffmpeg" } as const;
export const generationSchema = z.strictObject({
  source: z.enum(GenerationSource), workflow: workflowKindSchema, prompt: z.string(),
  targetName: label, seed: frame.optional(), referenceAssetId: id.optional(),
});
const assetFields = {
  id, name: label, kind: mediaKindSchema,
  duration: frame, width: frame, height: frame, hasAudio: z.boolean(),
  notes: z.string().optional(),
  generation: generationSchema.optional(),
};
export const projectAssetSchema = z.strictObject({ ...assetFields, path: z.string() });
export const sharedAssetSchema = z.strictObject({ ...assetFields, sharedId: id });
export const assetSchema = z.union([projectAssetSchema, sharedAssetSchema]);
export const personSchema = z.strictObject({
  id, name: label, description: z.string(), prompt: z.string(), imageAssetId: id.nullable(),
});
export const shotSchema = z.strictObject({
  id, trackId: id, start: frame, duration, title: label, description: z.string(), prompt: z.string(), motionPrompt: z.string(),
  personIds: z.array(id),
});
export const trackSchema = z.strictObject({
  id, kind: trackKindSchema, name: label, muted: z.boolean(), disabled: z.boolean(), locked: z.boolean(), parentTrackId: id.optional(),
});
export const clipSchema = z.strictObject({
  id, trackId: id, assetId: id.nullable(), start: frame, sourceStart: frame, duration, shotId: id.optional(),
  volume: z.number().min(0).max(2), caption: z.string(), fadeIn: frame, fadeOut: frame,
});
const transitionSchema = z.strictObject({
  clipIds: z.tuple([id, id]), kind: z.enum(TransitionKind),
  range: z.strictObject({ offset: frame, duration }).optional(),
});
export const timelineSchema = z.strictObject({
  tracks: z.array(trackSchema), clips: z.array(clipSchema), transitions: z.array(transitionSchema).optional(),
});
export const compositionSchema = z.strictObject({
  title: label, brief: z.string(), people: z.array(personSchema), shots: z.array(shotSchema),
  timeline: timelineSchema,
});
export const workflowInputSchema = z.enum(["prompt", "image", "seed", "duration", "filename"]);
export type WorkflowInput = z.infer<typeof workflowInputSchema>;
export const workflowSchema = z.strictObject({
  graph: z.string(),
  bindings: z.array(z.strictObject({ source: workflowInputSchema, node: z.string().min(1), input: z.string().min(1) })),
});
export const settingsSchema = z.strictObject({
  comfyUrl: z.url(),
  workflows: z.record(workflowKindSchema, workflowSchema),
});
const versionSchema = z.strictObject({
  id, name: label, at: z.iso.datetime(), composition: compositionSchema,
});
export const documentSchema = z.strictObject({
  format: z.literal(PROJECT_FORMAT),
  revision: frame,
  composition: compositionSchema,
  assets: z.array(assetSchema),
  archivedSharedAssets: z.array(sharedAssetSchema).optional(),
  versions: z.array(versionSchema),
  settings: settingsSchema,
});

export type Asset = z.infer<typeof assetSchema>;
export type SharedAsset = z.infer<typeof sharedAssetSchema>;
export type Generation = z.infer<typeof generationSchema>;
export type Person = z.infer<typeof personSchema>;
export type Shot = z.infer<typeof shotSchema>;
export type Track = z.infer<typeof trackSchema>;
export type Clip = z.infer<typeof clipSchema>;
export type Transition = z.infer<typeof transitionSchema>;
export type TransitionRange = NonNullable<Transition["range"]>;
export type Composition = z.infer<typeof compositionSchema>;
export type Timeline = z.infer<typeof timelineSchema>;
export type Workflow = z.infer<typeof workflowSchema>;
export type Settings = z.infer<typeof settingsSchema>;
export type ProjectDocument = z.infer<typeof documentSchema>;
export const DEFAULT_STORYBOARD_TRACK: Track = {
  id: "storyboard-1", kind: TrackKind.Storyboard, name: "分镜", muted: false, disabled: false, locked: false,
};

export interface WorkspaceView {
  id: string;
  path: string;
  revision: number;
  fileVersion: string;
  composition: Composition;
  assets: Asset[];
  versions: { id: string; name: string; at: string }[];
  settings: Settings;
}

/** 素材在时间线和角色设定中的实际引用。版本恢复与工程移除共用。 */
export function compositionAssetIds(composition: Composition): Set<string> {
  const ids = new Set<string>();
  for (const { assetId } of composition.timeline.clips) if (assetId) ids.add(assetId);
  for (const { imageAssetId } of composition.people) if (imageAssetId) ids.add(imageAssetId);
  return ids;
}

export const Operation = {
  Brief: "setBrief",
  PutPeople: "putPeople", RemovePeople: "removePeople",
  PutShots: "putShots", RemoveShots: "removeShots",
  PutTracks: "putTracks", RemoveTracks: "removeTracks",
  PutClips: "putClips", RemoveClips: "removeClips",
  Timeline: "setTimeline",
  Composition: "setComposition",
} as const;
export const operationSchema = z.union([
  z.strictObject({ type: z.literal(Operation.Brief), title: label, brief: z.string() }),
  z.strictObject({ type: z.literal(Operation.PutPeople), people: z.array(personSchema) }),
  z.strictObject({ type: z.literal(Operation.RemovePeople), ids: z.array(id) }),
  z.strictObject({ type: z.literal(Operation.PutShots), shots: z.array(shotSchema) }),
  z.strictObject({ type: z.literal(Operation.RemoveShots), ids: z.array(id) }),
  z.strictObject({ type: z.literal(Operation.PutTracks), tracks: z.array(trackSchema) }),
  z.strictObject({ type: z.literal(Operation.RemoveTracks), ids: z.array(id) }),
  z.strictObject({ type: z.literal(Operation.PutClips), clips: z.array(clipSchema) }),
  z.strictObject({ type: z.literal(Operation.RemoveClips), ids: z.array(id) }),
  z.strictObject({ type: z.literal(Operation.Timeline), timeline: timelineSchema }),
  z.strictObject({ type: z.literal(Operation.Composition), composition: compositionSchema }),
]);
export type Operation = z.infer<typeof operationSchema>;

export const fileVersionSchema = z.string().regex(/^[a-f0-9]{64}$/);
export const editRequestSchema = z.strictObject({
  fileVersion: fileVersionSchema,
  operations: z.array(operationSchema).min(1),
  checkpoint: label.optional(),
});
export type EditRequest = z.infer<typeof editRequestSchema>;
export const generationRequestSchema = z.strictObject({ kind: workflowKindSchema, entityId: id, referenceAssetId: id.optional() });
export type GenerationRequest = z.infer<typeof generationRequestSchema>;
export const workbenchSettingsChangeSchema = z.strictObject({
  fileVersion: fileVersionSchema,
  project: z.strictObject({ title: label, brief: z.string() }).optional(),
  settings: settingsSchema.optional(),
}).refine((value) => Boolean(value.project || value.settings), "请选择要更新的设置");
export type WorkbenchSettingsChange = z.infer<typeof workbenchSettingsChangeSchema>;

export function timelineEnd(timeline: Timeline): number {
  const references = new Set(timeline.tracks.filter(({ kind }) => kind === TrackKind.Reference).map(({ id }) => id));
  return timeline.clips.reduce((end, clip) => references.has(clip.trackId) ? end : Math.max(end, clip.start + clip.duration), 0);
}

/** 视频画面可以延用末帧。把同一素材放进音频轨时只使用原声范围。 */
export function supportsFinalFrameHold(asset: Asset | undefined, track: TrackKind): boolean {
  return asset?.kind === MediaKind.Video && asset.duration > 0 && (track === TrackKind.Video || track === TrackKind.Reference);
}

export function clipFitsSource(clip: Pick<Clip, "sourceStart" | "duration">, asset: Asset, track: TrackKind): boolean {
  if (asset.kind === MediaKind.Image) return true;
  return supportsFinalFrameHold(asset, track) ? clip.sourceStart <= asset.duration : clip.sourceStart + clip.duration <= asset.duration;
}

/** 不含末帧定格的源片段时长，用于限制音频播放和导出。 */
export function sourcePlaybackFrames(clip: Pick<Clip, "sourceStart" | "duration">, asset: Pick<Asset, "duration">): number {
  return Math.max(0, Math.min(clip.duration, asset.duration - clip.sourceStart));
}

/** 检查指定位置的片段交集，供落点、叠放和字幕轨校验使用。 */
export function isFree(timeline: Timeline, clip: Pick<Clip, "trackId" | "start" | "duration"> & { id?: string }): boolean {
  return timeline.clips.every((item) => item.id === clip.id || item.trackId !== clip.trackId ||
    clip.start + clip.duration <= item.start || item.start + item.duration <= clip.start);
}

export function transitionOptions(kind: TrackKind): TransitionKind[] {
  if (kind === TrackKind.Video || kind === TrackKind.Reference) return VIDEO_TRANSITIONS;
  return kind === TrackKind.Audio ? AUDIO_TRANSITIONS : [];
}

/** 以帧表示重叠区。片段仅相邻时不会构成过渡。 */
export function overlapSpan(first: Pick<Clip, "start" | "duration">, second: Pick<Clip, "start" | "duration">) {
  const start = Math.max(first.start, second.start);
  const end = Math.min(first.start + first.duration, second.start + second.duration);
  return start < end ? { start, end } : undefined;
}

export const transitionKey = (first: string, second: string) => first < second ? `${first}:${second}` : `${second}:${first}`;

/** 自定义范围以重叠起点为基准，缩短重叠时优先保留过渡原时长。 */
export function transitionSpan(overlap: { start: number; end: number }, range?: TransitionRange) {
  const available = overlap.end - overlap.start;
  const length = Math.min(range?.duration ?? available, available);
  const start = overlap.start + Math.min(range?.offset ?? 0, available - length);
  return { start, end: start + length };
}

function transitionLocation(clips: Map<string, Clip>, tracks: Map<string, Track>, [firstId, secondId]: Transition["clipIds"]) {
  const first = clips.get(firstId), second = clips.get(secondId);
  if (firstId === secondId || !first || !second || first.trackId !== second.trackId) return;
  const track = tracks.get(first.trackId);
  const overlap = overlapSpan(first, second);
  return track && overlap ? { track, overlap } : undefined;
}

function upsert<T extends { id: string }>(current: T[], items: T[]): T[] {
  const index = new Map(current.map((item) => [item.id, item]));
  for (const item of items) index.set(item.id, item);
  return [...index.values()];
}

/** 工作台与外部 HTTP 客户端复用同一组工程操作，素材引用使用稳定 ID。 */
export function applyOperations(source: Composition, operations: Operation[]): Composition {
  const next = structuredClone(source);
  for (const op of operations) {
    switch (op.type) {
      case Operation.Brief:
        next.title = op.title;
        next.brief = op.brief;
        break;
      case Operation.PutPeople:
        next.people = upsert(next.people, op.people);
        break;
      case Operation.RemovePeople:
        next.people = next.people.filter((person) => !op.ids.includes(person.id));
        next.shots = next.shots.map((shot) => ({
          ...shot, personIds: shot.personIds.filter((personId) => !op.ids.includes(personId)),
        }));
        break;
      case Operation.PutShots:
        next.shots = upsert(next.shots, op.shots);
        break;
      case Operation.RemoveShots:
        next.shots = next.shots.filter((shot) => !op.ids.includes(shot.id));
        unlinkShots(next.timeline, op.ids);
        break;
      case Operation.PutTracks:
        next.timeline.tracks = upsert(next.timeline.tracks, op.tracks);
        break;
      case Operation.RemoveTracks: {
        const removed = new Set(op.ids);
        for (const track of next.timeline.tracks) {
          if (track.parentTrackId && removed.has(track.parentTrackId)) removed.add(track.id);
        }
        next.timeline.tracks = next.timeline.tracks.filter(({ id }) => !removed.has(id));
        next.timeline.clips = next.timeline.clips.filter(({ trackId }) => !removed.has(trackId));
        unlinkShots(next.timeline, next.shots.filter(({ trackId }) => removed.has(trackId)).map(({ id }) => id));
        next.shots = next.shots.filter(({ trackId }) => !removed.has(trackId));
        break;
      }
      case Operation.PutClips:
        next.timeline.clips = upsert(next.timeline.clips, op.clips);
        break;
      case Operation.RemoveClips:
        next.timeline.clips = next.timeline.clips.filter((clip) => !op.ids.includes(clip.id));
        break;
      case Operation.Timeline:
        next.timeline = op.timeline;
        break;
      case Operation.Composition:
        Object.assign(next, op.composition);
        break;
    }
  }
  if (next.timeline.transitions?.length) {
    const clips = new Map(next.timeline.clips.map((clip) => [clip.id, clip]));
    const tracks = new Map(next.timeline.tracks.map((track) => [track.id, track]));
    // 分割、删除或移开任一片段后，失去重叠对的过渡随这次编辑移除。
    const transitions = next.timeline.transitions.flatMap((transition) => {
      const location = transitionLocation(clips, tracks, transition.clipIds);
      if (!location || !transitionOptions(location.track.kind).includes(transition.kind)) return [];
      if (!transition.range) return [transition];
      const { overlap } = location;
      const span = transitionSpan(overlap, transition.range);
      const range = { offset: span.start - overlap.start, duration: span.end - span.start };
      return [{ ...transition, range }];
    });
    next.timeline = { ...next.timeline, transitions };
  }
  return next;
}

/** 移除分镜时保留独立剪辑，仅解除来源关联。 */
function unlinkShots(timeline: Timeline, ids: string[]) {
  const removed = new Set(ids);
  for (const clip of timeline.clips) {
    if (clip.shotId && removed.has(clip.shotId)) delete clip.shotId;
  }
}

/** 检查工程引用和轨道位置，文件与 HTTP 编辑遵循同一套约束。 */
export function validateComposition(composition: Composition, assets: Asset[]): void {
  const requireUnique = (items: { id: string }[], subject: string) => {
    if (new Set(items.map(({ id }) => id)).size !== items.length) throw new Error(`存在重复的${subject} ID`);
  };
  requireUnique(assets, "素材");
  requireUnique(composition.people, "人设");
  requireUnique(composition.shots, "分镜");
  requireUnique(composition.timeline.tracks, "轨道");
  requireUnique(composition.timeline.clips, "片段");
  const media = new Map(assets.map((asset) => [asset.id, asset]));
  const tracks = new Map(composition.timeline.tracks.map((track) => [track.id, track]));
  for (const track of tracks.values()) {
    if (track.kind === TrackKind.Reference) {
      if (!track.parentTrackId || tracks.get(track.parentTrackId)?.kind !== TrackKind.Storyboard) {
        throw new Error(`参考轨「${track.name}」需要关联分镜轨`);
      }
    } else if (track.parentTrackId) throw new Error("只有参考轨可作为分镜子轨");
  }
  const people = new Set(composition.people.map((person) => person.id));
  const requireAsset = (assetId: string | null, kind: MediaKind) => {
    if (assetId && media.get(assetId)?.kind !== kind) throw new Error(`找不到匹配的素材 ${assetId}`);
  };
  for (const person of composition.people) requireAsset(person.imageAssetId, MediaKind.Image);
  for (const shot of composition.shots) {
    if (tracks.get(shot.trackId)?.kind !== TrackKind.Storyboard) throw new Error(`分镜「${shot.title}」需要分镜轨`);
    if (shot.personIds.some((personId) => !people.has(personId))) throw new Error(`分镜「${shot.title}」引用了不存在的人物`);
  }
  const shots = new Set(composition.shots.map(({ id }) => id));
  const edges = new Map<string, number>();
  for (const clip of [...composition.timeline.clips].sort((a, b) => a.start - b.start)) {
    const track = tracks.get(clip.trackId);
    if (!track) throw new Error("片段引用了不存在的轨道");
    if (track.kind === TrackKind.Storyboard) throw new Error("分镜轨只接受分镜");
    if (clip.shotId && (track.kind !== TrackKind.Reference || !shots.has(clip.shotId))) {
      throw new Error("片段的分镜关联无效");
    }
    if (clip.fadeIn + clip.fadeOut > clip.duration) throw new Error("淡入淡出超过片段时长");
    if (track.kind === TrackKind.Captions) {
      if (clip.assetId || !clip.caption.trim()) throw new Error("字幕轨只接受字幕片段");
      if (clip.start < (edges.get(track.id) ?? 0)) throw new Error(`「${track.name}」上有重叠片段`);
      edges.set(track.id, clip.start + clip.duration);
    } else {
      const asset = clip.assetId ? media.get(clip.assetId) : undefined;
      if (!asset) throw new Error("片段引用了不存在的素材");
      if (track.kind === TrackKind.Audio ? !asset.hasAudio : asset.kind === MediaKind.Audio) {
        throw new Error(`素材「${asset.name}」与轨道类型不匹配`);
      }
      if (!clipFitsSource(clip, asset, track.kind)) {
        throw new Error(`片段超出素材「${asset.name}」时长`);
      }
    }
  }
  if (composition.timeline.transitions?.length) {
    const clips = new Map(composition.timeline.clips.map((clip) => [clip.id, clip]));
    const keys = new Set<string>();
    for (const { clipIds, kind, range } of composition.timeline.transitions) {
      const location = transitionLocation(clips, tracks, clipIds);
      if (!location || !transitionOptions(location.track.kind).includes(kind)) throw new Error("过渡必须关联同轨重叠片段并匹配轨道类型");
      if (range && range.offset + range.duration > location.overlap.end - location.overlap.start) {
        throw new Error("过渡范围超出片段重叠区");
      }
      const key = transitionKey(...clipIds);
      if (keys.has(key)) throw new Error("同一对片段只可配置一个过渡");
      keys.add(key);
    }
  }
}
