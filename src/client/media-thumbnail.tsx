import { IconImage, IconMusicNoteStroked, IconVideo } from "@douyinfe/semi-icons";
import { Image } from "@douyinfe/semi-ui";
import { MediaKind } from "../shared/project";
import type { Asset, WorkspaceView } from "../shared/project";
import { assetPreviewUrl, assetUrl, sharedAssetUrl } from "./api";

export function AssetGlyph({ kind }: { kind: MediaKind }) {
  if (kind === MediaKind.Video) return <IconVideo size="large" />;
  if (kind === MediaKind.Audio) return <IconMusicNoteStroked size="large" />;
  return <IconImage size="large" />;
}

/** 图片保留原图，视频使用本机服务提取的预览帧。 */
export function MediaThumbnail({ workspace, asset }: { workspace?: WorkspaceView; asset: Asset }) {
  const glyph = <AssetGlyph kind={asset.kind} />;
  if (asset.kind === MediaKind.Audio) return glyph;
  const src = workspace
    ? (asset.kind === MediaKind.Image ? assetUrl(workspace, asset.id) : assetPreviewUrl(workspace, asset.id))
    : `${sharedAssetUrl(asset.id)}${asset.kind === MediaKind.Video ? "/preview" : ""}`;
  return <Image src={src} alt="" preview={false} loading="lazy" draggable={false}
    width="100%" height="100%" imgStyle={{ objectFit: "cover" }} placeholder={glyph} fallback={glyph} />;
}
