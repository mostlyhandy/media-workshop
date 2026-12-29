import {
	DEFAULT_DVD_STATES,
	DVD_MENU_LIMITS,
	hasDistinctDvdStates,
	isAuthorableButtonShape,
	MENU_DESIGN_SIZE,
	menuElementAction,
	menuElementMediaSource,
	menuElementPlane,
	normalizeHexColor,
	resolveMenuTarget,
	type AuthorableButtonShape,
	type MenuButtonAction,
	type MenuButtonElement,
	type MenuButtonStyle,
	type MenuConfig,
	type MenuCustomElement,
	type MenuDecorElement,
	type MenuDocumentState,
	type MenuDvdStateStyle,
	type MenuElement,
	type MenuFilmTarget,
	type MenuImageElement,
	type MenuMediaSource,
	type MenuPageConfig,
	type MenuPageKind,
	type MenuPageState,
	type MenuShapeElement,
	type MenuShapeStyles,
	type MenuTargetContext,
	type MenuTextElement,
	type MenuTextStyles,
	type MenuVideoClip,
	type TitleConfig
} from '$lib/types/menu.types';
import { constrainMenuElement } from '$lib/utils/menu-geometry';

const DEFAULT_MAIN_PAGE_ID = 'main-menu';
const DEFAULT_PAGE_DURATION_US = 20_000_000;

export type MenuIdFactory = () => string;

const defaultIds: MenuIdFactory = () => crypto.randomUUID();

const DEFAULT_TITLE_CONFIG: TitleConfig = {
	text: 'Main Menu',
	fontFamily: 'Arial',
	fontSize: 36,
	color: '#ffffff',
	weight: 'bold',
	style: 'normal',
	align: 'center',
	x: 50,
	y: 10
};

/**
 * The renderer resolves `light` to a real light face only when one is
 * installed, so persisted weights stay at the two faces every bundled DVD
 * family provides.
 */
function discSafeFontWeight(weight: 'light' | 'normal' | 'bold' | undefined): 'normal' | 'bold' {
	return weight === 'bold' ? 'bold' : 'normal';
}

function authorableShape(shape: string | undefined): AuthorableButtonShape {
	// Narrowed by the shared guard rather than a cast, so a persisted value the
	// editor cannot offer falls back instead of being asserted into the union.
	return shape !== undefined && isAuthorableButtonShape(shape) ? shape : 'rounded';
}

function finite(value: number | undefined, fallback: number): number {
	return Number.isFinite(value) ? (value as number) : fallback;
}

function clampPageDurationUs(durationUs: number): number {
	if (!Number.isFinite(durationUs)) return DEFAULT_PAGE_DURATION_US;
	return Math.min(
		DVD_MENU_LIMITS.maxDurationUs,
		Math.max(DVD_MENU_LIMITS.minDurationUs, Math.round(durationUs))
	);
}

/** Authored length of a clip. Both bounds are required by the contract. */
function clipDurationUs(clip: { sourceInUs: number; sourceOutUs: number }): number {
	return Math.max(0, clip.sourceOutUs - clip.sourceInUs);
}

/** Keep a clip inside the contract's ceiling and the probed source length. */
function clampClipToDuration(
	clip: MenuVideoClip,
	maxDurationUs: number,
	sourceDurationUs: number | null = null
): MenuVideoClip {
	const limit =
		sourceDurationUs !== null && Number.isFinite(sourceDurationUs)
			? Math.max(1, Math.round(sourceDurationUs))
			: Number.POSITIVE_INFINITY;
	const sourceInUs = Math.max(0, Math.min(Math.round(clip.sourceInUs), limit - 1));
	const sourceOutUs = Math.max(
		sourceInUs + 1,
		Math.min(Math.round(clip.sourceOutUs), sourceInUs + maxDurationUs, limit)
	);
	return { path: clip.path, sourceInUs, sourceOutUs };
}

/**
 * The ceiling for one page background.
 *
 * A looping background restarts at its PGC cell boundary, so the contract caps
 * it far shorter than a play-once background.
 */
function backgroundDurationLimitUs(loopPlayback: boolean): number {
	return loopPlayback
		? DVD_MENU_LIMITS.maxLoopingBackgroundDurationUs
		: DVD_MENU_LIMITS.maxDurationUs;
}

export function normalizeTitleConfig(titleConfig?: Partial<TitleConfig> | null): TitleConfig {
	return {
		...DEFAULT_TITLE_CONFIG,
		...structuredClone(titleConfig ?? {}),
		text: titleConfig?.text ?? DEFAULT_TITLE_CONFIG.text,
		fontFamily: titleConfig?.fontFamily || DEFAULT_TITLE_CONFIG.fontFamily,
		fontSize: finite(titleConfig?.fontSize, DEFAULT_TITLE_CONFIG.fontSize),
		color: titleConfig?.color || DEFAULT_TITLE_CONFIG.color,
		weight: discSafeFontWeight(titleConfig?.weight),
		style: titleConfig?.style || DEFAULT_TITLE_CONFIG.style,
		align: titleConfig?.align || DEFAULT_TITLE_CONFIG.align,
		x: finite(titleConfig?.x, DEFAULT_TITLE_CONFIG.x),
		y: finite(titleConfig?.y, DEFAULT_TITLE_CONFIG.y)
	};
}

/**
 * Normalize the two DVD subpicture colours.
 *
 * They must differ, so an activated button is visibly distinct from a focused
 * one. When an authored pair collapses, the activated colour falls back to the
 * default rather than silently matching focus.
 */
function normalizeDvdStates(states?: Partial<MenuDvdStateStyle>): MenuDvdStateStyle {
	const focusedColor = normalizeHexColor(states?.focusedColor, DEFAULT_DVD_STATES.focusedColor);
	const requested = normalizeHexColor(
		states?.activatedColor,
		DEFAULT_DVD_STATES.activatedColor
	);
	const activatedColor =
		requested === focusedColor
			? focusedColor === DEFAULT_DVD_STATES.activatedColor
				? DEFAULT_DVD_STATES.focusedColor
				: DEFAULT_DVD_STATES.activatedColor
			: requested;

	return { focusedColor, activatedColor };
}

export function normalizeButtonStyle(
	style: Partial<MenuButtonStyle> | undefined,
	fontFamily = 'Arial',
	fontSize = 18
): MenuButtonStyle {
	return {
		fontFamily: style?.fontFamily || fontFamily,
		fontSize: finite(style?.fontSize, fontSize),
		fontColor: style?.fontColor || '#ffffff',
		fontWeight: discSafeFontWeight(style?.fontWeight),
		backgroundColor: style?.backgroundColor || '#333333',
		backgroundOpacity: Math.min(1, Math.max(0, finite(style?.backgroundOpacity, 1))),
		borderColor: style?.borderColor || '#ffffff',
		borderWidth: Math.max(0, finite(style?.borderWidth, 3)),
		borderRadius: Math.max(0, finite(style?.borderRadius, 4)),
		padding: Math.max(0, finite(style?.padding, 8)),
		shadow: style?.shadow ? structuredClone(style.shadow) : undefined,
		dvdStates: normalizeDvdStates(style?.dvdStates),
		shape: authorableShape(style?.shape)
	};
}

/** Text decoration carries only type fields; there is no border or padding. */
function normalizeTextStyles(styles: MenuTextStyles | undefined): MenuTextStyles | undefined {
	if (!styles) return undefined;
	return {
		fontSize: styles.fontSize,
		fontFamily: styles.fontFamily,
		color: styles.color,
		fontWeight: styles.fontWeight ? discSafeFontWeight(styles.fontWeight) : undefined,
		shadow: styles.shadow ? structuredClone(styles.shadow) : undefined
	};
}

/** A shape is an exact fill rectangle: colour and opacity, nothing else. */
function normalizeShapeStyles(styles: MenuShapeStyles | undefined): MenuShapeStyles | undefined {
	if (!styles) return undefined;
	return {
		backgroundColor: styles.backgroundColor,
		backgroundOpacity:
			styles.backgroundOpacity === undefined
				? undefined
				: Math.min(1, Math.max(0, styles.backgroundOpacity))
	};
}

export function unassignedAction(
	reason = 'This button is not linked to anything yet.'
): MenuButtonAction {
	// DVD authoring requires a non-empty reason for every unassigned action.
	return { type: 'unassigned_film', reason: reason.trim() || 'This button has no action yet.' };
}

export function createPage(options: {
	id: string;
	name: string;
	kind?: MenuPageKind;
	filmId?: string | null;
	titleText?: string;
}): MenuPageState {
	return {
		id: options.id,
		name: options.name,
		kind: options.kind ?? 'main',
		filmId: options.filmId ?? null,
		durationUs: DEFAULT_PAGE_DURATION_US,
		loopPlayback: true,
		background: { color: '#000000', motion: 'still' },
		audio: null,
		elements: [],
		defaultFocusButtonId: null,
		fontFamily: 'Arial',
		fontSize: 24,
		titleConfig: normalizeTitleConfig({ text: options.titleText ?? options.name })
	};
}

export function createDefaultDocument(): MenuDocumentState {
	return {
		isConfigured: false,
		enabled: false,
		templateId: null,
		mainPageId: DEFAULT_MAIN_PAGE_ID,
		pages: [
			createPage({ id: DEFAULT_MAIN_PAGE_ID, name: 'Main menu', titleText: 'Main Menu' })
		],
		firstPlay: null
	};
}

// ---------------------------------------------------------------------------
// Persisted conversion
// ---------------------------------------------------------------------------

function buttonFromConfig(
	button: MenuPageConfig['buttons'][number],
	index: number,
	page: MenuPageConfig
): MenuButtonElement {
	return constrainMenuElement<MenuButtonElement>({
		slot: 'button',
		id: button.id,
		thumbnailPath: button.thumbnailPath,
		thumbnailTimeUs: button.thumbnailTimeUs,
		label: button.label,
		x: button.x,
		y: button.y,
		width: button.width,
		height: button.height,
		zIndex: button.zIndex ?? index,
		style: normalizeButtonStyle(button.style, page.fontFamily, page.fontSize),
		action: structuredClone(button.action),
		navigation: structuredClone(button.navigation ?? {}),
		transition: button.transition
			? clampClipToDuration(button.transition, DVD_MENU_LIMITS.maxTransitionDurationUs)
			: undefined
	});
}

/**
 * Lift one persisted custom element into the stage list.
 *
 * The persisted union is exact, so each variant is rebuilt field by field; a
 * spread would smuggle fields across variants that the contract forbids.
 */
function decorFromConfig(
	element: MenuPageConfig['customElements'][number],
	index: number,
	offset: number
): MenuDecorElement {
	const base = {
		slot: 'decor' as const,
		id: element.id,
		x: element.x,
		y: element.y,
		width: element.width,
		height: element.height,
		zIndex: element.zIndex ?? offset + index
	};

	if (element.type === 'text') {
		return constrainMenuElement<MenuTextElement>({
			...base,
			type: 'text',
			text: element.text,
			styles: normalizeTextStyles(element.styles)
		});
	}

	if (element.type === 'shape') {
		return constrainMenuElement<MenuShapeElement>({
			...base,
			type: 'shape',
			styles: normalizeShapeStyles(element.styles)
		});
	}

	return constrainMenuElement<MenuImageElement>({
		...base,
		type: 'image',
		imagePath: element.imagePath,
		rotation: element.rotation,
		frame: element.frame,
		mediaSource: element.mediaSource ? structuredClone(element.mediaSource) : undefined
	});
}

function pageFromConfig(page: MenuPageConfig): MenuPageState {
	const buttons = page.buttons.map((button, index) => buttonFromConfig(button, index, page));
	const decor = (page.customElements ?? []).map((element, index) =>
		decorFromConfig(element, index, buttons.length)
	);
	const elements = normalizeElementPlanes([...buttons, ...decor]);
	const buttonIds = new Set(buttons.map((button) => button.id));

	return {
		id: page.id,
		name: page.name,
		kind: page.kind,
		filmId: page.filmId ?? null,
		durationUs: clampPageDurationUs(page.durationUs),
		loopPlayback: page.loopPlayback,
		background: {
			...page.background,
			// A looping page has a far shorter background ceiling than a play-once one.
			video: page.background.video
				? clampClipToDuration(
						page.background.video,
						backgroundDurationLimitUs(page.loopPlayback)
					)
				: undefined,
			motion: page.background.motion
		},
		audio: page.audio ? structuredClone(page.audio) : null,
		elements,
		defaultFocusButtonId:
			page.defaultFocusButtonId && buttonIds.has(page.defaultFocusButtonId)
				? page.defaultFocusButtonId
				: (buttons[0]?.id ?? null),
		fontFamily: page.fontFamily,
		fontSize: page.fontSize,
		titleConfig: normalizeTitleConfig(page.titleConfig)
	};
}

export function documentFromConfig(config: MenuConfig | null): MenuDocumentState {
	if (!config) return createDefaultDocument();

	const pages = config.pages.map(pageFromConfig);
	const resolvedPages = pages.length > 0 ? pages : createDefaultDocument().pages;
	const mainPageId = resolvedPages.some((page) => page.id === config.mainPageId)
		? config.mainPageId
		: resolvedPages[0]?.id ?? DEFAULT_MAIN_PAGE_ID;

	return {
		isConfigured: true,
		enabled: config.enabled,
		templateId: config.templateId,
		mainPageId,
		pages: resolvedPages,
		firstPlay: config.firstPlay
			? clampClipToDuration(config.firstPlay, DVD_MENU_LIMITS.maxFirstPlayDurationUs)
			: null
	};
}

/**
 * Re-stack a page so semantic media always composites below static artwork.
 *
 * Authors reorder freely inside a plane; the plane boundary itself is not
 * negotiable, so a generated poster can never end up covering a button.
 */
function normalizeElementPlanes(elements: readonly MenuElement[]): MenuElement[] {
	return [...elements]
		.map((element, sourceIndex) => ({ element, sourceIndex }))
		.sort((left, right) => {
			const plane = menuElementPlane(left.element) - menuElementPlane(right.element);
			if (plane !== 0) return plane;
			const z =
				(left.element.zIndex ?? left.sourceIndex) - (right.element.zIndex ?? right.sourceIndex);
			return z !== 0 ? z : left.sourceIndex - right.sourceIndex;
		})
		// Rebuilt per slot: spreading over the union directly would need a cast
		// that erases the discriminant.
		.map(({ element }, zIndex): MenuElement =>
			element.slot === 'button' ? { ...element, zIndex } : { ...element, zIndex }
		);
}

function pageToConfig(page: MenuPageState): MenuPageConfig {
	const ordered = normalizeElementPlanes(page.elements);
	const buttons = ordered.filter(
		(element): element is MenuButtonElement => element.slot === 'button'
	);
	const buttonIds = new Set(buttons.map((button) => button.id));

	return {
		id: page.id,
		name: page.name,
		kind: page.kind,
		filmId: page.filmId ?? undefined,
		durationUs: clampPageDurationUs(page.durationUs),
		loopPlayback: page.loopPlayback,
		background: {
			...page.background,
			/*
			 * Clamped on the way out as well as on the way in.
			 *
			 * Decoding already bounds a background to the ceiling for its loop
			 * mode, so encoding without the same bound made the document
			 * asymmetric: a save/load cycle silently shortened it, and the
			 * intervening persisted config described a background longer than the
			 * disc allows.
			 */
			video: page.background.video
				? clampClipToDuration(
						structuredClone(page.background.video),
						backgroundDurationLimitUs(page.loopPlayback)
					)
				: undefined,
			motion: page.background.motion
		},
		audio: page.audio ? structuredClone(page.audio) : undefined,
		buttons: buttons.map((button) => ({
			thumbnailPath: button.thumbnailPath,
			thumbnailTimeUs: button.thumbnailTimeUs,
			id: button.id,
			label: button.label,
			x: button.x,
			y: button.y,
			width: button.width,
			height: button.height,
			zIndex: button.zIndex,
			style: normalizeButtonStyle(button.style, page.fontFamily, page.fontSize),
			action: structuredClone(button.action),
			navigation: structuredClone(button.navigation ?? {}),
			transition: button.transition ? structuredClone(button.transition) : undefined
		})),
		// DVD authoring requires an explicit default focus whenever a page has buttons.
		defaultFocusButtonId:
			page.defaultFocusButtonId && buttonIds.has(page.defaultFocusButtonId)
				? page.defaultFocusButtonId
				: buttons[0]?.id,
		fontFamily: page.fontFamily,
		fontSize: page.fontSize,
		titleConfig: normalizeTitleConfig(page.titleConfig),
		customElements: ordered
			.filter((element): element is MenuDecorElement => element.slot === 'decor')
			.map((element) => decorToConfig(element))
	};
}

/** Persist one decorative element as the exact variant the contract defines. */
function decorToConfig(element: MenuDecorElement): MenuCustomElement {
	const base = {
		id: element.id,
		x: element.x,
		y: element.y,
		width: element.width,
		height: element.height,
		zIndex: element.zIndex
	};

	if (element.type === 'text') {
		return { ...base, type: 'text', text: element.text, styles: normalizeTextStyles(element.styles) };
	}
	if (element.type === 'shape') {
		return { ...base, type: 'shape', styles: normalizeShapeStyles(element.styles) };
	}
	return {
		...base,
		type: 'image',
		imagePath: element.imagePath,
		rotation: element.rotation,
		frame: element.frame,
		mediaSource: element.mediaSource ? structuredClone(element.mediaSource) : undefined
	};
}

export function documentToConfig(state: MenuDocumentState): MenuConfig {
	return {
		enabled: state.enabled,
		templateId: state.templateId,
		mainPageId: state.mainPageId,
		pages: state.pages.map(pageToConfig),
		firstPlay: state.firstPlay ? structuredClone(state.firstPlay) : undefined
	};
}

export function pageButtons(page: MenuPageState): MenuButtonElement[] {
	return page.elements
		.filter((element): element is MenuButtonElement => element.slot === 'button')
		.sort((left, right) => left.zIndex - right.zIndex);
}

export function nextZIndex(page: MenuPageState): number {
	return page.elements.reduce((highest, element) => Math.max(highest, element.zIndex + 1), 0);
}

/**
 * Re-derive a page's default focus after its buttons change.
 *
 * A page with buttons must always name one, and the named button must exist.
 */
export function reconcileDefaultFocus(page: MenuPageState): MenuPageState {
	const buttons = pageButtons(page);
	if (buttons.length === 0) {
		return page.defaultFocusButtonId === null ? page : { ...page, defaultFocusButtonId: null };
	}
	const stillPresent = buttons.some((button) => button.id === page.defaultFocusButtonId);
	if (stillPresent) return page;
	return { ...page, defaultFocusButtonId: buttons[0]?.id ?? null };
}

/**
 * Drop navigation overrides that no longer point at a button on the same page.
 * Authoring rejects a dangling override, so removal has to be part of the same edit.
 */
function reconcileNavigationOverrides(page: MenuPageState): MenuPageState {
	const buttonIds = new Set(pageButtons(page).map((button) => button.id));
	let pageChanged = false;

	const elements = page.elements.map((element) => {
		if (element.slot !== 'button') return element;
		const navigation = element.navigation ?? {};
		const next: MenuButtonElement['navigation'] = {};
		let elementChanged = false;

		for (const direction of ['up', 'down', 'left', 'right'] as const) {
			const target = navigation[direction];
			if (!target) continue;
			if (buttonIds.has(target) && target !== element.id) {
				next[direction] = target;
			} else {
				elementChanged = true;
			}
		}

		if (!elementChanged) return element;
		pageChanged = true;
		return { ...element, navigation: next };
	});

	return pageChanged ? { ...page, elements } : page;
}

/** Apply the per-page button invariants and the stacking plane in one pass. */
export function reconcilePage(page: MenuPageState): MenuPageState {
	const planed = normalizeElementPlanes(page.elements);
	const withPlanes =
		planed.length === page.elements.length &&
		planed.every((element, index) => element.id === page.elements[index]?.id)
			? page
			: { ...page, elements: planed };
	return reconcileDefaultFocus(reconcileNavigationOverrides(withPlanes));
}

// ---------------------------------------------------------------------------
// Experience-wide invariants
// ---------------------------------------------------------------------------

/** Page IDs reachable from the main page by following `navigate_page` actions. */
function reachablePageIds(state: MenuDocumentState): Set<string> {
	const byId = new Map(state.pages.map((page) => [page.id, page]));
	const reachable = new Set<string>();
	const queue = [state.mainPageId];

	while (queue.length > 0) {
		const pageId = queue.shift() as string;
		if (reachable.has(pageId)) continue;
		const page = byId.get(pageId);
		if (!page) continue;
		reachable.add(pageId);

		for (const element of page.elements) {
			const action = menuElementAction(element);
			if (action?.type === 'navigate_page') queue.push(action.pageId);
		}
	}

	return reachable;
}

/**
 * Pages that can no longer reach the main page.
 *
 * Reachability *into* a page is not the whole rule. A DVD viewer who is on a
 * page with no route home is stuck there, so the native shared validation also
 * requires an action path back: a `back` button, or a `navigate_page` chain that
 * eventually reaches one or reaches main directly.
 */
function pagesWithoutReturnPath(state: MenuDocumentState): string[] {
	const byId = new Map(state.pages.map((page) => [page.id, page]));
	const canReturn = new Set<string>([state.mainPageId]);

	// Fixpoint: a page returns if it has `back`, links to main, or links to a
	// page already known to return.
	for (;;) {
		let grew = false;
		for (const page of state.pages) {
			if (canReturn.has(page.id)) continue;
			const returns = page.elements.some((element) => {
				const action = menuElementAction(element);
				if (action?.type === 'back') return true;
				return action?.type === 'navigate_page' && canReturn.has(action.pageId);
			});
			if (returns) {
				canReturn.add(page.id);
				grew = true;
			}
		}
		if (!grew) break;
	}

	return state.pages
		.filter((page) => byId.has(page.id) && !canReturn.has(page.id))
		.map((page) => page.id);
}

/**
 * Text the contract requires to be non-empty.
 *
 * Authoring rejects a save whose page name is blank, so a whitespace-only rename is
 * refused at the mutation boundary rather than becoming a save failure the
 * author cannot connect to what they typed.
 */
function isBlankText(value: string): boolean {
	return value.trim().length === 0;
}

/** Apply an explicit, already-confirmed page removal plus its descendants. */
export function applyPageRemoval(
	state: MenuDocumentState,
	pageIds: readonly string[]
): MenuDocumentState {
	const removing = new Set(pageIds);
	if (removing.size === 0) return state;

	return {
		...state,
		pages: state.pages
			.filter((page) => !removing.has(page.id))
			.map((page) =>
				reconcilePage({
					...page,
					elements: page.elements.filter((element) => {
						const action = menuElementAction(element);
						return !(action?.type === 'navigate_page' && removing.has(action.pageId));
					})
				})
			)
	};
}

interface MenuInvariantViolation {
	readonly code:
		| 'page_unreachable'
		| 'page_cannot_return'
		| 'page_missing_button'
		| 'page_name_blank'
		| 'text_element_blank'
		| 'button_label_blank'
		| 'page_over_button_budget'
		| 'page_missing_default_focus'
		| 'chapter_page_missing_film'
		| 'unassigned_action'
		| 'broken_action'
		| 'film_poster_without_frame'
		| 'chapter_still_not_playable'
		| 'too_many_state_palettes'
		| 'indistinct_dvd_states'
		| 'audio_fades_exceed_duration'
		| 'looping_background_too_long'
		| 'first_play_too_long'
		| 'transition_too_long'
		| 'program_chain_limit_exceeded'
		| 'page_limit_exceeded';
	readonly pageId: string | null;
	readonly elementId: string | null;
	readonly message: string;
}

/**
 * Report everything that would make `save_project_workspace_view` reject this
 * document, plus the authoring rules the editor enforces on top of it.
 *
 * `context` is optional because page/button structure is checkable without live
 * project state; passing it additionally resolves targets that no longer exist.
 */
export function collectMenuInvariantViolations(
	state: MenuDocumentState,
	context?: MenuTargetContext
): MenuInvariantViolation[] {
	const violations: MenuInvariantViolation[] = [];
	if (!state.enabled) return violations;

	const reachable = reachablePageIds(state);
	// Reaching a page is only half the rule; the native shared validation also
	// requires a route home, or a viewer is stranded on it.
	const stuck = new Set(pagesWithoutReturnPath(state));
	const targetContext: MenuTargetContext | null = context
		? { ...context, pages: state.pages.map((page) => ({ id: page.id, name: page.name })) }
		: null;

	if (state.pages.length > DVD_MENU_LIMITS.maxPages) {
		violations.push({
			code: 'page_limit_exceeded',
			pageId: null,
			elementId: null,
			message: `This menu has ${state.pages.length} pages, over the DVD limit of ${DVD_MENU_LIMITS.maxPages}.`
		});
	}

	if (
		state.firstPlay &&
		clipDurationUs(state.firstPlay) > DVD_MENU_LIMITS.maxFirstPlayDurationUs
	) {
		violations.push({
			code: 'first_play_too_long',
			pageId: null,
			elementId: null,
			message: `The opening clip is longer than the ${Math.round(DVD_MENU_LIMITS.maxFirstPlayDurationUs / 1_000_000)} second limit.`
		});
	}

	const chains = menuProgramChainUsage(state, context?.films.length ?? 0);
	if (chains.total > chains.limit) {
		violations.push({
			code: 'program_chain_limit_exceeded',
			pageId: null,
			elementId: null,
			message: `This disc needs ${chains.total} program chains — ${chains.pages} pages, ${chains.firstPlay} opening clip, ${chains.transitions} transitions, and ${chains.filmRouters} films — over the DVD limit of ${chains.limit}.`
		});
	}

	for (const page of state.pages) {
		const buttons = pageButtons(page);

		if (
			page.background.video &&
			clipDurationUs(page.background.video) > backgroundDurationLimitUs(page.loopPlayback)
		) {
			const limitSeconds = Math.round(backgroundDurationLimitUs(page.loopPlayback) / 1_000_000);
			violations.push({
				code: 'looping_background_too_long',
				pageId: page.id,
				elementId: null,
				message: `The moving background on “${page.name}” is longer than the ${limitSeconds} second limit for a ${page.loopPlayback ? 'looping' : 'play-once'} page.`
			});
		}

		for (const button of buttons) {
			if (
				button.transition &&
				clipDurationUs(button.transition) > DVD_MENU_LIMITS.maxTransitionDurationUs
			) {
				violations.push({
					code: 'transition_too_long',
					pageId: page.id,
					elementId: button.id,
					message: `The transition on “${button.label}” is longer than the ${Math.round(DVD_MENU_LIMITS.maxTransitionDurationUs / 1_000_000)} second limit.`
				});
			}
		}

		if (page.id !== state.mainPageId && !reachable.has(page.id)) {
			violations.push({
				code: 'page_unreachable',
				pageId: page.id,
				elementId: null,
				message: `“${page.name}” cannot be opened from the main menu.`
			});
		}

		if (stuck.has(page.id)) {
			violations.push({
				code: 'page_cannot_return',
				pageId: page.id,
				elementId: null,
				message: `“${page.name}” has no way back to the main menu, so a viewer would be stuck on it. Add a Back button.`
			});
		}

		if (buttons.length === 0) {
			violations.push({
				code: 'page_missing_button',
				pageId: page.id,
				elementId: null,
				message: `“${page.name}” has no buttons, so a viewer could not do anything on it.`
			});
		}

		// The contract requires a non-empty page name; parity with the mutation
		// boundary so a blank one is reported rather than failing the save.
		if (isBlankText(page.name)) {
			violations.push({
				code: 'page_name_blank',
				pageId: page.id,
				elementId: null,
				message: 'A menu page needs a name.'
			});
		}

		for (const element of page.elements) {
			// A blank text element rasterizes to nothing, and a blank button label
			// gives the viewer an unlabelled target. Both are refused at the
			// mutation boundary; reported here for parity.
			if (element.slot === 'decor' && element.type === 'text' && isBlankText(element.text)) {
				violations.push({
					code: 'text_element_blank',
					pageId: page.id,
					elementId: element.id,
					message: `A text element on “${page.name}” is empty, so nothing would be drawn.`
				});
			}
			if (element.slot === 'button' && isBlankText(element.label)) {
				violations.push({
					code: 'button_label_blank',
					pageId: page.id,
					elementId: element.id,
					message: `A button on “${page.name}” has no label, so a viewer could not tell what it does.`
				});
			}
		}

		if (buttons.length > DVD_MENU_LIMITS.maxButtonsPerPage) {
			violations.push({
				code: 'page_over_button_budget',
				pageId: page.id,
				elementId: null,
				message: `“${page.name}” has ${buttons.length} buttons, over the DVD limit of ${DVD_MENU_LIMITS.maxButtonsPerPage} per page.`
			});
		}

		if (buttons.length > 0 && !buttons.some((button) => button.id === page.defaultFocusButtonId)) {
			violations.push({
				code: 'page_missing_default_focus',
				pageId: page.id,
				elementId: null,
				message: `“${page.name}” needs a button to be focused when it opens.`
			});
		}

		if (page.kind === 'chapter' && !page.filmId) {
			violations.push({
				code: 'chapter_page_missing_film',
				pageId: page.id,
				elementId: null,
				message: `“${page.name}” is a chapter page but is not linked to a film.`
			});
		}

		if (page.audio) {
			const fades = page.audio.fadeInUs + page.audio.fadeOutUs;
			if (fades > page.durationUs) {
				violations.push({
					code: 'audio_fades_exceed_duration',
					pageId: page.id,
					elementId: null,
					message: `Audio fades on “${page.name}” are longer than the page itself.`
				});
			}
		}

		/*
		 * A poster source is only valid for a film that has a poster frame, which
		 * is the one media-source rule the author can break without touching the
		 * menu at all: clearing a poster in Content, or trimming away the footage
		 * it pointed at, invalidates every poster element pointing at that film.
		 * Reported here so it can be found and repaired, rather than surfacing as
		 * a save failure naming an element ID that is invisible on screen.
		 */
		if (targetContext) {
			for (const element of page.elements) {
				const source = menuElementMediaSource(element);
				if (!source) continue;
				const film = targetContext.films.find((candidate) => candidate.id === source.filmId);

				if (source.type === 'film_poster' && film && !film.hasPosterFrame) {
					violations.push({
						code: 'film_poster_without_frame',
						pageId: page.id,
						elementId: element.id,
						message: `A poster on “${page.name}” points at “${film.name}”, which has no poster frame chosen. Pick one in Content, or remove the poster.`
					});
				}

				/*
				 * A chapter inside removed footage is parked, not deleted: the still
				 * is unauthorable now but a restore in Trim brings it back, so this
				 * is reported for repair rather than reconciled away.
				 */
				if (source.type === 'chapter_still' && film) {
					const playable = targetContext.chapters.some(
						(candidate) => candidate.id === source.chapterId && candidate.filmId === source.filmId
					);
					if (!playable) {
						violations.push({
							code: 'chapter_still_not_playable',
							pageId: page.id,
							elementId: element.id,
							message: `A chapter picture on “${page.name}” points at a chapter of “${film.name}” that is not on the disc. Restore that section in Trim, or remove the picture.`
						});
					}
				}
			}
		}

		for (const element of page.elements) {
			const action = menuElementAction(element);
			if (!action) continue;
			if (action.type === 'unassigned_film') {
				violations.push({
					code: 'unassigned_action',
					pageId: page.id,
					elementId: element.id,
					message: action.reason
				});
				continue;
			}
			if (!targetContext) continue;
			const target = resolveMenuTarget(action, targetContext);
			if (target.kind === 'broken') {
				violations.push({
					code: 'broken_action',
					pageId: page.id,
					elementId: element.id,
					message: target.detail
				});
			}
		}

		for (const button of buttons) {
			if (!hasDistinctDvdStates(button.style.dvdStates)) {
				violations.push({
					code: 'indistinct_dvd_states',
					pageId: page.id,
					elementId: button.id,
					message: `“${button.label}” uses the same colour when focused and when pressed, so a viewer cannot see it activate.`
				});
			}
		}

		const palettes = new Set(
			buttons.map(
				(button) => `${button.style.dvdStates.focusedColor}/${button.style.dvdStates.activatedColor}`
			)
		);
		if (palettes.size > DVD_MENU_LIMITS.maxStatePalettes) {
			violations.push({
				code: 'too_many_state_palettes',
				pageId: page.id,
				elementId: null,
				message: `“${page.name}” uses ${palettes.size} different focus and press colour pairs; a DVD page allows ${DVD_MENU_LIMITS.maxStatePalettes}.`
			});
		}
	}

	return violations;
}

// ---------------------------------------------------------------------------
// Element construction
// ---------------------------------------------------------------------------

const BUTTON_SIZE = { width: 240, height: 56 } as const;

/** Place a new element where it does not cover the previous one. */
function nextPlacement(
	page: MenuPageState,
	width: number,
	height: number,
	gap: number
): { x: number; y: number } {
	const last = page.elements.at(-1);
	if (!last) {
		return { x: Math.round((MENU_DESIGN_SIZE.width - width) / 2), y: 140 };
	}

	let x = last.x;
	let y = last.y + last.height + gap;

	if (y + height > MENU_DESIGN_SIZE.height - 40) {
		x = last.x + last.width + gap * 2;
		y = 140;
	}
	if (x + width > MENU_DESIGN_SIZE.width - 20) {
		x = 40;
		y = 140;
	}
	return { x, y };
}

export function createButtonElement(
	page: MenuPageState,
	options: {
		label: string;
		action: MenuButtonAction;
		id?: string;
		gap?: number;
		style?: Partial<MenuButtonStyle>;
		/** Drop point in design space; omitted, the element auto-places. */
		at?: { x: number; y: number };
	},
	ids: MenuIdFactory = defaultIds
): MenuButtonElement {
	const placement =
		options.at ??
		nextPlacement(page, BUTTON_SIZE.width, BUTTON_SIZE.height, options.gap ?? 16);
	return constrainMenuElement<MenuButtonElement>({
		slot: 'button',
		id: options.id ?? `button-${ids()}`,
		label: options.label,
		x: placement.x,
		y: placement.y,
		width: BUTTON_SIZE.width,
		height: BUTTON_SIZE.height,
		zIndex: nextZIndex(page),
		style: normalizeButtonStyle(options.style, page.fontFamily, 18),
		action: structuredClone(options.action),
		navigation: {}
	});
}

/** Exactly what an author can ask for when placing decoration. */
/**
 * UI-only placement metadata.
 *
 * `at` is where the author clicked. It is never persisted — the resulting
 * element's x/y are — so it rides along with the request rather than living in
 * the contract shape.
 */
interface MenuDecorPlacement {
	at?: { x: number; y: number };
}

type MenuDecorRequest = MenuDecorPlacement &
	(
		| { type: 'text'; text: string; styles?: MenuTextStyles }
		| { type: 'shape'; styles?: MenuShapeStyles }
		| { type: 'image'; imagePath?: string; mediaSource?: MenuMediaSource }
	);

export function createDecorElement(
	page: MenuPageState,
	request: MenuDecorRequest,
	options: {
		id?: string;
		width?: number;
		height?: number;
		/** Drop point in design space; omitted, the element auto-places. */
		at?: { x: number; y: number };
	} = {},
	ids: MenuIdFactory = defaultIds
): MenuDecorElement {
	const width = options.width ?? (request.type === 'text' ? 260 : 180);
	const height = options.height ?? (request.type === 'text' ? 44 : 135);
	const placement =
		options.at ?? request.at ?? nextPlacement(page, width, height, 16);
	const base = {
		slot: 'decor' as const,
		id: options.id ?? `element-${ids()}`,
		x: placement.x,
		y: placement.y,
		width,
		height,
		zIndex: nextZIndex(page)
	};

	if (request.type === 'text') {
		return constrainMenuElement<MenuTextElement>({
			...base,
			type: 'text',
			text: request.text,
			styles: normalizeTextStyles(request.styles ?? { fontSize: 24, color: '#ffffff' })
		});
	}

	if (request.type === 'shape') {
		return constrainMenuElement<MenuShapeElement>({
			...base,
			type: 'shape',
			styles: normalizeShapeStyles(
				request.styles ?? { backgroundColor: '#ffffff', backgroundOpacity: 0.85 }
			)
		});
	}

	return constrainMenuElement<MenuImageElement>({
		...base,
		type: 'image',
		imagePath: request.imagePath,
		mediaSource: request.mediaSource
	});
}

/**
 * Every edit the inspector can make to one element.
 *
 * Tagged rather than a `Partial<MenuElement>`, because the persisted element
 * union is exact: a spread of loose fields could only be typed with a cast that
 * erases the discriminant and would happily write `text` onto a shape. Each
 * variant applies only to the elements that actually own the field, and an edit
 * aimed at the wrong variant is a no-op rather than a widened write.
 */
type MenuElementEdit =
	| { kind: 'geometry'; x?: number; y?: number; width?: number; height?: number }
	| { kind: 'label'; label: string }
	| { kind: 'buttonStyle'; style: Partial<MenuButtonStyle> }
	| { kind: 'text'; text: string }
	| { kind: 'textStyles'; styles: MenuTextStyles }
	| { kind: 'shapeStyles'; styles: MenuShapeStyles }
	| { kind: 'imagePath'; imagePath: string | undefined };

export function applyElementEdit(element: MenuElement, edit: MenuElementEdit): MenuElement {
	switch (edit.kind) {
		case 'geometry': {
			const geometry = {
				x: edit.x ?? element.x,
				y: edit.y ?? element.y,
				width: edit.width ?? element.width,
				height: edit.height ?? element.height
			};
			return constrainMenuElement({ ...element, ...geometry });
		}
		case 'label':
			return element.slot === 'button'
				? constrainMenuElement({ ...element, label: edit.label })
				: element;
		case 'buttonStyle':
			return element.slot === 'button'
				? constrainMenuElement({
						...element,
						style: normalizeButtonStyle(
							{ ...element.style, ...edit.style },
							element.style.fontFamily,
							element.style.fontSize
						)
					})
				: element;
		case 'text':
			return element.slot === 'decor' && element.type === 'text'
				? constrainMenuElement({ ...element, text: edit.text })
				: element;
		case 'textStyles':
			return element.slot === 'decor' && element.type === 'text'
				? constrainMenuElement({
						...element,
						styles: normalizeTextStyles({ ...element.styles, ...edit.styles })
					})
				: element;
		case 'shapeStyles':
			return element.slot === 'decor' && element.type === 'shape'
				? constrainMenuElement({
						...element,
						styles: normalizeShapeStyles({ ...element.styles, ...edit.styles })
					})
				: element;
		case 'imagePath':
			return element.slot === 'decor' && element.type === 'image'
				? constrainMenuElement({ ...element, imagePath: edit.imagePath })
				: element;
		default: {
			const exhaustive: never = edit;
			return exhaustive;
		}
	}
}

// ---------------------------------------------------------------------------
// Program-chain capacity
// ---------------------------------------------------------------------------

interface MenuProgramChainUsage {
	readonly pages: number;
	readonly firstPlay: number;
	readonly transitions: number;
	readonly filmRouters: number;
	readonly total: number;
	readonly limit: number;
	readonly remaining: number;
}

/**
 * Program chains the authored disc will need.
 *
 * DVD-Video allows 99 PGCs in the video manager. Each menu page is one, the
 * optional first-play clip is one, every authored button transition is its own
 * chain, and each film needs a router chain to enter and return correctly.
 */
function menuProgramChainUsage(
	state: MenuDocumentState,
	filmCount: number
): MenuProgramChainUsage {
	/*
	 * The dormant configuration counts.
	 *
	 * A disabled menu is still persisted in full, and turning it back on must not
	 * be able to overflow a disc the author was told had room. Counting a
	 * disabled menu as zero pages while still counting its film routers gave a
	 * hybrid number that matched neither the editor nor the save.
	 */
	const pages = state.pages.length;
	const firstPlay = state.firstPlay ? 1 : 0;
	const transitions = state.pages.reduce(
		(total, page) =>
			total + pageButtons(page).filter((button) => button.transition !== undefined).length,
		0
	);
	const filmRouters = filmCount;
	const total = pages + firstPlay + transitions + filmRouters;

	return {
		pages,
		firstPlay,
		transitions,
		filmRouters,
		total,
		limit: DVD_MENU_LIMITS.maxProgramChains,
		remaining: Math.max(0, DVD_MENU_LIMITS.maxProgramChains - total)
	};
}

/**
 * Give the main page a button per film, repairing placeholders first.
 *
 * Existing buttons keep their geometry, styling, and targets; unassigned
 * buttons are repaired in place before adding new geometry, so applying a
 * look never produces a duplicate row. Pure, so the atomic start can compose it
 * with a theme and the `enabled` flip into one candidate document.
 */
function reconcileFilmButtonsOnPage(
	page: MenuPageState,
	films: readonly MenuFilmTarget[],
	ids: MenuIdFactory = defaultIds
): MenuPageState {
	const targeted = new Set(
		pageButtons(page).flatMap((button) =>
			button.action.type === 'play_film' ? [button.action.filmId] : []
		)
	);
	const missing = films.filter((film) => !targeted.has(film.id));
	if (missing.length === 0) return page;

	let index = 0;
	const repaired = page.elements.map((element) => {
		if (element.slot !== 'button') return element;
		const film = missing[index];
		if (element.action.type !== 'unassigned_film' || !film) return element;
		index++;
		return {
			...element,
			label: film.name,
			action: { type: 'play_film' as const, filmId: film.id }
		};
	});

	let next: MenuPageState = { ...page, elements: repaired };
	for (const film of missing.slice(index)) {
		if (pageButtons(next).length >= DVD_MENU_LIMITS.maxButtonsPerPage) break;
		next = {
			...next,
			elements: [
				...next.elements,
				createButtonElement(
					next,
					{ label: film.name, action: { type: 'play_film', filmId: film.id } },
					ids
				)
			]
		};
	}
	return next;
}

/** The same reconciliation, applied to a document's main page. */
export function withReconciledFilmButtons(
	state: MenuDocumentState,
	films: readonly MenuFilmTarget[],
	ids: MenuIdFactory = defaultIds
): MenuDocumentState {
	return {
		...state,
		pages: state.pages.map((page) =>
			page.id === state.mainPageId
				? reconcilePage(reconcileFilmButtonsOnPage(page, films, ids))
				: page
		)
	};
}

/** Whether one more chain-consuming addition still fits. */
export function canAddProgramChains(
	state: MenuDocumentState,
	filmCount: number,
	additional: number
): boolean {
	return menuProgramChainUsage(state, filmCount).remaining >= additional;
}
