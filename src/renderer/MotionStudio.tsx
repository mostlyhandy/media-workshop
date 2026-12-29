import { useMemo, useState } from 'react';
import { dvdRate } from '$lib/dvd';
import { layerLabel } from '$lib/menuLayers';
import { compileFilmSafely } from '$lib/services/filmCompositionReadModel';
import {
  anchorShot,
  buttonTrack,
  cameraTrack,
  directPage,
  directions,
  joins,
  keyAt,
  maxKeys,
  maxShots,
  maxTracks,
  montageTiming,
  motionLayer,
  resolveShot,
  sampleTrack,
  titleTrack,
  trackFor,
  validSequence,
  withTrack,
  type MotionKey,
  type MenuSequence,
  type Shot,
} from '$lib/menuSequence';
import type { MenuPageState } from '$lib/types/menu.types';
import type { Project } from '$lib/project';
import { Icon } from './Icon';
import { FilmArt } from './MenuCanvas';
import { MenuAnimation } from './MenuAnimation';
import { type PageClock, useTime } from './MotionPlayback';
import './motion-studio.css';

const modes = ['Presets', 'Keyframes', 'Montage', 'Effects'] as const;
export type MotionPanel = (typeof modes)[number];
export interface Studio {
  project: Project;
  page: MenuPageState;
  clock: PageClock;
  seek: (at: number) => void;
  run: () => void;
  change: (fn: (page: MenuPageState) => MenuPageState) => void;
  panel: MotionPanel;
  setPanel: (panel: MotionPanel) => void;
  target: string;
  select: (target: string) => void;
  report: (message: string) => void;
}
const timeLabel = (seconds: number) => seconds.toFixed(2) + ' s';
const same = (a: number, b: number) => Math.abs(a - b) < 0.00001;
function layers(page: MenuPageState) {
  return [
    { id: titleTrack, name: 'Title' },
    { id: cameraTrack, name: 'Camera' },
    { id: buttonTrack, name: 'Buttons' },
    ...page.elements.filter(motionLayer).map((el) => ({ id: el.id, name: layerLabel(el) })),
  ];
}
function patch(studio: Studio, values: Partial<MenuSequence>) {
  studio.change((p) => ({
    ...p,
    background: { ...p.background, sequence: { ...p.background.sequence, ...values } },
  }));
}
function setKeys(studio: Studio, target: string, frames: readonly MotionKey[]) {
  const seq = withTrack(studio.page.background.sequence ?? {}, target, frames);
  if (!validSequence(seq)) return studio.report('Use up to six tracks with eight keyframes each.');
  studio.change((p) => ({
    ...p,
    background: {
      ...p.background,
      sequence: seq,
      motion: target === cameraTrack ? 'still' : p.background.motion,
    },
  }));
}
function ruler(seq: MenuSequence, seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 60) return [];
  const beat = seq.bpm ? 60 / seq.bpm : 0;
  const first = seq.beatOffset ?? 0;
  return beat
    ? Array.from(
        { length: Math.max(0, Math.ceil((seconds - first) / beat)) },
        (_, i) => (first + beat * i) / seconds,
      )
    : [];
}
function snap(at: number, ticks: number[]) {
  if (!ticks.length || at === 1 || at === 0) return at;
  return ticks.reduce(
    (closest, t) => (Math.abs(t - at) < Math.abs(closest - at) ? t : closest),
    at < 0.5 ? 0 : 1,
  );
}

export function MotionTimeline({ studio }: { studio: Studio }) {
  const { clock, page, seek, select, target, setPanel } = studio;
  const at = useTime(clock);
  const duration = page.durationUs / 1e6;
  const seq = page.background.sequence ?? {};
  const rows = layers(page);
  const tracks = rows.filter((row) => row.id === target || trackFor(page.background, row.id));
  const ticks = useMemo(() => ruler(seq, duration), [seq.bpm, seq.beatOffset, duration]);
  const [drag, setDrag] = useState<{ target: string; index: number; at: number }>();
  const count = seq.montage ? (seq.shots?.length ?? 0) : 0;
  return (
    <section className="motion-timeline" aria-label="Animation timeline">
      <div className="time-scale">
        <button title="Return to start" aria-label="Return to start" onClick={() => seek(0)}>
          <Icon name="prev" />
          {timeLabel(at * duration)}
        </button>
        <div className="time-track">
          {[0, 0.25, 0.5, 0.75, 1].map((n) => (
            <span key={n} style={{ left: n * 100 + '%' }}>
              {+(n * duration).toFixed(2)}s
            </span>
          ))}
          <input
            aria-label="Menu playhead"
            aria-valuetext={timeLabel(at * duration)}
            type="range"
            min="0"
            max="1"
            step=".001"
            value={at}
            onKeyDown={(e) => {
              if (!ticks.length || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key))
                return;
              e.preventDefault();
              seek(
                e.key === 'ArrowLeft' || e.key === 'ArrowDown'
                  ? (ticks.findLast((t) => t < at - 0.00001) ?? 0)
                  : (ticks.find((t) => t > at + 0.00001) ?? 1),
              );
            }}
            onChange={(e) => seek(snap(Number(e.target.value), ticks))}
          />
        </div>
      </div>
      <div className="time-lanes">
        <div className="time-stack">
          {count > 0 && (
            <div className="time-row">
              <button onClick={() => setPanel('Montage')}>
                <Icon name="video" />
                Shots
              </button>
              <div className="shot-strip">
                {seq.shots!.map((shot, i) => (
                  <button
                    key={i}
                    onClick={() => {
                      setPanel('Montage');
                      seek(i / count);
                    }}
                  >
                    {i + 1} ·{' '}
                    {studio.project.composition.films.find((f) => f.id === shot.filmId)?.name ?? 'Missing'}
                  </button>
                ))}
              </div>
            </div>
          )}
          {tracks.map((row) => {
            const frames = trackFor(page.background, row.id)?.frames ?? [];
            return (
              <div className="time-row" key={row.id} data-active={row.id === target}>
                <button aria-pressed={row.id === target} onClick={() => select(row.id)}>
                  <Icon
                    name={row.id === cameraTrack ? 'video' : row.id === buttonTrack ? 'button' : 'type'}
                  />
                  <span className="truncate">{row.name}</span>
                </button>
                <div
                  className="time-rail"
                  onPointerDown={(e) => {
                    if (e.target !== e.currentTarget) return;
                    select(row.id);
                    const box = e.currentTarget.getBoundingClientRect();
                    seek(snap((e.clientX - box.left) / box.width, ticks));
                  }}
                >
                  {ticks.map((t) => (
                    <i key={t} style={{ left: t * 100 + '%' }} />
                  ))}
                  {frames.map((key, index) => {
                    const pos = drag?.target === row.id && index === drag.index ? drag.at : key.at;
                    const move = (n: number) => {
                      const next = frames.map((f, i) => (i === index ? { ...f, at: n } : f));
                      if (!same(key.at, n)) setKeys(studio, row.id, next);
                      seek(n);
                    };
                    const bound = (n: number) => {
                      const prev = frames[index - 1],
                        next = frames[index + 1];
                      const low = prev ? Math.min(key.at, prev.at + 0.001) : 0;
                      const high = next ? Math.max(key.at, next.at - 0.001) : 1;
                      return Math.min(high, Math.max(low, n));
                    };
                    return (
                      <button
                        key={index}
                        className="time-key"
                        aria-label={row.name + ' key at ' + timeLabel(key.at * duration)}
                        title={timeLabel(pos * duration) + ' · Drag to retime'}
                        aria-pressed={same(pos, at) && row.id === target}
                        style={{ left: pos * 100 + '%' }}
                        onPointerDown={(e) => {
                          e.currentTarget.setPointerCapture(e.pointerId);
                          select(row.id);
                          seek(key.at);
                          setDrag({ target: row.id, index, at: key.at });
                        }}
                        onPointerMove={(e) => {
                          if (!e.currentTarget.hasPointerCapture(e.pointerId) || !drag) return;
                          const box = e.currentTarget.parentElement!.getBoundingClientRect();
                          const next = bound(snap((e.clientX - box.left) / box.width, ticks));
                          setDrag({ ...drag, at: next });
                          seek(next);
                        }}
                        onPointerUp={() => {
                          if (drag) move(drag.at);
                          setDrag(undefined);
                        }}
                        onPointerCancel={() => {
                          setDrag(undefined);
                          seek(key.at);
                        }}
                        onClick={(e) => {
                          if (e.detail === 0) {
                            select(row.id);
                            seek(key.at);
                          }
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                            e.preventDefault();
                            select(row.id);
                            move(bound(key.at + ((e.key === 'ArrowLeft' ? -1 : 1) * 0.1) / duration));
                          }
                        }}
                      />
                    );
                  })}
                </div>
              </div>
            );
          })}
          <div
            className="time-needle"
            style={{ left: `calc(var(--label) + (100% - var(--label)) * ${at})` }}
          />
        </div>
      </div>
    </section>
  );
}

function KeyEditor({ studio }: { studio: Studio }) {
  const { clock, page, seek, select, target } = studio;
  const at = useTime(clock);
  const rows = layers(page);
  const id = rows.some((r) => r.id === target) ? target : titleTrack;
  const keys = trackFor(page.background, id)?.frames ?? [];
  const value = sampleTrack(keys, at);
  const current = keys.findIndex((k) => same(k.at, at));
  const camera = id === cameraTrack;
  const buttons = id === buttonTrack;
  const update = (changes: Partial<MotionKey>) => {
    const next = { ...value, ...changes };
    setKeys(studio, id, current < 0 ? [...keys, next] : keys.map((k, i) => (i === current ? next : k)));
    seek(at);
  };
  const limit =
    current < 0 &&
    (keys.length >= maxKeys ||
      (!keys.length && (page.background.sequence?.tracks?.length ?? 0) >= maxTracks));
  const control = (
    key: keyof Omit<MotionKey, 'at'>,
    label: string,
    min: number,
    max: number,
    unit = '',
    multiplier = 1,
  ) => {
    const n = Math.round(value[key] * multiplier);
    return (
      <label>
        {label}
        <input
          type="range"
          aria-label={label}
          min={min}
          max={max}
          step="1"
          value={n}
          disabled={limit}
          onChange={(e) => update({ [key]: Number(e.target.value) / multiplier })}
        />
        <span>
          {n}
          {unit}
        </span>
      </label>
    );
  };
  return (
    <>
      <section>
        <h3>Animate</h3>
        <select
          className="motion-target"
          aria-label="Animated layer"
          value={id}
          onChange={(e) => select(e.target.value)}
        >
          {rows.map((row) => (
            <option key={row.id} value={row.id}>
              {row.name}
            </option>
          ))}
        </select>
        <div className="key-step">
          <button
            title="Previous key"
            aria-label="Previous key"
            disabled={!keys.some((k) => k.at < at - 0.00001)}
            onClick={() => seek(keys.findLast((k) => k.at < at - 0.00001)!.at)}
          >
            <Icon name="prev" />
          </button>
          <button
            className="key-insert"
            disabled={limit}
            onClick={() =>
              current < 0
                ? update({})
                : setKeys(
                    studio,
                    id,
                    keys.filter((_, i) => i !== current),
                  )
            }
          >
            <span aria-hidden="true">◆</span>
            {current < 0 ? 'Add key' : 'Remove key'}
          </button>
          <button
            title="Next key"
            aria-label="Next key"
            disabled={!keys.some((k) => k.at > at + 0.00001)}
            onClick={() => seek(keys.find((k) => k.at > at + 0.00001)!.at)}
          >
            <Icon name="next" />
          </button>
        </div>
        <p>
          {limit
            ? 'Remove a key or track to add another.'
            : buttons
              ? 'Button positions stay fixed for the DVD remote.'
              : camera
                ? 'Zoom in to pan the image without exposing its edges.'
                : 'Move the playhead, then adjust a value to set a key.'}
        </p>
      </section>
      <section>
        <h3>
          {timeLabel((at * page.durationUs) / 1e6)}
          <button className="subtle" disabled={limit} onClick={() => update(keyAt(at))}>
            Reset pose
          </button>
        </h3>
        <div className="actions">
          {!buttons && (
            <>
              {control('scale', camera ? 'Zoom' : 'Scale', camera ? 100 : 25, 300, '%', 100)}
              {control('x', 'Across', -720, 720)}
              {control('y', 'Vertical', -480, 480)}
              {!camera && control('rotation', 'Rotation', -180, 180, '°')}
            </>
          )}
          {!camera && control('opacity', 'Opacity', buttons ? 25 : 0, 100, '%', 100)}
          {keys.length > 0 && <button onClick={() => setKeys(studio, id, [])}>Clear this track</button>}
        </div>
      </section>
    </>
  );
}

export function PageLength({ studio, label = 'Page length' }: { studio: Studio; label?: string }) {
  const { page } = studio;
  return (
    <label>
      {label}
      <input
        aria-label="Page length in seconds"
        type="number"
        min={5}
        max={60}
        step=".1"
        key={page.durationUs}
        defaultValue={page.durationUs / 1e6}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onBlur={(e) => {
          const n = e.target.valueAsNumber;
          e.currentTarget.value = String(page.durationUs / 1e6);
          if (!Number.isFinite(n)) return;
          const durationUs = Math.max(
            (page.audio?.fadeInUs ?? 0) + (page.audio?.fadeOutUs ?? 0),
            Math.round(Math.min(60, Math.max(5, n)) * 1e6),
          );
          if (durationUs !== page.durationUs) studio.change((p) => ({ ...p, durationUs }));
        }}
      />
    </label>
  );
}

function Timing({ studio }: { studio: Studio }) {
  const { page, clock } = studio;
  const seq = page.background.sequence ?? {};
  const [taps, setTaps] = useState<number[]>([]);
  return (
    <section>
      <h3>Timing</h3>
      <div className="actions">
        <PageLength studio={studio} />
        <label>
          <input
            type="checkbox"
            checked={!!seq.bpm}
            onChange={(e) => patch(studio, { bpm: e.target.checked ? 120 : undefined, beatOffset: 0 })}
          />
          Snap to beats
        </label>
        {seq.bpm && (
          <>
            <label>
              Tempo
              <input
                type="number"
                min={40}
                max={240}
                step={1}
                aria-label="Tempo in BPM"
                key={seq.bpm}
                defaultValue={seq.bpm}
                onBlur={(e) => {
                  const next = e.target.valueAsNumber;
                  e.target.value = String(seq.bpm);
                  if (Number.isFinite(next))
                    patch(studio, { bpm: Math.max(40, Math.min(240, Math.round(next))) });
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
              />
              BPM
            </label>
            <div className="media-import">
              <button
                onClick={() => {
                  const now = performance.now();
                  const recent = now - (taps.at(-1) ?? 0) > 1700 ? [now] : [...taps.slice(-5), now];
                  if (recent.length > 1)
                    patch(studio, {
                      bpm: Math.max(
                        40,
                        Math.min(240, Math.round((60000 * (recent.length - 1)) / (now - recent[0]!))),
                      ),
                    });
                  setTaps(recent);
                }}
              >
                Tap tempo
              </button>
              <button onClick={() => patch(studio, { beatOffset: (clock.read() * page.durationUs) / 1e6 })}>
                First beat here
              </button>
            </div>
            <p>
              Beat grid starts at {timeLabel(seq.beatOffset ?? 0)}.{' '}
              {page.audio
                ? 'Play the menu to hear your audio.'
                : 'Add menu audio in Sound to time your animation to a track.'}
            </p>
          </>
        )}
      </div>
    </section>
  );
}

function useSources(project: Project) {
  return useMemo(
    () =>
      project.composition.films.flatMap((f) => {
        const timeline = compileFilmSafely(
          f,
          project.composition.mediaAssets,
          dvdRate(project.settings.format),
        );
        if (!timeline?.authoredDurationUs) return [];
        return [{ film: f, timeline }];
      }),
    [project.composition, project.settings.format],
  );
}
type FilmSource = ReturnType<typeof useSources>[number];
function montageStart(sources: FilmSource[]) {
  return sources.slice(0, maxShots).flatMap(({ timeline }) => {
    const shot = anchorShot(timeline, Math.max(0, (timeline.authoredDurationUs - 5e6) * 0.2));
    return shot ? [shot] : [];
  });
}
function MontagePanel({ studio, sources }: { studio: Studio; sources: FilmSource[] }) {
  const { page, seek } = studio;
  const seq = page.background.sequence ?? {};
  const shots = seq.shots ?? [];
  const { slot, fade } = montageTiming(seq, page.durationUs / 1e6);
  const setShots = (list: readonly Shot[]) => patch(studio, { shots: list, montage: !!list.length });
  const replace = (i: number, shot?: Shot) => {
    if (shot) setShots(shots.map((s, j) => (i === j ? shot : s)));
  };
  return (
    <>
      <section>
        <h3>Background reel</h3>
        <p>Loop a film or cut between up to six shots. Your original background stays available.</p>
        <div className="actions">
          {!shots.length ? (
            <button
              disabled={!sources.length}
              onClick={() => {
                setShots(montageStart(sources));
                studio.run();
              }}
            >
              Build from films
            </button>
          ) : (
            <label>
              <input
                type="checkbox"
                checked={!!seq.montage}
                onChange={(e) => patch(studio, { montage: e.target.checked })}
              />
              Use reel as background
            </label>
          )}
          <label>
            Between shots
            <select
              value={seq.join ?? 'dissolve'}
              onChange={(e) => patch(studio, { join: joins.find((j) => j === e.target.value) })}
            >
              <option value="dissolve">Dissolve</option>
              <option value="wipe">Wipe left</option>
              <option value="black">Fade through black</option>
              <option value="cut">Cut</option>
            </select>
          </label>
        </div>
      </section>
      {shots.length > 0 && (
        <section>
          <h3>
            Shots <span>{timeLabel(slot)} each</span>
          </h3>
          {shots.map((shot, i) => {
            const source = sources.find((s) => s.film.id === shot.filmId);
            const start = resolveShot(source?.timeline, shot);
            const length = source?.timeline.authoredDurationUs ?? 0;
            return (
              <div key={i} className="shot">
                <div className="shot-head">
                  <button onClick={() => seek(i / shots.length)} title="Go to shot">
                    {i + 1}
                  </button>
                  <select
                    aria-label={'Film for shot ' + (i + 1)}
                    value={source?.film.id ?? ''}
                    onChange={(e) => {
                      const replacement = sources.find((s) => s.film.id === e.target.value);
                      if (replacement) replace(i, anchorShot(replacement.timeline, 0));
                    }}
                  >
                    {!source && (
                      <option value="" disabled>
                        Choose film
                      </option>
                    )}
                    {sources.map((s) => (
                      <option key={s.film.id} value={s.film.id}>
                        {s.film.name}
                      </option>
                    ))}
                  </select>
                  <button
                    className="icon-key"
                    aria-label={'Move shot ' + (i + 1) + ' earlier'}
                    disabled={!i}
                    onClick={() => {
                      const list = [...shots];
                      list.splice(i, 1);
                      list.splice(i - 1, 0, shot);
                      setShots(list);
                    }}
                  >
                    ↑
                  </button>
                  <button
                    className="icon-key"
                    aria-label={'Remove shot ' + (i + 1)}
                    onClick={() => setShots(shots.filter((_, j) => j !== i))}
                  >
                    <Icon name="close" />
                  </button>
                </div>
                {source && (
                  <label>
                    Start
                    <input
                      aria-label={'Start of shot ' + (i + 1)}
                      type="range"
                      min="0"
                      max={Math.max(0, length - 100000)}
                      step={10000}
                      value={start ?? 0}
                      onChange={(e) => {
                        replace(i, anchorShot(source.timeline, Number(e.target.value)));
                        seek(i / shots.length);
                      }}
                    />
                    <span>{timeLabel((start ?? 0) / 1e6)}</span>
                  </label>
                )}
                {start == null ? (
                  <button
                    onClick={() => source && replace(i, anchorShot(source.timeline, 0))}
                    disabled={!source}
                  >
                    Reset missing start
                  </button>
                ) : (
                  length - start < (slot + fade) * 1e6 && <p>Holds the last frame to fill the shot.</p>
                )}
              </div>
            );
          })}
        </section>
      )}
      <label className="add-shot">
        Add shot
        <select
          aria-label="Add shot"
          disabled={shots.length >= maxShots || !sources.length}
          value=""
          onChange={(e) => {
            const source = sources.find((s) => s.film.id === e.target.value);
            const shot = source && anchorShot(source.timeline, 0);
            if (shot) setShots([...shots, shot]);
          }}
        >
          <option value="" disabled>
            {!sources.length ? 'No films' : shots.length >= maxShots ? 'Six shots' : 'Choose film'}
          </option>
          {sources.map((s) => (
            <option key={s.film.id} value={s.film.id}>
              {s.film.name}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}

function Presets({ studio, sources }: { studio: Studio; sources: FilmSource[] }) {
  const { page, project, change, run, report } = studio;
  const seq = page.background.sequence;
  const [roll, setRoll] = useState(seq?.montage ?? false);
  const shots = seq?.shots?.length ? seq.shots : montageStart(sources);
  return (
    <>
      <section>
        <h3>Motion presets</h3>
        {shots.length > 0 && (
          <div className="collections preset-source">
            <button aria-pressed={!roll} onClick={() => setRoll(false)}>
              Current backdrop
            </button>
            <button aria-pressed={roll} onClick={() => setRoll(true)}>
              Film montage
            </button>
          </div>
        )}
        <div className="preset-grid">
          {directions.map((preset, i) => {
            const film = sources[i % Math.max(1, sources.length)]?.film;
            return (
              <button
                key={preset.name}
                aria-label={preset.name}
                title={preset.caption}
                onClick={() => {
                  const next = directPage(page, preset, roll ? shots : []);
                  if (!validSequence(next.background.sequence!))
                    return report('Clear an artwork track before applying this preset.');
                  change(() => next);
                  run();
                }}
              >
                <span className="preset-art" data-style={i}>
                  {film && (
                    <FilmArt
                      project={project}
                      playing={false}
                      source={{ type: 'chapter_still', filmId: film.id, chapterId: 'start' }}
                    />
                  )}
                  <span aria-hidden="true">{['Always', 'Encore', 'Live', 'Away', 'Home', 'Go!'][i]}</span>
                  <small>{preset.duration}s</small>
                </span>
                <strong>{preset.name}</strong>
              </button>
            );
          })}
        </div>
        <p>
          Sets the camera, title, button fades, entrance and timing. Your film edits and artwork stay in
          place.
        </p>
      </section>
    </>
  );
}
export function MotionStudio({ studio }: { studio: Studio }) {
  const { panel, project, page, change } = studio;
  const sources = useSources(project);
  const bg = page.background;
  return (
    <>
      <div className="motion-modes" role="group" aria-label="Motion tools">
        {modes.map((mode) => (
          <button key={mode} aria-pressed={mode === panel} onClick={() => studio.setPanel(mode)}>
            {mode}
          </button>
        ))}
      </div>
      {panel === 'Presets' && <Presets studio={studio} sources={sources} />}
      {panel === 'Keyframes' && <KeyEditor studio={studio} />}
      {panel === 'Montage' && <MontagePanel studio={studio} sources={sources} />}
      {panel === 'Effects' && (
        <MenuAnimation
          bg={bg}
          loop={page.loopPlayback}
          change={(values) => {
            change((p) => ({
              ...p,
              background: {
                ...p.background,
                ...values,
                ...(values.motion
                  ? { sequence: withTrack(p.background.sequence ?? {}, cameraTrack, []) }
                  : {}),
              },
            }));
          }}
        />
      )}
      <Timing studio={studio} />
      <button
        onClick={() => {
          studio.seek(0);
          change((p) => ({
            ...p,
            background: {
              ...p.background,
              motion: 'still',
              light: undefined,
              entrance: undefined,
              sequence: { ...p.background.sequence, tracks: [], montage: false, chapterMotion: false },
            },
          }));
        }}
      >
        Clear page motion
      </button>
    </>
  );
}
