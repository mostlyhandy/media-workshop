import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import type { Project } from '$lib/project';
import { api } from './browser';
import { Icon } from './Icon';
import { useCasePreview } from './JewelCase';
import { margin, paper, printLayout, printPages, type Format, type Layout, type Picture } from './print-layout';
import './printStudio.css';

function usePictures(layout: Layout, selection: number, format: Format) {
  const pictures = useMemo(() => {
    const cover = layout.artwork[selection]?.picture;
    if (!cover) return [];
    const strip = format === 'wrap' ? layout.entries.flatMap((entry) => entry.picture ?? []).slice(0, 3) : [];
    return [cover, ...strip];
  }, [layout, selection, format]);
  const [loaded, setLoaded] = useState<{ pictures: Picture[]; urls: Map<Picture, string> }>();
  useEffect(() => {
    let current = true;
    const blobs: string[] = [];
    const urls = new Map<Picture, string>();
    const load = async (picture: Picture) => {
      const { path, timeUs } = picture;
      const url = timeUs === undefined ? await api.mediaUrl(path) : await api.frameUrl(path, timeUs);
      if (url.startsWith('blob:')) {
        if (!current) return URL.revokeObjectURL(url);
        blobs.push(url);
      }
      if (!current) return;
      const image = new Image();
      image.src = url;
      await image.decode();
      urls.set(picture, url);
    };
    void Promise.allSettled([...new Set(pictures)].map(load)).then(() => {
      if (current) setLoaded({ pictures, urls });
    });
    return () => {
      current = false;
      blobs.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [pictures]);
  const urls = loaded?.pictures === pictures ? loaded.urls : undefined;
  return {
    ready: !!urls,
    missing: urls && pictures.some((picture) => !urls.has(picture)),
    cover: pictures[0] && urls?.get(pictures[0]),
    strip: pictures.slice(1).flatMap((picture) => urls?.get(picture) ?? []),
  };
}

function TrimMarks({ format }: { format: Format }) {
  const { width, height, spine } = paper[format];
  const w = width + 2 * margin;
  const h = height + 2 * margin;
  const folds = spine ? [(w - spine) / 2, (w + spine) / 2] : [];
  return (
    <svg className="ps-marks" viewBox={`0 0 ${w} ${h}`} stroke="#25221f" strokeWidth=".18" aria-hidden="true">
      {[margin, w - margin, ...folds].map((x) => (
        <path key={x} d={`M${x} 0v2 M${x} ${h}v-2`} strokeDasharray={folds.includes(x) ? '.5 .3' : undefined} />
      ))}
      {[margin, h - margin].map((y) => <path key={y} d={`M0 ${y}h2 M${w} ${y}h-2`} />)}
    </svg>
  );
}

interface Design {
  layout: Layout;
  format: Format;
  pictures: ReturnType<typeof usePictures>;
  title: string;
  subtitle: string;
  notes: string;
  guides: boolean;
  pages: ReturnType<typeof printPages>;
}

function Sheet({ design, index }: { design: Design; index: number }) {
  const { layout, format, pictures, title, subtitle, notes, guides, pages } = design;
  const { width, height, spine } = paper[format];
  const { rows, more } = pages[index]!;
  const count = layout.entries.length;
  const style = {
    width: width + 2 * margin + 'mm',
    height: height + 2 * margin + 'mm',
    padding: margin + 'mm',
    '--ps-accent': layout.accent,
    '--ps-ground': layout.ground,
    '--ps-face': layout.serif ? 'Georgia, serif' : 'Geist, sans-serif',
    '--ps-spine': spine + 'mm',
  } as CSSProperties;
  const size = title.length > 80 ? 'small' : title.length > 32 ? 'medium' : 'large';
  return (
    <div className="ps-sheet" style={style} data-format={format} data-title={size}>
      {guides && <TrimMarks format={format} />}
      <div className="ps-piece">
        <div className="ps-front">
          {pictures.cover && <img src={pictures.cover} alt="" />}
          <div className="ps-edition"><Icon name="disc" /> DVD Video</div>
          <div className="ps-title">{title}</div>
          {subtitle && <div className="ps-subtitle">{subtitle}</div>}
        </div>
        {spine > 0 && (
          <div className="ps-spine">
            <Icon name="disc" /><span>{title}</span><b>DVD</b>
          </div>
        )}
        <div className="ps-program">
          {format === 'wrap' && (
            <>
              <div className="ps-heading">{title}</div>
              {pictures.strip.length > 0 && (
                <div className="ps-strip">
                  {pictures.strip.map((src, i) => <img key={i} src={src} alt="" />)}
                </div>
              )}
            </>
          )}
          {notes && <div className="ps-notes">{notes}</div>}
          <div className="ps-summary">
            <span>{count} {count === 1 ? 'film' : 'films'}</span>
            <span>{layout.duration}</span>
          </div>
          {rows.map((entry) => (
            <div key={entry.number} className="ps-track">
              <small>{entry.number}</small><span>{entry.name}</span><time>{entry.duration}</time>
            </div>
          ))}
          {more > 0 && <div className="ps-track">+ {more} more films</div>}
          <div className="ps-imprint">
            <span>DVD Video</span>
            {pages.length > 1 && <span>{index + 1} / {pages.length}</span>}
            <span>{layout.specs}</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function Preview({ design, index }: { design: Design; index: number }) {
  const viewport = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const node = viewport.current!;
    const sheet = node.firstElementChild as HTMLElement;
    const fit = () => {
      const scale = Math.min(node.clientWidth / sheet.offsetWidth, node.clientHeight / sheet.offsetHeight);
      sheet.style.transform = 'translate(-50%, -50%) scale(' + scale + ')';
    };
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    fit();
    return () => observer.disconnect();
  }, [design.format]);
  return <div className="ps-viewport" ref={viewport}><Sheet design={design} index={index} /></div>;
}

export function PrintStudio({ project, close }: { project: Project; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const output = useRef<HTMLDivElement>(null);
  const { cover } = useCasePreview(project);
  const layout = useMemo(() => printLayout(project, cover ?? null), [project, cover]);
  const [format, setFormat] = useState<Format>('wrap');
  const [selection, select] = useState(layout.artwork.length ? layout.initial : -1);
  const [title, setTitle] = useState(project.name);
  const [subtitle, setSubtitle] = useState('');
  const [notes, setNotes] = useState('');
  const [guides, setGuides] = useState(true);
  const [selectedPage, setIndex] = useState(0);
  const [printing, setPrinting] = useState(false);
  const [error, setError] = useState(false);
  const pictures = usePictures(layout, selection, format);
  const pages = printPages(layout.entries, format);
  const index = Math.min(selectedPage, pages.length - 1);
  const design = { layout, format, pictures, title, subtitle, notes, guides, pages };
  const { width, height, spine } = paper[format];
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const print = async () => {
    if (printing || !pictures.ready) return;
    setError(false);
    setPrinting(true);
    try {
      const images = output.current!.querySelectorAll('img');
      await Promise.all([document.fonts.ready, ...Array.from(images, (image) => image.decode())]);
      if (dialog.current?.open) window.print();
    } catch {
      setError(true);
    } finally {
      setPrinting(false);
    }
  };
  return createPortal(
    <>
      <dialog
        className="print-studio"
        ref={dialog}
        aria-labelledby="ps-label"
        onCancel={(event) => { event.preventDefault(); close(); }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'p') {
            event.preventDefault();
            void print();
          }
        }}
      >
        <header>
          <h2 id="ps-label">Print studio</h2>
          <div className="ps-formats" role="group" aria-label="Print format">
            {(['wrap', 'insert'] as const).map((key) => (
              <button key={key} disabled={printing} aria-pressed={format === key}
                onClick={() => { setFormat(key); setIndex(0); }}>
                <Icon name={key === 'wrap' ? 'chapters' : 'pages'} />
                {key === 'wrap' ? 'Case wrap' : 'Insert'}
              </button>
            ))}
          </div>
          <button aria-label="Close print studio" onClick={close}><Icon name="close" /></button>
        </header>
        <div className="ps-workspace">
          <div className="ps-desk">
            <Preview design={design} index={index} />
            <div className="ps-caption">
              {width} × {height} mm {spine > 0 && <> · {spine} mm spine</>}
              {pages.length > 1 && <>
                <button aria-label="Previous insert" disabled={!index} onClick={() => setIndex(index - 1)}>
                  <Icon name="right" />
                </button>
                {index + 1} / {pages.length}
                <button aria-label="Next insert" disabled={index + 1 >= pages.length} onClick={() => setIndex(index + 1)}>
                  <Icon name="right" />
                </button>
              </>}
            </div>
          </div>
          <fieldset disabled={printing} className="ps-options">
            <label>Artwork
              <select value={selection} onChange={(event) => select(Number(event.target.value))}>
                {layout.artwork.map((item, i) => <option key={i} value={i}>{item.name}</option>)}
                <option value={-1}>Typography only</option>
              </select>
            </label>
            <label>Title<input maxLength={200} value={title} onChange={(event) => setTitle(event.target.value)} /></label>
            <label>Subtitle
              <input maxLength={90} placeholder="Date, place or collection" value={subtitle}
                onChange={(event) => setSubtitle(event.target.value)} />
            </label>
            <label>{spine ? 'Back cover notes' : 'Insert notes'}
              <textarea rows={3} maxLength={180} placeholder="A dedication or short description" value={notes}
                onChange={(event) => setNotes(event.target.value)} />
            </label>
            <label className="ps-guides">
              <input type="checkbox" checked={guides} onChange={(event) => setGuides(event.target.checked)} />
              {spine ? 'Trim and fold marks' : 'Trim marks'}
            </label>
            <p>Edits last until you close this window.</p>
            {pages[0]?.more ? <p>Print the insert for the complete film list.</p> : null}
            {pictures.missing && <p role="status">Some artwork is unavailable. The preview shows what will print.</p>}
          </fieldset>
        </div>
        <footer>
          {error ? <p role="alert">Couldn’t prepare this print. Try again or choose typography only.</p> :
            <p>Use {spine ? 'A4 landscape' : 'portrait'} at 100% scale. Choose Save as PDF in the print dialog for a file.</p>}
          <button className="primary" disabled={!pictures.ready || printing} onClick={print}>
            {!pictures.ready || printing ? 'Preparing…' : pages.length > 1 ? 'Print all inserts…' : 'Print…'}
          </button>
        </footer>
      </dialog>
      <div className="ps-output" ref={output} data-format={format} aria-hidden="true">
        {pages.map((_, i) => <div key={i}><Sheet design={design} index={i} /></div>)}
      </div>
    </>,
    document.body,
  );
}
