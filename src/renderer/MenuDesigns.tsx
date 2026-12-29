import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { auditionMenu, captureDesign, montageShots, surpriseLook, type Audition } from '$lib/creativeMenu';
import { joins } from '$lib/menuSequence';
import { composeLook } from '$lib/menuStudio';
import { documentFromConfig } from '$lib/services/menuExperienceDocument';
import { cinemaLooks, designCollections, originalLooks, type MenuLook } from '$lib/types/menuContract';
import type { MenuPageState } from '$lib/types/menu.types';
import type { StageProps } from './workspace';
import { Icon } from './Icon';
import { MenuCanvas } from './MenuCanvas';
import { pageClock, useTime, type PageClock } from './MotionPlayback';
import { PersonalDesigns } from './PersonalDesigns';
import './menu-designs.css';

interface DesignProps extends Pick<StageProps, 'project' | 'film'> {
  page: MenuPageState;
  apply: (look: MenuLook) => void;
  pause: () => void;
  commit: (options: Audition) => void;
  blank: () => void;
  children?: ReactNode;
}

const library = { Original: originalLooks, Cinema: cinemaLooks, ...designCollections };
type Collection = keyof typeof library;
const names = Object.keys(designCollections) as (keyof typeof designCollections)[];

function collectionFor(look?: MenuLook): Collection {
  return (
    (Object.keys(library) as Collection[]).find((name) => library[name].some((item) => item === look)) ??
    'Original'
  );
}

function Gallery({ page, project, film, apply, current }: Pick<DesignProps, 'page' | 'project' | 'film' | 'apply'> & {
  current?: MenuLook;
}) {
  const [browse, select] = useState<Collection>();
  const collection = browse ?? collectionFor(current);
  const featured = collection !== 'Cinema' && collection !== 'Original';
  const step = (direction: number) => {
    if (featured) select(names[(names.indexOf(collection) + names.length + direction) % names.length]);
  };
  return (
    <>
      <div className="collections" role="group" aria-label="Design library">
        {(['Original', 'Cinema'] as const).map((name) => (
          <button
            key={name}
            aria-label={name + ' designs'}
            aria-pressed={collection === name}
            onClick={() => select(name)}
          >
            {name}
          </button>
        ))}
        <div className="collection-picker" data-active={featured}>
          Collections <Icon name="arrow" />
          <select
            aria-label="Design collection"
            value={featured ? collection : ''}
            onChange={(event) => select(event.target.value as Collection)}
          >
            <option value="" disabled>
              Browse collections
            </option>
            {names.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </div>
      </div>
      {featured && (
        <div className="collection-name">
          <button className="icon-key" aria-label="Previous collection" onClick={() => step(-1)}>
            <Icon name="right" />
          </button>
          <strong aria-live="polite">{collection}</strong>
          <button className="icon-key" aria-label="Next collection" onClick={() => step(1)}>
            <Icon name="right" />
          </button>
        </div>
      )}
      <div className="look-book" data-featured={featured}>
        {library[collection].map((look) => {
          const preview = composeLook(page, look, film?.id);
          const palette = new Set([
            preview.background.accent,
            preview.titleConfig.color,
            preview.elements.find((item) => item.slot === 'button')?.style.backgroundColor,
          ]);
          return (
            <button key={look} aria-pressed={current === look} aria-label={look} onClick={() => apply(look)}>
              <MenuCanvas mini page={preview} project={project} aspect={project.settings.aspect} />
              <strong>
                {look}
                {current === look && <Icon name="tick" />}
                {featured && (
                  <span className="design-swatches" aria-hidden="true">
                    {[...palette].map((ink) => ink && <i key={ink} style={{ backgroundColor: ink }} />)}
                  </span>
                )}
              </strong>
            </button>
          );
        })}
      </div>
    </>
  );
}

type Start = 'current' | 'surprise' | 'personal';
function Surprise({ run }: { run: () => void }) {
  return (
    <button className="surprise" onClick={run}>
      <svg className="glyph" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M10 3Q11 12 19 13Q11 14 10 23Q9 14 1 13Q9 12 10 3M19 0Q19.5 5 24 6Q19.5 7 19 12Q18.5 7 14 6Q18.5 5 19 0"/>
      </svg>
      Surprise me
    </button>
  );
}

export function MenuDesigns({ page, project, film, apply, blank, children, pause, commit }: DesignProps) {
  const [start, setStart] = useState<Start>();
  const open = (mode: Start) => {
    pause();
    setStart(mode);
  };
  const current = page.background.look;
  return (
    <div className="menu-designs">
      <div className="audition-tools">
        <button onClick={() => open('current')} aria-haspopup="dialog" title="Try designs on your footage">
          <Icon name="motion" />Audition
        </button>
        <Surprise run={() => open('surprise')} />
        <button className="icon-key" onClick={() => open('personal')} aria-haspopup="dialog"
          title="Save and reuse designs" aria-label="My designs">
          <Icon name="save" />
        </button>
      </div>
      <Gallery key={current} page={page} project={project} film={film} current={current} apply={apply} />
      <div className="design-actions">
        <button onClick={blank} title="Remove the design and keep this page’s text, buttons and media">
          <span className="blank-sheet" aria-hidden="true" />
          Blank
        </button>
        {current && (
          <button className="subtle" aria-label={`Reset ${current} design`} onClick={() => apply(current)}>
            <Icon name="undo" />
            Reset {current}
          </button>
        )}
      </div>
      <button className="personal-open" onClick={() => open('personal')} aria-haspopup="dialog">
        <Icon name="save" /> Save or reuse a design <Icon name="right" />
      </button>
      {children}
      {start && (
        <DesignAudition page={page} project={project} film={film} start={start} close={() => setStart(undefined)}
          commit={(options) => {
            commit(options);
            setStart(undefined);
          }} />
      )}
    </div>
  );
}

function Playhead({ clock, duration, pause }: { clock: PageClock; duration: number; pause: () => void }) {
  const time = useTime(clock);
  return (
    <>
      <input type="range" min="0" max="1" step="0.001" aria-label="Audition playhead"
        value={time} onChange={(event) => {
          pause();
          clock.seek(Number(event.target.value));
        }} />
      <span>{(time * duration / 1e6).toFixed(1)} s</span>
    </>
  );
}

const styleOptions = ['colors', 'typography', 'layout'] as const;
type AuditionProps = Pick<DesignProps, 'page' | 'project' | 'film' | 'commit'> & {
  start: Start;
  close: () => void;
};

function DesignAudition({ page, project, film, start, close, commit }: AuditionProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const document = useMemo(() => documentFromConfig(project.menu), [project.menu]);
  const clips = useMemo(() => montageShots(project, page.durationUs), [project, page.durationUs]);
  const defaults: Audition = {
    allPages: false, colors: true, typography: true, layout: true,
    motion: start === 'current' && clips.length && !page.background.sequence?.shots?.length &&
      !page.background.imagePath && !page.background.video ? 'montage' : 'keep',
  };
  const lookDesign = (look: MenuLook) => captureDesign(composeLook(page, look, film?.id), look);
  function surprise(current: Audition): Audition {
    const look = surpriseLook(current.design?.background.look ?? page.background.look);
    return {
      ...current, design: lookDesign(look),
      motion: clips.length && !page.background.sequence?.shots?.length ? 'montage' : 'keep',
      position: Math.random(), join: joins[Math.floor(Math.random() * joins.length)],
    };
  }
  const [options, setOptions] = useState(() => start === 'surprise' ? surprise(defaults) : defaults);
  const [personal, showPersonal] = useState(start === 'personal');
  const [original, compare] = useState(false);
  const [pageId, selectPage] = useState(page.id);
  const [playing, play] = useState(true);
  const candidate = useMemo(() => auditionMenu(project, document, page.id, options), [project, document, page.id, options]);
  const active = candidate.pages.find((item) => item.id === page.id)!;
  const shown = options.allPages ? (candidate.pages.find((item) => item.id === pageId) ?? active) : active;
  const before = document.pages.find((item) => item.id === shown.id)!;
  const preview = original ? before : shown;
  const clock = useMemo(() => pageClock(), [shown.id]);
  const change = (patch: Partial<Audition>) => {
    setOptions({ ...options, ...patch });
    compare(false);
  };
  const choose = (next: Audition) => {
    setOptions(next);
    compare(false);
    clock.seek(0);
    play(true);
  };
  const { design, motion } = options;
  const name = design?.name ?? page.background.look ?? 'Current design';
  const montage = motion === 'montage' || (motion === 'saved' && design?.montage);
  const count = active.background.sequence?.shots?.length ?? 0;
  return (
    <dialog ref={dialog} className="design-audition" aria-label="Design audition"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}>
      <header>
        <h2>Audition</h2>
        <span className="truncate" aria-live="polite">{original ? 'Original' : name}</span>
        <Surprise run={() => {
          choose(surprise(options));
          showPersonal(false);
        }} />
      </header>
      <div className="audition-stage">
        <div className="studio-canvas">
          <div className="under-art">
            <div className="page-pick">
              {options.allPages ? (
                <select aria-label="Audition page" value={shown.id} onChange={(e) => selectPage(e.target.value)}>
                  {document.pages.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              ) : <strong className="truncate">{page.name}</strong>}
            </div>
            <button aria-pressed={original} onClick={() => compare(!original)}>
              <Icon name="flip" />{original ? 'Show design' : 'Show original'}
            </button>
          </div>
          <div className="canvas-mat" inert>
            <MenuCanvas project={project} page={preview} aspect={project.settings.aspect}
              animate={playing} scrub transport={clock} onFinish={() => play(false)} />
          </div>
          <div className="under-art audition-playback">
            <button onClick={() => play(!playing)} aria-label={playing ? 'Pause audition' : 'Play audition'}>
              <Icon name={playing ? 'pause' : 'play'} />
            </button>
            <Playhead duration={preview.durationUs} clock={clock} pause={() => play(false)} />
          </div>
        </div>
        <div className="studio-shelf">
          <div className="type-buttons">
            <button aria-pressed={!personal} onClick={() => showPersonal(false)}>Designs</button>
            <button aria-pressed={personal} onClick={() => showPersonal(true)}>My designs</button>
          </div>
          {personal ? (
            <PersonalDesigns page={preview} choose={(design) => {
              choose({ ...options, design, join: undefined, position: undefined, motion: 'saved' });
            }} />
          ) : (
            <div className="menu-designs">
              <Gallery key={design?.background.look} page={before} project={project} film={film}
                current={design?.background.look ?? page.background.look}
                apply={(look) => choose({
                  ...options, design: lookDesign(look), motion: motion === 'saved' ? 'keep' : motion,
                })} />
            </div>
          )}
        </div>
      </div>
      <div className="audition-options">
        <div className="audition-motion">
          <label>
            <span className="truncate">Motion · {page.name}</span>
            <select aria-label="Audition motion" value={motion} onChange={(e) => choose({
              ...options, motion: e.target.value as Audition['motion'],
            })}>
              <option value="keep">As edited</option>
              <option value="montage" disabled={!clips.length}>Auto montage</option>
              {design && <option value="saved">Design motion</option>}
              <option value="backdrop">No montage</option>
            </select>
          </label>
          {clips.length && montage ? (
            <label>
              {count} {count === 1 ? 'shot' : 'shots'}
              <select aria-label="Between shots" value={active.background.sequence?.join}
                onChange={(e) => change({ join: joins.find((join) => join === e.target.value) })}>
                {joins.map((join) => <option value={join} key={join}>{join === 'black' ? 'Fade to black' :
                  join[0]!.toUpperCase() + join.slice(1)}</option>)}
              </select>
            </label>
          ) : !clips.length ? <p>Add footage for an automatic montage.</p> : null}
        </div>
        <div className="style-scope">
          <div className="type-buttons" role="group" aria-label="Style scope">
            <button aria-pressed={!options.allPages} onClick={() => change({ allPages: false })}>This page</button>
            <button aria-pressed={options.allPages} disabled={document.pages.length < 2}
              onClick={() => change({ allPages: true })}>All pages</button>
          </div>
          {styleOptions.map((key) => (
            <label key={key}>
              <input type="checkbox" checked={options[key]} onChange={(e) => change({ [key]: e.target.checked })} />
              {key[0]!.toUpperCase() + key.slice(1)}
            </label>
          ))}
        </div>
      </div>
      <footer>
        <button className="subtle" onClick={() => choose({ ...defaults, motion: 'keep' })}>
          <Icon name="undo" />Reset
        </button>
        <button onClick={close}>Cancel</button>
        <button className="primary" onClick={() => commit(options)} disabled={original}>
          <Icon name="tick" />{options.allPages ? 'Apply to all pages' : 'Apply'}
        </button>
      </footer>
    </dialog>
  );
}
