import { Still, type Destination } from './MediaDesk';
import type { Workflow } from '$lib/subtitles/contracts';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { parseCaptions, previewCaptions, previewSize, renderCaptions, type CaptionFormat, type CaptionSheet } from '$lib/subtitleStudio';
import type { WorkspaceMediaAsset } from '$lib/types/workspaceComposition.types';
import { dvdTimestamp } from '$lib/dvd';
import { api } from './browser';
import { Icon } from './Icon';

const Studio = lazy(() => import('./subtitles/SubtitleStudio').then(module => ({ default: module.SubtitleStudio })));
export const tools = ['Disc Composer', 'Subtitle Studio', 'Media Inspector', 'Media Converter', 'Disc Extractor'] as const;
export type Tool = (typeof tools)[number];

function renderOutput(sheet: CaptionSheet | undefined, format: CaptionFormat, shift: string, page: number | null) {
  if (!sheet) return {};
  try {
    const offset = shift.trim() ? Number(shift) : NaN;
    return { text: page === null ? renderCaptions(sheet, format, offset) : previewCaptions(sheet, format, offset, page) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

interface Props {
  tool: Tool;
  incoming?: { to: Destination; assets: WorkspaceMediaAsset[] };
  projectName?: string;
  send: (to: Destination, assets: WorkspaceMediaAsset[]) => void;
  attachFile?: (path: string) => void;
  attach: (asset: WorkspaceMediaAsset, path: string, language?: string | null) => void;
  select: (tool: Tool) => void;
  busy: boolean;
  attempt: (work: () => Promise<void>) => void;
}

export function Workshop({ tool, select, busy, attempt, incoming, send, projectName, attach, attachFile }: Props) {
  const [quick, setQuick] = useState(!api.studio);
  const [initial, setInitial] = useState<{ page: Workflow; path: string; streamIndex?: number; token: number }>();
  const [visited, setVisited] = useState(false);
  const visible = tool === 'Subtitle Studio' && !quick;
  useEffect(() => { if (visible) setVisited(true); }, [visible]);
  const openSource = (path: string, streamIndex?: number) => {
    setInitial(value => ({ page: 'extract', path, streamIndex, token: (value?.token ?? 0) + 1 }));
    setQuick(false);
    select('Subtitle Studio');
  };
  const [videos, setVideos] = useState<WorkspaceMediaAsset[]>([]);
  const [origin, setOrigin] = useState<{ video: WorkspaceMediaAsset; language?: string | null }>();
  const [saved, setSaved] = useState<string>();
  const [tracks, setTracks] = useState<WorkspaceMediaAsset[]>([]);
  useEffect(() => {
    if (incoming?.to === 'inspect') setVideos(incoming.assets);
    if (incoming?.to === 'subtitles') {
      const sources = incoming.assets.filter(asset => asset.subtitleSourceStreams.length);
      if (api.studio && sources.length === 1) {
        setInitial(value => ({ page: 'extract', path: sources[0]!.linkedPath, token: (value?.token ?? 0) + 1 }));
        setQuick(false);
      } else {
        setTracks(sources);
        setQuick(true);
      }
    }
  }, [incoming]);
  const [sheet, setSheet] = useState<CaptionSheet>();
  const [name, setName] = useState('');
  const [format, setFormat] = useState<CaptionFormat>('srt');
  const [shift, setShift] = useState('0');
  const [notice, setNotice] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const [page, setPage] = useState<number | null>(0);
  const ranges = useMemo(() => {
    if (!sheet || sheet.cues.length <= previewSize) return [];
    return Array.from({ length: Math.ceil(sheet.cues.length / previewSize) }, (_, index) =>
      <option key={index} value={index}>
        {index * previewSize + 1}–{Math.min((index + 1) * previewSize, sheet.cues.length)} of {sheet.cues.length}
      </option>);
  }, [sheet]);
  const output = useMemo(() => renderOutput(sheet, format, shift, page), [sheet, format, shift, page]);

  const load = (text: string, title: string, fromVideo?: typeof origin) => {
    const next = parseCaptions(text);
    setQuick(true);
    setOrigin(fromVideo);
    setTracks([]);
    setSaved(undefined);
    setSheet(next);
    setPage(0);
    setName(title);
    setFormat(next.format);
    setShift('0');
    setNotice(fromVideo ? 'Extracted text as SRT. Check styling and positioning before saving.' : '');
    select('Subtitle Studio');
  };

  const choose = async (file: File) => {
    if (file.size > 8_388_608) throw new Error('Choose a subtitle file under 8 MiB.');
    const bytes = await file.arrayBuffer();
    load(new TextDecoder('utf-8', { fatal: true }).decode(bytes), file.name.replace(/\.(srt|vtt)$/i, ''));
  };
  const action = (work: () => Promise<void>) => {
    setNotice('');
    attempt(work);
  };

  const extract = (video: WorkspaceMediaAsset, index: number) => action(async () => {
    const text = await api.extractCaptions(video, index);
    load(text, video.displayName + '.track-' + index, {
      video, language: video.subtitleSourceStreams.find(track => track.index === index)?.language,
    });
  });

  const quickEdit = (path?: string) => {
    if (!path || !api.studio) {
      setQuick(true);
      window.scrollTo(0, 0);
      return;
    }
    const studio = api.studio;
    action(async () => load(await studio.readText(path), path.split(/[\\/]/).at(-1)!.replace(/\.(srt|vtt)$/i, '')));
  };

  return <>
    {api.studio && (visited || visible) && <div hidden={!visible}>
      <Suspense fallback={<p className="projects" role="status">Opening Subtitle Studio…</p>}>
        <Studio api={api.studio} initial={initial} onQuickEdit={quickEdit} onAttach={attachFile} projectName={projectName} />
      </Suspense>
    </div>}
    {tool === 'Media Inspector' && (
    <main className="projects inspector-tool">
      <div className="stage-header">
        <h1>Media Inspector</h1>
        <button className="primary" disabled={busy} onClick={() => action(async () => {
          const paths = await api.pick('video');
          if (!paths.length) return;
          setVideos([]);
          for (const path of paths) {
            const asset = await api.importMedia(path);
            setVideos((list) => [...list, asset]);
          }
        })}><Icon name="add" /> Choose videos</button>
      </div>
      <div className="stage-stack">
        {busy && <p role="status">Reading media…</p>}
        {!videos.length && !busy && <section className="tool-welcome">
          <div className="track-art" aria-hidden="true"><Icon name="play" /><i /><i /><i /></div>
          <div><h2>What’s inside your video?</h2>
          <p>Drop a video to check its picture, sound and subtitle tracks. You can extract text or send it straight to a DVD.</p></div>
        </section>}
        {videos.length > 1 && <div className="actions">
          <button disabled={busy} onClick={() => send('convert', videos)}>Convert all {videos.length}</button>
          <button disabled={busy} onClick={() => send('disc', videos)}>Use all in DVD</button>
        </div>}
        {videos.map((video) => (
          <section className="panel" key={video.id}>
            <div className="source-banner">
              <Still path={video.linkedPath} time={Math.floor(video.sourceDurationUs / 4)} />
              <div><h2 title={video.linkedPath}>{video.displayName}</h2>
              <span className="data">{dvdTimestamp(video.sourceDurationUs)}
                {video.fileSizeBytes !== null && ' · ' + (video.fileSizeBytes / 1_000_000).toFixed(1) + ' MB'}</span>
              </div>
              <div className="actions">
                <button disabled={busy} onClick={() => send('convert', [video])}>Convert</button>
                <button disabled={busy} onClick={() => send('disc', [video])}>
                  <Icon name="disc" />{projectName ? 'Use in project' : 'Make DVD'}
                </button>
              </div>
            </div>
            <table aria-label={video.displayName + ' tracks'}>
              <thead><tr><th>Track</th><th>Codec</th><th>Details</th><th>Language</th></tr></thead>
              <tbody>
                {video.videoTracks.map((track) => <tr key={track.index}>
                  <td>Video {track.index}</td><td>{track.codec}</td>
                  <td>{track.width} × {track.height}{track.frameRate > 0 && ' · ' + Number(track.frameRate.toFixed(3)) + ' fps'}</td>
                  <td>—</td>
                </tr>)}
                {video.audioStreams.map((track) => <tr key={track.index}>
                  <td>Audio {track.index}</td><td>{track.codec}</td>
                  <td>{track.channels} ch · {track.sampleRate / 1000} kHz</td><td>{track.language || '—'}</td>
                </tr>)}
                {video.subtitleSourceStreams.map((track) => <tr key={track.index}>
                  <td>Subtitle {track.index}</td><td>{track.codec}</td>
                  <td>{track.supportedText ? <button disabled={busy} onClick={() => extract(video, track.index)}>Open in Subtitle Studio <Icon name="right" /></button> : api.studio && /dvd_subtitle|hdmv_pgs_subtitle/.test(track.codec)
                    ? <button disabled={busy} onClick={() => openSource(video.linkedPath, track.index)}>Extract image subtitles <Icon name="right" /></button>
                    : 'Text extraction unavailable'}</td>
                  <td>{track.language || '—'}</td>
                </tr>)}
              </tbody>
            </table>
          </section>
        ))}
      </div>
    </main>
    )}
    {tool === 'Subtitle Studio' && quick && (
    <main className="projects subtitle-tool">
      <div className="stage-header">
        <h1>{api.studio ? 'Quick edit' : 'Subtitle Studio'}</h1>
        {api.studio && <button onClick={() => { setQuick(false); window.scrollTo(0, 0); }}>All subtitle tools</button>}
        <input hidden ref={input} type="file" accept=".vtt,.srt" aria-label="Subtitle file" onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) action(() => choose(file));
        }} />
        <button disabled={busy} className={sheet ? '' : 'primary'} onClick={() => input.current?.click()}>
          <Icon name="add" /> Open subtitles
        </button>
      </div>
      {busy && <p role="status">Processing subtitles…</p>}
      {!!tracks.length && <section className="panel">
        <div className="panel-bar"><h2>Choose a subtitle track</h2><button onClick={() => setTracks([])}>Dismiss</button></div>
        {tracks.map((video) => <div className="inline" key={video.id}>
          <strong>{video.displayName}</strong>
          {api.studio && <button disabled={busy} onClick={() => openSource(video.linkedPath)}>Extract tracks</button>}
          {video.subtitleSourceStreams.filter((track) => track.supportedText).map((track) =>
            <button key={track.index} disabled={busy} onClick={() => extract(video, track.index)}>
              Track {track.index} · {track.language || track.codec}
            </button>)}
        </div>)}
      </section>}
      {!tracks.length && (!sheet ? (
        <section className="tool-welcome">
          <div className="subtitle-art" aria-hidden="true"><span>00:00:04,250</span><strong>One more take.</strong><i /></div>
          <div><h2>Convert or shift subtitles</h2>
          <p>Open a UTF-8 SRT or WebVTT file. Preview your changes, then save a new copy.</p>
          {api.desktop && <div className="inline"><button disabled={busy} onClick={() => select('Media Inspector')}>
            Extract text from a video <Icon name="right" />
          </button></div>}</div>
        </section>
      ) : (
        <section className="panel">
          <div className="panel-bar">
            <h2>{name}.{sheet.format}<span>{sheet.cues.length} {sheet.cues.length === 1 ? 'cue' : 'cues'}</span></h2>
            <button className="primary" disabled={busy || !output.text} onClick={() => action(async () => {
              // The preview can be a single page. Always export the entire validated sheet.
              const text = renderCaptions(sheet, format, shift.trim() ? Number(shift) : NaN);
              const result = await api.exportCaptions(name, format, text);
              if (result) {
                setSaved(typeof result === 'string' ? result : undefined);
                setNotice(api.desktop ? 'Saved a new subtitle file.' : 'Download requested.');
              }
            })}><Icon name="save" /> Save copy</button>
          </div>
          <div className="inline">
            <label>Format
              <select value={format} disabled={busy} onChange={(event) => {
                setSaved(undefined);
                setNotice('');
                setFormat(event.target.value === 'vtt' ? 'vtt' : 'srt');
              }}>
                <option value="srt">SubRip (.srt)</option>
                <option value="vtt">WebVTT (.vtt)</option>
              </select>
            </label>
            <label>Shift (ms)
              <input type="number" step="1" value={shift} disabled={busy} onChange={(event) => {
                setSaved(undefined);
                setNotice('');
                setShift(event.target.value);
              }} />
            </label>
            <span className="muted">Negative is earlier, positive is later.</span>
          </div>
          {format !== sheet.format && <p className="inline warn">
            {format === 'srt'
              ? 'SRT removes WebVTT voice, class and language tags and decodes character references.'
              : 'WebVTT drops font styling and escapes bare ampersands and unsupported markup.'}
            {' '}Check the preview for changes to labels, notes, styling and positioning.
          </p>}
          {sheet.hasEmpty && <p className="inline warn">
            Empty cues are kept in the file. Some players may skip them.
          </p>}
          {output.error && <p className="inline error" role="alert">{output.error}</p>}
          {notice && <p className="inline" role="status">{notice}
            {saved && (origin || attachFile) && <button disabled={busy}
              onClick={() => origin ? attach(origin.video, saved, origin.language) : attachFile?.(saved)}>
              {projectName ? 'Add subtitles to ' + projectName : 'Use copy in DVD'}
            </button>}
          </p>}
          {sheet.cues.length > previewSize && (
            <div className="inline caption-pages" role="group" aria-label="Subtitle preview pages">
              <strong>Preview</strong>
              {page !== null && <>
                <button aria-label="Previous cues" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
                <select aria-label="Preview cue range" value={page} onChange={(e) => setPage(Number(e.target.value))}>
                  {ranges}
                </select>
                <button aria-label="Next cues" disabled={(page + 1) * previewSize >= sheet.cues.length}
                  onClick={() => setPage(page + 1)}>Next</button>
              </>}
              <button onClick={() => setPage(page === null ? 0 : null)}>{page === null ? 'Show pages' : 'Show all'}</button>
              <span className="muted">Save copy includes every cue.</span>
            </div>
          )}
          <div className={origin ? 'caption-pair' : ''}>
          {origin && <div className="caption-still">
            <Still path={origin.video.linkedPath} time={Math.min(origin.video.sourceDurationUs - 1, Math.max(0, sheet.cues[(page ?? 0) * previewSize]!.startUs + (Number(shift) || 0) * 1000))} />
            <span>{sheet.cues[(page ?? 0) * previewSize]!.text}</span>
          </div>}
          {output.text && <pre key={page ?? 'all'} className="caption-preview" aria-label="Subtitle preview">{output.text}</pre>}
          </div>
        </section>
      ))}
    </main>
    )}
  </>;
}
