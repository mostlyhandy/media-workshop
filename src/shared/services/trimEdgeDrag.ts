/**
 * Pure planning for dragging a piece edge on the Trim timeline.
 *
 * An edge moves in two directions. Inward removes footage from the head or the
 * tail of that piece; outward gives back footage the same edge removed earlier.
 * A drag can never invent footage: it stays inside the one original the piece
 * points at, never reaches into footage a neighbouring piece already owns, and
 * always leaves the piece enough *retained* footage to survive. Retained is the
 * operative word, because interior removals mean the span between the outer
 * boundaries is not the footage the piece actually plays.
 */

import {
	microseconds,
	type ClipId,
	type Microseconds,
	type SourceRange
} from '$lib/types/filmComposition.types';
import type { TrimClipBlock, TrimFilmView } from './trimReadModel';
import { clampFilmTime, frameStepUs, snapToFrame } from './trimTimelineGeometry';

export type TrimEdge = 'head' | 'tail';

/** The retained window of one piece, in its own source time. */
export interface TrimEdgeTarget {
	readonly clipId: ClipId;
	readonly firstRetainedSourceUs: Microseconds;
	readonly lastRetainedSourceUs: Microseconds;
	readonly sourceDurationUs: Microseconds;
	/** Retained spans of this piece in source time, ascending and non-overlapping. */
	readonly retainedSpans: readonly SourceRange[];
	/** Earliest source time this piece may grow back into; neighbour-aware. */
	readonly growLimitStartUs: Microseconds;
	/** Latest source time this piece may grow back into; neighbour-aware. */
	readonly growLimitEndUs: Microseconds;
	/** Source frame grid for snapping; null when the rate is unknown. */
	readonly frameRate: number | null;
}

export type TrimEdgePlan =
	| {
			readonly kind: 'trim';
			readonly edge: TrimEdge;
			readonly clipId: ClipId;
			readonly sourceTimeUs: Microseconds;
	  }
	| { readonly kind: 'restore'; readonly clipId: ClipId; readonly range: SourceRange }
	| { readonly kind: 'none' };

/** A piece always keeps at least this much retained footage, so it cannot vanish mid-drag. */
export const MINIMUM_PIECE_US = 200_000;

function clamp(value: number, low: number, high: number): number {
	return Math.round(Math.min(Math.max(value, low), Math.max(low, high)));
}

/**
 * The latest head position that still leaves `MINIMUM_PIECE_US` playing.
 *
 * Counting backwards through the retained spans skips the interior removals,
 * so a piece made of two short spans an hour apart is measured by what it
 * plays rather than by how far apart its outer boundaries sit.
 */
function latestHeadStartUs(target: TrimEdgeTarget): number {
	let remaining = MINIMUM_PIECE_US;
	for (let index = target.retainedSpans.length - 1; index >= 0; index -= 1) {
		const span = target.retainedSpans[index]!;
		const endUs = Math.min(span.endUs, target.lastRetainedSourceUs);
		const duration = Math.max(0, endUs - span.startUs);
		if (duration >= remaining) return endUs - remaining;
		remaining -= duration;
	}
	// Already at or under the minimum: this edge may only give footage back.
	return target.firstRetainedSourceUs;
}

/** The earliest tail position that still leaves `MINIMUM_PIECE_US` playing. */
function earliestTailEndUs(target: TrimEdgeTarget): number {
	let remaining = MINIMUM_PIECE_US;
	for (const span of target.retainedSpans) {
		const startUs = Math.max(span.startUs, target.firstRetainedSourceUs);
		const duration = Math.max(0, span.endUs - startUs);
		if (duration >= remaining) return startUs + remaining;
		remaining -= duration;
	}
	return target.lastRetainedSourceUs;
}

/**
 * Frame grid interval in exact microseconds.
 *
 * `snapToFrame` rounds against this same unrounded value, so aligning with it
 * keeps the bounds below on the very grid a snapped request lands on. The
 * integer `frameStepUs` would drift by a microsecond per few frames.
 */
function frameDurationUs(frameRate: number): number {
	return 1_000_000 / frameRate;
}

/** Slack in frames, so a bound already on the grid is not pushed off it by float error. */
const GRID_EPSILON_FRAMES = 1e-9;

function alignUpToFrame(valueUs: number, frameDuration: number): number {
	return Math.round(Math.ceil(valueUs / frameDuration - GRID_EPSILON_FRAMES) * frameDuration);
}

function alignDownToFrame(valueUs: number, frameDuration: number): number {
	return Math.round(Math.floor(valueUs / frameDuration + GRID_EPSILON_FRAMES) * frameDuration);
}

/** The inclusive `[low, high]` an edge may be clamped into, already on the frame grid. */
interface EdgeBounds {
	readonly lowUs: number;
	readonly highUs: number;
}

/**
 * The one place an edge's limits are decided.
 *
 * The raw limits — the original's extent, the neighbour-aware grow limits and
 * the minimum-piece rule — are arbitrary microsecond values, so clamping a
 * snapped request against them would hand back an off-grid edge. Each bound is
 * therefore moved onto the grid in the direction that keeps it legal: a lower
 * bound up to the next frame, an upper bound down to the previous one. A piece
 * whose legal window is narrower than a frame can see those two cross, and an
 * on-grid edge outside the real limits is worse than an off-grid one inside
 * them, so that case keeps the raw limits.
 *
 * The window always contains where the edge already sits, even when that is off
 * the grid — footage can arrive cut at any microsecond. Excluding it would turn
 * an unchanged or outward request into a silent inward trim, and would advertise
 * a range that does not contain the edge's own value.
 */
function edgeBounds(target: TrimEdgeTarget, edge: TrimEdge): EdgeBounds {
	const currentUs =
		edge === 'head' ? target.firstRetainedSourceUs : target.lastRetainedSourceUs;
	const rawLow =
		edge === 'head' ? Math.max(0, target.growLimitStartUs) : earliestTailEndUs(target);
	const rawHigh =
		edge === 'head'
			? latestHeadStartUs(target)
			: Math.min(target.sourceDurationUs, target.growLimitEndUs);
	const raw: EdgeBounds = {
		lowUs: Math.min(rawLow, currentUs),
		highUs: Math.max(rawLow, rawHigh, currentUs)
	};

	const rate = target.frameRate;
	if (!rate || !Number.isFinite(rate) || rate <= 0) return raw;

	const frameDuration = frameDurationUs(rate);
	const alignedLow = alignUpToFrame(raw.lowUs, frameDuration);
	const alignedHigh = alignDownToFrame(raw.highUs, frameDuration);
	// Crossed bounds mean the window is narrower than a frame; the raw pair
	// already contains where the edge sits, so it stands.
	if (alignedLow > alignedHigh) return raw;
	return {
		lowUs: Math.min(alignedLow, currentUs),
		highUs: Math.max(alignedHigh, currentUs)
	};
}

/** The range this edge can actually be moved through, limits and grid included. */
export function edgeOperableRange(
	target: TrimEdgeTarget,
	edge: TrimEdge
): { readonly minUs: Microseconds; readonly maxUs: Microseconds } {
	const bounds = edgeBounds(target, edge);
	return {
		minUs: microseconds(Math.round(bounds.lowUs)),
		maxUs: microseconds(Math.round(Math.max(bounds.lowUs, bounds.highUs)))
	};
}

/**
 * Where a pointer sits in the piece's own source time.
 *
 * Inside the piece the caller supplies the exact projection through the
 * authored timeline, which stays correct across interior cuts. Outside it, the
 * pointer is travelling through footage the edge removed, where film time and
 * source time advance together from the retained boundary. Pointer film time is
 * signed: dragging a head outward reaches before the piece, and often before
 * the film itself.
 */
export function edgeSourceTimeForPointer(
	target: TrimEdgeTarget,
	edge: TrimEdge,
	pointerFilmTimeUs: number,
	pieceFilmStartUs: Microseconds,
	pieceFilmEndUs: Microseconds,
	projectedSourceUs: Microseconds | null
): Microseconds {
	const low = Math.max(0, target.growLimitStartUs);
	const high = Math.min(target.sourceDurationUs, target.growLimitEndUs);

	// Beyond the opposite edge there is no projection. Extrapolating there
	// would count the film's collapsed gaps as if they still played.
	if (edge === 'head' && pointerFilmTimeUs >= pieceFilmEndUs) return target.lastRetainedSourceUs;
	if (edge === 'tail' && pointerFilmTimeUs <= pieceFilmStartUs) return target.firstRetainedSourceUs;

	if (edge === 'head') {
		const raw =
			pointerFilmTimeUs >= pieceFilmStartUs && projectedSourceUs !== null
				? projectedSourceUs
				: target.firstRetainedSourceUs + (pointerFilmTimeUs - pieceFilmStartUs);
		return microseconds(clamp(raw, low, high));
	}

	const raw =
		pointerFilmTimeUs <= pieceFilmEndUs && projectedSourceUs !== null
			? projectedSourceUs
			: target.lastRetainedSourceUs + (pointerFilmTimeUs - pieceFilmEndUs);
	return microseconds(clamp(raw, low, high));
}

/** Resolve a dragged edge into the one canonical mutation that expresses it. */
export function planTrimEdge(
	target: TrimEdgeTarget,
	edge: TrimEdge,
	requestedSourceUs: Microseconds
): TrimEdgePlan {
	// The source frame grid is rooted at source time 0, so the requested source
	// time snaps directly. `edgeBounds` has already put the limits on that same
	// grid, so a clamped request stays on it too. Snapping may not carry the
	// request across the edge it started from: an edge left off-grid by an
	// earlier cut would otherwise read an unchanged or outward drag as a trim.
	const currentUs =
		edge === 'head' ? target.firstRetainedSourceUs : target.lastRetainedSourceUs;
	const snapped = snapToFrame(requestedSourceUs, target.frameRate, target.sourceDurationUs);
	const requested =
		requestedSourceUs === currentUs
			? currentUs
			: requestedSourceUs > currentUs
				? Math.max(snapped, currentUs)
				: Math.min(snapped, currentUs);
	const bounds = edgeBounds(target, edge);

	if (edge === 'head') {
		const next = microseconds(clamp(requested, bounds.lowUs, bounds.highUs));
		if (next === target.firstRetainedSourceUs) return { kind: 'none' };
		if (next > target.firstRetainedSourceUs) {
			return { kind: 'trim', edge, clipId: target.clipId, sourceTimeUs: next };
		}
		return {
			kind: 'restore',
			clipId: target.clipId,
			range: { startUs: next, endUs: target.firstRetainedSourceUs }
		};
	}

	const next = microseconds(clamp(requested, bounds.lowUs, bounds.highUs));
	if (next === target.lastRetainedSourceUs) return { kind: 'none' };
	if (next < target.lastRetainedSourceUs) {
		return { kind: 'trim', edge, clipId: target.clipId, sourceTimeUs: next };
	}
	return {
		kind: 'restore',
		clipId: target.clipId,
		range: { startUs: target.lastRetainedSourceUs, endUs: next }
	};
}

/**
 * Snap a film time onto the frame grid of the source under it.
 *
 * A piece can start at any film offset, so snapping film time against a grid
 * rooted at film zero lands between frames. Snap in source time and carry the
 * same correction back to film time.
 *
 * Pass `pieceFilmBoundsUs` whenever the caller cares which piece the result
 * resolves to. A boundary between two pieces belongs to the later one, so an
 * uncontained correction of a few microseconds at a boundary silently lands in
 * the neighbour: scrubbing selects the wrong piece, a razor cuts the wrong
 * piece, and a reorder's playhead loses the piece it just moved.
 */
export function snapFilmTimeToSourceFrame(
	filmTimeUs: Microseconds,
	projectedSourceUs: Microseconds | null,
	frameRate: number | null,
	authoredDurationUs: Microseconds,
	pieceFilmBoundsUs?: { readonly startUs: Microseconds; readonly endUs: Microseconds }
): Microseconds {
	if (projectedSourceUs === null || !frameRate || !Number.isFinite(frameRate) || frameRate <= 0) {
		return clampFilmTime(filmTimeUs, authoredDurationUs);
	}
	// A snap moves by at most half a frame, so bounding it one frame past the
	// sample keeps `snapToFrame`'s own clamp — which knows nothing about this
	// source's length — from ever biting.
	const snappedSourceUs = snapToFrame(
		projectedSourceUs,
		frameRate,
		microseconds(projectedSourceUs + frameStepUs(frameRate))
	);
	const correctedUs = filmTimeUs + (snappedSourceUs - projectedSourceUs);
	if (!pieceFilmBoundsUs) return clampFilmTime(correctedUs, authoredDurationUs);

	// The piece's end is exclusive, so the last film time still inside it is one
	// microsecond short of it.
	const lastInsideUs = Math.max(pieceFilmBoundsUs.startUs, pieceFilmBoundsUs.endUs - 1);
	const containedUs = Math.min(Math.max(correctedUs, pieceFilmBoundsUs.startUs), lastInsideUs);
	return clampFilmTime(containedUs, authoredDurationUs);
}

/**
 * Where a dragged piece lands: after every other piece the pointer has passed.
 *
 * The count excludes the dragged piece itself, which is exactly the insertion
 * index the reorder mutation splices into once that piece is lifted out.
 */
export function reorderTargetIndex(
	pieceMidpointsUs: readonly number[],
	fromIndex: number,
	pointerFilmTimeUs: Microseconds
): number {
	let target = 0;
	for (const [index, midpoint] of pieceMidpointsUs.entries()) {
		if (index !== fromIndex && pointerFilmTimeUs > midpoint) target += 1;
	}
	return target;
}

export function edgeTargetFor(view: TrimFilmView, block: TrimClipBlock): TrimEdgeTarget {
  const clip = view.film.clips[block.index];
  // Every other piece cut from the same original counts, not just the ones
  // sitting next to this one: an unrelated piece can be sequenced between two
  // halves of one cut, and their footage still must not be duplicated.
  let growLimitStartUs = 0;
  let growLimitEndUs: number = block.sourceDurationUs;
  for (const other of view.blocks) {
    if (other.clipId === block.clipId || other.mediaAssetId !== block.mediaAssetId) continue;
    if (other.lastRetainedSourceUs <= block.firstRetainedSourceUs) {
      growLimitStartUs = Math.max(growLimitStartUs, other.lastRetainedSourceUs);
    } else if (other.firstRetainedSourceUs >= block.lastRetainedSourceUs) {
      growLimitEndUs = Math.min(growLimitEndUs, other.firstRetainedSourceUs);
    } else {
      // The two already share source footage, so neither edge may grow.
      growLimitStartUs = Math.max(growLimitStartUs, block.firstRetainedSourceUs);
      growLimitEndUs = Math.min(growLimitEndUs, block.lastRetainedSourceUs);
    }
  }
  return {
    clipId: block.clipId,
    firstRetainedSourceUs: block.firstRetainedSourceUs,
    lastRetainedSourceUs: block.lastRetainedSourceUs,
    sourceDurationUs: block.sourceDurationUs,
    retainedSpans:
      clip?.segments.map((segment) => ({
        startUs: segment.sourceStartUs,
        endUs: segment.sourceEndUs
      })) ?? [],
    growLimitStartUs: microseconds(growLimitStartUs),
    growLimitEndUs: microseconds(growLimitEndUs),
    frameRate: block.frameRate
  };
}
