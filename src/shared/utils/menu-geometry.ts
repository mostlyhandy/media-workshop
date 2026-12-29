import {
	MENU_DESIGN_SIZE,
	MENU_SCANLINE_PAIR,
	type MenuElement
} from '$lib/types/menu.types';

export interface MenuElementGeometry {
	x: number;
	y: number;
	width: number;
	height: number;
}

function finiteInteger(value: number, fallback: number): number {
	return Number.isFinite(value) ? Math.round(value) : fallback;
}

/** Keep an exclusive-edge element rectangle inside the canonical menu frame. */
export function constrainMenuGeometry(geometry: MenuElementGeometry): MenuElementGeometry {
	const width = Math.min(
		MENU_DESIGN_SIZE.width,
		Math.max(1, finiteInteger(geometry.width, 1))
	);
	const height = Math.min(
		MENU_DESIGN_SIZE.height,
		Math.max(1, finiteInteger(geometry.height, 1))
	);

	return {
		x: Math.min(
			MENU_DESIGN_SIZE.width - width,
			Math.max(0, finiteInteger(geometry.x, 0))
		),
		y: Math.min(
			MENU_DESIGN_SIZE.height - height,
			Math.max(0, finiteInteger(geometry.y, 0))
		),
		width,
		height
	};
}

/**
 * Snap a rectangle's vertical edges to whole interlaced scanline pairs.
 *
 * `spumux` expands every button hotspot to full field pairs, so an odd top or
 * bottom edge authored here would silently grow on the burned disc. Snapping at
 * authoring time keeps the authored rectangle identical to the DVD rectangle.
 */
export function snapGeometryToScanlinePairs(
	geometry: MenuElementGeometry
): MenuElementGeometry {
	const constrained = constrainMenuGeometry(geometry);
	const top = Math.floor(constrained.y / MENU_SCANLINE_PAIR) * MENU_SCANLINE_PAIR;
	const bottomEdge = Math.ceil(
		(constrained.y + constrained.height) / MENU_SCANLINE_PAIR
	) * MENU_SCANLINE_PAIR;
	const clampedBottom = Math.min(MENU_DESIGN_SIZE.height, bottomEdge);
	const height = Math.max(MENU_SCANLINE_PAIR, clampedBottom - top);

	return constrainMenuGeometry({
		x: constrained.x,
		y: Math.min(top, MENU_DESIGN_SIZE.height - height),
		width: constrained.width,
		height
	});
}

/** True when a rectangle already sits on the interlaced field grid. */
export function isScanlinePairAligned(geometry: MenuElementGeometry): boolean {
	return (
		geometry.y % MENU_SCANLINE_PAIR === 0 &&
		(geometry.y + geometry.height) % MENU_SCANLINE_PAIR === 0
	);
}

/**
 * Apply the canonical geometry constraint while retaining element content and
 * style. DVD buttons additionally snap to the interlaced field grid.
 */
export function constrainMenuElement<T extends MenuElement>(element: T): T {
	const geometry =
		element.slot === 'button'
			? snapGeometryToScanlinePairs(element)
			: constrainMenuGeometry(element);
	return { ...element, ...geometry };
}
