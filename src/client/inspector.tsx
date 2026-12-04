import { IconDelete, IconImage, IconLayers, IconPlus, IconSetting, IconShareStroked, IconSidebar, IconVideo } from "@douyinfe/semi-icons";
import { Button, Dropdown, Empty, Input, InputNumber, Modal, Select, Slider, Space, Switch, TextArea, Typography } from "@douyinfe/semi-ui";
import { useEffect, useId, useState } from "react";
import { clipFitsSource, compositionAssetIds, FPS, MediaKind, Operation, TrackKind, WORKFLOW_LABEL, WorkflowKind } from "../shared/project";
import type { Asset, Clip, GenerationRequest, Person, SharedAsset, Shot, Track, WorkspaceView } from "../shared/project";
import { shotAssets } from "../shared/references";
import { contextTarget } from "./ai-context";
import { acceptsAsset, fitFades, framesToSeconds, linkReferenceClip, MEDIA_LABEL, secondsToFrames, SelectionKind, TRACK_LABEL } from "./project-edit";
import type { Edit, InsertOptions, Selection } from "./project-edit";
import { ActionHint, IconAction } from "./icon-action";
import { MediaThumbnail } from "./media-thumbnail";

const { Text } = Typography;
type Generate = (input: GenerationRequest) => void;
export interface SharedAssetActions {
  publish: (id: string) => void;
  add: (id: string) => void;
  unlist: (id: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

function TextField({ label, value, onCommit, multiline, required, placeholder }: {
  label: string; value: string; onCommit: (value: string) => void; multiline?: boolean; required?: boolean; placeholder?: string;
}) {
  const [draft, setDraft] = useState(value);
  const inputId = useId();
  useEffect(() => { setDraft(value); }, [value]);
  const commit = () => {
    const next = required ? draft.trim() : draft;
    if (required && !next) setDraft(value);
    else if (next !== value) onCommit(next);
  };
  const props = { id: inputId, "aria-label": label, value: draft, placeholder, onChange: setDraft, onBlur: commit };
  return <div className="field"><label htmlFor={inputId}>{label}</label>
    {multiline ? <TextArea {...props} autosize={{ minRows: 2, maxRows: 6 }} /> :
      <Input {...props} maxLength={200} onEnterPress={(event) => event.currentTarget.blur()} />}
  </div>;
}

function TimeField({ label, frames, onCommit, minimum = 0, disabled }: {
  label: string; frames: number; onCommit: (value: number) => void; minimum?: number; disabled?: boolean;
}) {
  const value = framesToSeconds(frames);
  const [draft, setDraft] = useState<string | number>(value);
  const inputId = useId();
  useEffect(() => { setDraft(value); }, [value]);
  return <div className="field" data-ai-unit="秒"><label htmlFor={inputId}>{label}</label>
    <InputNumber id={inputId} aria-label={label} value={draft} onChange={setDraft} min={framesToSeconds(minimum)}
      step={0.1} suffix="秒" disabled={disabled} onBlur={() => {
        const number = Number(draft);
        if (draft === "" || !Number.isFinite(number)) { setDraft(value); return; }
        const next = Math.max(minimum, secondsToFrames(number));
        setDraft(value);
        if (next !== frames) onCommit(next);
      }} onEnterPress={(event) => event.currentTarget.blur()} />
  </div>;
}

function FieldSelect({ label, value, items, onChange, disabled, clearable = true }: {
  label: string; value: string | null; items: { label: string; value: string }[];
  onChange: (value: string | null) => void; disabled?: boolean; clearable?: boolean;
}) {
  const labelId = useId();
  return <div className="field"><Text id={labelId}>{label}</Text>
    <Select aria-labelledby={labelId} value={value ?? undefined} optionList={items}
      placeholder="未选择" showClear={clearable} filter disabled={disabled}
      onChange={(value) => onChange(typeof value === "string" ? value : null)} />
  </div>;
}

function Toggle({ label, checked, onChange }: { label: string; checked: boolean; onChange: (value: boolean) => void }) {
  return <div className="toggle-field"><Text>{label}</Text><Switch aria-label={label} checked={checked} onChange={onChange} /></div>;
}

function VolumeField({ volume, disabled, onCommit }: {
  volume: number; disabled: boolean; onCommit: (value: number) => void;
}) {
  const percent = Math.round(volume * 100);
  const [draft, setDraft] = useState(percent);
  useEffect(() => { setDraft(percent); }, [percent]);
  return <div className="field"><Text>音量 · {draft}%</Text>
    <Slider aria-label="音量" min={0} max={200} step={5} value={draft} disabled={disabled}
      onChange={(value) => setDraft(Number(value))}
      onAfterChange={(value) => onCommit(Number(value) / 100)} />
  </div>;
}

function confirmDelete(title: string, content: string, onOk: () => Promise<void>, okText = "删除") {
  Modal.confirm({ title, content, okText, okButtonProps: { type: "danger" }, onOk: () => onOk().catch(() => {}) });
}

function GenerationButton({ workspace, kind, id, processing, generate, onWorkflow, label, images = [] }: {
  workspace: WorkspaceView; kind: WorkflowKind; id: string; processing: boolean; generate: Generate;
  onWorkflow: (kind: WorkflowKind) => void; label: string; images?: Asset[];
}) {
  const workflow = workspace.settings.workflows[kind];
  const configured = Boolean(workflow.graph.trim());
  const icon = kind === WorkflowKind.Video ? <IconVideo /> : <IconImage />;
  if (configured && images.length > 1 && workflow.bindings.some(({ source }) => source === "image")) {
    return <ActionHint label={`${label} · 选择参考图`}>
      <Dropdown trigger="click" render={<Dropdown.Menu>{images.map((image) =>
        <Dropdown.Item key={image.id} onClick={() => generate({ kind, entityId: id, referenceAssetId: image.id })}>
          {image.name}
        </Dropdown.Item>)}</Dropdown.Menu>}>
        <Button theme="light" icon={icon} aria-label={`${label} · 选择参考图`} disabled={processing} />
      </Dropdown>
    </ActionHint>;
  }
  return <IconAction theme="light" icon={icon} disabled={processing}
    label={label} hint={configured ? label : `配置${WORKFLOW_LABEL[kind]}工作流`}
    onClick={() => configured ? generate({ kind, entityId: id }) : onWorkflow(kind)} />;
}

function ShotMediaPicker({ assets, add, disabled }: {
  assets: Asset[]; add: (ids: string[]) => Promise<void>; disabled: boolean;
}) {
  const [ids, setIds] = useState<string[]>([]);
  const [adding, setAdding] = useState(false);
  return <div className="shot-media-picker">
    <Select aria-label="选择分镜素材" placeholder="选择素材" multiple filter maxTagCount={2} value={ids}
      disabled={disabled || adding} onChange={(value) => setIds(value as string[])}
      optionList={assets.filter(({ kind }) => kind !== MediaKind.Audio).map(({ id, name }) => ({ value: id, label: name }))} />
    <IconAction label="添加为参考片段" theme="light" icon={<IconPlus />} disabled={disabled || !ids.length} loading={adding}
      onClick={() => {
        setAdding(true);
        void add(ids).then(() => setIds([])).catch(() => {}).finally(() => setAdding(false));
      }} />
  </div>;
}

export function InspectorHeader({ collapsed, toggle }: { collapsed: boolean; toggle: () => void }) {
  return <div className="inspector-header">
    <IconAction label={collapsed ? "显示属性栏" : "隐藏属性栏"} icon={<IconSidebar />} size="small"
      aria-expanded={!collapsed} onClick={toggle} />
  </div>;
}

export function Inspector({ workspace, selection, edit, rename, onInsert, onWorkflow, onGenerate, sharedAsset, sharedActions,
  onAddReferences, processing, toggle, close }: {
  workspace: WorkspaceView; selection: Selection; edit: Edit; rename: (id: string, name: string) => void;
  onInsert: (id: string, options?: InsertOptions) => void;
  onWorkflow: (kind: WorkflowKind) => void; onGenerate: Generate; processing: boolean; toggle: () => void; close: () => void;
  sharedAsset?: SharedAsset; sharedActions: SharedAssetActions; onAddReferences: (shotId: string, assetIds: string[]) => Promise<void>;
}) {
  const { assets, composition } = workspace;
  const { people, shots, timeline } = composition;
  const id = "id" in selection ? selection.id : undefined;
  const asset = selection.kind === SelectionKind.Asset ? assets.find((item) => item.id === id) : undefined;
  const person = selection.kind === SelectionKind.Person ? people.find((item) => item.id === id) : undefined;
  const shot = selection.kind === SelectionKind.Shot ? shots.find((item) => item.id === id) : undefined;
  const clip = selection.kind === SelectionKind.Clip ? timeline.clips.find((item) => item.id === id) : undefined;
  const track = selection.kind === SelectionKind.Track ? timeline.tracks.find((item) => item.id === id) : undefined;
  const forKind = (kind: MediaKind) => assets.filter((item) => item.kind === kind)
    .map(({ id, name }) => ({ value: id, label: name }));
  const mutate = (op: Parameters<Edit>[0]) => void edit(op).catch(() => {});
  const patchPerson = (patch: Partial<Person>) => mutate((latest) => {
    const value = latest.composition.people.find((item) => item.id === id);
    return value ? [{ type: Operation.PutPeople, people: [{ ...value, ...patch }] }] : [];
  });
  const patchShot = (patch: Partial<Shot>) => mutate((latest) => {
    const value = latest.composition.shots.find((item) => item.id === id);
    return value ? [{ type: Operation.PutShots, shots: [{ ...value, ...patch }] }] : [];
  });
  const patchTrack = (patch: Partial<Track>) => mutate((latest) => {
    const value = latest.composition.timeline.tracks.find((item) => item.id === id);
    return value ? [{ type: Operation.PutTracks, tracks: [{ ...value, ...patch }] }] : [];
  });
  const patchClip = (patch: Partial<Clip>) => mutate((latest) => {
    const value = latest.composition.timeline.clips.find((item) => item.id === id);
    return value ? [{ type: Operation.PutClips, clips: [
      linkReferenceClip(latest.composition, fitFades({ ...value, ...patch }), value.trackId),
    ] }] : [];
  });
  function remove(type: typeof Operation.RemovePeople | typeof Operation.RemoveShots | typeof Operation.RemoveTracks, details: string) {
    if (id) confirmDelete("删除所选项", details, async () => {
      await edit([{ type, ids: [id] }]);
      close();
    });
  }
  const clipTrack = clip ? timeline.tracks.find((item) => item.id === clip.trackId) : undefined;
  const clipAsset = clip ? assets.find((item) => item.id === clip.assetId) : undefined;
  const shotTrack = shot && timeline.tracks.find((item) => item.id === shot.trackId);
  const shotLocked = Boolean(shotTrack?.locked || shotTrack?.disabled);
  const shotMedia = shot ? shotAssets(timeline, shot, assets) : [];
  const shotImages = shotMedia.filter(({ kind }) => kind === MediaKind.Image);
  const shotPreview = shotMedia[0];
  const inspectorLabel = {
    project: "属性栏", asset: "素材属性", sharedAsset: "共享素材属性", person: "人设属性", shot: "分镜属性", clip: "片段属性", track: "轨道属性",
  }[selection.kind];

  return <aside className="panel inspector" aria-label={inspectorLabel} {...contextTarget(selection.kind, id)}>
    <InspectorHeader collapsed={false} toggle={toggle} />
    <div className="inspector-body" key={`${selection.kind}:${id ?? ""}`}>
      {sharedAsset ? <SharedAssetProperties asset={sharedAsset} assets={assets} actions={sharedActions} /> :
        asset ? <AssetProperties asset={asset} assets={assets} rename={rename} insert={onInsert} sharedActions={sharedActions}
          referenceInUse={"sharedId" in asset && compositionAssetIds(composition).has(asset.id)} /> : person ? <>
        <TextField label="名称" value={person.name} required onCommit={(name) => patchPerson({ name })} />
        <FieldSelect label="参考图" value={person.imageAssetId} items={forKind(MediaKind.Image)} onChange={(imageAssetId) => patchPerson({ imageAssetId })} />
        <TextField label="人物设定" value={person.description} multiline onCommit={(description) => patchPerson({ description })} />
        <TextField label="生图提示词" value={person.prompt} multiline placeholder="输入中文提示词" onCommit={(prompt) => patchPerson({ prompt })} />
        <Space wrap>
          <GenerationButton workspace={workspace} kind={WorkflowKind.Person} id={person.id} processing={processing}
            generate={onGenerate} onWorkflow={onWorkflow} label="生成参考图" />
          <IconAction type="danger" label="删除人设" icon={<IconDelete />}
            onClick={() => remove(Operation.RemovePeople, "删除该人设会解除分镜中的关联。")} />
        </Space>
      </> : shot ? <>
        {shotPreview && <div className="inspector-thumbnail"><MediaThumbnail workspace={workspace} asset={shotPreview} /></div>}
        <TextField label="镜头名称" value={shot.title} required onCommit={(title) => patchShot({ title })} />
        <FieldSelect label="分镜轨" value={shot.trackId} items={timeline.tracks.filter((item) => item.kind === TrackKind.Storyboard &&
          (item.id === shot.trackId || (!item.locked && !item.disabled))).map(({ id, name }) => ({ value: id, label: name }))}
          disabled={shotLocked} clearable={false} onChange={(trackId) => { if (trackId) patchShot({ trackId }); }} />
        <div className="field-pair">
          <TimeField label="开始位置" frames={shot.start} disabled={shotLocked} onCommit={(start) => patchShot({ start })} />
          <TimeField label="镜头时长" frames={shot.duration} minimum={1} disabled={shotLocked}
            onCommit={(duration) => patchShot({ duration })} />
        </div>
        <div className="field"><Text>关联人设</Text><Select aria-label="关联人设" multiple filter showClear
          value={shot.personIds} optionList={people.map(({ id, name }) => ({ value: id, label: name }))}
          onChange={(value) => patchShot({ personIds: value as string[] })} /></div>
        <ShotMediaPicker assets={assets} add={(ids) => onAddReferences(shot.id, ids)} disabled={shotLocked} />
        <TextField label="画面描述" value={shot.description} multiline onCommit={(description) => patchShot({ description })} />
        <TextField label="生图提示词" value={shot.prompt} multiline placeholder="输入中文提示词" onCommit={(prompt) => patchShot({ prompt })} />
        <TextField label="运镜提示词" value={shot.motionPrompt} multiline placeholder="输入中文提示词" onCommit={(motionPrompt) => patchShot({ motionPrompt })} />
        <Space wrap>
          <GenerationButton workspace={workspace} kind={WorkflowKind.Frame} id={shot.id} processing={processing}
            generate={onGenerate} onWorkflow={onWorkflow} label="生成分镜图" images={shotImages} />
          <GenerationButton workspace={workspace} kind={WorkflowKind.Video} id={shot.id} processing={processing}
            generate={onGenerate} onWorkflow={onWorkflow} label="生成视频" images={shotImages} />
          <IconAction type="danger" icon={<IconDelete />} label="删除分镜" disabled={shotLocked}
            onClick={() => remove(Operation.RemoveShots, "将从时间线移除此分镜。")} />
        </Space>
      </> : clip && clipTrack ? <>
        {clipAsset && <Text ellipsis={{ showTooltip: true }}>{clipAsset.name}</Text>}
        {clipAsset && clipTrack.kind === TrackKind.Reference && <IconAction label="加入剪辑" theme="light" icon={<IconLayers />}
          onClick={() => onInsert(clipAsset.id, { start: clip.start, duration: clip.duration, sourceStart: clip.sourceStart,
            volume: clip.volume, fadeIn: clip.fadeIn, fadeOut: clip.fadeOut })} />}
        {clipAsset?.generation && <GenerationProperties asset={clipAsset} assets={assets} />}
        <FieldSelect label="轨道" value={clip.trackId} items={timeline.tracks.filter((item) => item.id === clip.trackId ||
          (clipAsset ? acceptsAsset(item, clipAsset) && clipFitsSource(clip, clipAsset, item.kind) :
            item.kind === TrackKind.Captions && !item.locked && !item.disabled))
          .map(({ id, name }) => ({ value: id, label: name }))} disabled={clipTrack.locked}
          onChange={(trackId) => { if (trackId) patchClip({ trackId }); }} />
        <div className="field-pair">
          <TimeField label="开始位置" frames={clip.start} disabled={clipTrack.locked} onCommit={(start) => patchClip({ start })} />
          <TimeField label="片段时长" frames={clip.duration} minimum={1} disabled={clipTrack.locked} onCommit={(duration) => patchClip({ duration })} />
        </div>
        {clipAsset && clipAsset.kind !== MediaKind.Image && <TimeField label="素材入点" frames={clip.sourceStart}
          disabled={clipTrack.locked} onCommit={(sourceStart) => patchClip({ sourceStart })} />}
        {clipAsset?.hasAudio && <VolumeField volume={clip.volume} disabled={clipTrack.locked}
          onCommit={(volume) => patchClip({ volume })} />}
        {!clipAsset && <TextField label="字幕文本" value={clip.caption} multiline required
          onCommit={(caption) => { if (!clipTrack.locked) patchClip({ caption }); }} />}
        <div className="field-pair">
          <TimeField label="淡入" frames={clip.fadeIn} disabled={clipTrack.locked} onCommit={(fadeIn) => patchClip({ fadeIn })} />
          <TimeField label="淡出" frames={clip.fadeOut} disabled={clipTrack.locked} onCommit={(fadeOut) => patchClip({ fadeOut })} />
        </div>
      </> : track ? <>
        <Text type="tertiary">{TRACK_LABEL[track.kind]}</Text>
        <TextField label="轨道名称" value={track.name} required onCommit={(name) => patchTrack({ name })} />
        {track.kind === TrackKind.Reference && <FieldSelect label="父分镜轨" value={track.parentTrackId ?? null}
          items={timeline.tracks.filter(({ kind }) => kind === TrackKind.Storyboard).map(({ id, name }) => ({ value: id, label: name }))}
          clearable={false} disabled={track.locked}
          onChange={(parentTrackId) => { if (parentTrackId) patchTrack({ parentTrackId }); }} />}
        <Toggle label={track.kind === TrackKind.Storyboard || track.kind === TrackKind.Reference ? "显示" : "启用"}
          checked={!track.disabled} onChange={(checked) => patchTrack({ disabled: !checked })} />
        {(track.kind === TrackKind.Video || track.kind === TrackKind.Audio) &&
          <Toggle label="静音" checked={track.muted} onChange={(muted) => patchTrack({ muted })} />}
        <Toggle label="锁定" checked={track.locked} onChange={(locked) => patchTrack({ locked })} />
        <IconAction label="删除轨道" type="danger" theme="light" disabled={track.locked} icon={<IconDelete />}
          onClick={() => remove(Operation.RemoveTracks, track.kind === TrackKind.Storyboard ?
            "删除轨道将移除该轨道上的分镜、参考子轨和参考片段。" : "删除轨道将移除该轨道上的全部剪辑片段。")} />
      </> : <Empty className="panel-empty" image={<IconSetting size="extra-large" />} description="未选中对象" />}
    </div>
  </aside>;
}

function AssetProperties({ asset, assets, rename, insert, sharedActions, referenceInUse }: {
  asset: Asset; assets: Asset[]; rename: (id: string, name: string) => void; insert: (id: string) => void;
  sharedActions: SharedAssetActions; referenceInUse: boolean;
}) {
  return <>
    <TextField label="素材名称" value={asset.name} required onCommit={(name) => rename(asset.id, name)} />
    <AssetDetails asset={asset} />
    <Space spacing={6}>
      <IconAction label="加入剪辑" theme="light" icon={<IconPlus />} onClick={() => insert(asset.id)} />
      {"sharedId" in asset ? <IconAction type="danger" label="移出工程" icon={<IconDelete />}
        disabled={referenceInUse} hint={referenceInUse ? "请先解除时间线或角色设定中的引用" : undefined}
        onClick={() => confirmDelete("移出工程", `从当前工程移出「${asset.name}」。共享素材及历史版本中的引用仍可使用。`,
          () => sharedActions.remove(asset.id), "移出")} /> :
        <IconAction label="加入共享素材" icon={<IconShareStroked />} onClick={() => sharedActions.publish(asset.id)} />}
    </Space>
    {asset.generation && <GenerationProperties asset={asset} assets={assets} />}
  </>;
}

function SharedAssetProperties({ asset, assets, actions }: { asset: SharedAsset; assets: Asset[]; actions: SharedAssetActions }) {
  const inProject = assets.some((item) => "sharedId" in item && item.sharedId === asset.sharedId);
  return <>
    <Text strong>{asset.name}</Text>
    <Space spacing={6} wrap>
      <Button size="small" theme="light" icon={<IconPlus aria-hidden />} disabled={inProject}
        onClick={() => actions.add(asset.id)}>{inProject ? "已在工程中" : "添加到工程"}</Button>
      <IconAction type="danger" label="移出共享区" icon={<IconDelete />}
        onClick={() => confirmDelete("移出共享区", `「${asset.name}」将从共享区隐藏。已有工程引用仍可使用。`,
          () => actions.unlist(asset.id), "移出")} />
    </Space>
    <AssetDetails asset={asset} />
    {asset.generation && <GenerationProperties asset={asset} assets={assets} />}
  </>;
}

function AssetDetails({ asset }: { asset: Asset }) {
  return <>
    {asset.notes && <TextArea aria-label="素材备注" value={asset.notes} readOnly autosize={{ minRows: 2, maxRows: 7 }} />}
    <dl className="asset-details">
      <dt>类型</dt><dd>{MEDIA_LABEL[asset.kind]}</dd>
      {asset.width > 0 && <><dt>分辨率</dt><dd>{asset.width} × {asset.height}</dd></>}
      {asset.duration > 0 && <><dt>时长</dt><dd>{(asset.duration / FPS).toFixed(2)} 秒</dd></>}
    </dl>
  </>;
}

const GENERATION_SOURCE_LABEL = { comfyui: "ComfyUI", imagegen: "ImageGen", ffmpeg: "FFmpeg" };

function GenerationProperties({ asset, assets }: { asset: Asset; assets: Asset[] }) {
  const generation = asset.generation!;
  const reference = assets.find(({ id }) => id === generation.referenceAssetId);
  return <>
    <dl className="asset-details">
      <dt>生成工具</dt><dd>{GENERATION_SOURCE_LABEL[generation.source]}</dd>
      <dt>工作流</dt><dd>{WORKFLOW_LABEL[generation.workflow]}</dd>
      <dt>生成对象</dt><dd>{generation.targetName}</dd>
      {generation.seed !== undefined && <><dt>随机种子</dt><dd>{generation.seed}</dd></>}
      {reference && <><dt>参考图</dt><dd>{reference.name}</dd></>}
    </dl>
    {generation.prompt && <div className="field">
      <Text>提示词</Text>
      <TextArea aria-label="生成提示词" value={generation.prompt} readOnly autosize={{ minRows: 2, maxRows: 7 }} />
    </div>}
  </>;
}
