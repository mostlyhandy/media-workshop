/**
 * Disc navigation state machine.
 *
 * Models what a real DVD player does with the authored experience: an optional
 * first-play clip, a graph of menu pages, optional per-button transition clips,
 * and film playback that returns to the main menu.
 *
 * DVD parity, deliberately, over editor convenience:
 *
 * - `back` always returns to the **main menu**. DVD-Video has no return stack;
 *   a button carries one fixed jump, so a visit history would simulate
 *   behaviour no player provides.
 * - A film or chapter that plays to its end returns to the **main menu**, which
 *   is what `call vmgm menu` does at the end of a title.
 * - Play All chains every film in disc order, then returns to the main menu.
 *
 * Pure and synchronous — the preview component owns media elements and timing,
 * this owns *where the disc is*. That split is what lets the same machine drive
 * both the interactive preview and the editor's focus simulation.
 */

import type {
	MenuButtonAction,
	MenuButtonElement,
	MenuDocumentState,
	MenuVideoClip
} from '$lib/types/menu.types';
import { pageButtons } from './menuExperienceDocument';
import { resolveMenuNeighbor, type MenuDirection } from './menuDirectionalNavigation';

export type DiscPreviewStage =
	| { kind: 'first_play'; clip: MenuVideoClip }
	| { kind: 'menu'; pageId: string; focusedButtonId: string | null }
	| { kind: 'transition'; clip: MenuVideoClip; pending: PendingDestination }
	| { kind: 'film'; filmId: string; chapterId: string | null; queue: readonly string[] };

/** Where a transition hands off once it finishes. */
export type PendingDestination =
	| { kind: 'menu'; pageId: string }
	| { kind: 'film'; filmId: string; chapterId: string | null; queue: readonly string[] };

export interface DiscPreviewSession {
	readonly stage: DiscPreviewStage;
	/** Set when an action could not be honoured, for a visible notice. */
	readonly notice: string | null;
}

export interface DiscNavigationContext {
	readonly document: MenuDocumentState;
	/** Films in disc order, used by play-all and end-of-film continuation. */
	readonly filmIds: readonly string[];
}

function focusForPage(document: MenuDocumentState, pageId: string): string | null {
	const page = document.pages.find((candidate) => candidate.id === pageId);
	if (!page) return null;
	const buttons = pageButtons(page);
	if (buttons.length === 0) return null;
	const preferred = buttons.find((button) => button.id === page.defaultFocusButtonId);
	return (preferred ?? buttons[0])?.id ?? null;
}

function menuStage(document: MenuDocumentState, pageId: string): DiscPreviewStage {
	return { kind: 'menu', pageId, focusedButtonId: focusForPage(document, pageId) };
}

function mainMenu(document: MenuDocumentState): DiscPreviewSession {
	return { stage: menuStage(document, document.mainPageId), notice: null };
}

function startFirstFilm(filmIds: readonly string[]): DiscPreviewStage | null {
	const [first, ...rest] = filmIds;
	return first ? { kind: 'film', filmId: first, chapterId: null, queue: rest } : null;
}

/**
 * Where the disc starts.
 *
 * A first-play clip runs before anything else. With no menu the disc plays
 * straight through, which is exactly what the authoring backend emits when the
 * menu is disabled.
 */
export function createDiscSession(context: DiscNavigationContext): DiscPreviewSession {
	const { document, filmIds } = context;

	if (document.enabled && document.firstPlay) {
		return { stage: { kind: 'first_play', clip: document.firstPlay }, notice: null };
	}

	if (!document.enabled) {
		const stage = startFirstFilm(filmIds);
		return stage ? { stage, notice: null } : mainMenu(document);
	}

	return mainMenu(document);
}

/** First play finished (or was skipped): open the main menu, or start playing. */
export function completeFirstPlay(
	session: DiscPreviewSession,
	context: DiscNavigationContext
): DiscPreviewSession {
	const { document, filmIds } = context;
	if (document.enabled) return mainMenu(document);
	const stage = startFirstFilm(filmIds);
	return stage ? { stage, notice: null } : session;
}

export function moveFocus(
	session: DiscPreviewSession,
	context: DiscNavigationContext,
	direction: MenuDirection
): DiscPreviewSession {
	const stage = session.stage;
	if (stage.kind !== 'menu') return session;
	const page = context.document.pages.find((candidate) => candidate.id === stage.pageId);
	if (!page) return session;

	const next = resolveMenuNeighbor(pageButtons(page), stage.focusedButtonId, direction);
	if (!next || next === stage.focusedButtonId) {
		return session.notice === null ? session : { ...session, notice: null };
	}

	return { stage: { ...stage, focusedButtonId: next }, notice: null };
}

export function focusButton(
	session: DiscPreviewSession,
	buttonId: string
): DiscPreviewSession {
	const stage = session.stage;
	if (stage.kind !== 'menu') return session;
	return { stage: { ...stage, focusedButtonId: buttonId }, notice: null };
}

function enterDestination(
	context: DiscNavigationContext,
	destination: PendingDestination
): DiscPreviewSession {
	if (destination.kind === 'menu') {
		return { stage: menuStage(context.document, destination.pageId), notice: null };
	}
	return {
		stage: {
			kind: 'film',
			filmId: destination.filmId,
			chapterId: destination.chapterId,
			queue: destination.queue
		},
		notice: null
	};
}

/** Resolve one action into the destination it hands the player. */
function destinationForAction(
	action: MenuButtonAction,
	context: DiscNavigationContext
): { destination: PendingDestination } | { notice: string } {
	const { document, filmIds } = context;

	switch (action.type) {
		case 'play_all': {
			const [first, ...rest] = filmIds;
			return first
				? { destination: { kind: 'film', filmId: first, chapterId: null, queue: rest } }
				: { notice: 'There are no films on the disc yet.' };
		}
		case 'play_film':
			return filmIds.includes(action.filmId)
				? { destination: { kind: 'film', filmId: action.filmId, chapterId: null, queue: [] } }
				: { notice: 'This button opens a film that is no longer on the disc.' };
		case 'play_chapter':
			return filmIds.includes(action.filmId)
				? {
						destination: {
							kind: 'film',
							filmId: action.filmId,
							chapterId: action.chapterId,
							queue: []
						}
					}
				: { notice: 'This button opens a chapter that no longer exists.' };
		case 'navigate_page':
			return document.pages.some((page) => page.id === action.pageId)
				? { destination: { kind: 'menu', pageId: action.pageId } }
				: { notice: 'This button opens a menu page that no longer exists.' };
		case 'back':
			// DVD parity: one fixed jump to the disc's root menu.
			return { destination: { kind: 'menu', pageId: document.mainPageId } };
		case 'unassigned_film':
			return { notice: action.reason };
		default: {
			const exhaustive: never = action;
			return exhaustive;
		}
	}
}

/** Activate the focused button. */
export function activateFocused(
	session: DiscPreviewSession,
	context: DiscNavigationContext,
	buttonId?: string
): DiscPreviewSession {
	const stage = session.stage;
	if (stage.kind !== 'menu') return session;

	const page = context.document.pages.find((candidate) => candidate.id === stage.pageId);
	if (!page) return session;

	const targetId = buttonId ?? stage.focusedButtonId;
	const button = pageButtons(page).find((candidate) => candidate.id === targetId);
	if (!button) return session;

	const resolved = destinationForAction(button.action, context);
	if ('notice' in resolved) {
		return {
			stage: { ...stage, focusedButtonId: button.id },
			notice: resolved.notice
		};
	}

	if (button.transition) {
		return {
			stage: { kind: 'transition', clip: button.transition, pending: resolved.destination },
			notice: null
		};
	}

	return enterDestination(context, resolved.destination);
}

/** A transition clip finished (or was skipped). */
export function completeTransition(
	session: DiscPreviewSession,
	context: DiscNavigationContext
): DiscPreviewSession {
	const stage = session.stage;
	if (stage.kind !== 'transition') return session;
	return enterDestination(context, stage.pending);
}

/**
 * A film reached its end.
 *
 * A play-all queue continues to the next film; otherwise the player returns to
 * the main menu, which is what `call vmgm menu` does at the end of a title.
 */
export function completeFilm(
	session: DiscPreviewSession,
	context: DiscNavigationContext
): DiscPreviewSession {
	const stage = session.stage;
	if (stage.kind !== 'film') return session;

	const [next, ...rest] = stage.queue;
	if (next) {
		return {
			stage: { kind: 'film', filmId: next, chapterId: null, queue: rest },
			notice: null
		};
	}

	if (!context.document.enabled) {
		return session.notice === null ? session : { ...session, notice: null };
	}

	return mainMenu(context.document);
}

/**
 * The remote's Top Menu key.
 *
 * Labelled Top Menu because that is the key with defined DVD-Video behaviour:
 * it jumps to the disc's root menu. A player's separate Menu/Root key is
 * title-scoped and varies between players.
 */
export function returnToMenu(
	session: DiscPreviewSession,
	context: DiscNavigationContext
): DiscPreviewSession {
	if (!context.document.enabled) return session;
	return mainMenu(context.document);
}

/** The current stage’s focused button, when present. */
export function focusedButton(
	session: DiscPreviewSession,
	document: MenuDocumentState
): MenuButtonElement | null {
	const stage = session.stage;
	if (stage.kind !== 'menu') return null;
	const page = document.pages.find((candidate) => candidate.id === stage.pageId);
	if (!page) return null;
	return pageButtons(page).find((button) => button.id === stage.focusedButtonId) ?? null;
}
