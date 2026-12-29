declare const identifierBrand: unique symbol;
declare const microsecondsBrand: unique symbol;

type Identifier<Kind extends string> = string & {
	readonly [identifierBrand]: Kind;
};

/** A safe-integer count of microseconds. Domain validation supplies range semantics. */
export type Microseconds = number & {
	readonly [microsecondsBrand]: 'Microseconds';
};

/** Construct a safe-integer value in the composition's canonical time unit. */
export function microseconds(value: number): Microseconds {
	if (!Number.isSafeInteger(value)) {
		throw new RangeError('Microseconds must be a safe integer');
	}
	return value as Microseconds;
}

export type MediaAssetId = Identifier<'MediaAssetId'>;
export type FilmId = Identifier<'FilmId'>;
export type ClipId = Identifier<'ClipId'>;
export type SegmentId = Identifier<'SegmentId'>;
export type ChapterId = Identifier<'ChapterId'>;
export type SubtitleAssetId = Identifier<'SubtitleAssetId'>;
export type FilmSubtitleStreamId = Identifier<'FilmSubtitleStreamId'>;

export type MediaAssetAvailability = 'available' | 'missing' | 'changed';

export interface MediaAsset {
	readonly id: MediaAssetId;
	readonly linkedPath: string;
	readonly fingerprint: string | null;
	readonly sourceDurationUs: Microseconds;
	readonly containerStartUs: Microseconds;
	readonly availability: MediaAssetAvailability;
	readonly subtitleAssets: readonly SubtitleAsset[];
}

export interface SourceRange {
	readonly startUs: Microseconds;
	readonly endUs: Microseconds;
}

/** A kept, half-open source interval: [sourceStartUs, sourceEndUs). */
export interface RetainedSegment {
	readonly id: SegmentId;
	readonly sourceStartUs: Microseconds;
	readonly sourceEndUs: Microseconds;
}

export interface Clip {
	readonly id: ClipId;
	readonly mediaAssetId: MediaAssetId;
	readonly selectedAudioStreamIndex: number | null;
	readonly segments: readonly RetainedSegment[];
}

export type ChapterKind = 'manual' | 'generated_join' | 'generated_interval';

export interface ChapterAnchor {
	readonly clipId: ClipId;
	readonly sourceTimeUs: Microseconds;
}

export interface FilmChapter {
	readonly thumbnailPath?: string;
	readonly thumbnailTimeUs?: number;
	readonly id: ChapterId;
	readonly label: string;
	readonly kind: ChapterKind;
	readonly anchor: ChapterAnchor;
}

export type SubtitleAssetProvenance =
	| {
			readonly kind: 'external';
			readonly sourcePath: string;
	  }
	| {
			readonly kind: 'prepared_embedded';
			readonly managedPath: string;
			readonly sourceStreamIndex: number;
			readonly sourceFingerprint: string;
			/** The producer identity travels with the prepared subtitle. */
			readonly creator: string | null;
			readonly toolVersion: string | null;
	  };

/** One source-owned subtitle asset; timed cues are loaded on demand. */
export interface SubtitleAsset {
	readonly id: SubtitleAssetId;
	readonly mediaAssetId: MediaAssetId;
	readonly language: string;
	readonly codec: string;
	readonly provenance: SubtitleAssetProvenance;
}

export type SubtitleSemanticRole = 'subtitles' | 'captions' | 'commentary' | 'other';

export interface FilmSubtitleContribution {
	readonly clipId: ClipId;
	readonly subtitleAssetId: SubtitleAssetId;
}

/** One selectable DVD subtitle program assembled across a film's clips. */
export interface FilmSubtitleStream {
	readonly id: FilmSubtitleStreamId;
	readonly name: string;
	readonly dvdLanguage: string;
	readonly role: SubtitleSemanticRole;
	readonly isEnabled: boolean;
	readonly isDefault: boolean;
	readonly contributions: readonly FilmSubtitleContribution[];
}

export interface FilmPosterAnchor {
	readonly clipId: ClipId;
	readonly sourceTimeUs: Microseconds;
}

export interface Film {
	readonly id: FilmId;
	readonly name: string;
	readonly discOrder: number;
	readonly clips: readonly Clip[];
	readonly chapters: readonly FilmChapter[];
	readonly subtitleStreams: readonly FilmSubtitleStream[];
	readonly posterAnchor: FilmPosterAnchor | null;
	readonly startChapterLabelOverride: string | null;
}

export interface CompiledTimelineSpan {
	readonly filmId: FilmId;
	readonly clipId: ClipId;
	readonly mediaAssetId: MediaAssetId;
	readonly segmentId: SegmentId;
	readonly sourceStartUs: Microseconds;
	readonly sourceEndUs: Microseconds;
	readonly clipStartUs: Microseconds;
	readonly clipEndUs: Microseconds;
	readonly filmStartUs: Microseconds;
	readonly filmEndUs: Microseconds;
}

export interface CompiledTimelineClip {
	readonly clipId: ClipId;
	readonly mediaAssetId: MediaAssetId;
	readonly sourceDurationUs: Microseconds;
	readonly filmStartUs: Microseconds;
	readonly filmEndUs: Microseconds;
	readonly authoredDurationUs: Microseconds;
	readonly spans: readonly CompiledTimelineSpan[];
}

export interface CompiledFilmTimeline {
	readonly filmId: FilmId;
	readonly authoredDurationUs: Microseconds;
	readonly clips: readonly CompiledTimelineClip[];
	readonly spans: readonly CompiledTimelineSpan[];
}

export type FilmTimelineIssueCode =
	| 'duplicate_asset_id'
	| 'invalid_asset_duration'
	| 'invalid_container_start'
	| 'invalid_output_frame_rate'
	| 'invalid_disc_order'
	| 'empty_film'
	| 'too_many_retained_segments'
	| 'duplicate_clip_id'
	| 'missing_media_asset'
	| 'invalid_audio_stream_index'
	| 'empty_clip'
	| 'duplicate_segment_id'
	| 'invalid_segment_bounds'
	| 'segment_outside_source'
	| 'segment_too_short'
	| 'segments_not_ordered'
	| 'duplicate_chapter_id'
	| 'invalid_chapter_time'
	| 'missing_chapter_clip'
	| 'duplicate_subtitle_asset_id'
	| 'subtitle_asset_owner_mismatch'
	| 'invalid_subtitle_cue'
	| 'duplicate_subtitle_stream_id'
	| 'multiple_default_subtitle_streams'
	| 'duplicate_subtitle_contribution'
	| 'missing_subtitle_clip'
	| 'missing_subtitle_asset'
	| 'subtitle_contribution_owner_mismatch'
	| 'invalid_poster_anchor';

export interface FilmTimelineIssue {
	readonly code: FilmTimelineIssueCode;
	readonly path: string;
	readonly message: string;
}

export interface OutputFrameRate {
	readonly numerator: number;
	readonly denominator: number;
}

export interface SourceProjection {
	readonly filmId: FilmId;
	readonly clipId: ClipId;
	readonly mediaAssetId: MediaAssetId;
	readonly segmentId: SegmentId;
	readonly sourceTimeUs: Microseconds;
	readonly clipTimeUs: Microseconds;
	readonly filmTimeUs: Microseconds;
}

export interface FilmProjection {
	readonly filmId: FilmId;
	readonly clipId: ClipId;
	readonly mediaAssetId: MediaAssetId;
	readonly segmentId: SegmentId;
	readonly filmTimeUs: Microseconds;
	readonly clipTimeUs: Microseconds;
	readonly sourceTimeUs: Microseconds;
}

export interface ActiveChapterProjection {
	readonly status: 'active';
	readonly chapter: FilmChapter;
	readonly filmTimeUs: Microseconds;
	readonly clipTimeUs: Microseconds;
}

export type ParkedChapterReason = 'removed_section' | 'missing_clip' | 'invalid_source_time';

export interface NearestRetainedChapterTarget {
	readonly anchor: ChapterAnchor;
	readonly filmTimeUs: Microseconds;
}

export interface ParkedChapterProjection {
	readonly status: 'parked';
	readonly chapter: FilmChapter;
	readonly reason: ParkedChapterReason;
	readonly nearestRetainedTarget: NearestRetainedChapterTarget | null;
}

export type ChapterProjection = ActiveChapterProjection | ParkedChapterProjection;

export interface UpdatedClipEdit {
	readonly status: 'updated';
	readonly clip: Clip;
	readonly removedDurationUs: Microseconds;
}

export interface WouldRemoveClipEdit {
	readonly status: 'would_remove_clip';
	readonly clipId: ClipId;
	readonly removedDurationUs: Microseconds;
}

export type ClipEditResult = UpdatedClipEdit | WouldRemoveClipEdit;
