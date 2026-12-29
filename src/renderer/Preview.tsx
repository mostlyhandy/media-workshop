import { Icon } from './Icon';
import { useEffect, useMemo, useRef, useState } from 'react';
import { dvdRate } from '$lib/dvd';
import type { Project } from '$lib/project';
import { documentFromConfig } from '$lib/services/menuExperienceDocument';
import { compileFilmSafely } from '$lib/services/filmCompositionReadModel';
import { projectChapter, projectFilmToSource } from '$lib/services/filmTimeline';
import {
  activateFocused,
  completeFilm,
  completeFirstPlay,
  completeTransition,
  createDiscSession,
  focusButton,
  focusedButton,
  moveFocus,
  returnToMenu,
  type DiscNavigationContext,
  type DiscPreviewStage,
} from '$lib/services/discPreviewMenuNavigation';
import { microseconds } from '$lib/types/filmComposition.types';
import type { WorkspaceFilm } from '$lib/types/workspaceComposition.types';
import { api } from './browser';
import { MenuCanvas } from './MenuCanvas';
import { Player } from './Player';
import { DiscProgress } from './DiscProgress';
import { useMenuProof } from './useMenuProof';
import { displayTime, type StageProps } from './workspace';

function FilmPlayback({
  project,
  film,
  chapterId,
  onEnd,
}: {
  project: Project;
  film: WorkspaceFilm;
  chapterId: string | null;
  onEnd: () => void;
}) {
  const rate = dvdRate(project.settings.format);
  const timeline = useMemo(
    () => compileFilmSafely(film, project.composition.mediaAssets, rate),
    [film, project.composition.mediaAssets, rate],
  );
  const markers = useMemo(
    () =>
      timeline
        ? film.chapters
            .flatMap((chapter) => {
              const projection = projectChapter(timeline, chapter);
              return projection.status === 'active'
                ? [{ id: chapter.id, label: chapter.label, timeUs: projection.filmTimeUs }]
                : [];
            })
            .sort((a, b) => a.timeUs - b.timeUs)
        : [],
    [film, timeline],
  );
  const initial = markers.find((marker) => marker.id === chapterId)?.timeUs ?? 0;
  const [seek, setSeek] = useState({ timeUs: initial, revision: 0 });
  const [time, setTime] = useState<number>(initial);
  const [playing, setPlaying] = useState(true);
  const [finished, setFinished] = useState(false);
  const [audioIndex, setAudioIndex] = useState<number | undefined>();
  const [subtitleId, setSubtitle] = useState<string>(
    film.subtitleStreams.find((stream) => stream.isEnabled && stream.isDefault)?.id ?? '',
  );
  const [cues, setCues] = useState<{ startUs: number; endUs: number; text: string }[]>([]);
  const [subtitleError, setSubtitleError] = useState<string>();
  const subtitle = film.subtitleStreams.find((stream) => stream.id === subtitleId && stream.isEnabled);
  useEffect(() => {
    if (!subtitle || !api.desktop) return;
    let active = true;
    void api.subtitles(project, film.id, subtitle.id).then(
      (result) => {
        if (active) {
          setCues(result.cues);
          setSubtitleError(undefined);
        }
      },
      (error) => {
        if (active) {
          setCues([]);
          setSubtitleError(String(error));
        }
      },
    );
    return () => {
      active = false;
    };
  }, [project, film.id, subtitle]);
  if (!timeline) return <p className="empty">The film has no playable timeline.</p>;
  const max = timeline.authoredDurationUs - 1;
  const projection = projectFilmToSource(timeline, microseconds(Math.min(seek.timeUs, max)));
  const span = timeline.spans.find((item) => item.segmentId === projection?.segmentId);
  const asset = project.composition.mediaAssets.find((asset) => asset.id === projection?.mediaAssetId);
  const clip = film.clips.find((item) => item.id === projection?.clipId);
  const setPosition = (value: number): void => {
    setSeek((previous) => ({ timeUs: value, revision: previous.revision + 1 }));
    setTime(value);
    setFinished(false);
  };
  const advance = (): void => {
    if (!span) return;
    if (span.filmEndUs < timeline.authoredDurationUs) {
      setPosition(span.filmEndUs);
      setAudioIndex(undefined);
    } else {
      setPlaying(false);
      setFinished(true);
      onEnd();
    }
  };
  const line =
    subtitle &&
    cues
      .filter((cue) => cue.startUs <= time && cue.endUs > time)
      .map((cue) => cue.text)
      .join('\n');
  const audio = audioIndex ?? clip?.selectedAudioStreamIndex ?? null;
  const next = markers.find((marker) => marker.timeUs > time + 30_000);
  const previous = [...markers].reverse().find((marker) => marker.timeUs < time - 30_000);
  return (
    <>
      <div className="monitor preview-monitor">
        {asset && span && projection && (
          <Player
            key={span.segmentId}
            path={asset.linkedPath}
            audio={audio}
            startUs={projection.sourceTimeUs}
            seekRevision={seek.revision}
            endUs={span.sourceEndUs}
            aspect={project.settings.aspect}
            controls={false}
            playing={playing}
            onEnd={advance}
            onTime={(sourceTime) =>
              setTime(
                Math.max(
                  span.filmStartUs,
                  Math.min(max, span.filmStartUs + sourceTime - span.sourceStartUs),
                ),
              )
            }
          />
        )}
        {line && <div className="subtitle-overlay">{line}</div>}
      </div>
      <div className="inline playback-controls">
        <button className="primary"
          onClick={() => {
            if (finished) setPosition(0);
            setPlaying((value) => !value);
          }}
        >
          <Icon name={playing ? 'pause' : 'play'} />
          {playing ? 'Pause' : finished ? 'Replay' : 'Play'}
        </button>
        <button onClick={() => setPosition(previous?.timeUs ?? 0)}>Previous chapter</button>
        <button
          disabled={!next}
          onClick={() => {
            if (next) setPosition(next.timeUs);
          }}
        >
          Next chapter
        </button>
        <label>
          Chapter{' '}
          <select
            value={[...markers].reverse().find((marker) => marker.timeUs <= time)?.id ?? 'start'}
            onChange={(event) =>
              setPosition(markers.find((marker) => marker.id === event.target.value)?.timeUs ?? 0)
            }
          >
            <option value="start">{film.startChapterLabelOverride ?? 'Start'}</option>
            {markers.map((marker) => (
              <option key={marker.id} value={marker.id}>
                {marker.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Audio{' '}
          <select
            value={audioIndex ?? 'authored'}
            onChange={(event) => {
              setPosition(time);
              setAudioIndex(event.target.value === 'authored' ? undefined : Number(event.target.value));
            }}
          >
            <option value="authored">Authored track</option>
            {asset?.audioStreams.map((stream) => (
              <option key={stream.index} value={stream.index}>
                {stream.language ?? 'Track'} {stream.index}
              </option>
            ))}
          </select>
        </label>
        <label>
          Subtitles{' '}
          <select
            value={subtitleId}
            onChange={(event) => {
              setCues([]);
              setSubtitleError(undefined);
              setSubtitle(event.target.value);
            }}
          >
            <option value="">Off</option>
            {film.subtitleStreams
              .filter((stream) => stream.isEnabled)
              .map((stream) => (
                <option key={stream.id} value={stream.id}>
                  {stream.name}
                </option>
              ))}
          </select>
        </label>
        <span className="data">
          {displayTime(time)} / {displayTime(timeline.authoredDurationUs)}
        </span>
      </div>
      <div className="scrub">
        <input
          type="range"
          min="0"
          max={max}
          step="1000"
          value={time}
          aria-label="Film playhead"
          onChange={(event) => setPosition(Number(event.target.value))}
        />
      </div>
      {subtitleError && <p className="feedback warn">{subtitleError}</p>}
    </>
  );
}

export function Preview({ project, update, attempt, startPage }: StageProps & { startPage?: string }) {
  const context: DiscNavigationContext = useMemo(
    () => ({
      document: documentFromConfig(project.menu),
      filmIds: [...project.composition.films]
        .sort((a, b) => a.discOrder - b.discOrder)
        .map((film) => film.id),
    }),
    [project.menu, project.composition.films],
  );
  const [session, setSession] = useState(() => {
    const initial = context.document.pages.find((page) => page.id === startPage);
    if (!initial) return createDiscSession(context);
    return {
      stage: { kind: 'menu' as const, pageId: initial.id, focusedButtonId: initial.defaultFocusButtonId },
      notice: null,
    };
  });
  const remoteEnter = useRef<HTMLButtonElement>(null);
  const [pressed, setPressed] = useState(false);
  const [overscan, setOverscan] = useState(false);
  const [take, setTake] = useState(0);
  const focus = focusedButton(session, context.document);
  const { stage } = session;
  const current =
    stage.kind === 'film'
      ? project.composition.films.find((film) => film.id === stage.filmId)
      : undefined;
  const page =
    stage.kind === 'menu' ? context.document.pages.find((page) => page.id === stage.pageId) : undefined;
  const pageId = page?.id;
  useEffect(() => {
    if (pageId) remoteEnter.current?.focus({ preventScroll: true });
  }, [pageId, take]);
  useEffect(() => {
    if (!pressed || !pageId) return;
    // Hold the activated DVD palette long enough to see it before jumping.
    const timer = window.setTimeout(() => {
      setPressed(false);
      setSession(value => activateFocused(value, context));
      setTake(value => value + 1);
    }, 140);
    return () => window.clearTimeout(timer);
  }, [pressed, pageId, context]);
  const top = () => {
    setPressed(false);
    setTake(value => value + 1);
    setSession(value => returnToMenu(value, context));
  };
  const proof = useMenuProof(project, pageId);
  const switchFilm = (filmId: string): void => {
    setPressed(false);
    setSession({ stage: { kind: 'film', filmId, chapterId: null, queue: [] }, notice: null });
  };
  const direction = (value: 'up' | 'down' | 'left' | 'right'): void => {
    if (pressed) return;
    remoteEnter.current?.focus({ preventScroll: true });
    setSession(valueAt => moveFocus(valueAt, context, value));
  };
  const enter = (id = focus?.id) => {
    if (!id || pressed) return;
    setSession(value => focusButton(value, id));
    setPressed(true);
  };
  const advance = (kind: DiscPreviewStage['kind']): void =>
    setSession((value) =>
      kind === 'film'
        ? completeFilm(value, context)
        : kind === 'first_play'
          ? completeFirstPlay(value, context)
          : completeTransition(value, context),
    );
  return (
    <section
      className="panel theater"
      onKeyDown={(event) => {
        if (
          event.altKey || event.ctrlKey || event.metaKey ||
          ['INPUT', 'SELECT', 'TEXTAREA'].includes((event.target as HTMLElement).tagName)
        )
          return;
        if (event.key === 'Escape' && project.menu.enabled) {
          event.preventDefault();
          top();
        }
        if (stage.kind !== 'menu') return;
        if (
          event.key === 'ArrowUp' ||
          event.key === 'ArrowDown' ||
          event.key === 'ArrowLeft' ||
          event.key === 'ArrowRight'
        ) {
          event.preventDefault();
          direction(event.key.slice(5).toLowerCase() as 'up' | 'down' | 'left' | 'right');
        }
      }}
    >
      <div className="panel-bar">
        <h2>Disc preview</h2>
        <div className="actions">
          <label>
            Aspect ratio{' '}
            <select
              value={project.settings.aspect}
              onChange={(event) => {
                const aspect = event.target.value as Project['settings']['aspect'];
                update((value) => ({ ...value, settings: { ...value.settings, aspect } }));
              }}
            >
              <option>16:9</option>
              <option>4:3</option>
            </select>
          </label>
          <button onClick={() => {
            setPressed(false);
            setTake(value => value + 1);
            setSession(createDiscSession(context));
          }}>Restart disc</button>
          {api.desktop && project.menu.enabled && (
            <button
              disabled={proof.busy || !project.composition.films.length}
              onClick={() => attempt(proof.compile)}
            >
              Compile DVD proof
            </button>
          )}
        </div>
      </div>
      {api.desktop && (project.menu.enabled || proof.busy) && (
        <div className="feedback menu-proof" role="status" data-active={proof.busy || !!proof.error || undefined}>
          {proof.error && <span className="warn">{proof.error}</span>}
          {proof.busy ? (
            <>
              <strong>{proof.source === project ? 'Preparing encoded menu' : 'Preparing earlier version'}</strong>
              {proof.job && (
                <>
                  <DiscProgress job={proof.job} project={proof.source} />
                  <button onClick={() => attempt(() => api.cancel(proof.job!.id))}>Cancel test</button>
                </>
              )}
            </>
          ) : proof.url ? (
            <>
              <strong><Icon name="check" /> Compiled DVD menu</strong>
              <span>Test the buttons with the remote. Film playback uses your originals.</span>
            </>
          ) : !proof.error && (
            <span className="muted">
              {page ? 'Live menu · Compile a proof to test the encoded menu. This also encodes your films.'
                : 'Use Top menu to test the menu buttons. Film playback uses your originals.'}
            </span>
          )}
        </div>
      )}
      {page && stage.kind === 'menu' && (
        <div className="menu-stage" data-aspect={project.settings.aspect} data-overscan={overscan}
          onErrorCapture={(event) => {
            if (proof.url && event.target instanceof HTMLVideoElement) proof.playbackFailed();
          }}>
          <MenuCanvas
            key={page.id + ':' + take}
            pressed={pressed}
            project={project}
            page={page}
            selected={stage.focusedButtonId}
            aspect={project.settings.aspect}
            proofUrl={proof.url}
            preview
            onChoose={enter}
          />
        </div>
      )}
      {current && stage.kind === 'film' && (
        <FilmPlayback
          key={`${current.id}:${stage.chapterId ?? ''}`}
          film={current}
          project={project}
          chapterId={stage.chapterId}
          onEnd={() => advance('film')}
        />
      )}
      {(stage.kind === 'transition' || stage.kind === 'first_play') && (
        <div className="monitor">
          <Player
            path={stage.clip.path}
            audio="first"
            startUs={stage.clip.sourceInUs}
            endUs={stage.clip.sourceOutUs}
            aspect={project.settings.aspect}
            playing
            onEnd={() => advance(stage.kind)}
          />
        </div>
      )}
      {!page && !current && stage.kind === 'film' && (
        <p className="empty">Add films in Content to preview the disc.</p>
      )}
      {session.notice && (
        <p className="feedback warn" role="status">
          {session.notice}
        </p>
      )}
      <div className="inline remote">
        {page && (
          <div className="remote-window" aria-live="polite" aria-atomic="true">
            <span>{page.name}</span>
            <strong>{focus?.label || 'No button'}</strong>
          </div>
        )}
        <button
          disabled={!project.menu.enabled}
          aria-keyshortcuts="Escape"
          title="Top menu (Escape)"
          onClick={top}
        >
          Top menu
        </button>
        {page && (
          <div className="directions" role="group" aria-label="DVD remote">
            <button aria-label="Remote up" onClick={() => direction('up')}>
              ↑
            </button>
            <button aria-label="Remote down" onClick={() => direction('down')}>
              ↓
            </button>
            <button aria-label="Remote left" onClick={() => direction('left')}>
              ←
            </button>
            <button aria-label="Remote right" onClick={() => direction('right')}>
              →
            </button>
            <button ref={remoteEnter} data-pressed={pressed} onClick={() => enter()}>Enter</button>
          </div>
        )}
        {page && (
          <button className="overscan-key" aria-pressed={overscan} onClick={() => setOverscan(!overscan)}
            title="Hide the outer 5% on each side as on an older TV">
            <Icon name="tv" /> TV overscan
          </button>
        )}
        <label>
          Film{' '}
          <select value={current?.id ?? ''} onChange={(event) => switchFilm(event.target.value)}>
            <option value="" disabled>
              Choose film
            </option>
            {project.composition.films.map((film) => (
              <option key={film.id} value={film.id}>
                {film.name}
              </option>
            ))}
          </select>
        </label>
      </div>
    </section>
  );
}
