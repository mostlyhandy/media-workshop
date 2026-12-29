import { describe, expect, it } from 'vitest';
import { microseconds } from '$lib/types/filmComposition.types';
import type {
	Film,
	MediaAsset,
	OutputFrameRate,
	RetainedSegment
} from '$lib/types/filmComposition.types';
import fixtureDocument from './__fixtures__/composition-timeline-vectors.json';
import {
	NTSC_OUTPUT_FRAME_RATE,
	PAL_OUTPUT_FRAME_RATE,
	chapterId,
	clipId,
	compileFilmTimeline,
	filmId,
	mediaAssetId,
	minimumOutputFrameDurationUs,
	projectChapter,
	projectFilmToSource,
	projectSourceToFilm,
	segmentId,
	validateFilmTimeline
} from './filmTimeline';

const fixture = fixtureDocument;
type FixtureValidCase = typeof fixture.valid_cases[number];
type FixtureAsset = FixtureValidCase['assets'][number];
type FixtureSegment = FixtureValidCase['film']['clips'][number]['segments'][number];

function outputFrameRate(name: string): OutputFrameRate {
	if (name === 'ntsc') return NTSC_OUTPUT_FRAME_RATE;
	if (name === 'pal') return PAL_OUTPUT_FRAME_RATE;
	throw new Error(`Unknown fixture frame rate ${name}`);
}

function toAsset(value: FixtureAsset): MediaAsset {
	return {
		id: mediaAssetId(value.id),
		linkedPath: `/fixture/${value.id}.mov`,
		fingerprint: `fixture-${value.id}`,
		sourceDurationUs: microseconds(value.source_duration_us),
		containerStartUs: microseconds(0),
		availability: 'available',
		subtitleAssets: []
	};
}

function toSegment(value: FixtureSegment): RetainedSegment {
	return {
		id: segmentId(value.id),
		sourceStartUs: microseconds(value.source_start_us),
		sourceEndUs: microseconds(value.source_end_us)
	};
}

function toFilm(value: FixtureValidCase['film']): Film {
	return {
		id: filmId(value.id),
		name: value.id,
		discOrder: 0,
		clips: value.clips.map((clip) => ({
			id: clipId(clip.id),
			mediaAssetId: mediaAssetId(clip.media_asset_id),
			selectedAudioStreamIndex: null,
			segments: clip.segments.map(toSegment)
		})),
		chapters: [],
		subtitleStreams: [],
		posterAnchor: null,
		startChapterLabelOverride: null
	};
}

function expectedParkingReason(
	reason: string | undefined
): 'removed_section' | 'invalid_source_time' | 'missing_clip' {
	if (reason === 'removed_footage') return 'removed_section';
	if (reason === 'outside_source_duration') return 'invalid_source_time';
	if (reason === 'clip_not_in_film') return 'missing_clip';
	throw new Error(`Unknown fixture chapter reason ${reason}`);
}

describe('shared composition timeline golden vectors', () => {
	it('pins the fixture schema and rational frame floors', () => {
		expect(fixture.schema_version).toBe(1);
		for (const frameRate of fixture.frame_rates) {
			expect(
				minimumOutputFrameDurationUs({
					numerator: frameRate.numerator,
					denominator: frameRate.denominator
				})
			).toBe(frameRate.minimum_frame_duration_us);
		}
	});

	for (const vector of fixture.valid_cases) {
		it(`matches ${vector.name}`, () => {
			const timeline = compileFilmTimeline(
				toFilm(vector.film),
				vector.assets.map(toAsset),
				outputFrameRate(vector.frame_rate)
			);
			expect(timeline.authoredDurationUs).toBe(vector.expected_authored_duration_us);
			expect(
				timeline.spans.map((span) => ({
					segment_id: span.segmentId,
					clip_id: span.clipId,
					media_asset_id: span.mediaAssetId,
					source_start_us: span.sourceStartUs,
					source_end_us: span.sourceEndUs,
					clip_start_us: span.clipStartUs,
					clip_end_us: span.clipEndUs,
					film_start_us: span.filmStartUs,
					film_end_us: span.filmEndUs
				}))
			).toEqual(vector.expected_spans);

			for (const query of vector.source_queries) {
				const projected = projectSourceToFilm(
					timeline,
					clipId(query.clip_id),
					microseconds(query.source_time_us)
				);
				expect(
					projected
						? {
								segment_id: projected.segmentId,
								clip_time_us: projected.clipTimeUs,
								film_time_us: projected.filmTimeUs
							}
						: null
				).toEqual(query.expected);
			}

			for (const query of vector.film_queries) {
				const projected = projectFilmToSource(timeline, microseconds(query.film_time_us));
				expect(
					projected
						? {
								segment_id: projected.segmentId,
								clip_id: projected.clipId,
								source_time_us: projected.sourceTimeUs,
								clip_time_us: projected.clipTimeUs
							}
						: null
				).toEqual(query.expected);
			}

			for (const chapter of vector.chapters) {
				const projected = projectChapter(timeline, {
					id: chapterId(chapter.id),
					label: chapter.id,
					kind: 'manual',
					anchor: {
						clipId: clipId(chapter.clip_id),
						sourceTimeUs: microseconds(chapter.source_time_us)
					}
				});
				if (chapter.expected.state === 'active') {
					expect(projected).toEqual(
						expect.objectContaining({
							status: 'active',
							filmTimeUs: chapter.expected.film_time_us
						})
					);
				} else {
					expect(projected.status).toBe('parked');
					if (projected.status !== 'parked') continue;
					expect(projected.reason).toBe(expectedParkingReason(chapter.expected.reason));
					expect(
						projected.nearestRetainedTarget
							? {
									clip_id: projected.nearestRetainedTarget.anchor.clipId,
									source_time_us: projected.nearestRetainedTarget.anchor.sourceTimeUs,
									film_time_us: projected.nearestRetainedTarget.filmTimeUs
								}
							: null
					).toEqual(chapter.expected.nearest_retained_target);
				}
			}
		});
	}

	for (const vector of fixture.invalid_cases) {
		it(`rejects ${vector.name}`, () => {
			const frameRate = outputFrameRate(vector.frame_rate);
			const segments =
				vector.duration_us !== undefined
					? [
							{
								id: segmentId('invalid-short'),
								sourceStartUs: microseconds(0),
								sourceEndUs: microseconds(vector.duration_us)
							}
						]
					: Array.from({ length: vector.retained_segment_count }, (_, index) => ({
						id: segmentId(`invalid-limit-${index}`),
						sourceStartUs: microseconds(index * 40_001),
						sourceEndUs: microseconds(index * 40_001 + 40_000)
					}));
			const sourceDurationUs = microseconds(
				vector.duration_us !== undefined
					? vector.duration_us + 1
					: vector.retained_segment_count * 40_001
			);
			const invalidFilm: Film = {
				id: filmId(`film-${vector.name}`),
				name: vector.name,
				discOrder: 0,
				clips: [
					{
						id: clipId(`clip-${vector.name}`),
						mediaAssetId: mediaAssetId(`asset-${vector.name}`),
						selectedAudioStreamIndex: null,
						segments
					}
				],
				chapters: [],
				subtitleStreams: [],
				posterAnchor: null,
				startChapterLabelOverride: null
			};
			const invalidAsset = toAsset({
				id: `asset-${vector.name}`,
				source_duration_us: sourceDurationUs
			});
			expect(
				validateFilmTimeline(invalidFilm, [invalidAsset], frameRate).map(
					(issue) => issue.code
				)
			).toContain(vector.expected_error);
		});
	}
});
