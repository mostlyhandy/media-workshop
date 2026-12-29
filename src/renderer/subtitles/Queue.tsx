import { useEffect, useState, type ReactNode } from 'react';
import type {
  Artifact, DesktopApi, Job, JobResult, QualityReport, RecentArtifact, Workflow,
} from '$lib/subtitles/contracts';
import { Icon } from '../Icon';
import { Failure, filename, workflows } from './controls';

export interface ResultActions {
  api: DesktopApi;
  showTool: (kind: Workflow, path?: string) => void;
  openJob: (id: string) => void;
  submitted: (id: string) => void;
  report: (error: unknown) => void;
  onQuickEdit: (path?: string) => void;
  onAttach?: (path: string) => void;
  projectName?: string;
}

const dateFormat = new Intl.DateTimeFormat(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
});
export const dateOf = (value: string) => isNaN(Date.parse(value)) ? value : dateFormat.format(new Date(value));
const count = (value: number, label: string) => value + ' ' + label + (value === 1 ? '' : 's');
const percent = (value: number) => Math.round(value * 100) + '%';
const seconds = (ms: number) => (ms / 1000).toFixed(3) + ' s';
export const isActive = (job: Job) => job.status === 'pending' || job.status === 'running';
const statuses = { pending: 'Queued', running: 'Running', completed: 'Complete', cancelled: 'Cancelled', failed: 'Failed' };
export function statusLabel(job: Job) {
  if (job.result?.kind === 'skipped') return 'Skipped';
  if (job.status === 'running') return 'Running · ' + Math.floor(job.progress) + '%';
  if (job.status === 'completed' && job.result && 'artifacts' in job.result) {
    if (job.result.failures.length) return job.result.artifacts.length ? 'Partial' : 'No tracks saved';
    if (!job.result.artifacts.length && job.result.skipped.length) return 'Skipped';
  }
  return statuses[job.status];
}

function MoreRows<T>({ rows, render }: { rows: T[]; render: (item: T, index: number) => ReactNode }) {
  const [limit, setLimit] = useState(50);
  return <>
    {rows.slice(0, limit).map(render)}
    {rows.length > limit && <button type="button" onClick={() => setLimit(limit + 50)}>Show more ({rows.length - limit} left)</button>}
  </>;
}

function Reveal({ path, actions }: { path: string; actions: ResultActions }) {
  return <button type="button" title={path} aria-label={'Reveal ' + filename(path)}
    onClick={() => void actions.api.reveal(path).catch(actions.report)}><Icon name="inspect" />Reveal</button>;
}

function Output({ item, actions }: { item: RecentArtifact | Artifact; actions: ResultActions }) {
  const { path, format, companion, language, cueCount } = item;
  const { onQuickEdit, onAttach, projectName } = actions;
  const image = format === 'sup' || format === 'vob_sub';
  const recent = 'jobId' in item ? item : undefined;
  const missing = recent && !recent.exists;
  return <article className="ss-output">
    <div className="ss-row">
      <div className="ss-output-info">
        <strong title={path}>{filename(path)}</strong>
        <p className="ss-note">{[format === 'vob_sub' ? 'VobSub' : format.toUpperCase(), language,
          cueCount !== undefined && count(cueCount, 'cue'), recent?.completedAt && dateOf(recent.completedAt)].filter(Boolean).join(' · ')}</p>
      </div>
      <div className="ss-checks">
        {missing ? <span className="warn">File missing</span> : <>
          {onAttach && !image && <button type="button" onClick={() => onAttach(path)} title={projectName}>
            <Icon name="disc" />Add to project</button>}
          {(format === 'srt' || format === 'vtt') && <button type="button" onClick={() => onQuickEdit(path)}>
            <Icon name="pencil" />Quick edit</button>}
          <button type="button" onClick={() => actions.showTool(image ? 'ocr' : 'quality_check', path)}>{image ? 'OCR' : 'Scan'}</button>
          <Reveal path={path} actions={actions} />
        </>}
        {recent?.quality && recent.qualityJobId && <button type="button" title="Open quality report"
          onClick={() => actions.openJob(recent.qualityJobId!)}>{recent.quality.score.toFixed(0)} / 100</button>}
        {recent && <button type="button" onClick={() => actions.openJob(recent.jobId)}>Job</button>}
      </div>
    </div>
    {companion && <div className="ss-row"><span title={companion}>{filename(companion)}</span>
      {!missing && <Reveal path={companion} actions={actions} />}</div>}
  </article>;
}

export function Outputs({ actions, version, refresh }: { actions: ResultActions; version: number; refresh: () => void }) {
  const [items, setItems] = useState<RecentArtifact[]>();
  const [search, setSearch] = useState('');
  const { api, report } = actions;
  useEffect(() => {
    let active = true;
    void api.artifacts().then(value => { if (active) setItems(value); })
      .catch(error => { if (active) { report(error); setItems([]); } });
    return () => { active = false; };
  }, [api, version, report]);
  const filtered = items?.filter(item => item.path.toLowerCase().includes(search.trim().toLowerCase()));
  return <section className="ss-panel ss-page">
    <div className="ss-row">
      <h2>Recent outputs</h2>
      <div className="ss-checks">
        <input type="search" aria-label="Search outputs" placeholder="Find an output" value={search} onChange={event => setSearch(event.target.value)} />
        <button type="button" onClick={refresh}>Refresh</button>
      </div>
    </div>
    {filtered?.length ? <MoreRows rows={filtered} render={item => <Output key={item.path} item={item} actions={actions} />} />
      : <p className="ss-empty">{!items ? 'Loading outputs…' : search ? 'No matching files.' : 'Completed subtitle files will appear here.'}</p>}
  </section>;
}

function ScanReport({ report, id, actions }: { report: QualityReport; id: string; actions: ResultActions }) {
  const [issue, setIssue] = useState('');
  const [saved, setSaved] = useState('');
  const filtered = report.issues.filter(item => !issue || item.type === issue);
  async function exportReport() {
    const path = await actions.api.pick({ kind: 'save', extensions: ['json'], suggested: filename(report.input) + '.quality.json' });
    if (!path) return;
    await actions.api.exportQuality(id, path);
    setSaved(path);
  }
  return <div className="ss-stack">
    <div className="ss-row">
      <div className="ss-score">
        <strong>{report.score.toFixed(0)} / 100</strong>
        <p>{count(report.cueCount, 'cue')} · {count(report.issues.length, 'issue')}</p>
      </div>
      <div className="ss-checks">
        {report.issues.length > 0 && <select aria-label="Issue type" value={issue} onChange={event => setIssue(event.target.value)}>
          <option value="">All issues</option>
          {[...new Set(report.issues.map(row => row.type))].map(type =>
            <option key={type} value={type}>{type.replaceAll('_', ' ')}</option>)}
        </select>}
        <button type="button" onClick={() => void exportReport().catch(actions.report)}><Icon name="save" />Export JSON</button>
      </div>
    </div>
    {saved && <p role="status">Report saved to {saved}</p>}
    {filtered.length > 0 && <div className="ss-report">
      <MoreRows rows={filtered} render={(row, i) => <div key={i}>
        <strong>Cue {row.index + 1} · {row.description}</strong>
        <span className="ss-note">{seconds(row.startMs)} – {seconds(row.endMs)}</span>
        {row.preview && <p>{row.preview}</p>}
      </div>} />
    </div>}
  </div>;
}

function RecognitionReport({ result }: { result: Extract<JobResult, { kind: 'ocr' }> }) {
  const [review, setReview] = useState(false);
  const frames = result.frames.filter(frame => !review || !frame.text || frame.confidence < 0.8);
  return <>
    <div className="ss-score"><strong>{result.score.toFixed(0)} / 100</strong>
      <p>{percent(result.artifact.confidence ?? 0)} average confidence · {result.lowConfidence} low confidence · {result.empty} empty</p>
    </div>
    <details>
      <summary>OCR frames ({result.frames.length})</summary>
      <label><input type="checkbox" checked={review} onChange={event => setReview(event.target.checked)} />Only empty or low-confidence frames</label>
      <div className="ss-report">
        <MoreRows rows={frames} render={frame => <div key={frame.index}>
          <strong>{seconds(frame.startMs)} – {seconds(frame.endMs)} · {percent(frame.confidence)} · {frame.engine}</strong>
          <p>{frame.text || 'No text recognized'}</p>
        </div>} />
        {!frames.length && <p>No frames need review.</p>}
      </div>
    </details>
  </>;
}

function Results({ result, id, actions }: { result: JobResult; id: string; actions: ResultActions }) {
  switch (result.kind) {
    case 'skipped': return <p className="ss-note">{result.message}</p>;
    case 'quality_check': return <ScanReport report={result.report} id={id} actions={actions} />;
    case 'extract':
    case 'extract_batch': return <>
      <p>{count(result.artifacts.length, 'track')} extracted · {count(result.scanned, 'file')} scanned
        {result.failures.length > 0 && <strong className="warn"> · {result.failures.length} failed</strong>}
        {result.skipped.length > 0 && ' · ' + result.skipped.length + ' skipped'}</p>
      <MoreRows rows={[...result.failures, ...result.skipped]} render={(item, i) =>
        <p key={i} className="warn" title={item.path}>{filename(item.path)} · {item.message}</p>} />
      <MoreRows rows={result.artifacts} render={item => <Output key={item.path} item={item} actions={actions} />} />
    </>;
    case 'embed': return <div className="ss-row">
      <p title={result.output}>{filename(result.output)} · {count(result.streamsAdded, 'track')} added</p>
      <Reveal path={result.output} actions={actions} />
    </div>;
    default: return <>
      {result.kind === 'convert' && <p>{result.sourceFormat.toUpperCase()} to {result.artifact.format.toUpperCase()} · {seconds(result.durationMs)}</p>}
      {result.kind === 'sync' && <p>{seconds(result.startMs)} – {seconds(result.endMs)} · {result.speedFactor.toFixed(6)}× · {result.offsetMs.toFixed(1)} ms offset
        {result.videoDuration && ' · Video ' + result.videoDuration.toFixed(2) + ' s'}</p>}
      {result.kind === 'sdh_cleanup' && <p>{count(result.markers, 'marker')} removed · {result.changed} of {result.original} cues changed · {result.removed} removed</p>}
      <Output item={result.artifact} actions={actions} />
      {result.kind === 'ocr' && <RecognitionReport result={result} />}
    </>;
  }
}

function JobDetails({ job, actions, close }: { job: Job; actions: ResultActions; close: () => void }) {
  const [busy, setBusy] = useState(false);
  async function update() {
    setBusy(true);
    try {
      if (isActive(job)) await actions.api.cancel(job.id);
      else if (job.resumable) actions.submitted(await actions.api.resume(job.id));
    } catch (error) {
      actions.report(error);
    } finally {
      setBusy(false);
    }
  }
  return <section className="ss-panel ss-page ss-stack" aria-label="Job details" data-job-id={job.id}>
    <div className="ss-row">
      <h2>{workflows[job.kind].title}</h2>
      <div className="ss-checks">
        <strong role="status" data-status={job.status}>{statusLabel(job)}</strong>
        {(isActive(job) || job.resumable) && <button type="button" disabled={busy} onClick={() => void update()}>
          {isActive(job) ? 'Cancel job' : 'Resume OCR'}</button>}
        <button type="button" aria-label="Close job details" className="ss-quiet" onClick={close}><Icon name="close" /></button>
      </div>
    </div>
    <details className="ss-meta">
      <summary title={job.input}>{filename(job.input)} · {dateOf(job.createdAt)}</summary>
      <p>Input · {job.input}</p>
      {job.output && <p>Output · {job.output}</p>}
      {job.startedAt && <p>Started · {dateOf(job.startedAt)}</p>}
      {job.completedAt && <p>Finished · {dateOf(job.completedAt)}</p>}
      {job.parentId && <button type="button" onClick={() => actions.openJob(job.parentId!)}>Previous attempt</button>}
    </details>
    {isActive(job) && <div><p>{job.phase}</p><progress aria-label="Job progress" max={100} value={job.progress} /></div>}
    {job.status === 'cancelled' && job.phase !== 'Cancelled' && <p className="ss-phase">{job.phase}</p>}
    {job.error && <Failure message={job.error} />}
    {job.result && <Results id={job.id} result={job.result} actions={actions} />}
    {job.previousResult !== undefined && <details><summary>Earlier version result</summary><pre>{JSON.stringify(job.previousResult, null, 2)}</pre></details>}
  </section>;
}

export function Queue({ jobs, selected, close, refresh, actions }: {
  jobs?: Job[];
  selected: string;
  close: () => void;
  refresh: () => void;
  actions: ResultActions;
}) {
  const [filter, setFilter] = useState('');
  const [search, setSearch] = useState('');
  const [older, setOlder] = useState<Job>();
  const { api, report } = actions;
  const queued = jobs?.find(job => job.id === selected);
  const current = queued ?? (older?.id === selected ? older : undefined);
  useEffect(() => {
    if (!selected || queued) return;
    let active = true;
    void api.job(selected).then(job => { if (active) setOlder(job); }).catch(error => { if (active) report(error); });
    return () => { active = false; };
  }, [api, queued, selected, report]);
  const filtered = jobs?.filter(job => (!filter || filter === job.status || (filter === 'active' && isActive(job)))
    && job.input.toLowerCase().includes(search.trim().toLowerCase()));
  return <div className="ss-stack">
    {current && <JobDetails key={current.id} job={current} actions={actions} close={close} />}
    <section className="ss-panel ss-page">
      <div className="ss-row">
        <h2>Queue &amp; history</h2>
        <div className="ss-checks">
          <input type="search" aria-label="Search jobs" placeholder="Find a file" value={search} onChange={event => setSearch(event.target.value)} />
          <select aria-label="Filter jobs" value={filter} onChange={event => setFilter(event.target.value)}>
            <option value="">All jobs</option><option value="active">Active</option>
            <option value="completed">Complete</option><option value="failed">Failed</option><option value="cancelled">Cancelled</option>
          </select>
          <button type="button" onClick={refresh}>Refresh</button>
        </div>
      </div>
      {filtered?.length ? <div className="ss-jobs"><MoreRows rows={filtered} render={job =>
        <button type="button" className="ss-job" title={job.input} key={job.id} aria-pressed={job.id === selected} onClick={() => actions.openJob(job.id)}>
          <Icon name={workflows[job.kind].icon} /><span className="ss-truncate">{filename(job.input)}</span>
          <span>{workflows[job.kind].label}</span><span className="ss-note">{dateOf(job.createdAt)}</span>
          <span data-status={job.status}>{statusLabel(job)}</span><Icon name="right" />
        </button>} /></div> : <p className="ss-empty">{!jobs ? 'Loading jobs…' : jobs.length ? 'No matching jobs.' : 'Submitted jobs will appear here.'}</p>}
    </section>
  </div>;
}
