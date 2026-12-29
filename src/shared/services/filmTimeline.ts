import type {
	ChapterId,
	ChapterProjection,
	Clip,
	ClipEditResult,
	ClipId,
	CompiledFilmTimeline,
	CompiledTimelineClip,
	CompiledTimelineSpan,
	Film,
	FilmId,
	FilmProjection,
	FilmSubtitleStreamId,
	FilmTimelineIssue,
	MediaAsset,
	MediaAssetId,
	Microseconds,
	OutputFrameRate,
	RetainedSegment,
	SegmentId,
	SourceProjection,
	SourceRange,
	SubtitleAssetId
} from '$lib/types/filmComposition.types';
import { microseconds } from '$lib/types/filmComposition.types';

const MICROSECONDS_PER_SECOND = 1_000_000;

export const MAX_RETAINED_SEGMENTS_PER_FILM = 256;
export const NTSC_OUTPUT_FRAME_RATE: OutputFrameRate = {
	numerator: 30_000,
	denominator: 1_001
};
export const PAL_OUTPUT_FRAME_RATE: OutputFrameRate = {
	numerator: 25,
	denominator: 1
};

export class FilmTimelineInvariantError extends Error {
	readonly issues: readonly FilmTimelineIssue[];

	constructor(issues: readonly FilmTimelineIssue[]) {
		super(issues.map((issue) => `${issue.path}: ${issue.message}`).join('\n'));
		this.name = 'FilmTimelineInvariantError';
		this.issues = issues;
	}
}

function assertSafeInteger(value: number, label: string): void {
	if (!Number.isSafeInteger(value)) {
		throw new RangeError(`${label} must be a safe integer`);
	}
}

function asIdentifier<Value extends string>(value: string, label: string): Value {
	if (value.trim().length === 0) throw new RangeError(`${label} cannot be empty`);
	return value as Value;
}

export function secondsToMicroseconds(seconds: number): Microseconds {
	if (!Number.isFinite(seconds)) throw new RangeError('Seconds must be finite');
	return microseconds(Math.round(seconds * MICROSECONDS_PER_SECOND));
}

export function microsecondsToSeconds(value: Microseconds): number {
	return value / MICROSECONDS_PER_SECOND;
}

export function addMicroseconds(left: Microseconds, right: Microseconds): Microseconds {
	return microseconds(left + right);
}

export function subtractMicroseconds(left: Microseconds, right: Microseconds): Microseconds {
	return microseconds(left - right);
}

export function mediaAssetId(value: string): MediaAssetId {
	return asIdentifier<MediaAssetId>(value, 'Media asset ID');
}

export function filmId(value: string): FilmId {
	return asIdentifier<FilmId>(value, 'Film ID');
}

export function clipId(value: string): ClipId {
	return asIdentifier<ClipId>(value, 'Clip ID');
}

export function segmentId(value: string): SegmentId {
	return asIdentifier<SegmentId>(value, 'Segment ID');
}

export function chapterId(value: string): ChapterId {
	return asIdentifier<ChapterId>(value, 'Chapter ID');
}

export function subtitleAssetId(value: string): SubtitleAssetId {
	return asIdentifier<SubtitleAssetId>(value, 'Subtitle asset ID');
}

export function filmSubtitleStreamId(value: string): FilmSubtitleStreamId {
	return asIdentifier<FilmSubtitleStreamId>(value, 'Film subtitle stream ID');
}

function segmentDuration(segment: RetainedSegment): Microseconds {
	return microseconds(segment.sourceEndUs - segment.sourceStartUs);
}

export function clipAuthoredDurationUs(clip: Clip): Microseconds {
	return clip.segments.reduce(
		(total, segment) => addMicroseconds(total, segmentDuration(segment)),
		microseconds(0)
	);
}

export function filmAuthoredDurationUs(film: Film): Microseconds {
	return film.clips.reduce(
		(total, clip) => addMicroseconds(total, clipAuthoredDurationUs(clip)),
		microseconds(0)
	);
}

/**
 * Whether this film currently has a poster frame the disc can actually show.
 *
 * The anchor alone is not enough: it names a clip and a time *in the original*,
 * and a later trim can remove the footage it points at, leaving an anchor that
 * resolves to nothing. This is the frontend mirror of the native
 * `films_with_active_posters` set, which is the sole condition under which a
 * `film_poster` menu media source is saveable — so a surface that offers or
 * retargets a poster must ask this first rather than assuming an anchor works.
 *
 * Note this is unrelated to a film's `thumbnailPath`: that is a rendered image
 * a background job may or may not have produced yet, and having one implies
 * nothing about whether a poster frame was ever chosen.
 */
export function filmHasActivePoster(film: Film): boolean {
	const anchor = film.posterAnchor;
	if (!anchor || !Number.isSafeInteger(anchor.sourceTimeUs)) return false;
	const clip = film.clips.find((candidate) => candidate.id === anchor.clipId);
	return (
		clip?.segments.some(
			(segment) =>
				segment.sourceStartUs <= anchor.sourceTimeUs && anchor.sourceTimeUs < segment.sourceEndUs
		) ?? false
	);
}

function isValidOutputFrameRate(rate: OutputFrameRate): boolean {
	return (
		Number.isSafeInteger(rate.numerator) &&
		Number.isSafeInteger(rate.denominator) &&
		rate.numerator > 0 &&
		rate.denominator > 0
	);
}

/** Smallest whole-microsecond interval containing one rational output frame. */
export function minimumOutputFrameDurationUs(rate: OutputFrameRate): Microseconds {
	if (!isValidOutputFrameRate(rate)) {
		throw new RangeError(
			'Output frame-rate numerator and denominator must be positive safe integers'
		);
	}
	const numerator = BigInt(MICROSECONDS_PER_SECOND) * BigInt(rate.denominator);
	const denominator = BigInt(rate.numerator);
	const ceiling = (numerator + denominator - 1n) / denominator;
	return microseconds(Number(ceiling));
}

function containsAtLeastOneOutputFrame(durationUs: Microseconds, rate: OutputFrameRate): boolean {
	return (
		BigInt(durationUs) * BigInt(rate.numerator) >=
		BigInt(MICROSECONDS_PER_SECOND) * BigInt(rate.denominator)
	);
}

function issue(
	issues: FilmTimelineIssue[],
	code: FilmTimelineIssue['code'],
	path: string,
	message: string
): void {
	issues.push({ code, path, message });
}

/** Validate the complete UI composition graph without mutating it. */
export function validateFilmTimeline(
	film: Film,
	assets: readonly MediaAsset[],
	outputFrameRate: OutputFrameRate
): readonly FilmTimelineIssue[] {
	const issues: FilmTimelineIssue[] = [];
	const validOutputFrameRate = isValidOutputFrameRate(outputFrameRate);
	if (!validOutputFrameRate) {
		issue(
			issues,
			'invalid_output_frame_rate',
			'outputFrameRate',
			'Output frame-rate numerator and denominator must be positive safe integers'
		);
	}
	const assetById = new Map<MediaAssetId, MediaAsset>();
	const subtitleAssetById = new Map<SubtitleAssetId, MediaAsset['subtitleAssets'][number]>();
	const seenSubtitleAssetIds = new Set<SubtitleAssetId>();

	for (const [assetIndex, asset] of assets.entries()) {
		const assetPath = `assets[${assetIndex}]`;
		if (assetById.has(asset.id)) {
			issue(issues, 'duplicate_asset_id', `${assetPath}.id`, `Duplicate media asset ${asset.id}`);
		} else {
			assetById.set(asset.id, asset);
		}
		if (!Number.isSafeInteger(asset.sourceDurationUs) || asset.sourceDurationUs <= 0) {
			issue(
				issues,
				'invalid_asset_duration',
				`${assetPath}.sourceDurationUs`,
				'Source duration must be a positive safe-integer microsecond value'
			);
		}
		if (!Number.isSafeInteger(asset.containerStartUs)) {
			issue(
				issues,
				'invalid_container_start',
				`${assetPath}.containerStartUs`,
				'Container start must be a safe-integer microsecond value'
			);
		}

		for (const [subtitleIndex, subtitleAsset] of asset.subtitleAssets.entries()) {
			const subtitlePath = `${assetPath}.subtitleAssets[${subtitleIndex}]`;
			if (seenSubtitleAssetIds.has(subtitleAsset.id)) {
				issue(
					issues,
					'duplicate_subtitle_asset_id',
					`${subtitlePath}.id`,
					`Duplicate subtitle asset ${subtitleAsset.id}`
				);
			}
			seenSubtitleAssetIds.add(subtitleAsset.id);
			subtitleAssetById.set(subtitleAsset.id, subtitleAsset);
			if (subtitleAsset.mediaAssetId !== asset.id) {
				issue(
					issues,
					'subtitle_asset_owner_mismatch',
					`${subtitlePath}.mediaAssetId`,
					'Subtitle asset must belong to its containing media asset'
				);
			}
		}
	}

	if (!Number.isSafeInteger(film.discOrder) || film.discOrder < 0) {
		issue(
			issues,
			'invalid_disc_order',
			'film.discOrder',
			'Disc order must be a non-negative safe integer'
		);
	}
	if (film.clips.length === 0)
		issue(issues, 'empty_film', 'film.clips', 'A film must contain at least one clip');
	const retainedSegmentCount = film.clips.reduce((count, clip) => count + clip.segments.length, 0);
	if (retainedSegmentCount > MAX_RETAINED_SEGMENTS_PER_FILM) {
		issue(
			issues,
			'too_many_retained_segments',
			'film.clips',
			`Film has ${retainedSegmentCount} retained segments; split the film to remain at or below ${MAX_RETAINED_SEGMENTS_PER_FILM}`
		);
	}

	const seenClipIds = new Set<ClipId>();
	const seenSegmentIds = new Set<SegmentId>();
	const clipById = new Map<ClipId, Clip>();

	for (const [clipIndex, clip] of film.clips.entries()) {
		const clipPath = `film.clips[${clipIndex}]`;
		if (seenClipIds.has(clip.id))
			issue(issues, 'duplicate_clip_id', `${clipPath}.id`, `Duplicate clip ${clip.id}`);
		seenClipIds.add(clip.id);
		clipById.set(clip.id, clip);
		const asset = assetById.get(clip.mediaAssetId);
		if (!asset)
			issue(
				issues,
				'missing_media_asset',
				`${clipPath}.mediaAssetId`,
				`Missing media asset ${clip.mediaAssetId}`
			);
		if (
			clip.selectedAudioStreamIndex !== null &&
			(!Number.isSafeInteger(clip.selectedAudioStreamIndex) || clip.selectedAudioStreamIndex < 0)
		) {
			issue(
				issues,
				'invalid_audio_stream_index',
				`${clipPath}.selectedAudioStreamIndex`,
				'Audio stream index must be null or a non-negative safe integer'
			);
		}
		if (clip.segments.length === 0)
			issue(
				issues,
				'empty_clip',
				`${clipPath}.segments`,
				'A clip must retain at least one segment'
			);

		let previousEnd: Microseconds | null = null;
		for (const [segmentIndex, segment] of clip.segments.entries()) {
			const segmentPath = `${clipPath}.segments[${segmentIndex}]`;
			if (seenSegmentIds.has(segment.id))
				issue(
					issues,
					'duplicate_segment_id',
					`${segmentPath}.id`,
					`Duplicate segment ${segment.id}`
				);
			seenSegmentIds.add(segment.id);
			const validBounds =
				Number.isSafeInteger(segment.sourceStartUs) &&
				Number.isSafeInteger(segment.sourceEndUs) &&
				segment.sourceStartUs >= 0 &&
				segment.sourceStartUs < segment.sourceEndUs;
			if (!validBounds) {
				issue(
					issues,
					'invalid_segment_bounds',
					segmentPath,
					'Segment must be a non-empty, non-negative half-open interval'
				);
			} else {
				if (asset && segment.sourceEndUs > asset.sourceDurationUs) {
					issue(
						issues,
						'segment_outside_source',
						segmentPath,
						'Segment extends beyond its source duration'
					);
				}
				if (
					validOutputFrameRate &&
					!containsAtLeastOneOutputFrame(segmentDuration(segment), outputFrameRate)
				) {
					issue(
						issues,
						'segment_too_short',
						segmentPath,
						`Segment is shorter than one ${outputFrameRate.numerator}/${outputFrameRate.denominator} output frame`
					);
				}
			}
			if (previousEnd !== null && segment.sourceStartUs < previousEnd) {
				issue(
					issues,
					'segments_not_ordered',
					segmentPath,
					'Segments must be source-ordered and non-overlapping'
				);
			}
			previousEnd = segment.sourceEndUs;
		}
	}

	const seenChapterIds = new Set<string>();
	for (const [chapterIndex, chapter] of film.chapters.entries()) {
		const chapterPath = `film.chapters[${chapterIndex}]`;
		if (seenChapterIds.has(chapter.id))
			issue(issues, 'duplicate_chapter_id', `${chapterPath}.id`, `Duplicate chapter ${chapter.id}`);
		seenChapterIds.add(chapter.id);
		if (!Number.isSafeInteger(chapter.anchor.sourceTimeUs) || chapter.anchor.sourceTimeUs < 0) {
			issue(
				issues,
				'invalid_chapter_time',
				`${chapterPath}.anchor.sourceTimeUs`,
				'Chapter source time must be a non-negative safe integer'
			);
		}
		if (!clipById.has(chapter.anchor.clipId)) {
			issue(
				issues,
				'missing_chapter_clip',
				`${chapterPath}.anchor.clipId`,
				`Missing chapter clip ${chapter.anchor.clipId}`
			);
		}
	}

	const seenStreamIds = new Set<FilmSubtitleStreamId>();
	let defaultStreamCount = 0;
	for (const [streamIndex, stream] of film.subtitleStreams.entries()) {
		const streamPath = `film.subtitleStreams[${streamIndex}]`;
		if (seenStreamIds.has(stream.id))
			issue(
				issues,
				'duplicate_subtitle_stream_id',
				`${streamPath}.id`,
				`Duplicate subtitle stream ${stream.id}`
			);
		seenStreamIds.add(stream.id);
		if (stream.isDefault) defaultStreamCount += 1;
		const contributedClips = new Set<ClipId>();
		for (const [contributionIndex, contribution] of stream.contributions.entries()) {
			const contributionPath = `${streamPath}.contributions[${contributionIndex}]`;
			if (contributedClips.has(contribution.clipId)) {
				issue(
					issues,
					'duplicate_subtitle_contribution',
					contributionPath,
					`Clip ${contribution.clipId} contributes more than once to this stream`
				);
			}
			contributedClips.add(contribution.clipId);
			const clip = clipById.get(contribution.clipId);
			if (!clip)
				issue(
					issues,
					'missing_subtitle_clip',
					`${contributionPath}.clipId`,
					`Missing subtitle clip ${contribution.clipId}`
				);
			const subtitleAsset = subtitleAssetById.get(contribution.subtitleAssetId);
			if (!subtitleAsset) {
				issue(
					issues,
					'missing_subtitle_asset',
					`${contributionPath}.subtitleAssetId`,
					`Missing subtitle asset ${contribution.subtitleAssetId}`
				);
			} else if (clip && subtitleAsset.mediaAssetId !== clip.mediaAssetId) {
				issue(
					issues,
					'subtitle_contribution_owner_mismatch',
					contributionPath,
					'Subtitle contribution must use an asset from the clip original'
				);
			}
		}
	}
	if (defaultStreamCount > 1)
		issue(
			issues,
			'multiple_default_subtitle_streams',
			'film.subtitleStreams',
			'A film can have at most one default subtitle stream'
		);

	// An anchor that exists but resolves to nothing is the invalid case; having no
	// anchor at all is simply a film without a poster.
	if (film.posterAnchor && !filmHasActivePoster(film)) {
		issue(
			issues,
			'invalid_poster_anchor',
			'film.posterAnchor',
			'Poster must reference retained footage in this film'
		);
	}

	return issues;
}

export function compileFilmTimeline(
	film: Film,
	assets: readonly MediaAsset[],
	outputFrameRate: OutputFrameRate
): CompiledFilmTimeline {
	const issues = validateFilmTimeline(film, assets, outputFrameRate);
	if (issues.length > 0) throw new FilmTimelineInvariantError(issues);

	const spans: CompiledTimelineSpan[] = [];
	const compiledClips: CompiledTimelineClip[] = [];
	const assetById = new Map(assets.map((asset) => [asset.id, asset]));
	let filmCursor = microseconds(0);
	for (const clip of film.clips) {
		const sourceDurationUs = assetById.get(clip.mediaAssetId)?.sourceDurationUs;
		if (sourceDurationUs === undefined) {
			throw new FilmTimelineInvariantError([
				{
					code: 'missing_media_asset',
					path: `film.clips.${clip.id}.mediaAssetId`,
					message: `Missing media asset ${clip.mediaAssetId}`
				}
			]);
		}
		const clipStartUs = filmCursor;
		let clipCursor = microseconds(0);
		const clipSpans: CompiledTimelineSpan[] = [];
		for (const segment of clip.segments) {
			const duration = segmentDuration(segment);
			const span: CompiledTimelineSpan = {
				filmId: film.id,
				clipId: clip.id,
				mediaAssetId: clip.mediaAssetId,
				segmentId: segment.id,
				sourceStartUs: segment.sourceStartUs,
				sourceEndUs: segment.sourceEndUs,
				clipStartUs: clipCursor,
				clipEndUs: addMicroseconds(clipCursor, duration),
				filmStartUs: filmCursor,
				filmEndUs: addMicroseconds(filmCursor, duration)
			};
			clipSpans.push(span);
			spans.push(span);
			clipCursor = span.clipEndUs;
			filmCursor = span.filmEndUs;
		}
		compiledClips.push({
			clipId: clip.id,
			mediaAssetId: clip.mediaAssetId,
			sourceDurationUs,
			filmStartUs: clipStartUs,
			filmEndUs: filmCursor,
			authoredDurationUs: clipCursor,
			spans: clipSpans
		});
	}

	return {
		filmId: film.id,
		authoredDurationUs: filmCursor,
		clips: compiledClips,
		spans
	};
}

export function projectSourceToFilm(
	timeline: CompiledFilmTimeline,
	clip: ClipId,
	sourceTimeUs: Microseconds
): SourceProjection | null {
	const span = timeline.spans.find(
		(candidate) =>
			candidate.clipId === clip &&
			candidate.sourceStartUs <= sourceTimeUs &&
			sourceTimeUs < candidate.sourceEndUs
	);
	if (!span) return null;
	const sourceOffset = microseconds(sourceTimeUs - span.sourceStartUs);
	return {
		filmId: timeline.filmId,
		clipId: span.clipId,
		mediaAssetId: span.mediaAssetId,
		segmentId: span.segmentId,
		sourceTimeUs,
		clipTimeUs: addMicroseconds(span.clipStartUs, sourceOffset),
		filmTimeUs: addMicroseconds(span.filmStartUs, sourceOffset)
	};
}

export function projectFilmToSource(
	timeline: CompiledFilmTimeline,
	filmTimeUs: Microseconds
): FilmProjection | null {
	const span = timeline.spans.find(
		(candidate) => candidate.filmStartUs <= filmTimeUs && filmTimeUs < candidate.filmEndUs
	);
	if (!span) return null;
	const filmOffset = microseconds(filmTimeUs - span.filmStartUs);
	return {
		filmId: timeline.filmId,
		clipId: span.clipId,
		mediaAssetId: span.mediaAssetId,
		segmentId: span.segmentId,
		filmTimeUs,
		clipTimeUs: addMicroseconds(span.clipStartUs, filmOffset),
		sourceTimeUs: addMicroseconds(span.sourceStartUs, filmOffset)
	};
}

export function projectClipToSource(
	timeline: CompiledFilmTimeline,
	clip: ClipId,
	clipTimeUs: Microseconds
): FilmProjection | null {
	const span = timeline.spans.find(
		(candidate) =>
			candidate.clipId === clip &&
			candidate.clipStartUs <= clipTimeUs &&
			clipTimeUs < candidate.clipEndUs
	);
	if (!span) return null;
	const clipOffset = microseconds(clipTimeUs - span.clipStartUs);
	return {
		filmId: timeline.filmId,
		clipId: span.clipId,
		mediaAssetId: span.mediaAssetId,
		segmentId: span.segmentId,
		filmTimeUs: addMicroseconds(span.filmStartUs, clipOffset),
		clipTimeUs,
		sourceTimeUs: addMicroseconds(span.sourceStartUs, clipOffset)
	};
}

export function projectChapter(
	timeline: CompiledFilmTimeline,
	chapter: Film['chapters'][number]
): ChapterProjection {
	const compiledClip = timeline.clips.find((clip) => clip.clipId === chapter.anchor.clipId);
	if (!compiledClip) {
		return {
			status: 'parked',
			chapter,
			reason: 'missing_clip',
			nearestRetainedTarget: null
		};
	}
	const { spans } = compiledClip;
	const { sourceTimeUs, clipId } = chapter.anchor;
	// Within this clip, retained segments are ordered and non-overlapping.
	let index = 0;
	let end = spans.length;
	while (index < end) {
		const mid = (index + end) >>> 1;
		if (spans[mid]!.sourceEndUs <= sourceTimeUs) index = mid + 1;
		else end = mid;
	}
	const right = spans[index];
	if (right && sourceTimeUs >= right.sourceStartUs) {
		const offset = microseconds(sourceTimeUs - right.sourceStartUs);
		return {
			status: 'active',
			chapter,
			filmTimeUs: addMicroseconds(right.filmStartUs, offset),
			clipTimeUs: addMicroseconds(right.clipStartUs, offset)
		};
	}

	// Only the two edges bracketing a cut can win. The last retained
	// microsecond is inclusive here and wins ties, as in the editor.
	const left = spans[index - 1];
	const nearestRetainedTarget =
		left && (!right || sourceTimeUs - (left.sourceEndUs - 1) <= right.sourceStartUs - sourceTimeUs)
			? {
					anchor: { clipId, sourceTimeUs: microseconds(left.sourceEndUs - 1) },
					filmTimeUs: microseconds(left.filmEndUs - 1)
				}
			: right
				? { anchor: { clipId, sourceTimeUs: right.sourceStartUs }, filmTimeUs: right.filmStartUs }
				: null;
	const reason =
		chapter.anchor.sourceTimeUs >= 0 && chapter.anchor.sourceTimeUs < compiledClip.sourceDurationUs
			? 'removed_section'
			: 'invalid_source_time';
	return {
		status: 'parked',
		chapter,
		reason,
		nearestRetainedTarget
	};
}

function validateSourceRange(range: SourceRange, label: string): void {
	assertSafeInteger(range.startUs, `${label} start`);
	assertSafeInteger(range.endUs, `${label} end`);
	if (range.startUs < 0 || range.startUs >= range.endUs) {
		throw new RangeError(`${label} must be a non-empty, non-negative half-open interval`);
	}
}

function cloneClipWithSegments(clip: Clip, segments: readonly RetainedSegment[]): Clip {
	return { ...clip, segments };
}

/** Remove a source range. The supplied ID is used only if one retained segment splits in two. */
export function removeSourceRangeFromClip(
	clip: Clip,
	range: SourceRange,
	newRightSegmentId: SegmentId
): ClipEditResult {
	validateSourceRange(range, 'Removed range');
	const originalDuration = clipAuthoredDurationUs(clip);
	const segments: RetainedSegment[] = [];
	let usedNewId = false;

	for (const segment of clip.segments) {
		if (range.endUs <= segment.sourceStartUs || range.startUs >= segment.sourceEndUs) {
			segments.push(segment);
			continue;
		}
		const keepsLeft = segment.sourceStartUs < range.startUs;
		const keepsRight = range.endUs < segment.sourceEndUs;
		if (keepsLeft) {
			segments.push({ ...segment, sourceEndUs: range.startUs });
		}
		if (keepsRight) {
			if (keepsLeft) {
				if (clip.segments.some((candidate) => candidate.id === newRightSegmentId)) {
					throw new RangeError(`New segment ID ${newRightSegmentId} is already in use`);
				}
				usedNewId = true;
			}
			segments.push({
				id: keepsLeft ? newRightSegmentId : segment.id,
				sourceStartUs: range.endUs,
				sourceEndUs: segment.sourceEndUs
			});
		}
	}

	const nextDuration = segments.reduce(
		(total, segment) => addMicroseconds(total, segmentDuration(segment)),
		microseconds(0)
	);
	const removedDurationUs = subtractMicroseconds(originalDuration, nextDuration);
	if (segments.length === 0)
		return { status: 'would_remove_clip', clipId: clip.id, removedDurationUs };
	if (!usedNewId && removedDurationUs === 0) return { status: 'updated', clip, removedDurationUs };
	return {
		status: 'updated',
		clip: cloneClipWithSegments(clip, segments),
		removedDurationUs
	};
}

export function trimClipHead(
	clip: Clip,
	newSourceStartUs: Microseconds,
	newRightSegmentId: SegmentId
): ClipEditResult {
	if (newSourceStartUs < 0) throw new RangeError('Trim start cannot be negative');
	if (newSourceStartUs === 0) {
		return { status: 'updated', clip, removedDurationUs: microseconds(0) };
	}
	return removeSourceRangeFromClip(
		clip,
		{ startUs: microseconds(0), endUs: newSourceStartUs },
		newRightSegmentId
	);
}

export function trimClipTail(
	clip: Clip,
	newSourceEndUs: Microseconds,
	sourceDurationUs: Microseconds,
	newRightSegmentId: SegmentId
): ClipEditResult {
	if (newSourceEndUs < 0 || newSourceEndUs > sourceDurationUs) {
		throw new RangeError('Trim end must be within the source duration');
	}
	if (newSourceEndUs >= sourceDurationUs) {
		return { status: 'updated', clip, removedDurationUs: microseconds(0) };
	}
	return removeSourceRangeFromClip(
		clip,
		{ startUs: newSourceEndUs, endUs: sourceDurationUs },
		newRightSegmentId
	);
}

/** Restore source footage and canonicalize touching/overlapping intervals. */
export function restoreSourceRangeToClip(
	clip: Clip,
	range: SourceRange,
	sourceDurationUs: Microseconds,
	restoredSegmentId: SegmentId
): Clip {
	validateSourceRange(range, 'Restored range');
	if (range.endUs > sourceDurationUs)
		throw new RangeError('Restored range extends beyond the source duration');

	const touching = clip.segments.filter(
		(segment) => range.startUs <= segment.sourceEndUs && segment.sourceStartUs <= range.endUs
	);
	if (touching.length === 0 && clip.segments.some((segment) => segment.id === restoredSegmentId)) {
		throw new RangeError(`Restored segment ID ${restoredSegmentId} is already in use`);
	}
	if (touching.length === 0) {
		return cloneClipWithSegments(
			clip,
			[
				...clip.segments,
				{
					id: restoredSegmentId,
					sourceStartUs: range.startUs,
					sourceEndUs: range.endUs
				}
			].sort((left, right) => left.sourceStartUs - right.sourceStartUs)
		);
	}

	const touchingIds = new Set(touching.map((segment) => segment.id));
	const preserved = touching[0];
	const mergedSegment: RetainedSegment = {
		id: preserved!.id,
		sourceStartUs: microseconds(
			Math.min(range.startUs, ...touching.map((segment) => segment.sourceStartUs))
		),
		sourceEndUs: microseconds(
			Math.max(range.endUs, ...touching.map((segment) => segment.sourceEndUs))
		)
	};
	return cloneClipWithSegments(
		clip,
		[...clip.segments.filter((segment) => !touchingIds.has(segment.id)), mergedSegment].sort(
			(left, right) => left.sourceStartUs - right.sourceStartUs
		)
	);
}

export function removedSourceRanges(
	clip: Clip,
	sourceDurationUs: Microseconds
): readonly SourceRange[] {
	if (sourceDurationUs <= 0) throw new RangeError('Source duration must be positive');
	const ranges: SourceRange[] = [];
	let cursor = microseconds(0);
	for (const segment of clip.segments) {
		if (cursor < segment.sourceStartUs)
			ranges.push({ startUs: cursor, endUs: segment.sourceStartUs });
		cursor = microseconds(Math.max(cursor, segment.sourceEndUs));
	}
	if (cursor < sourceDurationUs) ranges.push({ startUs: cursor, endUs: sourceDurationUs });
	return ranges;
}
