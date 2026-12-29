import { useEffect, useRef, useState } from 'react';
import type { ConversionKind, ConversionSource, Job, VideoMode } from '$lib/bridge';
import type { WorkspaceMediaAsset } from '$lib/types/workspaceComposition.types';
import { dvdTimestamp } from '$lib/dvd';
import { newId } from '$lib/project';
import { api } from './browser';
import type { Attempt } from './workspace';
import { discStatus } from './disc-status';
import { Icon } from './Icon';
import './convert.css';

interface Props {
  dvd: boolean;
  visible?: boolean;
  busy: boolean;
  attempt: Attempt;
  incoming?: WorkspaceMediaAsset[];
  onMedia?: (assets: WorkspaceMediaAsset[]) => void;
  onInspect?: (asset: WorkspaceMediaAsset) => void;
}

interface Entry {
  source: ConversionSource;
  included: boolean;
  tracks: number[];
}

function initialEntry(source: ConversionSource, index: number): Entry {
  const first = source.tracks.find((track) => track.type === 'video');
  return {
    source, included: !source.title || index === 0,
    tracks: source.tracks.filter((track) => track.type !== 'video' || track === first).map((track) => track.index),
  };
}

const name = (source: ConversionSource) => source.title ? 'Title ' + source.title : source.name;
const hasHdr = (entry: Entry) => entry.source.tracks.some((track) => entry.tracks.includes(track.index) && track.hdr);

export function Convert({ dvd, visible = true, busy, attempt, incoming, onMedia, onInspect }: Props) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [focus, setFocus] = useState(0);
  const [mode, setMode] = useState<VideoMode>('copy');
  const [job, setJob] = useState<Job>();
  const [pollError, setPollError] = useState('');
  const [started, setStarted] = useState<string>();
  const [scanning, setScanning] = useState(false);
  const [warnings, setWarnings] = useState<string[]>([]);
  const scan = useRef<string | null>(null);
  const kind = dvd ? 'extract' : 'convert';
  useEffect(() => {
    if (!visible) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const list = await api.jobs();
        if (!active) return;
        const next = list.find((item) => item.state === 'running') ??
          list.find((item) => started ? item.id === started : item.kind === kind);
        setPollError('');
        setJob(next);
        if (next?.state !== 'running') return;
      } catch (error) {
        if (!active) return;
        setPollError('Cannot read job status. Retrying. ' + String(error));
      }
      timer = setTimeout(poll, 600);
    };
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [started, kind, visible]);

  const running = job?.state === 'running';
  const locked = busy || running || scanning || !!pollError;
  const choose = (input: ConversionKind, assets?: WorkspaceMediaAsset[]) => attempt(async () => {
    const paths = input !== 'video' ? [] : assets?.map((asset) => asset.linkedPath) ?? await api.pick('video');
    if (input === 'video' && !paths.length) return;
    if (paths.length > 100) throw new Error('Choose up to 100 videos in one batch.');
    const id = newId();
    scan.current = id;
    setScanning(true);
    try {
      const result = await api.chooseConversion(id, input, paths);
      if (!result || id !== scan.current) return;
      const sources = result.sources;
      setEntries(sources.map(initialEntry));
      setFocus(0);
      setWarnings(result.warnings);
      setMode('copy');
      if (!assets && input === 'video') onMedia?.(sources.flatMap((source) => source.asset ?? []));
    } finally {
      if (scan.current === id) {
        scan.current = null;
        setScanning(false);
      }
    }
  });
  useEffect(() => {
    if (!dvd && incoming?.length) choose('video', incoming);
    else setScanning(false);
    return () => {
      if (scan.current) void api.cancelConversionScan(scan.current).catch(() => {});
      scan.current = null;
    };
  }, [dvd, incoming]);

  const active = entries[focus];
  const source = active?.source;
  const selected = entries.filter((entry) => entry.included);
  const hdr = selected.some(hasHdr);
  const update = (next: Entry[]) => {
    if (next.some((entry) => entry.included && hasHdr(entry))) setMode('copy');
    setEntries(next);
  };
  const save = () => attempt(async () => {
    const next = await api.startConversion(selected.map(({ source, tracks }) => ({ id: source.id, tracks })), mode);
    if (next) {
      setJob(next);
      setStarted(next.id);
    }
  });

  if (!visible) return null;
  return (
    <main className="projects conversion">
      <div className="stage-header">
        <h1>{dvd ? 'Disc Extractor' : 'Media Converter'}</h1>
        <div className="actions">
          {dvd ? <>
            <button className={source ? '' : 'primary'} disabled={locked} onClick={() => choose('dvd-folder')}>
              <Icon name="disc" /> Open DVD folder
            </button>
            <button disabled={locked} onClick={() => choose('dvd-iso')}>Open ISO</button>
          </> : <button className={source ? '' : 'primary'} disabled={locked} onClick={() => choose('video')}>
            <Icon name="add" /> Open video
          </button>}
        </div>
      </div>
      <div className="stage-stack">
        {pollError && <p role="alert" className="notice error">{pollError}</p>}
        {scanning && <div className="panel panel-bar">
          <p role="status">{dvd ? 'Finding DVD titles and preview frames…' : 'Reading tracks and preview frames…'}</p>
          <button onClick={() => {
            const id = scan.current;
            if (id) attempt(() => api.cancelConversionScan(id));
          }}>Cancel scan</button>
        </div>}
        {job && running && <section className="panel">
          <div className="panel-bar">
            <h2 role="status">{discStatus(job).title}<span>{Math.floor(job.progress * 100)}%</span></h2>
            {job.kind === kind && (
              <button disabled={busy} onClick={() => attempt(() => api.cancel(job.id))}>Cancel export</button>
            )}
          </div>
          <div className="inline">
            <progress aria-label="Job progress" value={job.progress} max={1} />
            <span>{job.logs.at(-1)}</span>
          </div>
        </section>}
        {!source || !active ? (
          <section className="conversion-start">
            <div className="conversion-leader" aria-hidden="true">
              <div className="conversion-frame"><Icon name={dvd ? 'disc' : 'play'} /></div>
            </div>
            <div>
              <h2>{dvd ? 'Choose titles by their opening frames' : 'Save each video as an MKV'}</h2>
              <p>{dvd ? 'Open an unprotected DVD folder or ISO. Pick the titles you want and leave the menus behind.'
                : 'Choose one video or several at once. Keep the original video or choose a new encoding.'}</p>
              <p>Choose audio and subtitles for each file. Your originals stay in place.</p>
            </div>
          </section>
        ) : (
          <section className="panel conversion-editor">
            <div className="panel-bar">
              <div className="actions">
                <strong>{selected.length} of {entries.length} {dvd
                  ? entries.length === 1 ? 'title' : 'titles'
                  : entries.length === 1 ? 'video' : 'videos'} selected</strong>
                {entries.length > 1 && <button disabled={locked} onClick={() => update(entries.map((entry) =>
                  ({ ...entry, included: selected.length !== entries.length })))}>
                  {selected.length === entries.length ? 'Clear selection' : 'Select all'}
                </button>}
              </div>
              <button disabled={locked || !selected.length} className="primary" onClick={save}>
                <Icon name="save" /> {selected.length > 1 ? 'Save ' + selected.length + ' MKVs' : 'Save MKV'}
              </button>
            </div>
            <div className="conversion-strip" role="group" aria-label={dvd ? 'DVD titles' : 'Videos'}>
              {entries.map(({ source: item, included }, index) => (
                <div className="conversion-cell" key={item.id}>
                  <button aria-pressed={focus === index} onClick={() => setFocus(index)}
                    title={item.asset?.linkedPath ?? item.name} aria-label={'Edit tracks for ' + name(item)}>
                    {item.thumbnail ? <img alt="" src={item.thumbnail} /> : <Icon name={dvd ? 'disc' : 'picture'} />}
                    <span className="data">{dvdTimestamp(item.duration * 1_000_000).slice(0, -4)}</span>
                  </button>
                  <label>
                    <input type="checkbox" checked={included} disabled={locked} aria-label={'Include ' + name(item)}
                      onChange={() => {
                        setFocus(index);
                        update(entries.map((entry, i) => i === index ? { ...entry, included: !included } : entry));
                      }} />
                    <span>{name(item)}</span>
                  </label>
                </div>
              ))}
            </div>
            <div className="panel-bar conversion-settings">
              <label>Video
                <select disabled={locked} value={mode} onChange={(e) => {
                  const value = e.target.value;
                  setMode(value === 'h264' || value === 'software' || value === 'hevc' ? value : 'copy');
                }}>
                  <option value="copy">Copy original</option>
                  <option value="h264" disabled={hdr}>{api.standardBuild && !api.externalMediaActive ? 'H.264 · Apple hardware' : 'Encode H.264 automatically'}</option>
                  {(!api.standardBuild || api.externalMediaActive) && <option value="software" disabled={hdr}>H.264 software (CRF 20)</option>}
                  {api.appleVideo && <option value="hevc" disabled={hdr}>HEVC (H.265) · Apple hardware</option>}
                </select>
              </label>
              <span className="muted">{hdr ? 'Keep the original video to preserve HDR.'
                : mode === 'copy' ? 'No video quality loss.'
                : mode === 'hevc' ? 'For progressive SDR video. Older players may need H.264.'
                : mode === 'h264' && api.standardBuild && !api.externalMediaActive ? 'For progressive video. Copy original preserves interlaced footage.'
                : mode === 'h264' ? 'Uses hardware when available, with software fallback.' : 'Uses the CPU for every file.'}</span>
            </div>
            <div className="panel-bar conversion-details">
              <h2 title={source.asset?.linkedPath}>{source.name}{source.title && ' / Title ' + source.title}
                <span>{source.chapters.length} chapter markers{!active.included && ' · Excluded'}</span>
              </h2>
              {source.asset && onInspect && <button disabled={locked} onClick={() => onInspect(source.asset!)}>Inspect video</button>}
            </div>
            <table aria-label="Tracks to export">
              <thead><tr><th>Include</th><th>Source</th><th>Language</th><th>Output</th></tr></thead>
              <tbody>{source.tracks.map((track) => (
                <tr key={track.index}>
                  <td><label>
                    <input type={track.type === 'video' ? 'radio' : 'checkbox'} name={track.type}
                      checked={active.tracks.includes(track.index)} disabled={locked} onChange={(event) => {
                        const tracks = track.type === 'video'
                          ? source.tracks.filter((t) => t.type === 'video' ? t === track : active.tracks.includes(t.index))
                            .map((t) => t.index)
                          : event.target.checked ? [...active.tracks, track.index] : active.tracks.filter((i) => i !== track.index);
                        update(entries.map((entry) => entry === active ? { ...entry, tracks } : entry));
                      }} />
                    {track.type} {track.index}
                  </label></td>
                  <td>{track.codec}{track.width && ' · ' + track.width + ' × ' + track.height}
                    {track.channels && ' · ' + track.channels + ' ch'}{track.isDefault && ' · default'}{track.forced && ' · forced'}</td>
                  <td>{track.language}</td>
                  <td>{track.type === 'video' && mode !== 'copy' ? mode === 'hevc' ? 'HEVC' : 'H.264'
                    : track.target === track.codec ? 'Copy' : track.target}</td>
                </tr>
              ))}</tbody>
            </table>
            <p className="inline muted">{selected.length > 1
              ? 'Name a new folder for the batch. It appears only after every MKV passes verification.'
              : 'Workshop verifies the MKV before saving and never replaces an existing file.'} Attachments and data streams are excluded.</p>
          </section>
        )}
        {warnings.length > 0 && <div className="notice warn" role="alert">
          <strong>Skipped while reading</strong>
          {warnings.map((warning, index) => <p key={index}>{warning}</p>)}
        </div>}
        {job && !running && <section className="panel">
          <div className="panel-bar" role="status"><h2>{discStatus(job).title}</h2></div>
          {job.output && <p className="inline">{job.output}</p>}
          {job.error && <p role="alert" className="inline error">{job.error}</p>}
        </section>}
      </div>
    </main>
  );
}
