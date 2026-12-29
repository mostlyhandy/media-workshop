import { describe, expect, it } from 'vitest';
import { microseconds } from '$lib/types/filmComposition.types';
import {
	MINIMUM_VIEWPORT_US,
	clampFilmTime,
	clampViewportToDuration,
	ensureVisible,
	filmRangeToPercentWidth,
	filmTimeToPercent,
	frameStepUs,
	fullViewport,
	panViewport,
	positionToFilmTime,
	positionToUnclampedFilmTime,
	snapToFrame,
	timelineTicks
} from './trimTimelineGeometry';

const MINUTE = 60_000_000;
const rect = { left: 100, width: 500 };

describe('trim timeline geometry', () => {
	it('starts fully zoomed out over the authored duration', () => {
		expect(fullViewport(microseconds(10 * MINUTE))).toEqual({
			startUs: 0,
			endUs: 10 * MINUTE
		});
		// An empty film still has a non-degenerate track to point at.
		expect(fullViewport(microseconds(0))).toEqual({ startUs: 0, endUs: 1 });
	});

	it('maps a pointer position onto film time through one measured rectangle', () => {
		const viewport = fullViewport(microseconds(10 * MINUTE));

		expect(positionToFilmTime(rect, viewport, 350, microseconds(10 * MINUTE))).toBe(5 * MINUTE);
		// Pointer travel outside the track clamps rather than escaping the film.
		expect(positionToFilmTime(rect, viewport, 0, microseconds(10 * MINUTE))).toBe(0);
		expect(positionToFilmTime(rect, viewport, 9_999, microseconds(10 * MINUTE))).toBe(
			10 * MINUTE
		);
	});

	it('survives a zero-width track without dividing by zero', () => {
		const viewport = { startUs: microseconds(MINUTE), endUs: microseconds(2 * MINUTE) };

		expect(positionToFilmTime({ left: 0, width: 0 }, viewport, 42, microseconds(MINUTE))).toBe(
			MINUTE
		);
	});

	it('keeps pointer travel outside the track signed for edge drags', () => {
		const viewport = fullViewport(microseconds(10 * MINUTE));

		expect(positionToUnclampedFilmTime(rect, viewport, 350)).toBe(5 * MINUTE);
		// Before the track is negative film time, past it runs beyond the film.
		expect(positionToUnclampedFilmTime(rect, viewport, 50)).toBe(-MINUTE);
		expect(positionToUnclampedFilmTime(rect, viewport, 1_100)).toBe(20 * MINUTE);
		// A zero-width track cannot be divided by, so the window start stands.
		expect(
			positionToUnclampedFilmTime(
				{ left: 0, width: 0 },
				{ startUs: microseconds(MINUTE), endUs: microseconds(2 * MINUTE) },
				42
			)
		).toBe(MINUTE);
	});

	it('pulls a stored window back inside a film that just got shorter', () => {
		// Removing footage can leave the window past the new end.
		expect(
			clampViewportToDuration(
				{ startUs: microseconds(8 * MINUTE), endUs: microseconds(10 * MINUTE) },
				microseconds(9 * MINUTE)
			)
		).toEqual({ startUs: 7 * MINUTE, endUs: 9 * MINUTE });
		// A window wider than the film collapses onto the film itself.
		expect(
			clampViewportToDuration(fullViewport(microseconds(10 * MINUTE)), microseconds(4 * MINUTE))
		).toEqual({ startUs: 0, endUs: 4 * MINUTE });
		// An already-valid window is left exactly as it was.
		const valid = { startUs: microseconds(MINUTE), endUs: microseconds(3 * MINUTE) };
		expect(clampViewportToDuration(valid, microseconds(10 * MINUTE))).toBe(valid);
	});

	it('projects film time back to percent inside the viewport', () => {
		const viewport = { startUs: microseconds(0), endUs: microseconds(10 * MINUTE) };

		expect(filmTimeToPercent(viewport, microseconds(2 * MINUTE))).toBe(20);
		expect(
			filmRangeToPercentWidth(viewport, microseconds(2 * MINUTE), microseconds(4 * MINUTE))
		).toBe(20);
		// A reversed range is never a negative width.
		expect(
			filmRangeToPercentWidth(viewport, microseconds(4 * MINUTE), microseconds(2 * MINUTE))
		).toBe(0);
	});

	it('clamps every film time into the authored range', () => {
		expect(clampFilmTime(-1, microseconds(MINUTE))).toBe(0);
		expect(clampFilmTime(2 * MINUTE, microseconds(MINUTE))).toBe(MINUTE);
		expect(clampFilmTime(1.6, microseconds(MINUTE))).toBe(2);
	});

	it('scrolls the window when a keyboard move leaves the visible range', () => {
		const viewport = { startUs: microseconds(0), endUs: microseconds(MINUTE) };

		expect(ensureVisible(viewport, microseconds(30_000_000), microseconds(10 * MINUTE))).toBe(
			viewport
		);
		const scrolled = ensureVisible(
			viewport,
			microseconds(5 * MINUTE),
			microseconds(10 * MINUTE)
		);
		expect(scrolled.startUs).toBe(4.5 * MINUTE);
		expect(scrolled.endUs).toBe(5.5 * MINUTE);
	});

	it('never scrolls past the start or end of a short film', () => {
		const viewport = { startUs: microseconds(0), endUs: microseconds(MINUTE) };

		expect(ensureVisible(viewport, microseconds(2 * MINUTE), microseconds(2 * MINUTE))).toEqual({
			startUs: MINUTE,
			endUs: 2 * MINUTE
		});
	});

	it('snaps to the source frame grid only when a reliable rate exists', () => {
		// 25 fps is a 40 ms grid.
		expect(snapToFrame(microseconds(1_030_000), 25, microseconds(10 * MINUTE))).toBe(1_040_000);
		expect(snapToFrame(microseconds(1_030_000), null, microseconds(10 * MINUTE))).toBe(1_030_000);
		expect(snapToFrame(microseconds(1_030_000), 0, microseconds(10 * MINUTE))).toBe(1_030_000);
	});

	it('steps one frame, falling back to 100 ms for an unknown source rate', () => {
		expect(frameStepUs(25)).toBe(40_000);
		expect(frameStepUs(29.97)).toBe(33_367);
		expect(frameStepUs(null)).toBe(100_000);
		expect(frameStepUs(Number.NaN)).toBe(100_000);
	});

	it('exposes a minimum window so zooming cannot collapse the timeline', () => {
		expect(MINIMUM_VIEWPORT_US).toBe(1_000_000);
	});

	it('pans a zoomed window without letting it leave the film', () => {
		const zoomed = { startUs: microseconds(2 * MINUTE), endUs: microseconds(4 * MINUTE) };

		expect(panViewport(zoomed, MINUTE, microseconds(10 * MINUTE))).toEqual({
			startUs: 3 * MINUTE,
			endUs: 5 * MINUTE
		});
		// The span is preserved at both ends instead of collapsing.
		expect(panViewport(zoomed, -10 * MINUTE, microseconds(10 * MINUTE))).toEqual({
			startUs: 0,
			endUs: 2 * MINUTE
		});
		expect(panViewport(zoomed, 10 * MINUTE, microseconds(10 * MINUTE))).toEqual({
			startUs: 8 * MINUTE,
			endUs: 10 * MINUTE
		});
		// A fully zoomed-out window has nowhere to pan.
		expect(panViewport(fullViewport(microseconds(10 * MINUTE)), MINUTE, microseconds(10 * MINUTE))).toEqual({
			startUs: 0,
			endUs: 10 * MINUTE
		});
	});

	it('places ruler ticks on readable intervals inside the window', () => {
		expect(timelineTicks(fullViewport(microseconds(10 * MINUTE)), 5)).toEqual([
			2 * MINUTE,
			4 * MINUTE,
			6 * MINUTE,
			8 * MINUTE
		]);
		// Deep zoom falls back to sub-second intervals rather than a bare track.
		expect(
			timelineTicks({ startUs: microseconds(1_000_000), endUs: microseconds(2_000_000) }, 5)
		).toEqual([1_200_000, 1_400_000, 1_600_000, 1_800_000]);
		expect(timelineTicks(fullViewport(microseconds(MINUTE)), 0)).toEqual([]);
	});
});
