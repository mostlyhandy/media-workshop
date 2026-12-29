import { useState, type FormEvent } from 'react';
import {
  errorMessage, type Adjustment, type Conflict, type DesktopApi, type Engine, type Format,
  type Preprocessing, type Request, type Settings, type SubtitleInput, type Workflow,
} from '$lib/subtitles/contracts';
import { Icon } from '../Icon';
import { ConflictOptions, conflictLabels, Failure, Field, FileChoice, filename, workflows } from './controls';
import { EmbedOptions, emptyTrack, Filters, Recognition, TimingOptions } from './Options';
import { Source } from './Source';

const trackValues = (track: SubtitleInput): SubtitleInput => ({
  ...track, title: track.title?.trim() || undefined, language: track.language?.trim() || undefined,
});
const extension = (path: string) => filename(path).split('.').at(-1)?.toLowerCase();
const sourceFormat = (path: string) => extension(path) === 'ssa' ? 'ass' : extension(path);
const formats = { srt: 'SubRip (.srt)', vtt: 'WebVTT (.vtt)', ass: 'Advanced SubStation Alpha (.ass)' };

function timing(data: FormData): Adjustment {
  const number = (key: string) => Number(data.get(key));
  switch (data.get('mode')) {
    case 'target': {
      const firstMs = number('first') * 1000;
      const lastMs = number('last') * 1000;
      if (lastMs <= firstMs) throw new Error('The last cue must be later than the first cue.');
      return { mode: 'target', firstMs, lastMs };
    }
    case 'fps': return { mode: 'fps', sourceFps: number('sourceFps'), targetFps: number('targetFps') };
    default: return { mode: 'manual', offsetMs: number('offset'), speedFactor: number('speed') };
  }
}

export function WorkflowForm({ kind, api, settings, initialPath, initialStream, reset, submitted }: {
  kind: Workflow;
  api: DesktopApi;
  settings: Settings;
  initialPath?: string;
  initialStream?: number;
  reset: () => void;
  submitted: (id: string) => void;
}) {
  const [input, setInput] = useState(initialPath ?? '');
  const [output, setOutput] = useState('');
  const [format, setFormat] = useState<Format>(kind === 'convert' && sourceFormat(input) === 'srt' ? 'vtt' : 'srt');
  const [stream, setStream] = useState(initialStream === undefined ? '' : String(initialStream));
  const [tracks, setTracks] = useState<SubtitleInput[]>([emptyTrack]);
  const [video, setVideo] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const batch = kind === 'extract_batch';
  const extraction = kind === 'extract' || batch;
  const { fileHandling } = settings;
  const outputType = kind === 'embed' ? 'mkv' : kind === 'ocr' ? 'srt' : kind === 'convert' ? format : extension(input);
  const suffix = kind === 'embed' ? '.subbed' : kind === 'ocr' ? '.ocr' : kind === 'sync' ? '.synced' : kind === 'sdh_cleanup' ? '.cleaned' : '';
  const suggested = input && outputType ? filename(input).replace(/\.[^.]+$/, '') + suffix + '.' + outputType : undefined;
  const canRun = input && (kind !== 'embed' || tracks.every(track => track.path));

  function editInput(path: string) {
    setInput(path);
    setError('');
    if (path === input) return;
    setStream('');
    if (!extraction) setOutput('');
    if (kind === 'convert' && sourceFormat(path) === format) setFormat(format === 'srt' ? 'vtt' : 'srt');
  }

  function request(data: FormData): Request {
    const text = (key: string) => String(data.get(key) ?? '').trim();
    const list = (key: string) => text(key).split(',').map(item => item.trim()).filter(Boolean);
    const conflict = (text('conflict') || undefined) as Conflict | undefined;
    const write = { input, outputPath: output || undefined, conflict };
    switch (kind) {
      case 'extract':
      case 'extract_batch': {
        const options = { input, outputDir: output || undefined, format, conflict, namingTemplate: text('template') || undefined,
          languages: list('languages'), codecs: list('codecs'), forcedOnly: data.has('forced') };
        return kind === 'extract'
          ? { kind, ...options, streamIndex: stream ? Number(stream) : undefined }
          : { kind, ...options, recursive: data.has('recursive'), maxConcurrent: Number(data.get('concurrent')) };
      }
      case 'embed': return { kind, ...write, subtitles: [trackValues(tracks[0]!), ...tracks.slice(1).map(trackValues)] };
      case 'convert': return { kind, ...write, format };
      case 'sync': return { kind, ...write, video: video || undefined, adjustment: timing(data) };
      case 'quality_check': return { kind, input };
      case 'sdh_cleanup': return { kind, ...write, speakers: list('speakers') };
      case 'ocr': return { kind, ...write, engine: (text('engine') || undefined) as Engine | undefined,
        language: text('language'), preprocessing: text('preprocessing') as Preprocessing };
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canRun || pending) return;
    setError('');
    setPending(true);
    try {
      submitted(await api.submit(request(new FormData(event.currentTarget))));
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  return <form className="ss-workflow ss-panel" onSubmit={submit}>
    <Source api={api} kind={kind} input={input} change={editInput} stream={stream} select={setStream} onError={setError} />
    <div className="ss-options ss-stack">
      {kind === 'embed' && <EmbedOptions api={api} onError={setError} tracks={tracks} change={setTracks} />}
      {kind === 'sync' && <TimingOptions api={api} onError={setError} video={video} setVideo={setVideo} />}
      {kind === 'ocr' && <Recognition api={api} />}
      {kind === 'sdh_cleanup' && <>
        <Field label="Speaker names to remove"><input name="speakers" placeholder="Optional, e.g. John, Dr. Lee" /></Field>
        <p className="ss-note">Music symbols, explicit speaker tags and common cues like [applause] are removed automatically.</p>
      </>}
      {kind === 'quality_check' ? <>
        <h3>What the scan checks</h3>
        <ul className="ss-scan-list">
          {['Overlapping or invalid timestamps', 'Short cues and long lines', 'Empty text and encoding errors'].map(check =>
            <li key={check}><Icon name="tick" />{check}</li>)}
        </ul>
        <p className="ss-note">Review flagged cues and export a JSON report from the queue.</p>
      </> : <>
        <h3 className="ss-output-heading">Output</h3>
        <div className="ss-fields">
          {(extraction || kind === 'convert') && <Field label={extraction ? 'Text format' : 'Target format'}>
            <select value={format} onChange={event => {
              setFormat(event.target.value as Format);
              if (!extraction) setOutput('');
            }}>
              {Object.entries(formats).map(([value, label]) =>
                <option key={value} value={value} disabled={kind === 'convert' && value === sourceFormat(input)}>{label}</option>)}
            </select>
          </Field>}
          <Field label="Existing output">
            <select name="conflict">
              <option value="">{conflictLabels[fileHandling.conflictMode]} (default)</option>
              <ConflictOptions />
            </select>
          </Field>
        </div>
        <FileChoice api={api} value={output} onPick={setOutput} onError={setError} disabled={!extraction && !input}
          label={extraction ? 'Output folder' : 'Output file'}
          fallback={fileHandling.defaultOutputDir || (batch ? 'In the source folder' : 'Beside the source')}
          options={extraction ? { kind: 'directory' } : { kind: 'save', extensions: outputType ? [outputType] : undefined, suggested: output || suggested }} />
        {extraction && <>
          <p className="ss-note">Image tracks keep their original PGS or VobSub format.</p>
          <Filters batch={batch} stream={stream} select={setStream} template={fileHandling.namingTemplates.extract} />
        </>}
      </>}
      {error && <Failure message={error} dismiss={() => setError('')} />}
      <div className="ss-row ss-submit">
        <button type="button" className="ss-quiet" onClick={reset} disabled={pending}><Icon name="undo" />Reset</button>
        <button className="primary" disabled={!canRun || pending}><Icon name={workflows[kind].icon} />
          {pending ? 'Queuing…' : workflows[kind].action}</button>
      </div>
    </div>
  </form>;
}
