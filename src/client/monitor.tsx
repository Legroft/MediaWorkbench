import {
  IconBackward, IconChevronLeft, IconChevronRight, IconClose, IconColumnsStroked, IconFile, IconForward,
  IconFullScreenStroked, IconLayers, IconPause, IconPlay, IconPlus,
  IconVolume2Stroked, IconVolumeSilentStroked,
} from "@douyinfe/semi-icons";
import { Button, Dropdown, Empty, Image, Slider, Space, Toast, Typography } from "@douyinfe/semi-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import type { RefObject } from "react";
import { FPS, MediaKind, TrackKind, TransitionKind } from "../shared/project";
import type { Asset, Clip, Timeline, Track, WorkspaceView } from "../shared/project";
import { visualTrack } from "../shared/references";
import { clipEffects, orderedClips, transitionProgress } from "../shared/transitions";
import type { ClipEffect } from "../shared/transitions";
import { ContextKind, contextTarget } from "./ai-context";
import { assetUrl } from "./api";
import { ActionHint, IconAction } from "./icon-action";
import { AssetGlyph } from "./media-thumbnail";
import { TRACK_DRAG_TYPE } from "./project-edit";

const { Text } = Typography;
const SEQUENCE_LABEL = "成片";
type PreviewSource = { asset: Asset; url: string; context: typeof ContextKind.Asset | typeof ContextKind.SharedAsset };

export function timecode(frame: number): string {
  const pair = (value: number) => String(value).padStart(2, "0");
  const rounded = Math.floor(frame);
  return [Math.floor(rounded / (FPS * 60)), Math.floor(rounded / FPS) % 60, rounded % FPS].map(pair).join(":");
}

function opacity(clip: Pick<Clip, "duration" | "fadeIn" | "fadeOut">, position: number): number {
  return Math.max(0, Math.min(1, clip.fadeIn ? position / clip.fadeIn : 1,
    clip.fadeOut ? (clip.duration - position) / clip.fadeOut : 1));
}

function FrameStep({ direction, frame, end, step }: {
  direction: -1 | 1; frame: number; end: number; step: (direction: -1 | 1) => void;
}) {
  const previous = direction === -1;
  return <IconAction size="small" label={previous ? "前一帧" : "后一帧"}
    icon={previous ? <IconChevronLeft /> : <IconChevronRight />}
    disabled={end <= 0 || (previous ? frame <= 0 : frame >= end - 1)} onClick={() => step(direction)} />;
}

export function Monitor({ workspace, timeline, frame, playing, seek, step, toggle, source, showSequence, setShowSequence,
  comparison, setComparison, previewEnd, sequenceEnd }: {
  workspace: WorkspaceView; timeline: Timeline; frame: number; playing: boolean;
  seek: (frame: number) => void; step: (direction: -1 | 1) => void; toggle: () => void; source?: PreviewSource;
  showSequence: boolean; setShowSequence: (value: boolean) => void;
  comparison: string[] | null; setComparison: (value: string[] | null) => void; previewEnd: number; sequenceEnd: number;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const [muted, setMuted] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const total = previewEnd;
  const position = frame === total && total ? total - 1 : frame;
  const sequencePosition = frame === sequenceEnd && sequenceEnd ? sequenceEnd - 1 : frame;
  const effects = useMemo(() => clipEffects(timeline), [timeline]);
  const sequence = <SequencePreview workspace={workspace} frame={frame}
    end={sequenceEnd} playing={playing} muted={muted} effects={effects} />;
  const sourcePreview = comparison === null && !showSequence ? source : undefined;
  const compareOptions = timeline.tracks.filter(visualTrack);
  const comparedTracks = (comparison ?? []).map((id) => compareOptions.find((track) => track.id === id)).filter((track) => track !== undefined);
  const addComparison = (id: string) => setComparison([...new Set([...(comparison ?? []), id])]);
  const remainingTracks = compareOptions.filter(({ id }) => !comparison?.includes(id));
  return <section className="panel monitor" aria-label="预览" data-compare-drop={dragOver || undefined}
    {...contextTarget(sourcePreview?.context ?? ContextKind.Preview, sourcePreview?.asset.id)}
    data-ai-frame={sourcePreview ? undefined : sequencePosition} data-ai-comparison-tracks={comparison?.join(",")}
    onDragOver={(event) => {
      if (!event.dataTransfer.types.includes(TRACK_DRAG_TYPE)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setDragOver(true);
    }} onDragLeave={(event) => {
      if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragOver(false);
    }} onDrop={(event) => {
      setDragOver(false);
      const id = event.dataTransfer.getData(TRACK_DRAG_TYPE);
      if (!compareOptions.some((track) => track.id === id)) return;
      event.preventDefault();
      addComparison(id);
    }}>
    {sourcePreview ? <SourceMonitor key={sourcePreview.asset.id} {...sourcePreview} /> : <>
      <div className={comparison === null ? "monitor-stage" : "monitor-stage compare-stage"} ref={stage}>
        {comparison !== null ? <section className="compare-workspace" aria-label="轨道对比">
          <div className="compare-toolbar">
            <ActionHint label="添加对比轨道" position="top">
              <Dropdown trigger="click" position="bottomRight" render={<Dropdown.Menu>
                {remainingTracks.map(({ id, name }) => <Dropdown.Item key={id} onClick={() => addComparison(id)}>{name}</Dropdown.Item>)}
              </Dropdown.Menu>}>
                <Button size="small" theme="light" aria-label="添加对比轨道" icon={<IconPlus />} disabled={!remainingTracks.length} />
              </Dropdown>
            </ActionHint>
          </div>
          <div className="compare-layout">
            <article className="compare-cell compare-final" aria-label={SEQUENCE_LABEL} {...contextTarget(ContextKind.Preview)}>
              <div className="compare-cell-bar"><Text strong size="small">{SEQUENCE_LABEL}</Text></div>
              <div className="compare-screen">{sequence}</div>
            </article>
            <div className="compare-tracks">
              {comparedTracks.length ? <div className="compare-grid">
                {comparedTracks.map((track) => <TrackComparison key={track.id} track={track} workspace={workspace}
                  position={position} playing={playing} effects={effects}
                  remove={() => setComparison(comparison.filter((id) => id !== track.id))} />)}
              </div> : <div className="compare-empty">
                <Empty image={<IconColumnsStroked size="large" />} description="拖入轨道进行对比" />
              </div>}
            </div>
          </div>
        </section> : <div className="monitor-screen">{sequence}</div>}
      </div>
      <div className="monitor-controls">
        <Text className="timecode" size="small">{timecode(frame)} <span className="timecode-total">/ {timecode(total)}</span></Text>
        <Space spacing={5} className="monitor-transport">
          <IconAction size="small" label="回到起点" icon={<IconBackward />}
            disabled={!total} onClick={() => seek(0)} />
          <FrameStep direction={-1} frame={frame} end={total} step={step} />
          <IconAction size="small" theme="light" label={playing ? "暂停" : "播放"}
            icon={playing ? <IconPause /> : <IconPlay />} disabled={!total} onClick={toggle} />
          <FrameStep direction={1} frame={frame} end={total} step={step} />
          <IconAction size="small" label="跳到结尾" icon={<IconForward />}
            disabled={!total} onClick={() => seek(total)} />
        </Space>
        <Space spacing={4} className="monitor-actions">
          <IconAction size="small" label={muted ? "取消预览静音" : "预览静音"} aria-pressed={muted}
            icon={muted ? <IconVolumeSilentStroked /> : <IconVolume2Stroked />} onClick={() => setMuted(!muted)} />
          <IconAction size="small" label="全屏预览" icon={<IconFullScreenStroked />}
            disabled={(!total && !comparedTracks.length) || !document.fullscreenEnabled}
            onClick={() => void stage.current?.requestFullscreen().catch(() => Toast.error("无法切换到全屏预览"))} />
        </Space>
      </div>
    </>}
    <div className="monitor-switch">
      {source && comparison === null && <IconAction size="small" label={sourcePreview ? "预览时间线" : "预览源素材"}
        icon={sourcePreview ? <IconLayers /> : <IconFile />} onClick={() => setShowSequence(Boolean(sourcePreview))} />}
      <IconAction size="small" label={comparison === null ? "轨道对比" : "退出轨道对比"} icon={<IconColumnsStroked />}
        aria-pressed={comparison !== null} theme={comparison === null ? "borderless" : "light"}
        onClick={() => setComparison(comparison === null ? [] : null)} />
    </div>
  </section>;
}

/** 普通预览与固定的成片区域共用合成逻辑，参考轨单独用于对比。 */
function SequencePreview({ workspace, frame, end, playing, muted, effects }: {
  workspace: WorkspaceView; frame: number; end: number; playing: boolean; muted: boolean; effects: Map<string, ClipEffect[]>;
}) {
  const position = frame === end && end ? end - 1 : frame;
  const { timeline } = workspace.composition;
  const active = timeline.tracks.flatMap((track) => {
    if (track.disabled || track.kind === TrackKind.Reference) return [];
    return activeTrackClips(timeline, track.id, position).map((clip) =>
      ({ track, clip, asset: workspace.assets.find((item) => item.id === clip.assetId) }));
  });
  return <>
    {!end && <Empty className="monitor-empty" image={<AssetGlyph kind={MediaKind.Video} />} description="时间线暂无片段" />}
    {active.filter(({ track }) => track.kind !== TrackKind.Captions).map(({ asset, clip, track }) => asset &&
      <MonitorLayer key={clip.id} asset={asset} src={assetUrl(workspace, asset.id)} clip={clip}
        effects={effects.get(clip.id)}
        position={position - clip.start} playing={playing && frame < end}
        visible={track.kind === TrackKind.Video} muted={track.muted || muted} />)}
    {active.filter(({ track }) => track.kind === TrackKind.Captions).map(({ clip }) =>
      <div className="monitor-caption" key={clip.id} style={{ opacity: opacity(clip, position - clip.start) }}>{clip.caption}</div>)}
  </>;
}

function activeTrackClips(timeline: Timeline, trackId: string, frame: number) {
  return orderedClips(timeline.clips.filter((clip) => clip.trackId === trackId && clip.start <= frame && frame < clip.start + clip.duration));
}

/** 对比画面共用播放头，各自按轨道读取画面，参考画面始终静音。 */
function TrackComparison({ track, workspace, position, playing, remove, effects }: {
  track: Track; workspace: WorkspaceView; position: number; playing: boolean; remove: () => void; effects: Map<string, ClipEffect[]>;
}) {
  const { timeline } = workspace.composition;
  const hidden = track.disabled || timeline.tracks.some(({ id, disabled }) => id === track.parentTrackId && disabled);
  const active = track.kind === TrackKind.Storyboard ? timeline.tracks
    .filter(({ parentTrackId, disabled }) => parentTrackId === track.id && !disabled)
    .reduceRight<Clip[]>((current, child) => current.length ? current : activeTrackClips(timeline, child.id, position), [])
    : activeTrackClips(timeline, track.id, position);
  return <article className="compare-cell" aria-label={track.name} data-comparison-track={track.id}
    {...contextTarget(ContextKind.Track, track.id)} data-ai-frame={position} data-ai-preview-clip-id={hidden ? undefined : active.at(-1)?.id}>
    <div className="compare-cell-bar">
      <Text size="small" ellipsis>{track.name}</Text>
      <IconAction size="small" label={`移除对比 · ${track.name}`} icon={<IconClose />} onClick={remove} />
    </div>
    <div className="compare-screen">
      {!hidden && active.length
        ? active.map((clip) => {
          const asset = workspace.assets.find(({ id }) => id === clip.assetId);
          return asset && <MonitorLayer key={clip.id} asset={asset} src={assetUrl(workspace, asset.id)} clip={clip}
            effects={effects.get(clip.id)} position={position - clip.start} playing={playing} visible muted />;
        })
        : <div className="monitor-empty"><Text type="tertiary" size="small">{hidden ? "轨道已隐藏" : "此处无画面"}</Text></div>}
    </div>
  </article>;
}

function SourceMonitor({ url, asset, context }: PreviewSource) {
  const media = useRef<HTMLMediaElement>(null);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  function seekSource(frame: number) {
    const element = media.current;
    if (!element?.readyState) return;
    element.currentTime = frame / FPS;
    setPosition(frame);
  }
  function stepSource(direction: -1 | 1) {
    const element = media.current;
    if (!element?.readyState) return;
    const frame = Math.round(element.currentTime * FPS);
    element.pause();
    seekSource(Math.max(0, Math.min(asset.duration - 1, frame + direction)));
  }
  const events = {
    onPlay: () => setPlaying(true), onPause: () => setPlaying(false), onEnded: () => setPlaying(false),
    onTimeUpdate: (event: React.SyntheticEvent<HTMLMediaElement>) => setPosition(Math.round(event.currentTarget.currentTime * FPS)),
  };
  return <>
    <div className="monitor-stage" {...contextTarget(context, asset.id)} data-ai-source-frame={position}>
      <div className="monitor-screen">
      {asset.kind === MediaKind.Image ? <Image src={url} preview={false} width="100%" height="100%"
        alt={asset.name} imgStyle={{ objectFit: "contain" }} /> :
        asset.kind === MediaKind.Video ? <video ref={media as RefObject<HTMLVideoElement>} src={url} playsInline
          className="monitor-media" preload="metadata" {...events} /> :
          <div className="monitor-empty"><AssetGlyph kind={MediaKind.Audio} />
            <audio ref={media as RefObject<HTMLAudioElement>} src={url} preload="metadata" {...events} /></div>}
    </div></div>
    {asset.kind !== MediaKind.Image && <div className="source-controls">
      <Space spacing={4}>
        {asset.kind === MediaKind.Video && <FrameStep direction={-1} frame={position} end={asset.duration} step={stepSource} />}
        <IconAction size="small" theme="light" label={playing ? "暂停素材" : "播放素材"} icon={playing ? <IconPause /> : <IconPlay />}
          onClick={() => { if (playing) media.current?.pause(); else void media.current?.play().catch(() => {}); }} />
        {asset.kind === MediaKind.Video && <FrameStep direction={1} frame={position} end={asset.duration} step={stepSource} />}
      </Space>
      <Slider aria-label="素材播放进度" value={Math.min(position, asset.duration)} min={0} max={Math.max(1, asset.duration)}
        tipFormatter={(value) => timecode(Number(value))}
        onChange={(value) => seekSource(Number(value))} />
      <Text className="timecode" size="small">{timecode(position)}</Text>
    </div>}
  </>;
}

function MonitorLayer({ asset, src, clip, position, playing, visible, muted, effects = [] }: {
  asset: Asset; src: string; clip: Clip; effects?: ClipEffect[];
  position: number; playing: boolean; visible: boolean; muted: boolean;
}) {
  const media = useRef<HTMLMediaElement>(null);
  const holding = visible && asset.kind === MediaKind.Video && clip.sourceStart + position >= asset.duration;
  const target = (holding ? asset.duration : clip.sourceStart + position) / FPS;
  const active = playing && !holding;
  const fade = opacity(clip, position);
  const style = { opacity: fade, clipPath: undefined as string | undefined };
  let gain = fade;
  let left = 0, right = 0;
  const frame = clip.start + position;
  for (const effect of effects) {
    if (frame < effect.overlapStart || frame >= effect.overlapEnd) continue;
    const progress = transitionProgress(effect, frame);
    if (effect.kind === TransitionKind.Cut && frame < effect.start) style.opacity = 0;
    if (effect.kind === TransitionKind.Dissolve) style.opacity *= progress;
    if (effect.kind === TransitionKind.WipeLeft) left = Math.max(left, 1 - progress);
    if (effect.kind === TransitionKind.WipeRight) right = Math.max(right, 1 - progress);
    if (effect.kind === TransitionKind.Crossfade) gain *= effect.outgoing ? 1 - progress : progress;
  }
  if (left || right) style.clipPath = `inset(0 ${right * 100}% 0 ${left * 100}%)`;
  useEffect(() => {
    const element = media.current;
    if (!element) return;
    const sync = () => {
      // 定格时定位到浏览器可解码的最后一帧，并让时间线继续前进。
      const mediaTime = holding && Number.isFinite(element.duration) ? Math.max(0, element.duration - 0.001) : target;
      if (element.readyState && Math.abs(element.currentTime - mediaTime) > (holding ? 0.001 : active ? 0.18 : 0.012)) element.currentTime = mediaTime;
      element.volume = holding ? 0 : Math.min(1, clip.volume * gain);
      if (active && element.paused) void element.play().catch(() => {});
      if (!active && !element.paused) element.pause();
    };
    sync();
    element.addEventListener("loadedmetadata", sync);
    return () => element.removeEventListener("loadedmetadata", sync);
  }, [target, active, holding, clip.volume, gain]);
  if (asset.kind === MediaKind.Image) return <div className="monitor-media image-layer" style={style} data-preview-clip={clip.id}>
    <Image src={src} alt="" width="100%" height="100%" preview={false} imgStyle={{ objectFit: "contain" }} />
  </div>;
  if (!visible) return <audio ref={media as RefObject<HTMLAudioElement>} src={src} muted={muted} preload="metadata" data-preview-clip={clip.id} />;
  return <video ref={media as RefObject<HTMLVideoElement>} src={src} style={style} data-preview-clip={clip.id}
    className="monitor-media" playsInline muted={muted || holding} preload="auto" />;
}
