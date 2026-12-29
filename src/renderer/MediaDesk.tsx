import { createPortal } from 'react-dom';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Job, RecentMedia } from '$lib/bridge';
import type { WorkspaceMediaAsset } from '$lib/types/workspaceComposition.types';
import { api, message } from './browser';
import { Icon } from './Icon';
import { Sleeve } from './JewelCase';
import { discStatus, opticalJob } from './disc-status';
import { displayTime, type Attempt } from './workspace';

export function Still({ path, time }: { path: string; time: number }) {
  const holder = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [image, setImage] = useState('');
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    });
    observer.observe(holder.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    let active = true;
    setImage('');
    if (!visible) return;
    void api.frameUrl(path, time).then((url) => { if (active) setImage(url); }, () => {});
    return () => { active = false; };
  }, [visible, path, time]);
  return <span ref={holder} className="workshop-still">{image ? <img alt="" src={image} /> : <Icon name="play" />}</span>;
}

export function Modal({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = ref.current!;
    node.showModal();
    return () => node.close();
  }, []);
  return createPortal(<dialog className="workshop-dialog" aria-label={title} ref={ref}
    onKeyDown={event => event.stopPropagation()}
    onCancel={event => { event.preventDefault(); close(); }} onClick={(event) => { if (event.target === ref.current) close(); }}>
    <div>
      <div className="panel-bar"><h2>{title}</h2><button onClick={close}>Close</button></div>
      {children}
    </div>
  </dialog>, document.body);
}

export type Destination = 'inspect' | 'convert' | 'disc' | 'subtitles';
export function SendMedia({ assets, projectName, close, send }: {
  assets: WorkspaceMediaAsset[]; projectName?: string; close: () => void;
  send: (to: Destination, assets: WorkspaceMediaAsset[]) => void;
}) {
  const first = assets[0]!;
  return <Modal title="Use this media" close={close}>
    <div className="source-banner">
      <Still path={first.linkedPath} time={Math.floor(first.sourceDurationUs / 4)} />
      <div><h3>{first.displayName}</h3>
        <p>{assets.length > 1 ? 'and ' + (assets.length - 1) + ' more' : displayTime(first.sourceDurationUs).split('.')[0]}</p>
      </div>
    </div>
    <div className="send-options">
      <button className="primary" onClick={() => send('disc', assets)}><Icon name="disc" />
        {projectName ? 'Add to ' + projectName : 'Make a video DVD'}</button>
      <button onClick={() => send('inspect', assets)}><Icon name="guide" />Inspect tracks</button>
      <button onClick={() => send('convert', assets)}><Icon name="flip" />Convert to MKV</button>
      {assets.some((asset) => asset.subtitleSourceStreams.some((s) => s.supportedText || /dvd_subtitle|hdmv_pgs_subtitle/.test(s.codec))) &&
        <button onClick={() => send('subtitles', assets)}><Icon name="type" />Extract subtitles</button>}
    </div>
  </Modal>;
}

export function MediaDesk({ choose, busy, attempt, reopen }: {
  choose: () => void; busy: boolean; attempt: Attempt; reopen: (asset: WorkspaceMediaAsset) => void;
}) {
  const [recent, setRecent] = useState<RecentMedia[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void api.recentMedia().then((rows) => { if (active) setRecent(rows); },
      () => { if (active) setError('Could not load recent videos. Choose a video to start.'); });
    return () => { active = false; };
  }, []);
  return <>
    <section className="workshop-deck">
      <Sleeve />
      <div>
        <h1>Drop videos here</h1>
        <p>Check tracks, extract subtitles, convert files or make a DVD.</p>
        <button className="primary" disabled={busy} onClick={choose}>
          <Icon name="add" />{busy ? 'Working…' : 'Choose videos'}
        </button>
      </div>
    </section>
    {error && <p role="status">{error}</p>}
    {!!recent.length && <section className="recent-media">
      <div className="stage-header"><h2>Recent videos</h2>
        <button title="Remove the list only. Your videos stay on disk." disabled={busy}
          onClick={() => attempt(async () => { await api.clearRecentMedia(); setRecent([]); })}>Clear list</button>
      </div>
      <div className="contact-sheet">{recent.map(({ path, name, duration }) =>
        <button key={path} title={path} disabled={busy}
          onClick={() => attempt(async () => reopen(await api.importMedia(path)))}>
          <Still path={path} time={Math.floor(duration / 4)} />
          <span className="timecode">{displayTime(duration).split('.')[0]}</span>
          <strong>{name}</strong>
        </button>)}</div>
    </section>}
  </>;
}

function requirements(tools: Record<string, boolean>) {
  if (api.externalBuild) return tools.ffmpeg && tools.ffprobe ? []
    : ['Choose FFmpeg in Advanced media tools, then quit and reopen the app.'];
  const missing: string[] = [];
  if (!tools.ffmpeg || !tools.ffprobe) missing.push('Install FFmpeg with ffprobe to open and convert videos.');
  if (!tools.dvdauthor || (!tools.nativeSubpictures && !tools.spumux)) missing.push('Install dvdauthor with spumux to build DVDs.');
  if (!tools.nativeIso && !tools.mkisofs && !tools.genisoimage) missing.push('Install mkisofs or genisoimage to create DVD images.');
  if (!tools['7zz'] && !tools['7z'] && !tools.tar) missing.push('Install 7-Zip to open DVD images.');
  return missing;
}

export function Activity({ attempt, watch, openMediaTools }: { attempt: Attempt; watch?: string; openMediaTools: () => void }) {
  const [visible, setVisible] = useState(false);
  const [dismissed, setDismissed] = useState<string>();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [latest, setLatest] = useState<Job | null>(null);
  const [missing, setMissing] = useState<string[]>();
  const [problem, setProblem] = useState('');
  const [optional, setOptional] = useState<string[]>([]);
  const check = () => void api.tools().then((tools) => {
    setMissing(requirements(tools));
    setOptional(api.externalBuild ? [
      ...(!tools.dvdauthor ? ['Choose FFmpeg + DVD for DVD authoring and VobSub images.'] : []),
      ...(!tools.dvdReader ? ['DVD extraction and complex menu previews need dvdvideo support.'] : []),
    ] : []);
  },
    error => setMissing([message(error) || 'Could not check media tools. Try checking again.']));
  useEffect(check, []);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      let next: Job | null = null;
      try {
        const list = visible ? await api.jobs() : null;
        next = list ? list[0] ?? null : await api.activity();
        if (!active) return;
        if (list) setJobs(list);
        setLatest((old) => old?.id === next?.id && old?.state === next?.state && old?.progress === next?.progress ? old : next);
        setProblem('');
      } catch (error) {
        if (active) setProblem(String(error));
      }
      if (active) timer = setTimeout(refresh, visible || next?.state === 'running' ? 800 : 2500);
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [visible, watch]);
  const running = latest?.state === 'running';
  const warning = !!missing?.length || !!problem;
  const exporting = latest && latest.id === watch && latest.id !== dismissed;
  const progress = latest && !opticalJob(latest.kind) ? Math.floor(latest.progress * 100) : undefined;
  return <>
    {running && <progress className="workshop-progress" max={100} value={progress}
      aria-label={discStatus(latest).title} />}
    {exporting && !visible && createPortal(<div className="export-status" role="status">
      <button onClick={() => setVisible(true)}>
        <Icon name="activity" />{discStatus(latest).title}{running && progress !== undefined && ' · ' + progress + '%'}
      </button>
      {latest.state === 'done' && latest.output && <button onClick={() => attempt(() => api.revealOutput(latest.id))}>
        {api.macTitleBar ? 'Show in Finder' : 'Show in folder'}
      </button>}
      <button aria-label="Dismiss export status" onClick={() => setDismissed(latest.id)}><Icon name="close" /></button>
    </div>, document.body)}
    <button className="activity-toggle" aria-label="Activity and media tools"
      title={warning ? 'Check media tools' : latest ? discStatus(latest).title : 'Activity and media tools'}
      onClick={() => setVisible(true)}>
      {running && progress !== undefined ? <span className="workshop-percent">{progress}%</span> : <Icon name="activity" />}
      {(warning || running && progress === undefined) && <i className={running ? 'active' : ''} />}
    </button>
    {warning && !visible && <button className="setup-warning" onClick={() => setVisible(true)}>Check setup</button>}
    {visible && <Modal title="Activity" close={() => setVisible(false)}>
      <section className="setup-report">
        <div className="actions">
          <strong>{!missing ? 'Checking media tools…' : missing.length ? 'Setup needed' : optional.length ? 'Movie tools ready' : 'Media tools ready'}</strong>
          <button onClick={check}>Check again</button>
        </div>
        {(missing?.length === 0 ? optional : missing)?.map((line) => <p key={line}>{line}</p>)}
        {api.externalMediaAvailable && <button onClick={() => { setVisible(false); openMediaTools(); }}>
          <Icon name="settings" /> Advanced media tools
        </button>}
      </section>
      {problem && <p className="feedback warn">{problem}</p>}
      {!jobs.length && <p className="feedback muted">Conversions, DVD jobs and scene scans will appear here.</p>}
      {jobs.map((job) => <article key={job.id} className="activity-row">
        <div className="actions"><strong>{discStatus(job).title}</strong>
          {job.state === 'done' && job.output && ['mp4', 'collection', 'author', 'extract', 'convert'].includes(job.kind) &&
            <button onClick={() => { setVisible(false); attempt(() => api.revealOutput(job.id)); }}>
              {api.macTitleBar ? 'Show in Finder' : 'Show in folder'}
            </button>}
          {job.state === 'running' && <button onClick={() => attempt(() => api.cancel(job.id))}>Cancel task</button>}
        </div>
        {job.state === 'running' && <progress max={1} value={opticalJob(job.kind) ? undefined : job.progress} />}
        <p className={job.error ? 'warn' : 'muted'}>{job.error ?? job.output ?? job.logs.at(-1)}</p>
      </article>)}
    </Modal>}
  </>;
}
