import { IconDelete, IconHistory, IconLink, IconPlus, IconRestore, IconSave, IconUpload } from "@douyinfe/semi-icons";
import { Banner, Input, InputNumber, Modal, Select, Space, Switch, Tabs, TextArea, Typography, Upload } from "@douyinfe/semi-ui";
import { useState } from "react";
import { DEFAULT_EXPORT_OPTIONS, EXPORT_FRAME_RATES, ExportQuality, ExportResolution } from "../shared/export";
import type { ExportOptions } from "../shared/export";
import { FPS, WORKFLOW_LABEL, WorkflowKind } from "../shared/project";
import type { WorkbenchSettingsChange, Workflow, WorkflowInput, WorkspaceView } from "../shared/project";
import { ContextKind, contextTarget } from "./ai-context";
import { errorMessage } from "./api";
import { IconAction } from "./icon-action";

const { Text } = Typography;

const ExportRange = { Whole: "whole", Custom: "custom" } as const;
const QUALITY_LABEL = { [ExportQuality.Compact]: "省空间", [ExportQuality.Standard]: "标准", [ExportQuality.High]: "高" };

export function ExportDialog({ totalFrames, close, submit }: {
  totalFrames: number; close: () => void; submit: (options: ExportOptions) => void;
}) {
  const [options, setOptions] = useState(DEFAULT_EXPORT_OPTIONS);
  const [custom, setCustom] = useState(false);
  const [start, setStart] = useState<number>();
  const [end, setEnd] = useState<number>();
  const limit = totalFrames / FPS;
  const startFrame = Math.round((start ?? 0) * FPS);
  const endFrame = Math.round((end ?? limit) * FPS);
  const invalid = custom && (startFrame < 0 || startFrame >= endFrame || endFrame > totalFrames);

  function confirm() {
    if (!invalid && totalFrames > 0) submit({ ...options, ...(custom && { range: { start: startFrame, end: endFrame } }) });
  }

  return <Modal title="导出 MP4" visible width={460} okText="导出" cancelText="取消" onCancel={close} onOk={confirm}
    okButtonProps={{ disabled: invalid || !totalFrames }}>
    <div className="dialog-fields">
      <div className="field"><label htmlFor="export-range">导出范围</label>
        <Select id="export-range" aria-label="导出范围" value={custom ? ExportRange.Custom : ExportRange.Whole}
          optionList={[{ value: ExportRange.Whole, label: "整条时间线" }, { value: ExportRange.Custom, label: "自选区间" }]}
          onChange={(value) => setCustom(value === ExportRange.Custom)} />
      </div>
      {custom && <div className="field-pair">
        <div className="field"><label htmlFor="export-in">开始（秒）</label>
          <InputNumber id="export-in" aria-label="开始（秒）" value={start ?? 0} min={0} max={limit} precision={3} step={1 / FPS}
            onChange={(value) => setStart(value === "" ? undefined : Number(value))} /></div>
        <div className="field"><label htmlFor="export-out">结束（秒）</label>
          <InputNumber id="export-out" aria-label="结束（秒）" value={end ?? Number(limit.toFixed(3))} min={0} max={Number(limit.toFixed(3))}
            precision={3} step={1 / FPS} onChange={(value) => setEnd(value === "" ? undefined : Number(value))} /></div>
      </div>}
      {invalid && <Text type="danger" role="alert">请选择时间线内的区间，结束时间须晚于开始时间。</Text>}
      <div className="field-pair">
        <div className="field"><label htmlFor="export-resolution">分辨率</label>
          <Select id="export-resolution" aria-label="分辨率" value={options.resolution}
            optionList={Object.values(ExportResolution).map((value) => ({ value, label: value }))}
            onChange={(resolution) => setOptions({ ...options, resolution: resolution as ExportOptions["resolution"] })} />
        </div>
        <div className="field"><label htmlFor="export-fps">帧率</label>
          <Select id="export-fps" aria-label="帧率" value={options.frameRate}
            optionList={EXPORT_FRAME_RATES.map((value) => ({ value, label: `${value} fps` }))}
            onChange={(frameRate) => setOptions({ ...options, frameRate: frameRate as ExportOptions["frameRate"] })} />
        </div>
      </div>
      <div className="field"><label htmlFor="export-quality">画质</label>
        <Select id="export-quality" aria-label="画质" value={options.quality}
          optionList={Object.values(ExportQuality).map((value) => ({ value, label: QUALITY_LABEL[value] }))}
          onChange={(quality) => setOptions({ ...options, quality: quality as ExportOptions["quality"] })} />
      </div>
      <Space spacing={8}><Text>嵌入字幕</Text><Switch aria-label="嵌入字幕" checked={options.captions}
        onChange={(captions) => setOptions({ ...options, captions })} /></Space>
    </div>
  </Modal>;
}

export function VersionsDialog({ workspace, close, save, restore }: {
  workspace: WorkspaceView; close: () => void; save: (name: string) => Promise<void>; restore: (id: string) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  async function createVersion() {
    if (!name.trim() || pending) return;
    setPending(true);
    try { await save(name.trim()); setName(""); }
    catch { /* 写入错误由工作台统一处理。 */ }
    finally { setPending(false); }
  }
  return <Modal title="工程版本" visible onCancel={close} footer={null} width={560}>
    <div className="dialog-fields" {...contextTarget(ContextKind.Versions)}>
      <div className="joined-fields">
        <Input value={name} onChange={setName} placeholder="版本名称" aria-label="版本名称" maxLength={200}
          onEnterPress={() => void createVersion()} />
        <IconAction label="保存版本" theme="solid" disabled={!name.trim()} loading={pending} icon={<IconSave />}
          onClick={() => void createVersion()} />
      </div>
      {workspace.versions.length ? <div className="version-list">
        {workspace.versions.map((version) => <div key={version.id} className="version-row" {...contextTarget(ContextKind.Version, version.id)}>
          <IconHistory /><div className="version-detail"><Text ellipsis>{version.name}</Text>
            <Text size="small" type="tertiary">{new Date(version.at).toLocaleString("zh-CN")}</Text></div>
          <IconAction label="恢复版本" icon={<IconRestore />} onClick={() => Modal.confirm({
            title: "恢复工程版本", content: "当前状态将先保存为版本，然后恢复所选版本。",
            okText: "恢复", onOk: () => restore(version.id).catch(() => {}),
          })} />
        </div>)}
      </div> : <Text type="tertiary">暂无历史版本</Text>}
    </div>
  </Modal>;
}

const INPUT_LABEL: Record<WorkflowInput, string> = {
  prompt: "提示词", image: "参考图", seed: "随机种子", duration: "时长（秒）", filename: "文件前缀",
};
type Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;

function nodeInputs(graph: string): Graph {
  try {
    const value = JSON.parse(graph) as Graph;
    return Object.fromEntries(Object.entries(value).filter(([, node]) =>
      node && typeof node.class_type === "string" && node.inputs && typeof node.inputs === "object"));
  } catch { return {}; }
}

const SettingsTab = { Project: "project", Generation: "generation" } as const;

/** 工程和生成设置保存在同一草稿里，跨标签编辑后统一提交。 */
export function WorkbenchSettingsDialog({ workspace, workflowKind, close, save, test }: {
  workspace: WorkspaceView; workflowKind?: WorkflowKind; close: () => void;
  save: (change: WorkbenchSettingsChange) => Promise<void>; test: (url: string) => Promise<void>;
}) {
  const [initial] = useState(() => ({
    fileVersion: workspace.fileVersion, settings: workspace.settings,
    project: { title: workspace.composition.title, brief: workspace.composition.brief },
  }));
  const [project, setProject] = useState(initial.project);
  const [settings, setSettings] = useState(initial.settings);
  const [tab, setTab] = useState<string>(workflowKind ? SettingsTab.Generation : SettingsTab.Project);
  const [kind, setKind] = useState<WorkflowKind>(workflowKind ?? WorkflowKind.Person);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [status, setStatus] = useState<{ error: boolean; text: string }>();
  const title = project.title.trim();
  const projectChanged = title !== initial.project.title || project.brief !== initial.project.brief;
  const settingsChanged = JSON.stringify(settings) !== JSON.stringify(initial.settings);
  const workflow = settings.workflows[kind];
  const nodes = nodeInputs(workflow.graph);
  const setWorkflow = (next: Workflow) => setSettings((current) => ({
    ...current, workflows: { ...current.workflows, [kind]: next },
  }));
  async function testConnection() {
    setTesting(true);
    setStatus(undefined);
    try { await test(settings.comfyUrl); setStatus({ error: false, text: "连接成功" }); }
    catch (error) { setStatus({ error: true, text: errorMessage(error) }); }
    finally { setTesting(false); }
  }
  async function saveChanges() {
    setSaving(true);
    try {
      await save({
        fileVersion: initial.fileVersion, project: projectChanged ? { ...project, title } : undefined,
        settings: settingsChanged ? settings : undefined,
      });
      close();
    } catch { /* 写入错误由工作台统一处理。 */ }
    finally { setSaving(false); }
  }
  return <Modal title="工作台设置" visible onCancel={() => { if (!saving) close(); }} width={650} maskClosable={false}
    footer={<IconAction label="保存设置" icon={<IconSave />} theme="solid" loading={saving}
      disabled={!title || (!projectChanged && !settingsChanged)} onClick={() => void saveChanges()} />}>
    <Tabs activeKey={tab} onChange={setTab} tabList={[
      { tab: "工程", itemKey: SettingsTab.Project }, { tab: "ComfyUI", itemKey: SettingsTab.Generation },
    ]} />
    {tab === SettingsTab.Project ? <div className="dialog-fields settings-content" {...contextTarget(ContextKind.Settings)}>
      <div className="field">
        <label htmlFor="settings-project-title">工程名称</label>
        <Input id="settings-project-title" value={project.title} maxLength={200}
          onChange={(title) => setProject((current) => ({ ...current, title }))} />
      </div>
      <div className="field">
        <label htmlFor="settings-project-brief">工程备注</label>
        <TextArea id="settings-project-brief" value={project.brief} autosize={{ minRows: 3, maxRows: 8 }}
          onChange={(brief) => setProject((current) => ({ ...current, brief }))} />
      </div>
    </div> : <div className="dialog-fields settings-content" {...contextTarget(ContextKind.Workflow, kind)}>
      <div className="field"><label htmlFor="settings-comfy-url">本机地址</label><div className="joined-fields">
        <Input id="settings-comfy-url" value={settings.comfyUrl} onChange={(comfyUrl) => {
          setStatus(undefined);
          setSettings((current) => ({ ...current, comfyUrl }));
        }} />
        <IconAction label="测试连接" theme="light" icon={<IconLink />} loading={testing}
          disabled={!settings.comfyUrl.trim()} onClick={() => void testConnection()} />
      </div></div>
      {status && <Banner type={status.error ? "danger" : "success"} description={status.text} closeIcon={null} />}
      <div className="workflow-actions">
        <Select aria-label="工作流用途" value={kind} optionList={Object.values(WorkflowKind)
          .map((value) => ({ value, label: WORKFLOW_LABEL[value] }))}
          onChange={(value) => setKind(value as WorkflowKind)} />
        <Upload action="" uploadTrigger="custom" showUploadList={false} fileList={[]} accept=".json,application/json"
          onFileChange={async ([file]) => { if (file) setWorkflow({ graph: await file.text(), bindings: [] }); }}>
          <IconAction label="导入工作流 JSON" theme="light" icon={<IconUpload />} />
        </Upload>
        {workflow.graph && <IconAction label="清空当前工作流" icon={<IconDelete />}
          onClick={() => setWorkflow({ graph: "", bindings: [] })} />}
      </div>
      {!workflow.graph && <Text type="tertiary">未配置</Text>}
      {workflow.graph && !Object.keys(nodes).length && <Banner type="warning" description="请选择 ComfyUI 的 API 格式 JSON。" closeIcon={null} />}
      {workflow.bindings.map((binding, index) => {
        const update = (patch: Partial<typeof binding>) => setWorkflow({
          ...workflow, bindings: workflow.bindings.map((item, at) => at === index ? { ...item, ...patch } : item),
        });
        return <div key={index} className="binding-row">
          <Select aria-label="工程参数" value={binding.source} optionList={Object.entries(INPUT_LABEL)
            .map(([value, label]) => ({ value, label }))} onChange={(value) => update({ source: value as WorkflowInput })} />
          <Select aria-label="工作流节点" value={binding.node} optionList={Object.entries(nodes)
            .map(([value, node]) => ({ value, label: `${value} · ${node.class_type}` }))} onChange={(value) => {
            const node = String(value);
            update({ node, input: Object.keys(nodes[node].inputs)[0] ?? "" });
          }} />
          <Select aria-label="节点输入" value={binding.input}
            optionList={Object.keys(nodes[binding.node]?.inputs ?? {}).map((value) => ({ label: value, value }))}
            onChange={(value) => update({ input: String(value) })} />
          <IconAction label="移除参数绑定" icon={<IconDelete />} onClick={() => setWorkflow({
            ...workflow, bindings: workflow.bindings.filter((_, at) => at !== index),
          })} />
        </div>;
      })}
      {Object.keys(nodes).length > 0 && <IconAction label="添加参数绑定" theme="light" icon={<IconPlus />} onClick={() => {
        const first = Object.entries(nodes).find(([, node]) => Object.keys(node.inputs).length);
        if (first) setWorkflow({ ...workflow, bindings: [...workflow.bindings,
          { source: "prompt", node: first[0], input: Object.keys(first[1].inputs)[0] }] });
      }} />}
    </div>}
  </Modal>;
}
