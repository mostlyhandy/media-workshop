/**
 * Small composable builders for film-composition test fixtures.
 *
 * Tests describe only what they care about; everything else gets a valid
 * default so `validateFilmTimeline` never fails for an unrelated reason.
 */

import type {
	ChapterId,
	ClipId,
	FilmId,
	FilmSubtitleStreamId,
	MediaAssetId,
	SegmentId
} from '$lib/types/filmComposition.types';
import type {
	CompositionIdFactory,
	FilmComposition,
	WorkspaceFilm,
	WorkspaceMediaAsset
} from '$lib/types/workspaceComposition.types';
import { microseconds } from '$lib/types/filmComposition.types';

export const SECOND_US = 1_000_000;

export function us(seconds: number): ReturnType<typeof microseconds> {
	return microseconds(Math.round(seconds * SECOND_US));
}

export interface AssetOptions {
	durationSeconds?: number;
	name?: string;
	availability?: WorkspaceMediaAsset['availability'];
	audioStreamCount?: number;
	videoTrackCount?: number;
}

export function asset(id: string, options: AssetOptions = {}): WorkspaceMediaAsset {
	const {
		durationSeconds = 100,
		name = id,
		availability = 'available',
		audioStreamCount = 1,
		videoTrackCount = 1
	} = options;
	return {
		id: id as MediaAssetId,
		linkedPath: `/tmp/${id}.mp4`,
		displayName: name,
		fingerprint: `fingerprint-${id}`,
		sourceDurationUs: us(durationSeconds),
		containerStartUs: microseconds(0),
		availability,
		fileSizeBytes: 1024,
		thumbnailPath: null,
		videoTracks: Array.from({ length: videoTrackCount }, (_unused, index) => ({
			index,
			codec: 'h264',
			width: 720,
			height: 480,
			frameRate: 25,
			bitRate: 4_000_000,
			aspectRatio: '4:3'
		})),
		audioStreams: Array.from({ length: audioStreamCount }, (_unused, index) => ({
			index,
			codec: 'aac',
			channels: 2,
			sampleRate: 48000,
			bitRate: 192000,
			language: 'eng',
			sourceDefault: index === 0
		})),
		subtitleSourceStreams: [],
		subtitleAssets: []
	};
}

export interface ClipOptions {
	segments?: readonly { startSeconds: number; endSeconds: number; id?: string }[];
	selectedAudioStreamIndex?: number | null;
}

export function clip(
	id: string,
	assetId: string,
	options: ClipOptions = {}
): WorkspaceFilm['clips'][number] {
	const segments = options.segments ?? [{ startSeconds: 0, endSeconds: 100 }];
	return {
		id: id as ClipId,
		mediaAssetId: assetId as MediaAssetId,
		selectedAudioStreamIndex: options.selectedAudioStreamIndex ?? 0,
		segments: segments.map((segment, index) => ({
			id: (segment.id ?? `${id}-seg-${index}`) as SegmentId,
			sourceStartUs: us(segment.startSeconds),
			sourceEndUs: us(segment.endSeconds)
		}))
	};
}

export interface FilmOptions {
	name?: string;
	discOrder?: number;
	chapters?: readonly { id: string; label: string; clipId: string; atSeconds: number; generated?: boolean }[];
	subtitleStreams?: WorkspaceFilm['subtitleStreams'];
	posterAnchor?: WorkspaceFilm['posterAnchor'];
}

export function film(
	id: string,
	clips: readonly WorkspaceFilm['clips'][number][],
	options: FilmOptions = {}
): WorkspaceFilm {
	return {
		id: id as FilmId,
		name: options.name ?? id,
		discOrder: options.discOrder ?? 0,
		clips,
		chapters: (options.chapters ?? []).map((chapter) => ({
			id: chapter.id as ChapterId,
			label: chapter.label,
			kind: chapter.generated ? ('generated_join' as const) : ('manual' as const),
			anchor: { clipId: chapter.clipId as ClipId, sourceTimeUs: us(chapter.atSeconds) }
		})),
		subtitleStreams: options.subtitleStreams ?? [],
		posterAnchor: options.posterAnchor ?? null,
		startChapterLabelOverride: null,
		thumbnailPath: null
	};
}

export function composition(
	assets: readonly WorkspaceMediaAsset[],
	films: readonly WorkspaceFilm[]
): FilmComposition {
	return {
		mediaAssets: assets,
		films: films.map((candidate, index) => ({ ...candidate, discOrder: index }))
	};
}

/** Deterministic identity factory so edit results are comparable across runs. */
export function testIds(prefix = 'new'): CompositionIdFactory {
	let counter = 0;
	const next = (kind: string): string => `${prefix}-${kind}-${++counter}`;
	return {
		film: () => next('film') as FilmId,
		clip: () => next('clip') as ClipId,
		segment: () => next('segment') as SegmentId,
		chapter: () => next('chapter') as ChapterId,
		subtitleStream: () => next('stream') as FilmSubtitleStreamId
	};
}
