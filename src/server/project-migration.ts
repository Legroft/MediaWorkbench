import { z } from "zod";
import { DEFAULT_STORYBOARD_TRACK, MediaKind, PROJECT_FORMAT, compositionSchema, documentSchema, projectAssetSchema,
  sharedAssetSchema, shotSchema } from "../shared/project";
import type { Asset, Composition, ProjectDocument } from "../shared/project";
import { addReferenceClips, shotAt } from "../shared/references";

const originalFormat = z.object({ format: z.literal(1) });
const legacyAssets = z.array(projectAssetSchema.extend({ sharedId: sharedAssetSchema.shape.sharedId.optional() }));
const legacyShotSchema = shotSchema.extend({ frameAssetId: shotSchema.shape.id.nullable(), videoAssetId: shotSchema.shape.id.nullable() });
const originalComposition = compositionSchema.extend({ shots: z.array(legacyShotSchema.omit({ trackId: true, start: true })) });
const legacyComposition = compositionSchema.extend({ shots: z.array(legacyShotSchema) });
const legacyDocument = documentSchema.extend({
  composition: legacyComposition,
  versions: z.array(documentSchema.shape.versions.element.extend({ composition: legacyComposition })),
}).strip();
const originalDocument = legacyDocument.extend({
  format: originalFormat.shape.format,
  assets: legacyAssets,
  composition: originalComposition,
  versions: z.array(documentSchema.shape.versions.element.extend({ composition: originalComposition })),
});
const copiedFormat = z.object({ format: z.literal(2) });
const copiedAssetDocument = legacyDocument.extend({ format: copiedFormat.shape.format, assets: legacyAssets });
const referenceFormat = z.object({ format: z.literal(3) });
const referenceDocument = legacyDocument.extend({ format: referenceFormat.shape.format });

/** 旧分镜的素材引用迁为参考剪辑，已有剪辑、剪辑时序和历史版本一并保留。 */
export function migrateProject(saved: unknown): { document: ProjectDocument; migrated: boolean } {
  if (referenceFormat.safeParse(saved).success) {
    const previous = referenceDocument.parse(saved);
    return { migrated: true, document: {
      ...previous, format: PROJECT_FORMAT, composition: upgradeReferences(previous.composition, previous.assets),
      versions: previous.versions.map((version) => ({ ...version, composition: upgradeReferences(version.composition, previous.assets) })),
    } };
  }
  if (copiedFormat.safeParse(saved).success) {
    const copied = copiedAssetDocument.parse(saved);
    const assets = copied.assets.map(asProjectAsset);
    return { migrated: true, document: {
      ...copied, format: PROJECT_FORMAT, assets, composition: upgradeReferences(copied.composition, assets),
      versions: copied.versions.map((version) => ({ ...version, composition: upgradeReferences(version.composition, assets) })),
    } };
  }
  if (!originalFormat.safeParse(saved).success) return { document: documentSchema.strip().parse(saved), migrated: false };
  const document = originalDocument.parse(saved);
  const assets = document.assets.map(asProjectAsset);
  const upgrade = (composition: z.infer<typeof originalComposition>): Composition => {
    const ids = new Set(composition.timeline.tracks.map(({ id }) => id));
    let trackId = DEFAULT_STORYBOARD_TRACK.id;
    while (ids.has(trackId)) trackId += "-s";
    let frame = 0;
    const shots = composition.shots.map((shot) => {
      const start = frame;
      frame += shot.duration;
      return { ...shot, trackId, start };
    });
    return upgradeReferences({ ...composition, shots, timeline: {
      ...composition.timeline, tracks: [{ ...DEFAULT_STORYBOARD_TRACK, id: trackId }, ...composition.timeline.tracks],
    } }, assets);
  };
  return { migrated: true, document: {
    ...document, format: PROJECT_FORMAT, assets, composition: upgrade(document.composition),
    versions: document.versions.map((version) => ({ ...version, composition: upgrade(version.composition) })),
  } };
}

function upgradeReferences(composition: z.infer<typeof legacyComposition>, assets: Asset[]): Composition {
  const { timeline } = composition;
  const media = new Map(assets.map((asset) => [asset.id, asset]));
  const shots = composition.shots.map(({ frameAssetId, videoAssetId, ...shot }) => {
    const children = new Set(timeline.tracks.filter(({ parentTrackId }) => parentTrackId === shot.trackId).map(({ id }) => id));
    const missing: Asset[] = [];
    for (const [assetId, kind] of [[frameAssetId, MediaKind.Image], [videoAssetId, MediaKind.Video]] as const) {
      if (!assetId) continue;
      const asset = media.get(assetId);
      if (asset?.kind !== kind) throw new Error(`找不到匹配的素材 ${assetId}`);
      const candidates = timeline.clips.filter((clip) => !clip.shotId && clip.assetId === assetId && children.has(clip.trackId));
      const unique = candidates.length === 1 && !composition.shots.some((other) => other.id !== shot.id &&
        other.trackId === shot.trackId && (other.frameAssetId === assetId || other.videoAssetId === assetId));
      const existing = candidates.find((clip) => clip.start === shot.start) ??
        candidates.find((clip) => clip.start < shot.start + shot.duration && clip.start + clip.duration > shot.start) ??
        (unique ? candidates[0] : undefined);
      if (existing) existing.shotId = shot.id;
      else missing.push(asset);
    }
    const added = addReferenceClips(timeline, missing, {
      parentTrackId: shot.trackId, shotId: shot.id, start: shot.start, duration: shot.duration,
    });
    timeline.tracks.push(...added.tracks);
    timeline.clips.push(...added.clips);
    return shot;
  });
  const parents = new Map(timeline.tracks.map(({ id, parentTrackId }) => [id, parentTrackId]));
  for (const clip of timeline.clips) {
    const parent = parents.get(clip.trackId);
    if (parent && !clip.shotId) clip.shotId = shotAt(shots, parent, clip.start)?.id;
  }
  return { ...composition, shots };
}

function asProjectAsset({ sharedId: _copiedFrom, ...asset }: z.infer<typeof legacyAssets.element>) {
  return asset;
}
