import { useEffect, useMemo, useState } from 'react';
import { applyCover, assemble, fitQuality, quickMenu, type FrameChoice } from '$lib/quickProject';
import { autoMotion } from '$lib/creativeMenu';
import { newId, type Project, type Stage } from '$lib/project';
import { documentFromConfig } from '$lib/services/menuExperienceDocument';
import { menuIssues } from '$lib/menuTargets';
import { dvdPreflight } from '$lib/dvd';
import type { WorkspaceMediaAsset } from '$lib/types/workspaceComposition.types';
import type { MenuLook } from '$lib/types/menuContract';
import { api } from './browser';
import { Icon } from './Icon';
import { Modal, Still } from './MediaDesk';
import { MenuCanvas } from './MenuCanvas';
import { displayTime } from './workspace';
import './quick-start.css';

type Pick = FrameChoice & { url?: string };
const looks: MenuLook[] = ['Obsidian', 'Afterglow', 'Atlas', 'Keepsake', 'Pacific', 'Silver screen'];

function initialFrames(assets: WorkspaceMediaAsset[]): Pick[] {
  return assets.map(asset => ({ asset, timeUs: Math.floor(asset.sourceDurationUs / 4) }));
}

// One bounded scan across the whole selection. Keep user choices stable as results arrive.
function useFrames(assets: WorkspaceMediaAsset[]) {
  const [picks, setPicks] = useState(() => initialFrames(assets));
  const [scanning, setScanning] = useState(true);
  const [chosen, setChosen] = useState<Pick>();
  useEffect(() => {
    const id = newId();
    let active = true;
    const project = assemble(assets, false);
    void api.discoverArtwork(id, project, project.composition.films[0]!.id).then(result => {
      if (!active) return;
      const frames: Pick[] = [];
      for (const { source, url } of result.picks) {
        if (source.kind !== 'frame') continue;
        let timeUs = source.timeUs;
        for (const asset of assets) {
          if (timeUs < asset.sourceDurationUs) {
            frames.push({ asset, timeUs, url });
            break;
          }
          timeUs -= asset.sourceDurationUs;
        }
      }
      if (!frames.length) return;
      const first = new Map<string, Pick>();
      for (const frame of frames) if (!first.has(frame.asset.id)) first.set(frame.asset.id, frame);
      setPicks(assets.length === 1 ? frames.slice(0, 8) :
        initialFrames(assets).map(pick => first.get(pick.asset.id) ?? pick));
    }, () => { /* The quarter-frame choices remain usable when scanning is unavailable. */ })
      .finally(() => { if (active) setScanning(false); });
    return () => { active = false; void api.cancelArtwork(id).catch(() => {}); };
  }, [assets]);
  const selected = chosen ?? picks.find(p => p.url) ?? picks[0]!;
  const [fallback, setFallback] = useState<{ pick: Pick; url: string }>();
  useEffect(() => {
    if (selected.url) return;
    let active = true;
    void api.frameUrl(selected.asset.linkedPath, selected.timeUs).then(url => {
      if (active) setFallback({ pick: selected, url });
    }, () => {});
    return () => { active = false; };
  }, [selected]);
  return {
    picks: chosen && !picks.includes(chosen) ? [chosen, ...picks] : picks, selected, setChosen, scanning,
    url: selected.url ?? (fallback?.pick === selected ? fallback.url : undefined),
  };
}

export function QuickStart({ assets, close, open }: {
  assets: WorkspaceMediaAsset[]; close: () => void; open: (project: Project, notice: string) => void;
}) {
  const [order, setOrder] = useState(assets);
  const [name, setName] = useState(assets[0]!.displayName.replaceAll('_', ' ').trim().slice(0, 100));
  const [separate, setSeparate] = useState(false);
  const longMovie = assets.length === 1 && assets[0]!.sourceDurationUs >= 330_000_000;
  const [intervals, setIntervals] = useState(longMovie);
  const [menu, setMenu] = useState(true);
  const [motion, setMotion] = useState(false);
  const [look, setLook] = useState<MenuLook>('Obsidian');
  const [creating, setCreating] = useState(false);
  const frames = useFrames(assets);
  const base = useMemo(() => assemble(order, separate, intervals), [order, separate, intervals]);
  const [aspect, setAspect] = useState(base.settings.aspect);
  const [format, setFormat] = useState(base.settings.format);
  const multi = order.length > 1;
  const draft = useMemo(() => {
    const title = name.trim() || 'Untitled disc';
    const project = { ...base, name: title, settings: { ...base.settings, aspect, format } };
    if (!separate && multi) project.composition = { ...base.composition,
      films: [{ ...base.composition.films[0]!, name: title }] };
    try {
      if (menu) project.menu = quickMenu(project, look);
      const result = fitQuality(menu && motion ? autoMotion(project) : project);
      const issue = menuIssues(result)[0];
      const plan = dvdPreflight(result);
      return { project: result, issue, plan };
    } catch (error) {
      return { project, issue: error instanceof Error ? error.message : String(error) };
    }
  }, [base, name, aspect, format, separate, multi, menu, look, motion]);
  const page = useMemo(() => documentFromConfig(draft.project.menu).pages[0]!, [draft.project.menu]);
  const create = async (stage: Stage) => {
    if (creating) return;
    setCreating(true);
    let next = { ...draft.project, stage };
    let notice = '';
    const pick = frames.selected;
    try {
      // The final artwork is a full resolution project copy, including when the user
      // confirms before the scene scan finishes.
      const source = assemble([pick.asset], false);
      source.id = next.id;
      const filmId = source.composition.films[0]!.id;
      const frame = pick.url ? { kind: 'frame' as const, timeUs: pick.timeUs }
        : (await api.previewArtwork(newId(), source, filmId, pick.timeUs, 'seek')).source;
      const path = await api.saveArtwork(newId(), source, filmId, frame);
      next = applyCover(next, frame.kind === 'frame' ? { ...pick, timeUs: frame.timeUs } : pick, path);
    } catch {
      notice = 'Could not save the cover. Choose a new frame in Content.';
    }
    open(next, notice);
  };
  const move = (from: number, to: number) => {
    const next = order.slice();
    next.splice(to, 0, ...next.splice(from, 1));
    setOrder(next);
  };
  return <Modal title="How should your DVD play?" close={() => { if (!creating) close(); }}>
    <fieldset className="quick-start" disabled={creating}>
      <div className="starter-art">
        <div className="starter-screen" data-aspect={aspect} style={{ aspectRatio: aspect.replace(':', '/') }}>
          {menu && draft.project.menu.enabled ?
            <MenuCanvas mini project={draft.project} page={page} aspect={aspect} posterUrl={frames.url} /> :
            <Still path={order[0]!.linkedPath} time={0} />}
        </div>
        <div className="starter-caption">
          <strong>{menu && !motion ? 'Menu & cover' : 'Disc cover'}</strong>
          <span>{frames.scanning ? 'Finding frames…' : 'Choose a frame'}</span>
        </div>
        <div className="starter-frames">
          {frames.picks.map((pick, i) => <button key={pick.asset.id + '-' + pick.timeUs + '-' + i}
            aria-pressed={frames.selected === pick} onClick={() => frames.setChosen(pick)}
            title={pick.asset.displayName + ' · ' + displayTime(pick.timeUs)}>
            {pick.url ? <img alt="" src={pick.url} /> : <Still path={pick.asset.linkedPath} time={pick.timeUs} />}
            <small>{multi ? pick.asset.displayName : displayTime(pick.timeUs)}</small>
          </button>)}
        </div>
      </div>
      <div className="starter-choices">
        <label className="starter-name">Disc title<input maxLength={100} value={name} onFocus={event => event.target.select()}
          onChange={event => setName(event.target.value)} /></label>
        {longMovie && <label className="starter-toggle">Chapters every 5 minutes<input type="checkbox"
          role="switch" checked={intervals} onChange={event => setIntervals(event.target.checked)} /></label>}
        {multi && <section>
          <div className="starter-switch">
            <button aria-pressed={!separate} onClick={() => setSeparate(false)}>One movie</button>
            <button aria-pressed={separate} onClick={() => setSeparate(true)}>Separate films</button>
          </div>
          <p>{separate ? 'Keep each video as a film with its own chapters.' :
            'Play in order with a chapter at the start of each video.'}</p>
        </section>}
        <section>
          <label className="starter-toggle">Start with a menu<input type="checkbox" role="switch"
            checked={menu} onChange={event => setMenu(event.target.checked)} /></label>
          {menu ? <>
            <label className="starter-line">Design<select value={look}
              onChange={event => setLook(event.target.value as MenuLook)}>
              {looks.map(choice => <option key={choice}>{choice}</option>)}</select></label>
            <label className="starter-toggle">Motion montage<input type="checkbox" role="switch"
              checked={motion} onChange={event => setMotion(event.target.checked)} /></label>
            {motion && <p>See the moving background in Preview.</p>}
          </> : <p>Playback starts immediately with {order[0]!.displayName}.</p>}
        </section>
        <details>
          <summary>{format} · {aspect} · {draft.plan ? 'Best fit' : 'Disc settings'}</summary>
          <div className="starter-line">
            <select aria-label="DVD standard" value={format} onChange={e => setFormat(e.target.value as typeof format)}>
              <option>NTSC</option><option>PAL</option>
            </select>
            <select aria-label="Screen shape" value={aspect} onChange={e => setAspect(e.target.value as typeof aspect)}>
              <option>16:9</option><option>4:3</option>
            </select>
          </div>
          <p>Suggested from your footage. Choose the standard your DVD player supports.</p>
        </details>
        {multi && <details className="starter-order">
          <summary>Playback order · {order.length} videos</summary>
          {order.map((asset, i) => <div key={asset.id}>
            <span>{i + 1}. {asset.displayName}</span>
            <button disabled={!i} aria-label={'Move ' + asset.displayName + ' earlier'} onClick={() => move(i, i - 1)}>↑</button>
            <button disabled={i === order.length - 1} aria-label={'Move ' + asset.displayName + ' later'} onClick={() => move(i, i + 1)}>↓</button>
          </div>)}
        </details>}
      </div>
      {draft.issue && <p className="warn" role="status">{draft.issue} Open the editor to adjust.</p>}
      <footer><span>{creating ? 'Preparing artwork…' : 'You can change the design later.'}</span>
        <button onClick={() => void create('Content')}>Open editor</button>
        <button className="primary" disabled={!!draft.issue || !name.trim()} onClick={() => void create('Preview')}>
          <Icon name="play" /> Preview DVD
        </button>
      </footer>
    </fieldset>
  </Modal>;
}
