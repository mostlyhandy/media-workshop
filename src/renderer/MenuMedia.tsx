import { useState } from 'react';
import type { MenuFilmTarget, MenuMediaSource } from '$lib/types/menu.types';
import type { Project } from '$lib/project';
import type { MenuBackground as Background, MenuVideoClip } from '$lib/types/menu.types';
import { api } from './browser';
import { FilmArt } from './MenuCanvas';
import { Icon } from './Icon';
import { ArtworkFinder } from './ArtworkFinder';

export function ClipFields({
  label,
  clip,
  onChange,
}: {
  label: string;
  clip: MenuVideoClip;
  onChange: (clip?: MenuVideoClip) => void;
}) {
  return (
    <fieldset>
      <legend>{label}</legend>
      <div className="actions">
        <span className="data truncate" title={clip.path}>
          {clip.path.split(/[/\\]/).at(-1)}
        </span>
        <label>
          In (s){' '}
          <input
            type="number"
            min="0"
            step=".1"
            value={clip.sourceInUs / 1_000_000}
            onChange={(event) =>
              onChange({ ...clip, sourceInUs: Math.round(Number(event.target.value) * 1_000_000) })
            }
          />
        </label>
        <label>
          Out (s){' '}
          <input
            type="number"
            min=".1"
            step=".1"
            value={clip.sourceOutUs / 1_000_000}
            onChange={(event) =>
              onChange({ ...clip, sourceOutUs: Math.round(Number(event.target.value) * 1_000_000) })
            }
          />
        </label>
        <button onClick={() => onChange(undefined)}>Remove {label.toLowerCase()}</button>
      </div>
    </fieldset>
  );
}

export function MenuBackground({
  project,
  bg,
  change,
  image,
  video,
}: {
  project: Project;
  bg: Background;
  change: (patch: Partial<Background>) => void;
  image: (use: (path: string) => void) => void;
  video: (use: (clip: MenuVideoClip) => void) => void;
}) {
  const source = bg.imagePath ?? bg.video?.path;
  const zoom = bg.zoom ?? 1;
  const hasMedia = !!(source || bg.filmId);
  return (
    <>
      {project.composition.films.length > 0 && (
        <section>
          <h3>From your films</h3>
          <ArtworkFinder
            project={project}
            initialFilm={bg.filmId}
            action="Use as background"
            choose={(imagePath) => change({ imagePath, filmId: undefined, video: undefined })}
          />
          <FilmFrames
            project={project}
            selected={bg.filmId}
            choose={(filmId) => change({ filmId, imagePath: undefined, video: undefined })}
          />
        </section>
      )}
      {api.desktop && (
        <div className="media-import">
          <button
            onClick={() => image((imagePath) => change({ imagePath, filmId: undefined, video: undefined }))}
          >
            <Icon name="picture" />
            Use photo
          </button>
          <button
            onClick={() => video((video) => change({ video, filmId: undefined, imagePath: undefined }))}
          >
            <Icon name="video" />
            Use video
          </button>
        </div>
      )}
      {bg.imagePath && (
        <p className="truncate" title={bg.imagePath}>
          {bg.imagePath.split(/[/\\]/).at(-1)}
        </p>
      )}
      {bg.video && (
        <ClipFields label="Background clip" clip={bg.video} onChange={(video) => change({ video })} />
      )}
      <section>
        <h3>
          {hasMedia ? 'Framing' : 'Color'}
          <button
            className="subtle"
            onClick={() => change(hasMedia ? { zoom: 1, pan: 0.5, shade: 0 } : { shade: 0 })}
          >
            Reset
          </button>
        </h3>
        <div className="actions">
          {hasMedia && (
            <label>
              Zoom
              <input
                type="range"
                min="1"
                max="3"
                step=".05"
                value={zoom}
                onChange={(e) => change({ zoom: Number(e.target.value) })}
              />
              <span>{Math.round(zoom * 100)}%</span>
            </label>
          )}
          {hasMedia && zoom > 1 && (
            <label>
              Position
              <input
                type="range"
                min="0"
                max="1"
                step=".01"
                value={bg.pan ?? 0.5}
                onChange={(e) => change({ pan: Number(e.target.value) })}
              />
              <span>{Math.round((bg.pan ?? 0.5) * 100)}%</span>
            </label>
          )}
          <label>
            Darken
            <input
              type="range"
              min="0"
              max=".95"
              step=".01"
              value={bg.shade ?? 0}
              onChange={(e) => change({ shade: Number(e.target.value) })}
            />
            <span>{Math.round((bg.shade ?? 0) * 100)}%</span>
          </label>
          <label>
            Base color
            <input type="color" value={bg.color} onChange={(e) => change({ color: e.target.value })} />
            <span>{bg.color}</span>
          </label>
          {(bg.imagePath || bg.filmId) && (
            <button onClick={() => change({ imagePath: undefined, filmId: undefined })}>Remove still</button>
          )}
        </div>
      </section>
    </>
  );
}

function FilmFrames({
  project,
  selected,
  choose,
  poster,
  available,
}: {
  project: Project;
  selected?: string;
  choose: (id: string) => void;
  poster?: boolean;
  available?: ReadonlyMap<string, MenuFilmTarget>;
}) {
  return (
    <div className="frame-tray">
      {project.composition.films.map((film) => {
        if (available && !available.has(film.id)) return null;
        const active = selected === film.id;
        return (
          <button
            key={film.id}
            title={film.name}
            aria-pressed={available ? undefined : active}
            onClick={() => choose(film.id)}
          >
            <span className="frame-image">
              <FilmArt
                project={project}
                source={
                  poster
                    ? { type: 'film_poster', filmId: film.id }
                    : { type: 'chapter_still', chapterId: 'start', filmId: film.id }
                }
                playing={false}
              />
              {(active || available) && (
                <span className="chosen-mark">
                  <Icon name={active ? 'tick' : 'add'} />
                </span>
              )}
            </span>
            <strong className="truncate">{film.name}</strong>
          </button>
        );
      })}
    </div>
  );
}

export function MenuArtwork({
  project,
  films,
  insert,
  insertStill,
  image,
  shape,
}: {
  project: Project;
  films: readonly MenuFilmTarget[];
  insert: (source: MenuMediaSource) => void;
  insertStill?: (imagePath: string) => void;
  image: () => void;
  shape: () => void;
}) {
  const [kind, setKind] = useState<'Still' | 'Clip' | 'Poster'>('Still');
  const available = new Map(
    films.filter((f) => (kind === 'Poster' ? f.hasPosterFrame : f.authoredDurationUs)).map((f) => [f.id, f]),
  );
  return (
    <>
      <div className="media-import">
        {api.desktop && (
          <button onClick={image}>
            <Icon name="picture" />
            Import image
          </button>
        )}
        <button onClick={shape}>
          <Icon name="guide" />
          Add shape
        </button>
      </div>
      {films.length > 0 && (
        <section>
          <h3>From your films</h3>
          <div className="collections">
            {(['Still', 'Clip', 'Poster'] as const).map((mode) => (
              <button key={mode} aria-pressed={kind === mode} onClick={() => setKind(mode)}>
                {mode}
              </button>
            ))}
          </div>
          <p className="art-hint">
            {!available.size
              ? kind === 'Poster'
                ? 'In Trim, select a frame and choose “Use as film poster”.'
                : 'Add a playable film in Content first.'
              : kind === 'Clip'
                ? 'Choose a film, then set the start and length of its loop.'
                : kind === 'Poster'
                  ? 'Choose a poster to place on the page.'
                  : 'Choose an opening frame to place on the page.'}
          </p>
          {kind === 'Still' && insertStill && (
            <ArtworkFinder project={project} action="Add image layer" choose={insertStill} />
          )}
          <FilmFrames
            project={project}
            poster={kind === 'Poster'}
            available={available}
            choose={(filmId) => {
              const film = available.get(filmId);
              if (!film) return;
              if (kind === 'Still') insert({ type: 'chapter_still', filmId, chapterId: 'start' });
              else if (kind === 'Poster') insert({ type: 'film_poster', filmId });
              else
                insert({
                  type: 'film_motion',
                  filmId,
                  sourceInUs: 0,
                  sourceOutUs: Math.min(film.authoredDurationUs, 5_000_000),
                });
            }}
          />
        </section>
      )}
    </>
  );
}
