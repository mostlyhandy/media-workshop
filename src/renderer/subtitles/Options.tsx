import { useEffect, useId, useState } from 'react';
import {
  errorMessage, imageExtensions, subtitleExtensions, videoExtensions,
  type Adjustment, type DesktopApi, type OcrCapability, type SubtitleInput,
} from '$lib/subtitles/contracts';
import { Icon } from '../Icon';
import { Failure, Field, FileChoice, filename, PickButton } from './controls';

type PickerProps = { api: DesktopApi; onError: (message: string) => void };

export const emptyTrack: SubtitleInput = { path: '', default: false, forced: false };

export function EmbedOptions({ api, onError, tracks, change }: PickerProps & {
  tracks: SubtitleInput[];
  change: (tracks: SubtitleInput[]) => void;
}) {
  return <>
    <div className="ss-row"><h3>Subtitle tracks</h3>
      <button type="button" onClick={() => change([...tracks, emptyTrack])}><Icon name="add" />Add track</button>
    </div>
    {tracks.map((track, index) => {
      const update = (values: Partial<SubtitleInput>) => change(tracks.map((item, i) => i === index ? { ...item, ...values } : item));
      const label = (track.path ? 'Change' : 'Choose') + ' subtitle ' + (index + 1);
      return <fieldset key={index} className="ss-track" aria-label={'Track ' + (index + 1)}>
        <div className="ss-row">
          <PickButton api={api} options={{ kind: 'file', extensions: [...subtitleExtensions, ...imageExtensions] }}
            onPick={path => update({ path })} onError={onError} label={label} title={track.path || label}>
            <Icon name="captions" /><span className="ss-truncate">{track.path ? filename(track.path) : label}</span>
          </PickButton>
          {tracks.length > 1 && <button type="button" aria-label={'Remove track ' + (index + 1)}
            onClick={() => change(tracks.filter((_, i) => i !== index))}><Icon name="close" /></button>}
        </div>
        <div className="ss-fields">
          <Field label="Language"><input placeholder="eng" maxLength={3} pattern="[a-zA-Z]{2,3}" title="Two or three letters" value={track.language ?? ''}
            onChange={event => update({ language: event.target.value })} /></Field>
          <Field label="Track title"><input placeholder="Optional" value={track.title ?? ''}
            onChange={event => update({ title: event.target.value })} /></Field>
        </div>
        <div className="ss-checks">
          <label><input type="checkbox" checked={track.forced} onChange={event => update({ forced: event.target.checked })} />Forced</label>
          <label><input type="checkbox" checked={track.default} onChange={event => update({ default: event.target.checked })} />Default</label>
        </div>
      </fieldset>;
    })}
  </>;
}

export function TimingOptions({ api, onError, video, setVideo }: PickerProps & {
  video: string;
  setVideo: (path: string) => void;
}) {
  const [mode, setMode] = useState<Adjustment['mode']>('manual');
  return <>
    <Field label="Timing mode">
      <select name="mode" value={mode} onChange={event => setMode(event.target.value as Adjustment['mode'])}>
        <option value="manual">Offset and speed</option>
        <option value="target">First and last cue</option>
        <option value="fps">Frame rate</option>
      </select>
    </Field>
    <fieldset className="ss-fields" hidden={mode !== 'manual'} disabled={mode !== 'manual'}>
      <Field label="Offset (ms)"><input name="offset" type="number" step="any" defaultValue="0" required /></Field>
      <Field label="Speed factor"><input name="speed" type="number" step="any" min="0.000001" defaultValue="1" required /></Field>
    </fieldset>
    {mode === 'manual' && <p className="ss-note">Use a negative offset for earlier subtitles or a positive one for later.</p>}
    <fieldset className="ss-fields" hidden={mode !== 'target'} disabled={mode !== 'target'}>
      <Field label="First cue (s)"><input name="first" type="number" step="any" min="0" defaultValue="0" required /></Field>
      <Field label="Last cue (s)"><input name="last" type="number" step="any" min="0.001" required /></Field>
    </fieldset>
    <fieldset className="ss-fields" hidden={mode !== 'fps'} disabled={mode !== 'fps'}>
      <Field label="Source FPS"><input name="sourceFps" type="number" step="any" min="0.000001" defaultValue="23.976" required /></Field>
      <Field label="Target FPS"><input name="targetFps" type="number" step="any" min="0.000001" defaultValue="25" required /></Field>
    </fieldset>
    <FileChoice label="Reference video" value={video} onPick={setVideo} api={api} options={{ kind: 'file', extensions: videoExtensions }}
      onError={onError} fallback="Optional · compare duration" />
  </>;
}

export function Recognition({ api }: { api: DesktopApi }) {
  const [capabilities, setCapabilities] = useState<OcrCapability[]>();
  const [engine, setEngine] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const languages = useId();
  useEffect(() => {
    let active = true;
    setError('');
    setCapabilities(undefined);
    void api.capabilities().then(value => { if (active) setCapabilities(value); })
      .catch(error => { if (active) setError(errorMessage(error)); });
    return () => { active = false; };
  }, [api, retry]);
  const available = capabilities?.filter(item => item.available && (!engine || engine === item.engine));
  return <>
    <div className="ss-fields">
      <Field label="OCR engine"><select name="engine" value={engine} onChange={event => setEngine(event.target.value)}>
        <option value="">Automatic</option>
        {capabilities?.map(item => <option key={item.engine} disabled={!item.available} value={item.engine}>
          {item.label}{!item.available && ' (unavailable)'}</option>)}
      </select></Field>
      <Field label="Language code"><input list={languages} name="language" required defaultValue="eng" /></Field>
      <datalist id={languages}>{[...new Set(available?.flatMap(item => item.languages))].sort().map(code => <option key={code} value={code} />)}</datalist>
      <Field label="Preprocessing"><select name="preprocessing">
        <option value="auto">Automatic</option><option value="minimal">Minimal</option><option value="subtitle">Subtitle</option>
        <option value="aggressive">Aggressive</option><option value="none">None</option>
      </select></Field>
    </div>
    {error && <Failure message={error} />}
    {capabilities && !available?.length && <p className="ss-note" role="status">No recognition engine available. Check engine availability below.</p>}
    <details>
      <summary>Engine availability</summary>
      <div className="ss-stack">
        {!capabilities && !error && <p role="status">Checking engines…</p>}
        {capabilities?.map(item => <p key={item.engine}>
          <strong>{item.label}{item.accelerated && ' · Accelerated'}</strong><br />
          {item.available ? item.languages.join(', ') || 'Available' : item.reason || 'Unavailable'}
        </p>)}
        <button type="button" onClick={() => { setEngine(''); setRetry(retry + 1); }}>Check again</button>
      </div>
    </details>
  </>;
}

export function Filters({ batch, stream, select, template }: {
  batch: boolean;
  stream: string;
  select: (value: string) => void;
  template: string;
}) {
  return <>
    {batch && <div className="ss-fields">
      <Field label="Parallel extractions"><input name="concurrent" type="number" min={1} max={10} required defaultValue="4" /></Field>
      <label><input name="recursive" type="checkbox" />Include subfolders</label>
    </div>}
    <details>
      <summary>Track filters and naming</summary>
      <div className="ss-stack">
        {!batch && <Field label="Stream index"><input type="number" min={0} step={1} value={stream}
          placeholder="First match" onChange={event => select(event.target.value)} /></Field>}
        {stream && <p className="ss-note">Clear the stream index to filter tracks.</p>}
        <fieldset className="ss-fields" disabled={!!stream}>
          <Field label="Languages"><input name="languages" placeholder="Any, or eng, spa" /></Field>
          <Field label="Codecs"><input name="codecs" placeholder="Any, or subrip, ass" /></Field>
          <label><input name="forced" type="checkbox" />Forced tracks only</label>
        </fieldset>
        <Field label="Naming template"><input name="template" placeholder={template} /></Field>
        <p className="ss-note">{'{basename} · {language} · {title} · {codec} · {index} · {format}'}</p>
      </div>
    </details>
  </>;
}
