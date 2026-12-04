import "@douyinfe/semi-ui/react19-adapter";
import { IconArrowLeft, IconDownload, IconExport, IconFolder, IconFolderOpen, IconHistory, IconPlus, IconSetting, IconVideo } from "@douyinfe/semi-icons";
import { Banner, Button, ConfigProvider, Empty, Space, Spin, Toast, Typography } from "@douyinfe/semi-ui";
import zhCN from "@douyinfe/semi-ui/lib/es/locale/source/zh_CN";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { ExportOptions } from "../shared/export";
import { Operation, timelineEnd } from "../shared/project";
import type { Composition, GenerationRequest, SharedAsset, WorkflowKind, WorkspaceView } from "../shared/project";
import { api, errorMessage, fetchWorkspace, projectPath, sharedAssetUrl, waitJob } from "./api";
import type { Job } from "./api";
import { ContextKind, contextTarget } from "./ai-context";
import { useAiContextMenu } from "./ai-context-menu";
import { ExportDialog, VersionsDialog, WorkbenchSettingsDialog } from "./dialogs";
import { Editor } from "./editor";
import { ActionHint, IconAction } from "./icon-action";
import { SelectionKind } from "./project-edit";
import type { Edit, Selection } from "./project-edit";
import "./styles.css";

const { Text, Title } = Typography;
const ACTIVE_KEY = "media-workbench:active";
const INSPECTOR_KEY = "media-workbench:inspector-hidden";
const REFRESH_INTERVAL = 850;
const MAX_UNDO = 60;
const PROJECT_SELECTION: Selection = { kind: SelectionKind.Project };
type History = { past: Composition[]; future: Composition[] };
const EMPTY_HISTORY: History = { past: [], future: [] };
const Modal = { Versions: "versions", Settings: "settings", Export: "export" } as const;
type Modal = { kind: typeof Modal.Versions | typeof Modal.Export } | { kind: typeof Modal.Settings; workflow?: WorkflowKind };
const JobKind = { Import: "import", Comfy: "comfy", Export: "export" } as const;
type JobKind = (typeof JobKind)[keyof typeof JobKind];

function App() {
  const [workspace, setWorkspace] = useState<WorkspaceView>();
  const [inspectorHidden, setInspectorHidden] = useState(() => localStorage.getItem(INSPECTOR_KEY) === "true");
  const [sharedAssets, setSharedAssets] = useState<SharedAsset[]>([]);
  const contextMenu = useAiContextMenu(workspace, sharedAssets);
  const current = useRef<WorkspaceView | undefined>(undefined);
  const writeQueue = useRef<Promise<unknown>>(Promise.resolve());
  const [recent, setRecent] = useState<string[]>([]);
  const [selection, setSelection] = useState<Selection>(PROJECT_SELECTION);
  const [modal, setModal] = useState<Modal>();
  const [picking, setPicking] = useState(false);
  const [starting, setStarting] = useState(true);
  const [history, setHistory] = useState<History>(EMPTY_HISTORY);
  const cachedHistory = useRef(history);
  const [fileError, setFileError] = useState<string>();
  const [download, setDownload] = useState<{ projectId: string; path: string }>();
  const [activeJobs, setActiveJobs] = useState(new Set<string>());
  const liveJobs = useRef(new Set<string>());

  const report = useCallback((error: unknown) => Toast.error({ content: errorMessage(error) }), []);
  const changeHistory = useCallback((next: History) => {
    cachedHistory.current = next;
    setHistory(next);
  }, []);
  const accept = useCallback((value: WorkspaceView) => {
    if (current.current?.id !== value.id) return;
    current.current = value;
    setWorkspace(value);
    setFileError(undefined);
  }, []);
  const activate = useCallback((value: WorkspaceView) => {
    current.current = value;
    setWorkspace(value);
    setSelection(PROJECT_SELECTION);
    changeHistory(EMPTY_HISTORY);
    setFileError(undefined);
    setModal(undefined);
    localStorage.setItem(ACTIVE_KEY, value.path);
    setRecent((items) => [value.path, ...items.filter((item) => item !== value.path)]);
  }, [changeHistory]);
  const openProject = useCallback(async (path: string) => {
    await writeQueue.current;
    activate(await api<WorkspaceView>("/api/workspaces", "POST", { path, create: false }));
  }, [activate]);
  useEffect(() => {
    void (async () => {
      try {
        setRecent(await api<string[]>("/api/workspaces"));
        const path = localStorage.getItem(ACTIVE_KEY);
        if (path) await openProject(path);
      } catch (error) {
        localStorage.removeItem(ACTIVE_KEY);
        report(error);
      } finally { setStarting(false); }
    })();
  }, [openProject, report]);

  const workspaceId = workspace?.id;
  const refreshShared = useCallback(async () => setSharedAssets(await api<SharedAsset[]>("/api/shared-assets")), []);
  useEffect(() => { if (workspaceId) void refreshShared().catch(report); }, [workspaceId, refreshShared, report]);
  useEffect(() => {
    if (!workspaceId) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function sync() {
      const before = current.current;
      if (!before || before.id !== workspaceId) return;
      try {
        const next = await fetchWorkspace(before.id, before.fileVersion);
        if (disposed || current.current?.fileVersion !== before.fileVersion) return;
        if (next && next.fileVersion !== before.fileVersion) {
          if (JSON.stringify(next.composition) !== JSON.stringify(before.composition)) changeHistory(EMPTY_HISTORY);
          accept(next);
        } else setFileError(undefined);
      } catch (error) {
        if (!disposed && current.current?.id === before.id) setFileError(errorMessage(error));
      } finally {
        if (!disposed) timer = setTimeout(() => void sync(), REFRESH_INTERVAL);
      }
    }
    timer = setTimeout(() => void sync(), REFRESH_INTERVAL);
    return () => { disposed = true; clearTimeout(timer); };
  }, [workspaceId, accept, changeHistory]);

  const enqueue = useCallback((action: (active: WorkspaceView) => Promise<void>): Promise<void> => {
    const requested = current.current?.id;
    const task = writeQueue.current.then(async () => {
      const active = current.current;
      if (!active || active.id !== requested) return;
      try {
        await action(active);
      } catch (error) {
        report(error);
        const refreshed = await fetchWorkspace(active.id).catch(() => undefined);
        if (refreshed && current.current?.id === active.id &&
            JSON.stringify(refreshed.composition) !== JSON.stringify(current.current.composition)) {
          changeHistory(EMPTY_HISTORY);
        }
        if (refreshed) accept(refreshed);
        throw error;
      }
    });
    writeQueue.current = task.catch(() => {});
    return task;
  }, [accept, changeHistory, report]);

  const edit: Edit = useCallback((changes) => enqueue(async (active) => {
    const operations = typeof changes === "function" ? changes(active) : changes;
    if (!operations.length) return;
    const updated = await api<WorkspaceView>(projectPath(active.id, "/edits"), "POST", {
      fileVersion: active.fileVersion, operations,
    });
    if (updated.revision !== active.revision) changeHistory({
      past: [...cachedHistory.current.past, active.composition].slice(-MAX_UNDO), future: [],
    });
    accept(updated);
  }), [accept, changeHistory, enqueue]);

  function stepHistory(reverse: boolean) {
    void enqueue(async (active) => {
      const { past, future } = cachedHistory.current;
      const snapshot = (reverse ? past : future).at(-1);
      if (!snapshot) return;
      const { title, brief } = active.composition;
      const updated = await api<WorkspaceView>(projectPath(active.id, "/edits"), "POST", {
        fileVersion: active.fileVersion, operations: [{ type: Operation.Composition, composition: { ...snapshot, title, brief } }],
      });
      changeHistory(reverse ? { past: past.slice(0, -1), future: [...future, active.composition] } :
        { past: [...past, active.composition], future: future.slice(0, -1) });
      accept(updated);
    }).catch(() => {});
  }

  function action(suffix: string, method: string, data?: unknown, compositionChanged = false) {
    return enqueue(async (active) => {
      const updated = await api<WorkspaceView>(projectPath(active.id, suffix), method, data);
      if (compositionChanged) changeHistory(EMPTY_HISTORY);
      accept(updated);
    });
  }

  async function pickProject(create: boolean) {
    setPicking(true);
    try {
      await writeQueue.current;
      const directory = await api<WorkspaceView | null>("/api/workspaces/pick", "POST", { create });
      if (directory) activate(directory);
    } catch (error) { report(error); }
    finally { setPicking(false); }
  }

  function beginJob(kind: JobKind, run: (id: string) => Promise<void>) {
    const id = current.current?.id;
    if (!id) return;
    const key = `${id}:${kind}`;
    if (liveJobs.current.has(key)) return;
    liveJobs.current.add(key);
    setActiveJobs(new Set(liveJobs.current));
    void (async () => {
      try { await run(id); }
      catch (error) { report(error); }
      finally { liveJobs.current.delete(key); setActiveJobs(new Set(liveJobs.current)); }
    })();
  }

  function importFiles(files: File[]) {
    beginJob(JobKind.Import, async (id) => {
      const form = new FormData();
      files.forEach((file) => form.append("media", file));
      await api<WorkspaceView>(projectPath(id, "/assets"), "POST", form);
      const refreshed = await fetchWorkspace(id);
      if (refreshed) accept(refreshed);
      Toast.success({ content: `已导入 ${files.length} 项素材` });
    });
  }
  function generate(input: GenerationRequest) {
    beginJob(JobKind.Comfy, async (id) => {
      await writeQueue.current;
      await waitJob(await api<Job<WorkspaceView>>(projectPath(id, "/comfy"), "POST", input));
      const updated = await fetchWorkspace(id);
      if (updated && current.current?.id === id) {
        changeHistory(EMPTY_HISTORY);
        accept(updated);
      }
      Toast.success({ content: "生成素材已入库" });
    });
  }
  function exportMovie(options: ExportOptions) {
    setModal(undefined);
    beginJob(JobKind.Export, async (id) => {
      await writeQueue.current;
      const value = await waitJob(await api<Job<{ file: string }>>(projectPath(id, "/exports"), "POST", options));
      setDownload({ projectId: id, path: projectPath(id, `/exports/${encodeURIComponent(value.file)}`) });
    });
  }
  function rename(id: string, name: string) {
    void enqueue(async (active) => {
      accept(await api<WorkspaceView>(projectPath(active.id, `/assets/${id}`), "PATCH", { name, fileVersion: active.fileVersion }));
    }).catch(() => {});
  }
  function shareAsset(id: string) {
    void enqueue(async (active) => {
      await api<SharedAsset>(projectPath(active.id, `/assets/${id}/share`), "POST");
      await refreshShared();
      Toast.success({ content: "原件已登记到共享库" });
    }).catch(() => {});
  }
  function useShared(id: string) {
    void enqueue(async (active) => {
      const result = await api<{ workspace: WorkspaceView; assetId: string }>(projectPath(active.id, `/shared-assets/${id}`), "POST");
      accept(result.workspace);
      setSelection({ kind: SelectionKind.Asset, id: result.assetId });
      Toast.success({ content: "共享素材已引用到工程" });
    }).catch(() => {});
  }
  function unlistShared(id: string) {
    return enqueue(async () => {
      await api<{ ok: true }>(sharedAssetUrl(id), "DELETE");
      await refreshShared();
      setSelection((value) => value.kind === SelectionKind.SharedAsset && value.id === id ? PROJECT_SELECTION : value);
      Toast.success({ content: "已移出共享区" });
    });
  }
  function removeSharedReference(id: string) {
    return enqueue(async (active) => {
      accept(await api<WorkspaceView>(projectPath(active.id, `/assets/${id}`), "DELETE", { fileVersion: active.fileVersion }));
      setSelection((value) => value.kind === SelectionKind.Asset && value.id === id ? PROJECT_SELECTION : value);
      Toast.success({ content: "已移出工程" });
    });
  }
  function goHome() {
    void writeQueue.current.then(() => {
      current.current = undefined;
      setWorkspace(undefined);
      setModal(undefined);
      localStorage.removeItem(ACTIVE_KEY);
    });
  }
  const busy = (kind: JobKind) => activeJobs.has(`${workspaceId}:${kind}`);
  function toggleInspector() {
    localStorage.setItem(INSPECTOR_KEY, String(!inspectorHidden));
    setInspectorHidden(!inspectorHidden);
  }

  return <div className="workbench" onContextMenu={contextMenu.onContextMenu} onKeyDown={contextMenu.onKeyDown}>
    <header className="appbar">
      <Space spacing={9} className="brand"><span className="brand-mark"><IconVideo /></span><Text strong>媒体工作台</Text></Space>
      {workspace && <>
        <span className="appbar-divider" />
        <IconAction label="返回工程列表" position="bottom" type="tertiary" size="small" icon={<IconArrowLeft />}
          onClick={goHome} disabled={picking} />
        <Text className="project-name" ellipsis={{ showTooltip: true }}>{workspace.composition.title}</Text>
        <Space spacing={7} className="appbar-actions" wrap>
          <IconAction label="打开工程" position="bottom" size="small" icon={<IconFolderOpen />} disabled={picking}
            onClick={() => void pickProject(false)} />
          <IconAction {...contextTarget(ContextKind.Versions)} label="工程版本" position="bottom" size="small"
            icon={<IconHistory />} onClick={() => setModal({ kind: Modal.Versions })} />
          <IconAction {...contextTarget(ContextKind.Settings)} label="工作台设置" position="bottom" size="small"
            icon={<IconSetting />} onClick={() => setModal({ kind: Modal.Settings })} />
          <Button size="small" theme="solid"
            icon={<IconExport aria-hidden />} loading={busy(JobKind.Export)} disabled={!timelineEnd(workspace.composition.timeline)}
            onClick={() => setModal({ kind: Modal.Export })}>导出</Button>
        </Space>
      </>}
    </header>
    {workspace ? <>
      {fileError && <Banner type="danger" description={fileError} closeIcon={null} />}
      {download?.projectId === workspace.id && <Banner type="success" onClose={() => setDownload(undefined)} description={
        <Space spacing={10}><Text>成片已导出</Text>
          <IconAction label="下载成片" size="small" type="tertiary" icon={<IconDownload />}
            onClick={() => { window.location.href = download.path; }} /></Space>
      } />}
      <Editor key={workspace.id} workspace={workspace} selection={selection} select={setSelection} edit={edit}
        undo={() => stepHistory(true)} redo={() => stepHistory(false)} canUndo={history.past.length > 0} canRedo={history.future.length > 0}
        onImport={importFiles} importing={busy(JobKind.Import)} onWorkflow={(workflow) => setModal({ kind: Modal.Settings, workflow })}
        onGenerate={generate} generating={busy(JobKind.Comfy)} rename={rename}
        inspectorHidden={inspectorHidden} toggleInspector={toggleInspector} sharedAssets={sharedAssets}
        sharedActions={{ publish: shareAsset, add: useShared, unlist: unlistShared, remove: removeSharedReference }} />
      {modal?.kind === Modal.Versions && <VersionsDialog workspace={workspace} close={() => setModal(undefined)}
        save={(name) => action("/versions", "POST", { name })}
        restore={(id) => action(`/versions/${id}/restore`, "POST", undefined, true)} />}
      {modal?.kind === Modal.Export && <ExportDialog totalFrames={timelineEnd(workspace.composition.timeline)}
        close={() => setModal(undefined)} submit={exportMovie} />}
      {modal?.kind === Modal.Settings && <WorkbenchSettingsDialog workspace={workspace} workflowKind={modal.workflow}
        close={() => setModal(undefined)} save={(change) => action("/settings", "PATCH", change)}
        test={async (url) => { await api(projectPath(workspace.id, "/comfy/test"), "POST", { url }); }} />}
    </> : <main className="project-home">
      <header className="home-heading"><Title heading={2}>本地工程</Title>
        <Space spacing={8} wrap>
          <IconAction label="打开工程" position="bottom" theme="light" icon={<IconFolderOpen />}
            disabled={starting || picking} onClick={() => void pickProject(false)} />
          <IconAction label="新建工程" position="bottom" theme="solid" icon={<IconPlus />}
            disabled={starting || picking} onClick={() => void pickProject(true)} />
        </Space>
      </header>
      <section className="recent-projects" aria-label="最近工程">
        {starting ? <Spin size="large" /> : recent.length ? recent.map((path) =>
          <ActionHint key={path} label={path} position="bottom"><Button className="recent-project" theme="borderless" type="tertiary"
            {...contextTarget(ContextKind.RecentProject, path)}
            disabled={picking} onClick={() => void openProject(path).catch(report)}>
            <span className="recent-icon"><IconFolder size="large" /></span>
            <Text strong className="recent-info" ellipsis>{path.split(/[\\/]/).filter(Boolean).at(-1)}</Text>
          </Button></ActionHint>) : <Empty image={<IconFolderOpen size="extra-large" />} description="暂无工程" />}
      </section>
    </main>}
    {contextMenu.popup}
  </div>;
}

createRoot(document.getElementById("root")!).render(<ConfigProvider locale={zhCN}><App /></ConfigProvider>);
