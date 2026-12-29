import type {
	ChapterId,
	ClipId,
	FilmId,
	FilmSubtitleContribution,
	FilmSubtitleStream,
	FilmSubtitleStreamId,
	MediaAssetId,
	Microseconds,
	SegmentId,
	SubtitleAssetId
} from '$lib/types/filmComposition.types';
import { microseconds } from '$lib/types/filmComposition.types';
import type {
	FilmComposition,
	WorkspaceAudioStream,
	WorkspaceFilm,
	WorkspaceMediaAsset,
	WorkspaceSubtitleAsset,
	WorkspaceSubtitleSourceStream,
	WorkspaceVideoTrack
} from '$lib/types/workspaceComposition.types';
import type {
	WorkspaceAudioStreamView,
	WorkspaceClipSubtitleContributionView,
	WorkspaceClipView,
	WorkspaceFilmChapterView,
	WorkspaceFilmSubtitleStreamView,
	WorkspaceFilmView,
	WorkspaceMediaAssetView,
	WorkspaceRetainedSegmentView,
	WorkspaceSubtitleAssetView,
	WorkspaceSubtitleSourceStreamView,
	WorkspaceVideoTrackView
} from '../types/packageContract';
import type { SubtitleAssetProvenance as WireSubtitleProvenanceKind } from '../types/menuContract';

export type { WireSubtitleProvenanceKind };
export type WireVideoTrack = WorkspaceVideoTrackView;
export type WireAudioStream = WorkspaceAudioStreamView;
export type WireSubtitleSourceStream = WorkspaceSubtitleSourceStreamView;
export type WireSubtitleAsset = WorkspaceSubtitleAssetView;
export type WireMediaAsset = WorkspaceMediaAssetView;
export type WireRetainedSegment = WorkspaceRetainedSegmentView;
export type WireClip = WorkspaceClipView;
export type WireFilmChapter = WorkspaceFilmChapterView;
export type WireClipSubtitleContribution = WorkspaceClipSubtitleContributionView;
export type WireFilmSubtitleStream = WorkspaceFilmSubtitleStreamView;
export type WireFilm = WorkspaceFilmView;

export interface WireFilmComposition {
	media_assets: WireMediaAsset[];
	films: WireFilm[];
}

function fileStem(path: string): string {
	const name = path.split(/[\\/]/).pop() ?? path;
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(0, dot) : name;
}

function toMicroseconds(value: number | null | undefined): Microseconds {
	if (typeof value !== 'number' || !Number.isFinite(value)) return microseconds(0);
	return microseconds(Math.trunc(value));
}

function unreachableProvenance(value: never): never {
	throw new Error(`Unsupported subtitle provenance: ${String(value)}`);
}

function toSubtitleAssetProvenance(wire: WireSubtitleAsset): WorkspaceSubtitleAsset['provenance'] {
	const provenance = wire.provenance;
	switch (provenance) {
		case 'external':
			return { kind: 'external', sourcePath: wire.external_source_path ?? wire.file_path ?? '' };
		case 'prepared_embedded':
			return {
				kind: 'prepared_embedded',
				managedPath: wire.file_path ?? '',
				sourceStreamIndex: wire.source_stream_index ?? 0,
				sourceFingerprint: wire.source_fingerprint ?? '',
				creator: wire.creator,
				toolVersion: wire.creator_version
			};
		default:
			return unreachableProvenance(provenance);
	}
}

function toSubtitleAsset(wire: WireSubtitleAsset, owner: MediaAssetId): WorkspaceSubtitleAsset {
	const language = wire.language ?? 'und';

	return {
		id: wire.id as SubtitleAssetId,
		mediaAssetId: owner,
		language,
		codec: wire.codec,
		provenance: toSubtitleAssetProvenance(wire),
		preparationState: wire.preparation_state,
		filePath: wire.file_path
	};
}

function toWireSubtitleAsset(subtitleAsset: WorkspaceSubtitleAsset): WireSubtitleAsset {
	const common = {
		id: subtitleAsset.id,
		codec: subtitleAsset.codec,
		language: subtitleAsset.language,
		preparation_state: subtitleAsset.preparationState
	};

	switch (subtitleAsset.provenance.kind) {
		case 'external':
			return {
				...common,
				provenance: 'external',
				external_source_path: subtitleAsset.provenance.sourcePath,
				source_stream_index: null,
				file_path: subtitleAsset.filePath,
				source_fingerprint: null,
				creator: null,
				creator_version: null
			};
		case 'prepared_embedded':
			return {
				...common,
				provenance: 'prepared_embedded',
				source_stream_index: subtitleAsset.provenance.sourceStreamIndex,
				file_path: subtitleAsset.filePath,
				source_fingerprint: subtitleAsset.provenance.sourceFingerprint,
				creator: subtitleAsset.provenance.creator,
				creator_version: subtitleAsset.provenance.toolVersion
			};
		default:
			return unreachableProvenance(subtitleAsset.provenance);
	}
}

export function toWorkspaceMediaAsset(wire: WireMediaAsset): WorkspaceMediaAsset {
	const id = wire.id as MediaAssetId;
	return {
		id,
		linkedPath: wire.source_path,
		displayName: wire.display_name ?? fileStem(wire.source_path),
		fingerprint: wire.fingerprint ?? null,
		sourceDurationUs: toMicroseconds(wire.source_duration_us),
		containerStartUs: toMicroseconds(wire.container_start_us),
		// Availability is a live filesystem fact, refreshed by source recovery.
		availability: 'available',
		fileSizeBytes: wire.file_size ?? null,
		thumbnailPath: wire.thumbnail_path,
		videoTracks: wire.video_tracks.map((track): WorkspaceVideoTrack => ({
			index: track.index,
			codec: track.codec,
			width: track.width,
			height: track.height,
			frameRate: track.frame_rate,
			bitRate: track.bit_rate ?? null,
			aspectRatio: track.aspect_ratio
		})),
		audioStreams: wire.audio_streams.map((stream): WorkspaceAudioStream => ({
			index: stream.index,
			codec: stream.codec,
			channels: stream.channels,
			sampleRate: stream.sample_rate,
			bitRate: stream.bit_rate ?? null,
			language: stream.language,
			sourceDefault: stream.source_default
		})),
		subtitleSourceStreams: wire.subtitle_source_streams.map(
			(stream): WorkspaceSubtitleSourceStream => ({
				id: stream.id,
				index: stream.index,
				codec: stream.codec,
				language: stream.language,
				supportedText: stream.supported_text,
				wasEnabled: stream.was_enabled,
				sourceDefault: stream.source_default
			})
		),
		subtitleAssets: wire.subtitle_assets.map((asset) => toSubtitleAsset(asset, id))
	};
}

export function toWorkspaceFilm(wire: WireFilm, discOrder: number): WorkspaceFilm {
	return {
		id: wire.id as FilmId,
		name: wire.name,
		discOrder,
		startChapterThumbnailPath: wire.start_chapter_thumbnail_path,
		startChapterThumbnailTimeUs: wire.start_chapter_thumbnail_time_us,
		thumbnailTimeUs: wire.thumbnail_time_us,
		clips: wire.clips.map((clip) => ({
			id: clip.id as ClipId,
			mediaAssetId: clip.media_asset_id as MediaAssetId,
			selectedAudioStreamIndex: clip.selected_audio_stream_index,
			segments: clip.retained_segments.map((segment) => ({
				id: segment.id as SegmentId,
				sourceStartUs: toMicroseconds(segment.start_us),
				sourceEndUs: toMicroseconds(segment.end_us)
			}))
		})),
		chapters: wire.chapters.map((chapter) => ({
			id: chapter.id as ChapterId,
			thumbnailPath: chapter.thumbnail_path,
			thumbnailTimeUs: chapter.thumbnail_time_us,
			label: chapter.title,
			kind: chapter.kind,
			anchor: {
				clipId: chapter.clip_id as ClipId,
				sourceTimeUs: toMicroseconds(chapter.source_time_us)
			}
		})),
		subtitleStreams: wire.subtitle_streams.map((stream): FilmSubtitleStream => ({
			id: stream.id as FilmSubtitleStreamId,
			name: stream.name,
			dvdLanguage: stream.dvd_language,
			role: stream.role,
			isEnabled: stream.enabled,
			isDefault: stream.is_default,
			contributions: stream.contributions.map((contribution): FilmSubtitleContribution => ({
				clipId: contribution.clip_id as ClipId,
				subtitleAssetId: contribution.subtitle_asset_id as SubtitleAssetId
			}))
		})),
		posterAnchor:
			wire.poster_clip_id && typeof wire.poster_source_time_us === 'number'
				? {
						clipId: wire.poster_clip_id as ClipId,
						sourceTimeUs: toMicroseconds(wire.poster_source_time_us)
					}
				: null,
		startChapterLabelOverride: wire.start_chapter_label ?? null,
		thumbnailPath: wire.thumbnail_path
	};
}

export function toFilmComposition(wire: WireFilmComposition): FilmComposition {
	return {
		mediaAssets: (wire.media_assets ?? []).map(toWorkspaceMediaAsset),
		films: (wire.films ?? []).map((film, index) => toWorkspaceFilm(film, index))
	};
}

export function toWireMediaAsset(asset: WorkspaceMediaAsset): WireMediaAsset {
	return {
		id: asset.id,
		source_path: asset.linkedPath,
		display_name: asset.displayName,
		file_size: asset.fileSizeBytes ?? undefined,
		source_duration_us: asset.sourceDurationUs,
		container_start_us: asset.containerStartUs,
		fingerprint_version: asset.fingerprint ? 1 : undefined,
		fingerprint: asset.fingerprint ?? undefined,
		video_tracks: asset.videoTracks.map((track) => ({
			index: track.index,
			codec: track.codec,
			width: track.width,
			height: track.height,
			frame_rate: track.frameRate,
			bit_rate: track.bitRate ?? undefined,
			aspect_ratio: track.aspectRatio
		})),
		audio_streams: asset.audioStreams.map((stream) => ({
			index: stream.index,
			codec: stream.codec,
			channels: stream.channels,
			sample_rate: stream.sampleRate,
			bit_rate: stream.bitRate ?? undefined,
			language: stream.language,
			source_default: stream.sourceDefault
		})),
		subtitle_source_streams: asset.subtitleSourceStreams.map((stream) => ({
			id: stream.id,
			index: stream.index,
			codec: stream.codec,
			language: stream.language,
			supported_text: stream.supportedText,
			was_enabled: stream.wasEnabled,
			source_default: stream.sourceDefault
		})),
		subtitle_assets: asset.subtitleAssets.map(toWireSubtitleAsset),
		thumbnail_path: asset.thumbnailPath
	};
}

export function toWireFilm(film: WorkspaceFilm): WireFilm {
	return {
		id: film.id,
		start_chapter_thumbnail_path: film.startChapterThumbnailPath,
		start_chapter_thumbnail_time_us: film.startChapterThumbnailTimeUs,
		thumbnail_time_us: film.thumbnailTimeUs,
		name: film.name,
		clips: film.clips.map((clip) => ({
			id: clip.id,
			media_asset_id: clip.mediaAssetId,
			selected_audio_stream_index: clip.selectedAudioStreamIndex,
			retained_segments: clip.segments.map((segment) => ({
				id: segment.id,
				start_us: segment.sourceStartUs,
				end_us: segment.sourceEndUs
			}))
		})),
		chapters: film.chapters.map((chapter) => ({
			id: chapter.id,
			title: chapter.label,
			thumbnail_path: chapter.thumbnailPath,
			thumbnail_time_us: chapter.thumbnailTimeUs,
			clip_id: chapter.anchor.clipId,
			source_time_us: chapter.anchor.sourceTimeUs,
			kind: chapter.kind
		})),
		subtitle_streams: film.subtitleStreams.map((stream) => ({
			id: stream.id,
			name: stream.name,
			dvd_language: stream.dvdLanguage,
			role: stream.role,
			enabled: stream.isEnabled,
			is_default: stream.isDefault,
			contributions: stream.contributions.map((contribution) => ({
				clip_id: contribution.clipId,
				subtitle_asset_id: contribution.subtitleAssetId
			}))
		})),
		thumbnail_path: film.thumbnailPath,
		poster_clip_id: film.posterAnchor?.clipId ?? null,
		poster_source_time_us: film.posterAnchor?.sourceTimeUs ?? null,
		start_chapter_label: film.startChapterLabelOverride
	};
}

export function toWireFilmComposition(composition: FilmComposition): WireFilmComposition {
	return {
		media_assets: composition.mediaAssets.map(toWireMediaAsset),
		films: composition.films.map(toWireFilm)
	};
}
