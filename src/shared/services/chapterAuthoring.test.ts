import { describe, expect, it } from 'vitest';
import { asset, clip, film, us } from '$lib/test/compositionFixture';
import { chapterId, compileFilmTimeline, NTSC_OUTPUT_FRAME_RATE } from './filmTimeline';
import { replaceIntervalChapters, resolveChapterInsertion } from './chapterAuthoring';

describe('chapter authoring', () => {
	it('preserves an interior authored-film position as a source anchor', () => {
		const media = asset('asset-1');
		const authoredFilm = film('film-1', [clip('clip-1', 'asset-1')]);
		const target = resolveChapterInsertion(
			compileFilmTimeline(authoredFilm, [media], NTSC_OUTPUT_FRAME_RATE),
			us(25)
		);

		expect(target).toEqual({
			anchor: { clipId: 'clip-1', sourceTimeUs: us(25) },
			filmTimeUs: us(25),
			adjustedFromEnd: false
		});
	});

	it('clamps the exact film end to the final playable source moment', () => {
		const media = asset('asset-1');
		const authoredFilm = film('film-1', [
			clip('clip-1', 'asset-1', {
				segments: [
					{ startSeconds: 10, endSeconds: 30 },
					{ startSeconds: 50, endSeconds: 100 }
				]
			})
		]);
		const timeline = compileFilmTimeline(authoredFilm, [media], NTSC_OUTPUT_FRAME_RATE);
		const target = resolveChapterInsertion(timeline, timeline.authoredDurationUs);

		expect(target).not.toBeNull();
		expect(target?.filmTimeUs).toBe(timeline.authoredDurationUs - 1);
		expect(target?.anchor).toEqual({
			clipId: 'clip-1',
			sourceTimeUs: us(100) - 1
		});
		expect(target?.adjustedFromEnd).toBe(true);
	});
});

it('regenerates intervals without replacing clip joins, manual chapters or stable menu targets', () => {
	const { chapters } = film('film', [clip('clip', 'asset')], {
		chapters: [{ id: 'manual', clipId: 'clip', atSeconds: 1, label: 'Scene' }],
	});
	const anchor = chapters[0]!.anchor;
	const join = { ...chapters[0]!, id: chapterId('join'), kind: 'generated_join' as const,
		anchor: { ...anchor, sourceTimeUs: us(3) } };
	const anchors = [anchor, { ...anchor, sourceTimeUs: us(2) }, join.anchor];
	const generated = replaceIntervalChapters([...chapters, join], anchors, () => chapterId('interval'));
	expect(generated.map((chapter) => chapter.id)).toEqual(['manual', 'join', 'interval']);
	expect(replaceIntervalChapters(generated, anchors, () => chapterId('replacement'))).toEqual(generated);
	expect(replaceIntervalChapters(generated, [], () => chapterId('unused'))).toEqual([...chapters, join]);
});
