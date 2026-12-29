/**
 * Non-destructive chapter-page generation.
 *
 * Chapter pages are real persisted pages, not a projection, so generation is an
 * explicit authoring action. It follows the same contract as button
 * reconciliation: add what is missing, repair what is unassigned, and never
 * discard authored geometry, styling, or a hand-written page. Re-running it on
 * an already-generated menu is a no-op.
 */

import {
	DVD_MENU_LIMITS,
	MENU_DESIGN_SIZE,
	type MenuButtonElement,
	type MenuChapterTarget,
	type MenuDocumentState,
	type MenuFilmTarget,
	type MenuImageElement,
	type MenuPageState
} from '$lib/types/menu.types';
import { constrainMenuElement } from '$lib/utils/menu-geometry';
import {
	createButtonElement,
	canAddProgramChains,
	nextZIndex,
	pageButtons,
	reconcilePage,
	createPage,
	normalizeButtonStyle,
	type MenuIdFactory
} from './menuExperienceDocument';

/** Chapter buttons per generated page, laid out as two columns of three. */
export const CHAPTERS_PER_PAGE = 6;

/*
 * Classic DVD chapter tile: a 4:3 thumbnail with its label beneath it.
 *
 * The still and the button used to share one 260×56 rectangle, so the opaque
 * button covered the still completely and the generated imagery was invisible.
 * The still now owns the picture area and the button is the caption strip below
 * it, so both are actually seen.
 */
const CHAPTER_GRID = {
	columns: 3,
	width: 176,
	/** Thumbnail area, 4:3 in the 720×480 design space. */
	stillHeight: 100,
	/** Caption strip under the thumbnail; this is the button's hotspot. */
	labelHeight: 30,
	gapX: 24,
	gapY: 18,
	/** Two rows of three tiles clear the navigation row at the foot of the page. */
	startY: 104
} as const;

const CHAPTER_TILE_HEIGHT = CHAPTER_GRID.stillHeight + CHAPTER_GRID.labelHeight;

const NAV_ROW = { y: 402, height: 40, width: 120 } as const;

interface SlotRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

/** Top-left of one tile in the grid. */
function chapterTileOrigin(index: number): { x: number; y: number } {
	const column = index % CHAPTER_GRID.columns;
	const row = Math.floor(index / CHAPTER_GRID.columns);
	const totalWidth =
		CHAPTER_GRID.width * CHAPTER_GRID.columns + CHAPTER_GRID.gapX * (CHAPTER_GRID.columns - 1);
	const startX = Math.round((MENU_DESIGN_SIZE.width - totalWidth) / 2);

	return {
		x: startX + column * (CHAPTER_GRID.width + CHAPTER_GRID.gapX),
		y: CHAPTER_GRID.startY + row * (CHAPTER_TILE_HEIGHT + CHAPTER_GRID.gapY)
	};
}

/** The picture area of a tile: where the chapter still is drawn. */
export function chapterStillGeometry(index: number): SlotRect {
	const origin = chapterTileOrigin(index);
	return {
		x: origin.x,
		y: origin.y,
		width: CHAPTER_GRID.width,
		height: CHAPTER_GRID.stillHeight
	};
}

/** The caption strip under the picture: the button's own hotspot. */
export function chapterButtonGeometry(index: number): SlotRect {
	const origin = chapterTileOrigin(index);
	return {
		x: origin.x,
		y: origin.y + CHAPTER_GRID.stillHeight,
		width: CHAPTER_GRID.width,
		height: CHAPTER_GRID.labelHeight
	};
}

function navSlotGeometry(slot: 0 | 1 | 2): {
	x: number;
	y: number;
	width: number;
	height: number;
} {
	const positions = [82, 300, 518] as const;
	return { x: positions[slot], y: NAV_ROW.y, width: NAV_ROW.width, height: NAV_ROW.height };
}

export interface ChapterPageGenerationResult {
	readonly state: MenuDocumentState;
	readonly createdPageIds: string[];
	readonly repairedPageIds: string[];
	/** Chapters that had no room because the film exceeds the page budget. */
	readonly skippedChapterIds: string[];
	/** Set when the whole run was refused up front, so nothing changed. */
	readonly refusedReason: string | null;
}

/**
 * Deterministic still placed behind each chapter button.
 *
 * Generated imagery sits on the semantic plane, so it composites below the
 * button controls no matter what order elements are added in.
 */
function chapterStillFor(
	page: MenuPageState,
	chapter: MenuChapterTarget,
	slot: number,
	ids: MenuIdFactory
): MenuImageElement {
	return constrainMenuElement<MenuImageElement>({
		slot: 'decor',
		id: `element-${ids()}`,
		type: 'image',
		...chapterStillGeometry(slot),
		zIndex: nextZIndex(page) + slot,
		mediaSource: {
			type: 'chapter_still',
			filmId: chapter.filmId,
			chapterId: chapter.id
		}
	});
}

function hasChapterStill(page: MenuPageState, chapterId: string): boolean {
	return page.elements.some(
		(element) =>
			element.slot === 'decor' &&
			element.type === 'image' &&
			element.mediaSource?.type === 'chapter_still' &&
			element.mediaSource.chapterId === chapterId
	);
}

function chunk<T>(items: readonly T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let index = 0; index < items.length; index += size) {
		chunks.push(items.slice(index, index + size));
	}
	return chunks;
}

/** Existing generated pages for one film, in document order. */
function existingChapterPages(state: MenuDocumentState, filmId: string): MenuPageState[] {
	return state.pages.filter((page) => page.kind === 'chapter' && page.filmId === filmId);
}

function chapterButtonFor(
	page: MenuPageState,
	chapter: MenuChapterTarget,
	slot: number,
	ids: MenuIdFactory
): MenuButtonElement {
	return constrainMenuElement<MenuButtonElement>({
		slot: 'button',
		id: `button-${ids()}`,
		label: chapter.title,
		...chapterButtonGeometry(slot),
		zIndex: nextZIndex(page) + slot,
		// A translucent caption strip, so the still above it stays the subject.
		style: normalizeButtonStyle(
			{ fontSize: 13, backgroundColor: '#12100d', backgroundOpacity: 0.72, borderWidth: 0 },
			page.fontFamily,
			13
		),
		action: { type: 'play_chapter', filmId: chapter.filmId, chapterId: chapter.id },
		navigation: {}
	});
}

function navButtonFor(
	page: MenuPageState,
	slot: 0 | 1 | 2,
	label: string,
	action: MenuButtonElement['action'],
	ids: MenuIdFactory
): MenuButtonElement {
	return constrainMenuElement<MenuButtonElement>({
		slot: 'button',
		id: `button-${ids()}`,
		label,
		...navSlotGeometry(slot),
		zIndex: nextZIndex(page) + 100 + slot,
		style: normalizeButtonStyle(
			{ fontSize: 15, backgroundColor: '#241d16' },
			page.fontFamily,
			15
		),
		action,
		navigation: {}
	});
}

/**
 * Does this page already carry a button for the given chapter?
 * Matching on the action, not the label, so a renamed button still counts.
 */
function hasChapterButton(page: MenuPageState, chapterId: string): boolean {
	return pageButtons(page).some(
		(button) => button.action.type === 'play_chapter' && button.action.chapterId === chapterId
	);
}

function hasNavigateTo(page: MenuPageState, pageId: string): boolean {
	return pageButtons(page).some(
		(button) => button.action.type === 'navigate_page' && button.action.pageId === pageId
	);
}

function hasBack(page: MenuPageState): boolean {
	return pageButtons(page).some((button) => button.action.type === 'back');
}

/**
 * Generate or repair the chapter pages for one film.
 *
 * The main page gains a link to the first chapter page, each chapter page gains
 * Back, and consecutive pages are linked so the whole set stays reachable.
 */
export function generateChapterPages(
	state: MenuDocumentState,
	film: MenuFilmTarget,
	chapters: readonly MenuChapterTarget[],
	ids: MenuIdFactory,
	filmCount: number
): ChapterPageGenerationResult {
	const filmChapters = chapters.filter((chapter) => chapter.filmId === film.id);

	if (filmChapters.length === 0) {
		return {
			state,
			createdPageIds: [],
			repairedPageIds: [],
			skippedChapterIds: [],
			refusedReason: null
		};
	}

	const groups = chunk(filmChapters, CHAPTERS_PER_PAGE);
	const existing = existingChapterPages(state, film.id);
	const newPageCount = Math.max(0, groups.length - existing.length);
	const mainPage = state.pages.find((page) => page.id === state.mainPageId);

	function refused(reason: string): ChapterPageGenerationResult {
		return {
			state,
			createdPageIds: [],
			repairedPageIds: [],
			skippedChapterIds: filmChapters.map((chapter) => chapter.id),
			refusedReason: reason
		};
	}

	/*
	 * Preflight the *whole* mutation, not just the new pages.
	 *
	 * A rerun onto existing pages still has to fit every missing chapter button,
	 * Back, Previous, and Next on each of those pages. Counting only the pages
	 * being created is what allowed a partial, unreturnable publication: a full
	 * existing page would silently skip its Back or Next button and leave the
	 * set broken. Every requirement is computed up front and a single overflow
	 * refuses the entire request.
	 */
	if (state.pages.length + newPageCount > DVD_MENU_LIMITS.maxPages) {
		return refused('This menu already has the maximum number of pages.');
	}
	if (!canAddProgramChains(state, filmCount, newPageCount)) {
		return refused('This disc has no program chains left for more menu pages.');
	}

	// The main page needs an entry button unless one already points at the first
	// page of this film's set.
	const firstExistingId = existing[0]?.id ?? null;
	const mainAlreadyLinks =
		mainPage !== undefined && firstExistingId !== null && hasNavigateTo(mainPage, firstExistingId);
	if (mainPage !== undefined && !mainAlreadyLinks) {
		if (pageButtons(mainPage).length >= DVD_MENU_LIMITS.maxButtonsPerPage) {
			return refused('The main menu has no room for another button.');
		}
	}

	// Per-existing-page button budget: chapter buttons still missing, plus Back,
	// Previous, and Next where this run would add them.
	/** A link this run would add: 0 when it already exists, 1 otherwise. */
	function neighbourCost(page: MenuPageState, neighbour: MenuPageState | undefined): number {
		if (!neighbour) return 1; // A page this run creates has an id nothing points at yet.
		return hasNavigateTo(page, neighbour.id) ? 0 : 1;
	}

	for (const [index, group] of groups.entries()) {
		const page = existing[index];
		if (!page) continue;

		let required = group.filter((chapter) => !hasChapterButton(page, chapter.id)).length;
		if (!hasBack(page)) required += 1;
		if (index > 0) required += neighbourCost(page, existing[index - 1]);
		if (index < groups.length - 1) required += neighbourCost(page, existing[index + 1]);

		if (pageButtons(page).length + required > DVD_MENU_LIMITS.maxButtonsPerPage) {
			return refused(
				`“${page.name}” has no room for the buttons this would add. Remove a button from it first.`
			);
		}
	}

	const createdPageIds: string[] = [];
	const repairedPageIds: string[] = [];
	const skippedChapterIds: string[] = [];

	// Reuse an existing page per group so re-running never duplicates a page.
	const pages: MenuPageState[] = groups.map((_, index) => {
		const reused = existing[index];
		if (reused) return reused;
		const page = createPage({
			id: `page-${ids()}`,
			name:
				groups.length === 1
					? `${film.name} chapters`
					: `${film.name} chapters ${index + 1}`,
			kind: 'chapter',
			filmId: film.id,
			titleText: film.name
		});
		createdPageIds.push(page.id);
		return page;
	});

	// Fill each page with the chapters it owns, plus its navigation row.
	const populated = pages.map((page, pageIndex) => {
		const group = groups[pageIndex]!;
		let next = page;
		let changed = createdPageIds.includes(page.id);

		// Preflight already proved every one of these fits, so nothing is skipped
		// and no partial page can be published. The still and the button are
		// checked independently, so a rerun repairs imagery that was removed even
		// when the button it belongs to is still there.
		group.forEach((chapter, slot) => {
			if (!hasChapterStill(next, chapter.id)) {
				next = { ...next, elements: [...next.elements, chapterStillFor(next, chapter, slot, ids)] };
				changed = true;
			}
			if (!hasChapterButton(next, chapter.id)) {
				next = {
					...next,
					elements: [...next.elements, chapterButtonFor(next, chapter, slot, ids)]
				};
				changed = true;
			}
		});

		if (!hasBack(next)) {
			next = {
				...next,
				elements: [...next.elements, navButtonFor(next, 0, 'Back', { type: 'back' }, ids)]
			};
			changed = true;
		}

		if (changed && !createdPageIds.includes(page.id)) repairedPageIds.push(page.id);
		return next;
	});

	// Link consecutive pages so every generated page is reachable.
	const linked = populated.map((page, pageIndex) => {
		let next = page;
		const previous = populated[pageIndex - 1];
		const following = populated[pageIndex + 1];

		if (following && !hasNavigateTo(next, following.id)) {
			next = {
				...next,
				elements: [
					...next.elements,
					navButtonFor(next, 2, 'Next', { type: 'navigate_page', pageId: following.id }, ids)
				]
			};
		}

		if (previous && !hasNavigateTo(next, previous.id)) {
			next = {
				...next,
				elements: [
					...next.elements,
					navButtonFor(next, 1, 'Previous', { type: 'navigate_page', pageId: previous.id }, ids)
				]
			};
		}

		// reconcilePage re-planes, so the stills land below the controls they illustrate.
		return reconcilePage(next);
	});

	const firstPage = linked[0]!;
	const generatedIds = new Set(linked.map((page) => page.id));
	const otherPages = state.pages.filter((page) => !generatedIds.has(page.id));

	// The main page must reach the first generated page or the disc cannot reach it.
	const withEntry = otherPages.map((page) => {
		if (page.id !== state.mainPageId) return page;
		if (hasNavigateTo(page, firstPage.id)) return page;

		const entry = createButtonElement(
			page,
			{
				label: `${film.name} chapters`,
				action: { type: 'navigate_page', pageId: firstPage.id }
			},
			ids
		);
		return reconcilePage({ ...page, elements: [...page.elements, entry] });
	});

	const mainIndex = withEntry.findIndex((page) => page.id === state.mainPageId);
	const orderedPages =
		mainIndex >= 0
			? [...withEntry.slice(0, mainIndex + 1), ...linked, ...withEntry.slice(mainIndex + 1)]
			: [...withEntry, ...linked];

	/*
	 * A rerun on an already-complete menu must return the *same* document, not an
	 * equal one. Callers commit whatever comes back, so a fresh object would
	 * record an undo entry and mark the project unsaved for an operation that
	 * changed nothing.
	 */
	if (createdPageIds.length === 0 && repairedPageIds.length === 0) {
		const sameOrder =
			orderedPages.length === state.pages.length &&
			orderedPages.every((page, index) => page === state.pages[index]);
		if (sameOrder && state.isConfigured) {
			return {
				state,
				createdPageIds: [],
				repairedPageIds: [],
				skippedChapterIds: [],
				refusedReason: null
			};
		}
	}

	return {
		state: { ...state, isConfigured: true, pages: orderedPages },
		createdPageIds,
		repairedPageIds,
		skippedChapterIds,
		refusedReason: null
	};
}

/** Whether a film currently has generated chapter pages. */
export function hasChapterPages(state: MenuDocumentState, filmId: string): boolean {
	return existingChapterPages(state, filmId).length > 0;
}

/**
 * Chapter pages whose film is gone. They stay visible for repair rather than
 * being deleted, matching how broken button targets are handled.
 */
export function strandedChapterPageIds(
	state: MenuDocumentState,
	films: readonly MenuFilmTarget[]
): string[] {
	const filmIds = new Set(films.map((film) => film.id));
	return state.pages
		.filter((page) => page.kind === 'chapter' && (!page.filmId || !filmIds.has(page.filmId)))
		.map((page) => page.id);
}
