import { dvdPreflight } from './dvd';
import { subtitleLanguage } from './subtitleLanguage';
import { addOriginal, createProject, ids, newId, setFilmThumbnail, type DiscSettings, type Project } from './project';
import { composeLook, startMenu } from './menuStudio';
import { menuTargets } from './menuTargets';
import { replaceIntervalChapters } from './services/chapterAuthoring';
import { combineFilms, MAX_DVD_SUBTITLE_STREAMS_PER_FILM } from './services/filmCompositionEditing';
import { generateChapterPages } from './services/menuChapterPageGeneration';
import {
  createButtonElement, createDefaultDocument, createPage, documentToConfig,
  reconcilePage,
} from './services/menuExperienceDocument';
import { microseconds } from './types/filmComposition.types';
import type { WorkspaceMediaAsset, WorkspaceSubtitleAsset } from './types/workspaceComposition.types';
import type { MenuLook } from './types/menuContract';

export function suggestedSettings(assets: WorkspaceMediaAsset[]) {
  let wide = 0;
  let pal = 0;
  for (const asset of assets) {
    const track = asset.videoTracks[0];
    if (!track) continue;
    const [width, height] = track.aspectRatio.split(':').map(Number);
    const ratio = width && height ? width / height : track.width / track.height;
    wide += (ratio > 1.55 ? 1 : -1) * asset.sourceDurationUs;
    pal += ([25, 50].includes(track.frameRate) ? 1 : -1) * asset.sourceDurationUs;
  }
  return {
    aspect: wide >= 0 ? '16:9' : '4:3',
    format: pal > 0 ? 'PAL' : 'NTSC',
  } satisfies Pick<DiscSettings, 'aspect' | 'format'>;
}

export function assemble(assets: WorkspaceMediaAsset[], separate: boolean, intervals = false) {
  let project = createProject();
  Object.assign(project.settings, suggestedSettings(assets));
  for (const asset of assets) project = addOriginal(project, asset, true);
  if (assets.length > 1 && !separate) {
    const { composition } = combineFilms(project.composition,
      project.composition.films.map(f => f.id), { addJoinChapters: true }, ids);
    const film = composition.films[0]!;
    project.composition = { ...composition, films: [{ ...film, startChapterLabelOverride: assets[0]!.displayName }] };
  }
  if (assets.length === 1 && intervals) {
    const film = project.composition.films[0]!;
    const duration = assets[0]!.sourceDurationUs;
    const anchors = [];
    for (let t = 300_000_000; t <= duration - 30_000_000 && anchors.length < 98; t += 300_000_000)
      anchors.push({ clipId: film.clips[0]!.id, sourceTimeUs: microseconds(t) });
    project.composition = { ...project.composition,
      films: [{ ...film, chapters: replaceIntervalChapters([], anchors, ids.chapter) }] };
  }
  return project;
}

export function quickMenu(project: Project, look: MenuLook) {
  const { films, chapters } = menuTargets(project);
  const first = films[0]!;
  let doc = startMenu(createDefaultDocument(), films, project.name, newId);
  if (films.length === 1 && chapters.length > 1) {
    const generated = generateChapterPages(doc, first, chapters, newId, 1);
    if (generated.refusedReason || generated.skippedChapterIds.length)
      throw new Error(generated.refusedReason ?? 'There are too many chapters for this menu.');
    doc = generated.state;
  } else if (films.length > 9) {
    // Page the index before buttons get too small to read on a TV.
    const main = doc.pages[0]!;
    const pages = Array.from({ length: Math.ceil(films.length / 9) }, (_, index) =>
      createPage({ id: newId(), name: 'Films ' + (index + 1), kind: 'index', titleText: 'Choose a film' }));
    const index = pages.map((page, i) => {
      const elements = films.slice(i * 9, i * 9 + 9).map(film => createButtonElement(page, {
        label: film.name, action: { type: 'play_film', filmId: film.id },
      }, newId));
      for (const [label, dest] of [['Previous', pages[i - 1]], ['Main menu', main], ['Next', pages[i + 1]]] as const) {
        if (dest) elements.push(createButtonElement(page, {
          label, action: { type: 'navigate_page', pageId: dest.id },
        }, newId));
      }
      return reconcilePage({ ...page, elements });
    });
    doc = { ...doc, pages: [reconcilePage({ ...main, elements: [
      createButtonElement(main, { label: 'Play all', action: { type: 'play_all' } }, newId),
      createButtonElement(main, { label: 'Choose a film', action: { type: 'navigate_page', pageId: pages[0]!.id } }, newId),
    ] }), ...index] };
  }
  doc.pages = doc.pages.map((page, i) => {
    const styled = composeLook(page, look, first.id);
    if (i !== 0) return styled;
    return {
      ...styled,
      elements: styled.elements.map(item => item.slot !== 'button' ? item : {
        ...item,
        label: item.action.type === 'play_film' ? 'Play movie' :
          item.action.type === 'navigate_page' ? (films.length === 1 ? 'Chapters' : 'Choose a film') : item.label,
      }),
    };
  });
  return documentToConfig(doc);
}

export type FrameChoice = { asset: WorkspaceMediaAsset; timeUs: number };

export function applyCover(draft: Project, { asset, timeUs }: FrameChoice, path: string): Project {
  const film = draft.composition.films.find(f => f.clips.some(c => c.mediaAssetId === asset.id))!;
  let offset = 0;
  const clip = film.clips.find(c => {
    if (c.mediaAssetId === asset.id) return true;
    offset += c.segments[0]!.sourceEndUs;
    return false;
  })!;
  const still = setFilmThumbnail(draft, film.id, path, offset + timeUs);
  const films = still.composition.films.map(f => f.id === film.id ? {
    ...f, posterAnchor: { clipId: clip.id, sourceTimeUs: microseconds(timeUs) },
  } : f);
  const pages = still.menu.pages.map(page => page.id !== still.menu.mainPageId || page.background.sequence?.montage
    ? page : { ...page, background: { ...page.background, imagePath: path, filmId: undefined } });
  return { ...still, thumbnailPath: path, composition: { ...still.composition, films },
    menu: still.menu.enabled ? { ...still.menu, pages } : still.menu };
}

export function fitQuality(project: Project): Project {
  try {
    const { recommendedKbps } = dvdPreflight(project);
    return { ...project, settings: { ...project.settings, videoKbps: recommendedKbps } };
  } catch {
    // The editor must still open for material that needs trimming or a larger disc.
    return project;
  }
}

export function attachCaption(project: Project, asset: WorkspaceMediaAsset, prepared: WorkspaceSubtitleAsset,
  targetId?: string): Project {
  if (prepared.preparationState !== 'ready' || !prepared.filePath || prepared.mediaAssetId !== asset.id)
    throw new Error('This subtitle copy is unavailable. Try saving it again.');
  const linked = project.composition.mediaAssets.find(a => a.id === asset.id);
  if (linked && linked.fingerprint !== asset.fingerprint) throw new Error('Check the original before adding subtitles.');
  const next = linked ? project : addOriginal(project, asset, true);
  const target = next.composition.films.find(f => (!targetId || f.id === targetId)
    && f.clips.some(c => c.mediaAssetId === asset.id));
  if (!target) throw new Error('Add the original to a film before applying subtitles.');
  if (target.subtitleStreams.filter(s => s.isEnabled).length >= MAX_DVD_SUBTITLE_STREAMS_PER_FILM)
    throw new Error('Disable a subtitle track before adding another one.');
  const stream = {
    id: ids.subtitleStream(), name: asset.displayName + ' subtitles',
    dvdLanguage: subtitleLanguage(prepared.language), role: 'subtitles' as const,
    isEnabled: true, isDefault: false,
    contributions: target.clips.filter(c => c.mediaAssetId === asset.id)
      .map(c => ({ clipId: c.id, subtitleAssetId: prepared.id })),
  };
  return { ...next, stage: 'Content', composition: {
    mediaAssets: next.composition.mediaAssets.map(a => a.id !== asset.id ? a :
      { ...a, subtitleAssets: [...a.subtitleAssets.filter(s => s.id !== prepared.id), prepared] }),
    films: next.composition.films.map(f => f !== target ? f : { ...f, subtitleStreams: [...f.subtitleStreams, stream] }),
  } };
}
