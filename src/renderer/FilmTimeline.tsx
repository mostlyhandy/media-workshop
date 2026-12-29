import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { microseconds as us, type Microseconds } from '$lib/types/filmComposition.types';
import { projectFilmToSource } from '$lib/services/filmTimeline';
import type { TrimClipBlock, TrimFilmView } from '$lib/services/trimReadModel';
import {
  edgeOperableRange, edgeSourceTimeForPointer, edgeTargetFor, planTrimEdge,
  reorderTargetIndex, type TrimEdge, type TrimEdgePlan,
} from '$lib/services/trimEdgeDrag';
import {
  MINIMUM_VIEWPORT_US, clampViewportToDuration, ensureVisible, filmRangeToPercentWidth,
  filmTimeToPercent, frameStepUs, fullViewport, panViewport, positionToFilmTime,
  positionToUnclampedFilmTime, timelineTicks, viewportDurationUs, zoomViewport, type TimelineViewport,
} from '$lib/services/trimTimelineGeometry';
import { displayTime } from './workspace';

export type TrimMode = 'Trim' | 'Cut' | 'Arrange';

interface TimelineProps {
  view: TrimFilmView;
  mode: TrimMode;
  time: Microseconds;
  active: TrimClipBlock;
  seek: (at: number) => void;
  cut: (at: Microseconds) => void;
  move: (block: TrimClipBlock, to: number) => void;
  apply: (block: TrimClipBlock, plan: TrimEdgePlan) => void;
  pause: () => void;
}

interface Gesture {
  view: TrimFilmView;
  id: number;
  startX: number;
  origin: number;
  moved: boolean;
  block?: TrimClipBlock;
  edge?: TrimEdge;
}

export function FilmTimeline({ view, mode, time, active, seek, cut, move, apply, pause }: TimelineProps) {
  const total = view.authoredDurationUs;
  const track = useRef<HTMLDivElement>(null);
  const drag = useRef<Gesture | null>(null);
  const [scroll, setScroll] = useState(0);
  const [hint, setHint] = useState<{ at: Microseconds; label: string }>();
  const [window, setWindow] = useState<TimelineViewport>();
  const port = window ? clampViewportToDuration(window, total) : fullViewport(total);
  const span = viewportDurationUs(port);
  const visible = (t: number) => port.startUs <= t && t <= port.endUs;
  const left = (t: Microseconds) => filmTimeToPercent(port, t) + '%';
  const zoom = (factor: number, at = time) => setWindow(zoomViewport(port, factor, at, total));
  const pan = (delta: number) => setWindow(panViewport(port, delta, total));
  useEffect(() => {
    setWindow((prev) => prev && ensureVisible(clampViewportToDuration(prev, total), time, total));
  }, [time, total]);
  useEffect(() => {
    const node = track.current!;
    const wheel = (event: WheelEvent): void => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const anchor = positionToFilmTime(node.getBoundingClientRect(), port, event.clientX, total);
        zoom(Math.exp(event.deltaY * 0.006), anchor);
      } else if (span < total && (event.deltaX || event.shiftKey)) {
        event.preventDefault();
        pan((event.deltaX || event.deltaY) * span / node.clientWidth);
      }
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  });

  useEffect(() => {
    if (!scroll) return;
    const timer = globalThis.setInterval(() => {
      setWindow((previous) => previous && panViewport(previous, scroll * viewportDurationUs(previous) / 40, total));
    }, 40);
    return () => clearInterval(timer);
  }, [scroll, total]);
  const cancel = () => {
    setScroll(0);
    drag.current = null;
    setHint(undefined);
  };
  useEffect(() => { cancel(); }, [mode, view]);
  function begin(event: PointerEvent, block?: TrimClipBlock, edge?: TrimEdge): void {
    if (!event.isPrimary || event.button !== 0) return;
    event.stopPropagation();
    pause();
    track.current!.setPointerCapture(event.pointerId);
    track.current!.focus({ preventScroll: true });
    const origin = positionToUnclampedFilmTime(track.current!.getBoundingClientRect(), port, event.clientX);
    drag.current = { view, id: event.pointerId, startX: event.clientX, block, edge, origin, moved: false };
    if (!block) point(event, false);
  }
  function point(event: PointerEvent, commit: boolean): void {
    const gesture = drag.current;
    if (!gesture || gesture.view !== view || gesture.id !== event.pointerId) return;
    const { block, edge, startX } = gesture;
    const rect = track.current!.getBoundingClientRect();
    const x = event.clientX;
    const at = positionToFilmTime(rect, port, x, total);
    if (Math.abs(x - startX) > 3) gesture.moved = true;
    if (commit) cancel();
    else if (gesture.moved && (edge || (block && mode === 'Arrange')) && span < total)
      setScroll(x < rect.left + 12 ? -1 : x > rect.right - 12 ? 1 : 0);
    if (block && edge) {
      if (!gesture.moved) return;
      const target = edgeTargetFor(view, block);
      const boundary = edge === 'head' ? block.filmStartUs : block.filmEndUs;
      // Measure travel from the grab point so clicking a wide handle never edits a frame.
      const raw = boundary + positionToUnclampedFilmTime(rect, port, x)
        - gesture.origin;
      const projection = raw >= 0 && view.timeline ? projectFilmToSource(view.timeline, us(raw)) : null;
      const source = edgeSourceTimeForPointer(target, edge, raw, block.filmStartUs, block.filmEndUs,
        projection?.clipId === block.clipId ? projection.sourceTimeUs : null);
      const plan = planTrimEdge(target, edge, source);
      if (commit) apply(block, plan);
      else setHint({ at, label: plan.kind === 'none' ? 'At limit' : plan.kind === 'trim'
        ? 'Trim to ' + displayTime(plan.sourceTimeUs)
        : 'Restore ' + displayTime(plan.range.endUs - plan.range.startUs) });
    } else if (block && mode === 'Arrange' && gesture.moved) {
      const to = reorderTargetIndex(view.blocks.map((b) => (b.filmStartUs + b.filmEndUs) / 2), block.index, at);
      if (commit) move(block, to);
      else setHint({ at, label: 'Move to position ' + (to + 1) });
    } else if (block && mode === 'Cut' && !gesture.moved) {
      if (commit) cut(at);
      else setHint({ at, label: displayTime(at) });
    } else if (mode === 'Arrange' && block) {
      if (commit) seek(block.filmStartUs);
    } else {
      setHint(undefined);
      seek(at);
    }
  }
  function handle(block: TrimClipBlock, edge: TrimEdge) {
    const head = edge === 'head';
    if (!visible(head ? block.filmStartUs : block.filmEndUs)) return null;
    const target = edgeTargetFor(view, block);
    const value = head ? block.firstRetainedSourceUs : block.lastRetainedSourceUs;
    const bounds = edgeOperableRange(target, edge);
    return <div className={'trim-edge ' + edge} role="slider" tabIndex={0}
      aria-label={'Piece ' + (block.index + 1) + (head ? ' start' : ' end')}
      aria-valuemin={bounds.minUs} aria-valuemax={bounds.maxUs} aria-valuenow={value}
      aria-valuetext={displayTime(value)} title="Drag or use arrows. Shift moves one second."
      onPointerDown={(e) => begin(e, block, edge)}
      onKeyDown={(e) => {
        const back = e.key === 'ArrowLeft' || e.key === 'ArrowDown';
        if (!back && e.key !== 'ArrowRight' && e.key !== 'ArrowUp') return;
        e.preventDefault();
        e.stopPropagation();
        const step = e.shiftKey ? 1_000_000 : frameStepUs(block.frameRate);
        apply(block, planTrimEdge(target, edge, us(Math.max(0, value + (back ? -step : step)))));
      }} />;
  }
  return <>
    <div className="panel-bar trim-scale">
      <span className="muted">{mode === 'Trim' ? 'Drag either edge to trim or restore.'
        : mode === 'Cut' ? 'Click a piece to cut it, or press S at the playhead.'
        : 'Drag a piece into place or use the move buttons.'}</span>
      <div className="actions">
        <button aria-label="Pan left" disabled={!port.startUs} onClick={() => pan(-span / 2)}>‹</button>
        <button aria-label="Zoom out" disabled={span >= total} onClick={() => zoom(2)}>−</button>
        <button disabled={span >= total} onClick={() => setWindow(undefined)}>Fit</button>
        <button aria-label="Zoom in" disabled={span <= MINIMUM_VIEWPORT_US} onClick={() => zoom(0.5)}>+</button>
        <button aria-label="Pan right" disabled={port.endUs >= total} onClick={() => pan(span / 2)}>›</button>
      </div>
    </div>
    <div ref={track} className="trim-track" data-mode={mode} role="group" aria-label="Film timeline"
      tabIndex={0} onPointerDown={(e) => begin(e)} onPointerMove={(e) => point(e, false)}
      onPointerUp={(e) => point(e, true)} onPointerCancel={cancel} onLostPointerCapture={cancel}
      onKeyDown={(e) => { if (e.key === 'Escape') cancel(); }}>
      <div className="trim-ruler data">
        <span>{displayTime(port.startUs)}</span><span>{displayTime(port.endUs)}</span>
        {timelineTicks(port).map((t) => {
          const pct = filmTimeToPercent(port, t);
          return pct > 13 && pct < 87 && <i key={t} style={{ left: left(t) }}>{displayTime(t)}</i>;
        })}
      </div>
      {view.blocks.map((b) => {
        const width = filmRangeToPercentWidth(port, b.filmStartUs, b.filmEndUs);
        if (!width) return null;
        return <div key={b.clipId} className="trim-piece" data-active={active === b} data-missing={b.isMissing}
          title={b.name + ' · ' + displayTime(b.authoredDurationUs)}
          style={{ left: left(b.filmStartUs), width: width + '%' }}
          onPointerDown={mode !== 'Trim' ? (e) => begin(e, b) : undefined}>
          <span>{b.index + 1} · {b.isMissing ? 'Offline · ' : ''}{b.name}</span>
          {mode === 'Trim' && <>{handle(b, 'head')}{handle(b, 'tail')}</>}
        </div>;
      })}
      {view.notches.map((n) => visible(n.filmTimeUs) &&
        <span className="trim-notch" key={n.filmTimeUs} style={{ left: left(n.filmTimeUs) }} />)}
      {view.chapters.map((c) => visible(c.filmTimeUs) &&
        <button key={c.chapterId} className="trim-chapter" style={{ left: left(c.filmTimeUs) }}
          title={c.label} aria-label={'Seek to ' + c.label} onPointerDown={(e) => e.stopPropagation()}
          onClick={() => seek(c.filmTimeUs)}>◆</button>)}
      {visible(time) && <span className="trim-cursor" style={{ left: left(time) }} role="slider" tabIndex={0}
        aria-label="Film playhead" aria-valuenow={time} aria-valuemin={0} aria-valuemax={total}
        aria-valuetext={displayTime(time)} />}
      {hint && <span className="trim-hint" style={{ left: left(hint.at) }}><b>{hint.label}</b></span>}
    </div>
  </>;
}
