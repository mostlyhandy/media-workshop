import type { MenuButtonElement } from '$lib/types/menu.types';

export type MenuDirection = 'up' | 'down' | 'left' | 'right';

export interface MenuNavigationRect {
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
}

function rangesOverlap(aStart: number, aExtent: number, bStart: number, bExtent: number): boolean {
	return aStart < bStart + bExtent && bStart < aStart + aExtent;
}

/** Match the native spumux neighbor graph; no candidate means focus stays put. */
/** Internal: callers go through `resolveMenuNeighbor`, which speaks in ids. */
function directionalMenuButton(
	buttons: readonly MenuNavigationRect[],
	sourceIndex: number,
	direction: MenuDirection
): number {
	const source = buttons[sourceIndex];
	if (!source) return 0;
	const sourceX = source.x * 2 + source.width;
	const sourceY = source.y * 2 + source.height;
	let best: readonly [number, number, number, number, number] | null = null;

	for (const [candidateIndex, candidate] of buttons.entries()) {
		if (candidateIndex === sourceIndex) continue;
		const deltaX = candidate.x * 2 + candidate.width - sourceX;
		const deltaY = candidate.y * 2 + candidate.height - sourceY;
		let primary: number;
		let orthogonal: number;
		let overlaps: boolean;
		if (direction === 'up' && deltaY < 0) {
			primary = -deltaY; orthogonal = Math.abs(deltaX);
			overlaps = rangesOverlap(source.x, source.width, candidate.x, candidate.width);
		} else if (direction === 'down' && deltaY > 0) {
			primary = deltaY; orthogonal = Math.abs(deltaX);
			overlaps = rangesOverlap(source.x, source.width, candidate.x, candidate.width);
		} else if (direction === 'left' && deltaX < 0) {
			primary = -deltaX; orthogonal = Math.abs(deltaY);
			overlaps = rangesOverlap(source.y, source.height, candidate.y, candidate.height);
		} else if (direction === 'right' && deltaX > 0) {
			primary = deltaX; orthogonal = Math.abs(deltaY);
			overlaps = rangesOverlap(source.y, source.height, candidate.y, candidate.height);
		} else {
			continue;
		}
		const score = [overlaps ? 0 : 1, primary * primary + orthogonal * orthogonal, orthogonal, primary, candidateIndex] as const;
		let precedesBest = best === null;
		if (best) {
			for (const [index, candidateScore] of score.entries()) {
				const bestScore = best[index]!;
				if (candidateScore === bestScore) continue;
				precedesBest = candidateScore < bestScore;
				break;
			}
		}
		if (precedesBest) {
			best = score;
		}
	}
	return best?.[4] ?? sourceIndex;
}

/**
 * Resolve the focused neighbor for one page, honouring authored overrides.
 *
 * An explicit `navigation` entry wins, exactly as it does at export; otherwise
 * the geometric graph above is used, which is the same rule the authoring
 * backend applies when a direction is left unset.
 */
export function resolveMenuNeighbor(
	buttons: readonly MenuButtonElement[],
	sourceId: string | null,
	direction: MenuDirection
): string | null {
	if (buttons.length === 0) return null;

	const sourceIndex = buttons.findIndex((button) => button.id === sourceId);
	if (sourceIndex < 0) return buttons[0]?.id ?? null;

	const override = buttons[sourceIndex]?.navigation?.[direction];
	if (override && buttons.some((button) => button.id === override)) return override;

	return buttons[directionalMenuButton(buttons, sourceIndex, direction)]?.id ?? null;
}

/**
 * The full resolved neighbor graph for a page.
 *
 * Rendered as an accessible route table and compared against the rendered proof
 * so an override that diverges from the burned graph is visible.
 */
export function resolveMenuNavigationGraph(
	buttons: readonly MenuButtonElement[]
): { buttonId: string; up: string | null; down: string | null; left: string | null; right: string | null }[] {
	return buttons.map((button) => ({
		buttonId: button.id,
		up: resolveMenuNeighbor(buttons, button.id, 'up'),
		down: resolveMenuNeighbor(buttons, button.id, 'down'),
		left: resolveMenuNeighbor(buttons, button.id, 'left'),
		right: resolveMenuNeighbor(buttons, button.id, 'right')
	}));
}
