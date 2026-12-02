import { overlapSpan, TransitionKind, transitionSpan } from "./project";
import type { Clip, Timeline } from "./project";

/** 同时开始时沿用工程内的顺序，晚加入的片段位于上方。 */
export function orderedClips(clips: Clip[]): Clip[] {
  return [...clips].sort((a, b) => a.start - b.start);
}

export function trackOverlaps(clips: Clip[]) {
  const ordered = orderedClips(clips);
  return ordered.flatMap((from, index) => {
    const overlaps: { from: Clip; to: Clip; start: number; end: number }[] = [];
    for (let next = index + 1; next < ordered.length; next++) {
      const to = ordered[next];
      if (to.start >= from.start + from.duration) break;
      const span = overlapSpan(from, to);
      if (span) overlaps.push({ from, to, ...span });
    }
    return overlaps;
  });
}

export type ClipEffect = { kind: TransitionKind; start: number; end: number; overlapStart: number; overlapEnd: number; outgoing?: boolean };

/** 预览与导出共享过渡范围和入场/出场方向，计算使用工程帧。 */
export function clipEffects(timeline: Timeline) {
  const effects = new Map<string, ClipEffect[]>();
  if (!timeline.transitions?.length) return effects;
  const clips = new Map(timeline.clips.map((clip, index) => [clip.id, { clip, index }]));
  const add = (id: string, effect: ClipEffect) => effects.set(id, [...(effects.get(id) ?? []), effect]);
  for (const { clipIds: [a, b], kind, range } of timeline.transitions) {
    if ((kind === TransitionKind.Cut && !range?.offset) || kind === TransitionKind.Mix) continue;
    const first = clips.get(a), second = clips.get(b);
    if (!first || !second) continue;
    const overlap = overlapSpan(first.clip, second.clip);
    if (!overlap) continue;
    const order = first.clip.start - second.clip.start || first.index - second.index;
    const [from, to] = order <= 0 ? [a, b] : [b, a];
    const effect = { kind, ...transitionSpan(overlap, range), overlapStart: overlap.start, overlapEnd: overlap.end };
    add(to, effect);
    if (kind === TransitionKind.Crossfade) add(from, { ...effect, outgoing: true });
  }
  return effects;
}

export function transitionProgress(effect: ClipEffect, frame: number): number {
  return Math.max(0, Math.min(1, (frame - effect.start) / (effect.end - effect.start)));
}
