import { useRef, useState } from 'react';
import { addOriginal, applySourceChecks, ids } from '$lib/project';
import * as editing from '$lib/services/filmCompositionEditing';
import { buildUnusedOriginalViews } from '$lib/services/filmCompositionReadModel';
import { clipAuthoredDurationUs, subtitleAssetId } from '$lib/services/filmTimeline';
import type { WorkspaceFilm, WorkspaceMediaAsset } from '$lib/types/workspaceComposition.types';
import type { SubtitleReview } from '$lib/bridge';
import { FilmOrganizer, filmDrag } from './FilmOrganizer';
import { Sleeve } from './JewelCase';
import { Icon } from './Icon';
import { api } from './browser';
import { runtime } from './organizer';
import { displayTime, type StageProps } from './workspace';
import './organizer.css';

type Original = WorkspaceMediaAsset;
type Prepare = (asset: Original, index?: number) => void;

function SubtitleSource({ asset, prepare }: { asset: Original; prepare: Prepare }) {
  const tracks = asset.subtitleSourceStreams.filter((track) => track.supportedText);
  return (
    <>
      <button className="film-quiet" onClick={() => prepare(asset)}><Icon name="add" />Add subtitle</button>
      {!!tracks.length && (
        <select aria-label={`Prepare embedded subtitle for ${asset.displayName}`} value=""
          onChange={(event) => prepare(asset, Number(event.target.value))}>
          <option value="" disabled>Prepare embedded subtitle</option>
          {tracks.map((track) => (
            <option key={track.id} value={track.index}>Track {track.index} · {track.language ?? track.codec}</option>
          ))}
        </select>
      )}
    </>
  );
}

export function Content(props: StageProps) {
  const { project, film, update, edit, attempt, report } = props;
  const [busy, setBusy] = useState(false);
  const [separate, setSeparate] = useState(true);
  const input = useRef<HTMLInputElement>(null);
  const assets = project.composition.mediaAssets;
  const importOriginals = (get: () => Promise<readonly (() => Promise<WorkspaceMediaAsset>)[]>): void =>
    attempt(async () => {
      setBusy(true);
      try {
        const errors: string[] = [];
        for (const read of await get()) {
          try {
            const asset = await read();
            update((value) => addOriginal(value, asset, separate));
          } catch (error) {
            errors.push(error instanceof Error ? error.message : String(error));
          }
        }
        if (errors.length) throw new Error(errors.join('\n'));
      } finally {
        setBusy(false);
      }
    });
  const fromFiles = (files: FileList | null): void => {
    const selected = Array.from(files ?? []);
    importOriginals(async () => selected.map((file) => () => api.dropMedia(file)));
  };
  const relink = (asset: WorkspaceMediaAsset): void =>
    attempt(async () => {
      const [path] = await api.pick('video');
      if (!path) return;
      const linked = await api.relink(asset, path);
      update((value) => applySourceChecks(value, [asset], [linked]));
    });
  const subtitle = (asset: WorkspaceMediaAsset, index?: number): void =>
    attempt(async () => {
      const source = index ?? (await api.pick('subtitle'))[0];
      if (source === undefined) return;
      const prepared = await api.prepareSubtitle(asset, source, project.id);
      update((value) => ({
        ...value,
        composition: {
          ...value.composition,
          mediaAssets: value.composition.mediaAssets.map((item) =>
            item.id === asset.id
              ? { ...item, subtitleAssets: [...item.subtitleAssets, prepared] }
              : item,
          ),
        },
      }));
    });
  const add = (
    <button className="primary" disabled={busy} onClick={() => api.desktop
      ? importOriginals(async () => (await api.pick('video')).map((path) => () => api.importMedia(path)))
      : input.current?.click()}>
      <Icon name="add" />{busy ? 'Importing…' : 'Add originals'}
    </button>
  );
  const importMode = (
    <label>
      <input type="checkbox" checked={separate} onChange={(event) => setSeparate(event.target.checked)} />
      Create separate films
    </label>
  );
  const unused = buildUnusedOriginalViews(project.composition);
  const missing = assets.filter((asset) => asset.availability !== 'available');
  const handleDrop = (event: React.DragEvent) => {
    if (event.dataTransfer.types.includes(filmDrag)) {
      event.preventDefault();
      event.stopPropagation();
    } else if (!api.desktop && event.dataTransfer.types.includes('Files')) {
      event.preventDefault();
      if (event.type === 'drop' && !busy) fromFiles(event.dataTransfer.files);
    }
  };
  return (
    <div className="organizer originals" onDragOver={handleDrop} onDrop={handleDrop}>
      <input hidden ref={input} type="file" multiple accept="video/*,.mkv,.mts,.avi,.vob"
        onChange={(event) => {
          fromFiles(event.target.files);
          event.target.value = '';
        }} />
      {film ? (
        <FilmOrganizer {...props} film={film} add={add}>
          <FilmDetails key={film.id} {...props} film={film} relink={relink} prepare={subtitle} />
        </FilmOrganizer>
      ) : (
        <div className="intro">
          <Sleeve />
          <div>
            <h2>{assets.length ? 'Choose your first film' : 'Add your videos'}</h2>
            <p>{assets.length ? 'Use an original below to start your playback order.' :
              'Drop videos here or choose the originals. You can trim and rearrange your films at any time.'}</p>
            <div className="panel-bar">{add}{importMode}</div>
          </div>
        </div>
      )}
      {!!assets.length && (
        <details className="organizer-sources" open={!film || !!missing.length || !!unused.length}>
          <summary>
            Originals <span>{assets.length}</span>
            {!!unused.length && <span> · {unused.length} unused</span>}
            {!!missing.length && <span className="warn"> · {missing.length} unavailable</span>}
          </summary>
          {film && <div className="inline">{importMode}<span className="muted">Applies when adding originals here.</span></div>}
          {assets.map((asset) => (
            <div className="organizer-original" key={asset.id}>
              <div title={asset.linkedPath}>
                <strong>{asset.displayName}</strong>
                {asset.availability !== 'available' && <span className="warn"> · {asset.availability}</span>}
                {unused.some((item) => item.assetId === asset.id) && <span> · Unused</span>}
                <p>{runtime(asset.sourceDurationUs)} · {asset.audioStreams.length} audio · {asset.subtitleAssets.length} subtitles</p>
              </div>
              <div className="actions">
                <button onClick={() => edit((composition) =>
                  editing.addFilmFromAsset(composition, asset, asset.displayName, ids))}>Use as film</button>
                {api.desktop && <>
                  {props.useMedia && <button className="film-quiet" onClick={() => props.useMedia?.(asset)}>Use in workshop</button>}
                  <button className="film-quiet" onClick={() => relink(asset)}>Relink</button>
                  <SubtitleSource asset={asset} prepare={subtitle} />
                </>}
              </div>
            </div>
          ))}
          {api.desktop && !!assets.length && (
            <div className="inline">
              <button
                onClick={() =>
                  attempt(async () => {
                    const checks = await api.checkSources(project);
                    update((value) => applySourceChecks(value, assets, checks), false);
                    report(
                      `${checks.filter((asset) => asset.availability === 'available').length} of ${checks.length} originals available.`,
                    );
                  })
                }
              >
                Check originals
              </button>
              <button
                onClick={() =>
                  attempt(async () => {
                    const [folder] = await api.pick('folder');
                    if (!folder) return;
                    const results = await api.relinkFolder(project, folder);
                    update((value) => applySourceChecks(value, assets, results));
                    const linked = results.filter((item, index) => item.linkedPath !== assets[index]?.linkedPath);
                    const unresolved = results.filter((item) => item.availability !== 'available');
                    report(`${linked.length} originals relinked. ${unresolved.length} still need attention.`);
                  })
                }
              >
                Relink folder
              </button>
            </div>
          )}
        </details>
      )}
    </div>
  );
}

type DetailsProps = StageProps & { film: WorkspaceFilm; relink: (asset: Original) => void; prepare: Prepare };

function FilmDetails({ film, project, edit, attempt, relink, prepare }: DetailsProps) {
  const { mediaAssets: assets } = project.composition;
  const [reviewed, setReviewed] = useState<{ project: StageProps['project']; data: SubtitleReview }>();
  const review = reviewed?.project === project ? reviewed.data : undefined;
  const originals = assets.filter((asset) => film.clips.some((clip) => clip.mediaAssetId === asset.id));
  const sound = originals.some((asset) => asset.audioStreams.length);
  const subtitles = originals.some((asset) => asset.subtitleAssets.length || asset.subtitleSourceStreams.length);
  const several = film.clips.length > 1;
  return (
    <>
      <details className="film-detail" open={originals.some((asset) => asset.availability !== 'available')}>
        <summary>{sound ? 'Clips & audio' : 'Clips'} <span>{film.clips.length}</span></summary>
        {film.clips.map((clip, index) => {
          const asset = originals.find((item) => item.id === clip.mediaAssetId);
          const reuse = (copy: boolean) => edit((composition) => editing.useOriginalInFilm(composition, {
            sourceFilmId: film.id, clipId: clip.id, targetFilmId: copy ? null : film.id,
            placement: copy ? 'current_ranges' : 'full_original', newFilmName: asset?.displayName,
          }, ids));
          return (
            <div className="film-clip" key={clip.id}>
              <div className="actions">
                <strong>{index + 1}. {asset?.displayName ?? 'Missing original'}</strong>
                <span className="muted">{runtime(clipAuthoredDurationUs(clip))} · {clip.segments.length} retained {clip.segments.length === 1 ? 'range' : 'ranges'}</span>
                {asset && asset.availability !== 'available' && (
                  <span className="warn">{asset.availability} {api.desktop && <button onClick={() => relink(asset)}>Relink</button>}</span>
                )}
              </div>
              <div className="actions">
                {asset?.audioStreams.length ? (
                  <label><Icon name="sound" />
                    <select aria-label={`Audio track for clip ${index + 1}`} value={clip.selectedAudioStreamIndex ?? ''}
                      onChange={(event) => {
                        const value = event.target.value;
                        edit((composition) => editing.setClipAudioStream(composition, film.id, clip.id, value ? Number(value) : null));
                      }}>
                      <option value="">Silent</option>
                      {asset.audioStreams.map((stream) => (
                        <option key={stream.index} value={stream.index}>
                          {stream.language ?? 'Track'} {stream.index} · {stream.channels} ch
                        </option>
                      ))}
                    </select>
                  </label>
                ) : <span className="muted">No audio</span>}
                {several && <>
                  <button className="film-quiet" aria-label={`Move clip ${index + 1} up`} disabled={!index}
                    onClick={() => edit((c) => editing.moveClip(c, film.id, clip.id, -1))}>↑</button>
                  <button className="film-quiet" aria-label={`Move clip ${index + 1} down`} disabled={index === film.clips.length - 1}
                    onClick={() => edit((c) => editing.moveClip(c, film.id, clip.id, 1))}>↓</button>
                </>}
                <button className="film-quiet" onClick={() => reuse(false)}>Reuse original</button>
                <button className="film-quiet" onClick={() => reuse(true)}><Icon name="copy" />Copy to film</button>
                {several && <button className="film-quiet" onClick={() => {
                  if (confirm('Remove this clip and its anchored markers from the film?'))
                    edit((composition) => editing.removeClip(composition, film.id, clip.id));
                }}>Remove</button>}
              </div>
            </div>
          );
        })}
        {several && <button onClick={() => edit((composition) =>
          editing.splitFilmIntoSeparateFilms(composition, film.id, [], ids))}>Separate clips into films</button>}
      </details>
      {(api.desktop || subtitles || !!film.subtitleStreams.length) && (
        <details className="film-detail">
          <summary>Subtitles <span>{film.subtitleStreams.length || 'Off'}</span></summary>
          {api.desktop && originals.map((asset) => (
            <div className="actions" key={asset.id}>
              {originals.length > 1 && <strong>{asset.displayName}</strong>}
              <SubtitleSource asset={asset} prepare={prepare} />
            </div>
          ))}
          <div className="actions">
            <button
              onClick={() =>
                edit((composition) =>
                  editing.addFilmSubtitleStream(
                    composition,
                    film.id,
                    { name: 'Subtitles', dvdLanguage: 'en', role: 'subtitles' },
                    ids,
                  ),
                )
              }
            >
              Add subtitle stream
            </button>
          </div>
          {!film.subtitleStreams.length && (
            <p className="empty">
              Add a stream, then assign a subtitle source to each clip that needs one.
            </p>
          )}
          {film.subtitleStreams.map((stream) => (
            <div className="inspector-row" key={stream.id}>
              <div className="actions">
                <label>
                  Name{' '}
                  <input
                    aria-label="Subtitle stream name"
                    key={stream.name}
                    defaultValue={stream.name}
                    onBlur={(event) =>
                      edit((composition) =>
                        editing.updateFilmSubtitleStream(composition, film.id, stream.id, {
                          name: event.target.value,
                        }),
                      )
                    }
                  />
                </label>
                <label>
                  Language{' '}
                  <select
                    value={stream.dvdLanguage}
                    onChange={(event) =>
                      edit((composition) =>
                        editing.updateFilmSubtitleStream(composition, film.id, stream.id, {
                          dvdLanguage: event.target.value,
                        }),
                      )
                    }
                  >
                    {[
                      ...new Set([
                        stream.dvdLanguage,
                        'en',
                        'es',
                        'fr',
                        'de',
                        'it',
                        'pt',
                        'ja',
                        'zh',
                        'ko',
                        'und',
                      ]),
                    ].map((language) => (
                      <option key={language}>{language}</option>
                    ))}
                  </select>
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={stream.isEnabled}
                    onChange={(event) =>
                      edit((composition) =>
                        editing.setSubtitleStreamEnabled(
                          composition,
                          film.id,
                          stream.id,
                          event.target.checked,
                        ),
                      )
                    }
                  />{' '}
                  Enabled
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={stream.isDefault}
                    disabled={!stream.isEnabled}
                    onChange={(event) =>
                      edit((composition) =>
                        editing.setDefaultSubtitleStream(
                          composition,
                          film.id,
                          event.target.checked ? stream.id : null,
                        ),
                      )
                    }
                  />{' '}
                  Default
                </label>
                <button
                  disabled={!api.desktop || !stream.contributions.length}
                  onClick={() =>
                    attempt(async () => setReviewed({ project, data: await api.subtitles(project, film.id, stream.id) }))
                  }
                >
                  Review cues
                </button>
                <button
                  onClick={() =>
                    edit((composition) =>
                      editing.removeFilmSubtitleStream(composition, film.id, stream.id),
                    )
                  }
                >
                  Remove stream
                </button>
              </div>
              {film.clips.map((clip, index) => (
                <label className="block" key={clip.id}>
                  Clip {index + 1}{' '}
                  <select
                    value={
                      stream.contributions.find((item) => item.clipId === clip.id)?.subtitleAssetId ?? ''
                    }
                    onChange={(event) => {
                      const selected = event.target.value;
                      edit((composition) =>
                        editing.setSubtitleContribution(
                          composition,
                          film.id,
                          stream.id,
                          clip.id,
                          selected ? subtitleAssetId(selected) : null,
                        ),
                      );
                    }}
                  >
                    <option value="">No contribution</option>
                    {assets
                      .find((asset) => asset.id === clip.mediaAssetId)
                      ?.subtitleAssets.map((asset, index) => (
                        <option key={asset.id} value={asset.id}>
                          {asset.language} ·{' '}
                          {asset.provenance.kind === 'external' ? 'External' : 'Embedded'} {index + 1}
                        </option>
                      ))}
                  </select>
                </label>
              ))}
            </div>
          ))}
          {review && (
            <div className="inspector-row">
              <h3>Projected cues</h3>
              <p className="muted">
                {review.cues.length} retained · {review.impact.removed} removed · {review.impact.clipped}{' '}
                clipped · {review.impact.split} split · {review.impact.shifted} shifted ·{' '}
                {review.impact.overlaps} overlaps · {review.impact.parseFailures} parse errors
              </p>
              <ol className="cue-list">
                {review.cues.map((cue, index) => (
                  <li key={index}>
                    <code>
                      {displayTime(cue.startUs)}–{displayTime(cue.endUs)}
                    </code>{' '}
                    {cue.text}
                  </li>
                ))}
              </ol>
            </div>
          )}
        </details>
      )}
    </>
  );
}
