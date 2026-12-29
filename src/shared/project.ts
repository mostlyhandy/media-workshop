import type { WorkspaceProjectSettingsView } from './types/packageContract';
import { documentToConfig, createDefaultDocument } from './services/menuExperienceDocument';
import { addFilmFromAsset } from './services/filmCompositionEditing';
import {
  chapterId,
  clipId,
  filmId,
  filmSubtitleStreamId,
  mediaAssetId,
  segmentId,
  subtitleAssetId,
} from './services/filmTimeline';
import type { MenuConfig } from './types/menu.types';
import type {
  CompositionIdFactory,
  FilmComposition,
  WorkspaceMediaAsset,
  WorkspaceFilm,
} from './types/workspaceComposition.types';

export interface DiscSettings {
  format: 'NTSC' | 'PAL';
  aspect: '4:3' | '16:9';
  audio: 'AC3' | 'MP2' | 'PCM';
  capacity: 'DVD-5' | 'DVD-9';
  output: 'folder' | 'iso';
  twoPass: boolean;
  videoKbps: number;
  audioKbps: number;
}

export interface Project {
  version: 1;
  id: string;
  name: string;
  stage: Stage;
  thumbnailPath?: string | null;
  importedEncoding?: Pick<WorkspaceProjectSettingsView, 'quality_preset' | 'hardware_acceleration' | 'audio_sample_rate'>;
  composition: FilmComposition;
  menu: MenuConfig;
  settings: DiscSettings;
}

export const stages = ['Content', 'Trim', 'Chapters', 'Menu', 'Preview', 'Burn'] as const;
export type Stage = (typeof stages)[number];
export const newId = (): string => crypto.randomUUID();
export const ids: CompositionIdFactory = {
  film: () => filmId(newId()),
  clip: () => clipId(newId()),
  segment: () => segmentId(newId()),
  chapter: () => chapterId(newId()),
  subtitleStream: () => filmSubtitleStreamId(newId()),
};

let defaultAudio: DiscSettings['audio'] = 'AC3';

// Set once at application startup. Loaded project settings always take precedence.
export function setDvdAudioDefault(audio: DiscSettings['audio']) {
  defaultAudio = audio;
}

export function createProject(name = 'Untitled disc'): Project {
  return {
    version: 1,
    id: newId(),
    name,
    stage: 'Content',
    composition: { mediaAssets: [], films: [] },
    menu: documentToConfig(createDefaultDocument()),
    settings: {
      format: 'NTSC',
      aspect: '16:9',
      audio: defaultAudio,
      capacity: 'DVD-5',
      output: 'folder',
      twoPass: false,
      videoKbps: 8000,
      audioKbps: 192,
    },
  };
}

export function addOriginal(project: Project, asset: WorkspaceMediaAsset, separate: boolean): Project {
  const composition = {
    ...project.composition,
    mediaAssets: [...project.composition.mediaAssets, asset],
  };
  return {
    ...project,
    composition: separate
      ? addFilmFromAsset(composition, asset, asset.displayName, ids).composition
      : composition,
  };
}

/** Merge filesystem facts into the current edit only if it still links to the checked source. */
export function applySourceChecks(
  project: Project,
  checked: readonly WorkspaceMediaAsset[],
  results: readonly WorkspaceMediaAsset[],
): Project {
  const originals = new Map(checked.map((asset) => [asset.id, asset]));
  const updates = new Map(results.map((asset) => [asset.id, asset]));
  const mediaAssets = project.composition.mediaAssets.map((asset) => {
    const original = originals.get(asset.id);
    const result = updates.get(asset.id);
    if (!result || original?.linkedPath !== asset.linkedPath || original.fingerprint !== asset.fingerprint)
      return asset;
    const { linkedPath, availability, fingerprint } = result;
    return { ...asset, linkedPath, availability, fingerprint };
  });
  return { ...project, composition: { ...project.composition, mediaAssets } };
}

/** Visit every on-disk reference. Shared paths stay shared and semantic artwork stays linked by ID. */
export function mapProjectPaths(project: Project, rewrite: (path: string) => string): Project {
  const path = (value: string | undefined): string | undefined =>
    value === undefined ? value : rewrite(value);
  const clip = <T extends { path: string }>(value: T | undefined): T | undefined =>
    value && { ...value, path: rewrite(value.path) };
  return {
    ...project,
    thumbnailPath: project.thumbnailPath && rewrite(project.thumbnailPath),
    composition: {
      mediaAssets: project.composition.mediaAssets.map((asset) => ({
        ...asset,
        linkedPath: rewrite(asset.linkedPath),
        thumbnailPath: asset.thumbnailPath && rewrite(asset.thumbnailPath),
        subtitleAssets: asset.subtitleAssets.map((subtitle) => ({
          ...subtitle,
          filePath: subtitle.filePath && rewrite(subtitle.filePath),
          provenance:
            subtitle.provenance.kind === 'external'
              ? { ...subtitle.provenance, sourcePath: rewrite(subtitle.provenance.sourcePath) }
              : { ...subtitle.provenance, managedPath: rewrite(subtitle.provenance.managedPath) },
        })),
      })),
      films: project.composition.films.map((film) => ({
        ...film,
        thumbnailPath: film.thumbnailPath && rewrite(film.thumbnailPath),
        startChapterThumbnailPath: path(film.startChapterThumbnailPath),
        chapters: film.chapters.map((chapter) => ({ ...chapter, thumbnailPath: path(chapter.thumbnailPath) })),
      })),
    },
    menu: {
      ...project.menu,
      firstPlay: clip(project.menu.firstPlay),
      pages: project.menu.pages.map((page) => ({
        ...page,
        audio: clip(page.audio),
        background: {
          ...page.background,
          imagePath: path(page.background.imagePath),
          video: clip(page.background.video),
        },
        buttons: page.buttons.map((button) => ({
          ...button, transition: clip(button.transition), thumbnailPath: path(button.thumbnailPath),
        })),
        customElements: page.customElements.map((element) =>
          element.type === 'image' ? { ...element, imagePath: path(element.imagePath) } : element,
        ),
      })),
    },
  };
}

export function chapterThumbnail(film: WorkspaceFilm, chapterId: string): string | undefined {
  return chapterId === 'start' ? film.startChapterThumbnailPath :
    film.chapters.find((chapter) => chapter.id === chapterId)?.thumbnailPath;
}

export function setFilmThumbnail(
  project: Project, filmId: string, path: string, thumbnailTimeUs: number, chapterId?: string,
): Project {
  const films = project.composition.films.map((film) => {
    if (film.id !== filmId) return film;
    if (!chapterId) return { ...film, thumbnailPath: path, thumbnailTimeUs };
    if (chapterId === 'start') {
      return { ...film, startChapterThumbnailPath: path, startChapterThumbnailTimeUs: thumbnailTimeUs };
    }
    const chapters = film.chapters.map((chapter) =>
      chapter.id === chapterId ? { ...chapter, thumbnailPath: path, thumbnailTimeUs } : chapter,
    );
    return { ...film, chapters };
  });
  return { ...project, composition: { ...project.composition, films } };
}

export function reconcileProject(project: Project, identity: () => string = newId): Project {
  const assetIds = new Map(
    project.composition.mediaAssets.map((asset) => [asset.id, mediaAssetId(identity())]),
  );
  const filmIds = new Map(project.composition.films.map((film) => [film.id, filmId(identity())]));
  const clipIds = new Map(
    project.composition.films.flatMap((film) =>
      film.clips.map((clip) => [clip.id, clipId(identity())] as const),
    ),
  );
  const chapterIds = new Map(
    project.composition.films.flatMap((film) =>
      film.chapters.map((chapter) => [chapter.id, chapterId(identity())] as const),
    ),
  );
  const subtitleIds = new Map(
    project.composition.mediaAssets.flatMap((asset) =>
      asset.subtitleAssets.map((subtitle) => [subtitle.id, subtitleAssetId(identity())] as const),
    ),
  );
  const remap = <T extends string>(table: Map<T, T>, value: T): T => table.get(value) ?? value;
  return {
    ...project,
    id: identity(),
    stage: 'Content',
    composition: {
      mediaAssets: project.composition.mediaAssets.map((asset) => ({
        ...asset,
        id: remap(assetIds, asset.id),
        subtitleAssets: asset.subtitleAssets.map((subtitle) => ({
          ...subtitle,
          id: remap(subtitleIds, subtitle.id),
          mediaAssetId: remap(assetIds, subtitle.mediaAssetId),
        })),
      })),
      films: project.composition.films.map((film) => ({
        ...film,
        id: remap(filmIds, film.id),
        clips: film.clips.map((clip) => ({
          ...clip,
          id: remap(clipIds, clip.id),
          mediaAssetId: remap(assetIds, clip.mediaAssetId),
          segments: clip.segments.map((segment) => ({ ...segment, id: segmentId(identity()) })),
        })),
        chapters: film.chapters.map((chapter) => ({
          ...chapter,
          id: remap(chapterIds, chapter.id),
          anchor: { ...chapter.anchor, clipId: remap(clipIds, chapter.anchor.clipId) },
        })),
        posterAnchor: film.posterAnchor && {
          ...film.posterAnchor,
          clipId: remap(clipIds, film.posterAnchor.clipId),
        },
        subtitleStreams: film.subtitleStreams.map((stream) => ({
          ...stream,
          id: filmSubtitleStreamId(identity()),
          contributions: stream.contributions.map((item) => ({
            clipId: remap(clipIds, item.clipId),
            subtitleAssetId: remap(subtitleIds, item.subtitleAssetId),
          })),
        })),
      })),
    },
    menu: {
      ...project.menu,
      pages: project.menu.pages.map((page) => ({
        ...page,
        background: {
          ...page.background,
          sequence: page.background.sequence && {
            ...page.background.sequence,
            shots: page.background.sequence.shots?.map(shot => ({
              ...shot,
              filmId: remap(filmIds, filmId(shot.filmId)),
              clipId: remap(clipIds, clipId(shot.clipId)),
            })),
          },
          filmId: page.background.filmId && remap(filmIds, filmId(page.background.filmId)),
        },
        filmId: page.filmId && remap(filmIds, filmId(page.filmId)),
        buttons: page.buttons.map((button) => {
          const { action } = button;
          if (action.type === 'play_film')
            return { ...button, action: { ...action, filmId: remap(filmIds, filmId(action.filmId)) } };
          if (action.type !== 'play_chapter') return button;
          return {
            ...button,
            action: {
              ...action,
              filmId: remap(filmIds, filmId(action.filmId)),
              chapterId: remap(chapterIds, chapterId(action.chapterId)),
            },
          };
        }),
        customElements: page.customElements.map((element) => {
          if (element.type !== 'image' || !element.mediaSource) return element;
          const source = element.mediaSource;
          const target = remap(filmIds, filmId(source.filmId));
          return {
            ...element,
            mediaSource:
              source.type === 'chapter_still'
                ? {
                    ...source,
                    filmId: target,
                    chapterId: remap(chapterIds, chapterId(source.chapterId)),
                  }
                : { ...source, filmId: target },
          };
        }),
      })),
    },
  };
}
