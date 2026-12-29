import { describe, expect, it } from 'vitest';
import { microseconds } from '$lib/types/filmComposition.types';
import type {
	Clip,
	Film,
	FilmChapter,
	MediaAsset,
	RetainedSegment,
	SubtitleAsset
} from '$lib/types/filmComposition.types';
import type { WorkspaceFilm } from '$lib/types/workspaceComposition.types';
import {
	FilmTimelineInvariantError,
	MAX_RETAINED_SEGMENTS_PER_FILM,
	NTSC_OUTPUT_FRAME_RATE,
	PAL_OUTPUT_FRAME_RATE,
	chapterId,
	clipAuthoredDurationUs,
	clipId,
	compileFilmTimeline,
	filmAuthoredDurationUs,
	filmHasActivePoster,
	filmId,
	filmSubtitleStreamId,
	mediaAssetId,
	microsecondsToSeconds,
	minimumOutputFrameDurationUs,
	projectChapter,
	projectClipToSource,
	projectFilmToSource,
	projectSourceToFilm,
	removeSourceRangeFromClip,
	removedSourceRanges,
	restoreSourceRangeToClip,
	secondsToMicroseconds,
	segmentId,
	subtitleAssetId,
	trimClipHead,
	trimClipTail,
	validateFilmTimeline
} from './filmTimeline';

const us = microseconds;

function segment(id: string, start: number, end: number): RetainedSegment {
	return { id: segmentId(id), sourceStartUs: us(start), sourceEndUs: us(end) };
}

function clip(
	id: string,
	assetId: string,
	segments: readonly RetainedSegment[]
): Clip {
	return {
		id: clipId(id),
		mediaAssetId: mediaAssetId(assetId),
		selectedAudioStreamIndex: 0,
		segments
	};
}

function subtitleAsset(id: string, assetId: string): SubtitleAsset {
	return {
		id: subtitleAssetId(id),
		mediaAssetId: mediaAssetId(assetId),
		language: 'eng',
		codec: 'srt',
		provenance: { kind: 'external', sourcePath: `/${id}.srt` }
	};
}

function asset(
	id: string,
	duration: number,
	subtitleAssets: readonly SubtitleAsset[] = []
): MediaAsset {
	return {
		id: mediaAssetId(id),
		linkedPath: `/${id}.mov`,
		fingerprint: `fingerprint-${id}`,
		sourceDurationUs: us(duration),
		containerStartUs: us(0),
		availability: 'available',
		subtitleAssets
	};
}

function chapter(id: string, clipName: string, sourceTime: number): FilmChapter {
	return {
		id: chapterId(id),
		label: id,
		kind: 'manual',
		anchor: { clipId: clipId(clipName), sourceTimeUs: us(sourceTime) }
	};
}

function film(overrides: Partial<Film> = {}): Film {
	return {
		id: filmId('film-1'),
		name: 'Family film',
		discOrder: 0,
		clips: [clip('clip-a', 'asset-a', [segment('segment-a', 0, 10_000_000)])],
		chapters: [],
		subtitleStreams: [],
		posterAnchor: null,
		startChapterLabelOverride: null,
		...overrides
	};
}

describe('integer microsecond helpers', () => {
	it('rounds seconds exactly once at the UI boundary', () => {
		expect(secondsToMicroseconds(1.2345674)).toBe(1_234_567);
		expect(secondsToMicroseconds(1.2345676)).toBe(1_234_568);
		expect(microsecondsToSeconds(us(1_250_000))).toBe(1.25);
	});

	it('rejects fractional, non-finite, unsafe, and empty identity inputs', () => {
		expect(() => microseconds(1.5)).toThrow('safe integer');
		expect(() => microseconds(Number.MAX_SAFE_INTEGER + 1)).toThrow('safe integer');
		expect(() => secondsToMicroseconds(Number.POSITIVE_INFINITY)).toThrow('finite');
		expect(() => clipId('   ')).toThrow('cannot be empty');
	});

	it('matches rational DVD output frame floors without floating-point drift', () => {
		expect(minimumOutputFrameDurationUs(NTSC_OUTPUT_FRAME_RATE)).toBe(33_367);
		expect(minimumOutputFrameDurationUs(PAL_OUTPUT_FRAME_RATE)).toBe(40_000);
		expect(() => minimumOutputFrameDurationUs({ numerator: 0, denominator: 1 })).toThrow(
			'positive safe integers'
		);
	});
});

describe('film timeline compilation and projection', () => {
	const assets = [asset('asset-a', 20_000_000), asset('asset-b', 20_000_000)];
	const composedFilm = film({
		clips: [
			clip('clip-a', 'asset-a', [
				segment('segment-a1', 1_000_000, 4_000_000),
				segment('segment-a2', 8_000_000, 10_000_000)
			]),
			clip('clip-b', 'asset-b', [segment('segment-b1', 2_000_000, 6_000_000)])
		]
	});

	it('derives clip and film durations without storing mutable totals', () => {
		expect(clipAuthoredDurationUs(composedFilm.clips[0]!)).toBe(5_000_000);
		expect(filmAuthoredDurationUs(composedFilm)).toBe(9_000_000);
	});

	it('compiles monotonic clip and film spans across cuts and assets', () => {
		const timeline = compileFilmTimeline(composedFilm, assets, NTSC_OUTPUT_FRAME_RATE);
		expect(timeline.authoredDurationUs).toBe(9_000_000);
		expect(timeline.spans).toEqual([
			expect.objectContaining({
				segmentId: segmentId('segment-a1'),
				clipStartUs: 0,
				clipEndUs: 3_000_000,
				filmStartUs: 0,
				filmEndUs: 3_000_000
			}),
			expect.objectContaining({
				segmentId: segmentId('segment-a2'),
				clipStartUs: 3_000_000,
				clipEndUs: 5_000_000,
				filmStartUs: 3_000_000,
				filmEndUs: 5_000_000
			}),
			expect.objectContaining({
				segmentId: segmentId('segment-b1'),
				clipStartUs: 0,
				clipEndUs: 4_000_000,
				filmStartUs: 5_000_000,
				filmEndUs: 9_000_000
			})
		]);
	});

	it('maps retained source positions both ways and leaves cuts undefined', () => {
		const timeline = compileFilmTimeline(composedFilm, assets, NTSC_OUTPUT_FRAME_RATE);
		expect(projectSourceToFilm(timeline, clipId('clip-a'), us(2_000_000))).toEqual(
			expect.objectContaining({ filmTimeUs: 1_000_000, clipTimeUs: 1_000_000 })
		);
		expect(projectSourceToFilm(timeline, clipId('clip-a'), us(6_000_000))).toBeNull();
		expect(projectSourceToFilm(timeline, clipId('clip-a'), us(8_000_000))).toEqual(
			expect.objectContaining({ filmTimeUs: 3_000_000, clipTimeUs: 3_000_000 })
		);
		expect(projectFilmToSource(timeline, us(5_500_000))).toEqual(
			expect.objectContaining({
				clipId: clipId('clip-b'),
				sourceTimeUs: 2_500_000,
				clipTimeUs: 500_000
			})
		);
		expect(projectFilmToSource(timeline, timeline.authoredDurationUs)).toBeNull();
		expect(projectFilmToSource(timeline, us(-1))).toBeNull();
		expect(projectClipToSource(timeline, clipId('clip-a'), us(3_500_000))).toEqual(
			expect.objectContaining({ sourceTimeUs: 8_500_000, filmTimeUs: 3_500_000 })
		);
		expect(projectClipToSource(timeline, clipId('clip-a'), us(5_000_000))).toBeNull();
	});

	it('keeps repeated placements of one source distinct by clip identity', () => {
		const repeated = film({
			clips: [
				clip('first-use', 'asset-a', [segment('first-use-segment', 0, 2_000_000)]),
				clip('second-use', 'asset-a', [segment('second-use-segment', 0, 2_000_000)])
			]
		});
		const timeline = compileFilmTimeline(repeated, assets, NTSC_OUTPUT_FRAME_RATE);
		expect(projectSourceToFilm(timeline, clipId('first-use'), us(500_000))?.filmTimeUs).toBe(500_000);
		expect(projectSourceToFilm(timeline, clipId('second-use'), us(500_000))?.filmTimeUs).toBe(2_500_000);
	});

});

describe('chapter projection and parking', () => {
	const assets = [asset('asset-a', 12_000_000)];
	const edited = film({
		clips: [
			clip('clip-a', 'asset-a', [
				segment('left', 0, 4_000_000),
				segment('right', 7_000_000, 10_000_000)
			])
		]
	});
	const timeline = compileFilmTimeline(edited, assets, NTSC_OUTPUT_FRAME_RATE);

	it('projects active chapters using authored film time', () => {
		expect(projectChapter(timeline, chapter('chapter-active', 'clip-a', 8_000_000))).toEqual(
			expect.objectContaining({ status: 'active', filmTimeUs: 5_000_000 })
		);
	});

	it('parks a chapter in removed footage and offers a deterministic nearest target', () => {
		const projection = projectChapter(timeline, chapter('chapter-cut', 'clip-a', 6_000_000));
		expect(projection).toEqual(
			expect.objectContaining({
				status: 'parked',
				reason: 'removed_section',
				nearestRetainedTarget: {
					anchor: { clipId: clipId('clip-a'), sourceTimeUs: 7_000_000 },
					filmTimeUs: 4_000_000
				}
			})
		);
	});

	it('brackets cuts within a clip and resolves equidistant edges toward the earlier frame', () => {
		const pieces = [
			segment('a', 100_000, 200_000),
			segment('b', 300_001, 400_001),
			segment('c', 400_001, 500_001)
		];
		const compiled = compileFilmTimeline(film({
			clips: [clip('intro', 'asset-a', [segment('intro', 0, 1_000_000)]), clip('cut', 'asset-a', pieces)]
		}), assets, NTSC_OUTPUT_FRAME_RATE);
		for (const [at, target, filmTime] of [
			[0, 100_000, 1_000_000],
			[200_000, 199_999, 1_099_999],
			[250_000, 199_999, 1_099_999],
			[250_001, 300_001, 1_100_000],
			[500_001, 500_000, 1_299_999]
		] as const) {
			expect(projectChapter(compiled, chapter('ch', 'cut', at))).toMatchObject({
				status: 'parked',
				nearestRetainedTarget: {
					anchor: { clipId: clipId('cut'), sourceTimeUs: target },
					filmTimeUs: filmTime
				}
			});
		}
		for (const at of [100_000, 199_999, 300_001, 400_000, 400_001, 500_000]) {
			const point = projectSourceToFilm(compiled, clipId('cut'), us(at))!;
			expect(projectChapter(compiled, chapter('ch', 'cut', at))).toMatchObject({
				status: 'active', filmTimeUs: point.filmTimeUs, clipTimeUs: point.clipTimeUs
			});
		}
	});

	it('distinguishes invalid source anchors and stale missing clips', () => {
		expect(projectChapter(timeline, chapter('trimmed-tail', 'clip-a', 11_000_000))).toEqual(
			expect.objectContaining({ status: 'parked', reason: 'removed_section' })
		);
		expect(projectChapter(timeline, chapter('after-source', 'clip-a', 12_000_000))).toEqual(
			expect.objectContaining({ status: 'parked', reason: 'invalid_source_time' })
		);
		expect(projectChapter(timeline, chapter('missing', 'not-in-film', 1_000_000))).toEqual({
			status: 'parked',
			chapter: chapter('missing', 'not-in-film', 1_000_000),
			reason: 'missing_clip',
			nearestRetainedTarget: null
		});
	});
});

describe('non-destructive clip edits', () => {
	const original = clip('clip-a', 'asset-a', [segment('whole', 0, 10_000_000)]);

	it('splits an interior removal while preserving the left segment identity', () => {
		const result = removeSourceRangeFromClip(
			original,
			{ startUs: us(3_000_000), endUs: us(6_000_000) },
			segmentId('right')
		);
		expect(result).toEqual({
			status: 'updated',
			removedDurationUs: 3_000_000,
			clip: {
				...original,
				segments: [segment('whole', 0, 3_000_000), segment('right', 6_000_000, 10_000_000)]
			}
		});
		expect(original.segments).toEqual([segment('whole', 0, 10_000_000)]);
	});

	it('reports rather than persists an edit that empties the clip', () => {
		expect(
			removeSourceRangeFromClip(
				original,
				{ startUs: us(0), endUs: us(10_000_000) },
				segmentId('unused')
			)
		).toEqual({
			status: 'would_remove_clip',
			clipId: clipId('clip-a'),
			removedDurationUs: 10_000_000
		});
	});

	it('trims heads and tails, with zero/full-source edits remaining no-ops', () => {
		const head = trimClipHead(original, us(2_000_000), segmentId('unused'));
		expect(head.status === 'updated' ? head.clip.segments : []).toEqual([
			segment('whole', 2_000_000, 10_000_000)
		]);
		const tail = trimClipTail(original, us(8_000_000), us(10_000_000), segmentId('unused'));
		expect(tail.status === 'updated' ? tail.clip.segments : []).toEqual([
			segment('whole', 0, 8_000_000)
		]);
		expect(trimClipHead(original, us(0), segmentId('unused'))).toEqual({
			status: 'updated', clip: original, removedDurationUs: 0
		});
		expect(trimClipTail(original, us(10_000_000), us(10_000_000), segmentId('unused'))).toEqual({
			status: 'updated', clip: original, removedDurationUs: 0
		});
		expect(() => trimClipTail(original, us(11_000_000), us(10_000_000), segmentId('unused'))).toThrow('within the source');
	});

	it('restores isolated footage and merges touching retained ranges deterministically', () => {
		const cut = clip('clip-a', 'asset-a', [
			segment('left', 0, 3_000_000),
			segment('right', 7_000_000, 10_000_000)
		]);
		expect(
			restoreSourceRangeToClip(
				cut,
				{ startUs: us(4_000_000), endUs: us(5_000_000) },
				us(10_000_000),
				segmentId('restored')
			).segments
		).toEqual([
			segment('left', 0, 3_000_000),
			segment('restored', 4_000_000, 5_000_000),
			segment('right', 7_000_000, 10_000_000)
		]);
		expect(
			restoreSourceRangeToClip(
				cut,
				{ startUs: us(3_000_000), endUs: us(7_000_000) },
				us(10_000_000),
				segmentId('restored')
			).segments
		).toEqual([segment('left', 0, 10_000_000)]);
	});

	it('derives removed ranges', () => {
		const edited = clip('clip-a', 'asset-a', [
			segment('first', 1_000_000, 3_000_000),
			segment('second', 5_000_000, 8_000_000)
		]);
		expect(removedSourceRanges(edited, us(10_000_000))).toEqual([
			{ startUs: 0, endUs: 1_000_000 },
			{ startUs: 3_000_000, endUs: 5_000_000 },
			{ startUs: 8_000_000, endUs: 10_000_000 }
		]);
	});
});

/*
 * This predicate is the frontend mirror of the native `films_with_active_posters`
 * set, which is the sole condition under which a `film_poster` menu media source
 * can be saved. Every case here is one the native validator agrees with, so a
 * drift between the two shows up as a failure rather than as a rejected save.
 */
describe('active poster frames', () => {
	it('reports no poster when none was ever chosen', () => {
		expect(filmHasActivePoster(film())).toBe(false);
	});

	it('reports a poster anchored inside retained footage', () => {
		const anchored = film({
			posterAnchor: { clipId: clipId('clip-a'), sourceTimeUs: us(4_000_000) }
		});
		expect(filmHasActivePoster(anchored)).toBe(true);
	});

	// The start of a segment is inside it; the end belongs to what follows.
	it('treats the retained range as half-open', () => {
		const atStart = film({
			posterAnchor: { clipId: clipId('clip-a'), sourceTimeUs: us(0) }
		});
		const atEnd = film({
			posterAnchor: { clipId: clipId('clip-a'), sourceTimeUs: us(10_000_000) }
		});
		expect(filmHasActivePoster(atStart)).toBe(true);
		expect(filmHasActivePoster(atEnd)).toBe(false);
	});

	/*
	 * The case a trim creates: the anchor survives, the footage it pointed at
	 * does not. The frame no longer exists on the disc, so the poster is gone
	 * even though the film still carries an anchor.
	 */
	it('reports no poster when a cut removed the anchored frame', () => {
		const trimmed = film({
			clips: [
				clip('clip-a', 'asset-a', [
					segment('head', 0, 3_000_000),
					segment('tail', 7_000_000, 10_000_000)
				])
			],
			posterAnchor: { clipId: clipId('clip-a'), sourceTimeUs: us(5_000_000) }
		});
		expect(filmHasActivePoster(trimmed)).toBe(false);
		expect(
			validateFilmTimeline(trimmed, [asset('asset-a', 10_000_000)], NTSC_OUTPUT_FRAME_RATE).map(
				(violation) => violation.code
			)
		).toContain('invalid_poster_anchor');
	});

	it('finds a poster in a later retained segment', () => {
		const split = film({
			clips: [
				clip('clip-a', 'asset-a', [
					segment('head', 0, 3_000_000),
					segment('tail', 7_000_000, 10_000_000)
				])
			],
			posterAnchor: { clipId: clipId('clip-a'), sourceTimeUs: us(8_000_000) }
		});
		expect(filmHasActivePoster(split)).toBe(true);
	});

	/*
	 * The distinction the QA repro turned on. A rendered thumbnail is produced by
	 * a background job from whatever frame it could reach; it is not a chosen
	 * poster, and treating it as one offers a poster the disc cannot author.
	 * The inverse holds too: a chosen poster is valid before an image exists.
	 */
	it('does not confuse a rendered thumbnail with a chosen poster frame', () => {
		const rendered: WorkspaceFilm = {
			...film(),
			thumbnailPath: '/thumbnails/film-1.jpg'
		};
		expect(filmHasActivePoster(rendered)).toBe(false);

		const chosenButNotYetRendered: WorkspaceFilm = {
			...film({ posterAnchor: { clipId: clipId('clip-a'), sourceTimeUs: us(2_000_000) } }),
			thumbnailPath: null
		};
		expect(filmHasActivePoster(chosenButNotYetRendered)).toBe(true);
	});

	it('reports no poster when the anchored clip is not in this film', () => {
		const orphaned = film({
			posterAnchor: { clipId: clipId('clip-elsewhere'), sourceTimeUs: us(1_000_000) }
		});
		expect(filmHasActivePoster(orphaned)).toBe(false);
	});

	it('reports no poster for a film with no clips at all', () => {
		expect(
			filmHasActivePoster(
				film({
					clips: [],
					posterAnchor: { clipId: clipId('clip-a'), sourceTimeUs: us(0) }
				})
			)
		).toBe(false);
	});

	// A non-integer or non-finite time cannot name a frame in an original.
	it('reports no poster for an unrepresentable anchor time', () => {
		for (const sourceTimeUs of [Number.NaN, Number.POSITIVE_INFINITY, 1.5, -1]) {
			const broken = film({
				posterAnchor: {
					clipId: clipId('clip-a'),
					sourceTimeUs: sourceTimeUs as ReturnType<typeof microseconds>
				}
			});
			expect(filmHasActivePoster(broken)).toBe(false);
		}
	});
});

describe('composition invariants', () => {
	it('accepts a valid film with source-owned subtitle contributions', () => {
		const subtitles = subtitleAsset('subtitle-a', 'asset-a');
		const valid = film({
			subtitleStreams: [
				{
					id: filmSubtitleStreamId('english'),
					name: 'English',
					dvdLanguage: 'eng',
					role: 'subtitles',
					isEnabled: true,
					isDefault: true,
					contributions: [
						{ clipId: clipId('clip-a'), subtitleAssetId: subtitleAssetId('subtitle-a') }
					]
				}
			]
		});
		expect(
			validateFilmTimeline(
				valid,
				[asset('asset-a', 10_000_000, [subtitles])],
				NTSC_OUTPUT_FRAME_RATE
			)
		).toEqual([]);
	});

	it('reports structural, timing, ownership, and selection violations together', () => {
		const wrongSubtitle = subtitleAsset('subtitle-b', 'asset-b');
		const invalid = film({
			discOrder: -1,
			clips: [
				clip('duplicate', 'asset-a', [segment('same-segment', 4_000_000, 6_000_000)]),
				clip('duplicate', 'asset-a', [
					segment('same-segment', 7_000_000, 8_000_000),
					segment('overlap', 6_000_000, 9_000_000)
				])
			],
			chapters: [chapter('orphan', 'missing', 1_000_000)],
			subtitleStreams: [
				{
					id: filmSubtitleStreamId('first'), name: 'First', dvdLanguage: 'eng', role: 'subtitles', isEnabled: true, isDefault: true,
					contributions: [{ clipId: clipId('duplicate'), subtitleAssetId: subtitleAssetId('subtitle-b') }]
				},
				{
					id: filmSubtitleStreamId('second'), name: 'Second', dvdLanguage: 'spa', role: 'subtitles', isEnabled: true, isDefault: true,
					contributions: []
				}
			]
		});
		const codes = validateFilmTimeline(
			invalid,
			[asset('asset-a', 8_000_000), asset('asset-b', 8_000_000, [wrongSubtitle])],
			NTSC_OUTPUT_FRAME_RATE
		).map((item) => item.code);
		expect(codes).toEqual(expect.arrayContaining([
			'invalid_disc_order',
			'duplicate_clip_id',
			'duplicate_segment_id',
			'segment_outside_source',
			'segments_not_ordered',
			'missing_chapter_clip',
			'multiple_default_subtitle_streams',
			'subtitle_contribution_owner_mismatch'
		]));
	});

	it('throws one typed aggregate error rather than compiling an invalid graph', () => {
		const invalid = film({ clips: [] });
		expect(() =>
			compileFilmTimeline(invalid, [asset('asset-a', 10_000_000)], NTSC_OUTPUT_FRAME_RATE)
		).toThrow(FilmTimelineInvariantError);
		try {
			compileFilmTimeline(invalid, [asset('asset-a', 10_000_000)], NTSC_OUTPUT_FRAME_RATE);
		} catch (error: unknown) {
			expect(error).toBeInstanceOf(FilmTimelineInvariantError);
			if (error instanceof FilmTimelineInvariantError) {
				expect(error.issues.map((item) => item.code)).toContain('empty_film');
			}
		}
	});

	it('enforces the exact NTSC frame floor and shared retained-segment ceiling', () => {
		const tooShort = film({
			clips: [clip('clip-a', 'asset-a', [segment('short', 0, 33_366)])]
		});
		expect(
			validateFilmTimeline(tooShort, [asset('asset-a', 10_000_000)], NTSC_OUTPUT_FRAME_RATE)
				.map((item) => item.code)
		).toContain('segment_too_short');
		const exactFrame = film({
			clips: [clip('clip-a', 'asset-a', [segment('one-frame', 0, 33_367)])]
		});
		expect(
			validateFilmTimeline(exactFrame, [asset('asset-a', 10_000_000)], NTSC_OUTPUT_FRAME_RATE)
		).toEqual([]);
		const thirtyFiveMilliseconds = film({
			clips: [clip('clip-a', 'asset-a', [segment('format-sensitive', 0, 35_000)])]
		});
		expect(
			validateFilmTimeline(
				thirtyFiveMilliseconds,
				[asset('asset-a', 10_000_000)],
				NTSC_OUTPUT_FRAME_RATE
			)
		).toEqual([]);
		expect(
			validateFilmTimeline(
				thirtyFiveMilliseconds,
				[asset('asset-a', 10_000_000)],
				PAL_OUTPUT_FRAME_RATE
			).map((item) => item.code)
		).toContain('segment_too_short');

		const excessive = film({
			clips: [
				clip(
					'clip-a',
					'asset-a',
					Array.from({ length: MAX_RETAINED_SEGMENTS_PER_FILM + 1 }, (_, index) =>
						segment(`segment-${index}`, index * 40_001, index * 40_001 + 40_000)
					)
				)
			]
		});
		expect(
			validateFilmTimeline(
				excessive,
				[asset('asset-a', (MAX_RETAINED_SEGMENTS_PER_FILM + 1) * 40_001)],
				NTSC_OUTPUT_FRAME_RATE
			).map((item) => item.code)
		).toContain('too_many_retained_segments');
	});
});
