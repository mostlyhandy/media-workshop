/**
 * Canonical menu experience types.
 *
 * Every persisted shape is anchored to the versioned menu contract. The editor
 * adds exactly one derived concept — `MenuElement` — which unifies a page's DVD
 * buttons and its decorative custom elements into one stage-editable list.
 *
 * `WorkspaceMenuCustomElement` is an *exact* discriminated union: a text element
 * has text and text styles, an image has a file or a semantic source and no
 * styles at all, and a shape has only fill and opacity. That exactness is the
 * point, so the editor mirrors it as an intersection of a shared geometry base
 * with each variant rather than widening it behind an interface. Every access to
 * `text`, `imagePath`, `mediaSource`, or `styles` must narrow on `type` first.
 */

import {
  DVD_MENU_LIMITS,
  stillMotions,
  type WorkspaceMenuAudio,
  type WorkspaceMenuBackground,
  type WorkspaceMenuButtonAction,
  type WorkspaceMenuButtonConfig,
  type WorkspaceMenuButtonNavigation,
  type WorkspaceMenuButtonShape,
  type WorkspaceMenuButtonStyle,
  type WorkspaceMenuConfigView,
  type WorkspaceMenuCustomElement,
  type WorkspaceMenuDvdStateStyle,
  type WorkspaceMenuMediaSource,
  type WorkspaceMenuOutlineConfig,
  type WorkspaceMenuPage,
  type WorkspaceMenuPageKind,
  type WorkspaceMenuShadowConfig,
  type WorkspaceMenuShapeElementStyles,
  type WorkspaceMenuStillMotion,
  type WorkspaceMenuTextElementStyles,
  type WorkspaceMenuTitleConfig,
  type WorkspaceMenuVideoClip
} from './menuContract';

/** The whole persisted menu experience: first play plus every authored page. */
export type MenuConfig = WorkspaceMenuConfigView;
export type MenuPageConfig = WorkspaceMenuPage;
export type MenuPageKind = WorkspaceMenuPageKind;
export type MenuBackground = WorkspaceMenuBackground;
export type MenuStillMotion = WorkspaceMenuStillMotion;
/** Both bounds are required: menu media is never authored open-ended. */
export type MenuVideoClip = WorkspaceMenuVideoClip;
export type MenuAudio = WorkspaceMenuAudio;
export type MenuButtonConfig = WorkspaceMenuButtonConfig;
export type MenuButtonAction = WorkspaceMenuButtonAction;
/** Derived from the action union; the contract exports no separate type union. */
export type MenuButtonActionType = MenuButtonAction['type'];
export type MenuButtonNavigation = WorkspaceMenuButtonNavigation;
export type MenuButtonStyle = WorkspaceMenuButtonStyle;
export type MenuDvdStateStyle = WorkspaceMenuDvdStateStyle;
export type MenuCustomElement = WorkspaceMenuCustomElement;
export type MenuCustomElementType = WorkspaceMenuCustomElement['type'];
export type MenuTextStyles = WorkspaceMenuTextElementStyles;
export type MenuShapeStyles = WorkspaceMenuShapeElementStyles;
export type MenuMediaSource = WorkspaceMenuMediaSource;
export type MenuMediaSourceType = MenuMediaSource['type'];
export type TitleConfig = WorkspaceMenuTitleConfig;
export type ShadowConfig = WorkspaceMenuShadowConfig;
export type OutlineConfig = WorkspaceMenuOutlineConfig;
export type ButtonShape = WorkspaceMenuButtonShape;

export { DVD_MENU_LIMITS };

/**
 * Canonical persisted menu geometry, mirroring `MENU_DESIGN_WIDTH`/`HEIGHT`.
 * Output rasters apply pixel-aspect scaling later, so the editor never leaves
 * this coordinate system.
 */
export const MENU_DESIGN_SIZE = { width: 720, height: 480 } as const;

/**
 * DVD subpicture rectangles are expanded to whole interlaced scanline pairs at
 * export. Authoring on the same grid keeps the authored rectangle identical to
 * the burned one. Sourced from the menu contract, never redeclared.
 */
export const MENU_SCANLINE_PAIR = DVD_MENU_LIMITS.interlacedScanlinePair;

/** Every button shape the authoring backend can raster. */
export const AUTHORABLE_BUTTON_SHAPES = ['rectangle', 'rounded', 'circle'] as const;
export type AuthorableButtonShape = (typeof AUTHORABLE_BUTTON_SHAPES)[number];

export function isAuthorableButtonShape(value: string): value is AuthorableButtonShape {
  return (AUTHORABLE_BUTTON_SHAPES as readonly string[]).includes(value);
}

/**
 * The weights the editor offers.
 *
 * The contract also carries `light`, but the renderer resolves it to a real
 * light face only when one is installed, so the editor stays on the two faces
 * every bundled DVD family provides rather than authoring a weight that would
 * silently fall back.
 */
export const AUTHORABLE_FONT_WEIGHTS = ['normal', 'bold'] as const;
export type AuthorableFontWeight = (typeof AUTHORABLE_FONT_WEIGHTS)[number];

export function isAuthorableFontWeight(value: string): value is AuthorableFontWeight {
  return (AUTHORABLE_FONT_WEIGHTS as readonly string[]).includes(value);
}

/** Still-background motion treatments the authoring backend can render. */
export const MENU_STILL_MOTIONS = stillMotions;

/**
 * Default DVD state colours.
 *
 * Focused and activated must differ: they are two separate subpicture bitmaps,
 * and identical colours make a button press invisible on a television.
 */
export const DEFAULT_DVD_STATES: MenuDvdStateStyle = {
  focusedColor: '#ffcc66',
  activatedColor: '#ff8a3d'
};

export function normalizeHexColor(value: string | undefined, fallback: string): string {
  const candidate = (value ?? '').trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(candidate) ? candidate : fallback;
}

/** True when the two DVD state colours are visually distinguishable. */
export function hasDistinctDvdStates(states: MenuDvdStateStyle): boolean {
  return (
    normalizeHexColor(states.focusedColor, DEFAULT_DVD_STATES.focusedColor) !==
    normalizeHexColor(states.activatedColor, DEFAULT_DVD_STATES.activatedColor)
  );
}

/** Which persisted list an editor element belongs to. */
export type MenuElementSlot = 'button' | 'decor';

export interface MenuButtonElement extends WorkspaceMenuButtonConfig {
  slot: 'button';
  zIndex: number;
}

/** Geometry every decorative element carries, regardless of variant. */
interface MenuDecorBase {
  slot: 'decor';
  id: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
}

export type MenuTextElement = MenuDecorBase & {
  type: 'text';
  text: string;
  styles?: MenuTextStyles;
};

export type MenuImageElement = MenuDecorBase & {
  type: 'image';
  imagePath?: string;
  rotation?: number;
  frame?: 'plain' | 'print' | 'tape';
  mediaSource?: MenuMediaSource;
};

export type MenuShapeElement = MenuDecorBase & {
  type: 'shape';
  styles?: MenuShapeStyles;
};

export type MenuDecorElement = MenuTextElement | MenuImageElement | MenuShapeElement;

export type MenuElement = MenuButtonElement | MenuDecorElement;

/**
 * Presentation-level element kind.
 *
 * Semantic media elements are persisted as `image` custom elements carrying a
 * `mediaSource`; the discriminant lives on that source, not on a parallel type.
 */
export type MenuElementKind =
  | 'button'
  | 'text'
  | 'shape'
  | 'image'
  | 'film_poster'
  | 'film_motion'
  | 'chapter_still';

export function menuElementKind(element: MenuElement): MenuElementKind {
  if (element.slot === 'button') return 'button';
  if (element.type === 'text') return 'text';
  if (element.type === 'shape') return 'shape';
  return element.mediaSource ? element.mediaSource.type : 'image';
}

export function isMenuButtonElement(element: MenuElement): element is MenuButtonElement {
  return element.slot === 'button';
}

export function isMenuDecorElement(element: MenuElement): element is MenuDecorElement {
  return element.slot === 'decor';
}

export function isMenuTextElement(element: MenuElement): element is MenuTextElement {
  return element.slot === 'decor' && element.type === 'text';
}

export function isMenuImageElement(element: MenuElement): element is MenuImageElement {
  return element.slot === 'decor' && element.type === 'image';
}

export function isMenuShapeElement(element: MenuElement): element is MenuShapeElement {
  return element.slot === 'decor' && element.type === 'shape';
}

/** The optional semantic source, carried by images. */
export function menuElementMediaSource(element: MenuElement): MenuMediaSource | null {
  return isMenuImageElement(element) ? (element.mediaSource ?? null) : null;
}

/** True for the semantic media elements that must sit below static artwork. */
export function isSemanticMediaElement(element: MenuElement): boolean {
  return menuElementMediaSource(element) !== null;
}

/**
 * Stacking plane.
 *
 * Semantic media is generated from film content and reads as backdrop, so it is
 * always composited below authored static artwork and buttons. Keeping this a
 * plane rather than a per-element z-index means an author can reorder freely
 * inside a plane without ever hiding a button behind a poster.
 */
export const MENU_ELEMENT_PLANES = { motion: -1, semantic: 0, static: 1 } as const;

export function menuElementPlane(element: MenuElement): number {
  // FFmpeg paints motion onto the backdrop before compositing the still artwork.
  if (menuElementMediaSource(element)?.type === 'film_motion') return MENU_ELEMENT_PLANES.motion;
  return isSemanticMediaElement(element)
    ? MENU_ELEMENT_PLANES.semantic
    : MENU_ELEMENT_PLANES.static;
}

/** The optional stage action, carried by buttons. */
export function menuElementAction(element: MenuElement): MenuButtonAction | null {
  return element.slot === 'button' ? element.action : null;
}

/** Live editor page. `elements` is the unified stage list for this page only. */
export interface MenuPageState {
  id: string;
  name: string;
  kind: MenuPageKind;
  filmId: string | null;
  durationUs: number;
  loopPlayback: boolean;
  background: MenuBackground;
  audio: MenuAudio | null;
  elements: MenuElement[];
  defaultFocusButtonId: string | null;
  fontFamily: string;
  fontSize: number;
  titleConfig: TitleConfig;
}

/** Live editor document for the whole menu experience. */
export interface MenuDocumentState {
  /** False until a menu has ever been authored, so an absent menu stays absent. */
  isConfigured: boolean;
  enabled: boolean;
  templateId: string | null;
  mainPageId: string;
  pages: MenuPageState[];
  firstPlay: MenuVideoClip | null;
}

export type MenuDocumentSnapshot = MenuDocumentState;

/** One selectable film target offered by the menu editor. */
export interface MenuFilmTarget {
  id: string;
  name: string;
  ordinal: number;
  /** Authored duration after trims and cuts, used to bound motion ranges. */
  authoredDurationUs: number;
  /**
   * Whether a poster frame is chosen *and* still points at retained footage.
   *
   * A `film_poster` media source is only saveable for such a film, so this is
   * what gates offering one. Defaults to `false` where unknown, because
   * refusing a poster that would have worked is recoverable and authoring one
   * that cannot be saved is not.
   */
  hasPosterFrame?: boolean;
}

/** One selectable chapter target within a film. */
export interface MenuChapterTarget {
  id: string;
  title: string;
  filmId: string;
  filmTimeUs: number;
}

export type MenuTargetState =
  | { kind: 'film'; filmId: string; name: string }
  | { kind: 'chapter'; filmId: string; chapterId: string; name: string }
  | { kind: 'page'; pageId: string; name: string }
  | { kind: 'play_all' }
  | { kind: 'back' }
  | { kind: 'unassigned'; reason: string }
  | { kind: 'broken'; detail: string };

export interface MenuTargetContext {
  readonly films: readonly MenuFilmTarget[];
  readonly chapters: readonly MenuChapterTarget[];
  readonly pages: readonly { id: string; name: string }[];
}

/**
 * Resolve a persisted action against live project state.
 *
 * A target that no longer exists resolves to `broken` rather than silently
 * falling back, so a repair is always visible instead of playing the wrong film.
 */
export function resolveMenuTarget(
  action: MenuButtonAction,
  context: MenuTargetContext
): MenuTargetState {
  switch (action.type) {
    case 'play_all':
      return { kind: 'play_all' };
    case 'back':
      return { kind: 'back' };
    case 'play_film': {
      const film = context.films.find((candidate) => candidate.id === action.filmId);
      return film
        ? { kind: 'film', filmId: film.id, name: film.name }
        : { kind: 'broken', detail: 'This button opens a film that is no longer on the disc.' };
    }
    case 'play_chapter': {
      const chapter = context.chapters.find(
        (candidate) => candidate.id === action.chapterId && candidate.filmId === action.filmId
      );
      return chapter
        ? {
            kind: 'chapter',
            filmId: chapter.filmId,
            chapterId: chapter.id,
            name: chapter.title
          }
        : { kind: 'broken', detail: 'This button opens a chapter that no longer exists.' };
    }
    case 'navigate_page': {
      const page = context.pages.find((candidate) => candidate.id === action.pageId);
      return page
        ? { kind: 'page', pageId: page.id, name: page.name }
        : { kind: 'broken', detail: 'This button opens a menu page that no longer exists.' };
    }
    case 'unassigned_film':
      return { kind: 'unassigned', reason: action.reason };
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}
