import { Schema } from 'effect';
import { expect, test } from 'vitest';
import { camera, lightArt, pageEntrance } from './menuMotion';
import { duplicateLayer, restyle, snapBox } from './menuLayers';
import { headline, treatment } from './menuArt';
import { menuLayout } from './menuLayout';
import { composeLook, remoteWarnings, startMenu } from './menuStudio';
import { WorkspaceMenuConfigViewSchema } from './schemas';
import {
  createDefaultDocument,
  documentFromConfig,
  documentToConfig,
  pageButtons,
} from './services/menuExperienceDocument';
import { menuLooks } from './types/menuContract';
import { activateFocused, createDiscSession, moveFocus } from './services/discPreviewMenuNavigation';

const films = Array.from({ length: 36 }, (_, i) => ({
  id: 'film-' + i,
  ordinal: i,
  name: 'Film ' + i,
  authoredDurationUs: 5000000,
}));
const ids = () => crypto.randomUUID();
const studio = (count: number) =>
  startMenu(
    documentFromConfig(documentToConfig(createDefaultDocument())),
    films.slice(0, count),
    'Ski Weekend',
    ids,
  );

test('new menus have working round trips from the DVD remote', () => {
  const document = studio(4);
  const context = { document, filmIds: films.slice(0, 4).map((f) => f.id) };
  const session = createDiscSession(context);
  const scenes = activateFocused(moveFocus(session, context, 'down'), context);
  expect(scenes.stage).toMatchObject({ kind: 'menu', pageId: document.pages[1]!.id });
  expect(activateFocused(scenes, context).stage).toMatchObject({ kind: 'film', filmId: 'film-0' });
  expect(
    activateFocused(moveFocus(moveFocus(scenes, context, 'down'), context, 'right'), context).stage,
  ).toMatchObject({ kind: 'menu', pageId: document.mainPageId });
  expect(activateFocused(session, context).stage).toMatchObject({
    kind: 'film',
    filmId: 'film-0',
    queue: ['film-1', 'film-2', 'film-3'],
  });
});

test('every layout keeps all destinations usable through both DVD raster sizes', () => {
  for (const count of [1, 2, 3, 4, 5, 7, 11, 13, 19, 23, 32, 35, 36]) {
    const doc = studio(count);
    for (const look of menuLooks) {
      const pages = doc.pages.map((p) => composeLook(p, look));
      expect(pages.flatMap(remoteWarnings)).toEqual([]);
      const saved = documentToConfig({ ...doc, pages });
      for (const p of saved.pages)
        for (const height of [480, 576]) expect(menuLayout(p, height)).toHaveLength(p.buttons.length);
      expect(pages.flatMap(pageButtons).map((b) => b.action)).toEqual(
        doc.pages.flatMap(pageButtons).map((b) => b.action),
      );
    }
  }
});

test('appearance and artwork survive schema decoding, switching looks and re-enabling a custom page', () => {
  const doc = studio(3);
  const p = doc.pages[0]!;
  p.background = { ...p.background, zoom: 1.4, pan: 0.4, shade: 0.35 };
  p.elements.push({
    slot: 'decor',
    type: 'image',
    id: 'portrait',
    imagePath: 'a.png',
    rotation: -6,
    frame: 'tape',
    x: 42,
    y: 42,
    width: 122,
    height: 124,
    zIndex: 8,
  });
  const b = pageButtons(p)[0]!;
  b.thumbnailPath = 'frame.png';
  b.transition = { path: 'clip.webm', sourceInUs: 0, sourceOutUs: 2000000 };
  b.navigation.down = b.id;
  expect(remoteWarnings(p)[0]).toContain('Scenes');
  const destination = pageButtons(p)[1]!.id;
  b.navigation.down = destination;
  const config = documentToConfig({ ...doc, pages: doc.pages.map((page) => composeLook(page, 'Afterglow')) });
  const decoded = Schema.decodeUnknownSync(WorkspaceMenuConfigViewSchema)(JSON.parse(JSON.stringify(config)));
  expect(documentToConfig(documentFromConfig(decoded))).toEqual(config);
  const enabled = startMenu(documentFromConfig({ ...decoded, enabled: false }), films, 'New title', ids);
  expect(documentToConfig(enabled)).toEqual(config);
  expect(config.pages[0]?.background).toMatchObject({ filmId: 'film-0', zoom: 1.4, pan: 0.4, shade: 0.35 });
  expect(config.pages[0]?.customElements[0]).toMatchObject({ id: 'portrait', rotation: -6, frame: 'tape' });
  expect(config.pages[0]?.buttons[0]).toMatchObject({
    thumbnailPath: 'frame.png',
    navigation: { down: destination },
    transition: b.transition,
  });
});

test('compiled artwork keeps each look, custom colors and shading independent', () => {
  const page = studio(2).pages[0]!;
  const renders = menuLooks.map((look) => {
    const bg = { ...composeLook(page, look).background, accent: '#12AB45', shade: 0.3 };
    const art = treatment(bg);
    expect(art).not.toContain('@accent');
    expect(art).toContain('opacity="0.3"');
    if (look !== 'Keepsake') expect(art).toContain('#12ab45');
    expect(treatment({ ...bg, accent: '"><script>' })).not.toContain('<script>');
    return art;
  });
  expect(new Set(renders).size).toBe(menuLooks.length);
});

test('camera moves close at the loop seam and preserve the start and end of legacy moves', () => {
  for (const motion of ['breathe', 'pan_return'] as const) {
    const move = camera(motion);
    expect(move.at(0)).toEqual(move.at(1));
    expect(move.at(.5)).not.toEqual(move.at(0));
  }
  expect(camera('zoom_in').at(0)).toEqual(camera('zoom_out').at(1));
  expect(camera('drift_left').at(0)).toEqual(camera('drift_right').at(1));
  expect(lightArt(undefined)).toBe('');
  expect(new Set((['leak', 'dust', 'prism'] as const).map(lightArt)).size).toBe(3);
});

test('title styling, animated light and transition timing survive project encoding and look changes', () => {
  const doc = studio(2);
  const page = doc.pages[0]!;
  page.background = { ...page.background, motion: 'breathe', light: 'dust', entrance: 'curtain', entranceMs: 1400 };
  page.titleConfig = { ...page.titleConfig, tracking: .12, align: 'right', style: 'italic' };
  const saved = documentToConfig(doc);
  const decoded = Schema.decodeUnknownSync(WorkspaceMenuConfigViewSchema)(JSON.parse(JSON.stringify(saved)));
  const current = documentFromConfig(decoded).pages[0]!;
  expect(current.titleConfig).toEqual(page.titleConfig);
  expect(current.background).toEqual(page.background);
  const changed = composeLook(current, 'Side A');
  expect(changed.background).toMatchObject({ light: 'dust', motion: 'breathe', entrance: 'curtain' });
  expect(pageEntrance(changed.background)).toMatchObject({ kind: 'curtain', ms: 1400 });
  expect(pageEntrance({ ...current.background, entranceMs: -1 })?.ms).toBe(200);
  expect(pageEntrance({ ...current.background, entranceMs: Infinity })?.ms).toBe(800);
  expect(() => Schema.decodeUnknownSync(WorkspaceMenuConfigViewSchema)({
    ...saved, pages: [{ ...saved.pages[0], background: { ...current.background, light: 'unknown' } }],
  })).toThrow();
});

test('tracking, alignment and slant change the same vector used to author each design', () => {
  for (const look of menuLooks) {
    const { titleConfig, background } = composeLook(studio(1).pages[0]!, look);
    const title = { ...titleConfig, text: 'Hi' };
    const normal = headline(title, background);
    expect(headline({ ...title, tracking: .2 }, background).paths).not.toBe(normal.paths);
    expect(headline({ ...title, align: 'right' }, background).paths).not.toBe(normal.paths);
    expect(headline({ ...title, style: 'italic' }, background).paths).not.toBe(normal.paths);
  }
});

test('copying paint never copies a jump or replaces a thumbnail', () => {
  const page = studio(3).pages[0]!;
  const [target, source] = pageButtons(page);
  if (!target || !source) throw new Error('Expected two buttons');
  target.thumbnailPath = 'my photo.jpg';
  target.navigation.down = source.id;
  source.style.fontSize = 35;
  const styled = restyle(target, source);
  expect(styled).toEqual({ ...target, style: source.style });
  if (styled.slot !== 'button') throw new Error('Expected button');
  expect(styled.style).not.toBe(source.style);
  const copy = duplicateLayer(page, target, 'duplicate');
  expect(copy).toMatchObject({ id: 'duplicate', action: target.action, navigation: {}, thumbnailPath: 'my photo.jpg' });
  if (!copy) throw new Error('No room for button');
  const saved = documentToConfig({ ...studio(1), pages: [{ ...page, elements: [...page.elements, copy] }] });
  for (const height of [480, 576]) expect(menuLayout(saved.pages[0]!, height)).toHaveLength(3);
  const full = studio(36).pages[0]!;
  expect(duplicateLayer(full, full.elements[0]!, 'too-many')).toBeUndefined();
});

test('guides snap to safe area, adjacent edges and center lines during both move and resize', () => {
  const box = { x: 34, y: 99, width: 100, height: 40 };
  const peer = { x: 230, y: 100, width: 80, height: 50 };
  expect(snapBox(box, [peer], false)).toMatchObject({ x: 36, y: 100, guides: { x: 36, y: 100 } });
  expect(snapBox({ ...box, width: 198 }, [peer], true)).toMatchObject({ x: 34, width: 196 });
  expect(snapBox({ ...box, x: 312, y: 222 }, [], false)).toMatchObject({ x: 310, y: 220 });
  expect(snapBox({ ...box, x: 132 }, [peer], false)).toMatchObject({ x: 130 });
});
