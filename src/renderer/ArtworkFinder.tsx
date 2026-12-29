import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ArtworkPreview, ArtworkSuggestions } from '$lib/artwork';
import { newId, type Project } from '$lib/project';
import { filmAuthoredDurationUs } from '$lib/services/filmTimeline';
import type { WorkspaceFilm } from '$lib/types/workspaceComposition.types';
import { api } from './browser';
import { Icon } from './Icon';
import { displayTime } from './workspace';
import './artworkFinder.css';

interface FinderProps {
  project: Project;
  initialFilm?: string;
  action: string;
  choose: (path: string) => void;
}

export function ArtworkFinder(props: FinderProps) {
  const [open, setOpen] = useState(false);
  if (!api.desktop || !props.project.composition.films.some((f) => filmAuthoredDurationUs(f))) return null;
  return (
    <>
      <button className="artwork-find" onClick={() => setOpen(true)} aria-haspopup="dialog">
        <Icon name="guide" />
        Find more frames
        <Icon name="right" />
      </button>
      {open && createPortal(<FinderDialog {...props} close={() => setOpen(false)} />, document.body)}
    </>
  );
}

function FinderDialog({ project, initialFilm, action, choose, close }: FinderProps & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const films = project.composition.films.filter((f) => filmAuthoredDurationUs(f));
  const [id, setId] = useState(initialFilm);
  const film = films.find((f) => f.id === id) ?? films[0]!;
  const [saving, setSaving] = useState(false);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return (
    <dialog
      className="artwork-finder"
      ref={dialog}
      aria-labelledby="artwork-title"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <header>
        <h2 id="artwork-title">Find a frame</h2>
        <select aria-label="Film" value={film.id} disabled={saving} onChange={(e) => setId(e.target.value)}>
          {films.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>
        <button aria-label="Close frame finder" onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      <FrameBrowser
        key={film.id}
        project={project}
        film={film}
        saving={saving}
        setSaving={setSaving}
        action={action}
        choose={(path) => {
          choose(path);
          close();
        }}
      />
    </dialog>
  );
}

type Seek = { timeUs: number; step: 'seek' | 'previous' | 'next'; thumbnail?: ArtworkPreview };

function message(error: unknown) {
  const text = String(error).split('Error: ').at(-1)!;
  return /ffmpeg exited|ffprobe exited/.test(text)
    ? 'Could not read this image. Try a different frame or check the original in Content.'
    : text.split('\n')[0]!.slice(0, 180);
}

function FrameBrowser({
  project,
  film,
  saving,
  setSaving,
  action,
  choose,
}: FinderProps & {
  film: WorkspaceFilm;
  saving: boolean;
  setSaving: (value: boolean) => void;
}) {
  const duration = filmAuthoredDurationUs(film);
  const [scanId, setScanId] = useState<string | undefined>(newId);
  const [results, setResults] = useState<ArtworkSuggestions>();
  const [scanError, setScanError] = useState('');
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<ArtworkPreview>();
  const [cursor, setCursor] = useState(0);
  const [request, setRequest] = useState<Seek>({ timeUs: 0, step: 'seek' });
  const [busy, setBusy] = useState(true);
  const queued = useRef<Seek | undefined>(undefined);
  const touched = useRef(false);
  const saveId = useRef<string | undefined>(undefined);
  const picks = results?.picks ?? [];
  const cover = request.thumbnail?.source.kind === 'cover';

  function seek(timeUs: number, step: Seek['step'] = 'seek', thumbnail?: ArtworkPreview) {
    touched.current = true;
    setError('');
    setCursor(timeUs);
    const next = { timeUs, step, thumbnail };
    // Finish one decode while dragging, then jump straight to the latest
    // pointer position. A scene or cover click supersedes the drag immediately.
    if (busy && step === 'seek' && !thumbnail) {
      queued.current = next;
      return;
    }
    queued.current = undefined;
    setRequest(next);
    if (thumbnail) setPreview(thumbnail);
    setBusy(thumbnail?.source.kind !== 'cover');
  }

  useEffect(() => {
    if (!scanId) return;
    let active = true;
    api
      .discoverArtwork(scanId, project, film.id)
      .then((next) => {
        if (!active) return;
        setResults(next);
        const first = next.picks.find((item) => item.source.kind === 'frame');
        if (!touched.current && first?.source.kind === 'frame') seek(first.source.timeUs, 'seek', first);
      })
      .catch((e) => {
        if (active) setScanError(message(e));
      })
      .finally(() => {
        if (active) setScanId(undefined);
      });
    return () => {
      active = false;
      void api.cancelArtwork(scanId);
    };
  }, [project, film.id, scanId]);

  useEffect(() => {
    if (request.thumbnail?.source.kind === 'cover') return;
    const id = newId();
    let active = true;
    api
      .previewArtwork(id, project, film.id, request.timeUs, request.step)
      .then((next) => {
        if (!active || next.source.kind !== 'frame') return;
        setPreview(next);
        if (!queued.current) setCursor(next.source.timeUs);
      })
      .catch((e) => {
        if (!active || queued.current) return;
        setError(message(e));
        if (request.step === 'seek') setPreview(undefined);
      })
      .finally(() => {
        if (!active) return;
        if (queued.current) {
          setRequest(queued.current);
          queued.current = undefined;
        } else setBusy(false);
      });
    return () => {
      active = false;
      void api.cancelArtwork(id);
    };
  }, [project, film.id, request]);

  useLayoutEffect(
    () => () => {
      if (saveId.current) void api.cancelArtwork(saveId.current);
      saveId.current = undefined;
    },
    [],
  );

  async function save() {
    if (!preview || busy || saveId.current) return;
    const id = newId();
    saveId.current = id;
    touched.current = true;
    setSaving(true);
    setError('');
    try {
      const path = await api.saveArtwork(id, project, film.id, preview.source);
      if (saveId.current === id) choose(path);
    } catch (e) {
      if (saveId.current === id) setError(message(e));
    } finally {
      if (saveId.current === id) {
        saveId.current = undefined;
        setSaving(false);
      }
    }
  }

  const step = (direction: 'previous' | 'next') => {
    if (!saving && !busy && !cover && preview) seek(cursor, direction);
  };
  return (
    <>
      <div className="artwork-browser">
        <div className="artwork-viewer">
          <div className="artwork-screen" aria-busy={busy}>
            {preview && <img src={preview.url} alt={cover ? 'Embedded cover' : 'Selected film frame'} />}
            {busy && !preview && <span>Finding frame…</span>}
            {!busy && !preview && <span>Choose another point in the film</span>}
          </div>
          <div className="artwork-transport">
            <div className="artwork-track">
              {picks.map(
                ({ source }) =>
                  source.kind === 'frame' && (
                    <i key={source.timeUs} style={{ left: (source.timeUs / duration) * 100 + '%' }} />
                  ),
              )}
              <input
                type="range"
                aria-label="Scrub film"
                aria-valuetext={displayTime(cursor)}
                min={0}
                max={duration - 1}
                step={1}
                value={cursor}
                disabled={saving}
                onChange={(event) => seek(event.target.valueAsNumber)}
                onKeyDown={(event) => {
                  if (!['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
                  event.preventDefault();
                  if (cover) seek(cursor);
                  else step(event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? 'previous' : 'next');
                }}
              />
            </div>
            <div className="artwork-controls">
              <button
                aria-label="Previous frame"
                title="Previous frame"
                onClick={() => step('previous')}
                disabled={saving || busy || cover || !preview || cursor === 0}
              >
                <Icon name="prev" />
              </button>
              <button
                aria-label="Next frame"
                title="Next frame"
                onClick={() => step('next')}
                disabled={saving || busy || cover || !preview}
              >
                <Icon name="next" />
              </button>
              {cover ? (
                <button disabled={saving} onClick={() => seek(cursor)}>
                  Return to film
                </button>
              ) : (
                <Timecode cursor={cursor} duration={duration} seek={seek} disabled={saving} />
              )}
              <span className="data">/ {displayTime(duration)}</span>
            </div>
          </div>
        </div>
        <section className="artwork-scenes" aria-label="Suggested artwork">
          <div>
            <h3>Scene picks</h3>
            {scanId ? (
              <button onClick={() => setScanId(undefined)}>Stop scan</button>
            ) : (
              !picks.length && (
                <button
                  onClick={() => {
                    setScanError('');
                    setScanId(newId());
                  }}
                >
                  Scan again
                </button>
              )
            )}
          </div>
          {scanId ? (
            <div className="artwork-progress" role="status">
              <progress aria-label="Finding scenes" />
              <p>Looking for scenes and embedded covers. You can scrub while we look.</p>
            </div>
          ) : (
            <>
              {!picks.length && (
                <p role="status">
                  {scanError ||
                    (results?.skipped
                      ? 'Some footage was unavailable. Check the originals in Content.'
                      : results
                        ? 'No distinct scenes found. Scrub the film to choose a frame.'
                        : 'Scan stopped. You can still scrub the film.')}
                </p>
              )}
              <div className="artwork-grid">
                {picks.map((pick) => {
                  const source = pick.source;
                  const selected = preview?.source;
                  const active =
                    source.kind === 'frame'
                      ? selected?.kind === 'frame' && selected.timeUs === source.timeUs
                      : selected?.kind === 'cover' &&
                        selected.assetId === source.assetId &&
                        selected.stream === source.stream;
                  return (
                    <button
                      key={source.kind === 'frame' ? source.timeUs : source.assetId}
                      title={pick.original}
                      aria-pressed={!!active}
                      disabled={saving}
                      onClick={() => seek(source.kind === 'frame' ? source.timeUs : cursor, 'seek', pick)}
                    >
                      <img src={pick.url} alt="" />
                      <span>{source.kind === 'cover' ? 'Cover' : displayTime(source.timeUs)}</span>
                    </button>
                  );
                })}
              </div>
              {!!picks.length && !!results?.skipped && <p>Some footage could not be scanned.</p>}
            </>
          )}
        </section>
      </div>
      <footer>
        {error ? (
          <p role="alert">{error}</p>
        ) : (
          <div className="truncate">
            <strong>{cover ? 'Embedded cover' : 'Film frame'}</strong>
            {preview && <span title={preview.original}> · {preview.original}</span>}
            <p>{busy ? 'Finding frame…' : 'Saves a still in this project.'}</p>
          </div>
        )}
        <button className="primary" disabled={saving || busy || !preview} onClick={save}>
          <Icon name={saving ? 'save' : 'tick'} />
          {saving ? 'Saving still…' : action}
        </button>
      </footer>
    </>
  );
}

function Timecode({
  cursor,
  duration,
  seek,
  disabled,
}: {
  cursor: number;
  duration: number;
  seek: (timeUs: number) => void;
  disabled: boolean;
}) {
  const [draft, setDraft] = useState<string>();
  return (
    <input
      className="data"
      aria-label="Film time"
      title="Minutes:seconds or seconds"
      value={draft ?? displayTime(cursor)}
      disabled={disabled}
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setDraft(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
        if (event.key === 'Escape' && draft !== undefined) {
          event.preventDefault();
          setDraft(undefined);
        }
      }}
      onBlur={() => {
        const match = draft?.trim().match(/^(?:(\d+):)?(\d+(?:\.\d+)?)$/);
        setDraft(undefined);
        if (!match) return;
        const time = Math.round((Number(match[1] ?? 0) * 60 + Number(match[2])) * 1e6);
        if (Number.isSafeInteger(time)) seek(Math.min(duration - 1, time));
      }}
    />
  );
}
