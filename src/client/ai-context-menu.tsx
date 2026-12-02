import { IconCopyStroked, IconFile } from "@douyinfe/semi-icons";
import { Dropdown, Toast } from "@douyinfe/semi-ui";
import { useEffect, useState } from "react";
import type { KeyboardEvent, MouseEvent } from "react";
import type { Asset, WorkspaceView } from "../shared/project";
import { ContextDetail, ContextKind, formatBriefContext, formatDetailedContext } from "./ai-context";
import type { ContextTarget } from "./ai-context";

const TEXT_ENTRY = 'textarea, input:not([type="radio"]):not([type="checkbox"]), [contenteditable]:not([contenteditable="false"])';
const MENU_CLASS = "ai-context-menu";
const COPY_MENU = [
  { detail: ContextDetail.Brief, label: "复制上下文", icon: IconCopyStroked },
  { detail: ContextDetail.Detailed, label: "复制详细上下文", icon: IconFile },
];
const MENU_Z_INDEX = 1200;

type OpenMenu = {
  x: number;
  y: number;
  target: ContextTarget;
  workspaceId?: string;
  focus: HTMLElement | null;
};

/** 工作台只维护一份右键菜单，带对象标记的区域自动覆盖所在面板的上下文。 */
export function useAiContextMenu(workspace: WorkspaceView | undefined, sharedAssets: Asset[]) {
  const [menu, setMenu] = useState<OpenMenu>();

  function open(element: Element, x: number, y: number, usePointer: boolean) {
    if (element.closest(`.${MENU_CLASS}`)) return true;
    if (element.closest(TEXT_ENTRY)) return false;
    const scope = element.closest<HTMLElement>("[data-ai-context]");
    const kind = (scope?.dataset.aiContext as ContextKind | undefined) ?? ContextKind.Project;
    if (!workspace && kind !== ContextKind.RecentProject) return false;

    const location = element.closest<HTMLElement>("[data-ai-frame]");
    const ruler = usePointer && element.closest<HTMLElement>("[data-ai-pixels-per-frame]");
    const frame = ruler ? Math.max(0, Math.round((x - ruler.getBoundingClientRect().left) /
      Number(ruler.dataset.aiPixelsPerFrame))) : location && Number(location.dataset.aiFrame);
    const control = element.closest("button, [role='button'], [role='slider'], [role='tab'], [role='combobox'], [role='switch']");
    const field = element.closest<HTMLElement>(".field");
    const fieldLabel = field?.querySelector("label");
    const labelId = control?.getAttribute("aria-labelledby");
    const label = control?.getAttribute("aria-label") ??
      (labelId ? document.getElementById(labelId)?.textContent : undefined) ?? fieldLabel?.textContent;
    const checked = control?.getAttribute("aria-checked");
    const input = fieldLabel?.control;
    const inputValue = (input instanceof HTMLInputElement && !["password", "file"].includes(input.type)) ||
      input instanceof HTMLTextAreaElement ? input.value : undefined;
    const unit = field?.dataset.aiUnit;
    const fieldValue = inputValue && unit ? `${inputValue} ${unit}` : inputValue;
    const value = checked === "true" || checked === "false" ? checked === "true" :
      control?.getAttribute("aria-valuetext") ??
      (control?.hasAttribute("data-ai-pixels-per-frame") ? undefined : control?.getAttribute("aria-valuenow")) ??
      fieldValue ?? control?.querySelector(".semi-select-selection")?.textContent?.trim();
    const target: ContextTarget = {
      kind, id: scope?.dataset.aiContextId, control: label ?? undefined, controlValue: value ?? undefined, frame: frame ?? undefined,
      sourceFrame: scope?.dataset.aiSourceFrame ? Number(scope.dataset.aiSourceFrame) : undefined,
      previewClipId: scope?.dataset.aiPreviewClipId,
      comparisonTracks: scope?.dataset.aiComparisonTracks?.split(",").filter(Boolean),
    };
    setMenu({ x, y, target, workspaceId: workspace?.id,
      focus: document.activeElement instanceof HTMLElement ? document.activeElement : null });
    return true;
  }

  function onContextMenu(event: MouseEvent<HTMLDivElement>) {
    if (event.target instanceof Element && open(event.target, event.clientX, event.clientY, true)) event.preventDefault();
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!(event.target instanceof HTMLElement) || (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10"))) return;
    const { left, bottom } = event.target.getBoundingClientRect();
    if (open(event.target, left, bottom, false)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function close(restoreFocus: boolean) {
    setMenu(undefined);
    if (restoreFocus) menu?.focus?.focus({ preventScroll: true });
  }

  async function copy(current: OpenMenu, detail: ContextDetail) {
    try {
      const text = detail === ContextDetail.Brief ? formatBriefContext(current.target, workspace, sharedAssets)
        : formatDetailedContext(window.location.origin, current.target, workspace, sharedAssets);
      await navigator.clipboard.writeText(text);
      Toast.success({ content: "已复制上下文" });
    } catch {
      Toast.error({ content: "无法复制，请检查浏览器的剪贴板权限" });
    }
  }

  const popup = menu && menu.workspaceId === workspace?.id && <AiContextMenu menu={menu} close={close} copy={(detail) => {
    close(true);
    void copy(menu, detail);
  }} />;
  return { onContextMenu, onKeyDown, popup };
}

function AiContextMenu({ menu, close, copy }: {
  menu: OpenMenu; close: (restoreFocus: boolean) => void; copy: (detail: ContextDetail) => void;
}) {
  const [item, setItem] = useState<HTMLLIElement | null>(null);
  useEffect(() => {
    if (!item) return;
    const focus = requestAnimationFrame(() => {
      // Semi 用 tabIndex 定位当前菜单项，设置后可直接用方向键切换。
      item.tabIndex = 0;
      item.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(focus);
  }, [item, menu]);

  return <Dropdown trigger="custom" visible position="bottomLeft" spacing={0} motion={false} zIndex={MENU_Z_INDEX}
    rePosKey={`${menu.x}:${menu.y}`} contentClassName={MENU_CLASS} onClickOutSide={() => close(false)}
    getPopupContainer={() => document.fullscreenElement instanceof HTMLElement ? document.fullscreenElement : document.body}
    render={<Dropdown.Menu>{COPY_MENU.map(({ detail, label, icon: Icon }) =>
      <Dropdown.Item key={detail} ref={detail === ContextDetail.Brief ? setItem : undefined} icon={<Icon aria-hidden />}
        onClick={() => copy(detail)} onKeyDown={(event) => {
          if (event.key === "Escape" || event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            event.stopPropagation();
            if (event.key === "Escape") close(true);
            else copy(detail);
          } else if (event.key === "Tab") close(false);
        }}>{label}</Dropdown.Item>)}</Dropdown.Menu>}>
    <span className="ai-context-anchor" aria-hidden="true" tabIndex={-1} style={{ left: menu.x, top: menu.y }} />
  </Dropdown>;
}
