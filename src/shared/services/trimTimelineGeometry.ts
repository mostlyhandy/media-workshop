/**
 * Pure pointer/zoom geometry for the Trim timeline.
 *
 * Every pointer interaction resolves against ONE measured rectangle supplied by
 * the component and the current zoom viewport. Nothing here reads the DOM, so
 * the arithmetic is fully testable and there is no second, guessed geometry.
 */

import type { Microseconds } from '$lib/types/filmComposition.types';
import { microseconds } from '$lib/types/filmComposition.types';

/** The measured content box of the timeline track, in CSS pixels. */
export interface TimelineRect {
	readonly left: number;
	readonly width: number;
}

/** The visible film-time window after zooming. */
export interface TimelineViewport {
	readonly startUs: Microseconds;
	readonly endUs: Microseconds;
}

export const MINIMUM_VIEWPORT_US = 1_000_000;

/** Readable ruler intervals, from a tenth of a second up to one hour. */
const TICK_STEPS_US: readonly number[] = [
	100_000, 200_000, 500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000, 15_000_000,
	30_000_000, 60_000_000, 120_000_000, 300_000_000, 600_000_000, 900_000_000, 1_800_000_000,
	3_600_000_000
];

const LARGEST_TICK_STEP_US = 3_600_000_000;

export function fullViewport(authoredDurationUs: Microseconds): TimelineViewport {
	return { startUs: microseconds(0), endUs: microseconds(Math.max(1, authoredDurationUs)) };
}

export function viewportDurationUs(viewport: TimelineViewport): number {
	return Math.max(1, viewport.endUs - viewport.startUs);
}

export function clampFilmTime(
	timeUs: number,
	authoredDurationUs: Microseconds
): Microseconds {
	return microseconds(Math.round(Math.min(Math.max(timeUs, 0), authoredDurationUs)));
}

/** Map a pointer's clientX onto film time using the measured track rectangle. */
export function positionToFilmTime(
	rect: TimelineRect,
	viewport: TimelineViewport,
	clientX: number,
	authoredDurationUs: Microseconds
): Microseconds {
	if (rect.width <= 0) return viewport.startUs;
	const ratio = Math.min(Math.max((clientX - rect.left) / rect.width, 0), 1);
	return clampFilmTime(
		viewport.startUs + ratio * viewportDurationUs(viewport),
		authoredDurationUs
	);
}

/**
 * The same mapping without clamping, in signed film time.
 *
 * Dragging a piece edge outward has to be able to ask for footage that is not
 * on the authored timeline yet, including before its start or past its end.
 */
export function positionToUnclampedFilmTime(
	rect: TimelineRect,
	viewport: TimelineViewport,
	clientX: number
): number {
	if (rect.width <= 0) return viewport.startUs;
	const ratio = (clientX - rect.left) / rect.width;
	return Math.round(viewport.startUs + ratio * viewportDurationUs(viewport));
}

/**
 * Keep a stored window inside a film that just got shorter.
 *
 * Removing footage can leave the window past the new end, or wider than the
 * whole film, which would otherwise strand the timeline with Fit disabled.
 */
export function clampViewportToDuration(
	viewport: TimelineViewport,
	authoredDurationUs: Microseconds
): TimelineViewport {
	const total = Math.max(1, authoredDurationUs);
	const span = Math.min(viewportDurationUs(viewport), total);
	if (viewport.startUs >= 0 && viewport.endUs <= total && span === viewportDurationUs(viewport)) {
		return viewport;
	}
	const start = Math.min(Math.max(viewport.startUs, 0), total - span);
	return {
		startUs: microseconds(Math.round(start)),
		endUs: microseconds(Math.round(start + span))
	};
}

/** 0–1 position inside the viewport, clamped so off-screen edits stay reachable. */
export function filmTimeToRatio(viewport: TimelineViewport, timeUs: Microseconds): number {
	const ratio = (timeUs - viewport.startUs) / viewportDurationUs(viewport);
	return Math.min(Math.max(ratio, 0), 1);
}

export function filmTimeToPercent(viewport: TimelineViewport, timeUs: Microseconds): number {
	return filmTimeToRatio(viewport, timeUs) * 100;
}

/** Percent width of a film-time span, never negative. */
export function filmRangeToPercentWidth(
	viewport: TimelineViewport,
	startUs: Microseconds,
	endUs: Microseconds
): number {
	return Math.max(0, filmTimeToPercent(viewport, endUs) - filmTimeToPercent(viewport, startUs));
}

/**
 * Zoom around an anchor time. `factor` below 1 zooms in.
 * The result always stays inside `[0, authoredDuration]`.
 */
export function zoomViewport(
	viewport: TimelineViewport,
	factor: number,
	anchorUs: Microseconds,
	authoredDurationUs: Microseconds
): TimelineViewport {
	if (!Number.isFinite(factor) || factor <= 0) return viewport;
	const total = Math.max(1, authoredDurationUs);
	const current = viewportDurationUs(viewport);
	const target = Math.min(Math.max(current * factor, MINIMUM_VIEWPORT_US), total);
	if (target >= total) return fullViewport(authoredDurationUs);

	const anchorRatio = filmTimeToRatio(viewport, anchorUs);
	let start = anchorUs - anchorRatio * target;
	start = Math.min(Math.max(start, 0), total - target);
	return {
		startUs: microseconds(Math.round(start)),
		endUs: microseconds(Math.round(start + target))
	};
}

/**
 * Slide the visible window without changing its span. A window already showing
 * the whole film cannot pan, so the ruler never drifts off the footage.
 */
export function panViewport(
	viewport: TimelineViewport,
	deltaUs: number,
	authoredDurationUs: Microseconds
): TimelineViewport {
	if (!Number.isFinite(deltaUs) || deltaUs === 0) return viewport;
	const total = Math.max(1, authoredDurationUs);
	const span = viewportDurationUs(viewport);
	if (span >= total) return fullViewport(authoredDurationUs);
	const start = Math.min(Math.max(viewport.startUs + deltaUs, 0), total - span);
	return {
		startUs: microseconds(Math.round(start)),
		endUs: microseconds(Math.round(start + span))
	};
}

/**
 * Evenly spaced ruler times strictly inside the window, snapped to a readable
 * interval so labels stay stable while zooming instead of jittering with the
 * viewport. The window edges are excluded because they are already labelled.
 */
export function timelineTicks(viewport: TimelineViewport, maxTicks = 6): Microseconds[] {
	if (maxTicks < 1) return [];
	const target = viewportDurationUs(viewport) / (maxTicks + 1);
	const step = TICK_STEPS_US.find((candidate) => candidate >= target) ?? LARGEST_TICK_STEP_US;
	const ticks: Microseconds[] = [];
	for (
		let time = Math.floor(viewport.startUs / step + 1) * step;
		time < viewport.endUs && ticks.length <= maxTicks + 1;
		time += step
	) {
		ticks.push(microseconds(time));
	}
	return ticks;
}

/** Keep a time visible after a keyboard move that leaves the current window. */
export function ensureVisible(
	viewport: TimelineViewport,
	timeUs: Microseconds,
	authoredDurationUs: Microseconds
): TimelineViewport {
	if (timeUs >= viewport.startUs && timeUs <= viewport.endUs) return viewport;
	const total = Math.max(1, authoredDurationUs);
	const span = viewportDurationUs(viewport);
	let start = timeUs - span / 2;
	start = Math.min(Math.max(start, 0), Math.max(0, total - span));
	return {
		startUs: microseconds(Math.round(start)),
		endUs: microseconds(Math.round(Math.min(start + span, total)))
	};
}

/** Snap to the source frame grid when a reliable source rate exists. */
export function snapToFrame(
	timeUs: Microseconds,
	frameRate: number | null,
	authoredDurationUs: Microseconds
): Microseconds {
	if (!frameRate || !Number.isFinite(frameRate) || frameRate <= 0) return timeUs;
	const frameDuration = 1_000_000 / frameRate;
	return clampFilmTime(Math.round(timeUs / frameDuration) * frameDuration, authoredDurationUs);
}

/** One frame step, falling back to 100 ms when the source rate is unknown. */
export function frameStepUs(frameRate: number | null): Microseconds {
	if (!frameRate || !Number.isFinite(frameRate) || frameRate <= 0) {
		return microseconds(100_000);
	}
	return microseconds(Math.max(1, Math.round(1_000_000 / frameRate)));
}
