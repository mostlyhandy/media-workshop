import { ThumbnailPicker } from './ThumbnailPicker';
import { useEffect, useMemo, useState } from 'react';
import { newId } from '$lib/project';
import { menuIssues, menuTargets } from '$lib/menuTargets';
import { blankLook, composeLook, remoteWarnings, startMenu, styleButton } from '$lib/menuStudio';
import { ClipFields, MenuArtwork, MenuBackground } from './MenuMedia';
import { MenuDesigns } from './MenuDesigns';
import { quickMenu } from '$lib/quickProject';
import { auditionMenu } from '$lib/creativeMenu';
import { MotionStudio, MotionTimeline, PageLength, type Studio, type MotionPanel } from './MotionStudio';
import { pageClock } from './MotionPlayback';
import { buttonTrack, titleTrack, motionLayer, pruneSequence } from '$lib/menuSequence';
import { LayerStyles, MenuLayers, PageThumbnail } from './MenuLayers';
import { duplicateLayer, restyle, sameKind } from '$lib/menuLayers';
import { type MenuLook } from '$lib/types/menuContract';
import { Icon } from './Icon';
import { MenuCanvas, titleId } from './MenuCanvas';
import { Preview } from './Preview';
import { menuElementPlane } from '$lib/types/menu.types';
import {
  documentFromConfig,
  documentToConfig,
  createPage,
  pageButtons,
  applyPageRemoval,
  reconcilePage,
  withReconciledFilmButtons,
  createButtonElement,
  createDecorElement,
  applyElementEdit,
} from '$lib/services/menuExperienceDocument';
import { MENU_THEMES, applyMenuTheme } from '$lib/services/menuThemes';
import { generateChapterPages } from '$lib/services/menuChapterPageGeneration';
import {
  isMenuButtonElement,
  type MenuButtonAction,
  type MenuDocumentState,
  type MenuElement,
  type MenuPageState,
  type MenuVideoClip,
} from '$lib/types/menu.types';
import { api } from './browser';
import type { StageProps } from './workspace';

const picker = (window as Window & { EyeDropper?: new () => { open(): Promise<{ sRGBHex: string }> } })
  .EyeDropper;
const tools = [
  ['Designs', 'designs'],
  ['Background', 'picture'],
  ['Motion', 'motion'],
  ['Sound', 'sound'],
] as const;
type Tab = (typeof tools)[number][0] | 'Pages' | 'Artwork' | 'Selection';

function inspectorTitle(tab: Tab, id: string, layer?: MenuElement) {
  if (id === titleId) return 'Menu title';
  if (layer?.slot === 'button') return 'Button';
  if (layer?.type === 'text') return 'Text';
  if (layer?.type === 'shape') return 'Shape';
  if (layer) return 'Photo';
  if (tab === 'Pages') return 'Page settings';
  if (tab === 'Artwork') return 'Add artwork';
  return tab === 'Selection' ? 'Designs' : tab;
}

export function Menu(props: StageProps) {
  const { project, film, update, attempt, report } = props;
  const [testing, test] = useState(false);
  const [tab, setTab] = useState<Tab>('Designs');
  const [playing, play] = useState(false);
  const [wide, expand] = useState(false);
  const [navigator, navigate] = useState(false);
  const [draftTitle, setDraftTitle] = useState<string>();
  const [panel, setPanel] = useState<MotionPanel>('Presets');
  const [target, setTarget] = useState(titleTrack);
  const [scrub, setScrub] = useState(false);
  const [pins, setPins] = useState(new Map<string, ReadonlySet<string>>());
  const [safe, setSafe] = useState(false);
  const [pageId, setPage] = useState('');
  const [elementId, setElement] = useState('');
  const document = useMemo(() => documentFromConfig(project.menu), [project.menu]);
  const targets = useMemo(() => menuTargets(project), [project]);
  const warnings = useMemo(
    () => [
      ...new Set([...menuIssues(project, document, targets), ...document.pages.flatMap(remoteWarnings)]),
    ],
    [project, document, targets],
  );
  const page =
    document.pages.find((page) => page.id === pageId) ??
    document.pages.find((page) => page.id === document.mainPageId) ??
    document.pages[0];
  useEffect(() => {
    if (!wide) return;
    const exit = (event: KeyboardEvent) => {
      if (event.key === 'Escape') expand(false);
    };
    window.addEventListener('keydown', exit);
    return () => window.removeEventListener('keydown', exit);
  }, [wide]);
  const clock = useMemo(() => pageClock(), [page?.id]);
  if (!page) return null;
  const pinned = pins.get(page.id) ?? new Set<string>();
  const selected = page.elements.find((element) => element.id === elementId);
  const clip =
    selected?.slot === 'decor' && selected.type === 'image' && selected.mediaSource?.type === 'film_motion'
      ? selected.mediaSource
      : undefined;
  const clipDuration = targets.films.find((f) => f.id === clip?.filmId)?.authoredDurationUs ?? 0;
  const adjustClip = (start: number, length: number) =>
    elementUpdate((el) =>
      clip && el.slot === 'decor' && el.type === 'image'
        ? {
            ...el,
            mediaSource: { ...clip, sourceInUs: start, sourceOutUs: Math.min(clipDuration, start + length) },
          }
        : el,
    );
  const action = selected && isMenuButtonElement(selected) && selected.action;
  const thumbnailFilm =
    action && (action.type === 'play_film' || action.type === 'play_chapter')
      ? project.composition.films.find((item) => item.id === action.filmId)
      : film;
  const save = (change: (document: MenuDocumentState) => MenuDocumentState): void =>
    update((value) => ({ ...value, menu: documentToConfig(change(documentFromConfig(value.menu))) }));
  const pageUpdate = (change: (page: MenuPageState) => MenuPageState): void =>
    save((value) => ({
      ...value,
      pages: value.pages.map((item) =>
        item.id === page.id ? pruneSequence(reconcilePage(change(item))) : item,
      ),
    }));
  const elementUpdate = (change: (element: MenuElement) => MenuElement): void =>
    pageUpdate((value) => ({
      ...value,
      elements: value.elements.map((item) => (item.id === elementId ? change(item) : item)),
    }));
  const inspect = (next: Tab, id = '') => {
    setElement(id);
    if (next !== 'Motion') {
      setScrub(false);
      play(false);
      clock.seek(0);
    }
    setTab(next);
    navigate(false);
  };
  const chooseLayer = (id: string) => inspect(id ? 'Selection' : 'Background', id);
  const openPage = (id: string) => {
    setPage(id);
    setPanel('Presets');
    setTarget(titleTrack);
    setScrub(false);
    play(false);
    inspect('Designs');
  };
  const append = (item: MenuElement) => {
    expand(false);
    pageUpdate((p) => ({ ...p, elements: [...p.elements, item] }));
    chooseLayer(item.id);
  };
  const { background: bg, titleConfig: title } = page;
  const titleSources = document.pages.filter((p) => p.id !== page.id && !!p.background.look === !!bg.look);
  const destinations: { label: string; action: MenuButtonAction }[] = [
    { label: 'Play all', action: { type: 'play_all' } },
    ...document.pages
      .filter((p) => p.id !== page.id)
      .map((p) => ({ label: p.name, action: { type: 'navigate_page' as const, pageId: p.id } })),
    ...targets.films.map((f) => ({ label: f.name, action: { type: 'play_film' as const, filmId: f.id } })),
    ...targets.chapters.map((c) => ({
      label: (targets.films.find((f) => f.id === c.filmId)?.name ?? '') + ' · ' + c.title,
      action: { type: 'play_chapter' as const, filmId: c.filmId, chapterId: c.id },
    })),
    { label: 'Back', action: { type: 'back' } },
  ];
  const options = destinations.map(({ label, action }, index) => (
    <option key={index} value={index}>
      {action.type === 'navigate_page' ? 'Open · ' : action.type === 'play_film' ? 'Play · ' : ''}
      {label}
    </option>
  ));
  const createButton = (index: number) => {
    const target = destinations[index];
    if (!target) return;
    const b = createButtonElement(page, target, newId);
    append(bg.look ? styleButton(b, bg.look) : b);
  };
  const choose = (kind: 'video' | 'image' | 'audio', use: (path: string) => void): void =>
    attempt(async () => {
      const [path] = await api.pick(kind);
      if (path) use(path);
    });
  const timedMedia = (kind: 'audio' | 'video', use: (clip: MenuVideoClip) => void): void =>
    attempt(async () => {
      const [path] = await api.pick(kind);
      if (path) use({ path, sourceInUs: 0, sourceOutUs: Math.min(5_000_000, await api.mediaDuration(path)) });
    });
  const video = (use: (clip: MenuVideoClip) => void): void => timedMedia('video', use);
  const background = (patch: Partial<typeof bg>) =>
    pageUpdate((p) => ({
      ...p,
      background: {
        ...p.background,
        ...patch,
        ...(('filmId' in patch || 'video' in patch || 'imagePath' in patch) && p.background.sequence?.montage
          ? { sequence: { ...p.background.sequence, montage: false } }
          : {}),
      },
    }));
  const seek = (at: number) => {
    play(false);
    setScrub(true);
    clock.seek(at);
  };
  const run = () => {
    clock.seek(0);
    setScrub(false);
    play(true);
  };
  const togglePlay = () => {
    if (playing) {
      play(false);
      setScrub(tab === 'Motion');
      if (tab !== 'Motion') clock.seek(0);
    } else {
      if (!scrub) clock.seek(0);
      play(true);
    }
  };
  const selectTrack = (id: string) => {
    setTarget(id);
    setPanel('Keyframes');
    inspect('Motion');
  };
  const studio: Studio = {
    project,
    page,
    clock,
    seek,
    run,
    change: pageUpdate,
    panel,
    setPanel,
    target,
    select: selectTrack,
    report,
  };
  const chapters =
    page.kind === 'chapter' &&
    page.elements.some(
      (el) => el.slot === 'decor' && el.type === 'image' && el.mediaSource?.type === 'chapter_still',
    );
  const chapterToggle = chapters && (
    <label>
      <input
        type="checkbox"
        checked={!!bg.sequence?.chapterMotion}
        onChange={(event) =>
          background({ sequence: { ...bg.sequence, chapterMotion: event.target.checked } })
        }
      />
      Animate chapter thumbnails
    </label>
  );
  const updateTitle = (patch: Partial<typeof title>) =>
    pageUpdate((p) => ({ ...p, titleConfig: { ...p.titleConfig, ...patch } }));
  const apply = (look: MenuLook) => {
    pageUpdate((p) => composeLook(p, look, film?.id));
    inspect('Designs');
  };
  const chapterPages = film && (
    <button
      onClick={() => {
        const target = targets.films.find((item) => item.id === film.id);
        if (!target) return;
        const result = generateChapterPages(document, target, targets.chapters, newId, targets.films.length);
        if (result.refusedReason) return report(result.refusedReason);
        save(() => ({
          ...result.state,
          pages: result.state.pages.map((p) =>
            result.createdPageIds.includes(p.id) ? composeLook(p, 'Afterglow', film.id) : p,
          ),
        }));
        const first = result.state.pages.find((p) => p.kind === 'chapter' && p.filmId === film.id);
        if (first) {
          openPage(first.id);
        }
        if (result.skippedChapterIds.length)
          report(result.skippedChapterIds.length + ' chapters could not fit.');
      }}
    >
      Generate chapter pages
    </button>
  );
  const toggle = (
    <label className="include-menu">
      <input
        type="checkbox"
        checked={document.enabled}
        onChange={(e) => {
          const enabled = e.target.checked;
          save((value) =>
            enabled ? startMenu(value, targets.films, project.name, newId) : { ...value, enabled: false },
          );
        }}
      />
      Include DVD menu
    </label>
  );
  if (testing && document.enabled)
    return (
      <div className="stage-stack studio-test">
        <div className="actions">
          <button className="primary" onClick={() => test(false)}>
            Back to design
          </button>
          <span>Test on TV</span>
        </div>
        <Preview key={page.id} {...props} startPage={page.id} />
      </div>
    );
  const sample = document.enabled
    ? page
    : (startMenu(document, targets.films, project.name, newId).pages.find((item) => item.id === page.id) ??
      page);
  if (!document.enabled)
    return (
      <section className="menu-editor studio-start">
        <div className="studio-head">
          <h2>Disc menu</h2>
          {toggle}
        </div>
        <button
          className="start-art"
          aria-label="Start designing"
          onClick={() => save((d) => startMenu(d, targets.films, project.name, newId))}
        >
          <MenuCanvas mini page={sample} project={project} aspect={project.settings.aspect} />
          <span>
            Design your menu <Icon name="right" />
          </span>
        </button>
        <p>Menu off · The DVD will go straight to your films.</p>
      </section>
    );
  const showingLayer = !!selected || elementId === titleId;
  const heading = inspectorTitle(tab, elementId, selected);
  const pageSettings = (
    <button
      className="icon-key"
      title="Page settings"
      aria-label="Page settings"
      onClick={() => {
        expand(false);
        inspect('Pages');
      }}
    >
      <Icon name="settings" />
    </button>
  );
  const pages = (
    <div className="page-list">
      {document.pages.map((item, index) => (
        <button
          key={item.id}
          title={item.name}
          aria-label={'Open page ' + item.name}
          aria-pressed={page.id === item.id}
          onClick={() => openPage(item.id)}
        >
          <span>{index + 1}</span>
          <PageThumbnail page={item} project={project} />
          <strong className="truncate">{item.name}</strong>
        </button>
      ))}
    </div>
  );
  const addPage = (
    <button
      className="icon-key"
      aria-label="Add page"
      title="Add page"
      onClick={() => {
        const id = newId();
        const created = createPage({
          id,
          name: `Page ${document.pages.length + 1}`,
          kind: 'index',
        });
        const back = createButtonElement(created, { label: 'Back', action: { type: 'back' } }, newId);
        save((value) => ({
          ...value,
          isConfigured: true,
          pages: [
            ...value.pages.map((item) =>
              item.id === page.id
                ? reconcilePage({
                    ...item,
                    elements: [
                      ...item.elements,
                      createButtonElement(
                        item,
                        { label: created.name, action: { type: 'navigate_page', pageId: id } },
                        newId,
                      ),
                    ],
                  })
                : item,
            ),
            reconcilePage({ ...created, elements: [back] }),
          ],
        }));
        openPage(id);
      }}
    >
      <Icon name="add" />
    </button>
  );
  const generalButtons = (
    <>
      <label>
        Initial focus{' '}
        <select
          value={page.defaultFocusButtonId ?? ''}
          onChange={(event) =>
            pageUpdate((value) => ({ ...value, defaultFocusButtonId: event.target.value || null }))
          }
        >
          <option value="">Automatic</option>
          {pageButtons(page).map((button) => (
            <option key={button.id} value={button.id}>
              {button.label}
            </option>
          ))}
        </select>
      </label>
      <button onClick={() => save((value) => withReconciledFilmButtons(value, targets.films, newId))}>
        Add film buttons
      </button>
    </>
  );
  return (
    <section
      className="menu-editor workbench"
      data-aspect={project.settings.aspect}
      data-wide={wide}
      data-navigator={navigator}
    >
      <aside className="studio-outline" aria-label="Menu structure">
        <div className="outline-pages">
          <h2>
            <Icon name="pages" />
            Pages<span>{document.pages.length}</span>
            {addPage}
          </h2>
          {pages}
        </div>
        <div className="outline-layers">
          <h2>
            <Icon name="layers" />
            Layers
          </h2>
          <MenuLayers
            page={page}
            pinned={pinned}
            selected={elementId}
            select={chooseLayer}
            pin={(id) => {
              const next = new Set(pinned);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              setPins(new Map(pins).set(page.id, next));
            }}
          />
          <button
            className="background-layer"
            aria-pressed={tab === 'Background'}
            onClick={() => inspect('Background')}
          >
            <Icon name="picture" />
            Page background
          </button>
        </div>
        <button className="outline-settings" aria-pressed={tab === 'Pages'} onClick={() => inspect('Pages')}>
          <Icon name="settings" />
          Page settings
        </button>
      </aside>
      <div className="studio-canvas">
        <div className="studio-head">
          <button
            className="show-outline"
            title="Pages and layers"
            aria-label="Pages and layers"
            aria-pressed={navigator}
            onClick={() => navigate(!navigator)}
          >
            <Icon name="layers" /> Pages
          </button>
          <div className="tools">
            <button
              onClick={() =>
                append(
                  createDecorElement(
                    page,
                    {
                      type: 'text',
                      text: 'Your text',
                      styles: { fontSize: 30, fontWeight: 'bold', color: title.color },
                    },
                    { at: { x: 230, y: 206 } },
                    newId,
                  ),
                )
              }
            >
              <Icon name="type" />
              Text
            </button>
            <button
              onClick={() => {
                expand(false);
                inspect('Artwork');
              }}
            >
              <Icon name="picture" />
              Artwork
            </button>
            <label className="button-menu" title="Add a button and choose where it goes">
              <Icon name="button" />
              Button <Icon name="arrow" />
              <select aria-label="Add button" value="" onChange={(e) => createButton(Number(e.target.value))}>
                <option value="" disabled>
                  Choose action
                </option>
                {options}
              </select>
            </label>
          </div>
          <button
            className="primary"
            onClick={() => {
              play(false);
              test(true);
            }}
          >
            <Icon name="tv" />
            Test on TV
          </button>
        </div>
        <div
          className="canvas-mat"
          onPointerDownCapture={() => {
            // Selection changes on pointer down, before the browser normally blurs the inspector.
            const active = window.document.activeElement;
            if (active instanceof HTMLInputElement && active.closest('.studio-shelf')) active.blur();
          }}
        >
          <MenuCanvas
            key={page.id}
            project={project}
            page={draftTitle === undefined ? page : { ...page, titleConfig: { ...title, text: draftTitle } }}
            aspect={project.settings.aspect}
            selected={elementId}
            onChoose={chooseLayer}
            commit={(next) => pageUpdate(() => next)}
            safe={safe}
            pinned={pinned}
            animate={playing}
            transport={clock}
            scrub={tab === 'Motion' && scrub}
            onFinish={() => {
              play(false);
              setScrub(tab === 'Motion');
            }}
          />
        </div>
        {tab === 'Motion' && !wide && <MotionTimeline studio={studio} />}
        <div className="under-art">
          <div className="page-pick">
            <select aria-label="Page" value={page.id} onChange={(e) => openPage(e.target.value)}>
              {document.pages.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            {pageSettings}
          </div>
          <button aria-pressed={playing} onClick={togglePlay}>
            <Icon name={playing ? 'pause' : 'play'} />
            {playing ? 'Pause motion' : 'Play motion'}
          </button>
          <button
            aria-pressed={safe}
            onClick={() => setSafe(!safe)}
            title="Show TV safe area"
            aria-label="Safe area"
          >
            <Icon name="guide" />
            <span>Safe area</span>
          </button>
          <button
            title={wide ? 'Show tools (Esc)' : 'Expand canvas'}
            aria-label={wide ? 'Show tools' : 'Expand canvas'}
            onClick={() => {
              navigate(false);
              expand(!wide);
            }}
          >
            <Icon name={wide ? 'collapse' : 'expand'} />
          </button>
        </div>
        {warnings.length > 0 && (
          <div className="studio-warnings" role="status">
            {!!targets.films.length && <button className="rebuild-menu" onClick={() => {
              if (!confirm('Replace all menu pages, artwork and motion with a new menu for the current films? You can undo this edit.')) return;
              const look = document.pages.find(p => p.id === document.mainPageId)?.background.look ?? 'Obsidian';
              update(value => ({ ...value, menu: quickMenu(value, look) }));
              openPage('');
            }}>Rebuild menu from films</button>}
            {warnings.map((msg) => (
              <p key={msg}>
                <Icon name="warning" />
                {msg}
              </p>
            ))}
          </div>
        )}
      </div>
      <aside className="studio-inspector" aria-label="Menu inspector">
        <div className="studio-tabs">
          {tools.map(([name, icon]) =>
            name === 'Sound' && !api.desktop ? null : (
              <button key={name} aria-pressed={name === heading} onClick={() => inspect(name)}>
                <Icon name={icon} />
                {name}
              </button>
            ),
          )}
        </div>
        <div className="studio-shelf" key={JSON.stringify([page.id, heading, elementId])}>
          <h2 className={heading === 'Designs' ? 'sr-only' : undefined}>
            {heading}
            {selected && (
              <span className="quick-actions">
                <button
                  className="icon-key"
                  title="Duplicate layer"
                  aria-label="Duplicate layer"
                  onClick={() => {
                    const copy = duplicateLayer(page, selected, newId());
                    if (!copy) return report('No room for another DVD button inside the safe area.');
                    pageUpdate((p) => ({ ...p, elements: [...p.elements, copy] }));
                    chooseLayer(copy.id);
                  }}
                >
                  <Icon name="copy" />
                </button>

                <button
                  className="danger icon-key"
                  title="Remove layer"
                  aria-label="Remove layer"
                  onClick={() => {
                    pageUpdate((value) => ({
                      ...value,
                      elements: value.elements.filter((element) => element.id !== elementId),
                    }));
                    inspect('Designs');
                  }}
                >
                  <Icon name="trash" />
                </button>
              </span>
            )}
            {(elementId === titleTrack ||
              (selected && (selected.slot === 'button' || motionLayer(selected)))) && (
              <button
                className="icon-key animate-layer"
                title="Animate this layer"
                aria-label="Animate this layer"
                onClick={() => selectTrack(selected?.slot === 'button' ? buttonTrack : elementId)}
              >
                <Icon name="motion" />
              </button>
            )}
            {showingLayer || tab === 'Pages' || tab === 'Artwork' ? (
              <button
                aria-label="Close inspector selection"
                className="icon-key"
                onClick={() => inspect('Designs')}
              >
                <Icon name="close" />
              </button>
            ) : tab === 'Motion' ? (
              <button className="subtle" onClick={togglePlay}>
                <Icon name={playing ? 'pause' : 'play'} />
                {playing ? 'Pause' : 'Play'}
              </button>
            ) : null}
          </h2>
          {showingLayer && pinned.has(elementId) && <p>Pinned on the canvas. Unpin in Layers to move it.</p>}
          {(tab === 'Designs' || (tab === 'Selection' && !showingLayer)) && (
            <MenuDesigns
              key={page.id}
              page={page}
              project={project}
              film={film}
              apply={apply}
              pause={() => play(false)}
              commit={(options) => {
                update((value) => ({
                  ...value,
                  menu: documentToConfig(auditionMenu(value, documentFromConfig(value.menu), page.id, options)),
                }));
                inspect('Designs');
              }}
              blank={() => pageUpdate(blankLook)}
            >
              <details>
                <summary>Theme for all pages</summary>
                <p>Applying a theme replaces the design on every page.</p>
                <label>
                  Theme{' '}
                  <select
                    value={bg.look ? '' : (document.templateId ?? '')}
                    onChange={(event) => {
                      const theme = MENU_THEMES.find((theme) => theme.id === event.target.value);
                      if (theme)
                        save((value) =>
                          applyMenuTheme(
                            {
                              ...value,
                              pages: value.pages.map((p) => ({
                                ...p,
                                background: { ...p.background, look: undefined },
                              })),
                            },
                            theme,
                          ),
                        );
                    }}
                  >
                    <option value="" disabled>
                      Choose theme
                    </option>
                    {MENU_THEMES.map((theme) => (
                      <option key={theme.id} value={theme.id}>
                        {theme.name}
                      </option>
                    ))}
                  </select>
                </label>
              </details>
            </MenuDesigns>
          )}
          {tab === 'Pages' && (
            <>
              <section>
                <div className="actions">
                  <label>
                    Page name{' '}
                    <input
                      key={page.id + page.name}
                      defaultValue={page.name}
                      onBlur={(event) => pageUpdate((value) => ({ ...value, name: event.target.value }))}
                    />
                  </label>{' '}
                  <PageLength studio={studio} label="Duration (s)" />
                  <label>
                    <input
                      type="checkbox"
                      checked={page.loopPlayback}
                      onChange={(event) =>
                        pageUpdate((value) => ({ ...value, loopPlayback: event.target.checked }))
                      }
                    />{' '}
                    Loop menu
                  </label>
                </div>
              </section>
              <section>
                <h3>DVD navigation</h3>
                <div className="actions">
                  {generalButtons}
                  {chapterPages}
                  {chapterToggle}
                </div>
              </section>
              <section>
                <h3>Disc menu</h3>
                <div className="actions">
                  {toggle}
                  <button
                    className="danger"
                    disabled={page.id === document.mainPageId}
                    onClick={() => {
                      if (!confirm(`Remove "${page.name}" and its incoming links?`)) return;
                      save((value) => applyPageRemoval(value, [page.id]));
                      openPage(document.mainPageId);
                    }}
                  >
                    Remove page
                  </button>
                </div>
              </section>
            </>
          )}
          {tab === 'Background' && bg.sequence?.montage && (
            <p>A montage is playing over this backdrop. Choosing a new background turns off the montage.</p>
          )}
          {tab === 'Background' && (
            <MenuBackground
              project={project}
              bg={bg}
              change={background}
              image={(use) => choose('image', use)}
              video={video}
            />
          )}
          {tab === 'Motion' && (
            <>
              {chapterToggle}
              <MotionStudio studio={studio} />
            </>
          )}
          {tab === 'Sound' && api.desktop && (
            <>
              <p>Menu audio plays on this page. A first-play clip runs once when the DVD starts.</p>
              <div className="actions">
                {' '}
                <button
                  onClick={() =>
                    timedMedia('audio', (clip) =>
                      pageUpdate((value) => ({
                        ...value,
                        audio: { ...clip, gainDb: 0, fadeInUs: 0, fadeOutUs: 0, loopPlayback: true },
                      })),
                    )
                  }
                >
                  <Icon name="sound" /> {page.audio ? 'Replace menu audio' : 'Add menu audio'}
                </button>
                <button onClick={() => video((firstPlay) => save((value) => ({ ...value, firstPlay })))}>
                  <Icon name="video" />{' '}
                  {document.firstPlay ? 'Replace first-play clip' : 'Add first-play clip'}
                </button>
              </div>
              {page.audio && (
                <>
                  <ClipFields
                    label="Audio"
                    clip={page.audio}
                    onChange={(clip) =>
                      pageUpdate((value) => ({
                        ...value,
                        audio: clip && value.audio ? { ...value.audio, ...clip } : null,
                      }))
                    }
                  />
                  <div className="actions">
                    {(['gainDb', 'fadeInUs', 'fadeOutUs'] as const).map((key) => (
                      <label key={key}>
                        {key === 'gainDb' ? 'Gain (dB)' : key === 'fadeInUs' ? 'Fade in (s)' : 'Fade out (s)'}
                        <input
                          type="number"
                          step=".1"
                          value={(page.audio?.[key] ?? 0) / (key === 'gainDb' ? 1 : 1_000_000)}
                          onChange={(event) => {
                            const entered = Number(event.target.value);
                            const next =
                              key === 'gainDb'
                                ? Math.max(-60, Math.min(12, entered))
                                : Math.round(Math.max(0, entered) * 1_000_000);
                            pageUpdate((value) => ({
                              ...value,
                              audio: value.audio && { ...value.audio, [key]: next },
                            }));
                          }}
                        />
                      </label>
                    ))}
                    <label>
                      <input
                        type="checkbox"
                        checked={page.audio.loopPlayback}
                        onChange={(event) => {
                          const loopPlayback = event.target.checked;
                          pageUpdate((value) => ({
                            ...value,
                            audio: value.audio && { ...value.audio, loopPlayback },
                          }));
                        }}
                      />{' '}
                      Loop audio
                    </label>
                  </div>
                </>
              )}
              {document.firstPlay && (
                <ClipFields
                  label="First-play clip"
                  clip={document.firstPlay}
                  onChange={(firstPlay) => save((value) => ({ ...value, firstPlay: firstPlay ?? null }))}
                />
              )}
            </>
          )}

          {elementId === titleId && (
            <>
              <div className="actions">
                <label>
                  Title{' '}
                  <input
                    value={draftTitle ?? title.text}
                    onChange={(event) => setDraftTitle(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === 'Escape') setDraftTitle(undefined);
                      if (event.key === 'Enter') event.currentTarget.blur();
                    }}
                    onBlur={() => {
                      if (draftTitle !== undefined) updateTitle({ text: draftTitle });
                      setDraftTitle(undefined);
                    }}
                  />
                </label>
                <label>
                  Lettering
                  <select
                    value={title.fontFamily}
                    onChange={(e) => updateTitle({ fontFamily: e.target.value })}
                  >
                    {(bg.look
                      ? ['Original', 'Script', 'Heavy', 'Serif', 'Sans']
                      : ['Arial', 'Georgia', 'Courier New', 'Times New Roman']
                    ).map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Size
                  <input
                    type="range"
                    min="12"
                    max="160"
                    value={title.fontSize}
                    onChange={(e) => updateTitle({ fontSize: Number(e.target.value) })}
                  />
                  <span>{title.fontSize}</span>
                </label>
                <label>
                  Ink
                  <input
                    type="color"
                    value={title.color}
                    onChange={(e) => updateTitle({ color: e.target.value })}
                  />
                </label>
                {bg.look && (
                  <label>
                    Accent
                    <input
                      type="color"
                      value={bg.accent ?? '#ff5215'}
                      onChange={(e) => background({ accent: e.target.value })}
                    />
                  </label>
                )}
              </div>
              <div className="actions">
                {bg.look && (
                  <label>
                    Spacing
                    <input
                      type="range"
                      min="-6"
                      max="30"
                      value={Math.round((title.tracking ?? 0) * 100)}
                      onChange={(e) => updateTitle({ tracking: Number(e.target.value) / 100 })}
                    />
                    <span>{Math.round((title.tracking ?? 0) * 100)}%</span>
                  </label>
                )}
                <div role="group" aria-label="Title alignment" className="type-buttons">
                  {(['left', 'center', 'right'] as const).map((align) => (
                    <button
                      key={align}
                      aria-label={'Align title ' + align}
                      aria-pressed={title.align === align}
                      onClick={() => updateTitle({ align })}
                    >
                      <svg
                        className="glyph"
                        viewBox="0 0 20 20"
                        aria-hidden="true"
                        stroke="currentColor"
                        strokeWidth="2"
                      >
                        <path d="M2 4h16M2 12h16" />
                        <path
                          transform={
                            'translate(' + (align === 'left' ? 0 : align === 'center' ? 3 : 6) + ' 0)'
                          }
                          d="M2 8h10M2 16h10"
                        />
                      </svg>
                    </button>
                  ))}
                  <button
                    aria-label="Italic title"
                    aria-pressed={title.style === 'italic'}
                    onClick={() => updateTitle({ style: title.style === 'italic' ? 'normal' : 'italic' })}
                  >
                    <i>Italic</i>
                  </button>
                </div>
                {titleSources.length > 0 && (
                  <label>
                    Match title style
                    <select
                      value=""
                      onChange={(e) => {
                        const source = document.pages.find((p) => p.id === e.target.value);
                        if (!source) return;
                        const {
                          fontFamily,
                          fontSize,
                          weight,
                          style,
                          align,
                          color,
                          tracking,
                          shadow,
                          outline,
                        } = source.titleConfig;
                        updateTitle({
                          fontFamily,
                          fontSize,
                          weight,
                          style,
                          align,
                          color,
                          tracking,
                          shadow,
                          outline,
                        });
                      }}
                    >
                      <option value="" disabled>
                        Choose a page
                      </option>
                      {titleSources.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <h3>Title color</h3>
              <div className="actions palette">
                {['#28241f', '#fff6df', '#ff4d14', '#ffc545', '#9d2722', '#ffbda8', '#516347', '#354556'].map(
                  (color) => (
                    <button
                      aria-label={'Use ' + color + ' ink'}
                      key={color}
                      style={{ background: color }}
                      onClick={() => updateTitle({ color })}
                    />
                  ),
                )}
                {picker && (
                  <button
                    onClick={() =>
                      attempt(async () => {
                        try {
                          const { sRGBHex } = await new picker().open();
                          updateTitle({ color: sRGBHex });
                        } catch (error) {
                          if (!(error instanceof DOMException && error.name === 'AbortError')) throw error;
                        }
                      })
                    }
                  >
                    Sample ink
                  </button>
                )}
                {bg.look && (
                  <button
                    onClick={() =>
                      updateTitle({
                        fontFamily: 'Original',
                        align: 'center',
                        style: 'normal',
                        tracking: undefined,
                      })
                    }
                  >
                    Design lettering
                  </button>
                )}
              </div>
            </>
          )}

          {tab === 'Artwork' && (
            <MenuArtwork
              insertStill={(imagePath) =>
                append(createDecorElement(page, { type: 'image', imagePath }, {}, newId))
              }
              project={project}
              films={targets.films}
              insert={(mediaSource) =>
                append(
                  createDecorElement(
                    page,
                    { type: 'image', mediaSource },
                    mediaSource.type === 'chapter_still' ? { width: 218, height: 158 } : {},
                    newId,
                  ),
                )
              }
              image={() =>
                choose('image', (imagePath) =>
                  append(createDecorElement(page, { type: 'image', imagePath }, {}, newId)),
                )
              }
              shape={() =>
                append(
                  createDecorElement(
                    page,
                    { type: 'shape', styles: { backgroundColor: '#ffffff', backgroundOpacity: 0.25 } },
                    {},
                    newId,
                  ),
                )
              }
            />
          )}
          {selected && (
            <div className="layer-tools">
              {selected.slot === 'button' && (
                <div className="actions button-link">
                  <label>
                    Button label{' '}
                    <input
                      key={selected.id + selected.label}
                      defaultValue={selected.label}
                      onBlur={(event) => {
                        const label = event.target.value;
                        elementUpdate((element) =>
                          isMenuButtonElement(element) ? { ...element, label } : element,
                        );
                      }}
                    />
                  </label>
                  <label>
                    Destination
                    <select
                      value={destinations.findIndex(
                        (d) => JSON.stringify(d.action) === JSON.stringify(selected.action),
                      )}
                      onChange={(e) => {
                        const dest = destinations[Number(e.target.value)];
                        if (dest)
                          elementUpdate((el) => (el.slot === 'button' ? { ...el, action: dest.action } : el));
                      }}
                    >
                      <option value={-1} disabled>
                        Choose destination
                      </option>
                      {options}
                    </select>
                  </label>
                </div>
              )}
              {clip && clipDuration > 0 && (
                <section>
                  <h3>Film loop</h3>
                  <div className="actions">
                    <label>
                      Start
                      <input
                        type="range"
                        aria-label="Film loop start"
                        min={0}
                        max={Math.max(0, clipDuration - 100000)}
                        step={10000}
                        value={clip.sourceInUs}
                        onChange={(e) => {
                          adjustClip(e.target.valueAsNumber, clip.sourceOutUs - clip.sourceInUs);
                          clock.seek(0);
                        }}
                      />
                      <span>{(clip.sourceInUs / 1e6).toFixed(2)} s</span>
                    </label>
                    <label>
                      Length
                      <input
                        type="range"
                        aria-label="Film loop length"
                        min={Math.min(100000, clipDuration)}
                        max={Math.max(100000, Math.min(10000000, clipDuration - clip.sourceInUs))}
                        step={10000}
                        value={clip.sourceOutUs - clip.sourceInUs}
                        onChange={(e) => adjustClip(clip.sourceInUs, e.target.valueAsNumber)}
                      />
                      <span>{((clip.sourceOutUs - clip.sourceInUs) / 1e6).toFixed(2)} s</span>
                    </label>
                  </div>
                </section>
              )}
              {selected.slot === 'decor' &&
                selected.type === 'image' &&
                selected.mediaSource?.type !== 'film_motion' && (
                  <div className="actions">
                    <label>
                      Frame
                      <select
                        value={selected.frame ?? 'plain'}
                        onChange={(e) => {
                          const frame = e.target.value as 'plain' | 'print' | 'tape';
                          elementUpdate((item) =>
                            item.slot === 'decor' && item.type === 'image' ? { ...item, frame } : item,
                          );
                        }}
                      >
                        <option value="plain">Edge to edge</option>
                        <option value="print">Print</option>
                        <option value="tape">Taped print</option>
                      </select>
                    </label>
                    <label>
                      Rotate
                      <input
                        type="range"
                        min="-30"
                        max="30"
                        value={selected.rotation ?? 0}
                        onChange={(e) =>
                          elementUpdate((item) =>
                            item.slot === 'decor' && item.type === 'image'
                              ? { ...item, rotation: Number(e.target.value) }
                              : item,
                          )
                        }
                      />
                      <span>{selected.rotation ?? 0}°</span>
                    </label>
                  </div>
                )}
              {selected.slot === 'decor' && selected.type === 'shape' && (
                <div className="actions">
                  <label>
                    Fill
                    <input
                      type="color"
                      value={selected.styles?.backgroundColor ?? '#ffffff'}
                      onChange={(e) =>
                        elementUpdate((el) =>
                          applyElementEdit(el, {
                            kind: 'shapeStyles',
                            styles: { backgroundColor: e.target.value },
                          }),
                        )
                      }
                    />
                  </label>
                  <label>
                    Opacity
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step=".01"
                      value={selected.styles?.backgroundOpacity ?? 1}
                      onChange={(e) =>
                        elementUpdate((el) =>
                          applyElementEdit(el, {
                            kind: 'shapeStyles',
                            styles: { backgroundOpacity: Number(e.target.value) },
                          }),
                        )
                      }
                    />
                    <span>{Math.round((selected.styles?.backgroundOpacity ?? 1) * 100)}%</span>
                  </label>
                </div>
              )}
              <div className="actions">
                {selected.slot === 'decor' && selected.type === 'text' && (
                  <label>
                    Text{' '}
                    <input
                      key={selected.id + selected.text}
                      defaultValue={selected.text}
                      onBlur={(event) => {
                        const text = event.target.value;
                        elementUpdate((element) =>
                          element.slot === 'decor' && element.type === 'text'
                            ? { ...element, text }
                            : element,
                        );
                      }}
                    />
                  </label>
                )}
                {selected.slot === 'decor' && selected.type === 'text' && (
                  <>
                    <label>
                      Typeface
                      <select
                        value={selected.styles?.fontFamily ?? page.fontFamily}
                        onChange={(e) =>
                          elementUpdate((el) =>
                            applyElementEdit(el, {
                              kind: 'textStyles',
                              styles: { fontFamily: e.target.value },
                            }),
                          )
                        }
                      >
                        {['Arial', 'Georgia', 'Courier New', 'Times New Roman'].map((name) => (
                          <option key={name}>{name}</option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Ink
                      <input
                        type="color"
                        value={selected.styles?.color ?? '#ffffff'}
                        onChange={(e) =>
                          elementUpdate((el) =>
                            applyElementEdit(el, { kind: 'textStyles', styles: { color: e.target.value } }),
                          )
                        }
                      />
                    </label>
                    <label>
                      Size
                      <input
                        type="range"
                        min="10"
                        max="96"
                        value={selected.styles?.fontSize ?? 22}
                        onChange={(e) =>
                          elementUpdate((el) =>
                            applyElementEdit(el, {
                              kind: 'textStyles',
                              styles: { fontSize: Number(e.target.value) },
                            }),
                          )
                        }
                      />
                      <span>{selected.styles?.fontSize ?? 22}</span>
                    </label>
                  </>
                )}
              </div>
              {isMenuButtonElement(selected) && (
                <>
                  <section>
                    <h3>Appearance</h3>
                    <div className="actions">
                      <label>
                        Shape{' '}
                        <select
                          value={selected.style.shape ?? 'rectangle'}
                          onChange={(event) => {
                            const shape = event.target.value as NonNullable<typeof selected.style.shape>;
                            elementUpdate((element) =>
                              isMenuButtonElement(element)
                                ? { ...element, style: { ...element.style, shape } }
                                : element,
                            );
                          }}
                        >
                          {['rectangle', 'rounded', 'circle'].map((shape) => (
                            <option key={shape}>{shape}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Text color{' '}
                        <input
                          type="color"
                          value={selected.style.fontColor}
                          onChange={(event) => {
                            const fontColor = event.target.value;
                            elementUpdate((element) =>
                              isMenuButtonElement(element)
                                ? { ...element, style: { ...element.style, fontColor } }
                                : element,
                            );
                          }}
                        />
                      </label>
                      <label>
                        Button fill{' '}
                        <input
                          type="color"
                          value={selected.style.backgroundColor}
                          onChange={(event) => {
                            const backgroundColor = event.target.value;
                            elementUpdate((element) =>
                              isMenuButtonElement(element)
                                ? { ...element, style: { ...element.style, backgroundColor } }
                                : element,
                            );
                          }}
                        />
                      </label>
                      <label>
                        Font size{' '}
                        <input
                          type="number"
                          min="10"
                          max="72"
                          value={selected.style.fontSize}
                          onChange={(event) => {
                            const fontSize = Math.max(10, Math.min(72, Number(event.target.value)));
                            elementUpdate((element) =>
                              isMenuButtonElement(element)
                                ? { ...element, style: { ...element.style, fontSize } }
                                : element,
                            );
                          }}
                        />
                      </label>
                    </div>
                  </section>
                  <details>
                    <summary>Remote control</summary>
                    <div className="actions">
                      <label>
                        Focus color{' '}
                        <input
                          type="color"
                          value={selected.style.dvdStates.focusedColor}
                          onChange={(event) => {
                            const focusedColor = event.target.value;
                            elementUpdate((element) =>
                              isMenuButtonElement(element)
                                ? {
                                    ...element,
                                    style: {
                                      ...element.style,
                                      dvdStates: { ...element.style.dvdStates, focusedColor },
                                    },
                                  }
                                : element,
                            );
                          }}
                        />
                      </label>
                      <label>
                        Press color{' '}
                        <input
                          type="color"
                          value={selected.style.dvdStates.activatedColor}
                          onChange={(event) => {
                            const activatedColor = event.target.value;
                            elementUpdate((element) =>
                              isMenuButtonElement(element)
                                ? {
                                    ...element,
                                    style: {
                                      ...element.style,
                                      dvdStates: { ...element.style.dvdStates, activatedColor },
                                    },
                                  }
                                : element,
                            );
                          }}
                        />
                      </label>
                    </div>
                    <div className="actions">
                      {(['up', 'down', 'left', 'right'] as const).map((direction) => (
                        <label key={direction}>
                          Remote {direction}
                          <select
                            value={selected.navigation[direction] ?? ''}
                            onChange={(event) => {
                              const id = event.target.value;
                              elementUpdate((element) =>
                                isMenuButtonElement(element)
                                  ? {
                                      ...element,
                                      navigation: { ...element.navigation, [direction]: id || undefined },
                                    }
                                  : element,
                              );
                            }}
                          >
                            <option value="">Automatic</option>
                            {pageButtons(page)
                              .filter((b) => b.id !== selected.id)
                              .map((button) => (
                                <option value={button.id} key={button.id}>
                                  {button.label}
                                </option>
                              ))}
                          </select>
                        </label>
                      ))}
                    </div>
                  </details>
                  {api.desktop && (
                    <details>
                      <summary>Transition to destination</summary>
                      {api.desktop && !selected.transition && (
                        <button
                          onClick={() =>
                            video((transition) =>
                              elementUpdate((element) =>
                                isMenuButtonElement(element) ? { ...element, transition } : element,
                              ),
                            )
                          }
                        >
                          Add transition
                        </button>
                      )}
                      {selected.transition && (
                        <ClipFields
                          label="Transition"
                          clip={selected.transition}
                          onChange={(transition) =>
                            elementUpdate((element) =>
                              isMenuButtonElement(element) ? { ...element, transition } : element,
                            )
                          }
                        />
                      )}
                    </details>
                  )}
                </>
              )}
              {isMenuButtonElement(selected) && thumbnailFilm && api.desktop && (
                <details>
                  <summary>Button thumbnail</summary>
                  <ThumbnailPicker
                    key={selected.id}
                    label="Menu entry"
                    project={project}
                    film={thumbnailFilm}
                    attempt={attempt}
                    path={selected.thumbnailPath}
                    initialUs={selected.thumbnailTimeUs}
                    onChoose={(thumbnailPath, thumbnailTimeUs) =>
                      elementUpdate((item) =>
                        isMenuButtonElement(item) ? { ...item, thumbnailPath, thumbnailTimeUs } : item,
                      )
                    }
                  />
                </details>
              )}

              <section>
                <h3>Align to page</h3>
                <div className="align-tools">
                  {(['left', 'center', 'right'] as const).map((edge) => (
                    <button
                      key={edge}
                      onClick={() =>
                        elementUpdate((item) =>
                          applyElementEdit(item, {
                            kind: 'geometry',
                            x:
                              edge === 'left'
                                ? 36
                                : edge === 'right'
                                  ? 684 - item.width
                                  : (720 - item.width) / 2,
                          }),
                        )
                      }
                    >
                      {edge === 'left' ? 'Left' : edge === 'right' ? 'Right' : 'Center'}
                    </button>
                  ))}
                </div>
              </section>
              <div className="actions">
                <LayerStyles pages={document.pages} selected={selected} apply={elementUpdate} />
                {page.elements.some((el) => el.id !== selected.id && sameKind(el, selected)) && (
                  <button
                    onClick={() =>
                      pageUpdate((p) => ({
                        ...p,
                        elements: p.elements.map((el) => restyle(el, selected)),
                      }))
                    }
                  >
                    {selected.slot === 'button' ? 'Style all buttons' : 'Style matching layers'}
                  </button>
                )}
              </div>
              <div className="actions">
                {[-1, 1].map((dir) => {
                  const other = page.elements[page.elements.indexOf(selected) + dir];
                  return (
                    <button
                      key={dir}
                      disabled={!other || menuElementPlane(other) !== menuElementPlane(selected)}
                      onClick={() => {
                        if (!other) return;
                        pageUpdate((p) => ({
                          ...p,
                          elements: p.elements.map((el) =>
                            el.id === selected.id
                              ? { ...el, zIndex: other.zIndex }
                              : el.id === other.id
                                ? { ...el, zIndex: selected.zIndex }
                                : el,
                          ),
                        }));
                      }}
                    >
                      {dir < 0 ? 'Move behind' : 'Move forward'}
                    </button>
                  );
                })}
              </div>
              <details>
                <summary>Position and size</summary>
                <div className="actions">
                  {' '}
                  {(['x', 'y', 'width', 'height'] as const).map((key) => (
                    <label key={key}>
                      {key.toUpperCase()}{' '}
                      <input
                        aria-label={key}
                        type="number"
                        value={selected[key]}
                        onChange={(event) => {
                          const value = Number(event.target.value);
                          elementUpdate((element) =>
                            applyElementEdit(element, { kind: 'geometry', [key]: value }),
                          );
                        }}
                      />
                    </label>
                  ))}
                </div>
              </details>
            </div>
          )}
        </div>
      </aside>
    </section>
  );
}
