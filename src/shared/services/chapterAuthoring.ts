import {
	microseconds,
	type ChapterAnchor,
	type ChapterId,
	type FilmChapter,
	type CompiledFilmTimeline,
	type Microseconds
} from '$lib/types/filmComposition.types';
import { projectFilmToSource } from './filmTimeline';

export interface ChapterInsertionTarget {
	readonly anchor: ChapterAnchor;
	readonly filmTimeUs: Microseconds;
	readonly adjustedFromEnd: boolean;
}

/**
 * Resolve a requested authored-film position to a durable source anchor.
 *
 * Film spans are half-open, so the exact film end is not itself playable. A
 * playhead parked there is clamped to the final source microsecond instead of
 * silently failing or creating an immediately parked chapter.
 */
export function resolveChapterInsertion(
	timeline: CompiledFilmTimeline,
	requestedFilmTimeUs: Microseconds
): ChapterInsertionTarget | null {
	if (timeline.authoredDurationUs <= 0 || timeline.spans.length === 0) return null;

	const lastPlayableFilmTimeUs = microseconds(timeline.authoredDurationUs - 1);
	const filmTimeUs = microseconds(
		Math.min(Math.max(requestedFilmTimeUs, 0), lastPlayableFilmTimeUs)
	);
	const projection = projectFilmToSource(timeline, filmTimeUs);
	if (!projection) return null;

	return {
		anchor: { clipId: projection.clipId, sourceTimeUs: projection.sourceTimeUs },
		filmTimeUs,
		adjustedFromEnd: requestedFilmTimeUs >= timeline.authoredDurationUs
	};
}

/** Keep manual and join markers, and reuse the identities of unchanged interval markers. */
export function replaceIntervalChapters(
	chapters: readonly FilmChapter[],
	anchors: readonly ChapterAnchor[],
	newId: () => ChapterId
): FilmChapter[] {
	const at = (anchor: ChapterAnchor): string => JSON.stringify([anchor.clipId, anchor.sourceTimeUs]);
	const keep = chapters.filter((chapter) => chapter.kind !== 'generated_interval');
	const occupied = new Set(keep.map((chapter) => at(chapter.anchor)));
	const previous = new Map(chapters.map((chapter) => [at(chapter.anchor), chapter]));
	for (const [index, anchor] of anchors.entries()) {
		const key = at(anchor);
		if (occupied.has(key)) continue;
		occupied.add(key);
		keep.push(previous.get(key) ?? {
			id: newId(), label: `Chapter ${index + 2}`, kind: 'generated_interval', anchor
		});
	}
	return keep;
}
