/**
 * Derived view state for the Trim & Cut screen.
 *
 * Trim never stores a second copy of the edit graph: every block, notch, edit
 * row, chapter diamond, and impact count below is projected from the canonical
 * composition through the shared film timeline helpers.
 */

import type {
	ChapterProjection,
	ClipId,
	CompiledFilmTimeline,
	MediaAssetId,
	Microseconds,
	OutputFrameRate,
	SegmentId,
	SourceRange
} from '$lib/types/filmComposition.types';
import { microseconds } from '$lib/types/filmComposition.types';
import type {
	FilmComposition,
	WorkspaceFilm,
	WorkspaceMediaAsset
} from '$lib/types/workspaceComposition.types';
import { projectSourceToFilm, removedSourceRanges } from './filmTimeline';
import { assetById, compileFilmSafely, projectFilmChapters } from './filmCompositionReadModel';

export type TrimEditKind = 'head_trim' | 'tail_trim' | 'interior_cut';

export interface TrimEdit {
	readonly id: string;
	readonly kind: TrimEditKind;
	readonly clipId: ClipId;
	readonly clipName: string;
	readonly clipIndex: number;
	readonly sourceRange: SourceRange;
	readonly durationUs: Microseconds;
	/** Where the removed material sits on the authored timeline, when known. */
	readonly filmTimeUs: Microseconds | null;
	readonly label: string;
}

export interface TrimClipBlock {
	readonly clipId: ClipId;
	readonly mediaAssetId: MediaAssetId;
	readonly index: number;
	readonly name: string;
	readonly filmStartUs: Microseconds;
	readonly filmEndUs: Microseconds;
	readonly authoredDurationUs: Microseconds;
	readonly sourceDurationUs: Microseconds;
	readonly firstRetainedSourceUs: Microseconds;
	readonly lastRetainedSourceUs: Microseconds;
	readonly isMissing: boolean;
	readonly hasEdits: boolean;
	readonly frameRate: number | null;
	readonly segmentIds: readonly SegmentId[];
}

/** A collapsed cut notch: removed material sitting between two retained spans. */
export interface TrimCutNotch {
	readonly clipId: ClipId;
	readonly filmTimeUs: Microseconds;
	readonly sourceRange: SourceRange;
	readonly durationUs: Microseconds;
}

export interface TrimChapterMarker {
	readonly chapterId: string;
	readonly label: string;
	readonly filmTimeUs: Microseconds;
	readonly isGenerated: boolean;
}

export interface TrimFilmView {
	readonly film: WorkspaceFilm;
	readonly timeline: CompiledFilmTimeline | null;
	readonly authoredDurationUs: Microseconds;
	readonly blocks: readonly TrimClipBlock[];
	readonly notches: readonly TrimCutNotch[];
	readonly edits: readonly TrimEdit[];
	readonly chapters: readonly TrimChapterMarker[];
	readonly parkedChapters: readonly ChapterProjection[];
}

function editLabel(kind: TrimEditKind, clipName: string): string {
	if (kind === 'head_trim') return `Trimmed start of ${clipName}`;
	if (kind === 'tail_trim') return `Trimmed end of ${clipName}`;
	return `Removed section in ${clipName}`;
}

function classifyRange(
	range: SourceRange,
	sourceDurationUs: Microseconds
): TrimEditKind {
	if (range.startUs === 0) return 'head_trim';
	if (range.endUs >= sourceDurationUs) return 'tail_trim';
	return 'interior_cut';
}

export function buildTrimFilmView(
	film: WorkspaceFilm,
	composition: FilmComposition,
	outputFrameRate: OutputFrameRate
): TrimFilmView {
	const assets = assetById(composition);
	const timeline = compileFilmSafely(film, composition.mediaAssets, outputFrameRate);
	const blocks: TrimClipBlock[] = [];
	const notches: TrimCutNotch[] = [];
	const edits: TrimEdit[] = [];

	let cursor = microseconds(0);
	for (const [index, clip] of film.clips.entries()) {
		const asset: WorkspaceMediaAsset | undefined = assets.get(clip.mediaAssetId);
		const sourceDurationUs = asset?.sourceDurationUs ?? microseconds(0);
		const authoredDurationUs = microseconds(
			clip.segments.reduce((total, segment) => total + segment.sourceEndUs - segment.sourceStartUs, 0)
		);
		const filmStartUs = cursor;
		const filmEndUs = microseconds(cursor + authoredDurationUs);
		cursor = filmEndUs;
		const clipName = asset?.displayName ?? 'Missing original';
		const isMissing = asset === undefined || asset.availability !== 'available';

		blocks.push({
			clipId: clip.id,
			mediaAssetId: clip.mediaAssetId,
			index,
			name: clipName,
			filmStartUs,
			filmEndUs,
			authoredDurationUs,
			sourceDurationUs,
			firstRetainedSourceUs: clip.segments[0]?.sourceStartUs ?? microseconds(0),
			lastRetainedSourceUs: clip.segments.at(-1)?.sourceEndUs ?? microseconds(0),
			isMissing,
			hasEdits: false,
			frameRate: asset?.videoTracks[0]?.frameRate ?? null,
			segmentIds: clip.segments.map((segment) => segment.id)
		});

		if (!asset || sourceDurationUs <= 0) continue;

		for (const removed of removedSourceRanges(clip, sourceDurationUs)) {
			const kind = classifyRange(removed, sourceDurationUs);
			// Split siblings still own their side of the original. Only offer the
			// adjacent gap, unless a parked chapter needs its exact anchor back.
			let range = removed;
			if (kind !== 'interior_cut') {
				for (const other of film.clips) {
					if (other.id === clip.id || other.mediaAssetId !== clip.mediaAssetId) continue;
					for (const segment of other.segments) {
						if (segment.sourceStartUs >= range.endUs || segment.sourceEndUs <= range.startUs) continue;
						range = kind === 'head_trim'
							? { ...range, startUs: segment.sourceEndUs }
							: { ...range, endUs: segment.sourceStartUs };
					}
				}
				if (film.chapters.some(({ anchor }) => anchor.clipId === clip.id &&
					anchor.sourceTimeUs >= removed.startUs && anchor.sourceTimeUs < removed.endUs &&
					(anchor.sourceTimeUs < range.startUs || anchor.sourceTimeUs >= range.endUs)))
					range = removed;
				if (range.startUs >= range.endUs) continue;
			}
			const durationUs = microseconds(range.endUs - range.startUs);
			// An interior cut collapses to a notch at the first surviving frame after it.
			const resumeProjection = timeline
				? projectSourceToFilm(timeline, clip.id, range.endUs)
				: null;
			const filmTimeUs =
				resumeProjection?.filmTimeUs ?? (kind === 'tail_trim' ? filmEndUs : filmStartUs);

			edits.push({
				id: `${clip.id}:${range.startUs}-${range.endUs}`,
				kind,
				clipId: clip.id,
				clipName,
				clipIndex: index,
				sourceRange: range,
				durationUs,
				filmTimeUs,
				label: editLabel(kind, clipName)
			});

			if (kind === 'interior_cut') {
				notches.push({ clipId: clip.id, filmTimeUs, sourceRange: range, durationUs });
			}

			const block = blocks[index]!;
			blocks[index] = { ...block, hasEdits: true };
		}
	}

	const chapterProjections = projectFilmChapters(film, composition, outputFrameRate);
	const chapters: TrimChapterMarker[] = chapterProjections.active.flatMap((projection) =>
		projection.status === 'active'
			? [
					{
						chapterId: projection.chapter.id,
						label: projection.chapter.label,
						filmTimeUs: projection.filmTimeUs,
						isGenerated: projection.chapter.kind === 'generated_join'
					}
				]
			: []
	);

	return {
		film,
		timeline,
		authoredDurationUs: microseconds(cursor),
		blocks,
		notches,
		edits,
		chapters,
		parkedChapters: chapterProjections.parked
	};
}

/** The block a film time falls inside, for source-time readouts while scrubbing. */
export function blockAtFilmTime(
	view: TrimFilmView,
	filmTimeUs: Microseconds
): TrimClipBlock | null {
	return (
		view.blocks.find(
			(block) => block.filmStartUs <= filmTimeUs && filmTimeUs < block.filmEndUs
		) ??
		view.blocks.at(-1) ??
		null
	);
}

/** Find the exact reversible edit that contains a source-anchored chapter. */
export function editContainingSourceAnchor(
	view: TrimFilmView,
	clipId: ClipId,
	sourceTimeUs: Microseconds
): TrimEdit | null {
	return (
		view.edits.find(
			(edit) =>
				edit.clipId === clipId &&
				edit.sourceRange.startUs <= sourceTimeUs &&
				sourceTimeUs < edit.sourceRange.endUs
		) ?? null
	);
}
