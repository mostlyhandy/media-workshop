import { useMemo, useState, type DragEvent, type ReactNode } from 'react';
import { dvdPreflight, dvdRate } from '$lib/dvd';
import { ids, type Project } from '$lib/project';
import * as editing from '$lib/services/filmCompositionEditing';
import { buildFilmCardViews } from '$lib/services/filmCompositionReadModel';
import type { WorkspaceFilm } from '$lib/types/workspaceComposition.types';
import { api } from './browser';
import { FilmPoster, usePoster } from './FilmPoster';
import { Icon } from './Icon';
import { Artwork } from './JewelCase';
import { dropPosition, runtime } from './organizer';
import type { StageProps } from './workspace';

export const filmDrag = 'application/x-media-workshop-film';

function Capacity({ project }: { project: Project }) {
  const plan = useMemo(() => {
    try {
      return dvdPreflight(project);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }, [project]);
  if (typeof plan === 'string') return <p className="film-capacity warn"><Icon name="warning" /> {plan}</p>;
  const size = plan.estimatedBytes < 100_000_000
    ? Math.ceil(plan.estimatedBytes / 1e6) + ' MB'
    : (plan.estimatedBytes / 1e9).toFixed(2) + ' GB';
  return (
    <div className="film-capacity">
      <div>
        <strong><Icon name="disc" /> {project.settings.capacity}</strong>
        <span>{size} of {plan.discBytes / 1e9} GB</span>
      </div>
      <meter aria-label="Estimated DVD space used" min={0} max={plan.discBytes} value={plan.estimatedBytes} />
      {plan.bitrate < project.settings.videoKbps * 1000 && <p className="warn">Video quality reduced to fit.</p>}
    </div>
  );
}

type Destination = { id: string; edge: string; index: number };
type Props = StageProps & { film: WorkspaceFilm; children: ReactNode; add: ReactNode };

export function FilmOrganizer(props: Props) {
  const { project, film, edit, update, selectFilm, children, add } = props;
  const cards = useMemo(() => buildFilmCardViews(project.composition, dvdRate(project.settings.format)),
    [project.composition, project.settings.format]);
  const [group, setGroup] = useState<string[]>();
  const [mark, setMark] = useState(false);
  const [dragging, setDragging] = useState<string>();
  const [over, setOver] = useState<Destination>();
  const [announcement, announce] = useState('');
  const poster = usePoster(project, film);
  const selected = cards.filter((card) => group?.includes(card.filmId)).map((card) => card.filmId);
  const many = cards.length > 1;
  const grouping = many && !!group;
  const toggle = (id: string) => setGroup((previous = []) =>
    previous.includes(id) ? previous.filter((item) => item !== id) : [...previous, id]);

  function combine() {
    edit((composition) => {
      const defaults = editing.proposeFilmCombination(composition, selected).defaultCandidateStreamIds;
      if (defaults.length > 1 && !confirm(
        'These films have different default subtitles. Keep the tracks and clear the default?',
      )) return { composition, summary: editing.emptyEditSummary() };
      const result = editing.combineFilms(composition, selected, {
        addJoinChapters: mark, defaultSubtitleStreamId: defaults.length > 1 ? null : undefined,
      }, ids);
      selectFilm?.(selected[0]!);
      setGroup(undefined);
      return result;
    });
  }

  function move(from: number, to: number) {
    const item = cards[from];
    if (!item || from === to || !cards[to]) return;
    edit((composition) => editing.reorderFilms(composition, from, to));
    selectFilm?.(item.filmId);
    announce(`${item.name} moved to position ${to + 1} of ${cards.length}.`);
  }

  function destination(event: DragEvent<HTMLButtonElement>, onto: number) {
    const from = cards.findIndex((item) => item.filmId === dragging);
    if (from < 0 || from === onto) return;
    const box = event.currentTarget.getBoundingClientRect();
    const id = cards[onto]!.filmId;
    if ((event.target as HTMLElement).closest('.film-group-target')) return { id, edge: 'group', index: onto };
    return { id, ...dropPosition(from, onto, (event.clientY - box.top) / box.height) };
  }

  function finishDrag() {
    setOver(undefined);
    setDragging(undefined);
  }

  const current = cards.findIndex((item) => item.filmId === film.id);
  return (
    <div className="film-organizer">
      <div className="film-order">
        <div className="panel-bar">
          <div>
            <h2>Playback order</h2>
            <p>{cards.length} {many ? 'films' : 'film'} · {runtime(editing.compositionAuthoredDurationUs(project.composition))}</p>
          </div>
          {add}
        </div>
        {many && <div className="film-order-tools">
          <span id="order-hint">{grouping ? 'Choose films to combine' : 'Drag to reorder or use Alt + ↑ ↓'}</span>
          <button className="film-quiet" onClick={() => setGroup(grouping ? undefined : [film.id])}>
            <Icon name={grouping ? 'close' : 'layers'} />{grouping ? 'Cancel' : 'Combine films'}
          </button>
        </div>}
        <span role="status" className="sr-only">{announcement}</span>
        <section className="film-strip" aria-label="Films in playback order">
          {cards.map((card, index) => {
            const { filmId: id, authoredDurationUs: duration } = card;
            const checked = grouping ? selected.includes(id) : id === film.id;
            const blocked = card.attention.level === 'blocked';
            const hovered = poster.hover?.id === id;
            const frame = hovered || (poster.changed && !poster.hover && film.id === id) ? poster.frame : undefined;
            const position = hovered ? poster.hover?.time : undefined;
            return (
              <button key={id} title={card.name} aria-label={card.name} aria-pressed={checked}
                aria-describedby={many ? 'order-hint' : undefined}
                aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown" draggable={many}
                data-dragging={dragging === id || undefined} data-drop={over?.id === id ? over.edge : undefined}
                onClick={() => grouping ? toggle(id) : selectFilm?.(id)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') setGroup(undefined);
                  if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
                  event.preventDefault();
                  move(index, index + (event.key === 'ArrowUp' ? -1 : 1));
                  const target = event.currentTarget;
                  requestAnimationFrame(() => {
                    target.focus({ preventScroll: true });
                    target.scrollIntoView({ block: 'nearest' });
                  });
                }}
                onDragStart={(event) => {
                  event.stopPropagation();
                  event.dataTransfer.setData(filmDrag, id);
                  event.dataTransfer.effectAllowed = 'move';
                  poster.setHover(undefined);
                  setDragging(id);
                }}
                onDragEnd={finishDrag}
                onDragOver={(event) => {
                  if (!dragging) return;
                  event.preventDefault();
                  event.stopPropagation();
                  event.dataTransfer.dropEffect = 'move';
                  setOver(destination(event, index));
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(undefined);
                }}
                onDrop={(event) => {
                  if (!dragging) return;
                  event.preventDefault();
                  event.stopPropagation();
                  const drop = destination(event, index);
                  if (drop?.edge === 'group') setGroup([...new Set([...(group ?? []), dragging, id])]);
                  else if (drop) move(cards.findIndex((item) => item.filmId === dragging), drop.index);
                  finishDrag();
                }}>
                <span className="film-index" aria-hidden="true">
                  {grouping && checked ? <Icon name="tick" /> : String(index + 1).padStart(2, '0')}
                </span>
                <span className="film-still"
                  onPointerMove={(event) => {
                    if (!api.desktop || poster.saving || dragging || event.buttons || !duration) return;
                    const rect = event.currentTarget.getBoundingClientRect();
                    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
                    poster.setHover({ id, time: Math.round((duration - 1) * ratio) });
                  }}
                  onPointerLeave={() => poster.setHover(undefined)}>
                  <Artwork project={project} film={card.film} />
                  {frame && <img src={frame.url} alt="" draggable={false} />}
                  {position !== undefined && <i style={{ left: position / duration * 100 + '%' }} />}
                  <time>{runtime(position ?? duration)}</time>
                </span>
                <span className="film-info">
                  <strong>{card.name}</strong>
                  {blocked ? <small className="warn">{card.attention.message}</small> : (
                    <small>
                      {card.clipCount} {card.clipCount === 1 ? 'clip' : 'clips'}
                      {card.hasEdits && ' · Trimmed'}
                      {!!card.subtitleStreamCount && <> · <Icon name="captions" /> {card.subtitleStreamCount}</>}
                    </small>
                  )}
                </span>
                {dragging && dragging !== id ? <span className="film-group-target">Group</span>
                  : many && <span className="film-grip" aria-hidden="true" />}
              </button>
            );
          })}
        </section>
        {grouping && <div className="film-combine">
          <p>{selected.length < 2 ? 'Select at least two films.' :
            `Join ${selected.length} films in playback order. The first keeps its name and menu links. Check other links in Menu.`}</p>
          <label><input type="checkbox" checked={mark} onChange={(e) => setMark(e.target.checked)} />
            Mark joins as chapters</label>
          <button className="primary" disabled={selected.length < 2} onClick={combine}>Combine selected films</button>
        </div>}
        <Capacity project={project} />
      </div>
      <section className="film-inspector" aria-label="Selected film">
        <div className="film-heading">
          <label title="Rename film">
            <input key={film.id + film.name} aria-label="Film name" defaultValue={film.name}
              onKeyDown={(event) => {
                if (event.key === 'Escape') event.currentTarget.value = film.name;
                if (event.key === 'Escape' || event.key === 'Enter') event.currentTarget.blur();
              }}
              onBlur={(event) => {
                const name = event.currentTarget.value.trim();
                event.currentTarget.value = name || film.name;
                if (name && name !== film.name) edit((composition) => editing.renameFilm(composition, film.id, name));
              }} />
            <Icon name="pencil" />
          </label>
          <button className="film-quiet" onClick={() => update((p) => ({ ...p, stage: 'Trim' }), false)}>
            <Icon name="trim" />Trim
          </button>
          {props.onExport && <button className="film-quiet" onClick={props.onExport}>
            <Icon name="extract" />Export
          </button>}
        </div>
        <FilmPoster {...props} poster={poster} />
        {children}
        <div className="film-footer">
          {many && <>
            <button className="film-quiet" aria-label="Move film up" title="Move film up" disabled={current <= 0}
              onClick={() => move(current, current - 1)}><Icon name="arrow" /></button>
            <button className="film-quiet" aria-label="Move film down" title="Move film down" disabled={current === cards.length - 1}
              onClick={() => move(current, current + 1)}><Icon name="arrow" /></button>
          </>}
          <button className="film-quiet" onClick={() => {
            if (confirm(`Remove "${film.name}" from the disc? The originals will stay in the project.`))
              edit((composition) => editing.removeFilm(composition, film.id));
          }}><Icon name="trash" />Remove film</button>
        </div>
      </section>
    </div>
  );
}
