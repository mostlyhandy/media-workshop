import { useEffect, useState, type FormEvent } from 'react';
import {
  defaultSettings, errorMessage, type Conflict, type DesktopApi, type Diagnostic, type Settings,
} from '$lib/subtitles/contracts';
import { Icon } from '../Icon';
import { ConflictOptions, Failure, Field, FileChoice, filename } from './controls';
import { dateOf } from './Queue';

const tones = { bell: 760, chime: 980, soft: 520 };

export function playAlert(sound: Settings['sound']) {
  if (!sound.volume || !window.AudioContext) return;
  try {
    const context = new AudioContext();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const start = context.currentTime;
    oscillator.frequency.value = tones[sound.completionSound as keyof typeof tones] ?? tones.soft;
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(sound.volume / 500, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.38);
    oscillator.connect(gain).connect(context.destination);
    oscillator.onended = () => void context.close();
    oscillator.start();
    oscillator.stop(start + 0.4);
  } catch {
    // Audio playback is optional and must never interrupt a job update.
  }
}

type Templates = Settings['fileHandling']['namingTemplates'];
const names = { extract: 'Extraction', ocr: 'Image to text', sync: 'Timing', convert: 'Conversion' } satisfies Record<keyof Templates, string>;

export function FileSettings({ api, settings, saved }: {
  api: DesktopApi;
  settings: Settings;
  saved: (value: Settings) => void;
}) {
  const [draft, setDraft] = useState(settings);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const { fileHandling, sound, advanced } = draft;
  const { namingTemplates } = fileHandling;
  function change(patch: Partial<Settings>) {
    setDraft({ ...draft, ...patch });
    setMessage('');
    setError('');
  }
  function files(patch: Partial<Settings['fileHandling']>) {
    change({ fileHandling: { ...fileHandling, ...patch } });
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setMessage('');
    setBusy(true);
    try {
      const { extract, ocr, sync, convert } = namingTemplates;
      const value = await api.saveSettings({ ...draft, fileHandling: {
        ...fileHandling, subfolderName: fileHandling.subfolderName.trim(),
        namingTemplates: { extract: extract.trim(), ocr: ocr.trim(), sync: sync.trim(), convert: convert.trim() },
      } });
      saved(value);
      setDraft(value);
      setMessage('Settings saved.');
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return <form onSubmit={save} className="ss-panel ss-page ss-stack">
    <h2>File settings</h2>
    <fieldset className="ss-preferences" disabled={busy}>
      <div className="ss-stack">
        <FileChoice label="Default output folder" value={fileHandling.defaultOutputDir}
          onPick={defaultOutputDir => files({ defaultOutputDir })} api={api} options={{ kind: 'directory' }}
          onError={setError} fallback="Beside the source" />
        <div className="ss-fields">
          <Field label="Existing output">
            <select value={fileHandling.conflictMode} onChange={event => files({ conflictMode: event.target.value as Conflict })}>
              <ConflictOptions />
            </select>
          </Field>
          <Field label="Backup subfolder"><input required value={fileHandling.subfolderName}
            onChange={event => files({ subfolderName: event.target.value })} /></Field>
        </div>
        <h3>Queue</h3>
        <div className="ss-fields">
          <Field label="Concurrent jobs"><input type="number" min="1" max="10" step="1" required value={advanced.concurrentJobsLimit || ''}
            onChange={event => change({ advanced: { concurrentJobsLimit: Number(event.target.value) } })} /></Field>
          <label><input type="checkbox" checked={sound.enabled} onChange={event => change({ sound: { ...sound, enabled: event.target.checked } })} />Play on completion</label>
        </div>
        <div className="ss-fields">
          <Field label="Sound">
            <select value={Object.hasOwn(tones, sound.completionSound) ? sound.completionSound : 'soft'}
              onChange={event => change({ sound: { ...sound, completionSound: event.target.value } })}>
              <option value="soft">Soft</option><option value="bell">Bell</option><option value="chime">Chime</option>
            </select>
          </Field>
          <Field label={'Volume · ' + sound.volume + '%'}><input type="range" min="0" max="100" value={sound.volume}
            onChange={event => change({ sound: { ...sound, volume: Number(event.target.value) } })} /></Field>
          <button type="button" onClick={() => playAlert(sound)}><Icon name="sound" />Preview sound</button>
        </div>
      </div>
      <div className="ss-stack">
        <h3>Naming templates</h3>
        {(Object.keys(names) as (keyof Templates)[]).map(key => <Field key={key} label={names[key]}>
          <input value={namingTemplates[key]} required spellCheck={false}
            onChange={event => files({ namingTemplates: { ...namingTemplates, [key]: event.target.value } })} />
        </Field>)}
        <p className="ss-note">{'Use {basename} and {format} for any file. Extraction also supports {language}, {title}, {codec} and {index}. OCR supports {language}.'}</p>
      </div>
    </fieldset>
    {error && <Failure message={error} />}
    <div className="ss-row ss-submit">
      <button type="button" disabled={busy} onClick={() => {
        change({ ...defaultSettings, appearance: settings.appearance });
        setMessage('Defaults loaded. Save to apply.');
      }}>Reset defaults</button>
      {message && <p role="status">{message}</p>}
      <button className="primary" disabled={busy}>{busy ? 'Saving…' : 'Save settings'}</button>
    </div>
  </form>;
}

export function Diagnostics({ api, version, report, refresh }: {
  api: DesktopApi;
  version: number;
  report: (error: unknown) => void;
  refresh: () => void;
}) {
  const [logs, setLogs] = useState<Diagnostic[]>();
  const [level, setLevel] = useState('');
  const [search, setSearch] = useState('');
  const [saved, setSaved] = useState('');
  useEffect(() => {
    let active = true;
    void api.diagnostics().then(events => { if (active) setLogs(events); })
      .catch(error => { if (active) { report(error); setLogs([]); } });
    return () => { active = false; };
  }, [api, version, report]);
  async function exportLogs() {
    const path = await api.pick({ kind: 'save', extensions: ['json'], suggested: 'session-diagnostics.json' });
    if (!path) return;
    await api.exportDiagnostics(path);
    setSaved(path);
  }
  const matches = logs?.filter(row => (!level || level === row.level) && row.message.toLowerCase().includes(search.trim().toLowerCase()));
  return <section className="ss-panel ss-page ss-stack">
    <div className="ss-row">
      <h2>Diagnostics</h2>
      <div className="ss-checks">
        <input type="search" aria-label="Search diagnostics" placeholder="Search messages" value={search}
          onChange={event => setSearch(event.target.value)} />
        <select aria-label="Level" value={level} onChange={event => setLevel(event.target.value)}>
          <option value="">All levels</option><option value="info">Info</option><option value="warning">Warning</option><option value="error">Error</option>
        </select>
        <button type="button" disabled={!logs?.length} onClick={() => void exportLogs().catch(report)}><Icon name="save" />Export all</button>
        <button type="button" disabled={!logs?.length} onClick={() => void api.clearDiagnostics().then(refresh).catch(report)}>Clear</button>
      </div>
    </div>
    {saved && <p role="status" title={saved}>Saved {filename(saved)}</p>}
    {matches?.length ? <table>
      <thead><tr><th>Time</th><th>Level</th><th>Message</th></tr></thead>
      <tbody>{matches.map((row, i) => <tr key={i}>
        <td>{dateOf(row.at)}</td><td data-level={row.level}>{row.level}</td><td>{row.message}</td>
      </tr>)}</tbody>
    </table> : <p className="ss-empty">{!logs ? 'Loading diagnostics…' : logs.length ? 'No matching messages.' : 'No diagnostics this session.'}</p>}
  </section>;
}
