/**
 * Pure structural editing for the canonical film composition.
 *
 * Every exported operation returns a brand-new composition plus the complete
 * list of consequences it produced, so the same call powers both a confirmation
 * dialog preview and the committed workspace mutation. Nothing here touches
 * project state, platform APIs, or identity generation.
 */

import type {
	ChapterId,
	ChapterAnchor,
	Clip,
	ClipId,
	FilmChapter,
	FilmId,
	FilmSubtitleStream,
	FilmSubtitleStreamId,
	MediaAssetId,
	Microseconds,
	OutputFrameRate,
	RetainedSegment,
	SourceRange,
	SubtitleAssetId,
	SubtitleSemanticRole
} from '$lib/types/filmComposition.types';
import { microseconds } from '$lib/types/filmComposition.types';
import type {
	ClipReusePlacement,
	CompositionEditOutcome,
	CompositionEditSummary,
	CompositionIdFactory,
	FilmComposition,
	WorkspaceFilm,
	WorkspaceMediaAsset
} from '$lib/types/workspaceComposition.types';
import {
	addMicroseconds,
	clipAuthoredDurationUs,
	compileFilmTimeline,
	filmAuthoredDurationUs,
	minimumOutputFrameDurationUs,
	removeSourceRangeFromClip,
	removedSourceRanges,
	restoreSourceRangeToClip,
	subtractMicroseconds
} from './filmTimeline';

export class CompositionEditError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'CompositionEditError';
	}
}

interface MutableSummary {
	removedFilmIds: FilmId[];
	removedClipIds: ClipId[];
	deletedChapterIds: ChapterId[];
	createdFilmIds: FilmId[];
	createdChapterIds: ChapterId[];
	removedSubtitleStreamIds: FilmSubtitleStreamId[];
	posterReassignedFilmIds: FilmId[];
	removedDurationUs: number;
}

function emptySummary(): MutableSummary {
	return {
		removedFilmIds: [],
		removedClipIds: [],
		deletedChapterIds: [],
		createdFilmIds: [],
		createdChapterIds: [],
		removedSubtitleStreamIds: [],
		posterReassignedFilmIds: [],
		removedDurationUs: 0
	};
}

function freezeSummary(summary: MutableSummary): CompositionEditSummary {
	return {
		removedFilmIds: summary.removedFilmIds,
		removedClipIds: summary.removedClipIds,
		deletedChapterIds: summary.deletedChapterIds,
		createdFilmIds: summary.createdFilmIds,
		createdChapterIds: summary.createdChapterIds,
		removedSubtitleStreamIds: summary.removedSubtitleStreamIds,
		posterReassignedFilmIds: summary.posterReassignedFilmIds,
		removedDurationUs: microseconds(summary.removedDurationUs)
	};
}

export function emptyEditSummary(): CompositionEditSummary {
	return freezeSummary(emptySummary());
}

export function findFilm(
	composition: FilmComposition,
	film: FilmId
): WorkspaceFilm | null {
	return composition.films.find((candidate) => candidate.id === film) ?? null;
}

export function findAsset(
	composition: FilmComposition,
	asset: MediaAssetId
): WorkspaceMediaAsset | null {
	return composition.mediaAssets.find((candidate) => candidate.id === asset) ?? null;
}

export function findClip(film: WorkspaceFilm, clip: ClipId): Clip | null {
	return film.clips.find((candidate) => candidate.id === clip) ?? null;
}

function requireFilm(composition: FilmComposition, film: FilmId): WorkspaceFilm {
	const found = findFilm(composition, film);
	if (!found) throw new CompositionEditError(`Unknown film ${film}`);
	return found;
}

function requireClip(film: WorkspaceFilm, clip: ClipId): Clip {
	const found = findClip(film, clip);
	if (!found) throw new CompositionEditError(`Unknown clip ${clip} in film ${film.id}`);
	return found;
}

function requireAsset(
	composition: FilmComposition,
	asset: MediaAssetId
): WorkspaceMediaAsset {
	const found = findAsset(composition, asset);
	if (!found) throw new CompositionEditError(`Unknown original ${asset}`);
	return found;
}

function firstRetainedSourceTime(clip: Clip): Microseconds | null {
	return clip.segments[0]?.sourceStartUs ?? null;
}

function isRetained(clip: Clip, sourceTimeUs: Microseconds): boolean {
	return clip.segments.some(
		(segment) => segment.sourceStartUs <= sourceTimeUs && sourceTimeUs < segment.sourceEndUs
	);
}

/**
 * Re-establish every film invariant after a structural change: chapters and
 * subtitle contributions may only reference clips this film still owns, empty
 * streams are dropped, and a poster must point at retained footage.
 */
function normalizeFilm(
	film: WorkspaceFilm,
	discOrder: number,
	summary: MutableSummary
): WorkspaceFilm {
	const clipById = new Map(film.clips.map((clip) => [clip.id, clip]));

	const chapters = film.chapters.filter((chapter) => {
		if (clipById.has(chapter.anchor.clipId)) return true;
		summary.deletedChapterIds.push(chapter.id);
		return false;
	});

	const subtitleStreams: FilmSubtitleStream[] = [];
	for (const stream of film.subtitleStreams) {
		const contributions = stream.contributions.filter((contribution) =>
			clipById.has(contribution.clipId)
		);
		subtitleStreams.push({ ...stream, contributions });
	}

	let posterAnchor = film.posterAnchor;
	if (posterAnchor) {
		const posterClip = clipById.get(posterAnchor.clipId);
		if (!posterClip || !isRetained(posterClip, posterAnchor.sourceTimeUs)) {
			const fallbackClip = posterClip ?? film.clips[0] ?? null;
			const fallbackTime = fallbackClip ? firstRetainedSourceTime(fallbackClip) : null;
			posterAnchor =
				fallbackClip && fallbackTime !== null
					? { clipId: fallbackClip.id, sourceTimeUs: fallbackTime }
					: null;
			summary.posterReassignedFilmIds.push(film.id);
		}
	}

	return {
		...film, discOrder, chapters, subtitleStreams, posterAnchor,
		...(posterAnchor !== film.posterAnchor ? { thumbnailPath: null, thumbnailTimeUs: undefined } : {})
	};
}

function normalizeComposition(
	mediaAssets: readonly WorkspaceMediaAsset[],
	films: readonly WorkspaceFilm[],
	summary: MutableSummary
): FilmComposition {
	const kept: WorkspaceFilm[] = [];
	for (const film of films) {
		if (film.clips.length === 0) {
			summary.removedFilmIds.push(film.id);
			for (const chapter of film.chapters) summary.deletedChapterIds.push(chapter.id);
			continue;
		}
		kept.push(normalizeFilm(film, kept.length, summary));
	}
	return { mediaAssets, films: kept };
}

function outcome(
	mediaAssets: readonly WorkspaceMediaAsset[],
	films: readonly WorkspaceFilm[],
	summary: MutableSummary
): CompositionEditOutcome {
	return {
		composition: normalizeComposition(mediaAssets, films, summary),
		summary: freezeSummary(summary)
	};
}

function unchanged(composition: FilmComposition): CompositionEditOutcome {
	return { composition, summary: emptyEditSummary() };
}

function replaceFilm(
	composition: FilmComposition,
	film: FilmId,
	mutate: (current: WorkspaceFilm) => WorkspaceFilm
): readonly WorkspaceFilm[] {
	return composition.films.map((candidate) =>
		candidate.id === film ? mutate(candidate) : candidate
	);
}

function moveWithin<T>(items: readonly T[], fromIndex: number, toIndex: number): T[] {
	if (
		fromIndex < 0 ||
		fromIndex >= items.length ||
		toIndex < 0 ||
		toIndex >= items.length ||
		fromIndex === toIndex
	) {
		return [...items];
	}
	const reordered = [...items];
	const [moved] = reordered.splice(fromIndex, 1);
	reordered.splice(toIndex, 0, moved!);
	return reordered;
}

// --- Naming ---------------------------------------------------------------

export function renameFilm(
	composition: FilmComposition,
	film: FilmId,
	name: string
): CompositionEditOutcome {
	const trimmed = name.trim();
	if (trimmed.length === 0) throw new CompositionEditError('A film needs a name');
	const current = requireFilm(composition, film);
	if (current.name === trimmed) return unchanged(composition);
	return outcome(
		composition.mediaAssets,
		replaceFilm(composition, film, (target) => ({ ...target, name: trimmed })),
		emptySummary()
	);
}

// --- Ordering -------------------------------------------------------------

export function reorderFilms(
	composition: FilmComposition,
	fromIndex: number,
	toIndex: number
): CompositionEditOutcome {
	const films = moveWithin(composition.films, fromIndex, toIndex);
	return outcome(composition.mediaAssets, films, emptySummary());
}

export function moveFilm(
	composition: FilmComposition,
	film: FilmId,
	offset: -1 | 1
): CompositionEditOutcome {
	const index = composition.films.findIndex((candidate) => candidate.id === film);
	if (index < 0) throw new CompositionEditError(`Unknown film ${film}`);
	return reorderFilms(composition, index, index + offset);
}

export function reorderClips(
	composition: FilmComposition,
	film: FilmId,
	fromIndex: number,
	toIndex: number
): CompositionEditOutcome {
	requireFilm(composition, film);
	return outcome(
		composition.mediaAssets,
		replaceFilm(composition, film, (target) => ({
			...target,
			clips: moveWithin(target.clips, fromIndex, toIndex)
		})),
		emptySummary()
	);
}

export function moveClip(
	composition: FilmComposition,
	film: FilmId,
	clip: ClipId,
	offset: -1 | 1
): CompositionEditOutcome {
	const target = requireFilm(composition, film);
	const index = target.clips.findIndex((candidate) => candidate.id === clip);
	if (index < 0) throw new CompositionEditError(`Unknown clip ${clip}`);
	return reorderClips(composition, film, index, index + offset);
}

// --- Structure ------------------------------------------------------------

function normalizedSubtitleKey(stream: FilmSubtitleStream): string {
	return `${stream.dvdLanguage.trim().toLowerCase()}::${stream.role}`;
}

/** DVD-Video title sets can contain at most 32 enabled subpicture streams. */
export const MAX_DVD_SUBTITLE_STREAMS_PER_FILM = 32;

export interface CombineFilmsOptions {
	readonly name?: string;
	/** Anchor a generated chapter at the first retained frame of each joined clip. */
	readonly addJoinChapters?: boolean;
	/**
	 * Explicit resolution when more than one resulting subtitle track would be
	 * the default. `null` deliberately chooses no default; `undefined` is only
	 * accepted when the proposal is already unambiguous.
	 */
	readonly defaultSubtitleStreamId?: FilmSubtitleStreamId | null;
}

export interface CombineSubtitleSourceStream {
	readonly filmId: FilmId;
	readonly filmName: string;
	readonly streamId: FilmSubtitleStreamId;
	readonly streamName: string;
}

export interface CombineSubtitleTrackProposal {
	/** The exact stream that will be persisted if the proposal is committed. */
	readonly stream: FilmSubtitleStream;
	/** Source tracks contributing to this result, in stable disc/track order. */
	readonly sources: readonly CombineSubtitleSourceStream[];
}

export interface CombineSubtitleAssignmentConflict {
	readonly kind: 'same_clip_assignments';
	readonly normalizedKey: string;
	readonly clipId: ClipId;
	readonly assignments: readonly {
		readonly filmId: FilmId;
		readonly filmName: string;
		readonly streamId: FilmSubtitleStreamId;
		readonly streamName: string;
		readonly subtitleAssetId: SubtitleAssetId;
	}[];
}

export interface CombineSubtitleDefaultConflict {
	readonly kind: 'multiple_defaults';
	readonly resultingStreamIds: readonly FilmSubtitleStreamId[];
}

export type CombineSubtitleConflict =
	| CombineSubtitleAssignmentConflict
	| CombineSubtitleDefaultConflict;

/** A deterministic, side-effect-free preview of subtitle handling during combine. */
export interface CombineFilmsProposal {
	readonly orderedFilmIds: readonly FilmId[];
	readonly survivorFilmId: FilmId;
	readonly subtitleTracks: readonly CombineSubtitleTrackProposal[];
	readonly conflicts: readonly CombineSubtitleConflict[];
	readonly defaultCandidateStreamIds: readonly FilmSubtitleStreamId[];
	readonly sourceContributionCount: number;
	readonly resultingContributionCount: number;
	readonly enabledSubtitleStreamCount: number;
	readonly dvdSubtitleStreamLimit: number;
	readonly exceedsDvdSubtitleStreamLimit: boolean;
}

interface MutableSubtitleLane {
	stream: FilmSubtitleStream;
	sources: CombineSubtitleSourceStream[];
	contributedClipIds: Set<ClipId>;
}

function requireSelectedFilms(
	composition: FilmComposition,
	filmIds: readonly FilmId[]
): readonly [WorkspaceFilm, ...WorkspaceFilm[]] {
	if (filmIds.length < 2) {
		throw new CompositionEditError('Combining needs at least two films');
	}
	if (new Set(filmIds).size !== filmIds.length) {
		throw new CompositionEditError('Each film can only be combined once');
	}
	const selected = composition.films.filter((film) => filmIds.includes(film.id));
	const [first, ...rest] = selected;
	if (!first || selected.length !== filmIds.length) {
		throw new CompositionEditError('Every combined film must exist');
	}
	return [first, ...rest];
}

/**
 * Preview the exact subtitle result of a film combination.
 *
 * Compatible language/role tracks are coalesced only when their clip
 * assignments are disjoint. Competing assignments for the same clip are put
 * into separate stable lanes, retaining every source contribution rather than
 * guessing which subtitle asset the user meant to keep.
 */
export function proposeFilmCombination(
	composition: FilmComposition,
	filmIds: readonly FilmId[]
): CombineFilmsProposal {
	const selected = requireSelectedFilms(composition, filmIds);
	const lanesByKey = new Map<string, MutableSubtitleLane[]>();
	const assignmentGroups = new Map<
		string,
		{
			normalizedKey: string;
			clipId: ClipId;
			assignments: CombineSubtitleAssignmentConflict['assignments'][number][];
		}
	>();
	let sourceContributionCount = 0;

	for (const film of selected) {
		for (const stream of film.subtitleStreams) {
			const key = normalizedSubtitleKey(stream);
			const lanes = lanesByKey.get(key) ?? [];
			const clipIds = new Set(stream.contributions.map((contribution) => contribution.clipId));
			const compatible = lanes.find((lane) =>
				[...clipIds].every((clipId) => !lane.contributedClipIds.has(clipId))
			);
			const source: CombineSubtitleSourceStream = {
				filmId: film.id,
				filmName: film.name,
				streamId: stream.id,
				streamName: stream.name
			};

			for (const contribution of stream.contributions) {
				sourceContributionCount += 1;
				const groupKey = JSON.stringify([key, contribution.clipId]);
				const group = assignmentGroups.get(groupKey) ?? {
					normalizedKey: key,
					clipId: contribution.clipId,
					assignments: []
				};
				group.assignments.push({
					...source,
					subtitleAssetId: contribution.subtitleAssetId
				});
				assignmentGroups.set(groupKey, group);
			}

			if (compatible) {
				compatible.stream = {
					...compatible.stream,
					isEnabled: compatible.stream.isEnabled || stream.isEnabled,
					isDefault: compatible.stream.isDefault || stream.isDefault,
					contributions: [...compatible.stream.contributions, ...stream.contributions]
				};
				compatible.sources.push(source);
				for (const clipId of clipIds) compatible.contributedClipIds.add(clipId);
			} else {
				lanes.push({
					stream: { ...stream, contributions: [...stream.contributions] },
					sources: [source],
					contributedClipIds: clipIds
				});
				lanesByKey.set(key, lanes);
			}
		}
	}

	const subtitleTracks = [...lanesByKey.values()]
		.flat()
		.map(({ stream, sources }) => ({ stream, sources }));
	const assignmentConflicts: CombineSubtitleAssignmentConflict[] = [
		...assignmentGroups.values()
	]
		.filter((group) => group.assignments.length > 1)
		.map((group) => ({ kind: 'same_clip_assignments', ...group }));
	const defaultCandidateStreamIds = subtitleTracks
		.filter((track) => track.stream.isDefault)
		.map((track) => track.stream.id);
	const conflicts: CombineSubtitleConflict[] = [...assignmentConflicts];
	if (defaultCandidateStreamIds.length > 1) {
		conflicts.push({ kind: 'multiple_defaults', resultingStreamIds: defaultCandidateStreamIds });
	}
	const enabledSubtitleStreamCount = subtitleTracks.filter(
		(track) => track.stream.isEnabled
	).length;

	return {
		orderedFilmIds: selected.map((film) => film.id),
		survivorFilmId: selected[0].id,
		subtitleTracks,
		conflicts,
		defaultCandidateStreamIds,
		sourceContributionCount,
		resultingContributionCount: subtitleTracks.reduce(
			(total, track) => total + track.stream.contributions.length,
			0
		),
		enabledSubtitleStreamCount,
		dvdSubtitleStreamLimit: MAX_DVD_SUBTITLE_STREAMS_PER_FILM,
		exceedsDvdSubtitleStreamLimit:
			enabledSubtitleStreamCount > MAX_DVD_SUBTITLE_STREAMS_PER_FILM
	};
}

/**
 * Merge several films into the first selected film. Absorbed identities retire;
 * their clips, chapters, and subtitle contributions travel with their footage.
 */
export function combineFilms(
	composition: FilmComposition,
	filmIds: readonly FilmId[],
	options: CombineFilmsOptions,
	ids: CompositionIdFactory
): CompositionEditOutcome {
	const selected = requireSelectedFilms(composition, filmIds);
	const proposal = proposeFilmCombination(composition, filmIds);
	if (proposal.exceedsDvdSubtitleStreamLimit) {
		throw new CompositionEditError(
			`The combined film would have ${proposal.enabledSubtitleStreamCount} enabled subtitle tracks; DVD-Video allows ${proposal.dvdSubtitleStreamLimit}`
		);
	}
	if (
		proposal.defaultCandidateStreamIds.length > 1 &&
		options.defaultSubtitleStreamId === undefined
	) {
		throw new CompositionEditError('Choose which subtitle track should be on by default');
	}
	if (
		options.defaultSubtitleStreamId &&
		!proposal.subtitleTracks.some(
			(track) => track.stream.id === options.defaultSubtitleStreamId
		)
	) {
		throw new CompositionEditError('The selected default subtitle track is not in this result');
	}

	const summary = emptySummary();
	const survivor = selected[0];
	const absorbed = selected.slice(1);
	const clips = selected.flatMap((film) => film.clips);
	const chapters: FilmChapter[] = selected.flatMap((film) => [...film.chapters]);

	if (options.addJoinChapters ?? true) {
		for (const film of absorbed) {
			const firstClip = film.clips[0];
			const sourceTimeUs = firstClip ? firstRetainedSourceTime(firstClip) : null;
			if (!firstClip || sourceTimeUs === null) continue;
			const chapterId = ids.chapter();
			chapters.push({
				id: chapterId,
				label: film.name,
				kind: 'generated_join',
				anchor: { clipId: firstClip.id, sourceTimeUs }
			});
			summary.createdChapterIds.push(chapterId);
		}
	}

	const resolvedDefault =
		options.defaultSubtitleStreamId !== undefined
			? options.defaultSubtitleStreamId
			: (proposal.defaultCandidateStreamIds[0] ?? null);
	const subtitleStreams = proposal.subtitleTracks.map((track) => ({
		...track.stream,
		isDefault: track.stream.id === resolvedDefault,
		isEnabled: track.stream.id === resolvedDefault ? true : track.stream.isEnabled
	}));
	const retainedStreamIds = new Set(subtitleStreams.map((stream) => stream.id));
	for (const film of selected) {
		for (const stream of film.subtitleStreams) {
			if (!retainedStreamIds.has(stream.id)) summary.removedSubtitleStreamIds.push(stream.id);
		}
	}

	const combined: WorkspaceFilm = {
		...survivor,
		name: options.name?.trim() || survivor.name,
		clips,
		chapters,
		subtitleStreams,
		posterAnchor: survivor.posterAnchor
	};

	const films: WorkspaceFilm[] = [];
	for (const film of composition.films) {
		if (film.id === survivor.id) {
			films.push(combined);
			continue;
		}
		if (absorbed.some((candidate) => candidate.id === film.id)) {
			summary.removedFilmIds.push(film.id);
			continue;
		}
		films.push(film);
	}

	return outcome(composition.mediaAssets, films, summary);
}

function splitThumbnail(source: WorkspaceFilm, keep: boolean, offset: number) {
	return {
		thumbnailPath: keep ? source.thumbnailPath : null,
		thumbnailTimeUs: keep && source.thumbnailTimeUs !== undefined
			? Math.max(0, source.thumbnailTimeUs - offset) : undefined
	};
}

export function defaultSplitNames(film: WorkspaceFilm, count: number): string[] {
	return Array.from({ length: count }, (_unused, index) => `${film.name} — Part ${index + 1}`);
}

/**
 * Separate a multi-clip film so each clip becomes its own film. The first
 * result keeps the original identity; later results mint fresh ones.
 */
export function splitFilmIntoSeparateFilms(
	composition: FilmComposition,
	film: FilmId,
	names: readonly string[],
	ids: CompositionIdFactory
): CompositionEditOutcome {
	const source = requireFilm(composition, film);
	if (source.clips.length < 2) {
		throw new CompositionEditError('Only a film with several clips can be separated');
	}

	const summary = emptySummary();
	const resolvedNames = defaultSplitNames(source, source.clips.length).map(
		(fallback, index) => names[index]?.trim() || fallback
	);

	const results = source.clips.map((clip, index) => {
		const filmId = index === 0 ? source.id : ids.film();
		if (index > 0) summary.createdFilmIds.push(filmId);

		const firstRetained = firstRetainedSourceTime(clip);
		const chapters = source.chapters.filter((chapter) => {
			if (chapter.anchor.clipId !== clip.id) return false;
			const becomesImplicitStart =
				chapter.kind === 'generated_join' &&
				firstRetained !== null &&
				chapter.anchor.sourceTimeUs === firstRetained;
			if (becomesImplicitStart) {
				summary.deletedChapterIds.push(chapter.id);
				return false;
			}
			return true;
		});

		const subtitleStreams = source.subtitleStreams
			.map((stream) => ({
				...stream,
				contributions: stream.contributions.filter(
					(contribution) => contribution.clipId === clip.id
				)
			}))
			.filter((stream) => {
				if (stream.contributions.length > 0) return true;
				summary.removedSubtitleStreamIds.push(stream.id);
				return false;
			})
			.map((stream, streamIndex) => ({
				...stream,
				id: index === 0 ? stream.id : ids.subtitleStream(),
				isDefault: stream.isDefault && streamIndex === 0
			}));

		const keepsPoster = source.posterAnchor?.clipId === clip.id;
		const keepsThumbnail = source.posterAnchor ? keepsPoster : index === 0;
		const result: WorkspaceFilm = {
			id: filmId,
			name: resolvedNames[index]!,
			discOrder: 0,
			clips: [clip],
			chapters,
			subtitleStreams,
			posterAnchor: keepsPoster ? source.posterAnchor : null,
			startChapterLabelOverride: index === 0 ? source.startChapterLabelOverride : null,
			startChapterThumbnailPath: index === 0 ? source.startChapterThumbnailPath : undefined,
			startChapterThumbnailTimeUs: index === 0 ? source.startChapterThumbnailTimeUs : undefined,
			...splitThumbnail(source, keepsThumbnail, source.clips.slice(0, index).reduce(
				(time, part) => time + clipAuthoredDurationUs(part), 0))
		};
		return result;
	});

	const films = composition.films.flatMap((candidate) =>
		candidate.id === source.id ? results : [candidate]
	);
	return outcome(composition.mediaAssets, films, summary);
}

export interface ClipReuseRequest {
	readonly sourceFilmId: FilmId;
	readonly clipId: ClipId;
	/** Existing destination, or null to mint a new film named `newFilmName`. */
	readonly targetFilmId: FilmId | null;
	readonly newFilmName?: string;
	readonly placement: ClipReusePlacement;
}

/** Place another instance of an original into an existing or brand-new film. */
export function useOriginalInFilm(
	composition: FilmComposition,
	request: ClipReuseRequest,
	ids: CompositionIdFactory
): CompositionEditOutcome {
	const sourceFilm = requireFilm(composition, request.sourceFilmId);
	const sourceClip = requireClip(sourceFilm, request.clipId);
	const asset = requireAsset(composition, sourceClip.mediaAssetId);
	const summary = emptySummary();

	const segments: RetainedSegment[] =
		request.placement === 'full_original'
			? [
					{
						id: ids.segment(),
						sourceStartUs: microseconds(0),
						sourceEndUs: asset.sourceDurationUs
					}
				]
			: sourceClip.segments.map((segment) => ({ ...segment, id: ids.segment() }));

	const placedClip: Clip = {
		id: ids.clip(),
		mediaAssetId: sourceClip.mediaAssetId,
		selectedAudioStreamIndex: sourceClip.selectedAudioStreamIndex,
		segments
	};

	if (request.targetFilmId) {
		requireFilm(composition, request.targetFilmId);
		return outcome(
			composition.mediaAssets,
			replaceFilm(composition, request.targetFilmId, (target) => ({
				...target,
				clips: [...target.clips, placedClip]
			})),
			summary
		);
	}

	const filmId = ids.film();
	summary.createdFilmIds.push(filmId);
	const newFilm: WorkspaceFilm = {
		id: filmId,
		name: request.newFilmName?.trim() || asset.displayName,
		discOrder: composition.films.length,
		clips: [placedClip],
		chapters: [],
		subtitleStreams: [],
		posterAnchor: null,
		startChapterLabelOverride: null,
		thumbnailPath: null
	};
	return outcome(composition.mediaAssets, [...composition.films, newFilm], summary);
}

export function addFilmFromAsset(
	composition: FilmComposition,
	asset: WorkspaceMediaAsset,
	name: string,
	ids: CompositionIdFactory
): CompositionEditOutcome {
	const summary = emptySummary();
	const filmId = ids.film();
	summary.createdFilmIds.push(filmId);
	const mediaAssets = composition.mediaAssets.some((candidate) => candidate.id === asset.id)
		? composition.mediaAssets
		: [...composition.mediaAssets, asset];

	const film: WorkspaceFilm = {
		id: filmId,
		name: name.trim() || asset.displayName,
		discOrder: composition.films.length,
		clips: [
			{
				id: ids.clip(),
				mediaAssetId: asset.id,
				selectedAudioStreamIndex: asset.audioStreams[0]?.index ?? null,
				segments: [
					{
						id: ids.segment(),
						sourceStartUs: microseconds(0),
						sourceEndUs: asset.sourceDurationUs
					}
				]
			}
		],
		chapters: [],
		subtitleStreams: [],
		posterAnchor: null,
		startChapterLabelOverride: null,
		thumbnailPath: null
	};
	return outcome(mediaAssets, [...composition.films, film], summary);
}

export function removeClip(
	composition: FilmComposition,
	film: FilmId,
	clip: ClipId
): CompositionEditOutcome {
	const target = requireFilm(composition, film);
	const removed = requireClip(target, clip);
	const summary = emptySummary();
	summary.removedClipIds.push(clip);
	summary.removedDurationUs = clipAuthoredDurationUs(removed);
	return outcome(
		composition.mediaAssets,
		replaceFilm(composition, film, (current) => ({
			...current,
			clips: current.clips.filter((candidate) => candidate.id !== clip)
		})),
		summary
	);
}

export function removeFilm(
	composition: FilmComposition,
	film: FilmId
): CompositionEditOutcome {
	const target = requireFilm(composition, film);
	const summary = emptySummary();
	summary.removedFilmIds.push(film);
	summary.removedDurationUs = filmAuthoredDurationUs(target);
	return outcome(
		composition.mediaAssets,
		composition.films.filter((candidate) => candidate.id !== film),
		summary
	);
}

/** Drop an original that is no longer in a film. */
export function removeMediaAsset(
	composition: FilmComposition,
	asset: MediaAssetId
): CompositionEditOutcome {
	const inUse = composition.films.some((film) =>
		film.clips.some((clip) => clip.mediaAssetId === asset)
	);
	if (inUse) {
		throw new CompositionEditError('Remove every clip using this original first');
	}
	return outcome(
		composition.mediaAssets.filter((candidate) => candidate.id !== asset),
		composition.films,
		emptySummary()
	);
}

export function setClipAudioStream(
	composition: FilmComposition,
	film: FilmId,
	clip: ClipId,
	streamIndex: number | null
): CompositionEditOutcome {
	const target = requireFilm(composition, film);
	requireClip(target, clip);
	return outcome(
		composition.mediaAssets,
		replaceFilm(composition, film, (current) => ({
			...current,
			clips: current.clips.map((candidate) =>
				candidate.id === clip
					? { ...candidate, selectedAudioStreamIndex: streamIndex }
					: candidate
			)
		})),
		emptySummary()
	);
}

/**
 * Record the frame an author chose as this film's poster, or clear it.
 *
 * An anchor outside retained footage is refused rather than written. It would
 * not survive normalization — a poster pointing at removed footage is snapped
 * to some other frame — so accepting one would answer a deliberate choice with
 * a different picture and no word about it. The caller offers only retained
 * frames; this is the boundary that makes that a rule instead of a habit.
 */
export function setFilmPoster(
	composition: FilmComposition,
	film: FilmId,
	anchor: ChapterAnchor | null
): CompositionEditOutcome {
	const target = requireFilm(composition, film);
	if (anchor) {
		const clip = target.clips.find((candidate) => candidate.id === anchor.clipId);
		if (
			!clip ||
			!Number.isSafeInteger(anchor.sourceTimeUs) ||
			!isRetained(clip, anchor.sourceTimeUs)
		) {
			return unchanged(composition);
		}
	}
	return outcome(
		composition.mediaAssets,
		replaceFilm(composition, film, (current) => ({
			...current, posterAnchor: anchor, thumbnailPath: null, thumbnailTimeUs: undefined
		})),
		emptySummary()
	);
}

// --- Subtitle streams -----------------------------------------------------

export function addFilmSubtitleStream(
	composition: FilmComposition,
	film: FilmId,
	stream: {
		readonly name: string;
		readonly dvdLanguage: string;
		readonly role: SubtitleSemanticRole;
	},
	ids: CompositionIdFactory
): CompositionEditOutcome {
	requireFilm(composition, film);
	const created: FilmSubtitleStream = {
		id: ids.subtitleStream(),
		name: stream.name.trim() || 'Subtitles',
		dvdLanguage: stream.dvdLanguage,
		role: stream.role,
		isEnabled: false,
		isDefault: false,
		contributions: []
	};
	const films = replaceFilm(composition, film, (current) => ({
		...current,
		subtitleStreams: [...current.subtitleStreams, created]
	}));
	return { composition: { ...composition, films }, summary: emptyEditSummary() };
}

export function updateFilmSubtitleStream(
	composition: FilmComposition,
	film: FilmId,
	stream: FilmSubtitleStreamId,
	updates: {
		readonly name?: string;
		readonly dvdLanguage?: string;
		readonly role?: SubtitleSemanticRole;
	}
): CompositionEditOutcome {
	requireFilm(composition, film);
	const name = updates.name?.trim();
	if (updates.name !== undefined && !name) {
		throw new CompositionEditError('A subtitle track needs a name');
	}
	const dvdLanguage = updates.dvdLanguage?.trim().toLowerCase();
	if (dvdLanguage !== undefined && !/^[a-z]{2,3}$/.test(dvdLanguage)) {
		throw new CompositionEditError('Use a two- or three-letter DVD language code');
	}
	const films = replaceFilm(composition, film, (current) => ({
		...current,
		subtitleStreams: current.subtitleStreams.map((candidate) =>
			candidate.id === stream
				? {
						...candidate,
						...(name ? { name } : {}),
						...(dvdLanguage ? { dvdLanguage } : {}),
						...(updates.role ? { role: updates.role } : {})
					}
				: candidate
		)
	}));
	return { composition: { ...composition, films }, summary: emptyEditSummary() };
}

export function removeFilmSubtitleStream(
	composition: FilmComposition,
	film: FilmId,
	stream: FilmSubtitleStreamId
): CompositionEditOutcome {
	const target = requireFilm(composition, film);
	if (!target.subtitleStreams.some((candidate) => candidate.id === stream)) {
		throw new CompositionEditError(`Unknown subtitle track ${stream}`);
	}
	const summary = emptySummary();
	summary.removedSubtitleStreamIds.push(stream);
	return outcome(
		composition.mediaAssets,
		replaceFilm(composition, film, (current) => ({
			...current,
			subtitleStreams: current.subtitleStreams.filter((candidate) => candidate.id !== stream)
		})),
		summary
	);
}

export function setSubtitleContribution(
	composition: FilmComposition,
	film: FilmId,
	stream: FilmSubtitleStreamId,
	clip: ClipId,
	subtitleAssetId: SubtitleAssetId | null
): CompositionEditOutcome {
	const target = requireFilm(composition, film);
	requireClip(target, clip);
	const films = replaceFilm(composition, film, (current) => ({
		...current,
		subtitleStreams: current.subtitleStreams.map((candidate) => {
			if (candidate.id !== stream) return candidate;
			const contributions = candidate.contributions.filter(
				(contribution) => contribution.clipId !== clip
			);
			return {
				...candidate,
				contributions: subtitleAssetId
					? [...contributions, { clipId: clip, subtitleAssetId }]
					: contributions
			};
		})
	}));
	return { composition: { ...composition, films }, summary: emptyEditSummary() };
}

export function setSubtitleStreamEnabled(
	composition: FilmComposition,
	film: FilmId,
	stream: FilmSubtitleStreamId,
	isEnabled: boolean
): CompositionEditOutcome {
	requireFilm(composition, film);
	const films = replaceFilm(composition, film, (current) => ({
		...current,
		subtitleStreams: current.subtitleStreams.map((candidate) =>
			candidate.id === stream
				? { ...candidate, isEnabled, isDefault: isEnabled ? candidate.isDefault : false }
				: candidate
		)
	}));
	return { composition: { ...composition, films }, summary: emptyEditSummary() };
}

export function setDefaultSubtitleStream(
	composition: FilmComposition,
	film: FilmId,
	stream: FilmSubtitleStreamId | null
): CompositionEditOutcome {
	requireFilm(composition, film);
	const films = replaceFilm(composition, film, (current) => ({
		...current,
		subtitleStreams: current.subtitleStreams.map((candidate) => ({
			...candidate,
			isDefault: candidate.id === stream,
			isEnabled: candidate.id === stream ? true : candidate.isEnabled
		}))
	}));
	return { composition: { ...composition, films }, summary: emptyEditSummary() };
}

// --- Chapters -------------------------------------------------------------

export function addChapter(
	composition: FilmComposition,
	film: FilmId,
	anchor: ChapterAnchor,
	label: string,
	ids: CompositionIdFactory
): CompositionEditOutcome {
	const target = requireFilm(composition, film);
	requireClip(target, anchor.clipId);
	const summary = emptySummary();
	const chapterId = ids.chapter();
	summary.createdChapterIds.push(chapterId);
	return outcome(
		composition.mediaAssets,
		replaceFilm(composition, film, (current) => ({
			...current,
			chapters: [
				...current.chapters,
				{ id: chapterId, label, kind: 'manual' as const, anchor }
			]
		})),
		summary
	);
}

export function updateChapter(
	composition: FilmComposition,
	film: FilmId,
	chapter: ChapterId,
	updates: { readonly label?: string; readonly anchor?: ChapterAnchor }
): CompositionEditOutcome {
	requireFilm(composition, film);
	return outcome(
		composition.mediaAssets,
		replaceFilm(composition, film, (current) => ({
			...current,
			chapters: current.chapters.map((candidate) =>
				candidate.id === chapter
					? {
							...candidate,
							kind: candidate.kind === 'generated_interval' ? 'manual' : candidate.kind,
							label: updates.label ?? candidate.label,
							anchor: updates.anchor ?? candidate.anchor
						}
					: candidate
			)
		})),
		emptySummary()
	);
}

export function removeChapter(
	composition: FilmComposition,
	film: FilmId,
	chapter: ChapterId
): CompositionEditOutcome {
	requireFilm(composition, film);
	const summary = emptySummary();
	summary.deletedChapterIds.push(chapter);
	return outcome(
		composition.mediaAssets,
		replaceFilm(composition, film, (current) => ({
			...current,
			chapters: current.chapters.filter((candidate) => candidate.id !== chapter)
		})),
		summary
	);
}

// --- Trim and cut ---------------------------------------------------------

function applyClipEdit(
	composition: FilmComposition,
	film: FilmId,
	clip: ClipId,
	range: SourceRange,
	ids: CompositionIdFactory,
	summary: MutableSummary
): readonly WorkspaceFilm[] {
	const target = requireFilm(composition, film);
	const current = requireClip(target, clip);
	const result = removeSourceRangeFromClip(current, range, ids.segment());
	summary.removedDurationUs += result.removedDurationUs;

	if (result.status === 'would_remove_clip') {
		summary.removedClipIds.push(clip);
		return replaceFilm(composition, film, (candidate) => ({
			...candidate,
			clips: candidate.clips.filter((item) => item.id !== clip)
		}));
	}

	return replaceFilm(composition, film, (candidate) => ({
		...candidate,
		clips: candidate.clips.map((item) => (item.id === clip ? result.clip : item))
	}));
}

/** A trim keeps the clip and at least one DVD frame in each retained segment. */
export function cutRetainedRange(
	composition: FilmComposition,
	film: FilmId,
	clip: ClipId,
	range: SourceRange,
	ids: CompositionIdFactory,
	rate: OutputFrameRate
): CompositionEditOutcome {
	const summary = emptySummary();
	const films = applyClipEdit(composition, film, clip, range, ids, summary);
	const target = films.find((item) => item.id === film)?.clips.find((item) => item.id === clip);
	if (!target) throw new CompositionEditError('Keep at least one retained range in this clip.');
	const minimum = minimumOutputFrameDurationUs(rate);
	if (target.segments.some((segment) => segment.sourceEndUs - segment.sourceStartUs < minimum))
		throw new CompositionEditError('A retained range must cover one output frame.');
	return outcome(composition.mediaAssets, films, summary);
}

export function trimClipHeadTo(
	composition: FilmComposition,
	film: FilmId,
	clip: ClipId,
	newSourceStartUs: Microseconds,
	ids: CompositionIdFactory
): CompositionEditOutcome {
	if (newSourceStartUs <= 0) return unchanged(composition);
	const summary = emptySummary();
	const films = applyClipEdit(
		composition,
		film,
		clip,
		{ startUs: microseconds(0), endUs: newSourceStartUs },
		ids,
		summary
	);
	return outcome(composition.mediaAssets, films, summary);
}

export function trimClipTailTo(
	composition: FilmComposition,
	film: FilmId,
	clip: ClipId,
	newSourceEndUs: Microseconds,
	ids: CompositionIdFactory
): CompositionEditOutcome {
	const target = requireFilm(composition, film);
	const current = requireClip(target, clip);
	const asset = requireAsset(composition, current.mediaAssetId);
	if (newSourceEndUs >= asset.sourceDurationUs) return unchanged(composition);
	const summary = emptySummary();
	const films = applyClipEdit(
		composition,
		film,
		clip,
		{ startUs: newSourceEndUs, endUs: asset.sourceDurationUs },
		ids,
		summary
	);
	return outcome(composition.mediaAssets, films, summary);
}

export function restoreRemovedSection(
	composition: FilmComposition,
	film: FilmId,
	clip: ClipId,
	range: SourceRange,
	ids: CompositionIdFactory
): CompositionEditOutcome {
	const target = requireFilm(composition, film);
	const current = requireClip(target, clip);
	const asset = requireAsset(composition, current.mediaAssetId);
	const restored = restoreSourceRangeToClip(current, range, asset.sourceDurationUs, ids.segment());
	return outcome(
		composition.mediaAssets,
		replaceFilm(composition, film, (candidate) => ({
			...candidate,
			clips: candidate.clips.map((item) => (item.id === clip ? restored : item))
		})),
		emptySummary()
	);
}

export function resetClip(
	composition: FilmComposition,
	film: FilmId,
	clip: ClipId,
	ids: CompositionIdFactory
): CompositionEditOutcome {
	const target = requireFilm(composition, film);
	const current = requireClip(target, clip);
	const asset = requireAsset(composition, current.mediaAssetId);
	const segments: RetainedSegment[] = [
		{ id: ids.segment(), sourceStartUs: microseconds(0), sourceEndUs: asset.sourceDurationUs }
	];
	return outcome(
		composition.mediaAssets,
		replaceFilm(composition, film, (candidate) => ({
			...candidate,
			clips: candidate.clips.map((item) => (item.id === clip ? { ...item, segments } : item))
		})),
		emptySummary()
	);
}

export function resetFilm(
	composition: FilmComposition,
	film: FilmId,
	ids: CompositionIdFactory
): CompositionEditOutcome {
	const target = requireFilm(composition, film);
	let working = composition;
	for (const clip of target.clips) {
		working = resetClip(working, film, clip.id, ids).composition;
	}
	return outcome(working.mediaAssets, working.films, emptySummary());
}

interface SplitClipResult {
	readonly left: Clip;
	readonly right: Clip;
}

function splitClipAtSourceTime(
	clip: Clip,
	sourceTimeUs: Microseconds,
	rate: OutputFrameRate,
	ids: CompositionIdFactory
): SplitClipResult | null {
	const left: RetainedSegment[] = [];
	const right: RetainedSegment[] = [];
	for (const segment of clip.segments) {
		if (segment.sourceEndUs <= sourceTimeUs) {
			left.push(segment);
			continue;
		}
		if (segment.sourceStartUs >= sourceTimeUs) {
			right.push({ ...segment, id: ids.segment() });
			continue;
		}
		left.push({ ...segment, sourceEndUs: sourceTimeUs });
		right.push({ id: ids.segment(), sourceStartUs: sourceTimeUs, sourceEndUs: segment.sourceEndUs });
	}
	if (left.length === 0 || right.length === 0) return null;
	const minimum = minimumOutputFrameDurationUs(rate);
	if ([...left, ...right].some((segment) => segment.sourceEndUs - segment.sourceStartUs < minimum))
		throw new CompositionEditError('A retained range must cover one output frame.');
	return {
		left: { ...clip, segments: left },
		right: { ...clip, id: ids.clip(), segments: right }
	};
}

/**
 * Cut one piece in two at an authored film time, in place.
 *
 * Both halves stay in the same film in playback order, so the authored film
 * time is unchanged by the cut itself. Chapters, the poster frame, and subtitle
 * contributions follow their own footage into the half that still contains it.
 */
export function splitClipAtFilmTime(
	composition: FilmComposition,
	film: FilmId,
	filmTimeUs: Microseconds,
	outputFrameRate: OutputFrameRate,
	ids: CompositionIdFactory
): CompositionEditOutcome {
	const source = requireFilm(composition, film);
	const timeline = compileFilmTimeline(source, composition.mediaAssets, outputFrameRate);
	if (filmTimeUs <= 0 || filmTimeUs >= timeline.authoredDurationUs) {
		throw new CompositionEditError('Choose a point inside the film to cut it');
	}

	const compiled = timeline.clips.find(
		(candidate) => candidate.filmStartUs < filmTimeUs && filmTimeUs < candidate.filmEndUs
	);
	if (!compiled) throw new CompositionEditError('There is already a cut at this point');

	const clip = requireClip(source, compiled.clipId);
	const offsetUs = microseconds(filmTimeUs - compiled.filmStartUs);
	const span = compiled.spans.find(
		(candidate) => candidate.clipStartUs <= offsetUs && offsetUs < candidate.clipEndUs
	);
	if (!span) throw new CompositionEditError('There is already a cut at this point');

	const sourceTimeUs = microseconds(span.sourceStartUs + offsetUs - span.clipStartUs);
	const split = splitClipAtSourceTime(clip, sourceTimeUs, outputFrameRate, ids);
	if (!split) throw new CompositionEditError('There is already a cut at this point');

	const movedToRight = (anchor: { clipId: ClipId; sourceTimeUs: Microseconds }): boolean =>
		anchor.clipId === clip.id && anchor.sourceTimeUs >= sourceTimeUs;

	return outcome(
		composition.mediaAssets,
		replaceFilm(composition, film, (candidate) => ({
			...candidate,
			clips: candidate.clips.flatMap((item) =>
				item.id === clip.id ? [split.left, split.right] : [item]
			),
			chapters: candidate.chapters.map((chapter) =>
				movedToRight(chapter.anchor)
					? { ...chapter, anchor: { ...chapter.anchor, clipId: split.right.id } }
					: chapter
			),
			posterAnchor:
				candidate.posterAnchor && movedToRight(candidate.posterAnchor)
					? { ...candidate.posterAnchor, clipId: split.right.id }
					: candidate.posterAnchor,
			// Both halves keep playing the same subtitle source they came from.
			subtitleStreams: candidate.subtitleStreams.map((stream) => ({
				...stream,
				contributions: stream.contributions.flatMap((contribution) =>
					contribution.clipId === clip.id
						? [contribution, { ...contribution, clipId: split.right.id }]
						: [contribution]
				)
			}))
		})),
		emptySummary()
	);
}

/**
 * Cut a film in two at an authored film time. The left side keeps the film
 * identity; chapters, posters, and subtitle contributions follow their footage.
 */
export function splitFilmAtFilmTime(
	composition: FilmComposition,
	film: FilmId,
	filmTimeUs: Microseconds,
	names: readonly string[],
	outputFrameRate: OutputFrameRate,
	ids: CompositionIdFactory
): CompositionEditOutcome {
	const source = requireFilm(composition, film);
	const timeline = compileFilmTimeline(source, composition.mediaAssets, outputFrameRate);
	if (filmTimeUs <= 0 || filmTimeUs >= timeline.authoredDurationUs) {
		throw new CompositionEditError('Choose a point inside the film to split it');
	}

	const summary = emptySummary();
	const leftClips: Clip[] = [];
	const rightClips: Clip[] = [];
	const rechapteredClips = new Map<ClipId, { clipId: ClipId; sourceTimeUs: Microseconds }>();

	for (const compiled of timeline.clips) {
		const clip = requireClip(source, compiled.clipId);
		if (compiled.filmEndUs <= filmTimeUs) {
			leftClips.push(clip);
			continue;
		}
		if (compiled.filmStartUs >= filmTimeUs) {
			rightClips.push(clip);
			continue;
		}
		const offsetUs = microseconds(filmTimeUs - compiled.filmStartUs);
		const span = compiled.spans.find(
			(candidate) =>
				candidate.clipStartUs <= offsetUs && offsetUs < candidate.clipEndUs
		);
		const sourceTimeUs = span
			? microseconds(span.sourceStartUs + offsetUs - span.clipStartUs)
			: null;
		const split = sourceTimeUs === null ? null : splitClipAtSourceTime(clip, sourceTimeUs, outputFrameRate, ids);
		if (!split || sourceTimeUs === null) {
			rightClips.push(clip);
			continue;
		}
		leftClips.push(split.left);
		rightClips.push(split.right);
		rechapteredClips.set(clip.id, { clipId: split.right.id, sourceTimeUs });
	}

	if (leftClips.length === 0 || rightClips.length === 0) {
		throw new CompositionEditError('Choose a point inside the film to split it');
	}

	const leftClipIds = new Set(leftClips.map((clip) => clip.id));
	const rightClipIds = new Set(rightClips.map((clip) => clip.id));

	function reanchor(chapter: FilmChapter): FilmChapter {
		const moved = rechapteredClips.get(chapter.anchor.clipId);
		if (moved && chapter.anchor.sourceTimeUs >= moved.sourceTimeUs) {
			return { ...chapter, anchor: { ...chapter.anchor, clipId: moved.clipId } };
		}
		return chapter;
	}

	const reanchoredChapters = source.chapters.map(reanchor);
	const rightFilmId = ids.film();
	summary.createdFilmIds.push(rightFilmId);

	function streamsFor(clipIds: ReadonlySet<ClipId>, mintIds: boolean): FilmSubtitleStream[] {
		return source.subtitleStreams
			.map((stream) => ({
				...stream,
				id: mintIds ? ids.subtitleStream() : stream.id,
				contributions: stream.contributions.flatMap((contribution) => {
					const moved = rechapteredClips.get(contribution.clipId);
					const candidates = moved
						? [contribution, { ...contribution, clipId: moved.clipId }]
						: [contribution];
					return candidates.filter((candidate) => clipIds.has(candidate.clipId));
				})
			}))
			.filter((stream) => stream.contributions.length > 0);
	}

	let poster = source.posterAnchor;
	const moved = poster && rechapteredClips.get(poster.clipId);
	if (poster && moved && poster.sourceTimeUs >= moved.sourceTimeUs)
		poster = { ...poster, clipId: moved.clipId };

	const movesPoster = !!poster && rightClipIds.has(poster.clipId);
	const leftFilm: WorkspaceFilm = {
		...source,
		...splitThumbnail(source, !movesPoster, 0),
		posterAnchor: poster && leftClipIds.has(poster.clipId) ? poster : null,
		clips: leftClips,
		chapters: reanchoredChapters.filter((chapter) => leftClipIds.has(chapter.anchor.clipId)),
		subtitleStreams: streamsFor(leftClipIds, false),
		name: names[0]?.trim() || `${source.name} — Part 1`
	};
	const rightFilm: WorkspaceFilm = {
		id: rightFilmId,
		name: names[1]?.trim() || `${source.name} — Part 2`,
		discOrder: 0,
		clips: rightClips,
		chapters: reanchoredChapters.filter((chapter) => rightClipIds.has(chapter.anchor.clipId)),
		subtitleStreams: streamsFor(rightClipIds, true),
		posterAnchor: movesPoster ? poster : null,
		startChapterLabelOverride: null,
		...splitThumbnail(source, movesPoster, filmTimeUs)
	};

	const films = composition.films.flatMap((candidate) =>
		candidate.id === source.id ? [leftFilm, rightFilm] : [candidate]
	);
	return outcome(composition.mediaAssets, films, summary);
}

// --- Derived helpers used by both Content and Trim ------------------------

export function clipRemovedSections(
	clip: Clip,
	sourceDurationUs: Microseconds
): readonly SourceRange[] {
	return removedSourceRanges(clip, sourceDurationUs);
}

export function compositionAuthoredDurationUs(composition: FilmComposition): Microseconds {
	return composition.films.reduce(
		(total, film) => addMicroseconds(total, filmAuthoredDurationUs(film)),
		microseconds(0)
	);
}

export function clipRemovedDurationUs(
	clip: Clip,
	sourceDurationUs: Microseconds
): Microseconds {
	return subtractMicroseconds(sourceDurationUs, clipAuthoredDurationUs(clip));
}
