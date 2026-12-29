import { describe, expect, it } from 'vitest';
import type { MenuButtonAction, MenuDocumentState } from '$lib/types/menu.types';
import {
	activateFocused,
	completeFilm,
	completeFirstPlay,
	completeTransition,
	createDiscSession,
	focusedButton,
	moveFocus,
	returnToMenu,
	type DiscNavigationContext
} from './discPreviewMenuNavigation';
import {
	createButtonElement,
	createDefaultDocument,
	createPage,
	reconcileDefaultFocus,
	unassignedAction
} from './menuExperienceDocument';

let counter = 0;
const ids = () => `id-${++counter}`;

function addButton(
	state: MenuDocumentState,
	pageId: string,
	label: string,
	action: MenuButtonAction,
	transition?: { path: string; sourceInUs: number; sourceOutUs: number }
): MenuDocumentState {
	return {
		...state,
		pages: state.pages.map((page) => {
			if (page.id !== pageId) return page;
			const button = {
				...createButtonElement(page, { label, action }, ids),
				...(transition ? { transition } : {})
			};
			return reconcileDefaultFocus({ ...page, elements: [...page.elements, button] });
		})
	};
}

function baseDocument(): MenuDocumentState {
	counter = 0;
	const base = createDefaultDocument();
	return { ...base, isConfigured: true, enabled: true };
}

function context(document: MenuDocumentState, filmIds: string[] = ['film-1', 'film-2']) {
	return { document, filmIds } satisfies DiscNavigationContext;
}

describe('disc preview navigation', () => {
	it('starts on the first-play clip and then opens the main menu', () => {
		const document = {
			...baseDocument(),
			firstPlay: { path: '/intro.mp4', sourceInUs: 0, sourceOutUs: 4_000_000 }
		};
		const ctx = context(document);

		let session = createDiscSession(ctx);
		expect(session.stage.kind).toBe('first_play');

		session = completeFirstPlay(session, ctx);
		expect(session.stage).toMatchObject({ kind: 'menu', pageId: document.mainPageId });
	});

	it('plays straight through when the menu is switched off', () => {
		const document = { ...baseDocument(), enabled: false };
		const session = createDiscSession(context(document));

		expect(session.stage).toMatchObject({ kind: 'film', filmId: 'film-1' });
	});

	it('opens on the page default focus button', () => {
		let document = baseDocument();
		document = addButton(document, document.mainPageId, 'One', unassignedAction());
		document = addButton(document, document.mainPageId, 'Two', unassignedAction());

		const page = document.pages[0]!;
		document = {
			...document,
			pages: [{ ...page, defaultFocusButtonId: page.elements[1]!.id }]
		};

		const session = createDiscSession(context(document));
		expect(focusedButton(session, document)?.label).toBe('Two');
	});

	it('walks the remote graph without leaving the page', () => {
		let document = baseDocument();
		document = addButton(document, document.mainPageId, 'Top', unassignedAction());
		document = addButton(document, document.mainPageId, 'Bottom', unassignedAction());

		const ctx = context(document);
		let session = createDiscSession(ctx);
		const first = focusedButton(session, document)?.id;

		session = moveFocus(session, ctx, 'down');
		expect(focusedButton(session, document)?.id).not.toBe(first);

		session = moveFocus(session, ctx, 'up');
		expect(focusedButton(session, document)?.id).toBe(first);
	});

	it('plays every film in order for play-all and returns to the menu at the end', () => {
		let document = baseDocument();
		document = addButton(document, document.mainPageId, 'Play All', { type: 'play_all' });
		const ctx = context(document);

		let session = activateFocused(createDiscSession(ctx), ctx);
		expect(session.stage).toMatchObject({ kind: 'film', filmId: 'film-1' });

		session = completeFilm(session, ctx);
		expect(session.stage).toMatchObject({ kind: 'film', filmId: 'film-2' });

		session = completeFilm(session, ctx);
		expect(session.stage).toMatchObject({ kind: 'menu', pageId: document.mainPageId });
	});

	it('starts a chapter button at its chapter', () => {
		let document = baseDocument();
		document = addButton(document, document.mainPageId, 'Chapter 2', {
			type: 'play_chapter',
			filmId: 'film-1',
			chapterId: 'chapter-2'
		});
		const ctx = context(document);

		const session = activateFocused(createDiscSession(ctx), ctx);
		expect(session.stage).toMatchObject({
			kind: 'film',
			filmId: 'film-1',
			chapterId: 'chapter-2'
		});
	});

	it('sends Back to the main menu from a nested menu, as a DVD player does', () => {
		let document = baseDocument();
		const chapters = createPage({ id: 'page-chapters', name: 'Chapters', kind: 'chapter' });
		const deeper = createPage({ id: 'page-deeper', name: 'More chapters', kind: 'index' });
		document = { ...document, pages: [...document.pages, chapters, deeper] };
		document = addButton(document, document.mainPageId, 'Chapters', {
			type: 'navigate_page',
			pageId: 'page-chapters'
		});
		document = addButton(document, 'page-chapters', 'More', {
			type: 'navigate_page',
			pageId: 'page-deeper'
		});
		document = addButton(document, 'page-deeper', 'Back', { type: 'back' });

		const ctx = context(document);
		let session = activateFocused(createDiscSession(ctx), ctx);
		expect(session.stage).toMatchObject({ kind: 'menu', pageId: 'page-chapters' });

		session = activateFocused(session, ctx);
		expect(session.stage).toMatchObject({ kind: 'menu', pageId: 'page-deeper' });

		// Two levels deep, Back still lands on main: DVD-Video has no return stack.
		session = activateFocused(session, ctx);
		expect(session.stage).toMatchObject({ kind: 'menu', pageId: document.mainPageId });
	});

	it('returns to the main menu when a single film ends', () => {
		let document = baseDocument();
		const extra = createPage({ id: 'page-extra', name: 'More', kind: 'index' });
		document = { ...document, pages: [...document.pages, extra] };
		document = addButton(document, document.mainPageId, 'More', {
			type: 'navigate_page',
			pageId: 'page-extra'
		});
		document = addButton(document, 'page-extra', 'Parade', {
			type: 'play_film',
			filmId: 'film-1'
		});

		const ctx = context(document);
		let session = activateFocused(createDiscSession(ctx), ctx);
		session = activateFocused(session, ctx);
		expect(session.stage).toMatchObject({ kind: 'film', filmId: 'film-1' });

		// Launched from a sub-page, but a finished title calls the root menu.
		session = completeFilm(session, ctx);
		expect(session.stage).toMatchObject({ kind: 'menu', pageId: document.mainPageId });
	});

	it('plays a transition clip before the destination', () => {
		let document = baseDocument();
		const extra = createPage({ id: 'page-extra', name: 'More', kind: 'index' });
		document = { ...document, pages: [...document.pages, extra] };
		document = addButton(
			document,
			document.mainPageId,
			'More',
			{ type: 'navigate_page', pageId: 'page-extra' },
			{ path: '/wipe.mp4', sourceInUs: 0, sourceOutUs: 2_000_000 }
		);
		document = addButton(document, 'page-extra', 'Back', { type: 'back' });

		const ctx = context(document);
		let session = activateFocused(createDiscSession(ctx), ctx);
		expect(session.stage).toMatchObject({ kind: 'transition' });

		session = completeTransition(session, ctx);
		expect(session.stage).toMatchObject({ kind: 'menu', pageId: 'page-extra' });

		session = activateFocused(session, ctx);
		expect(session.stage).toMatchObject({ kind: 'menu', pageId: document.mainPageId });
	});

	it('reports a notice instead of playing when a target is gone', () => {
		let document = baseDocument();
		document = addButton(document, document.mainPageId, 'Missing', {
			type: 'play_film',
			filmId: 'film-gone'
		});
		const ctx = context(document);

		const session = activateFocused(createDiscSession(ctx), ctx);
		expect(session.stage.kind).toBe('menu');
		expect(session.notice).toMatch(/no longer on the disc/);
	});

	it('reports the authored reason for an unassigned button', () => {
		let document = baseDocument();
		document = addButton(
			document,
			document.mainPageId,
			'Nothing',
			unassignedAction('Choose a film for this button.')
		);
		const ctx = context(document);

		const session = activateFocused(createDiscSession(ctx), ctx);
		expect(session.notice).toBe('Choose a film for this button.');
	});

	it('sends the Top Menu key to the root menu from anywhere', () => {
		let document = baseDocument();
		document = addButton(document, document.mainPageId, 'Parade', {
			type: 'play_film',
			filmId: 'film-1'
		});
		const ctx = context(document);

		let session = activateFocused(createDiscSession(ctx), ctx);
		expect(session.stage.kind).toBe('film');

		session = returnToMenu(session, ctx);
		expect(session.stage).toMatchObject({ kind: 'menu', pageId: document.mainPageId });
	});
});
