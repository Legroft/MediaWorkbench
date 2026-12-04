export const SHORTCUTS = {
  play: { label: "播放 / 暂停", keys: "空格" },
  split: { label: "分割片段", keys: "Ctrl+B" },
  razor: { label: "剃刀工具", keys: "C" },
  pointer: { label: "返回选择工具", keys: "V / Esc" },
  extend: { label: "延长至播放头", keys: "E" },
  remove: { label: "删除片段", keys: "Delete" },
  undo: { label: "撤销剪辑", keys: "Ctrl+Z" },
  redo: { label: "重做剪辑", keys: "Ctrl+Shift+Z / Ctrl+Y" },
  previous: { label: "后退一帧", keys: "←" },
  next: { label: "前进一帧", keys: "→" },
  start: { label: "跳到开头", keys: "Home" },
  end: { label: "跳到结尾", keys: "End" },
} as const;

type Shortcut = keyof typeof SHORTCUTS;

/** 表单、弹窗和弹出列表使用组件自身的键盘操作。 */
export function editorShortcut(event: KeyboardEvent): Shortcut | undefined {
  const target = event.target instanceof Element ? event.target : null;
  if (event.defaultPrevented || event.isComposing || event.altKey ||
      target?.closest("input, textarea, [contenteditable], [role=combobox], [role=listbox], [role=menu], [role=slider]:not([data-playhead])") ||
      document.querySelector('[role="dialog"]')) return;
  const key = event.key.toLowerCase();
  if (event.ctrlKey || event.metaKey) {
    if (event.repeat) return;
    if (key === "z") return event.shiftKey ? "redo" : "undo";
    if (key === "y" && !event.shiftKey) return "redo";
    if (key === "b" && !event.shiftKey) return "split";
    return;
  }
  if (event.shiftKey) return;
  if (!event.repeat) {
    if (key === "c") return "razor";
    if (key === "v" || key === "escape") return "pointer";
    if (key === "e") return "extend";
  }
  if (event.code === "Space" && !event.repeat &&
      (!target?.closest("button") || target.closest(".segment, .trim-handle"))) return "play";
  if (key === "delete" && !event.repeat) return "remove";
  if (key === "arrowleft") return "previous";
  if (key === "arrowright") return "next";
  if (key === "home") return "start";
  if (key === "end") return "end";
}
