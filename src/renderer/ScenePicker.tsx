import { useEffect, useState } from 'react';
import type { Job } from '$lib/bridge';
import type { WorkspaceFilm } from '$lib/types/workspaceComposition.types';
import type { Project } from '$lib/project';
import { api } from './browser';
import { displayTime, type Attempt } from './workspace';

// Keep a running scan available when users visit another stage. A changed
// edit list, original or chapter schedule invalidates the proposed positions.
const scans = new Map<string, { inputs: string; id: string }>();

export function ScenePicker({ film, project, seek, apply, attempt }: {
  film: WorkspaceFilm;
  project: Project;
  seek: (time: number) => void;
  apply: (times: number[]) => void;
  attempt: Attempt;
}) {
  const key = project.id + '/' + film.id;
  const inputs = JSON.stringify([project.settings.format, film.clips, film.chapters.map((c) => c.anchor),
    project.composition.mediaAssets.map((a) => [a.id, a.fingerprint, a.linkedPath])]);
  const [job, setJob] = useState<Job>();
  const [picked, setPicked] = useState<number[]>([]);
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);
  const scan = scans.get(key);
  const id = scan?.inputs === inputs ? scan.id : undefined;
  const current = job?.id === id ? job : undefined;
  useEffect(() => {
    if (!id) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      try {
        const next = (await api.jobs()).find((row) => row.id === id);
        if (!active) return;
        setJob(next);
        setPicked(next?.suggestions ?? []);
        setError('');
        if (next?.state !== 'running') return;
      } catch (error) {
        if (!active) return;
        setError(String(error));
      }
      timer = setTimeout(refresh, 900);
    };
    void refresh();
    return () => { active = false; clearTimeout(timer); };
  }, [id]);
  const running = current?.state === 'running';
  return <div className="scene-picker">
    <div className="inline">
      <button disabled={starting || running} onClick={() => attempt(async () => {
        setStarting(true);
        try {
          const next = await api.scanScenes(project, film.id);
          scans.set(key, { inputs, id: next.id });
          setJob(next);
          setPicked([]);
        } finally { setStarting(false); }
      })}>{running ? 'Finding scenes…' : 'Find scene changes'}</button>
      {running ? <button onClick={() => attempt(() => api.cancel(current.id))}>Stop scan</button> :
        <span className="muted">Review cuts before adding chapters. Existing markers stay in place.</span>}
    </div>
    {(error || current?.error) && <p role="status" className="feedback warn">{error || current?.error}</p>}
    {current?.suggestions && (current.suggestions.length ? <>
      <div className="scene-list">{current.suggestions.map((at) =>
        <span key={at}><input type="checkbox" aria-label={'Include ' + displayTime(at)} checked={picked.includes(at)}
          onChange={(e) => setPicked(e.target.checked ? [...picked, at] : picked.filter((n) => n !== at))} />
          <button className="data" onClick={() => seek(at)}>Preview {displayTime(at)}</button></span>)}</div>
      <div className="inline">
        <button onClick={() => setPicked(picked.length ? [] : current.suggestions ?? [])}>
          {picked.length ? 'Clear selection' : 'Select all'}
        </button>
        <button className="primary" disabled={!picked.length} onClick={() => apply([...picked].sort((a,b) => a-b))}>
          Add selected chapters ({picked.length})
        </button>
      </div>
    </> : <p className="feedback">No new cuts fit between the current chapters. Try a time interval instead.</p>)}
  </div>;
}
