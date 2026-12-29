import { createRoot } from 'react-dom/client';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { WorkspaceMediaAsset } from '$lib/types/workspaceComposition.types';
import { Activity, MediaDesk, SendMedia, type Destination } from './MediaDesk';
import { addOriginal, createProject, setDvdAudioDefault, stages, type Project, type Stage } from '$lib/project';
import { AdvancedMediaTools } from './AdvancedMediaTools';
import { attachCaption } from '$lib/quickProject';
import { Actions, ProjectDetails, type Action } from './WorkshopActions';
import { Convert } from './Convert';
import { Icon } from './Icon';
import { ProjectName } from './ProjectName';
import { Sleeve, clearArtwork } from './JewelCase';
import { Trim } from './Trim';
import { Chapters } from './Timeline';
import { Burn } from './Burn';
import { Workshop, tools, type Tool } from './Workshop';
import { api, message } from './browser';
import type { Attempt, Edit, Update } from './workspace';
import '@fontsource/geist/latin-400.css';
import '@fontsource/geist/latin-500.css';
import '@fontsource/geist/latin-600.css';
import '@fontsource/geist-mono/latin-400.css';
import './styles.css';
import './trim.css';
import './disc.css';
import './jewel.css';
import './menu.css';
import './workbench.css';
import './workshop.css';
import './window-bar.css';

if (api.standardBuild) setDvdAudioDefault('PCM');

const toolbarIcons = {
  'Disc Composer': 'disc',
  'Subtitle Studio': 'captions',
  'Media Inspector': 'inspect',
  'Media Converter': 'convert',
  'Disc Extractor': 'extract',
  Content: 'films',
  Trim: 'trim',
  Chapters: 'chapters',
  Menu: 'designs',
  Preview: 'tv',
  Burn: 'disc',
} as const;

// Load the menu typography engine only when the user needs artwork or disc preview.
const PrintStudio = lazy(() => import('./PrintStudio').then(({ PrintStudio }) => ({ default: PrintStudio })));
const QuickStart = lazy(() => import('./QuickStart').then(({ QuickStart }) => ({ default: QuickStart })));
const Content = lazy(() => import('./Content').then(({ Content }) => ({ default: Content })));
const Menu = lazy(() => import('./Menu').then(({ Menu }) => ({ default: Menu })));
const Preview = lazy(() => import('./Preview').then(({ Preview }) => ({ default: Preview })));

function readTheme(): 'dark' | 'light' {
  return localStorage.getItem('disc-composer-theme') === 'dark' ? 'dark' : 'light';
}

function App() {
  const [tool, setTool] = useState<Tool>('Disc Composer');
  const [panel, setPanel] = useState<'library' | 'commands' | 'export' | 'print' | 'mediaTools' | undefined>(
    api.externalBuild && !api.externalMediaActive ? 'mediaTools' : undefined,
  );
  const [draft, setDraft] = useState<WorkspaceMediaAsset[]>();
  const [watch, setWatch] = useState<string>();
  const [targets, setTargets] = useState<{ title: string; items: Action[] }>();
  const [choice, setChoice] = useState<WorkspaceMediaAsset[]>();
  const [incoming, setIncoming] = useState<{ to: Destination; assets: WorkspaceMediaAsset[] }>();
  const [dragging, setDragging] = useState(false);
  const [projects, setProjects] = useState<Project[]>();
  const [project, setProject] = useState<Project>();
  const [chapterToReview, setChapterToReview] = useState<string>();
  const [filmId, setFilm] = useState('');
  const [theme, setTheme] = useState(readTheme);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [pending, setPending] = useState(0);
  const [history, setHistory] = useState<{ past: Project[]; future: Project[] }>({
    past: [],
    future: [],
  });
  const current = useRef<Project>(undefined);
  const saves = useRef(0);
  const savingQueue = useRef(Promise.resolve());
  const durable = useRef<Project>(undefined);

  const inLibrary = !project;
  const authoring = project && tool === 'Disc Composer';
  useEffect(() => {
    if (!inLibrary) return;
    let active = true;
    void api.projects().then(
      (list) => {
        if (active) setProjects(list);
      },
      (error) => {
        if (active) setError(String(error));
      },
    );
    return () => {
      active = false;
    };
  }, [inLibrary]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('disc-composer-theme', theme);
  }, [theme]);

  const setCurrent = (next: Project | undefined): void => {
    current.current = next;
    setProject(next);
  };
  const save = (next: Project): void => {
    setSaving(true);
    const revision = ++saves.current;
    savingQueue.current = savingQueue.current.then(async () => {
      try {
        await api.save(next, durable.current ?? null);
        durable.current = next;
        setProjects((list) => [...(list ?? []).filter((item) => item.id !== next.id), next]);
      } catch (error) {
        setError(`Save failed. ${message(error)}`);
      } finally {
        if (revision === saves.current) setSaving(false);
      }
    });
  };
  const selectTool = (tool: Tool) => {
    setIncoming(undefined);
    setTool(tool);
    setStatus('');
    setError('');
    window.scrollTo(0, 0);
  };
  const open = (value: Project): void => {
    setTool('Disc Composer');
    setHistory({ past: [], future: [] });
    const recent = localStorage.getItem('workshop-projects')?.split(',') ?? [];
    localStorage.setItem('workshop-projects', [value.id, ...recent.filter((id) => id !== value.id)].slice(0,100).join(','));
    setFilm('');
    setError('');
    setStatus('');
    durable.current = value;
    setCurrent(value);
    localStorage.setItem('disc-composer-current', value.id);
  };
  const close = (): void => {
    if (saving || pending) return;
    if (durable.current !== current.current && !confirm('Leave this project with unsaved changes?')) return;
    localStorage.removeItem('disc-composer-current');
    setProjects(undefined);
    setCurrent(undefined);
    setError('');
  };
  useEffect(() => {
    const id = localStorage.getItem('disc-composer-current');
    const loaded = projects?.find((item) => item.id === id);
    if (loaded && !current.current) open(loaded);
  }, [projects]);

  const update: Update = (change, undoable = true) => {
    const before = current.current;
    if (!before) return;
    try {
      const next = change(before);
      if (next === before || JSON.stringify(next) === JSON.stringify(before)) return;
      if (undoable) setHistory((value) => ({ past: [...value.past.slice(-49), before], future: [] }));
      setError('');
      setCurrent(next);
      save(next);
    } catch (error) {
      setError(message(error));
    }
  };
  const edit: Edit = (change) =>
    update((value) => ({ ...value, composition: change(value.composition).composition }));
  const undo = (redo = false): void => {
    if (!project) return;
    const source = redo ? history.future : history.past;
    const target = source.at(-1);
    if (!target) return;
    const next = { ...target, stage: project.stage };
    setHistory(
      redo
        ? { past: [...history.past, project], future: history.future.slice(0, -1) }
        : { past: history.past.slice(0, -1), future: [...history.future, project] },
    );
    setCurrent(next);
    save(next);
    setError('');
    setStatus(redo ? 'Edit reapplied.' : 'Edit undone.');
  };
  const attempt: Attempt = (work) => {
    setError('');
    setPending((value) => value + 1);
    void work()
      .catch((error) => setError(message(error)))
      .finally(() => setPending((value) => value - 1));
  };
  useEffect(() => {
    const protectEdits = (event: BeforeUnloadEvent): void => {
      if (current.current && current.current !== durable.current) {
        event.preventDefault();
        event.returnValue = true;
      }
    };
    window.addEventListener('beforeunload', protectEdits);
    return () => window.removeEventListener('beforeunload', protectEdits);
  }, []);
  useEffect(() => {
    const shortcut = (event: KeyboardEvent): void => {
      const typing =
        event.target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(event.target.tagName);
      if (document.querySelector('dialog[open]') || event.isComposing || event.defaultPrevented) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        if (!pending) setPanel('commands');
        return;
      }
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z' && !typing && authoring && !choice) {
        event.preventDefault();
        undo(event.shiftKey);
      }
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  });
  const film = project?.composition.films.find((film) => film.id === filmId) ?? project?.composition.films[0];
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [project?.id, project?.stage]);
  const setStage = (stage: Stage): void => update((value) => ({ ...value, stage }), false);
  const reviewChapter = (id: string): void => {
    setChapterToReview(id);
    setStage('Trim');
  };
  useEffect(() => {
    setChapterToReview(undefined);
  }, [project?.stage, project?.id, film?.id]);
  const send = (to: Destination, assets: WorkspaceMediaAsset[]) => {
    setChoice(undefined);
    if (to === 'disc') {
      // A round trip through Inspector should reuse the original and its edits.
      const add = (value: Project) => assets.reduce((next, asset) =>
        next.composition.mediaAssets.some((a) => a.linkedPath === asset.linkedPath)
          ? next : addOriginal(next, asset, true), value);
      if (project) {
        update((value) => ({ ...add(value), stage: 'Content' }));
        setTool('Disc Composer');
      } else {
        const unique = [...new Map(assets.map(asset => [asset.linkedPath, asset])).values()];
        if (unique.length > 99) {
          setError('Choose up to 99 videos for a DVD project.');
          return;
        }
        setDraft(unique);
      }
    } else {
      selectTool(to === 'convert' ? 'Media Converter' : to === 'subtitles' ? 'Subtitle Studio' : 'Media Inspector');
      setIncoming({ to, assets });
    }
  };
  const create = (next: Project, notice = '') => {
    setDraft(undefined);
    open(next);
    durable.current = undefined;
    save(next);
    setStatus(notice);
  };
  const attach = (asset: WorkspaceMediaAsset, path: string, language?: string | null) => {
    const base = current.current ?? createProject(asset.displayName.slice(0, 100));
    const original = base.composition.mediaAssets.find(a => a.linkedPath === asset.linkedPath) ?? asset;
    const matches = base.composition.films.filter(f => f.clips.some(c => c.mediaAssetId === original.id));
    const apply = (id?: string) => attempt(async () => {
      if (original.fingerprint !== asset.fingerprint) throw new Error('Check the original in Content before adding subtitles.');
      const prepared = await api.prepareSubtitle(original, path, base.id);
      if (current.current && current.current !== base) throw new Error('The project changed. Apply the copy again.');
      const next = attachCaption(base, original, { ...prepared, language: language || prepared.language }, id);
      const target = next.composition.films.find(f => f.subtitleStreams.some(stream =>
        stream.contributions.some(c => c.subtitleAssetId === prepared.id)));
      if (current.current) {
        update(() => next);
        selectTool('Disc Composer');
      } else create(next);
      setFilm(target?.id ?? '');
      setStatus('Subtitles added to “' + target?.name + '”. Viewers can turn them on during playback.');
    });
    if (matches.length < 2) apply(matches[0]?.id);
    else setTargets({ title: 'Which film should use these subtitles?', items: matches.map(f => ({
      label: f.name, icon: 'films', hint: 'Film ' + (f.discOrder + 1), run: () => apply(f.id),
    })) });
  };
  const attachFile = (path: string) => {
    const originals = project?.composition.mediaAssets.filter(a =>
      project.composition.films.some(f => f.clips.some(c => c.mediaAssetId === a.id))) ?? [];
    if (originals.length === 1) attach(originals[0]!, path);
    else if (originals.length) setTargets({ title: 'Which video do the subtitles match?', items: originals.map(asset => ({
      label: asset.displayName, icon: 'captions', hint: asset.linkedPath, run: () => attach(asset, path),
    })) });
    else setError('Add videos to a film before applying these subtitles.');
  };
  const offer = (sources: (() => Promise<WorkspaceMediaAsset>)[]) => attempt(async () => {
    const results: WorkspaceMediaAsset[] = [];
    const errors: string[] = [];
    for (const read of sources) {
      try { results.push(await read()); } catch (error) { errors.push(message(error)); }
    }
    if (results.length) setChoice(results);
    if (errors.length) throw new Error(errors.join(' '));
  });
  const recentIds = localStorage.getItem('workshop-projects')?.split(',') ?? [];
  const rank = (item: Project) => recentIds.includes(item.id) ? recentIds.indexOf(item.id) : Infinity;
  const stageProps = project
    ? {
        project,
        film,
        update,
        edit,
        attempt,
        report: setStatus,
        useMedia: (asset: WorkspaceMediaAsset) => setChoice([asset]),
        chapterToReview,
        reviewChapter,
        selectFilm: setFilm,
        onExport: api.desktop ? () => setPanel('export') : undefined,
      }
    : undefined;
  const StageComponent = project
    ? { Content, Trim, Chapters, Menu, Preview, Burn }[project.stage]
    : undefined;

  const choose = () => attempt(async () => {
    const paths = await api.pick('video');
    if (paths.length) offer(paths.map(path => () => api.importMedia(path)));
  });
  const migrate: Action = {
    label: 'Import workspace database', icon: 'copy', hint: 'Bring in projects from the previous app.',
    run: () => attempt(async () => {
      const count = await api.importPreviousProjects();
      if (count) setProjects(await api.projects());
      setStatus(count === 1 ? 'Imported one previous project.' : 'Imported ' + count + ' previous projects.');
    }),
  };
  const go = (stage: Stage) => { selectTool('Disc Composer'); setStage(stage); };
  const startExport = (kind: 'mp4' | 'collection') => attempt(async () => {
    if (!project) return;
    const job = await api.exportVideo(project, kind);
    if (job) setWatch(job.id);
  });
  const exportActions: Action[] = project && api.desktop ? [
    { label: 'Save a movie', icon: 'video', hint: 'MP4 · All films in order with chapters and enabled subtitles. SDR video only.',
      disabled: !film, run: () => startExport('mp4') },
    { label: 'Save a digital collection', icon: 'films', hint: 'Open index.html to browse individual movies offline. SDR video only.',
      disabled: !film, run: () => startExport('collection') },
    { label: 'Make a DVD', icon: 'disc', hint: 'Burn a disc, save an ISO or create a DVD folder.',
      disabled: !film, run: () => go('Burn') },
    { label: 'Print cover or insert', icon: 'picture', hint: 'Design the case and print or save as PDF.',
      disabled: !film, run: () => setPanel('print') },
    { label: 'Save as package', icon: 'save', hint: 'Archive all linked media, artwork and editable project settings.',
      run: () => attempt(async () => {
        if (await api.exportPackage(project)) setStatus('Project package saved.');
      }) },
  ] : [];
  const openMediaTools = () => setPanel('mediaTools');
  const advanced: Action[] = api.externalMediaAvailable ? [{
    label: 'Advanced media tools', icon: 'settings', hint: api.externalBuild ? 'Set up FFmpeg and DVD tools on this Mac.' : 'Choose or reset FFmpeg and ffprobe on this Mac.', run: openMediaTools,
  }] : [];
  const commands: Action[] = [
    ...(!project ? [{ label: 'New project', icon: 'disc' as const, run: () => create(createProject()) }] : []),
    ...(api.desktop ? [{ label: 'Choose videos', icon: 'add' as const, run: choose }] : []),
    ...(project ? stages.map(stage => ({ label: stage, icon: toolbarIcons[stage], run: () => go(stage) })) : []),
    ...exportActions,
    ...advanced,
    ...tools.filter(t => api.desktop || t === 'Disc Composer' || t === 'Subtitle Studio')
      .map(t => ({ label: t, icon: toolbarIcons[t], run: () => selectTool(t) })),
    { label: theme === 'light' ? 'Dark mode' : 'Light mode', icon: theme === 'light' ? 'moon' : 'sun',
      run: () => setTheme(theme === 'light' ? 'dark' : 'light') },
    ...(!project && api.desktop ? [migrate] : []),
    ...(!project ? (projects ?? []).map(item => ({
      label: item.name, hint: 'Resume in ' + item.stage, icon: 'disc' as const, run: () => open(item),
    })) : []),
  ];
  const nextStage = project && stages[stages.indexOf(project.stage) + 1];
  return (
    <div className="app-shell" data-mac-titlebar={api.macTitleBar || undefined}
      onDragOver={(event) => {
        if (!api.desktop || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        if (!pending && !choice && !document.querySelector('dialog[open]')) setDragging(true);
      }}
      onDragLeave={(event) => { if (!event.relatedTarget) setDragging(false); }}
      onDrop={(event) => {
        if (!api.desktop || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setDragging(false);
        if (pending || choice || document.querySelector('dialog[open]')) return;
        offer(Array.from(event.dataTransfer.files, (file) => () => api.dropMedia(file)));
      }}>
      {dragging && <div className="workshop-drop">Drop videos to choose a tool</div>}
      {choice && <SendMedia assets={choice} projectName={project?.name} close={() => setChoice(undefined)} send={send} />}
      <Suspense fallback={<p role="status">Loading studio…</p>}>
        {draft && <QuickStart assets={draft} close={() => setDraft(undefined)} open={create} />}
        {panel === 'print' && project && <PrintStudio project={project} close={() => setPanel(undefined)} />}
      </Suspense>
      {panel === 'export' && project && <Actions title={'Export “' + project.name + '”'} items={exportActions}
        close={() => setPanel(undefined)} />}
      {panel === 'commands' && <Actions title="Find a command" search items={commands} close={() => setPanel(undefined)} />}
      {panel === 'mediaTools' && api.externalMediaAvailable && <AdvancedMediaTools close={() => setPanel(undefined)} />}
      {panel === 'library' && <Actions title="Library tools" items={[...advanced, migrate,
        { label: 'Find a command', icon: 'inspect', hint: '⌘ K', run: () => setPanel('commands') }]}
        close={() => setPanel(undefined)} />}
      {targets && <Actions {...targets} close={() => setTargets(undefined)} />}
      <header className="topbar">
        <button className="brand" title="Workshop home" aria-label="Workshop home"
          disabled={!!pending || saving} onClick={() => {
            if (project) close();
            selectTool('Disc Composer');
          }}>
          <img src="./favicon.svg" alt="" draggable={false} />
          <strong>{authoring ? 'Disc Composer' : 'Media Workshop'}</strong>
        </button>
        {!authoring && (
          <nav aria-label="Media utilities">
            {tools.filter((name) => api.desktop || name === 'Disc Composer' || name === 'Subtitle Studio').map((name) => (
              <button
                key={name}
                aria-current={name === tool ? 'page' : undefined}
                disabled={pending > 0}
                onClick={() => selectTool(name)}
              >
                {api.macTitleBar && <Icon name={toolbarIcons[name]} />}
                {name}
              </button>
            ))}
          </nav>
        )}
        {authoring && (
          <nav aria-label="DVD authoring stages">
            {stages.map((stage) => (
              <button
                key={stage}
                aria-current={project.stage === stage ? 'step' : undefined}
                onClick={() => setStage(stage)}
              >
                {api.macTitleBar && <Icon name={toolbarIcons[stage]} />}
                {stage}
              </button>
            ))}
          </nav>
        )}
        <div className="top-end">
          <button className="search-key" aria-label="Find a command" title="Find a command (⌘ K)"
            disabled={!!pending} onClick={() => setPanel('commands')}><Icon name="search" /></button>
          {api.desktop && <Activity attempt={attempt} watch={watch} openMediaTools={openMediaTools} />}
          {authoring && (
            <>
              <button aria-label="Undo" title="Undo" onClick={() => undo()} disabled={!history.past.length}>
                <Icon name="undo" />
              </button>
              <button
                aria-label="Redo"
                title="Redo"
                onClick={() => undo(true)}
                disabled={!history.future.length}
              >
                <Icon name="redo" />
              </button>
              {api.desktop && (
                <button aria-label="Export project" title="Export project" disabled={!!pending}
                  onClick={() => setPanel('export')}>
                  <Icon name="save" />
                </button>
              )}
            </>
          )}
          <button
            aria-label={theme === 'dark' ? 'Light mode' : 'Dark mode'}
            title={theme === 'dark' ? 'Light mode' : 'Dark mode'}
            onClick={() => setTheme((value) => (value === 'dark' ? 'light' : 'dark'))}
          >
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} />
          </button>
        </div>
      </header>
      {tool !== 'Disc Composer' && error && (
        <div className="notice error" role="alert">
          <span>{error}</span><button onClick={() => setError('')}>Dismiss</button>
        </div>
      )}
      {!authoring && project && <div className="return-project">
        <button disabled={!!pending} onClick={() => selectTool('Disc Composer')}><Icon name="disc" />Return to {project.name}</button>
      </div>}
      {api.desktop && <>
        <Convert visible={tool === 'Media Converter'} dvd={false} busy={!!pending} attempt={attempt}
          incoming={incoming?.to === 'convert' ? incoming.assets : undefined}
          onInspect={asset => send('inspect', [asset])} />
        <Convert visible={tool === 'Disc Extractor'} dvd busy={!!pending} attempt={attempt} />
      </>}
      <Workshop tool={tool} select={selectTool} busy={pending > 0} attempt={attempt}
        incoming={incoming} send={send} attach={attach} attachFile={film ? attachFile : undefined} projectName={project?.name} />
      {authoring && stageProps && StageComponent ? (
        <main className="workspace-main" data-stage={project.stage}>
          <div className="stage-header">
            <h1 className="sr-only">{project.stage}</h1>
            <div className="actions">
              <button className="back-link" onClick={close} disabled={saving || pending > 0}>
                <Icon name="right" />
                Projects
              </button>
              {project.stage !== 'Burn' && <ProjectName project={project} update={update} />}
              <span className="save-state">
                {saving ? 'Saving…' : durable.current !== project ? 'Unsaved changes' : 'Saved'}
              </span>
              {durable.current !== project && !saving && (
                <button onClick={() => save(project)}>Retry save</button>
              )}
            </div>
            <div className="actions">
              {film && ['Trim', 'Chapters', 'Menu'].includes(project.stage) && (
                <label>
                  Film
                  <select className="film-picker" value={film.id} onChange={(e) => setFilm(e.target.value)}>
                    {project.composition.films.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {nextStage && (
                <button className="next" onClick={() => setStage(nextStage)}>
                  Next · {nextStage}
                  <Icon name="right" />
                </button>
              )}
            </div>
          </div>
          {error && (
            <div className="notice error" role="alert">
              <span>{error}</span>
              <button onClick={() => setError('')}>Dismiss</button>
            </div>
          )}
          {status && (
            <div className="notice" role="status">
              <span>{status}</span>
              <button onClick={() => setStatus('')}>Dismiss</button>
            </div>
          )}
          <Suspense fallback={<p role="status">Loading artwork…</p>}>
            <StageComponent
              key={`${project.id}:${project.stage}:${['Trim', 'Chapters'].includes(project.stage) ? (film?.id ?? '') : ''}`}
              {...stageProps}
            />
          </Suspense>
        </main>
      ) : tool === 'Disc Composer' && (
        <main className="projects home">
          {api.desktop && <MediaDesk busy={!!pending || !projects} attempt={attempt} reopen={(asset) => setChoice([asset])}
            choose={choose} />}
          <div className="stage-header">
            <h2>Projects</h2>
            <div className="actions">
              {api.desktop && (
                <button
                  disabled={pending > 0}
                  onClick={() =>
                    attempt(async () => {
                      const value = await api.importPackage();
                      if (!value) return;
                      setProjects((list) => [...(list ?? []), value]);
                      open(value);
                    })
                  }
                >
                  Import package
                </button>
              )}
              {api.desktop && <button onClick={() => setPanel('library')} disabled={!!pending}>
                <Icon name="settings" /> More
              </button>}
              <button
                disabled={pending > 0 || !projects}
                className="primary"
                onClick={() => create(createProject())}
              >
                <Icon name="add" /> New project
              </button>
            </div>
          </div>
          {error && (
            <p className="notice error" role="alert">
              {error}
            </p>
          )}
          {status && (
            <p className="notice" role="status">
              {status}
            </p>
          )}
          {!api.desktop && (
            <p className="feedback muted">Browser workspace · DVD authoring runs in the desktop app.</p>
          )}
          {projects?.length ? (
            <ul className="collection">
              {[...projects]
                .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
                .map((item) => (
                  <li key={item.id}>
                    <button
                      className="open-project"
                      aria-label={item.name}
                      disabled={pending > 0}
                      onContextMenu={event => {
                        event.preventDefault();
                        if (pending) return;
                        setTargets({ title: item.name, items: [
                          { label: 'Resume in ' + item.stage, icon: toolbarIcons[item.stage], run: () => open(item) },
                          ...(['Content', 'Menu', 'Preview', 'Burn'] as const).filter(stage => stage !== item.stage)
                            .map(stage => ({ label: 'Open ' + stage, icon: toolbarIcons[stage], run: () => { open(item); setStage(stage); } })),
                        ] });
                      }}
                      onClick={() => open(item)}
                    >
                      <Sleeve project={item} />
                      <strong>{item.name}</strong>
                      <ProjectDetails project={item} />
                    </button>
                    <button
                      className="remove-project"
                      title={'Delete ' + item.name}
                      aria-label={'Delete ' + item.name}
                      disabled={pending > 0}
                      onClick={() =>
                        attempt(async () => {
                          if (await api.deleteProject(item.id)) {
                            setProjects((list) => list?.filter((value) => value.id !== item.id));
                            clearArtwork(item);
                          }
                        })
                      }
                    >
                      <Icon name="trash" />
                    </button>
                  </li>
                ))}
            </ul>
          ) : (
            api.desktop ? <p className="muted">Your DVD projects will appear here, most recently opened first.</p> :
            <div className="welcome">
              <Sleeve />
              <div>
                <h2>{projects ? 'Make a video DVD' : 'Loading projects…'}</h2>
                {projects && (
                  <p className="muted">
                    {api.desktop
                      ? 'Create a project or import a portable package.'
                      : 'Create a project to start arranging films.'}
                  </p>
                )}
              </div>
            </div>
          )}
        </main>
      )}
    </div>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Disc Composer has no root element.');
createRoot(root).render(<App />);
