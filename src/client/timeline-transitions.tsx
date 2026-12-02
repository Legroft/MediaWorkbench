import { IconCheckboxTick, IconLayers } from "@douyinfe/semi-icons";
import { Button, Dropdown } from "@douyinfe/semi-ui";
import { useRef, useState } from "react";
import type { KeyboardEvent, MouseEvent, PointerEvent } from "react";
import { Operation, overlapSpan, transitionKey, transitionOptions, transitionSpan } from "../shared/project";
import type { Clip, Timeline, Track, Transition, TransitionKind } from "../shared/project";
import { trackOverlaps } from "../shared/transitions";
import { ContextKind, contextTarget } from "./ai-context";
import { ActionHint } from "./icon-action";
import { framesToSeconds } from "./project-edit";
import type { Edit } from "./project-edit";

const TRANSITION_LABEL: Record<TransitionKind, string> = {
  cut: "硬切", dissolve: "叠化", wipeLeft: "向左擦除", wipeRight: "向右擦除", mix: "混音", crossfade: "交叉淡化",
};
const TRANSITION_MENU_Z_INDEX = 1070;
const DRAG_THRESHOLD = 3;
const RangeMode = { Move: "move", Start: "start", End: "end" } as const;
type RangeMode = (typeof RangeMode)[keyof typeof RangeMode];
type Span = { start: number; end: number };
type Overlap = ReturnType<typeof trackOverlaps>[number];
type RangeShift = { mode: RangeMode; frames: number };
const pairKey = ({ from, to }: Overlap) => transitionKey(from.id, to.id);

/** 移动保持长度，裁切只改变拖动的一端，所有操作都留在重叠区内。 */
function shiftRange(span: Span, bounds: Span, { mode, frames }: RangeShift): Span {
  const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
  if (mode === RangeMode.Start) return { start: clamp(span.start + frames, bounds.start, span.end - 1), end: span.end };
  if (mode === RangeMode.End) return { start: span.start, end: clamp(span.end + frames, span.start + 1, bounds.end) };
  const duration = span.end - span.start;
  const start = clamp(span.start + frames, bounds.start, bounds.end - duration);
  return { start, end: start + duration };
}

/** 同一轨道行内保留过渡条，三个以上片段相交时用菜单切换要操作的片段对。 */
export function TimelineTransitions({ timeline, track, clips, px, nameOf, edit, selectClip }: {
  timeline: Timeline; track: Track; clips: Clip[]; px: number;
  nameOf: (clip: Clip) => string; edit: Edit; selectClip: (id: string) => void;
}) {
  const options = transitionOptions(track.kind);
  if (!options.length) return null;
  const groups: { end: number; pairs: Overlap[] }[] = [];
  for (const overlap of trackOverlaps(clips).sort((a, b) => a.start - b.start)) {
    const group = groups.at(-1);
    if (group && overlap.start < group.end) {
      group.end = Math.max(group.end, overlap.end);
      group.pairs.push(overlap);
    } else groups.push({ end: overlap.end, pairs: [overlap] });
  }
  const configured = new Map((timeline.transitions ?? []).map((item) => [transitionKey(...item.clipIds), item]));

  function update(pair: Overlap, change: { kind?: TransitionKind; shift?: RangeShift }) {
    void edit((latest) => {
      const current = latest.composition.timeline;
      const from = current.clips.find(({ id }) => id === pair.from.id);
      const to = current.clips.find(({ id }) => id === pair.to.id);
      const lane = current.tracks.find(({ id }) => id === to?.trackId);
      if (!from || !to || !lane || lane.locked || from.trackId !== to.trackId) return [];
      const bounds = overlapSpan(from, to);
      if (!bounds) return [];
      const available = transitionOptions(lane.kind);
      const key = pairKey(pair);
      const existing = current.transitions?.find(({ clipIds }) => transitionKey(...clipIds) === key);
      const previousKind = existing?.kind ?? available[0];
      const kind = change.kind ?? previousKind;
      if (!available.includes(kind)) return [];
      let range = existing?.range;
      if (change.shift) {
        const previous = transitionSpan(bounds, range);
        const next = shiftRange(previous, bounds, change.shift);
        if (previous.start === next.start && previous.end === next.end) return [];
        range = { offset: next.start - bounds.start, duration: next.end - next.start };
      } else if (kind === previousKind) return [];
      const transitions = (current.transitions ?? []).filter(({ clipIds }) => transitionKey(...clipIds) !== key);
      if (kind !== available[0] || range) transitions.push({ clipIds: [from.id, to.id], kind, range });
      return [{ type: Operation.Timeline, timeline: { ...current, transitions } }];
    }).catch(() => {});
  }

  return groups.map(({ pairs }) => <TransitionBar key={pairKey(pairs[0])} pairs={pairs} configured={configured}
    px={px} options={options} locked={track.locked} nameOf={nameOf} selectClip={selectClip} update={update} />);
}

function TransitionBar({ pairs, configured, px, options, locked, nameOf, selectClip, update }: {
  pairs: Overlap[]; configured: Map<string, Transition>; px: number; options: TransitionKind[]; locked: boolean;
  nameOf: (clip: Clip) => string; selectClip: (id: string) => void;
  update: (pair: Overlap, change: { kind?: TransitionKind; shift?: RangeShift }) => void;
}) {
  const [selected, setSelected] = useState<string>();
  const [preview, setPreview] = useState<Span>();
  const drag = useRef<{ mode: RangeMode; id: number; x: number; span: Span; moved: boolean } | undefined>(undefined);
  const ignoreClick = useRef(false);
  const pair = pairs.find((item) => pairKey(item) === selected) ?? pairs[0];
  const key = pairKey(pair);
  const transition = configured.get(key);
  const kind = transition?.kind ?? options[0];
  const span = preview ?? transitionSpan(pair, transition?.range);
  const label = `过渡 · ${TRANSITION_LABEL[kind]} · ${framesToSeconds(span.end - span.start)} 秒`;
  const localX = (event: PointerEvent<HTMLButtonElement>) =>
    event.clientX - (event.currentTarget.closest(".timeline-lane")?.getBoundingClientRect().left ?? 0);

  function start(event: PointerEvent<HTMLButtonElement>, mode: RangeMode) {
    if (event.button !== 0 || locked) return;
    ignoreClick.current = false;
    const x = localX(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { mode, id: event.pointerId, x, span, moved: false };
  }
  function move(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current;
    if (!current || event.pointerId !== current.id) return;
    const shift = localX(event) - current.x;
    if (!current.moved && Math.abs(shift) < DRAG_THRESHOLD) return;
    current.moved = true;
    setPreview(shiftRange(current.span, pair, { mode: current.mode, frames: Math.round(shift / px) }));
  }
  function finish(event: PointerEvent<HTMLButtonElement>, cancelled = false) {
    const current = drag.current;
    if (!current || event.pointerId !== current.id) return;
    drag.current = undefined;
    setPreview(undefined);
    if (!cancelled && current.moved) {
      ignoreClick.current = true;
      update(pair, { shift: { mode: current.mode, frames: Math.round((localX(event) - current.x) / px) } });
    }
  }
  const handlers = (mode: RangeMode) => ({
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => start(event, mode),
    onPointerMove: move,
    onPointerUp: (event: PointerEvent<HTMLButtonElement>) => finish(event),
    onPointerCancel: (event: PointerEvent<HTMLButtonElement>) => finish(event, true),
    onLostPointerCapture: (event: PointerEvent<HTMLButtonElement>) => finish(event, true),
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if (locked || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
      event.preventDefault();
      event.stopPropagation();
      update(pair, { shift: { mode, frames: (event.key === "ArrowLeft" ? -1 : 1) * (event.shiftKey ? 10 : 1) } });
    },
  });
  const preventDragClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!ignoreClick.current || !event.detail) return;
    ignoreClick.current = false;
    event.stopPropagation();
    event.preventDefault();
  };
  const width = (span.end - span.start) * px;
  const disabled = locked || pair.end - pair.start < 2;
  return <>
    <span className="timeline-overlap-range" aria-hidden="true"
      style={{ left: pair.start * px, width: (pair.end - pair.start) * px }} />
    <div className="timeline-transition" data-transition-to={pair.to.id} data-transition-kind={kind}
      data-transition-start={span.start} data-transition-end={span.end}
      {...contextTarget(ContextKind.Transition, key)} onClickCapture={preventDragClick}
      style={{ left: span.start * px, width }}>
      <ActionHint label={label} position="right">
        <Dropdown trigger="click" position="topLeft" zIndex={TRANSITION_MENU_Z_INDEX} clickToHide closeOnEsc
          render={<Dropdown.Menu style={{ maxHeight: "60vh", overflowY: "auto" }}>
            {pairs.length > 1 && <>
              {pairs.map((item) => <Dropdown.Item key={pairKey(item)} active={pairKey(item) === key}
                onClick={() => setSelected(pairKey(item))}>{nameOf(item.from)} → {nameOf(item.to)}</Dropdown.Item>)}
              <Dropdown.Divider />
            </>}
            {options.map((choice) => <Dropdown.Item key={choice} active={choice === kind} disabled={locked}
              icon={choice === kind ? <IconCheckboxTick aria-hidden /> : undefined}
              onClick={() => update(pair, { kind: choice })}>{TRANSITION_LABEL[choice]}</Dropdown.Item>)}
            <Dropdown.Divider />
            <Dropdown.Item onClick={() => selectClip(pair.from.id)}>选中出场片段 · {nameOf(pair.from)}</Dropdown.Item>
            <Dropdown.Item onClick={() => selectClip(pair.to.id)}>选中入场片段 · {nameOf(pair.to)}</Dropdown.Item>
          </Dropdown.Menu>}>
          <Button aria-label={label} size="small" className="transition-body" theme="light"
            icon={width >= 26 ? <IconLayers /> : undefined} {...handlers(RangeMode.Move)} />
        </Dropdown>
      </ActionHint>
      {!disabled && <>
        <Button aria-label="调整过渡起点" title="调整过渡起点" className="transition-edge transition-edge-start" theme="borderless"
          {...handlers(RangeMode.Start)} />
        <Button aria-label="调整过渡终点" title="调整过渡终点" className="transition-edge transition-edge-end" theme="borderless"
          {...handlers(RangeMode.End)} />
      </>}
    </div>
  </>;
}
