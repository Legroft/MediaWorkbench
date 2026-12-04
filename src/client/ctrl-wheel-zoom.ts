import { useEffect, useEffectEvent } from "react";
import type { RefObject } from "react";

/** 统一局部缩放的滚轮手感，普通滚轮仍交给浏览器滚动当前区域。 */
export function useCtrlWheelZoom(ref: RefObject<HTMLElement | null>, zoom: (scale: number, event: WheelEvent, element: HTMLElement) => void) {
  const applyZoom = useEffectEvent(zoom);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey || event.deltaY === 0) return;
      event.preventDefault();
      const pixels = event.deltaY * (event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 :
        event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? element.clientHeight : 1);
      applyZoom(Math.exp(-pixels / 400), event, element);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, [ref]);
}
