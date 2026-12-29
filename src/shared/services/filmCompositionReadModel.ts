/**
 * Derived, presentation-ready views over the canonical film composition.
 *
 * Nothing in here mutates state. Content, Trim, Chapters, Preview, and Burn all
 * read authored duration and attention state from these helpers so no surface
 * re-derives disc facts from a single source file.
 */

import type {
	ChapterProjection,
	Clip,
	ClipId,
	CompiledFilmTimeline,
	FilmId,
	MediaAssetId,
	Microseconds,
	OutputFrameRate,
	SourceRange
} from '$lib/types/filmComposition.types';
import { microseconds } from '$lib/types/filmComposition.types';
import type {
	ClipRowView,
	CompositionAttention,
	FilmCardView,
	FilmComposition,
	RemovedSectionView,
	UnusedOriginalView,
	WorkspaceFilm,
	WorkspaceMediaAsset
} from '$lib/types/workspaceComposition.types';
import {
	clipAuthoredDurationUs,
	compileFilmTimeline,
	filmAuthoredDurationUs,
	projectChapter,
	removedSourceRanges,
	FilmTimelineInvariantError
} from './filmTimeline';

/** Compile a film, returning null instead of throwing while an edit is mid-flight. */
export function compileFilmSafely(
	film: WorkspaceFilm,
	assets: readonly WorkspaceMediaAsset[],
	outputFrameRate: OutputFrameRate
): CompiledFilmTimeline | null {
	try {
		return compileFilmTimeline(film, assets, outputFrameRate);
	} catch (error) {
		if (error instanceof FilmTimelineInvariantError || error instanceof RangeError) return null;
		throw error;
	}
}

export function assetById(
	composition: FilmComposition
): ReadonlyMap<MediaAssetId, WorkspaceMediaAsset> {
	return new Map(composition.mediaAssets.map((asset) => [asset.id, asset]));
}

function removedSectionViews(
	clip: Clip,
	sourceDurationUs: Microseconds
): readonly RemovedSectionView[] {
	if (sourceDurationUs <= 0) return [];
	return removedSourceRanges(clip, sourceDurationUs).map((range: SourceRange) => ({
		clipId: clip.id,
		range,
		durationUs: microseconds(range.endUs - range.startUs)
	}));
}

export function buildClipRowViews(
	film: WorkspaceFilm,
	assets: ReadonlyMap<MediaAssetId, WorkspaceMediaAsset>
): readonly ClipRowView[] {
	let cursor = microseconds(0);
	return film.clips.map((clip, index) => {
		const asset = assets.get(clip.mediaAssetId) ?? null;
		const authoredDurationUs = clipAuthoredDurationUs(clip);
		const sourceDurationUs = asset?.sourceDurationUs ?? microseconds(0);
		const filmStartUs = cursor;
		const filmEndUs = microseconds(cursor + authoredDurationUs);
		cursor = filmEndUs;
		const removedSections = asset ? removedSectionViews(clip, sourceDurationUs) : [];
		return {
			clip,
			index,
			asset,
			assetId: clip.mediaAssetId,
			name: asset?.displayName ?? 'Missing original',
			authoredDurationUs,
			sourceDurationUs,
			filmStartUs,
			filmEndUs,
			isMissing: asset === null || asset.availability !== 'available',
			isTrimmed: removedSections.length > 0,
			removedSections,
			segmentIds: clip.segments.map((segment) => segment.id)
		};
	});
}

function filmAttention(
	film: WorkspaceFilm,
	clips: readonly ClipRowView[],
	isCompilable: boolean
): CompositionAttention {
	const missing = clips.filter((clip) => clip.isMissing);
	if (missing.length > 0) {
		return {
			level: 'blocked',
			message:
				missing.length === 1
					? 'One original file is unavailable'
					: `${missing.length} original files are unavailable`
		};
	}
	if (film.clips.length === 0) {
		return { level: 'blocked', message: 'This film has no footage' };
	}
	if (!isCompilable) {
		return { level: 'blocked', message: 'This film has an edit that needs attention' };
	}
	const withoutPicture = clips.filter(
		(clip) => clip.asset !== null && clip.asset.videoTracks.length === 0
	);
	if (withoutPicture.length > 0) {
		return { level: 'blocked', message: 'An original has no picture track' };
	}
	const withoutAudio = clips.filter(
		(clip) => clip.asset !== null && clip.asset.audioStreams.length === 0
	);
	if (withoutAudio.length > 0) {
		return { level: 'notice', message: 'A clip will be given silence' };
	}
	return { level: 'ready', message: 'Ready for the disc' };
}

export function buildFilmCardView(
	film: WorkspaceFilm,
	ordinal: number,
	composition: FilmComposition,
	assets: ReadonlyMap<MediaAssetId, WorkspaceMediaAsset>,
	outputFrameRate: OutputFrameRate
): FilmCardView {
	const clips = buildClipRowViews(film, assets);
	const timeline = compileFilmSafely(film, composition.mediaAssets, outputFrameRate);
	const projections = timeline
		? film.chapters.map((chapter) => projectChapter(timeline, chapter))
		: [];
	return {
		film,
		filmId: film.id,
		ordinal,
		name: film.name,
		authoredDurationUs: filmAuthoredDurationUs(film),
		clipCount: film.clips.length,
		clips,
		thumbnailPath: film.thumbnailPath ?? clips[0]?.asset?.thumbnailPath ?? null,
		attention: filmAttention(film, clips, timeline !== null),
		activeChapterCount: projections.filter((projection) => projection.status === 'active').length,
		parkedChapterCount: projections.filter((projection) => projection.status === 'parked').length,
		subtitleStreamCount: film.subtitleStreams.length,
		hasEdits: clips.some((clip) => clip.isTrimmed),
		isCompilable: timeline !== null
	};
}

export function buildFilmCardViews(
	composition: FilmComposition,
	outputFrameRate: OutputFrameRate
): readonly FilmCardView[] {
	const assets = assetById(composition);
	return composition.films.map((film, index) =>
		buildFilmCardView(film, index + 1, composition, assets, outputFrameRate)
	);
}

/** Originals that are no longer in a film, kept for reuse or explicit removal. */
export function buildUnusedOriginalViews(
	composition: FilmComposition
): readonly UnusedOriginalView[] {
	const placed = new Set<MediaAssetId>(
		composition.films.flatMap((film) => film.clips.map((clip) => clip.mediaAssetId))
	);
	return composition.mediaAssets
		.filter((asset) => !placed.has(asset.id))
		.map((asset) => ({
			asset,
			assetId: asset.id,
			name: asset.displayName,
			sourceDurationUs: asset.sourceDurationUs,
			isMissing: asset.availability !== 'available'
		}));
}

export interface FilmChapterProjections {
	readonly active: readonly ChapterProjection[];
	readonly parked: readonly ChapterProjection[];
}

export function projectFilmChapters(
	film: WorkspaceFilm,
	composition: FilmComposition,
	outputFrameRate: OutputFrameRate
): FilmChapterProjections {
	const timeline = compileFilmSafely(film, composition.mediaAssets, outputFrameRate);
	if (!timeline) return { active: [], parked: [] };
	const projections = film.chapters.map((chapter) => projectChapter(timeline, chapter));
	return {
		active: projections
			.filter((projection) => projection.status === 'active')
			.sort((left, right) =>
				left.status === 'active' && right.status === 'active'
					? left.filmTimeUs - right.filmTimeUs
					: 0
			),
		parked: projections.filter((projection) => projection.status === 'parked')
	};
}

export function findClipRow(
	views: readonly ClipRowView[],
	clip: ClipId
): ClipRowView | null {
	return views.find((view) => view.clip.id === clip) ?? null;
}

export function findFilmCardView(
	views: readonly FilmCardView[],
	film: FilmId
): FilmCardView | null {
	return views.find((view) => view.filmId === film) ?? null;
}

/** Total authored seconds used by disc capacity and bitrate planning. */
export function authoredDurationSeconds(composition: FilmComposition): number {
	return (
		composition.films.reduce((total, film) => total + filmAuthoredDurationUs(film), 0) /
		1_000_000
	);
}
