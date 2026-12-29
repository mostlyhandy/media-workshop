import { useEffect, useId, useState } from 'react';
import {
  errorMessage, imageExtensions, subtitleExtensions, videoExtensions, type DesktopApi, type Probe, type Workflow,
} from '$lib/subtitles/contracts';
import { Icon } from '../Icon';
import { Failure, filename, PickButton, workflows } from './controls';

// A small illustrated video still, drawn locally so the source panel never needs filesystem access.
function CaptionStill() {
  const sky = useId();
  return <svg className="ss-still" aria-hidden="true" viewBox="0 0 300 140" fill="none">
    <defs>
      <linearGradient id={sky} x1="0" y1="0" x2="0.15" y2="1">
        <stop stopColor="#514041" /><stop offset=".65" stopColor="#dd8654" /><stop offset="1" stopColor="#ffcf87" />
      </linearGradient>
    </defs>
    <rect width="300" height="140" fill={'url(#' + sky + ')'} />
    <circle cx="204" cy="63" r="26" fill="#ffdf9f" />
    <path d="M0 77 47 45 58 50 83 39 114 65 130 59 163 73 182 65 226 78 277 45 300 55V140H0Z" fill="#a55741" />
    <path d="M0 47 34 66 61 63 84 78 127 88 161 83 194 88 218 83 261 64 282 66 300 55V140H0Z" fill="#613a33" />
    <path d="M0 68 55 87 102 92 146 104 208 91 256 88 300 72V140H0Z" fill="#321f1c" />
    <path d="m119 38 6 2 5-4m7-7 4 2 5-3" stroke="#49302c" strokeWidth="1.6" strokeLinecap="round" />
    <rect x="76" y="82" width="148" height="28" rx="5" fill="#160f0d" fillOpacity=".78" />
    <g stroke="#fff6e9" strokeWidth="4" strokeLinecap="round">
      <path d="M89 92h25m7 0h52m7 0h30m-100 9h14m7 0h33m7 0h18" />
    </g>
    <path d="M14 126h272" stroke="#ffffff55" strokeWidth="3" />
    <path d="M14 126h104" stroke="#ff782e" strokeWidth="3" />
    <circle cx="118" cy="126" r="4" fill="#fffcf8" />
  </svg>;
}

export function Source({ api, kind, input, change, stream, select, onError }: {
  api: DesktopApi;
  kind: Workflow;
  input: string;
  change: (path: string) => void;
  stream: string;
  select: (value: string) => void;
  onError: (message: string) => void;
}) {
  const [probe, setProbe] = useState<Probe>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const video = kind === 'extract' || kind === 'embed';
  const batch = kind === 'extract_batch';
  const label = batch ? 'Choose folder' : video ? 'Choose video' : kind === 'ocr' ? 'Choose image subtitles' : 'Choose subtitles';
  const extensions = video ? videoExtensions : kind === 'ocr' ? imageExtensions : subtitleExtensions;
  const { title, hint } = workflows[kind];

  useEffect(() => {
    if (!video || !input) return;
    let active = true;
    setProbe(undefined);
    setError('');
    void api.probe(input).then(value => { if (active) setProbe(value); })
      .catch(error => { if (active) setError(errorMessage(error)); });
    return () => { active = false; };
  }, [api, input, retry, video]);

  return <section className="ss-source" aria-label="Source">
    {!input && <CaptionStill />}
    <div className="ss-source-copy">
      <h2>{title}</h2>
      {!input && <p>{hint}</p>}
      {input && <div className="ss-source-name" title={input}><Icon name={video ? 'video' : batch ? 'layers' : 'captions'} />
        <strong>{filename(input)}</strong></div>}
    </div>
    <PickButton api={api} options={batch ? { kind: 'directory' } : { kind: 'file', extensions }}
      label={input ? label.replace('Choose', 'Change') : label} onError={onError} onPick={change}
      className={'ss-choose' + (input ? '' : ' primary')}>
      <Icon name={input ? 'convert' : 'add'} />{input ? 'Change' : label}
    </PickButton>
    {video && input && <div className="ss-probe">
      {error ? <>
        <Failure message={error} />
        <button type="button" onClick={() => setRetry(retry + 1)}>Retry inspection</button>
      </> : !probe ? <p role="status">Reading tracks…</p> : <>
        <p role="status">{probe.streams.length === 1 ? '1 subtitle track' : probe.streams.length + ' subtitle tracks'}
          {probe.duration && ' · ' + Math.round(probe.duration) + ' s'}{probe.cached && ' · cached'}</p>
        {probe.streams.length > 0 && <div className="ss-tracks">
          {kind === 'extract' && <button type="button" aria-pressed={!stream} onClick={() => select('')}>First matching track</button>}
          {probe.streams.map(row => {
            const title = [row.language, row.title, row.codec, row.default && 'Default', row.forced && 'Forced'].filter(Boolean).join(' · ');
            return kind === 'extract'
              ? <button key={row.index} type="button" aria-pressed={stream === String(row.index)}
                aria-label={'Select stream ' + row.index} title={title} onClick={() => select(String(row.index))}>
                <b>#{row.index}</b> {title}</button>
              : <p key={row.index}>#{row.index} · {title}</p>;
          })}
        </div>}
      </>}
    </div>}
  </section>;
}
