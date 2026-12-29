import { describe, expect, it } from 'vitest';
import type { ClipId } from '$lib/types/filmComposition.types';
import { us } from '$lib/test/compositionFixture';
import { microseconds } from '$lib/types/filmComposition.types';
import { snapToFrame } from './trimTimelineGeometry';
import {
	MINIMUM_PIECE_US,
	type TrimEdgeTarget,
	edgeOperableRange,
	edgeSourceTimeForPointer,
	planTrimEdge,
	reorderTargetIndex,
	snapFilmTimeToSourceFrame
} from './trimEdgeDrag';

/** One whole original retained from 10s to 90s, free to grow across the file. */
const piece: TrimEdgeTarget = {
	clipId: 'clip-a' as ClipId,
	firstRetainedSourceUs: us(10),
	lastRetainedSourceUs: us(90),
	sourceDurationUs: us(100),
	retainedSpans: [{ startUs: us(10), endUs: us(90) }],
	growLimitStartUs: us(0),
	growLimitEndUs: us(100),
	frameRate: null
};

/** The same outer boundaries, but only 600 ms of it actually plays. */
const interiorCut: TrimEdgeTarget = {
	...piece,
	retainedSpans: [
		{ startUs: us(10), endUs: us(10.5) },
		{ startUs: us(89.9), endUs: us(90) }
	]
};

/** Almost everything before 50s is gone, so the tail cannot come near 10s. */
const tailHeavyCut: TrimEdgeTarget = {
	...piece,
	retainedSpans: [
		{ startUs: us(10), endUs: us(10.05) },
		{ startUs: us(50), endUs: us(90) }
	]
};

/** Interior cuts have already taken this piece under the minimum. */
const hairline: TrimEdgeTarget = {
	...piece,
	firstRetainedSourceUs: us(10),
	lastRetainedSourceUs: us(10.15),
	retainedSpans: [
		{ startUs: us(10), endUs: us(10.05) },
		{ startUs: us(10.1), endUs: us(10.15) }
	]
};

/** Both halves of one original cut in place at 30s: neither may reclaim the other. */
const cutLeft: TrimEdgeTarget = {
	...piece,
	clipId: 'clip-left' as ClipId,
	firstRetainedSourceUs: us(0),
	lastRetainedSourceUs: us(30),
	retainedSpans: [{ startUs: us(0), endUs: us(30) }],
	growLimitStartUs: us(0),
	growLimitEndUs: us(30)
};

const cutRight: TrimEdgeTarget = {
	...piece,
	clipId: 'clip-right' as ClipId,
	firstRetainedSourceUs: us(30),
	lastRetainedSourceUs: us(100),
	retainedSpans: [{ startUs: us(30), endUs: us(100) }],
	growLimitStartUs: us(30),
	growLimitEndUs: us(100)
};

/** 25 fps source: a 40 ms frame grid rooted at source time 0. */
const paced: TrimEdgeTarget = {
	...piece,
	firstRetainedSourceUs: us(1),
	retainedSpans: [{ startUs: us(1), endUs: us(90) }],
	frameRate: 25
};

/**
 * 24 fps: a 41666.67 µs grid that divides none of the limits evenly, so every
 * clamp here would land between frames if the bounds were not aligned first.
 */
const AWKWARD_RATE = 24;
const AWKWARD_FRAME_US = 1_000_000 / AWKWARD_RATE;

/** One retained second of a two second original, free to grow across the file. */
const awkward: TrimEdgeTarget = {
	clipId: 'clip-awkward' as ClipId,
	firstRetainedSourceUs: us(0),
	lastRetainedSourceUs: us(1),
	sourceDurationUs: us(2),
	retainedSpans: [{ startUs: us(0), endUs: us(1) }],
	growLimitStartUs: us(0),
	growLimitEndUs: us(2),
	frameRate: AWKWARD_RATE
};

/** 210 ms retained: its legal window for either edge is narrower than one frame. */
const sliver: TrimEdgeTarget = {
	...awkward,
	firstRetainedSourceUs: microseconds(10_000),
	lastRetainedSourceUs: microseconds(220_000),
	retainedSpans: [{ startUs: microseconds(10_000), endUs: microseconds(220_000) }],
	growLimitStartUs: microseconds(10_000),
	growLimitEndUs: microseconds(220_000)
};

/** A value the snapper leaves alone is, by definition, already on the grid. */
function expectOnFrameGrid(valueUs: number, target: TrimEdgeTarget): void {
	expect(snapToFrame(microseconds(valueUs), target.frameRate, target.sourceDurationUs)).toBe(
		valueUs
	);
}

function trimmedSourceTimeUs(plan: ReturnType<typeof planTrimEdge>): number {
	if (plan.kind !== 'trim') throw new Error(`expected a trim, got ${plan.kind}`);
	return plan.sourceTimeUs;
}

function restoredRange(plan: ReturnType<typeof planTrimEdge>): { startUs: number; endUs: number } {
	if (plan.kind !== 'restore') throw new Error(`expected a restore, got ${plan.kind}`);
	return plan.range;
}

describe('trim edge drag', () => {
	it('removes footage when an edge is dragged inward', () => {
		expect(planTrimEdge(piece, 'head', us(25))).toEqual({
			kind: 'trim',
			edge: 'head',
			clipId: 'clip-a',
			sourceTimeUs: us(25)
		});
		expect(planTrimEdge(piece, 'tail', us(70))).toEqual({
			kind: 'trim',
			edge: 'tail',
			clipId: 'clip-a',
			sourceTimeUs: us(70)
		});
	});

	it('gives footage back when the same edge is dragged outward', () => {
		expect(planTrimEdge(piece, 'head', us(4))).toEqual({
			kind: 'restore',
			clipId: 'clip-a',
			range: { startUs: us(4), endUs: us(10) }
		});
		expect(planTrimEdge(piece, 'tail', us(97))).toEqual({
			kind: 'restore',
			clipId: 'clip-a',
			range: { startUs: us(90), endUs: us(97) }
		});
	});

	it('never drags an edge past the original or through the other edge', () => {
		// Beyond the original file in either direction clamps to the file itself.
		expect(planTrimEdge(piece, 'head', us(-30))).toEqual({
			kind: 'restore',
			clipId: 'clip-a',
			range: { startUs: us(0), endUs: us(10) }
		});
		expect(planTrimEdge(piece, 'tail', us(400))).toEqual({
			kind: 'restore',
			clipId: 'clip-a',
			range: { startUs: us(90), endUs: us(100) }
		});
		// A piece always survives its own drag.
		expect(planTrimEdge(piece, 'head', us(95))).toEqual({
			kind: 'trim',
			edge: 'head',
			clipId: 'clip-a',
			sourceTimeUs: us(90) - MINIMUM_PIECE_US
		});
		expect(planTrimEdge(piece, 'tail', us(2))).toEqual({
			kind: 'trim',
			edge: 'tail',
			clipId: 'clip-a',
			sourceTimeUs: us(10) + MINIMUM_PIECE_US
		});
	});

	it('does nothing when the edge lands where it already was', () => {
		expect(planTrimEdge(piece, 'head', us(10))).toEqual({ kind: 'none' });
		expect(planTrimEdge(piece, 'tail', us(90))).toEqual({ kind: 'none' });
	});

	it('measures the minimum against retained footage, not the outer boundaries', () => {
		// 600 ms plays between 10s and 90s, so the head stops 200 ms before the
		// end of the retained footage rather than 200 ms before 90s.
		expect(planTrimEdge(interiorCut, 'head', us(50))).toEqual({
			kind: 'trim',
			edge: 'head',
			clipId: 'clip-a',
			sourceTimeUs: us(10.4)
		});
		// Only 50 ms plays before 50s, so the tail stops 150 ms into the second
		// span instead of 200 ms after the outer boundary at 10s.
		expect(planTrimEdge(tailHeavyCut, 'tail', us(20))).toEqual({
			kind: 'trim',
			edge: 'tail',
			clipId: 'clip-a',
			sourceTimeUs: us(50.15)
		});
		// Inward moves that keep enough retained footage still land exactly.
		expect(planTrimEdge(interiorCut, 'head', us(10.3))).toEqual({
			kind: 'trim',
			edge: 'head',
			clipId: 'clip-a',
			sourceTimeUs: us(10.3)
		});
		expect(planTrimEdge(tailHeavyCut, 'tail', us(60))).toEqual({
			kind: 'trim',
			edge: 'tail',
			clipId: 'clip-a',
			sourceTimeUs: us(60)
		});
	});

	it('lets a piece already under the minimum give footage back but not shrink', () => {
		// 100 ms of retained footage: no inward move is available at all.
		expect(planTrimEdge(hairline, 'head', us(10))).toEqual({ kind: 'none' });
		expect(planTrimEdge(hairline, 'head', us(12))).toEqual({ kind: 'none' });
		expect(planTrimEdge(hairline, 'tail', us(10.15))).toEqual({ kind: 'none' });
		// Growing outward is exactly what was asked for, not a clamped guess.
		expect(planTrimEdge(hairline, 'head', us(9.9))).toEqual({
			kind: 'restore',
			clipId: 'clip-a',
			range: { startUs: us(9.9), endUs: us(10) }
		});
		expect(planTrimEdge(hairline, 'tail', us(10.18))).toEqual({
			kind: 'restore',
			clipId: 'clip-a',
			range: { startUs: us(10.15), endUs: us(10.18) }
		});
	});

	it('never grows a piece into footage its cut neighbour already owns', () => {
		// The left half's removed tail is the right half's retained footage.
		expect(planTrimEdge(cutLeft, 'tail', us(45))).toEqual({ kind: 'none' });
		expect(planTrimEdge(cutRight, 'head', us(12))).toEqual({ kind: 'none' });
		// Only the gap a neighbour has since vacated is reclaimable.
		expect(planTrimEdge({ ...cutLeft, growLimitEndUs: us(40) }, 'tail', us(55))).toEqual({
			kind: 'restore',
			clipId: 'clip-left',
			range: { startUs: us(30), endUs: us(40) }
		});
		expect(planTrimEdge({ ...cutRight, growLimitStartUs: us(20) }, 'head', us(12))).toEqual({
			kind: 'restore',
			clipId: 'clip-right',
			range: { startUs: us(20), endUs: us(30) }
		});
		// Inward moves are untouched by the grow limits.
		expect(planTrimEdge(cutLeft, 'tail', us(25))).toEqual({
			kind: 'trim',
			edge: 'tail',
			clipId: 'clip-left',
			sourceTimeUs: us(25)
		});
	});

	it('snaps a requested edge onto the source frame grid', () => {
		expect(planTrimEdge(paced, 'head', microseconds(1_234_567))).toEqual({
			kind: 'trim',
			edge: 'head',
			clipId: 'clip-a',
			sourceTimeUs: microseconds(1_240_000)
		});
		expect(planTrimEdge(paced, 'tail', microseconds(1_234_567))).toEqual({
			kind: 'trim',
			edge: 'tail',
			clipId: 'clip-a',
			sourceTimeUs: microseconds(1_240_000)
		});
		// An unknown source rate leaves the request exactly where it landed.
		expect(planTrimEdge({ ...paced, frameRate: null }, 'head', microseconds(1_234_567))).toEqual({
			kind: 'trim',
			edge: 'head',
			clipId: 'clip-a',
			sourceTimeUs: microseconds(1_234_567)
		});
	});

	it('lands a clamped inward edge on a frame boundary, not on the raw limit', () => {
		// 24 fps retaining one second: the minimum-piece rule puts the raw head
		// limit at 800 ms, which is frame 19.2. The head stops at frame 19.
		const head = trimmedSourceTimeUs(planTrimEdge(awkward, 'head', us(1.5)));
		expect(head).toBe(Math.round(19 * AWKWARD_FRAME_US));
		expectOnFrameGrid(head, awkward);
		expect(awkward.lastRetainedSourceUs - head).toBeGreaterThanOrEqual(MINIMUM_PIECE_US);

		// The tail's raw limit is 200 ms, frame 4.8; frame 5 is the first legal one.
		const tail = trimmedSourceTimeUs(planTrimEdge(awkward, 'tail', us(0)));
		expect(tail).toBe(Math.round(5 * AWKWARD_FRAME_US));
		expectOnFrameGrid(tail, awkward);
		expect(tail - awkward.firstRetainedSourceUs).toBeGreaterThanOrEqual(MINIMUM_PIECE_US);
	});

	it('lands a clamped outward restore on a frame boundary too', () => {
		const hemmed: TrimEdgeTarget = {
			...awkward,
			firstRetainedSourceUs: us(0.5),
			retainedSpans: [{ startUs: us(0.5), endUs: us(1) }],
			growLimitStartUs: microseconds(100_000),
			growLimitEndUs: microseconds(1_900_000)
		};
		// The neighbour vacated 100 ms, frame 2.4, so frame 3 is the earliest
		// footage this head may reclaim.
		const restored = restoredRange(planTrimEdge(hemmed, 'head', us(-1)));
		expect(restored).toEqual({ startUs: Math.round(3 * AWKWARD_FRAME_US), endUs: us(0.5) });
		expectOnFrameGrid(restored.startUs, hemmed);

		// 1.9 s is frame 45.6, so the tail may only reach frame 45.
		const grown = restoredRange(planTrimEdge(hemmed, 'tail', us(2)));
		expect(grown).toEqual({ startUs: us(1), endUs: Math.round(45 * AWKWARD_FRAME_US) });
		expectOnFrameGrid(grown.endUs, hemmed);
	});

	it('keeps a piece too short to align inside its unaligned limits', () => {
		// The head's legal window is 10 ms wide, so aligning it crosses over; the
		// raw limits stand rather than an on-grid value outside them.
		const head = trimmedSourceTimeUs(planTrimEdge(sliver, 'head', us(1.5)));
		expect(head).toBe(20_000);
		expect(edgeOperableRange(sliver, 'head')).toEqual({ minUs: 10_000, maxUs: 20_000 });

		const tail = trimmedSourceTimeUs(planTrimEdge(sliver, 'tail', us(0)));
		expect(tail).toBe(210_000);
		expect(edgeOperableRange(sliver, 'tail')).toEqual({ minUs: 210_000, maxUs: 220_000 });
	});

	it('reports the range an edge can actually be moved through', () => {
		// A whole original with no neighbours: only the minimum-piece rule bites.
		expect(edgeOperableRange(piece, 'head')).toEqual({
			minUs: us(0),
			maxUs: us(90) - MINIMUM_PIECE_US
		});
		expect(edgeOperableRange(piece, 'tail')).toEqual({
			minUs: us(10) + MINIMUM_PIECE_US,
			maxUs: us(100)
		});
		// Hemmed in on one side by the half of the original its neighbour owns.
		expect(edgeOperableRange(cutLeft, 'tail')).toEqual({
			minUs: MINIMUM_PIECE_US,
			maxUs: us(30)
		});
		expect(edgeOperableRange(cutRight, 'head')).toEqual({
			minUs: us(30),
			maxUs: us(100) - MINIMUM_PIECE_US
		});
		// Already under the minimum: the range collapses to giving footage back.
		expect(edgeOperableRange(hairline, 'head')).toEqual({
			minUs: us(0),
			maxUs: hairline.firstRetainedSourceUs
		});
		expect(edgeOperableRange(hairline, 'tail')).toEqual({
			minUs: hairline.lastRetainedSourceUs,
			maxUs: us(100)
		});
		// What is advertised is exactly what `planTrimEdge` clamps into.
		expect(edgeOperableRange(awkward, 'head').maxUs).toBe(
			trimmedSourceTimeUs(planTrimEdge(awkward, 'head', us(1.5)))
		);
		expect(edgeOperableRange(awkward, 'tail').minUs).toBe(
			trimmedSourceTimeUs(planTrimEdge(awkward, 'tail', us(0)))
		);
	});

	it('keeps an off-grid edge inside its own operable range', () => {
		// A cut can land anywhere, so an edge already touching a neighbour need
		// not sit on the grid. Aligning the bound past it would trim it inward on
		// a request that asked for nothing.
		const touching: TrimEdgeTarget = {
			...piece,
			firstRetainedSourceUs: us(0),
			lastRetainedSourceUs: microseconds(1_010_000),
			retainedSpans: [{ startUs: us(0), endUs: microseconds(1_010_000) }],
			growLimitEndUs: microseconds(1_010_000),
			frameRate: 24
		};

		expect(planTrimEdge(touching, 'tail', microseconds(1_010_000))).toEqual({ kind: 'none' });
		expect(planTrimEdge(touching, 'tail', microseconds(1_050_000))).toEqual({ kind: 'none' });
		const range = edgeOperableRange(touching, 'tail');
		expect(range.maxUs).toBe(microseconds(1_010_000));
		expect(range.minUs).toBeLessThanOrEqual(touching.lastRetainedSourceUs);
		// Inward moves from an off-grid edge still land on the grid.
		expect(planTrimEdge(touching, 'tail', microseconds(900_000))).toEqual({
			kind: 'trim',
			edge: 'tail',
			clipId: 'clip-a',
			sourceTimeUs: snapToFrame(microseconds(900_000), 24, microseconds(1_010_000))
		});
	});

	it('stops an inward drag at the far source boundary even past a collapsed cut', () => {
		const head = edgeSourceTimeForPointer(interiorCut, 'head', us(3.7), us(3), us(3.6), null);
		const tail = edgeSourceTimeForPointer(interiorCut, 'tail', us(2.9), us(3), us(3.6), null);
		expect(head).toBe(us(90));
		expect(tail).toBe(us(10));
	});

	it('reads an inward pointer through the timeline and an outward one from the edge', () => {
		// Inside the piece the exact projection wins, so interior cuts stay honest.
		expect(edgeSourceTimeForPointer(piece, 'head', us(32), us(30), us(100), us(45))).toBe(us(45));
		// Six seconds before the piece starts is six seconds back into its head.
		expect(edgeSourceTimeForPointer(piece, 'head', us(24), us(30), us(100), null)).toBe(us(4));
		// Five seconds past the end is five seconds further into its tail.
		expect(edgeSourceTimeForPointer(piece, 'tail', us(105), us(30), us(100), null)).toBe(us(95));
		expect(edgeSourceTimeForPointer(piece, 'tail', us(80), us(30), us(100), us(60))).toBe(us(60));
	});

	it('resolves pointer times before the film start and past its end', () => {
		// Dragging a head left off the front of the film is signed film time.
		expect(edgeSourceTimeForPointer(piece, 'head', us(-3), us(5), us(85), null)).toBe(us(2));
		expect(edgeSourceTimeForPointer(piece, 'tail', us(140), us(5), us(85), null)).toBe(us(100));
		// The same pointer stops at the neighbour-aware limits.
		expect(
			edgeSourceTimeForPointer(
				{ ...piece, growLimitStartUs: us(6) },
				'head',
				us(-3),
				us(5),
				us(85),
				null
			)
		).toBe(us(6));
		expect(
			edgeSourceTimeForPointer(
				{ ...piece, growLimitEndUs: us(95) },
				'tail',
				us(140),
				us(5),
				us(85),
				null
			)
		).toBe(us(95));
	});

	it('snaps film time through the source frame under it', () => {
		// A piece can start anywhere on the film, so the correction is measured
		// in source time and carried back.
		expect(
			snapFilmTimeToSourceFrame(us(12), microseconds(5_030_000), 25, us(60))
		).toBe(microseconds(12_010_000));
		expect(
			snapFilmTimeToSourceFrame(us(12), microseconds(5_010_000), 25, us(60))
		).toBe(microseconds(11_990_000));
		// Off the retained timeline, or without a rate, the film time stands.
		expect(snapFilmTimeToSourceFrame(us(12), null, 25, us(60))).toBe(us(12));
		expect(snapFilmTimeToSourceFrame(us(12), microseconds(5_030_000), null, us(60))).toBe(us(12));
		// The result is still a film time.
		expect(snapFilmTimeToSourceFrame(us(60), microseconds(5_030_000), 25, us(60))).toBe(us(60));
	});

	it('keeps a snapped film time inside the piece it was projected from', () => {
		const bounds = { startUs: us(12), endUs: us(20) };
		// A shared boundary belongs to the later piece, so a −10 ms correction at
		// this piece's own start would resolve into the previous one.
		expect(snapFilmTimeToSourceFrame(us(12), microseconds(5_010_000), 25, us(60), bounds)).toBe(
			us(12)
		);
		// Omitting the bounds still gives the uncontained correction.
		expect(snapFilmTimeToSourceFrame(us(12), microseconds(5_010_000), 25, us(60))).toBe(
			microseconds(11_990_000)
		);
		// The end is exclusive, so a correction that reaches it stops one µs short.
		expect(
			snapFilmTimeToSourceFrame(
				microseconds(19_990_000),
				microseconds(5_030_000),
				25,
				us(60),
				bounds
			)
		).toBe(microseconds(19_999_999));
	});

	it('places a dragged piece after every other piece the pointer passed', () => {
		const midpoints = [us(5), us(15), us(25), us(35)].map(Number);

		expect(reorderTargetIndex(midpoints, 0, us(0))).toBe(0);
		expect(reorderTargetIndex(midpoints, 0, us(20))).toBe(1);
		expect(reorderTargetIndex(midpoints, 0, us(40))).toBe(3);
		expect(reorderTargetIndex(midpoints, 3, us(0))).toBe(0);
		expect(reorderTargetIndex(midpoints, 3, us(20))).toBe(2);
		expect(reorderTargetIndex(midpoints, 2, us(26))).toBe(2);
	});
});
