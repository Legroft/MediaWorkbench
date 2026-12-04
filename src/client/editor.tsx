import {
  IconAlignHCenterStroked, IconChevronDown, IconChevronRight, IconCommand, IconDelete, IconEyeClosedStroked, IconEyeOpenedStroked, IconLayers, IconLock, IconMinusCircleStroked,
  IconExpand, IconImage, IconMusicNoteStroked, IconPlus, IconPlusCircleStroked, IconRedo, IconScissors, IconScissorsStroked, IconText, IconUndo,
  IconVideo, IconVolume2Stroked, IconVolumeSilentStroked,
} from "@douyinfe/semi-icons";
import { Button, Dropdown, Modal, Slider, Space } from "@douyinfe/semi-ui";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, DragEvent, MouseEvent, PointerEvent } from "react";
import { clipFitsSource, FPS, isFree, MediaKind, Operation, sourcePlaybackFrames, supportsFinalFrameHold, TrackKind, timelineEnd } from "../shared/project";
import type { Asset, Clip, GenerationRequest, SharedAsset, Shot, Track, WorkflowKind, WorkspaceView } from "../shared/project";
import { addReferenceClips, newReferenceTrack, shotAssets, shotAt, visualTrack } from "../shared/references";
import { orderedClips } from "../shared/transitions";
import { assetUrl, assetWaveformUrl, sharedAssetUrl } from "./api";
import { ContextKind, contextTarget } from "./ai-context";
import { useCtrlWheelZoom } from "./ctrl-wheel-zoom";
import { editorShortcut, SHORTCUTS } from "./editor-shortcuts";
import { Inspector, InspectorHeader } from "./inspector";
import type { SharedAssetActions } from "./inspector";
import { ActionHint, IconAction } from "./icon-action";
import { Library } from "./library";
import { MediaThumbnail } from "./media-thumbnail";
import { Monitor } from "./monitor";
import { useRulerScrub } from "./ruler-scrub";
import { snapCandidates } from "./timeline-snap";
import { TimelineTransitions } from "./timeline-transitions";
import {
  acceptsAsset, assetClipDuration, dropAsset, fitFades, framesToSeconds, insertAsset, insertCaption, linkReferenceClip, MEDIA_DRAG_TYPE,
  newShot, newTrack, newTrackForClip, placeOnNewTrack, planAssetDrop, SelectionKind, stackTimelineItems, TRACK_DRAG_TYPE, TRACK_LABEL,
} from "./project-edit";
import type { AssetDropTarget, Edit, InsertOptions, Selection } from "./project-edit";

const FULL_MINIMUM = 12 * FPS;
const MIN_ZOOM = 36;
const BASE_ZOOM = 72;
const MAX_ZOOM = 320;
const CLIP_DRAG_THRESHOLD = 3;
const SNAPPING_KEY = "media-workbench:timeline-snapping";
const COLLAPSED_TRACKS_KEY = "media-workbench:collapsed-tracks";
const DragMode = { Move: "move", Left: "left", Right: "right" } as const;
const TimelineTool = { Pointer: "pointer", Razor: "razor" } as const;
type DragMode = (typeof DragMode)[keyof typeof DragMode];
const trackIcon = { storyboard: IconLayers, reference: IconImage, video: IconVideo, audio: IconMusicNoteStroked, captions: IconText };
type TimelineItem = Clip | Shot;
const isClip = (item: TimelineItem): item is Clip => "assetId" in item;
type Drag = {
  initial: TimelineItem; result: TimelineItem; clientX: number; clientY: number; pointer: number; mode: DragMode;
  scrollLeft: number; moved: boolean; createsTrack?: boolean;
};
type AddReferences = (assetIds: string[], target: { shotId?: string; trackId?: string; start?: number }) => Promise<void>;
type DropPreview = { start: number; duration: number; top: number; newKind?: TrackKind; guide?: number; overlaps?: boolean };
type EditorProps = {
  workspace: WorkspaceView; selection: Selection; select: (value: Selection) => void; edit: Edit;
  undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean;
  onImport: (files: File[]) => void; importing: boolean;
  rename: (id: string, name: string) => void; onWorkflow: (kind: WorkflowKind) => void;
  onGenerate: (input: GenerationRequest) => void; generating: boolean;
  inspectorHidden: boolean; toggleInspector: () => void; sharedAssets: SharedAsset[]; sharedActions: SharedAssetActions;
};

/** 用相同的裁切边界处理原始位置和吸附位置，保持素材入点与淡入淡出有效。 */
function placeItem(base: TimelineItem, trackId: string, mode: DragMode, shift: number, sourceDuration: number, hold = false): TimelineItem {
  const result = { ...base, trackId };
  if (mode === DragMode.Move) {
    result.start = Math.max(0, base.start + shift);
  } else if (mode === DragMode.Left) {
    const sourceLimit = isClip(base) && sourceDuration !== Infinity ? -base.sourceStart : -Infinity;
    const movement = Math.max(-base.start, sourceLimit, Math.min(shift, base.duration - 1));
    result.start += movement;
    result.duration -= movement;
    if (isClip(result) && sourceDuration !== Infinity) result.sourceStart = Math.min(sourceDuration, result.sourceStart + movement);
  } else {
    const available = hold ? Infinity : sourceDuration - (isClip(base) ? base.sourceStart : 0);
    result.duration = Math.min(available, Math.max(1, base.duration + shift));
  }
  return isClip(result) ? fitFades(result) : result;
}

function extendItem(workspace: WorkspaceView, item: TimelineItem, to: number): TimelineItem | undefined {
  const { timeline } = workspace.composition;
  const track = timeline.tracks.find(({ id }) => id === item.trackId);
  if (!track || track.locked || (!isClip(item) && track.disabled)) return;
  const end = item.start + item.duration;
  if (to >= item.start && to <= end) return;
  const left = to < item.start;
  let edge = to;
  if (track.kind === TrackKind.Captions) {
    // 字幕轨保持现有空隙上限，延长只改变所选片段的边缘。
    for (const other of timeline.clips) {
      if (other.trackId !== track.id || other.id === item.id) continue;
      const otherEnd = other.start + other.duration;
      if (left && otherEnd <= item.start) edge = Math.max(edge, otherEnd);
      if (!left && other.start >= end) edge = Math.min(edge, other.start);
    }
  }
  const asset = isClip(item) ? workspace.assets.find(({ id }) => id === item.assetId) : undefined;
  const result = placeItem(item, track.id, left ? DragMode.Left : DragMode.Right,
    edge - (left ? item.start : end), asset?.duration || Infinity, supportsFinalFrameHold(asset, track.kind));
  return result.duration > item.duration ? result : undefined;
}

/** 剪辑、分镜和源素材共用预览区，分镜轨是参考轨，不参与合成。 */
export function Editor(props: EditorProps) {
  const { workspace, selection, select, edit, onImport, importing } = props;
  const [playing, setPlaying] = useState(false);
  const [frame, setFrame] = useState(0);
  const [showSequence, setShowSequence] = useState(true);
  const [comparison, setComparison] = useState<string[] | null>(null);
  const [draggedAssetId, setDraggedAssetId] = useState<string>();
  const [tool, setTool] = useState<(typeof TimelineTool)[keyof typeof TimelineTool]>(TimelineTool.Pointer);
  const razor = tool === TimelineTool.Razor;
  const toggleRazor = () => setTool(razor ? TimelineTool.Pointer : TimelineTool.Razor);
  const collapsedTracksKey = `${COLLAPSED_TRACKS_KEY}:${workspace.id}`;
  const [collapsedTracks, setCollapsedTracks] = useState(() =>
    new Set((localStorage.getItem(collapsedTracksKey) ?? "").split(",").filter(Boolean)));
  const frameRef = useRef(0);
  const { timeline, people, shots } = workspace.composition;
  const total = timelineEnd(timeline);
  const comparedTracks = comparison && new Set(timeline.tracks.filter(({ id, parentTrackId }) =>
    comparison.includes(id) || (parentTrackId && comparison.includes(parentTrackId))).map(({ id }) => id));
  const previewEnd = comparedTracks ? Math.max(total, ...timeline.clips.filter(({ trackId }) =>
    comparedTracks.has(trackId)).map(({ start, duration }) => start + duration)) : total;
  const selectionId = "id" in selection ? selection.id : undefined;
  const person = selection.kind === SelectionKind.Person ? people.find(({ id }) => id === selectionId) : undefined;
  const shot = selection.kind === SelectionKind.Shot ? shots.find(({ id }) => id === selectionId) : undefined;
  const shotTrack = shot && timeline.tracks.find(({ id }) => id === shot.trackId);
  const selectedClip = selection.kind === SelectionKind.Clip ? timeline.clips.find(({ id }) => id === selection.id) : undefined;
  const selectedItem = selectedClip ?? shot;
  const selectedTrack = selectedItem && timeline.tracks.find(({ id }) => id === selectedItem.trackId);
  const sharedAsset = selection.kind === SelectionKind.SharedAsset ? props.sharedAssets.find(({ id }) => id === selectionId) : undefined;
  const projectSourceId = selection.kind === SelectionKind.Asset ? selectionId :
    selectedTrack?.kind === TrackKind.Reference ? selectedClip?.assetId :
      person?.imageAssetId ?? (shot && !shotTrack?.disabled ? shotAssets(timeline, shot, workspace.assets)[0]?.id : undefined);
  const asset = sharedAsset ?? workspace.assets.find(({ id }) => id === projectSourceId);
  const sourceId = sharedAsset?.id ?? projectSourceId;
  const source = asset && { asset, url: sharedAsset ? sharedAssetUrl(asset.id) : assetUrl(workspace, asset.id),
    context: sharedAsset ? ContextKind.SharedAsset : ContextKind.Asset } as const;
  const canRemove = Boolean(selectedItem && selectedTrack && !selectedTrack.locked && (!shot || !selectedTrack.disabled));
  const canSplit = Boolean(canRemove && selectedItem && frame > selectedItem.start && frame < selectedItem.start + selectedItem.duration);
  const canExtend = selectedItem && extendItem(workspace, selectedItem, frame) !== undefined;
  const mutate = (operations: Parameters<Edit>[0]) => void edit(operations).catch(() => {});

  function position(value: number) {
    frameRef.current = value;
    setFrame(value);
  }
  useEffect(() => {
    if (!playing) return;
    const firstFrame = frameRef.current;
    const started = performance.now();
    let task = 0;
    const tick = (now: number) => {
      const next = Math.min(previewEnd, firstFrame + Math.floor((now - started) * FPS / 1000));
      position(next);
      if (next >= previewEnd) setPlaying(false);
      else task = requestAnimationFrame(tick);
    };
    task = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(task);
  }, [playing, previewEnd]);
  useEffect(() => {
    setShowSequence(!sourceId);
    if (sourceId) setPlaying(false);
  }, [selection.kind, selectionId, sourceId]);
  function seek(next: number) {
    setPlaying(false);
    setShowSequence(true);
    position(next);
  }
  /** 逐帧停在可播放的帧内，时间线尾端仍可用跳转按钮定位。 */
  function stepFrame(direction: -1 | 1) {
    const next = Math.max(0, frameRef.current + direction);
    seek(previewEnd ? Math.min(previewEnd - 1, next) : next);
  }
  function toggle() {
    if (!previewEnd) return;
    setShowSequence(true);
    if (!playing && frameRef.current >= previewEnd) position(0);
    setPlaying(!playing);
  }
  function addAssetClip(id: string, arrange: (latest: WorkspaceView, asset: Asset) => {
    clip: Clip; operations: Operation[]; parentTrackId?: string;
  }) {
    let clipId: string | undefined;
    let parentTrackId: string | undefined;
    void edit((latest) => {
      const asset = latest.assets.find((item) => item.id === id);
      if (!asset) return [];
      const entry = arrange(latest, asset);
      clipId = entry.clip.id;
      parentTrackId = entry.parentTrackId;
      return entry.operations;
    }).then(() => {
      if (parentTrackId) setTrackExpanded(parentTrackId, true);
      if (clipId) select({ kind: SelectionKind.Clip, id: clipId });
    }).catch(() => {});
  }
  const insert = (id: string, options?: InsertOptions) => addAssetClip(id, (latest, asset) => insertAsset(latest, asset, options));
  const drop = (id: string, target: AssetDropTarget) => addAssetClip(id, (latest, asset) => dropAsset(latest, asset, target));
  function setTrackExpanded(id: string, expanded: boolean) {
    setCollapsedTracks((previous) => {
      if (previous.has(id) === !expanded) return previous;
      const next = new Set(previous);
      if (expanded) next.delete(id);
      else next.add(id);
      localStorage.setItem(collapsedTracksKey, [...next].join(","));
      return next;
    });
  }
  function addShot(trackId: string) {
    let id: string | undefined;
    const start = frameRef.current;
    void edit((latest) => {
      const { timeline, shots } = latest.composition;
      if (!timeline.tracks.some((track) => track.id === trackId && !track.disabled && !track.locked)) return [];
      const added = newShot(shots.length + 1, trackId, start);
      id = added.id;
      return [{ type: Operation.PutShots, shots: [added] }];
    }).then(() => { if (id) select({ kind: SelectionKind.Shot, id }); }).catch(() => {});
  }
  const addReferences: AddReferences = async (assetIds, placement) => {
    let group: string | undefined;
    await edit((latest) => {
      const { shots, timeline } = latest.composition;
      const shot = shots.find(({ id }) => id === placement.shotId);
      const parent = timeline.tracks.find(({ id }) => id === (placement.trackId ?? shot?.trackId));
      if (!parent || parent.kind !== TrackKind.Storyboard || parent.locked || parent.disabled) {
        throw new Error("请选择一条可编辑的分镜轨");
      }
      const start = placement.start ?? shot?.start ?? 0;
      const target = shot?.trackId === parent.id ? shot : shotAt(shots, parent.id, start);
      const materials = assetIds.flatMap((id) => latest.assets.find((asset) => asset.id === id) ?? []);
      const { tracks, clips } = addReferenceClips(timeline, materials, {
        parentTrackId: parent.id, start, shotId: target?.id, duration: placement.start === undefined ? target?.duration : undefined,
      });
      if (!clips.length) return [];
      group = parent.id;
      return [...(tracks.length ? [{ type: Operation.PutTracks, tracks }] : []), { type: Operation.PutClips, clips }];
    });
    if (group) setTrackExpanded(group, true);
  };
  function addTrack(kind: TrackKind) {
    mutate((latest) => {
      const { tracks } = latest.composition.timeline;
      const chosen = tracks.find(({ id }) => id === (selectedTrack?.id ?? (selection.kind === SelectionKind.Track ? selection.id : undefined)));
      if (kind !== TrackKind.Reference) return [{ type: Operation.PutTracks, tracks: [newTrack(kind, tracks)] }];
      const parentId = chosen?.kind === TrackKind.Storyboard ? chosen.id :
        chosen?.parentTrackId ?? tracks.find((track) => track.kind === TrackKind.Storyboard)?.id;
      if (!parentId) return [];
      return [{ type: Operation.PutTracks, tracks: [newReferenceTrack(parentId, tracks)] }];
    });
  }
  function addCaption() {
    let id: string | undefined;
    void edit((latest) => {
      const entry = insertCaption(latest.composition.timeline, frame);
      id = entry.clip.id;
      return entry.operations;
    }).then(() => { if (id) select({ kind: SelectionKind.Clip, id }); }).catch(() => {});
  }
  function cut(selected: TimelineItem, splitAt: number) {
    const { id } = selected;
    const rightId = crypto.randomUUID();
    void edit((latest) => {
      const { timeline, shots } = latest.composition;
      const item = (isClip(selected) ? timeline.clips : shots).find((item) => item.id === id);
      const track = timeline.tracks.find(({ id }) => id === item?.trackId);
      if (!item || !track || track.locked || (!isClip(item) && track.disabled) ||
          splitAt <= item.start || splitAt >= item.start + item.duration) return [];
      const leftDuration = splitAt - item.start;
      const rightDuration = item.duration - leftDuration;
      if (!isClip(item)) return [{ type: Operation.PutShots, shots: [
        { ...item, duration: leftDuration }, { ...item, id: rightId, start: splitAt, duration: rightDuration },
      ] }];
      const asset = latest.assets.find(({ id }) => id === item.assetId);
      return [{ type: Operation.PutClips, clips: [
        fitFades({ ...item, duration: leftDuration, fadeOut: Math.max(0, item.fadeOut - rightDuration) }),
        fitFades({ ...item, id: rightId, start: splitAt, duration: rightDuration,
          sourceStart: asset?.duration ? Math.min(asset.duration, item.sourceStart + leftDuration) : 0,
          fadeIn: Math.max(0, item.fadeIn - leftDuration) }),
      ] }];
    }).catch(() => {});
  }
  function split() {
    if (canSplit && selectedItem) cut(selectedItem, frameRef.current);
  }
  function extend() {
    if (!selectedItem) return;
    const to = frameRef.current;
    mutate((latest) => {
      const { timeline, shots } = latest.composition;
      const item = (isClip(selectedItem) ? timeline.clips : shots).find(({ id }) => id === selectedItem.id);
      const result = item && extendItem(latest, item, to);
      if (!result) return [];
      return isClip(result) ? [{ type: Operation.PutClips, clips: [result] }] : [{ type: Operation.PutShots, shots: [result] }];
    });
  }
  function remove() {
    if (!canRemove || !selectedItem) return;
    const type = isClip(selectedItem) ? Operation.RemoveClips : Operation.RemoveShots;
    void edit((latest) => {
      const { timeline, shots } = latest.composition;
      const item = (isClip(selectedItem) ? timeline.clips : shots).find(({ id }) => id === selectedItem.id);
      const track = timeline.tracks.find(({ id }) => id === item?.trackId);
      return track && !track.locked && (isClip(selectedItem) || !track.disabled) ? [{ type, ids: [selectedItem.id] }] : [];
    })
      .then(() => select({ kind: SelectionKind.Project })).catch(() => {});
  }
  const onShortcut = useEffectEvent((event: KeyboardEvent) => {
    const command = editorShortcut(event);
    if (!command || (command === "pointer" && !razor)) return;
    event.preventDefault();
    switch (command) {
      case "play": toggle(); break;
      case "split": split(); break;
      case "razor": toggleRazor(); break;
      case "pointer": setTool(TimelineTool.Pointer); break;
      case "extend": extend(); break;
      case "remove": remove(); break;
      case "undo": props.undo(); break;
      case "redo": props.redo(); break;
      case "previous": stepFrame(-1); break;
      case "next": stepFrame(1); break;
      case "start": seek(0); break;
      case "end": seek(Math.max(previewEnd, ...[...shots, ...timeline.clips].map(({ start, duration }) => start + duration))); break;
    }
  });
  useEffect(() => {
    const handleKey = (event: KeyboardEvent) => onShortcut(event);
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  return <main className="editor-layout" data-inspector-hidden={props.inspectorHidden || undefined}>
    <Library workspace={workspace} selection={selection} select={select} edit={edit}
      onImport={onImport} inserting={importing} onInsert={insert} sharedAssets={props.sharedAssets}
      onDragAsset={setDraggedAssetId} />
    <Monitor workspace={workspace} timeline={timeline} frame={frame} playing={playing}
      seek={seek} step={stepFrame} toggle={toggle} source={source} showSequence={showSequence}
      setShowSequence={(next) => { setShowSequence(next); if (!next) setPlaying(false); }}
      comparison={comparison} setComparison={(tracks) => {
        if (tracks === null || comparison === null) setPlaying(false);
        setComparison(tracks);
      }} previewEnd={previewEnd} sequenceEnd={total} />
    {props.inspectorHidden ? <aside className="panel inspector" aria-label="属性栏">
      <InspectorHeader collapsed toggle={props.toggleInspector} />
    </aside> : <Inspector workspace={workspace} selection={selection} edit={edit} rename={props.rename}
      onInsert={insert} onWorkflow={props.onWorkflow} onGenerate={props.onGenerate}
      sharedAsset={sharedAsset} sharedActions={props.sharedActions} onAddReferences={(shotId, ids) => addReferences(ids, { shotId })}
      processing={props.generating} toggle={props.toggleInspector} close={() => select({ kind: SelectionKind.Project })} />}
    <TimelinePanel workspace={workspace} selection={selection} select={select} frame={frame} seek={seek}
      onAddShot={addShot} onAddCaption={addCaption} drop={drop} edit={edit} draggedAssetId={draggedAssetId}
      undo={props.undo} redo={props.redo} canUndo={props.canUndo} canRedo={props.canRedo}
      split={split} cut={cut} razor={razor} toggleRazor={toggleRazor} extend={extend} canExtend={Boolean(canExtend)}
      remove={remove} canSplit={canSplit} canRemove={canRemove}
      addTrack={addTrack}
      collapsedTracks={collapsedTracks} setTrackExpanded={setTrackExpanded} />
  </main>;
}

function TimelinePanel({ workspace, selection, select, frame, seek, onAddShot, onAddCaption, drop, edit,
  draggedAssetId, undo, redo, canUndo, canRedo, split, cut, razor, toggleRazor, extend, canExtend, remove, canSplit, canRemove, addTrack,
  collapsedTracks, setTrackExpanded }: {
  workspace: WorkspaceView; selection: Selection; select: (value: Selection) => void; frame: number; seek: (value: number) => void;
  onAddShot: (trackId: string) => void; onAddCaption: () => void; drop: (id: string, target: AssetDropTarget) => void; edit: Edit;
  draggedAssetId?: string; undo: () => void; redo: () => void; canUndo: boolean; canRedo: boolean;
  split: () => void; remove: () => void; canSplit: boolean; canRemove: boolean; addTrack: (kind: TrackKind) => void;
  cut: (item: TimelineItem, frame: number) => void; razor: boolean; toggleRazor: () => void; extend: () => void; canExtend: boolean;
  collapsedTracks: Set<string>; setTrackExpanded: (id: string, expanded: boolean) => void;
}) {
  const [zoom, setZoom] = useState(BASE_ZOOM);
  const [laneWidth, setLaneWidth] = useState(0);
  const [preview, setPreview] = useState<TimelineItem>();
  const [snapping, setSnapping] = useState(() => localStorage.getItem(SNAPPING_KEY) !== "false");
  const [snapGuide, setSnapGuide] = useState<number>();
  const [razorFrame, setRazorFrame] = useState<number>();
  const [assetDrop, setAssetDrop] = useState<DropPreview>();
  const [moveDrop, setMoveDrop] = useState<DropPreview>();
  const [hideStoryboard, setHideStoryboard] = useState(false);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const drag = useRef<Drag | undefined>(undefined);
  const viewport = useRef<HTMLDivElement>(null);
  const wheelPosition = useRef<{ zoom: number; left: number } | undefined>(undefined);
  const { timeline, shots } = workspace.composition;
  const shotThumbnails = useMemo(() => new Map(shots.map((shot) =>
    [shot.id, shotAssets(timeline, shot, workspace.assets)[0]])), [shots, timeline, workspace.assets]);
  const px = zoom / FPS;
  const scrub = useRulerScrub(viewport, px, seek);
  const storyTracks = timeline.tracks.filter((track) => track.kind === TrackKind.Storyboard);
  const parentIds = new Set(timeline.tracks.map(({ parentTrackId }) => parentTrackId));
  const timelineTracks = [
    ...(hideStoryboard ? [] : storyTracks.flatMap((track) => [track, ...timeline.tracks.filter((child) =>
      child.parentTrackId === track.id && !track.disabled)])),
    ...timeline.tracks.filter((track) => track.kind !== TrackKind.Storyboard && track.kind !== TrackKind.Reference),
  ];
  // 折叠只收起轨道行，时间尺仍覆盖这些轨上的片段。
  const visibleTracks = timelineTracks.filter(({ parentTrackId }) => !parentTrackId || !collapsedTracks.has(parentTrackId));
  const shownShots = !hideStoryboard ? shots.filter((shot) => !storyTracks.find((track) => track.id === shot.trackId)?.disabled) : [];
  const timelineTrackIds = new Set(timelineTracks.map(({ id }) => id));
  const dropPreview = draggedAssetId ? assetDrop : moveDrop;
  const guide = dropPreview?.guide ?? snapGuide;
  const end = Math.max(0, ...[...shownShots, ...timeline.clips.filter((clip) => timelineTrackIds.has(clip.trackId))]
    .map((item) => item.start + item.duration));
  const visibleFrames = Math.max(end + 3 * FPS, FULL_MINIMUM, frame + FPS, Math.floor(laneWidth / px),
    (preview?.start ?? 0) + (preview?.duration ?? 0) + FPS,
    (dropPreview?.start ?? 0) + (dropPreview?.duration ?? 0) + FPS);
  const ruleStep = [FPS / 2, FPS, 2 * FPS, 4 * FPS, 10 * FPS, 30 * FPS, 60 * FPS]
    .find((step) => step * px >= 110) ?? 60 * FPS;
  const labelledTicks = Array.from({ length: Math.floor(visibleFrames / ruleStep) + 1 }, (_, index) => index * ruleStep);
  const clipAsset = (clip: Clip) => workspace.assets.find(({ id }) => id === clip.assetId);
  const clipPreview = preview && isClip(preview) ? preview : undefined;
  const shotPreview = preview && !isClip(preview) ? preview : undefined;
  useEffect(() => { if (!razor) setRazorFrame(undefined); }, [razor]);
  useCtrlWheelZoom(viewport, (scale, event, scroll) => {
    const current = wheelPosition.current ?? { zoom, left: scroll.scrollLeft };
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, current.zoom * scale));
    if (next === current.zoom) return;
    const ruler = scroll.querySelector(".ruler");
    // 轨头固定在左侧。用时间尺的坐标换算鼠标下的时间，缩放后保持该时间点的位置。
    const laneStart = (ruler?.getBoundingClientRect().left ?? scroll.getBoundingClientRect().left) + scroll.scrollLeft;
    const offset = Math.max(0, event.clientX - laneStart);
    const left = Math.max(0, (current.left + offset) * next / current.zoom - offset);
    wheelPosition.current = { zoom: next, left };
    setZoom(next);
  });
  useLayoutEffect(() => {
    if (!wheelPosition.current) return;
    if (viewport.current) viewport.current.scrollLeft = wheelPosition.current.left;
    wheelPosition.current = undefined;
  }, [zoom]);
  useEffect(() => {
    const scroll = viewport.current!;
    let task = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(task);
      task = requestAnimationFrame(() => {
        const header = scroll.querySelector(".ruler-row .track-label");
        setLaneWidth(scroll.clientWidth - (header?.getBoundingClientRect().width ?? 0));
      });
    });
    observer.observe(scroll);
    return () => {
      cancelAnimationFrame(task);
      observer.disconnect();
    };
  }, []);

  function snapTargets(excluded?: TimelineItem) {
    const targets = new Set([frame, 0]);
    const eligible = new Set(visibleTracks.filter(({ disabled }) => !disabled).map(({ id }) => id));
    for (const item of [...timeline.clips, ...shownShots]) {
      if (!eligible.has(item.trackId) || (excluded && item.id === excluded.id && isClip(item) === isClip(excluded))) continue;
      targets.add(item.start);
      targets.add(item.start + item.duration);
    }
    return targets;
  }

  function bladeAt(event: Pick<MouseEvent<HTMLElement>, "currentTarget" | "clientX" | "altKey">, item: TimelineItem) {
    const track = timeline.tracks.find(({ id }) => id === item.trackId);
    const lane = event.currentTarget.closest(".timeline-lane");
    if (!lane || !track || track.locked || (!isClip(item) && track.disabled)) return;
    const inside = (at: number) => item.start < at && at < item.start + item.duration;
    const raw = (event.clientX - lane.getBoundingClientRect().left) / px;
    if (snapping && !event.altKey) {
      const snapped = snapCandidates([0], snapTargets(item), raw, px).find(({ frame: at }) => inside(at));
      if (snapped) return snapped.frame;
    }
    const at = Math.round(raw);
    return inside(at) ? at : undefined;
  }
  function selectOrCut(event: MouseEvent<HTMLElement>, item: TimelineItem) {
    if (razor) {
      const at = event.detail ? bladeAt(event, item) : frame;
      if (at === undefined || at <= item.start || at >= item.start + item.duration) return;
      cut(item, at);
      setRazorFrame(undefined);
    }
    select({ kind: isClip(item) ? SelectionKind.Clip : SelectionKind.Shot, id: item.id });
  }
  function segmentPointer(item: TimelineItem) {
    return {
      onClick: (event: MouseEvent<HTMLElement>) => selectOrCut(event, item),
      onPointerDown: (event: PointerEvent<HTMLElement>) => startItem(event, item, DragMode.Move),
      onPointerMove: razor ? (event: PointerEvent<HTMLElement>) => setRazorFrame(bladeAt(event, item)) : undefined,
      onPointerLeave: razor ? () => setRazorFrame(undefined) : undefined,
    };
  }

  function startItem(event: PointerEvent<HTMLElement>, item: TimelineItem, mode: DragMode) {
    if (event.button !== 0 || razor) return;
    event.stopPropagation();
    const field = document.activeElement;
    if (field instanceof HTMLElement && field.closest(".inspector")) field.blur();
    select({ kind: isClip(item) ? SelectionKind.Clip : SelectionKind.Shot, id: item.id });
    if (timeline.tracks.find(({ id }) => id === item.trackId)?.locked) return;
    event.currentTarget.closest(".timeline-grid")?.setPointerCapture(event.pointerId);
    drag.current = { initial: item, result: item, clientX: event.clientX, clientY: event.clientY, pointer: event.pointerId, mode,
      scrollLeft: viewport.current?.scrollLeft ?? 0, moved: false };
  }
  function moveItem(event: PointerEvent<HTMLDivElement>) {
    const current = drag.current;
    if (!current || event.pointerId !== current.pointer) return;
    const delta = event.clientX - current.clientX + (viewport.current?.scrollLeft ?? 0) - current.scrollLeft;
    if (!current.moved && Math.abs(delta) < CLIP_DRAG_THRESHOLD && Math.abs(event.clientY - current.clientY) < CLIP_DRAG_THRESHOLD) return;
    current.moved = true;
    const { initial: base, mode } = current;
    const shift = delta / px;
    const asset = isClip(base) ? clipAsset(base) : undefined;
    const sourceDuration = asset?.duration || Infinity;
    let trackId = base.trackId;
    let newLane: HTMLElement | null | undefined;
    if (mode === DragMode.Move) {
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      const lane = hit?.closest<HTMLElement>("[data-track-id]");
      if (isClip(base)) newLane = hit?.closest<HTMLElement>("[data-new-track-drop]");
      const target = timeline.tracks.find(({ id }) => id === lane?.dataset.trackId);
      const textTrack = isClip(base) ? TrackKind.Captions : TrackKind.Storyboard;
      if (target && !target.locked && !target.disabled && (asset && isClip(base) ? acceptsAsset(target, asset) &&
          clipFitsSource(base, asset, target.kind) : target.kind === textTrack)) {
        trackId = target.id;
      }
    }
    const destination = newLane && newTrackForClip(timeline, base.trackId);
    if (current.createsTrack && !destination) {
      current.result = base;
      setMoveDrop(undefined);
    }
    current.createsTrack = Boolean(destination);
    const kind = timeline.tracks.find(({ id }) => id === trackId)?.kind;
    const place = (offset: number) => placeItem(base, trackId, mode, offset, sourceDuration,
      Boolean(kind && supportsFinalFrameHold(asset, kind)));
    const fits = (item: TimelineItem) => Boolean(destination) || !isClip(item) || item.assetId !== null || isFree(timeline, item);
    const show = (result: TimelineItem, at?: number) => {
      current.result = result;
      if (destination && newLane) {
        setPreview(undefined);
        setMoveDrop({ start: result.start, duration: result.duration, newKind: destination.kind,
          top: dropTop(event.currentTarget, newLane.getBoundingClientRect().top + 4) });
      } else setPreview(result);
      setSnapGuide(at);
    };
    if (snapping && !event.altKey) {
      const end = base.start + base.duration;
      const edges = mode === DragMode.Move ? [base.start, end] : [mode === DragMode.Left ? base.start : end];
      for (const candidate of snapCandidates(edges, snapTargets(base), shift, px)) {
        const result = place(candidate.shift);
        const startAligned = mode !== DragMode.Right && result.start === candidate.frame;
        const endAligned = mode !== DragMode.Left && result.start + result.duration === candidate.frame;
        if ((!startAligned && !endAligned) || !fits(result)) continue;
        show(result, candidate.frame);
        return;
      }
    }
    const result = place(Math.round(shift));
    if (fits(result)) show(result);
    else setSnapGuide(undefined);
  }
  function endItem(event: PointerEvent<HTMLDivElement>, cancel = false) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    if (current.moved && !cancel) moveItem(event);
    drag.current = undefined;
    setPreview(undefined);
    setMoveDrop(undefined);
    setSnapGuide(undefined);
    const { initial, result } = current;
    if (cancel || (!current.createsTrack && JSON.stringify(initial) === JSON.stringify(result))) return;
    void edit((latest) => {
      const { timeline, shots } = latest.composition;
      const actual = (isClip(initial) ? timeline.clips : shots).find(({ id }) => id === initial.id);
      if (JSON.stringify(actual) !== JSON.stringify(initial)) throw new Error("片段已被外部修改，请重新拖动");
      if ([initial.trackId, result.trackId].some((id) => {
        const track = timeline.tracks.find((item) => item.id === id);
        return !track || track.locked || (track.disabled && (!isClip(initial) || result.trackId !== initial.trackId));
      })) return [];
      if (current.createsTrack && isClip(result)) {
        const destination = newTrackForClip(timeline, initial.trackId);
        if (!destination) return [];
        const kind = latest.assets.find(({ id }) => id === result.assetId)?.kind;
        return [{ type: Operation.Timeline, timeline: placeOnNewTrack(latest.composition, result, destination, kind).timeline }];
      }
      return isClip(result)
        ? [{ type: Operation.PutClips, clips: [linkReferenceClip(latest.composition, result, initial.trackId)] }]
        : [{ type: Operation.PutShots, shots: [result] }];
    }).catch(() => {});
  }
  function dropTop(grid: HTMLDivElement, y: number) {
    return Math.min(y, (viewport.current?.getBoundingClientRect().bottom ?? y + 34) - 34) - grid.getBoundingClientRect().top;
  }
  function locateAssetDrop(event: DragEvent<HTMLDivElement>, asset: Asset) {
    if (!(event.target instanceof Element)) return;
    const lane = event.target.closest<HTMLElement>("[data-track-id], [data-new-track-drop]");
    if (!lane) return;
    const rect = lane.getBoundingClientRect();
    const shift = (event.clientX - rect.left) / px;
    const target = {
      trackId: lane.dataset.trackId,
      shotId: event.target.closest<HTMLElement>("[data-shot-id]")?.dataset.shotId,
      start: Math.max(0, Math.round(shift)),
    };
    const plan = planAssetDrop(timeline, asset, target);
    if (!plan) return;
    if (snapping && !event.altKey) {
      for (const candidate of snapCandidates([0, assetClipDuration(asset)], snapTargets(), shift, px)) {
        if (candidate.shift < 0) continue;
        const aligned = { ...target, start: candidate.shift };
        const next = planAssetDrop(timeline, asset, aligned);
        // 原落点在空轨上时，吸附不能反过来触发新建轨道。
        if (next && (!plan.track || next.track)) return { lane, target: aligned, plan: next, guide: candidate.frame };
      }
    }
    return { lane, target, plan, guide: undefined };
  }
  function previewAssetDrop(event: DragEvent<HTMLDivElement>) {
    if (!event.dataTransfer.types.includes(MEDIA_DRAG_TYPE)) return;
    const asset = workspace.assets.find(({ id }) => id === draggedAssetId);
    const found = asset && locateAssetDrop(event, asset);
    if (!found) {
      setAssetDrop(undefined);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    const { lane, plan, guide } = found;
    const grid = event.currentTarget;
    const anchorId = plan.track?.id ?? plan.newTrack?.afterTrackId;
    const anchor = (anchorId && grid.querySelector<HTMLElement>(`[data-track-id="${anchorId}"]`)) || lane;
    const position = anchor.getBoundingClientRect();
    const y = plan.newTrack && anchor.dataset.trackId ? position.bottom : position.top + 4;
    const top = dropTop(grid, y);
    const overlaps = Boolean(plan.track && !isFree(timeline, { ...plan, trackId: plan.track.id }));
    setAssetDrop({ start: plan.start, duration: plan.duration, top, newKind: plan.newTrack?.kind, guide, overlaps });
  }
  function acceptAssetDrop(event: DragEvent<HTMLDivElement>) {
    const id = event.dataTransfer.getData(MEDIA_DRAG_TYPE);
    if (!id) return;
    event.preventDefault();
    setAssetDrop(undefined);
    const asset = workspace.assets.find((item) => item.id === id);
    const found = asset && locateAssetDrop(event, asset);
    if (found) drop(id, found.target);
  }
  const chooseTrack = (trackId: string) => select({ kind: SelectionKind.Track, id: trackId });
  function toggleTrack(trackId: string, flag: "disabled" | "muted") {
    void edit((latest) => {
      const track = latest.composition.timeline.tracks.find(({ id }) => id === trackId);
      return track ? [{ type: Operation.PutTracks, tracks: [{ ...track, [flag]: !track[flag] }] }] : [];
    }).catch(() => {});
  }
  function toggleStoryboard() {
    if (!hideStoryboard && (selection.kind === SelectionKind.Shot ||
        (selection.kind === SelectionKind.Track && timelineTracks.some((track) =>
          track.id === selection.id && (track.kind === TrackKind.Storyboard || track.kind === TrackKind.Reference))) ||
        (selection.kind === SelectionKind.Clip && timeline.clips.some((clip) => clip.id === selection.id &&
          timeline.tracks.some((track) => track.id === clip.trackId && track.kind === TrackKind.Reference))))) {
      select({ kind: SelectionKind.Project });
    }
    setHideStoryboard(!hideStoryboard);
  }
  function trimHandles(item: TimelineItem, locked: boolean) {
    if (locked || razor) return null;
    return <>
      <Button type="tertiary" theme="borderless" className="trim-handle trim-left" aria-label="裁切或延长片段左端"
        onPointerDown={(event) => startItem(event, item, DragMode.Left)} />
      <Button type="tertiary" theme="borderless" className="trim-handle trim-right" aria-label="裁切或延长片段右端"
        onPointerDown={(event) => startItem(event, item, DragMode.Right)} />
    </>;
  }
  const headerStyles = { "--timeline-span": `${Math.floor(visibleFrames * px)}px`,
    "--tick-size": `${ruleStep * px}px`, "--minor-tick-size": `${ruleStep * px / 8}px` } as CSSProperties;

  return <section className="panel timeline" aria-label="时间线" {...contextTarget(ContextKind.Timeline)} data-ai-frame={frame}
    data-tool={razor ? TimelineTool.Razor : TimelineTool.Pointer}>
    <header className="timeline-toolbar">
      <Space spacing={3} className="timeline-actions">
        <IconAction size="small" label={SHORTCUTS.undo.label} hint={`${SHORTCUTS.undo.label} · ${SHORTCUTS.undo.keys}`}
          onClick={undo} disabled={!canUndo} icon={<IconUndo />} />
        <IconAction size="small" label={SHORTCUTS.redo.label} hint={`${SHORTCUTS.redo.label} · ${SHORTCUTS.redo.keys}`}
          onClick={redo} disabled={!canRedo} icon={<IconRedo />} />
        <IconAction size="small" label={SHORTCUTS.split.label} hint={`${SHORTCUTS.split.label} · ${SHORTCUTS.split.keys}`}
          onClick={split} disabled={!canSplit} icon={<IconScissorsStroked />} />
        <IconAction size="small" label={SHORTCUTS.razor.label} hint={`${SHORTCUTS.razor.label} · ${SHORTCUTS.razor.keys}`}
          onClick={() => { setRazorFrame(undefined); toggleRazor(); }} aria-pressed={razor}
          theme={razor ? "light" : "borderless"} icon={<IconScissors />} />
        <IconAction size="small" label={SHORTCUTS.extend.label} hint={`${SHORTCUTS.extend.label} · ${SHORTCUTS.extend.keys}`}
          onClick={extend} disabled={!canExtend} icon={<IconExpand />} />
        <IconAction size="small" label={SHORTCUTS.remove.label} hint={`${SHORTCUTS.remove.label} · ${SHORTCUTS.remove.keys}`}
          onClick={remove} disabled={!canRemove} icon={<IconDelete />} />
        <IconAction size="small" label="片段吸附" hint={snapping ? "关闭吸附 · 按住 Alt 拖动可临时跳过" : "开启吸附"}
          theme={snapping ? "light" : "borderless"} aria-pressed={snapping} icon={<IconAlignHCenterStroked />}
          onClick={() => {
            setSnapping(!snapping);
            localStorage.setItem(SNAPPING_KEY, String(!snapping));
          }} />
        <IconAction size="small" label="添加字幕" onClick={onAddCaption} icon={<IconText />} />
        <ActionHint label="添加轨道"><Dropdown trigger="click" render={<Dropdown.Menu>
          {Object.values(TrackKind).filter((kind) => kind !== TrackKind.Reference || storyTracks.length).map((kind) => <Dropdown.Item key={kind} onClick={() => {
            if (kind === TrackKind.Storyboard || kind === TrackKind.Reference) setHideStoryboard(false);
            addTrack(kind);
          }}>
            {TRACK_LABEL[kind]}
          </Dropdown.Item>)}
        </Dropdown.Menu>}>
          <Button size="small" theme="light" icon={<IconPlus />} aria-label="添加轨道" />
        </Dropdown></ActionHint>
        {storyTracks.length > 0 && <IconAction size="small" label={hideStoryboard ? "显示全部分镜轨" : "隐藏全部分镜轨"}
          icon={<IconLayers />} theme={hideStoryboard ? "light" : "borderless"} onClick={toggleStoryboard} />}
      </Space>
      <Space spacing={4} className="timeline-zoom">
        <IconAction size="small" label="缩小时间线" icon={<IconMinusCircleStroked />} disabled={zoom <= MIN_ZOOM}
          onClick={() => setZoom(Math.max(MIN_ZOOM, Math.round(zoom / 1.3)))} />
        <Slider className="timeline-zoom-slider" min={MIN_ZOOM} max={MAX_ZOOM} value={Math.round(zoom)} aria-label="时间线缩放"
          onChange={(value) => setZoom(Number(value))}
          tipFormatter={(value) => `${Math.round(Number(value) / BASE_ZOOM * 100)}%`} />
        <IconAction size="small" label="放大时间线" icon={<IconPlusCircleStroked />} disabled={zoom >= MAX_ZOOM}
          onClick={() => setZoom(Math.min(MAX_ZOOM, Math.round(zoom * 1.3)))} />
      </Space>
      <div className="timeline-help">
        <IconAction size="small" label="剪辑快捷键" icon={<IconCommand />} onClick={() => setShowShortcuts(true)} />
      </div>
    </header>
    <Modal title="剪辑快捷键" visible={showShortcuts} width={340} footer={null}
      onCancel={() => setShowShortcuts(false)}>
      <dl className="shortcut-list">
        {Object.values(SHORTCUTS).map(({ label, keys }) => <div key={label}><dt>{label}</dt><dd><kbd>{keys}</kbd></dd></div>)}
      </dl>
    </Modal>
    <div className="timeline-scroll" ref={viewport}>
      <div className="timeline-grid" style={headerStyles} onPointerMove={moveItem}
        onDragOver={previewAssetDrop} onDrop={acceptAssetDrop} onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setAssetDrop(undefined);
        }}
        onPointerUp={(event) => endItem(event)} onPointerCancel={(event) => endItem(event, true)}
        onLostPointerCapture={(event) => endItem(event, true)}>
        <div className="timeline-row ruler-row">
          <div className="track-label" />
          <div className="timeline-lane ruler" role="slider" tabIndex={0} aria-label="播放头" aria-valuemin={0} data-ai-pixels-per-frame={px}
            aria-valuemax={Math.round(visibleFrames)} aria-valuenow={frame}
            {...scrub} data-playhead>
            {labelledTicks.map((tick) => <span className="ruler-tick" key={tick} style={{ left: tick * px }}>
              {formatRulerTime(tick)}
            </span>)}
            <span className="ruler-playhead" style={{ left: frame * px }} />
          </div>
        </div>
        {visibleTracks.map((track) => {
          const Glyph = trackIcon[track.kind];
          const storyboard = track.kind === TrackKind.Storyboard;
          const reference = track.kind === TrackKind.Reference;
          const hasChildren = parentIds.has(track.id);
          const expanded = !collapsedTracks.has(track.id);
          const layout = storyboard ? stackTimelineItems(shownShots.filter((shot) => shot.trackId === track.id)) : undefined;
          const storyItems = layout?.items.filter(({ item }) => item.id !== shotPreview?.id) ?? [];
          const laneClips = orderedClips(timeline.clips.filter((clip) => clip.trackId === track.id));
          const clipItems = laneClips.filter(({ id }) => id !== clipPreview?.id);
          // 拖动时保持各轨高度，避免因重叠换行改变鼠标下方的目标轨。
          if (shotPreview?.trackId === track.id) {
            const row = layout?.items.find(({ item }) => item.id === shotPreview.id)?.row ?? 0;
            storyItems.push({ item: shotPreview, row });
          }
          if (clipPreview?.trackId === track.id) clipItems.push(clipPreview);
          const style = { "--track-rows": layout?.rows ?? 1 } as CSSProperties;
          const visibility = storyboard || reference ? (track.disabled ? "显示" : "隐藏") : (track.disabled ? "启用" : "停用");
          return <div className={`timeline-row${storyboard ? " storyboard-row" : reference ? " reference-row" : ""}`} style={style} key={track.id}
            {...contextTarget(ContextKind.Track, track.id)}>
            <div className={`track-label${storyboard ? " storyboard-label" : reference ? " reference-label" : ""}`}>
              <IconAction size="small" type="tertiary" label={`${visibility} ${track.name}`}
                icon={track.disabled ? <IconEyeClosedStroked /> : <IconEyeOpenedStroked />}
                onClick={() => toggleTrack(track.id, "disabled")} />
              {(track.kind === TrackKind.Video || track.kind === TrackKind.Audio) && <IconAction size="small" type="tertiary"
                label={`${track.muted ? "取消静音" : "静音"} ${track.name}`}
                icon={track.muted ? <IconVolumeSilentStroked /> : <IconVolume2Stroked />}
                onClick={() => toggleTrack(track.id, "muted")} />}
              {hasChildren && <IconAction size="small" className="track-fold"
                label={`${expanded ? "折叠" : "展开"} ${track.name} 子轨`}
                hint={expanded ? "折叠子轨" : "展开子轨"}
                icon={expanded ? <IconChevronDown /> : <IconChevronRight />}
                aria-expanded={expanded && !track.disabled} disabled={track.disabled}
                onClick={() => setTrackExpanded(track.id, !expanded)} />}
              <Button size="small" theme="borderless" type="tertiary" className="track-button"
                icon={hasChildren ? undefined : <Glyph />} aria-label={`${track.name} 属性`}
                draggable={visualTrack(track)} onDragStart={(event) => {
                  if (!visualTrack(track)) return;
                  event.dataTransfer.setData(TRACK_DRAG_TYPE, track.id);
                  event.dataTransfer.effectAllowed = "copy";
                }}
                aria-pressed={selection.kind === SelectionKind.Track && selection.id === track.id} onClick={() => chooseTrack(track.id)}>
                <span>{track.name}</span>{track.locked && <IconLock />}
              </Button>
              {storyboard && <IconAction size="small"
                label={track.id === storyTracks[0].id ? "添加分镜" : `添加分镜到 ${track.name}`}
                disabled={track.locked || track.disabled} onClick={() => onAddShot(track.id)} icon={<IconPlus />} />}
            </div>
            <div className="timeline-lane" data-track-id={track.id} aria-label={track.name} data-ai-pixels-per-frame={px}>
              {storyItems.map(({ item: shot, row }) => {
                const media = shotThumbnails.get(shot.id);
                const selected = selection.kind === SelectionKind.Shot && selection.id === shot.id;
                return <div key={shot.id} className="clip-box shot-box" data-shot-id={shot.id} data-selected={selected || undefined}
                  {...contextTarget(ContextKind.Shot, shot.id)}
                  data-locked={track.locked || track.disabled || undefined}
                  data-dragging={shot.id === shotPreview?.id || undefined}
                  style={{ left: shot.start * px, width: Math.max(2, shot.duration * px - 2),
                    "--clip-row": row } as CSSProperties}>
                  <Button type="tertiary" theme="light" className="segment story-segment" aria-pressed={selected}
                    aria-label={shot.title} title={shot.title} {...segmentPointer(shot)}>
                    {media && <span className="segment-preview"><MediaThumbnail workspace={workspace} asset={media} /></span>}
                    <span className="shot-details">
                      <span className="segment-text">{shot.title}</span>
                      <span className="shot-duration">{framesToSeconds(shot.duration)} 秒</span>
                    </span>
                  </Button>
                  {trimHandles(shot, track.locked)}
                </div>;
              })}
              {clipItems.map((clip) => {
                const asset = clipAsset(clip);
                const label = asset?.name ?? clip.caption;
                const visual = (track.kind === TrackKind.Video || reference) && asset;
                const wave = track.kind === TrackKind.Audio && asset?.hasAudio && asset.duration > 0;
                const holdStart = asset && supportsFinalFrameHold(asset, track.kind) ? sourcePlaybackFrames(clip, asset) : clip.duration;
                const hold = clip.duration - holdStart;
                return <div key={clip.id} className={`clip-box clip-${track.kind}`}
                  {...contextTarget(ContextKind.Clip, clip.id)}
                  data-clip-id={clip.id} data-dragging={clip.id === clipPreview?.id || undefined}
                  data-locked={track.locked || undefined}
                  data-muted={track.disabled || (track.kind === TrackKind.Audio && track.muted) || undefined}
                  data-selected={selection.kind === SelectionKind.Clip && selection.id === clip.id || undefined}
                  style={{ left: clip.start * px, width: Math.max(2, clip.duration * px - 2) }}>
                  <Button type="tertiary" theme="light" className="segment clip-segment"
                    title={hold ? `${label} · 末帧定格 ${framesToSeconds(hold)} 秒` : label}
                    aria-label={`片段 ${label}${hold ? "（含末帧定格）" : ""}`} {...segmentPointer(clip)}>
                    {visual ? <span className="segment-preview"><MediaThumbnail workspace={workspace} asset={asset} /></span> :
                      wave ? <span className="clip-wave" aria-hidden="true" style={{
                        backgroundImage: `url("${assetWaveformUrl(workspace, asset.id)}")`,
                        backgroundSize: `${asset.duration / clip.duration * 100}% 100%`,
                        backgroundPositionX: `${asset.duration === clip.duration ? 0 : clip.sourceStart / (asset.duration - clip.duration) * 100}%`,
                      }} /> : <Glyph />}
                    <span className="segment-text">{label}</span>
                  </Button>
                  {hold > 0 && <span className="clip-hold" aria-hidden="true" style={{ left: holdStart * px }} />}
                  {trimHandles(clip, track.locked)}
                </div>;
              })}
              {!preview && laneClips.length > 1 && <TimelineTransitions timeline={timeline} track={track} clips={laneClips}
                px={px} nameOf={(clip) => clipAsset(clip)?.name ?? clip.caption} edit={edit}
                selectClip={(id) => select({ kind: SelectionKind.Clip, id })} />}
            </div>
          </div>;
        })}
        <div className="timeline-new-track" data-new-track-drop />
        {dropPreview && <div className="timeline-drop-ghost" aria-hidden="true" data-new-kind={dropPreview.newKind} data-overlap={dropPreview.overlaps || undefined}
          style={{ left: `calc(var(--track-width) + ${dropPreview.start * px}px)`,
            top: dropPreview.top, width: Math.max(4, dropPreview.duration * px - 2) }}>
          {dropPreview.newKind && <span className="timeline-drop-label"><IconPlus />新建{TRACK_LABEL[dropPreview.newKind]}</span>}
          {dropPreview.overlaps && <span className="timeline-drop-label"><IconLayers />重叠</span>}
        </div>}
        <div className="timeline-playhead" style={{ left: `calc(var(--track-width) + ${frame * px}px)` }} />
        {guide !== undefined && <div className="timeline-snap-guide" aria-hidden="true"
          style={{ left: `calc(var(--track-width) + ${guide * px}px)` }} />}
        {razor && razorFrame !== undefined && <div className="timeline-razor-guide" aria-hidden="true"
          style={{ left: `calc(var(--track-width) + ${razorFrame * px}px)` }} />}
      </div>
    </div>
  </section>;
}

function formatRulerTime(frames: number): string {
  const seconds = frames / FPS;
  const minutes = String(Math.floor(seconds / 60)).padStart(2, "0");
  const remainder = String(Math.floor(seconds) % 60).padStart(2, "0");
  return `${minutes}:${remainder}${seconds % 1 ? ".5" : ""}`;
}
