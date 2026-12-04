import { IconCheckboxTick, IconFilterStroked, IconImage, IconImport, IconShareStroked, IconUser, IconUserAdd } from "@douyinfe/semi-icons";
import { Button, Dropdown, Empty, RadioGroup, Space, Tag, Typography, Upload } from "@douyinfe/semi-ui";
import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { MediaKind, Operation } from "../shared/project";
import type { Person, SharedAsset, WorkspaceView } from "../shared/project";
import { ContextKind, contextTarget } from "./ai-context";
import { useCtrlWheelZoom } from "./ctrl-wheel-zoom";
import { ActionHint, IconAction } from "./icon-action";
import { MediaThumbnail } from "./media-thumbnail";
import { MEDIA_ACCEPT, MEDIA_DRAG_TYPE, MEDIA_LABEL, SelectionKind } from "./project-edit";
import type { Edit, Selection } from "./project-edit";

const { Text } = Typography;
const Catalog = { Media: "media", Shared: "shared", People: "people" } as const;
type Catalog = (typeof Catalog)[keyof typeof Catalog];
const MEDIA_FILTERS = [{ label: "全部类型", value: undefined },
  ...Object.values(MediaKind).map((value) => ({ label: MEDIA_LABEL[value], value }))];
const THUMBNAIL_SIZE = { min: 64, initial: 132, max: 256 } as const;
const THUMBNAIL_SIZE_KEY = "media-workbench:library-thumbnail-size";

export function Library({ workspace, selection, select, edit, onImport, inserting, onInsert, sharedAssets, onDragAsset }: {
  workspace: WorkspaceView; selection: Selection; select: (value: Selection) => void; edit: Edit;
  onImport: (files: File[]) => void; inserting: boolean; onInsert: (assetId: string) => void;
  sharedAssets: SharedAsset[];
  onDragAsset: (assetId?: string) => void;
}) {
  const panel = useRef<HTMLElement>(null);
  const [catalog, setCatalog] = useState<Catalog>(Catalog.Media);
  const [filter, setFilter] = useState<MediaKind>();
  const [thumbnailSize, setThumbnailSize] = useState(() => {
    const size = Number(localStorage.getItem(THUMBNAIL_SIZE_KEY));
    return size >= THUMBNAIL_SIZE.min && size <= THUMBNAIL_SIZE.max ? size : THUMBNAIL_SIZE.initial;
  });
  useCtrlWheelZoom(panel, (scale) => {
    setThumbnailSize((size) => Math.max(THUMBNAIL_SIZE.min, Math.min(THUMBNAIL_SIZE.max, size * scale)));
  });
  useEffect(() => localStorage.setItem(THUMBNAIL_SIZE_KEY, String(thumbnailSize)), [thumbnailSize]);
  const isMedia = catalog === Catalog.Media;
  const media = isMedia ? workspace.assets : sharedAssets;
  const assets = filter ? media.filter((asset) => asset.kind === filter) : media;
  const people = workspace.composition.people;
  useEffect(() => {
    if (selection.kind === SelectionKind.Person) setCatalog(Catalog.People);
    if (selection.kind === SelectionKind.Asset) setCatalog(Catalog.Media);
    if (selection.kind === SelectionKind.SharedAsset) setCatalog(Catalog.Shared);
  }, [selection]);
  const assetSelection = isMedia ? SelectionKind.Asset : SelectionKind.SharedAsset;

  function addPerson() {
    const person: Person = {
      id: crypto.randomUUID(), name: `人物 ${people.length + 1}`, description: "", prompt: "", imageAssetId: null,
    };
    void edit([{ type: Operation.PutPeople, people: [person] }])
      .then(() => select({ kind: SelectionKind.Person, id: person.id })).catch(() => {});
  }

  return <section ref={panel} className="panel library" aria-label="素材库"
    style={{ "--library-thumbnail-size": `${thumbnailSize}px` } as CSSProperties} {...contextTarget(ContextKind.Library, catalog)}>
    <div className="library-toolbar">
      <RadioGroup aria-label="素材库分类" type="button" buttonSize="small" direction="horizontal" value={catalog}
        onChange={(event) => setCatalog(event.target.value as Catalog)} options={[
          { label: <Space spacing={4}><IconImage aria-hidden />工程</Space>, value: Catalog.Media },
          { label: <Space spacing={4}><IconShareStroked aria-hidden />共享</Space>, value: Catalog.Shared },
          { label: <Space spacing={5}><IconUser aria-hidden />设定</Space>, value: Catalog.People },
        ]} />
      <Space spacing={3}>
        {catalog !== Catalog.People ? <>
          <ActionHint label={filter ? `筛选素材 · ${MEDIA_LABEL[filter]}` : "筛选素材"} position="top">
            <Dropdown trigger="click" position="bottomRight" render={<Dropdown.Menu>
              {MEDIA_FILTERS.map(({ label, value }) =>
                <Dropdown.Item key={label} onClick={() => setFilter(value)}
                  icon={filter === value ? <IconCheckboxTick /> : undefined}>{label}</Dropdown.Item>)}
            </Dropdown.Menu>}>
              <Button size="small" aria-label="筛选素材" aria-haspopup="menu" theme={filter ? "light" : "borderless"}
                icon={<IconFilterStroked />} />
            </Dropdown>
          </ActionHint>
          {isMedia && <Upload action="" uploadTrigger="custom" showUploadList={false} fileList={[]} accept={MEDIA_ACCEPT}
            multiple disabled={inserting} onFileChange={(files) => { if (files.length) onImport(files); }}>
            <IconAction size="small" label="导入素材" position="bottom" icon={<IconImport />} loading={inserting} />
          </Upload>}
        </> : <IconAction size="small" label="新增角色设定" position="bottom" icon={<IconUserAdd />} onClick={addPerson} />}
      </Space>
    </div>
    {catalog !== Catalog.People ?
      <div className="library-items" onDragOver={(event) => {
        if (isMedia && event.dataTransfer.types.includes("Files")) event.preventDefault();
      }} onDrop={(event) => {
        if (isMedia && event.dataTransfer.files.length) {
          event.preventDefault();
          onImport([...event.dataTransfer.files]);
        }
      }}>
        {assets.length ? <div className="library-grid">
          {assets.map((asset) => <Button key={asset.id} type="tertiary" theme="borderless"
            {...contextTarget(assetSelection, asset.id)}
            className="library-tile" aria-pressed={selection.kind === assetSelection && selection.id === asset.id}
            onClick={() => select({ kind: assetSelection, id: asset.id })}
            onDoubleClick={isMedia ? () => onInsert(asset.id) : undefined} draggable={isMedia}
            onDragStart={(event) => {
              if (!isMedia) return;
              event.dataTransfer.setData(MEDIA_DRAG_TYPE, asset.id);
              event.dataTransfer.effectAllowed = "copy";
              onDragAsset(asset.id);
            }} onDragEnd={() => onDragAsset()}>
            <span className="library-thumbnail">
              <MediaThumbnail workspace={isMedia ? workspace : undefined} asset={asset} />
              {isMedia && "sharedId" in asset && <Tag className="library-shared-tag" size="small" type="solid" color="blue">共享</Tag>}
            </span>
            <Text size="small" className="library-name" ellipsis={{ showTooltip: true }}>{asset.name}</Text>
          </Button>)}
        </div> : <Empty className="panel-empty" image={<IconImage size="extra-large" />}
          description={filter ? "没有匹配的素材" : isMedia ? "拖入或导入素材" : "暂无共享素材"} />}
      </div> :
      <div className="library-items">
        {people.length ? <div className="library-grid">
          {people.map((person) => {
            const portrait = workspace.assets.find(({ id }) => id === person.imageAssetId);
            return <Button key={person.id} type="tertiary" theme="borderless"
              {...contextTarget(ContextKind.Person, person.id)}
              className="library-tile" aria-pressed={selection.kind === SelectionKind.Person && selection.id === person.id}
              onClick={() => select({ kind: SelectionKind.Person, id: person.id })}>
              <span className="library-thumbnail">
                {portrait ? <MediaThumbnail workspace={workspace} asset={portrait} /> : <IconUser size="large" />}
              </span>
              <Text size="small" className="library-name" ellipsis={{ showTooltip: true }}>{person.name}</Text>
            </Button>;
          })}
        </div> : <Empty className="panel-empty" image={<IconUser size="extra-large" />} description="暂无设定" />}
      </div>}
  </section>;
}
