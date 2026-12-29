import { dvdRate } from '$lib/dvd';
import { setFilmThumbnail, type Project } from '$lib/project';
import { setFilmPoster } from '$lib/services/filmCompositionEditing';
import { compileFilmSafely } from '$lib/services/filmCompositionReadModel';
import { projectFilmToSource, projectSourceToFilm } from '$lib/services/filmTimeline';
import { microseconds } from '$lib/types/filmComposition.types';
import type { WorkspaceFilm } from '$lib/types/workspaceComposition.types';

export function runtime(us: number) {
  const seconds = Math.round(us / 1_000_000);
  const hours = Math.floor(seconds / 3600);
  const two = (n: number) => String(n).padStart(2, '0');
  return (hours ? hours + ':' : '') + two(Math.floor(seconds / 60) % 60) + ':' + two(seconds % 60);
}

export function dropPosition(from: number, onto: number, fraction: number) {
  const after = fraction > 0.75 || (fraction >= 0.25 && from < onto);
  const index = onto + Number(after) - Number(from < onto);
  return { index, edge: after ? 'after' : 'before' };
}

export function posterTime(project: Project, film: WorkspaceFilm) {
  const timeline = compileFilmSafely(film, project.composition.mediaAssets, dvdRate(project.settings.format));
  if (!timeline) return 0;
  const anchor = film.posterAnchor;
  if (anchor) {
    const point = projectSourceToFilm(timeline, anchor.clipId, anchor.sourceTimeUs);
    if (point) return point.filmTimeUs;
  }
  const time = film.thumbnailTimeUs ?? 0;
  return time >= 0 && time < timeline.authoredDurationUs ? time : 0;
}

// Keep the selected frame attached to its clip even if the user has reordered clips.
// The thumbnail stores the requested seek time, while the anchor uses the decoded frame's PTS.
export function applyPoster(
  current: Project, original: Project, film: WorkspaceFilm, path: string, requestedUs: number, decodedUs: number,
) {
  const target = current.composition.films.find((item) => item.id === film.id);
  const rate = dvdRate(current.settings.format);
  const before = compileFilmSafely(film, original.composition.mediaAssets, rate);
  const point = before && projectFilmToSource(before, microseconds(decodedUs));
  const after = target && compileFilmSafely(target, current.composition.mediaAssets, rate);
  const projected = point && after && projectSourceToFilm(after, point.clipId, point.sourceTimeUs);
  const source = original.composition.mediaAssets.find((item) => item.id === point?.mediaAssetId);
  const asset = current.composition.mediaAssets.find((item) => item.id === projected?.mediaAssetId);
  if (!point || !projected || !source || source.id !== asset?.id || source.fingerprint !== asset.fingerprint)
    throw new Error('The film changed. Choose the poster again.');
  const { composition } = setFilmPoster(current.composition, film.id, {
    clipId: point.clipId, sourceTimeUs: point.sourceTimeUs,
  });
  return setFilmThumbnail({ ...current, composition }, film.id, path,
    projected.filmTimeUs === decodedUs ? requestedUs : projected.filmTimeUs);
}
