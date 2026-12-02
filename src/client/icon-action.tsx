import { Button, Tooltip } from "@douyinfe/semi-ui";
import type { ButtonProps } from "@douyinfe/semi-ui/lib/es/button";
import type { ComponentProps, ReactNode } from "react";

type HintPosition = ComponentProps<typeof Tooltip>["position"];

/** 使用实际 DOM 包住触发器，使禁用按钮也能显示 Semi 提示。 */
export function ActionHint({ label, position, children }: {
  label: string; position?: HintPosition; children: ReactNode;
}) {
  return <Tooltip content={label} position={position}><span className="action-hint">{children}</span></Tooltip>;
}

type IconActionProps = Omit<ButtonProps, "children" | "icon" | "aria-label" | "title"> & {
  label: string; icon: ReactNode; hint?: string; position?: HintPosition;
};

export function IconAction({ label, icon, hint, position, theme = "borderless",
  type = theme === "borderless" ? "tertiary" : "primary", ...button }: IconActionProps) {
  return <ActionHint label={hint ?? label} position={position}>
    <Button {...button} theme={theme} type={type} icon={icon} aria-label={label} />
  </ActionHint>;
}
