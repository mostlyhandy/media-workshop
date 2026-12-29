import { describe, expect, it } from 'vitest';
import { asset, clip, composition, film, us } from '$lib/test/compositionFixture';
import { stepPlayhead, snapPlayhead } from './trimPlayback';
import { edgeTargetFor, planTrimEdge } from './trimEdgeDrag';
import { clipId, NTSC_OUTPUT_FRAME_RATE } from './filmTimeline';
import {
	blockAtFilmTime,
	buildTrimFilmView,
	editContainingSourceAnchor
} from './trimReadModel';

/** One 100s original with a head trim and an interior cut. */
function editedFilm() {
	return composition(
		[asset('asset-1', { name: 'Parade', durationSeconds: 100 })],
		[
			film(
				'film-1',
				[
					clip('clip-1', 'asset-1', {
						segments: [
							{ startSeconds: 10, endSeconds: 30 },
							{ startSeconds: 50, endSeconds: 100 }
						]
					})
				],
				{
					name: 'Parade',
					chapters: [
						{ id: 'chapter-active', label: 'Retained', clipId: 'clip-1', atSeconds: 60 },
						{ id: 'chapter-parked', label: 'Cut away', clipId: 'clip-1', atSeconds: 40 }
					]
				}
			)
		]
	);
}

describe('trim read model', () => {
	it('steps over interior cuts on the original frame grid without snapping into the gap', () => {
		const current = editedFilm();
		const view = buildTrimFilmView(current.films[0]!, current, NTSC_OUTPUT_FRAME_RATE);
		expect(stepPlayhead(view, us(19.96), 1)).toBe(us(20));
		expect(stepPlayhead(view, us(20), -1)).toBe(us(19.96));
		expect(snapPlayhead(view, us(19.999))).toBeLessThan(us(20));
		expect(stepPlayhead(view, us(0), -1)).toBe(0);
	});

	it('keeps split siblings out of each other’s restore list even after reordering', () => {
		const current = composition([asset('a'), asset('b')], [film('f', [
			clip('right', 'a', { segments: [{ startSeconds: 50, endSeconds: 100 }] }),
			clip('middle', 'b'),
			clip('left', 'a', { segments: [{ startSeconds: 0, endSeconds: 50 }] })
		])]);
		const view = buildTrimFilmView(current.films[0]!, current, NTSC_OUTPUT_FRAME_RATE);
		expect(view.edits).toEqual([]);
		expect(planTrimEdge(edgeTargetFor(view, view.blocks[0]!), 'head', us(0))).toEqual({ kind: 'none' });
		expect(stepPlayhead(view, us(50), -1)).toBe(us(49.96));
	});

	it('lists every removed range as a reversible edit with its film position', () => {
		const view = buildTrimFilmView(editedFilm().films[0]!, editedFilm(), NTSC_OUTPUT_FRAME_RATE);

		expect(view.authoredDurationUs).toBe(us(70));
		expect(view.edits.map((edit) => [edit.kind, edit.durationUs])).toEqual([
			['head_trim', us(10)],
			['interior_cut', us(20)]
		]);
		expect(view.edits[0]!.label).toBe('Trimmed start of Parade');
		expect(view.edits[1]!.label).toBe('Removed section in Parade');
		expect(view.edits[1]!.sourceRange).toEqual({ startUs: us(30), endUs: us(50) });
	});

	it('collapses an interior cut into one notch on the authored timeline', () => {
		const current = editedFilm();
		const view = buildTrimFilmView(current.films[0]!, current, NTSC_OUTPUT_FRAME_RATE);

		// The cut sits 20s into the authored film: the first retained span's length.
		expect(view.notches).toEqual([
			expect.objectContaining({
				clipId: 'clip-1',
				filmTimeUs: us(20),
				durationUs: us(20)
			})
		]);
	});

	it('keeps a chapter inside removed footage parked rather than deleting it', () => {
		const current = editedFilm();
		const view = buildTrimFilmView(current.films[0]!, current, NTSC_OUTPUT_FRAME_RATE);

		expect(view.chapters.map((chapter) => [chapter.label, chapter.filmTimeUs])).toEqual([
			['Retained', us(30)]
		]);
		expect(view.parkedChapters).toHaveLength(1);
		expect(view.parkedChapters[0]!).toMatchObject({
			status: 'parked',
			reason: 'removed_section'
		});
		expect(view.parkedChapters[0]!.chapter.label).toBe('Cut away');
	});

	it('offers a parked chapter the nearest retained boundary to move to', () => {
		const current = editedFilm();
		const [parked] = buildTrimFilmView(current.films[0]!, current, NTSC_OUTPUT_FRAME_RATE).parkedChapters;

		expect(parked?.status).toBe('parked');
		if (parked?.status !== 'parked') return;
		expect(parked.nearestRetainedTarget).not.toBeNull();
		expect(parked.nearestRetainedTarget?.anchor.clipId).toBe('clip-1');
	});

	it('resolves a parked chapter to the exact removed source range', () => {
		const current = editedFilm();
		const view = buildTrimFilmView(current.films[0]!, current, NTSC_OUTPUT_FRAME_RATE);

		expect(editContainingSourceAnchor(view, clipId('clip-1'), us(40))).toMatchObject({
			id: `clip-1:${us(30)}-${us(50)}`,
			kind: 'interior_cut',
			filmTimeUs: us(20)
		});
		expect(editContainingSourceAnchor(view, clipId('clip-1'), us(50))).toBeNull();
		expect(editContainingSourceAnchor(view, clipId('another-clip'), us(40))).toBeNull();
	});

	it('reports the authored range whose original is unavailable', () => {
		const missing = composition(
			[
				asset('asset-1', { name: 'Parade' }),
				asset('asset-2', { name: 'Picnic', availability: 'missing' })
			],
			[film('film-1', [clip('clip-1', 'asset-1'), clip('clip-2', 'asset-2')])]
		);
		const view = buildTrimFilmView(missing.films[0]!, missing, NTSC_OUTPUT_FRAME_RATE);

		expect(view.blocks.map((block) => block.isMissing)).toEqual([false, true]);
		expect(view.blocks[1]).toMatchObject({ filmStartUs: us(100), filmEndUs: us(200), isMissing: true });
	});

	it('resolves the clip a film time falls inside for the source-time readout', () => {
		const two = composition(
			[asset('asset-1'), asset('asset-2')],
			[film('film-1', [clip('clip-1', 'asset-1'), clip('clip-2', 'asset-2')])]
		);
		const view = buildTrimFilmView(two.films[0]!, two, NTSC_OUTPUT_FRAME_RATE);

		expect(blockAtFilmTime(view, us(50))?.clipId).toBe('clip-1');
		expect(blockAtFilmTime(view, us(150))?.clipId).toBe('clip-2');
		// The exact end belongs to the last clip rather than falling off the timeline.
		expect(blockAtFilmTime(view, us(200))?.clipId).toBe('clip-2');
	});

});
