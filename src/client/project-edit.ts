import { DEFAULT_STORYBOARD_TRACK, FPS, isFree, MediaKind, Operation, supportsFinalFrameHold, TrackKind } from "../shared/project";
import type { Asset, Clip, Composition, Shot, Timeline, Track, WorkspaceView } from "../shared/project";
import { freeReferenceTrack, newReferenceTrack, shotAt } from "../shared/references";

export const SelectionKind = { Project: "project", Asset: "asset", SharedAsset: "sharedAsset", Person: "person", Shot: "shot", Clip: "clip", Track: "track" } as const;
export type Selection = { kind: typeof SelectionKind.Project } |
  { kind: Exclude<(typeof SelectionKind)[keyof typeof SelectionKind], typeof SelectionKind.Project>; id: string };
export type Edit = (operations: Operation[] | ((latest: WorkspaceView) => Operation[])) => Promise<void>;
export const TRACK_LABEL: Record<TrackKind, string> = {
  storyboard: "分镜轨", reference: "参考子轨", video: "视频轨", audio: "音频轨", captions: "字幕轨",
};
export const MEDIA_LABEL: Record<MediaKind, string> = { video: "视频", audio: "音频", image: "图片" };
export const MEDIA_DRAG_TYPE = "application/x-workbench-asset";
export const TRACK_DRAG_TYPE = "application/x-workbench-track";
export const MEDIA_ACCEPT = ".png,.jpg,.jpeg,.webp,.mp4,.mov,.webm,.m4v,.wav,.mp3,.m4a,.aac,.flac,.ogg";

export const framesToSeconds = (frames: number) => Number((frames / FPS).toFixed(3));
export const secondsToFrames = (seconds: number) => Math.round(Math.max(0, seconds) * FPS);
const defaultMediaTrack = (asset: Asset) => asset.kind === MediaKind.Audio ? TrackKind.Audio : TrackKind.Video;
export const assetClipDuration = (asset: Asset) => asset.duration || 3 * FPS;

export function newShot(number: number, trackId: string, start: number): Shot {
  return {
    id: crypto.randomUUID(), title: `镜头 ${number}`, description: "", prompt: "", motionPrompt: "",
    trackId, start, duration: 3 * FPS, personIds: [],
  };
}

/** 同轨有重叠时分行绘制，各镜头和片段仍可独立选中。 */
export function stackTimelineItems<T extends Pick<Clip, "start" | "duration">>(items: T[]) {
  const ends: number[] = [];
  const positioned = [...items].sort((a, b) => a.start - b.start).map((item) => {
    const available = ends.findIndex((end) => end <= item.start);
    const row = available < 0 ? ends.length : available;
    ends[row] = item.start + item.duration;
    return { item, row };
  });
  return { items: positioned, rows: Math.max(1, ends.length) };
}

export function newTrack(kind: Exclude<TrackKind, typeof TrackKind.Reference>, tracks: Track[]): Track {
  const prefix = { storyboard: `${DEFAULT_STORYBOARD_TRACK.name} `, video: "V", audio: "A", captions: "字幕 " }[kind];
  const names = new Set(tracks.map(({ name }) => name));
  let sequence = kind === TrackKind.Storyboard ? 2 : 1;
  while (names.has(prefix + sequence)) sequence += 1;
  const name = kind === TrackKind.Storyboard && !tracks.some((track) => track.kind === kind)
    ? DEFAULT_STORYBOARD_TRACK.name : prefix + sequence;
  return { id: crypto.randomUUID(), kind, name, muted: false, disabled: false, locked: false };
}

export function acceptsAsset(track: Track, asset: Asset): boolean {
  return !track.locked && !track.disabled && (track.kind === TrackKind.Video || track.kind === TrackKind.Reference ? asset.kind !== MediaKind.Audio :
    track.kind === TrackKind.Audio && asset.hasAudio);
}

export function trackEnd(timeline: Timeline, trackId: string): number {
  return timeline.clips.reduce((end, clip) => clip.trackId === trackId ? Math.max(end, clip.start + clip.duration) : end, 0);
}

/** 剪辑保留自己的时间。移到其他父组时按落点关联镜头，移到成片轨时解除参考来源。 */
export function linkReferenceClip(composition: Composition, clip: Clip, originTrackId?: string): Clip {
  const target = composition.timeline.tracks.find(({ id }) => id === clip.trackId);
  if (!target?.parentTrackId) {
    delete clip.shotId;
    return clip;
  }
  const origin = composition.timeline.tracks.find(({ id }) => id === originTrackId);
  if (origin?.parentTrackId !== target.parentTrackId) {
    clip.shotId = shotAt(composition.shots, target.parentTrackId, clip.start)?.id;
  }
  return clip;
}

export function fitFades(clip: Clip): Clip {
  const fadeIn = Math.min(clip.fadeIn, clip.duration);
  return { ...clip, fadeIn, fadeOut: Math.min(clip.fadeOut, clip.duration - fadeIn) };
}

export type InsertOptions = Partial<Pick<Clip, "trackId" | "start" | "duration" | "sourceStart" | "volume" | "fadeIn" | "fadeOut">>;

export function insertAsset(workspace: WorkspaceView, asset: Asset, options?: InsertOptions): { clip: Clip; operations: Operation[] } {
  const timeline = workspace.composition.timeline;
  const preferredKind = defaultMediaTrack(asset);
  const id = crypto.randomUUID();
  const createClip = (trackId: string, kind: TrackKind): Clip => {
    const hold = supportsFinalFrameHold(asset, kind);
    const sourceStart = asset.kind === MediaKind.Image ? 0 :
      Math.min(Math.max(0, asset.duration - (hold ? 0 : 1)), options?.sourceStart ?? 0);
    const available = hold || asset.kind === MediaKind.Image ? Infinity : asset.duration - sourceStart;
    return { id, trackId, assetId: asset.id, start: options?.start ?? trackEnd(timeline, trackId), sourceStart,
      duration: Math.min(available, options?.duration ?? (asset.kind === MediaKind.Image ? assetClipDuration(asset) : Math.max(1, asset.duration - sourceStart))),
      volume: options?.volume ?? 1, caption: "", fadeIn: options?.fadeIn ?? 0, fadeOut: options?.fadeOut ?? 0 };
  };
  const target = options?.trackId ? timeline.tracks.find(({ id }) => id === options.trackId) :
    timeline.tracks.find((track) => track.kind === preferredKind && acceptsAsset(track, asset) &&
      (options?.start === undefined || isFree(timeline, createClip(track.id, track.kind))));
  if (options?.trackId && (!target || !acceptsAsset(target, asset))) throw new Error("素材与目标轨道不匹配");
  const track = target ?? newTrack(preferredKind, timeline.tracks);
  const clip = linkReferenceClip(workspace.composition, fitFades(createClip(track.id, track.kind)));
  return { clip, operations: insertOperations(clip, target ? undefined : track) };
}

export type AssetDropTarget = { trackId?: string; shotId?: string; start: number };
export type NewClipTrack = { afterTrackId?: string } & (
  { kind: typeof TrackKind.Reference; parentTrackId: string } |
  { kind: typeof TrackKind.Video | typeof TrackKind.Audio | typeof TrackKind.Captions }
);
type DropSpan = Pick<Clip, "start" | "duration">;
type AssetDropPlan = DropSpan & { track?: Track; newTrack?: NewClipTrack; shotId?: string };

/** 参考片段移到空白区时，新增子轨仍属于原分镜组。 */
export function newTrackForClip(timeline: Timeline, trackId: string): NewClipTrack | undefined {
  const track = timeline.tracks.find(({ id }) => id === trackId);
  if (!track || track.kind === TrackKind.Storyboard) return;
  if (track.kind === TrackKind.Reference) {
    if (!track.parentTrackId) return;
    const last = timeline.tracks.filter(({ parentTrackId }) => parentTrackId === track.parentTrackId).at(-1);
    return { kind: track.kind, parentTrackId: track.parentTrackId, afterTrackId: last?.id };
  }
  return { kind: track.kind };
}

/** 预览与实际投放共用落位规则。直接拖进媒体轨时，按原位置加入重叠片段。 */
export function planAssetDrop(timeline: Timeline, asset: Asset, target: AssetDropTarget): AssetDropPlan | undefined {
  const { tracks } = timeline;
  const span = { start: target.start, duration: assetClipDuration(asset) };
  if (!target.trackId) return { ...span, newTrack: { kind: defaultMediaTrack(asset) } };
  const track = tracks.find(({ id }) => id === target.trackId);
  if (!track || track.locked || track.disabled) return undefined;
  if (track.kind === TrackKind.Storyboard) {
    if (asset.kind === MediaKind.Audio) return undefined;
    const child = freeReferenceTrack(timeline, track.id, span);
    if (child) return { ...span, track: child, shotId: target.shotId };
    const last = tracks.filter(({ parentTrackId }) => parentTrackId === track.id).at(-1);
    return { ...span, shotId: target.shotId, newTrack: {
      kind: TrackKind.Reference, parentTrackId: track.id, afterTrackId: last?.id ?? track.id,
    } };
  }
  if (track.kind === TrackKind.Captions || !acceptsAsset(track, asset)) return undefined;
  return { ...span, track };
}

/** 同一笔编辑创建轨道并放入片段，插入位置与轨道顺序一并保存。 */
export function placeOnNewTrack(composition: Composition, clip: Clip, destination: NewClipTrack, assetKind?: MediaKind) {
  const { timeline } = composition;
  const track = destination.kind === TrackKind.Reference
    ? newReferenceTrack(destination.parentTrackId, timeline.tracks, assetKind)
    : newTrack(destination.kind, timeline.tracks);
  const tracks = [...timeline.tracks];
  const index = destination.afterTrackId ? tracks.findIndex(({ id }) => id === destination.afterTrackId) : -1;
  tracks.splice(index === -1 ? tracks.length : index + 1, 0, track);
  const moved = linkReferenceClip({ ...composition, timeline: { ...timeline, tracks } }, { ...clip, trackId: track.id }, clip.trackId);
  const clips = timeline.clips.some(({ id }) => id === moved.id)
    ? timeline.clips.map((item) => item.id === moved.id ? moved : item) : [...timeline.clips, moved];
  return { clip: moved, track, timeline: { ...timeline, tracks, clips } };
}

/** 投放不移动原有片段。图片、视频和音频都按自己的可用时长落位。 */
export function dropAsset(workspace: WorkspaceView, asset: Asset, target: AssetDropTarget) {
  const composition = workspace.composition;
  const plan = planAssetDrop(composition.timeline, asset, target);
  if (!plan) throw new Error("素材与目标轨道不匹配");
  const draft: Clip = {
    id: crypto.randomUUID(), trackId: plan.track?.id ?? "", assetId: asset.id, start: plan.start,
    duration: plan.duration, sourceStart: 0, volume: 1, caption: "", fadeIn: 0, fadeOut: 0,
  };
  const added = plan.newTrack && placeOnNewTrack(composition, draft, plan.newTrack, asset.kind);
  const clip = added ? added.clip : linkReferenceClip(composition, draft);
  const shotId = plan.shotId && composition.shots.find(({ id, trackId }) => id === plan.shotId && trackId === target.trackId)?.id;
  if (shotId) clip.shotId = shotId;
  const operations: Operation[] = added ? [{ type: Operation.Timeline, timeline: added.timeline }] : insertOperations(clip);
  return { clip, operations, parentTrackId: (added ? added.track : plan.track)?.parentTrackId };
}

export function insertCaption(timeline: Timeline, frame: number): { clip: Clip; operations: Operation[] } {
  const target = timeline.tracks.find((track) => track.kind === TrackKind.Captions && !track.locked && !track.disabled);
  const track = target ?? newTrack(TrackKind.Captions, timeline.tracks);
  const duration = 2 * FPS;
  let start = frame;
  for (const clip of [...timeline.clips].sort((a, b) => a.start - b.start)) {
    if (clip.trackId === track.id && start < clip.start + clip.duration && start + duration > clip.start) start = clip.start + clip.duration;
  }
  const clip: Clip = {
    id: crypto.randomUUID(), trackId: track.id, assetId: null, start, sourceStart: 0, duration,
    volume: 1, caption: "字幕", fadeIn: 0, fadeOut: 0,
  };
  return { clip, operations: insertOperations(clip, target ? undefined : track) };
}

function insertOperations(clip: Clip, newTrack?: Track): Operation[] {
  const operations: Operation[] = [];
  if (newTrack) operations.push({ type: Operation.PutTracks, tracks: [newTrack] });
  operations.push({ type: Operation.PutClips, clips: [clip] });
  return operations;
}
