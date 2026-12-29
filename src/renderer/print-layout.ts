import type { Project } from '$lib/project';
import { filmAuthoredDurationUs, filmHasActivePoster } from '$lib/services/filmTimeline';
import { normalizeHexColor } from '$lib/types/menu.types';
import type { WorkspaceFilm } from '$lib/types/workspaceComposition.types';

// Trimmed sizes in millimetres. The marks sit outside the finished piece.
export const paper = {
  wrap: { width: 273, height: 183, spine: 14 },
  insert: { width: 120, height: 180, spine: 0 },
};
export type Format = keyof typeof paper;
export const margin = 2.5;

export interface Picture {
  path: string;
  timeUs?: number;
}

function poster(project: Project, film: WorkspaceFilm): Picture | undefined {
  if (film.thumbnailPath) return { path: film.thumbnailPath };
  const anchor = filmHasActivePoster(film) && film.posterAnchor;
  const clip = anchor ? film.clips.find((item) => item.id === anchor.clipId) : film.clips[0];
  const asset = project.composition.mediaAssets.find((item) => item.id === clip?.mediaAssetId);
  const timeUs = anchor ? anchor.sourceTimeUs : clip?.segments[0]?.sourceStartUs;
  if (asset?.availability === 'available' && timeUs !== undefined) return { path: asset.linkedPath, timeUs };
  if (asset?.thumbnailPath) return { path: asset.thumbnailPath };
}

function runtime(us: number): string {
  const seconds = Math.round(us / 1_000_000);
  const hours = Math.floor(seconds / 3600);
  const two = (value: number) => String(value).padStart(2, '0');
  return (hours ? hours + ':' : '') + two(Math.floor(seconds / 60) % 60) + ':' + two(seconds % 60);
}

export function printLayout(project: Project, cover: string | null) {
  const menu = project.menu;
  const page = menu.pages.find((item) => item.id === menu.mainPageId) ?? menu.pages[0];
  const background = page?.background;
  const films = [...project.composition.films].sort((a, b) => a.discOrder - b.discOrder);
  const entries = films.map((film, i) => ({
    number: String(i + 1).padStart(2, '0'),
    name: film.name,
    duration: runtime(filmAuthoredDurationUs(film)),
    picture: poster(project, film),
  }));
  const artwork: { name: string; picture: Picture }[] = [];
  if (background?.imagePath) artwork.push({ name: 'Menu background', picture: { path: background.imagePath } });
  else if (background?.video) {
    const { path, sourceInUs } = background.video;
    artwork.push({ name: 'Menu frame', picture: { path, timeUs: sourceInUs } });
  }
  if (project.thumbnailPath) artwork.push({ name: 'Project artwork', picture: { path: project.thumbnailPath } });
  const selected = films.findIndex((film) => film.id === cover);
  const main = films.findIndex((film) => film.id === background?.filmId);
  const preferred = entries[selected]?.picture ?? entries[main]?.picture;
  for (const { number, name, picture } of entries) {
    if (picture) artwork.push({ name: number + ' · ' + name, picture });
  }
  return {
    entries,
    artwork,
    initial: Math.max(0, artwork.findIndex((item) => item.picture === preferred)),
    duration: runtime(films.reduce((total, film) => total + filmAuthoredDurationUs(film), 0)),
    accent: normalizeHexColor(background?.accent, '#ff974e'),
    ground: normalizeHexColor(background?.color, '#463027'),
    serif: page?.titleConfig.fontFamily === 'Serif' || background?.look === 'First edition' ||
      background?.look === 'Palace',
    specs: project.settings.format + '  /  ' + project.settings.aspect,
  };
}

export type Layout = ReturnType<typeof printLayout>;

export function printPages(entries: Layout['entries'], format: Format) {
  const capacity = 9;
  const count = format === 'wrap' ? 1 : Math.max(1, Math.ceil(entries.length / capacity));
  return Array.from({ length: count }, (_, i) => {
    const more = format === 'wrap' && entries.length > capacity ? entries.length - capacity + 1 : 0;
    return {
      rows: entries.slice(i * capacity, (i + 1) * capacity - (more ? 1 : 0)),
      more,
    };
  });
}
