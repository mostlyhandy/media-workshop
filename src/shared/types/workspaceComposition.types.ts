/**
 * Workspace-facing extensions of the canonical film composition domain.
 *
 * `filmComposition.types.ts` owns the strict edit domain (identities, segments,
 * chapters, subtitle assets). This module adds only the probe/presentation facts
 * the workspace persists alongside that domain, so every editing helper in
 * `filmTimeline.ts` keeps accepting these values structurally.
 */

import type {
	ChapterId,
	Clip,
	ClipId,
	Film,
	FilmId,
	FilmSubtitleStreamId,
	MediaAsset,
	MediaAssetId,
	Microseconds,
	SegmentId,
	SourceRange,
	SubtitleAsset
} from './filmComposition.types';

export interface WorkspaceVideoTrack {
	readonly index: number;
	readonly codec: string;
	readonly width: number;
	readonly height: number;
	readonly frameRate: number;
	readonly bitRate: number | null;
	readonly aspectRatio: string;
}

export interface WorkspaceAudioStream {
	readonly index: number;
	readonly codec: string;
	readonly channels: number;
	readonly sampleRate: number;
	readonly bitRate: number | null;
	readonly language: string | null;
	readonly sourceDefault: boolean;
}

/** One subtitle stream discovered inside an original file's container. */
export interface WorkspaceSubtitleSourceStream {
	readonly id: string;
	readonly index: number;
	readonly codec: string;
	readonly language: string | null;
	/** False for bitmap codecs that cannot be prepared for edited text authoring. */
	readonly supportedText: boolean;
	readonly wasEnabled: boolean;
	readonly sourceDefault: boolean;
}

export type SubtitlePreparationState = 'pending' | 'ready' | 'failed' | 'unsupported';

export interface WorkspaceSubtitleAsset extends SubtitleAsset {
	readonly preparationState: SubtitlePreparationState;
	readonly filePath: string | null;
}

/** A linked original plus everything the workspace knows about it. */
export interface WorkspaceMediaAsset extends MediaAsset {
	readonly displayName: string;
	readonly fileSizeBytes: number | null;
	readonly thumbnailPath: string | null;
	readonly videoTracks: readonly WorkspaceVideoTrack[];
	readonly audioStreams: readonly WorkspaceAudioStream[];
	readonly subtitleSourceStreams: readonly WorkspaceSubtitleSourceStream[];
	readonly subtitleAssets: readonly WorkspaceSubtitleAsset[];
}

export interface WorkspaceFilm extends Film {
	readonly startChapterThumbnailPath?: string;
	readonly startChapterThumbnailTimeUs?: number;
	readonly thumbnailTimeUs?: number;
	readonly thumbnailPath: string | null;
}

/** The canonical persisted composition graph for one project. */
export interface FilmComposition {
	readonly mediaAssets: readonly WorkspaceMediaAsset[];
	readonly films: readonly WorkspaceFilm[];
}

export const EMPTY_FILM_COMPOSITION: FilmComposition = {
	mediaAssets: [],
	films: []
};

/** Newly minted identities are supplied by the caller so edits stay pure. */
export interface CompositionIdFactory {
	film(): FilmId;
	clip(): ClipId;
	segment(): SegmentId;
	chapter(): ChapterId;
	subtitleStream(): FilmSubtitleStreamId;
}

export type CompositionAttentionLevel = 'ready' | 'notice' | 'blocked';

export interface CompositionAttention {
	readonly level: CompositionAttentionLevel;
	readonly message: string;
}

/** Every structural consequence one edit produced, for confirmation dialogs. */
export interface CompositionEditSummary {
	readonly removedFilmIds: readonly FilmId[];
	readonly removedClipIds: readonly ClipId[];
	readonly deletedChapterIds: readonly ChapterId[];
	readonly createdFilmIds: readonly FilmId[];
	readonly createdChapterIds: readonly ChapterId[];
	readonly removedSubtitleStreamIds: readonly FilmSubtitleStreamId[];
	readonly posterReassignedFilmIds: readonly FilmId[];
	readonly removedDurationUs: Microseconds;
}

export interface CompositionEditOutcome {
	readonly composition: FilmComposition;
	readonly summary: CompositionEditSummary;
}

export type ClipReusePlacement = 'full_original' | 'current_ranges';

export interface RemovedSectionView {
	readonly clipId: ClipId;
	readonly range: SourceRange;
	readonly durationUs: Microseconds;
}

export interface ClipRowView {
	readonly clip: Clip;
	readonly index: number;
	readonly asset: WorkspaceMediaAsset | null;
	readonly assetId: MediaAssetId;
	readonly name: string;
	readonly authoredDurationUs: Microseconds;
	readonly sourceDurationUs: Microseconds;
	readonly filmStartUs: Microseconds;
	readonly filmEndUs: Microseconds;
	readonly isMissing: boolean;
	readonly isTrimmed: boolean;
	readonly removedSections: readonly RemovedSectionView[];
	readonly segmentIds: readonly SegmentId[];
}

export interface FilmCardView {
	readonly film: WorkspaceFilm;
	readonly filmId: FilmId;
	readonly ordinal: number;
	readonly name: string;
	readonly authoredDurationUs: Microseconds;
	readonly clipCount: number;
	readonly clips: readonly ClipRowView[];
	readonly thumbnailPath: string | null;
	readonly attention: CompositionAttention;
	readonly activeChapterCount: number;
	readonly parkedChapterCount: number;
	readonly subtitleStreamCount: number;
	readonly hasEdits: boolean;
	readonly isCompilable: boolean;
}

export interface UnusedOriginalView {
	readonly asset: WorkspaceMediaAsset;
	readonly assetId: MediaAssetId;
	readonly name: string;
	readonly sourceDurationUs: Microseconds;
	readonly isMissing: boolean;
}
