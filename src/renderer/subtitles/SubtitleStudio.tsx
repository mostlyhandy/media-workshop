import { useCallback, useEffect, useRef, useState } from 'react';
import {
  defaultSettings, errorMessage, type DesktopApi, type Job, type Settings, type Workflow,
} from '$lib/subtitles/contracts';
import { Icon } from '../Icon';
import { Failure, filename, workflows } from './controls';
import { Diagnostics, FileSettings, playAlert } from './Preferences';
import { isActive, Outputs, Queue, statusLabel, type ResultActions } from './Queue';
import { WorkflowForm } from './WorkflowForm';
import './studio.css';

interface Props {
  api: DesktopApi;
  initial?: { page: Workflow; path: string; streamIndex?: number; token: number };
  onQuickEdit: (path?: string) => void;
  onAttach?: (path: string) => void;
  projectName?: string;
}

const utilities = {
  queue: { label: 'Queue', icon: 'activity' },
  outputs: { label: 'Outputs', icon: 'layers' },
  diagnostics: { label: 'Diagnostics', icon: 'inspect' },
  settings: { label: 'File settings', icon: 'settings' },
} as const;
type Utility = keyof typeof utilities;
type Draft = { path?: string; streamIndex?: number; revision: number };
const kinds = Object.keys(workflows) as Workflow[];

export function SubtitleStudio({ api, initial, onQuickEdit, onAttach, projectName }: Props) {
  const [workflow, setWorkflow] = useState<Workflow>('extract');
  const [drafts, setDrafts] = useState<Partial<Record<Workflow, Draft>>>({ extract: { revision: 0 } });
  const [utility, setUtility] = useState<Utility>();
  const [jobs, setJobs] = useState<Job[]>();
  const [selected, setSelected] = useState('');
  const [settings, setSettings] = useState<Settings>();
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [settingsRetry, setSettingsRetry] = useState(0);
  const sound = useRef<Settings['sound'] | undefined>(undefined);
  const previous = useRef(new Set<string>());
  const lastToken = useRef<number | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const refresh = useCallback(() => setVersion(value => value + 1), []);
  const report = useCallback((error: unknown) => setError(errorMessage(error)), []);

  useEffect(() => {
    let active = true;
    void api.settings().then(value => { if (active) setSettings(value); })
      .catch(error => { if (active) report(error); });
    return () => { active = false; };
  }, [api, settingsRetry, report]);

  useEffect(() => { sound.current = settings?.sound; }, [settings]);
  useEffect(() => {
    let timer: number | undefined;
    const unsubscribe = api.changed(() => {
      if (timer !== undefined) return;
      timer = window.setTimeout(() => { timer = undefined; refresh(); }, 150);
    });
    return () => { window.clearTimeout(timer); unsubscribe(); };
  }, [api, refresh]);

  useEffect(() => {
    let active = true;
    void api.jobs().then(queue => {
      if (!active) return;
      if (sound.current?.enabled && queue.some(job => job.status === 'completed' && previous.current.has(job.id))) {
        playAlert(sound.current);
      }
      previous.current = new Set(queue.filter(isActive).map(job => job.id));
      setJobs(queue);
    }).catch(error => { if (active) { report(error); setJobs(jobs => jobs ?? []); } });
    return () => { active = false; };
  }, [api, version, report]);

  function showTool(kind: Workflow, path?: string, streamIndex?: number) {
    setDrafts(current => {
      const old = current[kind];
      if (old && path === undefined) return current;
      return { ...current, [kind]: { path, streamIndex, revision: (old?.revision ?? 0) + 1 } };
    });
    setWorkflow(kind);
    setUtility(undefined);
  }

  useEffect(() => {
    if (!initial || initial.token === lastToken.current) return;
    lastToken.current = initial.token;
    showTool(initial.page, initial.path, initial.streamIndex);
  }, [initial]);

  useEffect(() => {
    const title = heading.current;
    if (title && title.getBoundingClientRect().top < 0) title.scrollIntoView({ block: 'start' });
  }, [workflow, utility, selected]);

  function openJob(id: string) {
    setSelected(id);
    setUtility('queue');
  }

  function submitted(id: string) {
    previous.current.add(id);
    openJob(id);
    refresh();
  }

  const actions: ResultActions = {
    api, openJob, submitted, showTool, onQuickEdit, onAttach, projectName, report,
  };
  const active = jobs?.filter(isActive).length ?? 0;
  const latest = jobs?.[0];

  return <main className="subtitle-studio" aria-label="Subtitle Studio">
    <header className="ss-header ss-row">
      <h1 ref={heading}>Subtitle Studio</h1>
      <div className="ss-tools">
        {(Object.keys(utilities) as Utility[]).map(page => {
          const { icon, label } = utilities[page];
          return <button key={page} type="button" aria-label={label} title={label} className="ss-quiet"
            aria-pressed={page === utility} onClick={() => setUtility(page === utility ? undefined : page)}>
            <Icon name={icon} />
            {(page === 'queue' || page === 'outputs') && label}
            {page === 'queue' && active > 0 && <span className="ss-count">{active}</span>}
          </button>;
        })}
        <button type="button" onClick={() => onQuickEdit()}><Icon name="pencil" />Quick edit</button>
      </div>
    </header>
    <nav className="ss-workflows" aria-label="Subtitle workflows">
      {kinds.map(kind => <button key={kind} type="button" aria-pressed={!utility && workflow === kind}
        title={workflows[kind].hint} onClick={() => showTool(kind)}>
        <Icon name={workflows[kind].icon} />{workflows[kind].label}
      </button>)}
    </nav>
    {error && <Failure message={error} dismiss={() => setError('')} />}
    {kinds.map(kind => {
      const draft = drafts[kind];
      return draft && <div key={kind} hidden={!!utility || workflow !== kind}>
        <WorkflowForm key={draft.revision} kind={kind} api={api} settings={settings ?? defaultSettings}
          initialPath={draft.path} initialStream={draft.streamIndex} submitted={submitted} reset={() => showTool(kind, '')} />
      </div>;
    })}
    {!utility && latest && <button type="button" className="ss-latest" title={latest.input} onClick={() => openJob(latest.id)}>
      <Icon name={workflows[latest.kind].icon} /><strong>{workflows[latest.kind].label}</strong>
      <span className="ss-truncate">{filename(latest.input)}</span>
      <span data-status={latest.status}>{statusLabel(latest)}</span><Icon name="right" />
    </button>}
    {utility === 'queue' && <Queue jobs={jobs} selected={selected} close={() => setSelected('')} refresh={refresh} actions={actions} />}
    {utility === 'outputs' && <Outputs actions={actions} version={version} refresh={refresh} />}
    {utility === 'diagnostics' && <Diagnostics api={api} version={version} report={report} refresh={refresh} />}
    {settings ? <div hidden={utility !== 'settings'}>
      <FileSettings settings={settings} api={api} saved={setSettings} />
    </div> : utility === 'settings' && <button type="button" onClick={() => setSettingsRetry(value => value + 1)}>Reload file settings</button>}
  </main>;
}
