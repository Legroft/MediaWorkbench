import { FPS, isFree, MediaKind, TrackKind } from "./project";
import type { Asset, Clip, Shot, Timeline, Track } from "./project";

export const visualTrack = (track: Track) =>
  track.kind === TrackKind.Video || track.kind === TrackKind.Reference || track.kind === TrackKind.Storyboard;

/** 在指定分镜轨下创建一条空的参考子轨。 */
export function newReferenceTrack(parentTrackId: string, tracks: Track[], kind?: MediaKind): Track {
  const base = kind === MediaKind.Image ? "参考图" : kind === MediaKind.Video ? "参考视频" : "参考";
  const names = new Set(tracks.filter((track) => track.parentTrackId === parentTrackId).map(({ name }) => name));
  let name = base;
  for (let count = 2; names.has(name); count++) name = `${base} ${count}`;
  return { id: crypto.randomUUID(), kind: TrackKind.Reference, parentTrackId, name, muted: false, disabled: false, locked: false };
}

/** 分镜父轨的素材优先使用落点可用的子轨。 */
export function freeReferenceTrack(timeline: Timeline, parentTrackId: string, span: Pick<Clip, "start" | "duration">) {
  return timeline.tracks.find((track) => track.parentTrackId === parentTrackId &&
    !track.locked && !track.disabled && isFree(timeline, { ...span, trackId: track.id }));
}

/** 按给定起点批量放入独立片段，有重叠时另开子轨，素材只按 ID 引用。 */
export function addReferenceClips(timeline: Timeline, assets: Asset[], placement: {
  parentTrackId: string; start: number; duration?: number; shotId?: string;
}) {
  const { parentTrackId, start, shotId } = placement;
  const tracks: Track[] = [];
  const clips: Clip[] = [];
  for (const asset of assets) {
    if (asset.kind === MediaKind.Audio) continue;
    const duration = Math.min(asset.duration || Infinity, placement.duration ?? (asset.duration || 3 * FPS));
    const clip = { id: crypto.randomUUID(), assetId: asset.id, start, duration, shotId,
      sourceStart: 0, caption: "", volume: 1, fadeIn: 0, fadeOut: 0 };
    const allTracks = [...timeline.tracks, ...tracks];
    const occupied = { tracks: allTracks, clips: [...timeline.clips, ...clips] };
    const available = freeReferenceTrack(occupied, parentTrackId, { start, duration });
    const target = available ?? newReferenceTrack(parentTrackId, allTracks, asset.kind);
    if (!available) tracks.push(target);
    clips.push({ ...clip, trackId: target.id });
  }
  return { tracks, clips };
}

/** 同一分镜可有多段参考剪辑。按片段时间提供去重的素材列表。 */
export function shotAssets(timeline: Timeline, shot: Shot, assets: Asset[]): Asset[] {
  const media = new Map(assets.map((asset) => [asset.id, asset]));
  const ids = new Set(timeline.clips.filter((clip) => clip.shotId === shot.id)
    .sort((a, b) => a.start - b.start).flatMap(({ assetId }) => assetId ? [assetId] : []));
  return [...ids].flatMap((id) => media.get(id) ?? []);
}

/** 在重叠镜头中优先选择最近开始的镜头，供参考子轨上的自由放置关联来源。 */
export function shotAt(shots: Shot[], trackId: string, frame: number): Shot | undefined {
  return shots.reduce<Shot | undefined>((current, shot) => shot.trackId === trackId &&
    shot.start <= frame && frame < shot.start + shot.duration && (!current || current.start <= shot.start) ? shot : current, undefined);
}
