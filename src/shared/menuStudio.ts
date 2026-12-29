import {
  createButtonElement,
  createDefaultDocument,
  createPage,
  documentToConfig,
  normalizeButtonStyle,
  normalizeTitleConfig,
  pageButtons,
  reconcilePage,
  withReconciledFilmButtons,
} from './services/menuExperienceDocument';
import { resolveMenuNavigationGraph } from './services/menuDirectionalNavigation';
import { constrainMenuElement } from './utils/menu-geometry';
import { designCollections, type MenuLook } from './types/menuContract';
import type { MenuButtonElement, MenuDocumentState, MenuFilmTarget, MenuPageState } from './types/menu.types';

// Title ink, accent, button fill, button ink, corner radius, title x/y (%) and size.
const treatments = {
  Alpine: ['#292620', '#ff5215', '#fff8e7', '#292620', 12, 30, 14, 110],
  Afterglow: ['#fff4db', '#ffc258', '#221917', '#fff8ed', 30, 50, 25, 90],
  Keepsake: ['#fffae9', '#fdd68a', '#fff9eb', '#30221b', 3, 50, 7, 50],
  'First edition': ['#342117', '#f5d192', '#30221e', '#fff1cb', 0, 24, 29, 55],
  'Silver screen': ['#ffffff', '#e4c892', '#111111', '#ffffff', 0, 50, 33, 43],
  Rushes: ['#fff1cc', '#f2863b', '#fff1cc', '#251e1a', 3, 50, 49, 62],
  'Side A': ['#fff1cc', '#bd4023', '#251e1a', '#fff1cc', 0, 21.5, 28, 61],
  Palace: ['#fff1cc', '#efaf42', '#421b26', '#ffdf95', 0, 50, 37, 68],
  Pacific: ['#fff1cc', '#ffb33b', '#ffd079', '#361944', 28, 50, 42, 75],
  'Air mail': ['#ffedcd', '#b44939', '#ffedcd', '#183a32', 2, 50, 36, 78],
  Vellum: ['#254b40', '#b08949', '#31584d', '#fff9e9', 25, 24, 28, 64],
  Champagne: ['#fff7e9', '#ffd995', '#ffddab', '#482237', 25, 50, 37, 72],
  Storybook: ['#1b4553', '#ed714b', '#1b4553', '#fff2cb', 12, 50, 31, 70],
  Album: ['#653427', '#aa4836', '#8a392b', '#fff6df', 3, 76, 29, 62],
  Atlas: ['#f5f5d9', '#f5c85b', '#f5c85b', '#133d3b', 2, 26, 26, 70],
  Riviera: ['#fffadf', '#ffb24a', '#fffadf', '#104761', 25, 50, 55, 69],
  Nocturne: ['#ff563c', '#ff563c', '#ff563c', '#150d14', 0, 50, 34, 94],
  Iris: ['#f6f5ff', '#aac7ff', '#d9e6ff', '#10162f', 25, 50, 50, 45],
  Headliner: ['#fff7f9', '#f854cd', '#b9fff7', '#1f133b', 0, 50, 36, 87],
  Recital: ['#fff2cc', '#efbd67', '#5e0e25', '#fff2cc', 3, 50, 39, 62],
  Velocity: ['#feffed', '#ddff20', '#ddff20', '#0a1421', 0, 50, 45, 80],
  Varsity: ['#fff6da', '#ed4b41', '#fff6da', '#13213c', 3, 75, 30, 54],
  'Field notes': ['#232b27', '#cd4b2c', '#283530', '#fff9ec', 0, 50, 55, 47],
  Dispatch: ['#fffbe9', '#ff7031', '#ff7031', '#161311', 0, 27, 23, 52],
  Tracking: ['#ffffff', '#46f8ff', '#272281', '#ffffff', 0, 50, 37, 61],
  Rewind: ['#292328', '#e55026', '#292328', '#fff5db', 5, 24, 26, 57],
  Quiet: ['#252627', '#ae583b', '#252627', '#ffffff', 25, 50, 37, 45],
  Obsidian: ['#f1ede5', '#e4bc77', '#161616', '#f1ede5', 0, 50, 42, 57],
} as const;

const collectionLooks = new Set<MenuLook>(Object.values(designCollections).flat());
const tracking: Partial<Record<MenuLook, number>> = {
  Nocturne: -.04, Iris: .26, Velocity: -.04, Tracking: .08, Quiet: .15,
};

export function styleButton(button: MenuButtonElement, look: MenuLook) {
  const [, , backgroundColor, fontColor, borderRadius] = treatments[look];
  const glass = ['Afterglow', 'Silver screen', 'Palace', 'Recital', 'Obsidian'].includes(look);
  return {
    ...button,
    style: {
      ...button.style,
      backgroundColor,
      fontColor,
      borderRadius,
      shape: borderRadius ? ('rounded' as const) : ('rectangle' as const),
      fontFamily: 'Arial',
      fontWeight: 'bold' as const,
      fontSize: 18,
      backgroundOpacity: glass ? 0.56 : 1,
      borderWidth: glass ? 2 : 0,
      borderColor: fontColor,
      padding: 3,
      dvdStates: { focusedColor: '#ff7327', activatedColor: '#ffe654' },
    },
  };
}

export function buttonGrid(index: number, count: number, look: MenuLook) {
  if (count <= 2) {
    if (['Vellum', 'Album', 'Atlas', 'Varsity', 'Dispatch', 'Rewind'].includes(look)) {
      const center = treatments[look][5] * 7.2;
      return { x: Math.round(center) - 109, y: 302 + index * 57, width: 218, height: 46 };
    }
    if (look === 'Side A') return { x: 45, y: 306 + index * 56, width: 220, height: 46 };
    if (look === 'Alpine' || look === 'First edition')
      return { x: 56, y: (look === 'Alpine' ? 336 : 302) + index * 54, width: 182, height: 46 };
    const footer = ['Keepsake', 'Riviera', 'Field notes'].includes(look);
    return {
      x: 360 - count * 97 + index * 194 + 6,
      y: footer ? 372 : look === 'Storybook' ? 282 : 336,
      width: 182,
      height: 46,
    };
  }
  const cols = count <= 4 ? 2 : count <= 12 ? 3 : count <= 20 ? 4 : 6;
  const rows = Math.ceil(count / cols);
  const step = Math.min(56, Math.floor(300 / rows / 2) * 2);
  const span = Math.floor(624 / cols);
  return {
    x: 54 + (index % cols) * span,
    y: 436 - (rows - Math.floor(index / cols)) * step,
    width: span - 12,
    height: step - 8,
  };
}

// Preserve authored destinations, navigation overrides, custom artwork and media.
export function composeLook(page: MenuPageState, look: MenuLook, filmId?: string): MenuPageState {
  const [color, accent, , , , x, y, fontSize] = treatments[look];
  const count = pageButtons(page).length;
  const compact = page.kind === 'chapter' || count > 4 ||
    (count > 2 && (look === 'Side A' || collectionLooks.has(look)));
  let index = 0;
  const background = page.background;
  const priorSpacing = background.look ? tracking[background.look] : undefined;
  return reconcilePage({
    ...page,
    background: {
      ...background,
      look,
      accent,
      filmId: background.imagePath || background.video ? undefined : (background.filmId ?? filmId),
      color:
        background.look || background.color === '#000000'
          ? look === 'Alpine'
            ? '#fbd782'
            : '#3c2a21'
          : background.color,
    },
    titleConfig: {
      ...page.titleConfig,
      color,
      fontFamily: 'Original',
      weight: 'bold',
      style: 'normal',
      align: 'center',
      tracking: page.titleConfig.tracking === priorSpacing ? tracking[look] : page.titleConfig.tracking,
      x: compact ? 50 : x,
      y: compact ? (look === 'Rushes' || look === 'Palace' || look === 'Air mail' ? 10 : 5) : y,
      fontSize: compact ? 34 : count > 2 ? Math.min(76, fontSize) : fontSize,
    },
    elements: page.elements.map((item) => {
      if (item.slot !== 'button') return item;
      const styled = styleButton(item, look);
      // Generated chapter thumbnails and their hotspots form a matched grid.
      return page.kind === 'chapter'
        ? styled
        : constrainMenuElement({ ...styled, ...buttonGrid(index++, count, look) });
    }),
  });
}

// Remove the template without replacing the page. Keep authored media, time
// ranges, framing, motion, button geometry, links and every artwork layer.
export function blankLook(page: MenuPageState): MenuPageState {
  const { text } = page.titleConfig;
  const width = 720 - 2 * 36;
  const fontSize = Math.min(36, Math.max(12, Math.floor(width / (.68 * Math.max(1, [...text].length)))));
  return {
    ...page,
    background: { ...page.background, look: undefined, accent: undefined, color: '#000000', shade: 0 },
    titleConfig: normalizeTitleConfig({ text, fontSize }),
    elements: page.elements.map((item) => item.slot !== 'button' ? item : {
      ...item,
      style: normalizeButtonStyle({
        fontSize: Math.max(1, Math.min(18, Math.floor(item.height * .55))),
        backgroundColor: '#242424',
        borderWidth: 0,
        padding: 2,
        shape: 'rectangle',
      }),
    }),
  };
}

export function startMenu(
  doc: MenuDocumentState,
  films: readonly MenuFilmTarget[],
  name: string,
  ids: () => string,
) {
  const enabled = { ...doc, enabled: true, isConfigured: true };
  // Re-enabling a custom menu must never repopulate or rearrange it.
  if (JSON.stringify(documentToConfig(doc)) !== JSON.stringify(documentToConfig(createDefaultDocument())))
    return enabled;
  const main = doc.pages[0]!;
  const hero = films[0]?.id;
  const title = { ...main, titleConfig: { ...main.titleConfig, text: name } };
  if (films.length > 36) {
    // Keep every film playable when the disc exceeds a single page of targets.
    const all = createButtonElement(main, { label: 'Play all', action: { type: 'play_all' } }, ids);
    return { ...enabled, pages: [composeLook({ ...title, elements: [all] }, 'Alpine', hero)] };
  }
  if (films.length < 2 || films.length === 36) {
    const next = withReconciledFilmButtons({ ...enabled, pages: [title] }, films, ids);
    return { ...next, pages: next.pages.map((p) => composeLook(p, 'Alpine', hero)) };
  }
  const scenes = createPage({ id: ids(), kind: 'index', name: 'Scenes' });
  const entries = films.map((film) =>
    createButtonElement(scenes, { label: film.name, action: { type: 'play_film', filmId: film.id } }, ids),
  );
  entries.push(createButtonElement(scenes, { label: 'Back', action: { type: 'back' } }, ids));
  const buttons = [
    createButtonElement(main, { label: 'Play all', action: { type: 'play_all' } }, ids),
    createButtonElement(main, { label: 'Scenes', action: { type: 'navigate_page', pageId: scenes.id } }, ids),
  ];
  return {
    ...enabled,
    pages: [
      composeLook({ ...title, elements: buttons }, 'Alpine', hero),
      composeLook({ ...scenes, elements: entries }, 'Afterglow', films.at(-1)?.id),
    ],
  };
}

export function remoteWarnings(page: MenuPageState): string[] {
  const buttons = pageButtons(page);
  const graph = resolveMenuNavigationGraph(buttons);
  const reached = new Set([page.defaultFocusButtonId ?? buttons[0]?.id]);
  for (const id of reached) {
    const entry = graph.find((item) => item.buttonId === id);
    if (entry)
      for (const next of [entry.left, entry.right, entry.up, entry.down]) if (next) reached.add(next);
  }
  return buttons.flatMap((b) => [
    ...(!reached.has(b.id) ? [`The remote can’t reach “${b.label}” on ${page.name}.`] : []),
    ...(b.x < 36 || b.y < 24 || b.x + b.width > 684 || b.y + b.height > 456
      ? [`“${b.label}” on ${page.name} may be cut off on older TVs.`]
      : []),
  ]);
}
