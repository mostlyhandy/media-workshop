import assert from 'node:assert/strict';
import { describe, expect, it } from 'vitest';
import type {
	ClipId,
	FilmSubtitleStream,
	FilmSubtitleStreamId,
	SubtitleAssetId
} from '$lib/types/filmComposition.types';
import {
	asset,
	clip,
	composition,
	film,
	testIds,
	us
} from '$lib/test/compositionFixture';
import {
	CompositionEditError,
	MAX_DVD_SUBTITLE_STREAMS_PER_FILM,
	combineFilms,
	moveClip,
	moveFilm,
	removeClip,
	removeFilm,
	removeMediaAsset,
	renameFilm,
	proposeFilmCombination,
	resetClip,
	setFilmPoster,
	splitClipAtFilmTime,
	splitFilmAtFilmTime,
	splitFilmIntoSeparateFilms,
	trimClipHeadTo,
	trimClipTailTo,
	useOriginalInFilm
} from './filmCompositionEditing';
import {
	filmAuthoredDurationUs,
	filmHasActivePoster,
	NTSC_OUTPUT_FRAME_RATE
} from './filmTimeline';

function twoFilms() {
	return composition(
		[asset('a', { durationSeconds: 100 }), asset('b', { durationSeconds: 60 })],
		[
			film('film-a', [clip('clip-a', 'a')], {
				name: 'Summer',
				chapters: [{ id: 'ch-a', label: 'Opening', clipId: 'clip-a', atSeconds: 20 }]
			}),
			film('film-b', [clip('clip-b', 'b', { segments: [{ startSeconds: 0, endSeconds: 60 }] })], {
				name: 'Birthday'
			})
		]
	);
}

function subtitleStream(
	id: string,
	clipId: string,
	assetId: string,
	options: Partial<
		Pick<FilmSubtitleStream, 'name' | 'dvdLanguage' | 'role' | 'isEnabled' | 'isDefault'>
	> = {}
): FilmSubtitleStream {
	return {
		id: id as FilmSubtitleStreamId,
		name: options.name ?? id,
		dvdLanguage: options.dvdLanguage ?? 'eng',
		role: options.role ?? 'subtitles',
		isEnabled: options.isEnabled ?? true,
		isDefault: options.isDefault ?? false,
		contributions: [
			{ clipId: clipId as ClipId, subtitleAssetId: assetId as SubtitleAssetId }
		]
	};
}

describe('film composition editing', () => {
	it('renames a film and leaves everything else untouched', () => {
		const before = twoFilms();
		const { composition: after } = renameFilm(before, before.films[0]!.id, '  Summer 1994  ');

		expect(after.films[0]!.name).toBe('Summer 1994');
		expect(after.films[0]!.clips).toEqual(before.films[0]!.clips);
		expect(after.films[1]!).toEqual(before.films[1]!);
	});

	it('rejects an empty film name', () => {
		const before = twoFilms();
		expect(() => renameFilm(before, before.films[0]!.id, '   ')).toThrow(CompositionEditError);
	});

	it('reorders films and renumbers disc order', () => {
		const before = twoFilms();
		const { composition: after } = moveFilm(before, before.films[0]!.id, 1);

		expect(after.films.map((candidate) => candidate.name)).toEqual(['Birthday', 'Summer']);
		expect(after.films.map((candidate) => candidate.discOrder)).toEqual([0, 1]);
	});

	it('combines films into the first identity and carries chapters with their footage', () => {
		const before = twoFilms();
		const ids = testIds();
		const { composition: after, summary } = combineFilms(
			before,
			[before.films[0]!.id, before.films[1]!.id],
			{ name: 'Summer 1994', addJoinChapters: true },
			ids
		);

		expect(after.films).toHaveLength(1);
		expect(after.films[0]!.id).toBe(before.films[0]!.id);
		expect(after.films[0]!.name).toBe('Summer 1994');
		expect(after.films[0]!.clips.map((candidate) => candidate.id)).toEqual([
			'clip-a',
			'clip-b'
		]);
		expect(summary.removedFilmIds).toEqual([before.films[1]!.id]);

		const joinChapter = after.films[0]!.chapters.find(
			(chapter) => chapter.kind === 'generated_join'
		);
		expect(joinChapter?.label).toBe('Birthday');
		expect(joinChapter?.anchor.clipId).toBe('clip-b');
		expect(summary.createdChapterIds).toEqual([joinChapter?.id]);
		expect(filmAuthoredDurationUs(after.films[0]!)).toBe(us(160));
	});

	it('can combine without generated join chapters', () => {
		const before = twoFilms();
		const { composition: after } = combineFilms(
			before,
			[before.films[0]!.id, before.films[1]!.id],
			{ addJoinChapters: false },
			testIds()
		);

		expect(after.films[0]!.chapters.every((chapter) => chapter.kind === 'manual')).toBe(true);
	});

	it('proposes a deterministic lossless subtitle result before combining', () => {
		const base = twoFilms();
		const before = {
			...base,
			films: [
				{
					...base.films[0]!,
					subtitleStreams: [
						subtitleStream('english-a', 'clip-a', 'asset-sub-a'),
						subtitleStream('english-b', 'clip-a', 'asset-sub-b')
					]
				},
				base.films[1]!
			]
		};

		const first = proposeFilmCombination(before, ['film-a', 'film-b'] as never);
		const second = proposeFilmCombination(before, ['film-b', 'film-a'] as never);

		expect(second).toEqual(first);
		expect(first.orderedFilmIds).toEqual(['film-a', 'film-b']);
		expect(first.subtitleTracks.map((track) => track.stream.id)).toEqual([
			'english-a',
			'english-b'
		]);
		expect(first.sourceContributionCount).toBe(2);
		expect(first.resultingContributionCount).toBe(2);
		expect(first.conflicts).toContainEqual(
			expect.objectContaining({ kind: 'same_clip_assignments', clipId: 'clip-a' })
		);

		const { composition: after } = combineFilms(
			before,
			['film-a', 'film-b'] as never,
			{ addJoinChapters: false },
			testIds()
		);
		expect(
			after.films[0]!.subtitleStreams.flatMap((stream) => stream.contributions)
		).toEqual([
			{ clipId: 'clip-a', subtitleAssetId: 'asset-sub-a' },
			{ clipId: 'clip-a', subtitleAssetId: 'asset-sub-b' }
		]);
	});

	it('requires an explicit choice instead of silently discarding competing defaults', () => {
		const base = twoFilms();
		const before = {
			...base,
			films: [
				{
					...base.films[0]!,
					subtitleStreams: [
						subtitleStream('english', 'clip-a', 'asset-sub-a', { isDefault: true })
					]
				},
				{
					...base.films[1]!,
					subtitleStreams: [
						subtitleStream('french', 'clip-b', 'asset-sub-b', {
							dvdLanguage: 'fra',
							isDefault: true
						})
					]
				}
			]
		};
		const selected = ['film-a', 'film-b'] as never;
		const proposal = proposeFilmCombination(before, selected);

		expect(proposal.defaultCandidateStreamIds).toEqual(['english', 'french']);
		expect(proposal.conflicts).toContainEqual({
			kind: 'multiple_defaults',
			resultingStreamIds: ['english', 'french']
		});
		expect(() => combineFilms(before, selected, {}, testIds())).toThrow(
			'Choose which subtitle track should be on by default'
		);

		const resolved = combineFilms(
			before,
			selected,
			{ defaultSubtitleStreamId: 'french' as FilmSubtitleStreamId },
			testIds()
		).composition.films[0]!.subtitleStreams;
		expect(resolved.map((stream) => [stream.id, stream.isDefault])).toEqual([
			['english', false],
			['french', true]
		]);

		const deliberatelyNone = combineFilms(
			before,
			selected,
			{ defaultSubtitleStreamId: null },
			testIds()
		).composition.films[0]!.subtitleStreams;
		expect(deliberatelyNone.every((stream) => !stream.isDefault)).toBe(true);
	});

	it('blocks a combination whose enabled subtitle result exceeds the DVD limit', () => {
		const base = twoFilms();
		const streams = Array.from(
			{ length: MAX_DVD_SUBTITLE_STREAMS_PER_FILM + 1 },
			(_unused, index) =>
				subtitleStream(`stream-${index}`, 'clip-a', `asset-sub-${index}`, {
					dvdLanguage: `x${index}`
				})
		);
		const before = {
			...base,
			films: [{ ...base.films[0]!, subtitleStreams: streams }, base.films[1]!]
		};
		const selected = ['film-a', 'film-b'] as never;

		const proposal = proposeFilmCombination(before, selected);
		expect(proposal.enabledSubtitleStreamCount).toBe(
			MAX_DVD_SUBTITLE_STREAMS_PER_FILM + 1
		);
		expect(proposal.exceedsDvdSubtitleStreamLimit).toBe(true);
		expect(() => combineFilms(before, selected, {}, testIds())).toThrow(
			'DVD-Video allows 32'
		);
	});

	it('refuses to combine fewer than two films', () => {
		const before = twoFilms();
		expect(() => combineFilms(before, [before.films[0]!.id], {}, testIds())).toThrow(
			CompositionEditError
		);
	});

	it('splits a combined film back into separate films without losing edits', () => {
		const before = twoFilms();
		const ids = testIds();
		const combined = combineFilms(
			before,
			[before.films[0]!.id, before.films[1]!.id],
			{ addJoinChapters: true },
			ids
		).composition;

		const { composition: after, summary } = splitFilmIntoSeparateFilms(
			combined,
			combined.films[0]!.id,
			['Summer', 'Birthday'],
			ids
		);

		expect(after.films.map((candidate) => candidate.name)).toEqual(['Summer', 'Birthday']);
		expect(after.films[0]!.id).toBe(before.films[0]!.id);
		expect(after.films[1]!.id).not.toBe(before.films[1]!.id);
		expect(summary.createdFilmIds).toEqual([after.films[1]!.id]);
		// The generated join marker became the second film's implicit start.
		expect(after.films[1]!.chapters).toHaveLength(0);
		expect(after.films[0]!.chapters.map((chapter) => chapter.label)).toEqual(['Opening']);
	});

	it('moves a clip inside a film without touching its chapters', () => {
		const before = combineFilms(
			twoFilms(),
			['film-a', 'film-b'] as never,
			{ addJoinChapters: false },
			testIds()
		).composition;

		const { composition: after } = moveClip(before, before.films[0]!.id, 'clip-b' as never, -1);

		expect(after.films[0]!.clips.map((candidate) => candidate.id)).toEqual([
			'clip-b',
			'clip-a'
		]);
		expect(after.films[0]!.chapters[0]!.anchor.clipId).toBe('clip-a');
	});

	it('places another instance of an original in a new film', () => {
		const before = twoFilms();
		const { composition: after, summary } = useOriginalInFilm(
			before,
			{
				sourceFilmId: before.films[0]!.id,
				clipId: 'clip-a' as never,
				targetFilmId: null,
				newFilmName: 'Summer again',
				placement: 'full_original'
			},
			testIds()
		);

		expect(after.films).toHaveLength(3);
		expect(after.films[2]!.name).toBe('Summer again');
		expect(after.films[2]!.clips[0]!.mediaAssetId).toBe('a');
		expect(after.films[2]!.clips[0]!.id).not.toBe('clip-a');
		expect(summary.createdFilmIds).toEqual([after.films[2]!.id]);
	});

	it('copies current retained ranges when reusing the edited version', () => {
		const trimmed = trimClipHeadTo(
			twoFilms(),
			'film-a' as never,
			'clip-a' as never,
			us(20),
			testIds('trim')
		).composition;

		const { composition: after } = useOriginalInFilm(
			trimmed,
			{
				sourceFilmId: 'film-a' as never,
				clipId: 'clip-a' as never,
				targetFilmId: 'film-b' as never,
				placement: 'current_ranges'
			},
			testIds('reuse')
		);

		const placed = after.films[1]!.clips[1]!;
		expect(placed.segments).toHaveLength(1);
		expect(placed.segments[0]!.sourceStartUs).toBe(us(20));
		expect(placed.segments[0]!.id).not.toBe('clip-a-seg-0');
	});

	it('removes a film and reports its authored duration', () => {
		const before = twoFilms();
		const { composition: after, summary } = removeFilm(before, before.films[1]!.id);

		expect(after.films).toHaveLength(1);
		expect(summary.removedDurationUs).toBe(us(60));
	});

	it('deletes a film when its final clip is removed and lists the lost chapters', () => {
		const before = twoFilms();
		const { composition: after, summary } = removeClip(
			before,
			before.films[0]!.id,
			'clip-a' as never
		);

		expect(after.films.map((candidate) => candidate.id)).toEqual(['film-b']);
		expect(summary.removedClipIds).toEqual(['clip-a']);
		expect(summary.removedFilmIds).toEqual(['film-a']);
		expect(summary.deletedChapterIds).toEqual(['ch-a']);
	});

	it('refuses to remove an original that a film still places', () => {
		expect(() => removeMediaAsset(twoFilms(), 'a' as never)).toThrow(CompositionEditError);
	});

	it('trims the head and tail of a clip', () => {
		const ids = testIds();
		const headTrimmed = trimClipHeadTo(
			twoFilms(),
			'film-a' as never,
			'clip-a' as never,
			us(10),
			ids
		).composition;
		const after = trimClipTailTo(
			headTrimmed,
			'film-a' as never,
			'clip-a' as never,
			us(90),
			ids
		).composition;

		expect(after.films[0]!.clips[0]!.segments).toEqual([
			expect.objectContaining({ sourceStartUs: us(10), sourceEndUs: us(90) })
		]);
		expect(filmAuthoredDurationUs(after.films[0]!)).toBe(us(80));
	});

	it('resets a clip back to its full original', () => {
		const trimmed = trimClipHeadTo(
			twoFilms(),
			'film-a' as never,
			'clip-a' as never,
			us(25),
			testIds('trim')
		).composition;

		const { composition: after } = resetClip(
			trimmed,
			'film-a' as never,
			'clip-a' as never,
			testIds('reset')
		);

		expect(after.films[0]!.clips[0]!.segments).toEqual([
			expect.objectContaining({ sourceStartUs: us(0), sourceEndUs: us(100) })
		]);
	});

	it('splits a film at a film time inside one clip and re-anchors the later chapters', () => {
		const before = composition(
			[asset('a', { durationSeconds: 100 })],
			[
				film('film-a', [clip('clip-a', 'a')], {
					name: 'Long day',
					posterAnchor: { clipId: 'clip-a' as ClipId, sourceTimeUs: us(76) },
					chapters: [
						{ id: 'ch-early', label: 'Morning', clipId: 'clip-a', atSeconds: 10 },
						{ id: 'ch-late', label: 'Evening', clipId: 'clip-a', atSeconds: 70 }
					]
				})
			]
		);

		const { composition: after, summary } = splitFilmAtFilmTime(
			before,
			'film-a' as never,
			us(50),
			['Morning', 'Evening'],
			NTSC_OUTPUT_FRAME_RATE,
			testIds('split')
		);

		expect(after.films).toHaveLength(2);
		expect(after.films[0]!.id).toBe('film-a');
		expect(summary.createdFilmIds).toEqual([after.films[1]!.id]);
		expect(after.films[0]!.chapters.map((chapter) => chapter.label)).toEqual(['Morning']);
		expect(after.films[1]!.chapters.map((chapter) => chapter.label)).toEqual(['Evening']);
		expect(after.films[0]!.posterAnchor).toBeNull();
		expect(after.films[1]!.posterAnchor).toEqual({
			clipId: after.films[1]!.clips[0]!.id, sourceTimeUs: us(76)
		});
		expect(filmAuthoredDurationUs(after.films[0]!)).toBe(us(50));
		expect(filmAuthoredDurationUs(after.films[1]!)).toBe(us(50));
	});

	it('rejects sub-frame remnants next to an existing cut for both kinds of split', () => {
		const source = film('film-a', [clip('clip-a', 'a', { segments: [
			{ startSeconds: 0, endSeconds: 10 }, { startSeconds: 30, endSeconds: 100 }
		] })]);
		const before = composition([asset('a')], [source]);
		const rate = NTSC_OUTPUT_FRAME_RATE;
		expect(() => splitClipAtFilmTime(before, source.id, us(9.99), rate, testIds())).toThrow(/one output frame/);
		expect(() => splitFilmAtFilmTime(before, source.id, us(10.01), [], rate, testIds())).toThrow(/one output frame/);
	});

	it('cuts one piece in two inside the film without changing film time', () => {
		const before = composition(
			[asset('a', { durationSeconds: 100 })],
			[
				film('film-a', [clip('clip-a', 'a')], {
					name: 'Long day',
					chapters: [
						{ id: 'ch-early', label: 'Morning', clipId: 'clip-a', atSeconds: 10 },
						{ id: 'ch-late', label: 'Evening', clipId: 'clip-a', atSeconds: 70 }
					]
				})
			]
		);

		const { composition: after } = splitClipAtFilmTime(
			before,
			'film-a' as never,
			us(50),
			NTSC_OUTPUT_FRAME_RATE,
			testIds('cut')
		);

		const [left, right] = after.films[0]!.clips;
		assert.ok(left && right);
		expect(after.films).toHaveLength(1);
		expect(after.films[0]!.clips).toHaveLength(2);
		// The cut only adds a boundary: the disc still plays the same footage.
		expect(filmAuthoredDurationUs(after.films[0]!)).toBe(us(100));
		expect(left.segments).toEqual([
			expect.objectContaining({ sourceStartUs: us(0), sourceEndUs: us(50) })
		]);
		expect(right.segments).toEqual([
			expect.objectContaining({ sourceStartUs: us(50), sourceEndUs: us(100) })
		]);
		// Each chapter follows its own footage into the half that still holds it.
		expect(
			after.films[0]!.chapters.map((chapter) => [chapter.label, chapter.anchor.clipId])
		).toEqual([
			['Morning', left.id],
			['Evening', right.id]
		]);
	});

	it('keeps both halves of a cut piece playing their subtitle source', () => {
		const original = asset('a', { durationSeconds: 100 });
		const before = composition(
			[
				{
					...original,
					subtitleAssets: [
						{
							id: 'sub-a' as SubtitleAssetId,
							mediaAssetId: original.id,
							language: 'eng',
							codec: 'srt',
							provenance: { kind: 'external' as const, sourcePath: '/tmp/a.srt' },
							preparationState: 'ready' as const,
							filePath: '/tmp/a.srt'
						}
					]
				}
			],
			[
				film('film-a', [clip('clip-a', 'a')], {
					subtitleStreams: [subtitleStream('stream-a', 'clip-a', 'sub-a')]
				})
			]
		);

		const { composition: after } = splitClipAtFilmTime(
			before,
			'film-a' as never,
			us(40),
			NTSC_OUTPUT_FRAME_RATE,
			testIds('cut')
		);

		expect(
			after.films[0]!.subtitleStreams[0]!.contributions.map(
				(contribution) => contribution.clipId
			)
		).toEqual(after.films[0]!.clips.map((piece) => piece.id));
	});

	it('refuses to cut a piece at a boundary that is already a cut', () => {
		const before = twoFilms();
		expect(() =>
			splitClipAtFilmTime(before, 'film-a' as never, us(0), NTSC_OUTPUT_FRAME_RATE, testIds())
		).toThrow(CompositionEditError);
		expect(() =>
			splitClipAtFilmTime(before, 'film-a' as never, us(100), NTSC_OUTPUT_FRAME_RATE, testIds())
		).toThrow(CompositionEditError);
	});

	it('refuses to split at the very start or end of a film', () => {
		const before = twoFilms();
		expect(() =>
			splitFilmAtFilmTime(before, 'film-a' as never, us(0), [], NTSC_OUTPUT_FRAME_RATE, testIds())
		).toThrow(CompositionEditError);
		expect(() =>
			splitFilmAtFilmTime(before, 'film-a' as never, us(100), [], NTSC_OUTPUT_FRAME_RATE, testIds())
		).toThrow(CompositionEditError);
	});

	/*
	 * The poster anchor is the canonical record of a deliberate frame choice, and
	 * the only thing that makes a `film_poster` menu source saveable. A rendered
	 * thumbnail is a separate artifact and implies nothing about it.
	 */
	describe('poster frames', () => {
		it('records the exact chosen frame on a film that had none', () => {
			const before = twoFilms();
			expect(filmHasActivePoster(before.films[0]!)).toBe(false);

			const after = setFilmPoster(before, 'film-a' as never, {
				clipId: 'clip-a' as ClipId,
				sourceTimeUs: us(38)
			});

			expect(after.composition.films[0]!.posterAnchor).toEqual({
				clipId: 'clip-a',
				sourceTimeUs: us(38)
			});
			expect(filmHasActivePoster(after.composition.films[0]!)).toBe(true);
			// Only the chosen film moves.
			expect(after.composition.films[1]!.posterAnchor).toBeNull();
		});

		it('clears a poster when asked', () => {
			const chosen = setFilmPoster(twoFilms(), 'film-a' as never, {
				clipId: 'clip-a' as ClipId,
				sourceTimeUs: us(38)
			}).composition;

			const cleared = setFilmPoster(chosen, 'film-a' as never, null).composition;
			expect(cleared.films[0]!.posterAnchor).toBeNull();
			expect(filmHasActivePoster(cleared.films[0]!)).toBe(false);
		});

		/*
		 * Refused rather than written, because normalization would otherwise snap
		 * it to some other retained frame — answering a deliberate choice with a
		 * different picture and no word about it.
		 */
		it('refuses a frame in footage that was cut away', () => {
			const trimmed = trimClipHeadTo(
				twoFilms(),
				'film-a' as never,
				'clip-a' as ClipId,
				us(30),
				testIds()
			).composition;

			const after = setFilmPoster(trimmed, 'film-a' as never, {
				clipId: 'clip-a' as ClipId,
				sourceTimeUs: us(10)
			});

			expect(after.composition).toBe(trimmed);
			expect(after.composition.films[0]!.posterAnchor).toBeNull();
		});

		it('accepts a frame that survived the same trim', () => {
			const trimmed = trimClipHeadTo(
				twoFilms(),
				'film-a' as never,
				'clip-a' as ClipId,
				us(30),
				testIds()
			).composition;

			const after = setFilmPoster(trimmed, 'film-a' as never, {
				clipId: 'clip-a' as ClipId,
				sourceTimeUs: us(50)
			});

			expect(filmHasActivePoster(after.composition.films[0]!)).toBe(true);
		});

		it('refuses a clip that belongs to another film', () => {
			const before = twoFilms();
			const after = setFilmPoster(before, 'film-a' as never, {
				clipId: 'clip-b' as ClipId,
				sourceTimeUs: us(10)
			});
			expect(after.composition).toBe(before);
		});
	});
});
