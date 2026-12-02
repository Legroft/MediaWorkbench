import { useEffect, useRef } from "react";
import type { PointerEvent, RefObject } from "react";

const EDGE = 48;
const MAX_SCROLL_SPEED = 770;

/** 播放头捕获指针，停在边缘时按速度持续滚动，并始终从实际滚动位置换算帧。 */
export function useRulerScrub(viewport: RefObject<HTMLDivElement | null>, pixelsPerFrame: number, seek: (frame: number) => void) {
  const live = useRef<{ id: number; move: (x: number) => void; stop: () => void }>(undefined);
  useEffect(() => () => live.current?.stop(), []);
  function start(event: PointerEvent<HTMLDivElement>) {
    const scroll = viewport.current;
    if (event.button !== 0 || !scroll) return;
    live.current?.stop();
    const ruler = event.currentTarget;
    const railWidth = ruler.previousElementSibling?.getBoundingClientRect().width ?? 0;
    const pointerId = event.pointerId;
    let x = event.clientX;
    let task = 0;
    let lastTime = performance.now();
    ruler.setPointerCapture(pointerId);
    const bounds = () => {
      const left = scroll.getBoundingClientRect().left;
      return { left: left + railWidth, right: left + scroll.clientWidth - 1 };
    };
    const update = () => {
      const { left, right } = bounds();
      const point = Math.max(left, Math.min(right, x));
      seek(Math.max(0, Math.round((point - ruler.getBoundingClientRect().left) / pixelsPerFrame)));
    };
    const tick = (time: number) => {
      const { left, right } = bounds();
      const edge = x < left + EDGE ? (x - left - EDGE) / EDGE :
        x > right - EDGE ? (x - right + EDGE) / EDGE : 0;
      const delta = Math.max(-1, Math.min(1, edge)) * MAX_SCROLL_SPEED * Math.min(50, time - lastTime) / 1000;
      lastTime = time;
      if (delta) {
        const before = scroll.scrollLeft;
        scroll.scrollLeft += delta;
        if (scroll.scrollLeft !== before) update();
      }
      task = requestAnimationFrame(tick);
    };
    live.current = { id: pointerId, move: (next) => { x = next; update(); }, stop: () => cancelAnimationFrame(task) };
    update();
    task = requestAnimationFrame(tick);
  }
  function stop(event: PointerEvent<HTMLDivElement>) {
    if (live.current?.id !== event.pointerId) return;
    live.current.stop();
    live.current = undefined;
  }
  return {
    onPointerDown: start,
    onPointerMove: (event: PointerEvent<HTMLDivElement>) => {
      if (live.current?.id === event.pointerId) live.current.move(event.clientX);
    },
    onPointerUp: stop, onPointerCancel: stop, onLostPointerCapture: stop,
  };
}
