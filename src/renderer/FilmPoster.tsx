import { useEffect, useMemo, useState } from 'react';
import { dvdRate } from '$lib/dvd';
import { ids, newId, type Project } from '$lib/project';
import { splitFilmAtFilmTime } from '$lib/services/filmCompositionEditing';
import { filmAuthoredDurationUs } from '$lib/services/filmTimeline';
import { MINIMUM_PIECE_US } from '$lib/services/trimEdgeDrag';
import { buildTrimFilmView } from '$lib/services/trimReadModel';
import { sampleAt } from '$lib/services/trimPlayback';
import { microseconds } from '$lib/types/filmComposition.types';
import type { WorkspaceFilm } from '$lib/types/workspaceComposition.types';
import { api } from './browser';
import { Icon } from './Icon';
import { Artwork } from './JewelCase';
import { useMedia } from './Player';
import { applyPoster, posterTime, runtime } from './organizer';
import type { StageProps } from './workspace';

type Seek = { id: string; time: number };
type Still = Seek & { project: Project; url: string; decoded: number };

// The bridge has one preview decoder. Finish the current frame, then jump directly
// to the latest pointer position. Leaving Content cancels any outstanding decode.
function useFrame(project: Project, seek?: Seek) {
  const [frame, setFrame] = useState<Still>();
  const [failed, setFailed] = useState<Seek>();
  const [request, setRequest] = useState<Seek>();
  const finished = failed === request || (frame?.project === project && frame.id === request?.id && frame.time === request.time);
  useEffect(() => {
    if (seek?.id !== request?.id || (finished && seek?.time !== request?.time)) setRequest(seek);
  }, [seek?.time, seek?.id, request, finished]);
  useEffect(() => {
    if (!request) return;
    let active = true;
    const id = newId();
    setFailed(undefined);
    void api.previewArtwork(id, project, request.id, request.time, 'seek').then(
      ({ url, source }) => {
        if (!active) return;
        if (source.kind === 'frame') setFrame({ ...request, url, decoded: source.timeUs, project });
        else setFailed(request);
      },
      () => { if (active) setFailed(request); },
    );
    return () => {
      active = false;
      void api.cancelArtwork(id).catch(() => {});
    };
  }, [project, request]);
  return {
    frame: frame?.project === project && frame.id === seek?.id ? frame : undefined,
    error: failed && failed.id === seek?.id && failed.time === seek.time,
  };
}

export function usePoster(project: Project, film: WorkspaceFilm) {
  const [hover, setHover] = useState<Seek>();
  const [input, setInput] = useState<{ film: WorkspaceFilm; seconds: string }>();
  const [saving, setSaving] = useState(false);
  const duration = filmAuthoredDurationUs(film);
  const changed = input?.film === film;
  const initial = useMemo(() => posterTime(project, film), [project, film]);
  const seconds = changed ? input.seconds : String(initial / 1_000_000);
  const time = Math.round(Number(seconds) * 1_000_000);
  const valid = !!seconds && Number.isSafeInteger(time) && time >= 0 && time < duration;
  const seek = changed && valid ? { id: film.id, time } : undefined;
  const { frame, error } = useFrame(project, saving || !api.desktop ? undefined : hover ?? seek);
  return {
    seconds, duration, time, valid, changed, saving, setSaving,
    scrub: (seconds: string) => setInput({ film, seconds }),
    reset: () => setInput(undefined),
    hover, setHover, frame, error,
  };
}

type PosterProps = Pick<StageProps, 'project' | 'update' | 'attempt' | 'edit' | 'report'> & {
  film: WorkspaceFilm;
  poster: ReturnType<typeof usePoster>;
};

export function FilmPoster({ project, film, poster, update, attempt, edit, report }: PosterProps) {
  const { time, duration, changed, seconds, valid, scrub, saving, setSaving } = poster;
  const { url, error } = useMedia(api.desktop ? film.thumbnailPath ?? undefined : undefined);
  const frame = !poster.hover && changed && valid ? poster.frame : undefined;
  const busy = changed && valid && frame?.time !== time;
  function split() {
    if (!frame) return;
    const point = microseconds(frame.decoded);
    const rate = dvdRate(project.settings.format);
    const piece = sampleAt(buildTrimFilmView(film, project.composition, rate), point)?.block;
    if (!piece || !point || (point !== piece.filmStartUs &&
      Math.min(point - piece.filmStartUs, piece.filmEndUs - point) < MINIMUM_PIECE_US))
      return report('Choose a frame at least 0.2 seconds from each edge or the start of another clip.');
    if (confirm('Split into two films here? The first keeps existing menu links. Check chapter targets and add the second film in Menu.'))
      edit((composition) => splitFilmAtFilmTime(composition, film.id, point, [], rate, ids));
  }
  const save = () => attempt(async () => {
    setSaving(true);
    try {
      const source = frame ? { kind: 'frame' as const, timeUs: frame.decoded }
        : (await api.previewArtwork(newId(), project, film.id, time, 'seek')).source;
      if (source.kind !== 'frame') throw new Error('Choose a frame from this film.');
      const path = await api.saveArtwork(newId(), project, film.id, source);
      update((current) => applyPoster(current, project, film, path, time, source.timeUs));
      poster.reset();
    } finally {
      setSaving(false);
    }
  });
  const problem = !valid ? 'Choose a time within this film.'
    : poster.error && !poster.hover ? 'Cannot preview this frame. Try another point or check the original.'
      : !changed && error ? 'Poster unavailable. Choose another frame.' : '';
  return (
    <div className="film-poster">
      <div className="poster-screen">
        {frame ? <img draggable={false} src={frame.url} alt="Poster preview" />
          : url ? <img draggable={false} src={url} alt="Film thumbnail" />
          : <Artwork project={project} film={film} large />}
        {api.desktop && (
          <input type="range" min={0} max={Math.max(0, duration - 1)} step="any" value={valid ? time : 0}
            aria-label="Scrub film" aria-valuetext={runtime(valid ? time : 0)} disabled={!duration || saving}
            onChange={(e) => scrub(String(Number(e.target.value) / 1_000_000))} />
        )}
        <span className="poster-clock">{busy && !problem && !poster.hover ? 'Seeking… ' : ''}{valid ? runtime(time) : '—'} / {runtime(duration)}</span>
      </div>
      {api.desktop && (
        <>
          <div className="poster-controls">
            <label title="Frame in seconds">
              <input aria-label="Film frame (s)" type="number" min="0" step="0.001" value={seconds}
                disabled={saving} onChange={(e) => scrub(e.target.value)} /> s
            </label>
            {changed && <button type="button" className="film-quiet" aria-label="Restore poster" title="Restore poster"
              disabled={saving} onClick={poster.reset}><Icon name="undo" /></button>}
            {changed && <button className="film-quiet" title="Split film at this frame"
              disabled={saving || busy || !frame?.decoded || !!poster.error} onClick={split}>Split here</button>}
            <button aria-label="Set film thumbnail" disabled={saving || !valid || busy || !!poster.error} onClick={save}>
              <Icon name="picture" />{saving ? 'Saving…' : 'Set poster'}
            </button>
          </div>
          {problem && <p className="warn" role="status">{problem}</p>}
        </>
      )}
    </div>
  );
}
