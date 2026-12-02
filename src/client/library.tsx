import { IconCheckboxTick, IconFilterStroked, IconImage, IconImport, IconShareStroked, IconUser, IconUserAdd } from "@douyinfe/semi-icons";
import { Button, Dropdown, Empty, RadioGroup, Space, Typography, Upload } from "@douyinfe/semi-ui";
import { useEffect, useState } from "react";
import { MediaKind, Operation } from "../shared/project";
import type { Asset, Person, WorkspaceView } from "../shared/project";
import { ContextKind, contextTarget } from "./ai-context";
import { ActionHint, IconAction } from "./icon-action";
import { MediaThumbnail } from "./media-thumbnail";
import { MEDIA_ACCEPT, MEDIA_DRAG_TYPE, MEDIA_LABEL, SelectionKind } from "./project-edit";
import type { Edit, Selection } from "./project-edit";

const { Text } = Typography;
const Catalog = { Media: "media", Shared: "shared", People: "people" } as const;
type Catalog = (typeof Catalog)[keyof typeof Catalog];
const MEDIA_FILTERS = [{ label: "全部类型", value: undefined },
  ...Object.values(MediaKind).map((value) => ({ label: MEDIA_LABEL[value], value }))];

export function Library({ workspace, selection, select, edit, onImport, inserting, onInsert, sharedAssets, onUseShared, onDragAsset }: {
  workspace: WorkspaceView; selection: Selection; select: (value: Selection) => void; edit: Edit;
  onImport: (files: File[]) => void; inserting: boolean; onInsert: (assetId: string) => void;
  sharedAssets: Asset[]; onUseShared: (id: string) => void;
  onDragAsset: (assetId?: string) => void;
}) {
  const [catalog, setCatalog] = useState<Catalog>(Catalog.Media);
  const [filter, setFilter] = useState<MediaKind>();
  const isMedia = catalog === Catalog.Media;
  const media = isMedia ? workspace.assets : sharedAssets;
  const assets = filter ? media.filter((asset) => asset.kind === filter) : media;
  const people = workspace.composition.people;
  useEffect(() => {
    if (selection.kind === SelectionKind.Person) setCatalog(Catalog.People);
    if (selection.kind === SelectionKind.Asset) setCatalog(Catalog.Media);
  }, [selection]);

  function addPerson() {
    const person: Person = {
      id: crypto.randomUUID(), name: `人物 ${people.length + 1}`, description: "", prompt: "", imageAssetId: null,
    };
    void edit([{ type: Operation.PutPeople, people: [person] }])
      .then(() => select({ kind: SelectionKind.Person, id: person.id })).catch(() => {});
  }

  return <section className="panel library" aria-label="素材库" {...contextTarget(ContextKind.Library, catalog)}>
    <div className="library-toolbar">
      <RadioGroup aria-label="素材库分类" type="button" buttonSize="small" direction="horizontal" value={catalog}
        onChange={(event) => setCatalog(event.target.value as Catalog)} options={[
          { label: <Space spacing={4}><IconImage aria-hidden />工程</Space>, value: Catalog.Media },
          { label: <Space spacing={4}><IconShareStroked aria-hidden />共享</Space>, value: Catalog.Shared },
          { label: <Space spacing={5}><IconUser aria-hidden />人设</Space>, value: Catalog.People },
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
        </> : <IconAction size="small" label="新增人设" position="bottom" icon={<IconUserAdd />} onClick={addPerson} />}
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
            {...contextTarget(isMedia ? ContextKind.Asset : ContextKind.SharedAsset, asset.id)}
            className="library-tile" aria-pressed={isMedia ? selection.kind === SelectionKind.Asset && selection.id === asset.id : undefined}
            aria-label={isMedia ? undefined : `加入工程 · ${asset.name}`}
            onClick={() => isMedia ? select({ kind: SelectionKind.Asset, id: asset.id }) : onUseShared(asset.id)}
            onDoubleClick={isMedia ? () => onInsert(asset.id) : undefined} draggable={isMedia}
            onDragStart={(event) => {
              if (!isMedia) return;
              event.dataTransfer.setData(MEDIA_DRAG_TYPE, asset.id);
              event.dataTransfer.effectAllowed = "copy";
              onDragAsset(asset.id);
            }} onDragEnd={() => onDragAsset()}>
            <span className="library-thumbnail"><MediaThumbnail workspace={isMedia ? workspace : undefined} asset={asset} /></span>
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
        </div> : <Empty className="panel-empty" image={<IconUser size="extra-large" />} description="暂无人设" />}
      </div>}
  </section>;
}
