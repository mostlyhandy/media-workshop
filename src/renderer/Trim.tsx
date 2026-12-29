import { Icon } from './Icon';
import { useEffect, useMemo, useState } from 'react';
import { dvdRate } from '$lib/dvd';
import { ids } from '$lib/project';
import * as editing from '$lib/services/filmCompositionEditing';
import { microseconds as us, type Microseconds, type SourceRange } from '$lib/types/filmComposition.types';
import { MINIMUM_PIECE_US, edgeTargetFor, planTrimEdge, type TrimEdgePlan } from '$lib/services/trimEdgeDrag';
import {
  buildTrimFilmView, editContainingSourceAnchor, type TrimClipBlock, type TrimEdit, type TrimFilmView,
} from '$lib/services/trimReadModel';
import { frameStepUs } from '$lib/services/trimTimelineGeometry';
import { sampleAt, snapPlayhead, stepPlayhead } from '$lib/services/trimPlayback';
import { type Edit, type StageProps, displayTime } from './workspace';
import { ClockField } from './ClockField';
import { FilmTimeline, type TrimMode } from './FilmTimeline';
import { Player } from './Player';
import { api } from './browser';

export function Trim(props: StageProps) {
  const { film, project } = props;
  const rate = dvdRate(project.settings.format);
  const view = useMemo(() => film && buildTrimFilmView(film, project.composition, rate),
    [film, project.composition, rate]);
  if (!view?.timeline?.spans.length)
    return <p className="empty panel">Add a valid film in Content before trimming.</p>;
  return <Editor {...props} view={view} />;
}

function Editor({ view, edit, project, report, chapterToReview }: StageProps & { view: TrimFilmView }) {
  const { film, blocks, authoredDurationUs: duration } = view;
  const rate = dvdRate(project.settings.format);
  const [mode, setMode] = useState<TrimMode>('Trim');
  const [reviewId, review] = useState(() => {
    const anchor = film.chapters.find((c) => c.id === chapterToReview)?.anchor;
    return anchor && editContainingSourceAnchor(view, anchor.clipId, anchor.sourceTimeUs)?.id;
  });
  const removed = view.edits.find((item) => item.id === reviewId);
  const [playing, play] = useState(false);
  const [position, setPosition] = useState<number>(removed?.filmTimeUs ?? 0);
  const [seek, setSeek] = useState({ at: 0, revision: 0 });
  const { block, span, time, source } = sampleAt(view, position)!;
  const start = sampleAt(view, seek.at)!;
  const clip = film.clips[block.index]!;
  const asset = project.composition.mediaAssets.find((a) => a.id === block.mediaAssetId);
  const [marks, mark] = useState({ start: 0, end: 0 });
  useEffect(() => { mark({ start: 0, end: 0 }); }, [clip.id]);

  const jump = (at: number, resume = false) => {
    review(undefined);
    setPosition(at);
    setSeek((s) => ({ at, revision: s.revision + 1 }));
    play(resume);
  };
  const scrub = (at: number) => jump(snapPlayhead(view, at));
  const step = (direction: -1 | 1) => jump(stepPlayhead(view, time, direction));
  const toggle = () => {
    if (block.isMissing) return;
    if (playing) play(false);
    else jump(time >= duration - 1 ? 0 : time, true);
  };
  // Undo and redo can replace the graph while playback is between explicit seeks.
  useEffect(() => {
    play(false);
    setPosition(time);
    setSeek((s) => ({ at: time, revision: s.revision + 1 }));
    if (!removed) review(undefined);
  }, [view]);

  const change = (action: Parameters<Edit>[0], at: number) => {
    edit((composition) => {
      const result = action(composition);
      report('');
      if (result.summary.posterReassignedFilmIds.length)
        report('The poster moved to the first retained frame of the piece.');
      jump(at);
      return result;
    });
  };
  const trim = (b: TrimClipBlock, first: number, last: number) => {
    const range = { startUs: us(Math.max(first, 0)), endUs: us(Math.min(last, b.sourceDurationUs)) };
    if (range.startUs >= range.endUs) return report('Choose a cut end after its start.');
    const target = edgeTargetFor(view, b);
    const count = (end: number) => target.retainedSpans.reduce((sum, s) =>
      sum + Math.max(0, Math.min(end, s.endUs) - s.startUs), 0);
    const before = count(range.startUs);
    const after = b.authoredDurationUs - count(range.endUs);
    if (before + after === b.authoredDurationUs) return report('Choose footage still in this piece.');
    if (before + after < MINIMUM_PIECE_US) return report('Keep at least 0.2 seconds in the piece.');
    change((c) => editing.cutRetainedRange(c, film.id, b.clipId, range, ids, rate),
      b.filmStartUs + Math.min(before, before + after - 1));
  };
  const restore = (b: TrimClipBlock, range: SourceRange) => {
    const repeated = film.clips.some((other) => other.id !== b.clipId && other.mediaAssetId === b.mediaAssetId &&
      other.segments.some((s) => s.sourceEndUs > range.startUs && s.sourceStartUs < range.endUs));
    if (repeated && !confirm('Another piece already plays this footage. Restore it here and repeat it?')) return;
    const offset = film.clips[b.index]!.segments.reduce((sum, s) =>
      sum + (s.sourceEndUs <= range.startUs ? s.sourceEndUs - s.sourceStartUs : 0), 0);
    change((c) => editing.restoreRemovedSection(c, film.id, b.clipId, range, ids), b.filmStartUs + offset);
  };
  const apply = (b: TrimClipBlock, plan: TrimEdgePlan) => {
    if (plan.kind === 'restore') restore(b, plan.range);
    if (plan.kind === 'trim') {
      if (plan.edge === 'head') trim(b, 0, plan.sourceTimeUs);
      else trim(b, plan.sourceTimeUs, b.sourceDurationUs);
    }
  };
  const split = (at: Microseconds, separate = false) => {
    const point = snapPlayhead(view, at);
    const piece = sampleAt(view, point)!.block;
    if (!(separate && point === piece.filmStartUs && point > 0) &&
      Math.min(point - piece.filmStartUs, piece.filmEndUs - point) < MINIMUM_PIECE_US)
      return report('Cut at least 0.2 seconds from either edge of a piece.');
    if (separate) {
      if (confirm('Split into two films? The first keeps existing menu links. Check chapter targets and add the second film in Menu.'))
        change((c) => editing.splitFilmAtFilmTime(c, film.id, point, [], rate, ids), point - 1);
    } else change((c) => editing.splitClipAtFilmTime(c, film.id, point, rate, ids), point);
  };
  const move = (b: TrimClipBlock, to: number) => {
    if (b.index === to) return;
    const next = blocks[to]!;
    const offset = b === block ? time - b.filmStartUs : 0;
    const dest = to < b.index ? next.filmStartUs : next.filmEndUs - b.authoredDurationUs;
    change((c) => editing.reorderClips(c, film.id, b.index, to), dest + offset);
  };
  const remove = () => {
    const chapters = film.chapters.filter((c) => c.anchor.clipId === clip.id).map((c) => c.label);
    const streams = film.subtitleStreams.filter((s) => s.contributions.some((x) => x.clipId === clip.id));
    const details = [
      blocks.length === 1 ? 'Remove the last piece and this film? Check its menu links.' : 'Remove ' + block.name + ' from this film?',
      chapters.length ? 'Also removes chapters ' + chapters.join(', ') + '.' : '',
      streams.length ? 'Removes this piece’s subtitles from ' + streams.map((s) => s.name).join(', ') + '.' : '',
      'The original stays on disk. You can undo this edit.',
    ];
    if (confirm(details.filter(Boolean).join('\n')))
      change((c) => editing.removeClip(c, film.id, clip.id), block.filmStartUs);
  };
  const reset = (all: boolean) => {
    const scope = all ? 'every piece in this film' : 'this piece';
    const repeats = blocks.some((b) => (all || b === block) &&
      blocks.some((other) => other !== b && other.mediaAssetId === b.mediaAssetId));
    if (confirm('Restore the full original for ' + scope + '?' +
      (repeats ? ' Split or reused originals will play multiple times.' : '') + ' Piece order stays the same.'))
      change((c) => all ? editing.resetFilm(c, film.id, ids) : editing.resetClip(c, film.id, clip.id, ids),
        all ? 0 : block.filmStartUs);
  };
  const inspect = (item: TrimEdit) => {
    jump(Math.min(duration - 1, item.filmTimeUs ?? 0));
    review(item.id);
  };
  useEffect(() => {
    if (removed) document.querySelector('.trim-editor .monitor')?.scrollIntoView({ block: 'center' });
  }, [removed]);
  useEffect(() => {
    const handle = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.metaKey || e.altKey || e.ctrlKey ||
        (e.target instanceof HTMLElement && e.target.closest('select,input,textarea,[contenteditable]'))) return;
      if (removed) {
        if (e.key === 'Escape') review(undefined);
        return;
      }
      if (e.key === ' ' && !(e.target instanceof HTMLElement && e.target.closest('button,summary,a'))) toggle();
      else if (e.key.toLowerCase() === 's' && mode === 'Cut' && !e.repeat) split(time);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') step(-1);
      else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') step(1);
      else if (e.key === 'Home' || e.key === 'End') jump(e.key === 'Home' ? 0 : duration - 1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', handle);
    return () => window.removeEventListener('keydown', handle);
  });

  return <div className="stage-stack trim-editor">
    <section className="panel">
      <div className="panel-bar">
        <h2>{film.name}<span>{blocks.length} {blocks.length === 1 ? 'piece' : 'pieces'}</span></h2>
        <select aria-label="Clip to trim" value={block.clipId}
          onChange={(e) => jump(blocks[e.currentTarget.selectedIndex]!.filmStartUs)}>
          {blocks.map((b) => <option key={b.clipId} value={b.clipId}>{b.index + 1}. {b.name}</option>)}
        </select>
      </div>
      {removed ? <RemovedReview key={removed.id} item={removed} view={view} project={project}
        close={() => review(undefined)} restore={() => restore(blocks[removed.clipIndex]!, removed.sourceRange)} />
        : <>
          <div className="monitor">
            {!asset || block.isMissing ? <p>Original unavailable. Relink it in Content.</p> :
              <Player path={asset.linkedPath} audio={clip.selectedAudioStreamIndex}
                startUs={start.span === span ? start.source : source} seekRevision={seek.revision}
                endUs={span.sourceEndUs} controls={false} playing={playing} aspect={project.settings.aspect}
                onPlaybackError={() => play(false)}
                onTime={(t) => {
                  if (playing && t >= span.sourceStartUs && t < span.sourceEndUs)
                    setPosition(span.filmStartUs + t - span.sourceStartUs);
                }}
                onEnd={() => {
                  const next = sampleAt(view, span.filmEndUs);
                  jump(Math.min(span.filmEndUs, duration - 1), span.filmEndUs < duration && !next?.block.isMissing);
                }} />}
          </div>
          <div className="panel-bar trim-transport">
            <span>Film <output className="data" aria-label="Film time">{displayTime(time)}</output> / {displayTime(duration)}</span>
            <div className="actions">
              <button aria-label="Previous frame" title="Previous frame (←)" onClick={() => step(-1)}><Icon name="prev" /></button>
              <button className="primary" aria-label={playing ? 'Pause film' : 'Play film'}
                disabled={block.isMissing} onClick={toggle}><Icon name={playing ? 'pause' : 'play'} /></button>
              <button aria-label="Next frame" title="Next frame (→)" onClick={() => step(1)}><Icon name="next" /></button>
            </div>
            <span>Source <output className="data" aria-label="Source time">{displayTime(source)}</output>
              {block.frameRate && ' · ' + Number(block.frameRate.toFixed(3)) + ' fps'}</span>
          </div>
        </>}
      {!removed && <><div className="inline trim-modes">
        <div className="actions" role="group" aria-label="Edit mode">
          {(['Trim', 'Cut', 'Arrange'] as const).map((m) =>
            <button key={m} aria-pressed={mode === m} onClick={() => { setMode(m); jump(time); }}>{m}</button>)}
        </div>
        {mode === 'Trim' && <>
          <button onClick={() => apply(block, planTrimEdge(edgeTargetFor(view, block), 'head', source))}>Trim start here</button>
          <button onClick={() => apply(block, planTrimEdge(edgeTargetFor(view, block), 'tail', source))}>Trim end here</button>
          <button disabled={block.isMissing} onClick={() => change((c) =>
            editing.setFilmPoster(c, film.id, { clipId: clip.id, sourceTimeUs: source }), time)}>Use as film poster</button>
        </>}
        {mode === 'Cut' && <>
          <button onClick={() => split(time)}>Cut at playhead</button>
          <button onClick={() => split(time, true)}>Split into two films</button>
          <button onClick={remove}>Remove piece</button>
        </>}
        {mode === 'Arrange' && <>
          <button disabled={!block.index} onClick={() => move(block, block.index - 1)}>Move earlier</button>
          <button disabled={block.index === blocks.length - 1} onClick={() => move(block, block.index + 1)}>Move later</button>
          <button onClick={remove}>Remove piece</button>
        </>}
      </div>
      <FilmTimeline view={view} time={time} active={block} mode={mode} seek={scrub} cut={split}
        move={move} apply={apply} pause={() => play(false)} /></>}
    </section>
    {!removed && mode === 'Trim' && <section className="panel">
      <div className="panel-bar">
        <h2>Source range<span>{displayTime(block.sourceDurationUs)}</span></h2>
        <div className="actions">
          <button onClick={() => mark({ ...marks, start: source })}>Set in at playhead</button>
          <button onClick={() => mark({ ...marks, end: source })}>Set out at playhead</button>
        </div>
      </div>
      <div className="range-strip" aria-label="Retained source ranges">
        {clip.segments.map((segment) => <button key={segment.id} className="retained"
          style={{ left: segment.sourceStartUs / block.sourceDurationUs * 100 + '%',
            width: (segment.sourceEndUs - segment.sourceStartUs) / block.sourceDurationUs * 100 + '%' }}
          onClick={() => jump(view.timeline!.spans.find((s) => s.segmentId === segment.id)!.filmStartUs)}
          title={displayTime(segment.sourceStartUs) + ' to ' + displayTime(segment.sourceEndUs)}>
          {displayTime(segment.sourceStartUs)}
        </button>)}
      </div>
      <div className="inline">
        <ClockField label="Cut start (s)" value={marks.start} onChange={(start) => mark({ ...marks, start })} />
        <ClockField label="Cut end (s)" value={marks.end} onChange={(end) => mark({ ...marks, end })} />
        <button onClick={() => trim(block, 0, marks.start)}>Trim head</button>
        <button onClick={() => trim(block, marks.end, block.sourceDurationUs)}>Trim tail</button>
        <button className="primary" onClick={() => trim(block, marks.start, marks.end)}>Remove range</button>
      </div>
    </section>}
    <section className="panel">
      <div className="panel-bar">
        <h2>Edits<span>{view.chapters.length} active chapters · {view.parkedChapters.length} parked</span></h2>
        <div className="actions">
          {!removed && view.edits.length > 0 && <button onClick={() => inspect(view.edits.reduce((a, b) =>
            Math.abs((a.filmTimeUs ?? 0) - time) <= Math.abs((b.filmTimeUs ?? 0) - time) ? a : b))}>
            Review nearest edit
          </button>}
          <button disabled={!block.hasEdits} onClick={() => reset(false)}>Reset piece</button>
          <button disabled={!view.edits.length} onClick={() => reset(true)}>Reset film</button>
        </div>
      </div>
      {view.edits.map((item) => <div className="panel-bar" key={item.id}>
        <div>{item.clipIndex + 1}. {item.label}
          <div className="data muted">{displayTime(item.sourceRange.startUs)} – {displayTime(item.sourceRange.endUs)}</div>
          {view.parkedChapters.filter(({ chapter: { anchor } }) =>
            editContainingSourceAnchor(view, anchor.clipId, anchor.sourceTimeUs) === item)
            .map(({ chapter }) => <p className="warn" key={chapter.id}>Parked · {chapter.label}</p>)}
        </div>
        <div className="actions">
          <button onClick={() => jump(Math.min(duration - 1, item.filmTimeUs ?? 0))}>Go to edit</button>
          <button disabled={blocks[item.clipIndex]!.isMissing} onClick={() => inspect(item)}>Review removed</button>
          <button onClick={() => restore(blocks[item.clipIndex]!, item.sourceRange)}>Restore range</button>
        </div>
      </div>)}
      {api.desktop && film.subtitleStreams.map((stream) =>
        <SubtitleImpact key={stream.id} project={project} filmId={film.id} stream={stream} />)}
    </section>
  </div>;
}

function RemovedReview({ item, view, project, close, restore }: {
  item: TrimEdit; view: TrimFilmView; project: StageProps['project']; close: () => void; restore: () => void;
}) {
  const [playing, play] = useState(false);
  const [revision, restart] = useState(0);
  const b = view.blocks[item.clipIndex]!;
  const asset = project.composition.mediaAssets.find((a) => a.id === b.mediaAssetId);
  const { startUs, endUs } = item.sourceRange;
  const [at, setAt] = useState<number>(startUs);
  const [from, setFrom] = useState<number>(startUs);
  const scrub = (value: number) => {
    play(false);
    setAt(value);
    setFrom(value);
    restart((n) => n + 1);
  };
  return <>
    <div className="monitor">
      {asset && !b.isMissing ? <Player path={asset.linkedPath} audio={view.film.clips[item.clipIndex]!.selectedAudioStreamIndex}
        startUs={from} endUs={endUs} seekRevision={revision} playing={playing} controls={false}
        aspect={project.settings.aspect} onPlaybackError={() => play(false)} onTime={setAt} onEnd={() => scrub(startUs)} />
        : <p>Relink the original in Content to review this range.</p>}
    </div>
    <div className="inline">
      <span>{b.name}</span>
      <input className="grow" type="range" aria-label="Removed source time" min={startUs} max={endUs - 1}
        step={1} value={at} disabled={b.isMissing} onChange={(e) => scrub(Number(e.target.value))}
        onKeyDown={(e) => {
          const back = e.key === 'ArrowLeft' || e.key === 'ArrowDown';
          if (!back && e.key !== 'ArrowRight' && e.key !== 'ArrowUp') return;
          e.preventDefault();
          const delta = frameStepUs(b.frameRate) * (back ? -1 : 1);
          scrub(Math.max(startUs, Math.min(endUs - 1, at + delta)));
        }} />
      <span className="data">{displayTime(at)}</span>
    </div>
    <div className="panel-bar">
      <h2>Removed footage<span>{displayTime(startUs)} – {displayTime(endUs)}</span></h2>
      <div className="actions">
        <button disabled={b.isMissing} onClick={() => play(!playing)}>{playing ? 'Pause review' : 'Play removed'}</button>
        <button onClick={restore}>Restore this section</button>
        <button onClick={close}>Back to film</button>
      </div>
    </div>
  </>;
}

function SubtitleImpact({ project, filmId, stream }: {
  project: StageProps['project']; filmId: TrimFilmView['film']['id']; stream: TrimFilmView['film']['subtitleStreams'][number];
}) {
  const [summary, setSummary] = useState('');
  useEffect(() => {
    let current = true;
    setSummary('Checking subtitles…');
    void api.subtitles(project, filmId, stream.id).then(({ impact }) => {
      if (current) setSummary([
        impact.removed + ' removed', impact.clipped + ' clipped', impact.split + ' split',
        impact.shifted + ' shifted', impact.overlaps + ' overlaps', impact.parseFailures + ' parse errors',
      ].join(' · '));
    }, () => { if (current) setSummary('Unable to check subtitles. Review cues in Content.'); });
    return () => { current = false; };
  }, [project, filmId, stream.id]);
  return <p className="inline">{stream.name} · {summary}</p>;
}
