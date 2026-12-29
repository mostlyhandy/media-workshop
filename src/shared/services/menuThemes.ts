/**
 * Semantic adaptive menu themes.
 *
 * The locked contract persists concrete style values, not theme tokens, so a
 * theme is an authoring operation rather than a stored abstraction: applying one
 * writes real colors, fonts, and geometry that the menu rasterizer reproduces
 * exactly. `templateId` records which theme produced the current values.
 *
 * "Adaptive" means the same theme resolves differently by page kind, button
 * density, and element role — not that anything is computed at render time.
 */

import { DVD_MENU_FONT_FAMILIES } from '$lib/data/menu-fonts';
import type {
	MenuButtonStyle,
	MenuDocumentState,
	MenuElement,
	MenuPageState,
	TitleConfig
} from '$lib/types/menu.types';
import { pageButtons, normalizeButtonStyle, normalizeTitleConfig } from './menuExperienceDocument';

type DvdFontFamily = (typeof DVD_MENU_FONT_FAMILIES)[number];

/**
 * Semantic roles a theme assigns. Two focus colors at most, because the DVD
 * button-state palette group holds exactly two fill/border pairs.
 */
export interface MenuThemeTokens {
	readonly surface: string;
	readonly ink: string;
	readonly inkMuted: string;
	readonly buttonSurface: string;
	readonly buttonInk: string;
	readonly buttonEdge: string;
	/** Remote-focus colour: the highlight bitmap a player draws under the cursor. */
	readonly focus: string;
	/**
	 * Press colour: the select bitmap shown at the moment of activation.
	 * It must differ from `focus`, or a button press is invisible.
	 */
	readonly activate: string;
	readonly titleFamily: DvdFontFamily;
	readonly bodyFamily: DvdFontFamily;
	readonly titleSize: number;
	readonly bodySize: number;
	readonly radius: number;
	readonly borderWidth: number;
	readonly density: 'airy' | 'regular' | 'tight';
	readonly titleWeight: 'normal' | 'bold';
	readonly outline?: { color: string; width: number };
}

export interface MenuTheme {
	readonly id: string;
	readonly name: string;
	readonly description: string;
	readonly tokens: MenuThemeTokens;
}

export const MENU_THEMES: readonly MenuTheme[] = [
	{
		id: 'archive-ledger',
		name: 'Archive Ledger',
		description: 'Ruled cream stock and a stamped serif, like a catalogued family reel.',
		tokens: {
			surface: '#161310',
			ink: '#F4ECDD',
			inkMuted: '#C9BBA4',
			buttonSurface: '#241D16',
			buttonInk: '#F4ECDD',
			buttonEdge: '#C8934A',
			focus: '#E8A33D',
			activate: '#FFF0C9',
			titleFamily: 'Georgia',
			bodyFamily: 'Georgia',
			titleSize: 44,
			bodySize: 20,
			radius: 2,
			borderWidth: 2,
			density: 'regular',
			titleWeight: 'bold'
		}
	},
	{
		id: 'contact-sheet',
		name: 'Contact Sheet',
		description: 'Black margins and hard white rules, like a darkroom proof strip.',
		tokens: {
			surface: '#0B0B0B',
			ink: '#FFFFFF',
			inkMuted: '#B4B4B4',
			buttonSurface: '#141414',
			buttonInk: '#FFFFFF',
			buttonEdge: '#FFFFFF',
			focus: '#FFFFFF',
			activate: '#8A8A8A',
			titleFamily: 'Arial',
			bodyFamily: 'Arial',
			titleSize: 40,
			bodySize: 18,
			radius: 0,
			borderWidth: 2,
			density: 'tight',
			titleWeight: 'bold'
		}
	},
	{
		id: 'screening-room',
		name: 'Screening Room',
		description: 'Deep velvet and warm brass, like a private cinema card.',
		tokens: {
			surface: '#120E14',
			ink: '#F6E7C8',
			inkMuted: '#B9A67F',
			buttonSurface: '#1E1722',
			buttonInk: '#F6E7C8',
			buttonEdge: '#9C7B3F',
			focus: '#D8A94E',
			activate: '#F7E4B0',
			titleFamily: 'Times New Roman',
			bodyFamily: 'Georgia',
			titleSize: 46,
			bodySize: 20,
			radius: 6,
			borderWidth: 2,
			density: 'airy',
			titleWeight: 'bold',
			outline: { color: '#000000', width: 2 }
		}
	},
	{
		id: 'family-album',
		name: 'Family Album',
		description: 'Soft paper and rounded corners, like a photo-corner scrapbook page.',
		tokens: {
			surface: '#221A12',
			ink: '#FBF3E6',
			inkMuted: '#CDBBA3',
			buttonSurface: '#3A2C1E',
			buttonInk: '#FBF3E6',
			buttonEdge: '#E0B681',
			focus: '#F2C38B',
			activate: '#FFF6EA',
			titleFamily: 'Georgia',
			bodyFamily: 'Arial',
			titleSize: 42,
			bodySize: 19,
			radius: 12,
			borderWidth: 2,
			density: 'airy',
			titleWeight: 'bold'
		}
	},
	{
		id: 'field-notes',
		name: 'Field Notes',
		description: 'Typewriter labels on slate, like a documentary log sheet.',
		tokens: {
			surface: '#15181A',
			ink: '#E8EDEF',
			inkMuted: '#9EA9AE',
			buttonSurface: '#1F2427',
			buttonInk: '#E8EDEF',
			buttonEdge: '#5E9AA8',
			focus: '#69C7DA',
			activate: '#D7F2F8',
			titleFamily: 'Courier New',
			bodyFamily: 'Courier New',
			titleSize: 36,
			bodySize: 18,
			radius: 0,
			borderWidth: 2,
			density: 'regular',
			titleWeight: 'bold'
		}
	},
	{
		id: 'matinee',
		name: 'Matinee',
		description: 'Poster reds and condensed display type, like a Saturday bill.',
		tokens: {
			surface: '#1A0D0C',
			ink: '#FFF3E2',
			inkMuted: '#D3AE96',
			buttonSurface: '#331413',
			buttonInk: '#FFF3E2',
			buttonEdge: '#D9482F',
			focus: '#F2683F',
			activate: '#FFD3A6',
			titleFamily: 'Impact',
			bodyFamily: 'Arial',
			titleSize: 52,
			bodySize: 20,
			radius: 4,
			borderWidth: 3,
			density: 'tight',
			titleWeight: 'bold',
			outline: { color: '#000000', width: 2 }
		}
	}
];

export function findMenuTheme(themeId: string | null): MenuTheme | null {
	return MENU_THEMES.find((theme) => theme.id === themeId) ?? null;
}

/** Relative luminance, used to keep ink readable on an authored background. */
export function colorLuminance(hex: string): number {
	const normalized = hex.trim().replace('#', '');
	if (normalized.length < 6) return 0;
	const channel = (offset: number): number => {
		const value = Number.parseInt(normalized.slice(offset, offset + 2), 16) / 255;
		return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * channel(0) + 0.7152 * channel(2) + 0.0722 * channel(4);
}

/**
 * Button type shrinks as a page fills up, so a six-button page and a
 * thirty-button page both stay inside their rectangles.
 */
export function adaptiveBodySize(tokens: MenuThemeTokens, buttonCount: number): number {
	const base = tokens.bodySize;
	if (buttonCount > 24) return Math.max(12, base - 6);
	if (buttonCount > 12) return Math.max(13, base - 4);
	if (buttonCount > 8) return Math.max(14, base - 2);
	return base;
}

/** Chapter pages read as a subordinate level, so their title sits smaller. */
export function adaptiveTitleSize(tokens: MenuThemeTokens, page: MenuPageState): number {
	return page.kind === 'chapter' ? Math.max(24, Math.round(tokens.titleSize * 0.72)) : tokens.titleSize;
}

function themedTitle(theme: MenuTheme, page: MenuPageState): TitleConfig {
	const { tokens } = theme;
	return normalizeTitleConfig({
		...page.titleConfig,
		fontFamily: tokens.titleFamily,
		fontSize: adaptiveTitleSize(tokens, page),
		color: tokens.ink,
		weight: tokens.titleWeight,
		align: 'center',
		x: 50,
		y: tokens.density === 'airy' ? 12 : 9,
		outline: tokens.outline
			? { enabled: true, color: tokens.outline.color, width: tokens.outline.width }
			: undefined
	});
}

function themedButtonStyle(
	theme: MenuTheme,
	page: MenuPageState,
	buttonCount: number
): MenuButtonStyle {
	const { tokens } = theme;
	// A light authored background flips ink to the theme's surface color so the
	// label keeps contrast without leaving the theme's palette.
	const lightSurface = colorLuminance(page.background.color) > 0.5;

	return normalizeButtonStyle(
		{
			fontFamily: tokens.bodyFamily,
			fontSize: adaptiveBodySize(tokens, buttonCount),
			fontColor: lightSurface ? tokens.surface : tokens.buttonInk,
			fontWeight: 'normal',
			backgroundColor: lightSurface ? tokens.ink : tokens.buttonSurface,
			backgroundOpacity: 1,
			borderColor: tokens.buttonEdge,
			borderWidth: tokens.borderWidth,
			borderRadius: tokens.radius,
			padding: tokens.density === 'tight' ? 6 : 10,
			shape: tokens.radius === 0 ? 'rectangle' : 'rounded',
			// Two distinct subpicture colours, so a press is visible on a television.
			dvdStates: { focusedColor: tokens.focus, activatedColor: tokens.activate }
		},
		tokens.bodyFamily,
		adaptiveBodySize(tokens, buttonCount)
	);
}

/**
 * Apply a theme across every page.
 *
 * Backgrounds that carry authored media keep it — only a plain color surface is
 * restyled, so a chosen still or motion background is never silently replaced.
 */
export function applyMenuTheme(state: MenuDocumentState, theme: MenuTheme): MenuDocumentState {
	const pages = state.pages.map((page) => {
		const buttonCount = pageButtons(page).length;
		const hasAuthoredMedia = Boolean(page.background.imagePath || page.background.video);

		return {
			...page,
			fontFamily: theme.tokens.bodyFamily,
			fontSize: theme.tokens.bodySize,
			background: hasAuthoredMedia
				? page.background
				: { ...page.background, color: theme.tokens.surface },
			titleConfig: themedTitle(theme, page),
			elements: page.elements.map((element): MenuElement => {
				if (element.slot === 'button') {
					return { ...element, style: themedButtonStyle(theme, page, buttonCount) };
				}
				// Only text decoration carries type styling; images and shapes do not.
				if (element.type !== 'text') return element;
				return {
					...element,
					styles: {
						...element.styles,
						fontFamily: theme.tokens.bodyFamily,
						color: theme.tokens.inkMuted
					}
				};
			})
		};
	});

	return { ...state, isConfigured: true, templateId: theme.id, pages };
}
