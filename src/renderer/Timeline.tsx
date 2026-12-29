import { api } from './browser';
import { ScenePicker } from './ScenePicker';
import { ClockField } from './ClockField';
import { ThumbnailPicker } from './ThumbnailPicker';
import { Result } from 'effect';
import { useMemo, useRef, useState } from 'react';
import { chapterSchedule, dvdRate, frameAt, timeAt } from '$lib/dvd';
import { ids, setFilmThumbnail } from '$lib/project';
import * as editing from '$lib/services/filmCompositionEditing';
import { replaceIntervalChapters, resolveChapterInsertion } from '$lib/services/chapterAuthoring';
import { compileFilmSafely } from '$lib/services/filmCompositionReadModel';
import {
  projectChapter,
  projectFilmToSource,
  projectSourceToFilm,
} from '$lib/services/filmTimeline';
import { microseconds, type FilmChapter } from '$lib/types/filmComposition.types';
import { Player } from './Player';
import { displayTime, type StageProps } from './workspace';

export function Chapters({ project, film, edit, update, report, attempt, reviewChapter }: StageProps) {
  const rate = dvdRate(project.settings.format);
  const video = useRef<HTMLVideoElement>(null);
  const [time, setTime] = useState<number | null>(0);
  const [seek, setSeek] = useState({ at: 0, revision: 0 });
  const seekFilm = (at: number): void => {
    setTime(at);
    setSeek((last) => ({ at, revision: last.revision + 1 }));
  };
  const [interval, setInterval] = useState(60_000_000);
  const [generated, setGenerated] = useState<number[]>();
  const [drag, setDrag] = useState<{ id: string; at: number }>();
  const model = useMemo(() => {
    if (!film) return;
    const timeline = compileFilmSafely(film, project.composition.mediaAssets, rate);
    if (!timeline) return;
    const projections = film.chapters.map((chapter) => projectChapter(timeline, chapter));
    const checkpoint = Result.try({
      try: () => chapterSchedule(film, timeline, rate),
      catch: (error) => error instanceof Error ? error : new Error(String(error)),
    });
    return { timeline, projections, checkpoint };
  }, [film, project.composition.mediaAssets, rate]);
  if (!film || !model)
    return <p className="empty panel">Add a valid film in Content before placing chapters.</p>;
  const { timeline, projections, checkpoint } = model;
  const duration = timeline.authoredDurationUs;
  const anchor = (at: number) =>
    resolveChapterInsertion(timeline, microseconds(timeAt(Math.max(0, frameAt(at, rate)), rate)))
      ?.anchor;
  const change = (chapter: FilmChapter, at: number): void => {
    const target = anchor(at);
    if (target)
      edit((composition) => editing.updateChapter(composition, film.id, chapter.id, { anchor: target }));
  };
  // Monitor playback reports source time. Only explicit film seeks should drive the player back.
  const projected = projectFilmToSource(timeline, microseconds(Math.min(seek.at, duration - 1)));
  const filmTime = (sourceUs: number): number | null =>
    projected ? projectSourceToFilm(timeline, projected.clipId, microseconds(sourceUs))?.filmTimeUs ?? null : null;
  const insert = (): void => {
    const node = video.current;
    const at = node?.readyState ? filmTime(Math.round(node.currentTime * 1_000_000)) : time;
    if (at === null) {
      setTime(null);
      return;
    }
    const target = anchor(at);
    if (target)
      edit((composition) =>
        editing.addChapter(composition, film.id, target, `Chapter ${film.chapters.length + 2}`, ids),
      );
  };
  const source = project.composition.mediaAssets.find((asset) => asset.id === projected?.mediaAssetId);
  return (
    <div className="stage-stack chapters-workspace">
      <section className="panel">
        <div className="panel-bar">
          <h2>Chapters <span>{film.name}</span></h2>
          <span className="data">{displayTime(duration)}</span>
        </div>
        {source && projected && (
          <div className="monitor">
            <Player
              videoRef={video}
              path={source.linkedPath}
              audio={
                film.clips.find((clip) => clip.id === projected.clipId)?.selectedAudioStreamIndex ?? null
              }
              startUs={projected.sourceTimeUs}
              seekRevision={seek.revision}
              onTime={(sourceUs) => setTime(filmTime(sourceUs))}
              aspect={project.settings.aspect}
            />
          </div>
        )}
        <div className="inline">
          <ClockField
            label="Chapter position (s)"
            value={time}
            onChange={(value) => seekFilm(Math.min(value, duration))}
            step={rate.denominator / rate.numerator}
          />
          <button className="primary" onClick={insert} disabled={time === null}>
            Add chapter
          </button>
          {time === null && <span role="status">Choose a frame in retained footage.</span>}
        </div>
        <div className="chapter-strip" aria-label="Chapter timeline">
          {projections.flatMap((projection) =>
            projection.status === 'parked'
              ? []
              : [
                  <button
                    className="marker"
                    key={projection.chapter.id}
                    aria-label={`Move ${projection.chapter.label}`}
                    title={projection.chapter.label}
                    style={{
                      left: `${((drag?.id === projection.chapter.id ? drag.at : projection.filmTimeUs) / duration) * 100}%`,
                    }}
                    onPointerDown={(event) => {
                      event.currentTarget.setPointerCapture(event.pointerId);
                      setDrag({ id: projection.chapter.id, at: projection.filmTimeUs });
                    }}
                    onPointerMove={(event) => {
                      if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                      const rect = event.currentTarget.parentElement?.getBoundingClientRect();
                      if (rect)
                        setDrag({
                          id: projection.chapter.id,
                          at: Math.round(
                            Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) *
                              duration,
                          ),
                        });
                    }}
                    onPointerUp={() => {
                      if (drag?.id === projection.chapter.id && drag.at !== projection.filmTimeUs)
                        change(projection.chapter, drag.at);
                      setDrag(undefined);
                    }}
                    onPointerCancel={() => setDrag(undefined)}
                    onKeyDown={(event) => {
                      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
                      event.preventDefault();
                      change(
                        projection.chapter,
                        timeAt(
                          Math.max(
                            0,
                            frameAt(projection.filmTimeUs, rate) +
                              (event.key === 'ArrowLeft' ? -1 : 1) * (event.shiftKey ? 10 : 1),
                          ),
                          rate,
                        ),
                      );
                    }}
                    onClick={() => seekFilm(projection.filmTimeUs)}
                  >
                    ◆
                  </button>,
                ],
          )}
        </div>
        {checkpoint._tag === 'Failure' && (
          <p className="feedback warn" role="status">
            {checkpoint.failure.message}
          </p>
        )}
        </section>
      <section className="panel markers">
        <div className="panel-bar"><h2>Chapter list</h2></div>
        <table>
          <thead>
            <tr>
              <th>Marker</th>
              <th>Film position</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <input
                  aria-label="Start chapter label"
                  key={film.startChapterLabelOverride}
                  defaultValue={film.startChapterLabelOverride ?? 'Start'}
                  onBlur={(event) => {
                    const label = event.target.value.trim();
                    if (label === (film.startChapterLabelOverride ?? 'Start')) return;
                    update((value) => ({
                      ...value,
                      composition: {
                        ...value.composition,
                        films: value.composition.films.map((item) =>
                          item.id === film.id
                            ? { ...item, startChapterLabelOverride: label || null }
                            : item,
                        ),
                      },
                    }));
                  }}
                />
              </td>
              <td className="data">00:00.000</td>
              <td><ThumbnailPicker label="Start" project={project} film={film} attempt={attempt}
                path={film.startChapterThumbnailPath} initialUs={film.startChapterThumbnailTimeUs}
                onChoose={(path, time) => update((p) => setFilmThumbnail(p, film.id, path, time, 'start'))} /></td>
            </tr>
            {projections.map((projection) => (
              <tr key={projection.chapter.id}>
                <td>
                  <input
                    aria-label="Chapter label"
                    key={projection.chapter.label}
                    defaultValue={projection.chapter.label}
                    onBlur={(event) => {
                      if (event.target.value !== projection.chapter.label)
                        edit((composition) =>
                          editing.updateChapter(composition, film.id, projection.chapter.id, {
                            label: event.target.value,
                          }),
                        );
                    }}
                  />
                </td>
                <td className={projection.status === 'active' ? 'data' : 'warn'}>
                  {projection.status === 'active'
                    ? displayTime(projection.filmTimeUs)
                    : 'Parked · source removed'}
                </td>
                <td>
                  <div className="actions">
                    <ThumbnailPicker label={projection.chapter.label} project={project} film={film} attempt={attempt}
                      path={projection.chapter.thumbnailPath}
                      initialUs={projection.chapter.thumbnailTimeUs ?? (projection.status === 'active' ? projection.filmTimeUs : 0)}
                      onChoose={(path, time) => update((p) => setFilmThumbnail(p, film.id, path, time, projection.chapter.id))} />
                    {projection.status === 'active' && (
                      <button onClick={() => seekFilm(projection.filmTimeUs)}>Seek</button>
                    )}
                    {projection.status === 'parked' && projection.reason === 'removed_section' && (
                      <button onClick={() => reviewChapter(projection.chapter.id)}>Review cut in Trim</button>
                    )}
                    {projection.status === 'parked' && projection.nearestRetainedTarget && (
                      <button
                        onClick={() => {
                          const recovery = projection.nearestRetainedTarget;
                          if (recovery)
                            edit((composition) =>
                              editing.updateChapter(composition, film.id, projection.chapter.id, {
                                anchor: recovery.anchor,
                              }),
                            );
                        }}
                      >
                        Move to retained footage
                      </button>
                    )}
                    <button
                      onClick={() =>
                        edit((composition) =>
                          editing.removeChapter(composition, film.id, projection.chapter.id),
                        )
                      }
                    >
                      Remove
                    </button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="panel">
        <div className="panel-bar">
          <h2>Generate chapters</h2>
        </div>
        {api.desktop && <ScenePicker film={film} project={project} attempt={attempt} seek={seekFilm}
          apply={(times) => update((value) => {
            const composition = times.reduce((current, time, i) => {
              const target = anchor(time);
              if (!target) throw new Error('The film changed. Find scenes again.');
              return editing.addChapter(current, film.id, target, 'Chapter ' + (film.chapters.length + i + 2), ids).composition;
            }, value.composition);
            const next = composition.films.find((item) => item.id === film.id);
            if (!next) throw new Error('The film changed. Find scenes again.');
            chapterSchedule(next, timeline, rate);
            return { ...value, composition };
          })} />}
        <div className="inline">
          <ClockField
            label="Interval (s)"
            value={interval}
            onChange={(value) => {
              setInterval(value);
              setGenerated(undefined);
            }}
          />
          <button
            onClick={() => {
              if (interval < 500_000 || duration / interval >= 99) {
                report('Choose at least 0.5 seconds and fewer than 99 generated positions.');
                return;
              }
              setGenerated(
                Array.from(
                  { length: Math.floor((duration - 1) / interval) },
                  (_, index) => (index + 1) * interval,
                ),
              );
            }}
          >
            Preview generation
          </button>
          {generated && (
            <button
              onClick={() => {
                update((value) => {
                  const anchors = generated.flatMap((time) => anchor(time) ?? []);
                  const chapters = replaceIntervalChapters(film.chapters, anchors, ids.chapter);
                  const next = { ...film, chapters };
                  chapterSchedule(next, timeline, rate);
                  return {
                    ...value,
                    composition: {
                      ...value.composition,
                      films: value.composition.films.map((item) => (item.id === next.id ? next : item)),
                    },
                  };
                });
                setGenerated(undefined);
              }}
            >
              Apply generated markers
            </button>
          )}
        </div>
        {generated && (
          <p className="feedback data">
            {generated.length ? generated.map(displayTime).join(' · ') : 'No positions in this film.'}
          </p>
        )}
      </section>
    </div>
  );
}
