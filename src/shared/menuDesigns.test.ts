import { Schema } from 'effect';
import sharp from 'sharp';
import { expect, test } from 'vitest';
import { headline, treatment } from './menuArt';
import { blankLook, composeLook, startMenu } from './menuStudio';
import { WorkspaceMenuConfigViewSchema } from './schemas';
import { generateChapterPages } from './services/menuChapterPageGeneration';
import { createDefaultDocument, documentFromConfig, documentToConfig, pageButtons } from './services/menuExperienceDocument';
import { designCollections, menuLooks } from './types/menuContract';

const films = ['opening', 'finale'].map((id, ordinal) => ({ id, ordinal, name: id, authoredDurationUs: 5000000 }));
const menu = () => startMenu(createDefaultDocument(), films, 'Summer Stories', () => crypto.randomUUID());
const looks = Object.values(designCollections).flat();

test('blank removes the design and keeps the page playable and editable after saving', () => {
  const doc = menu();
  const page = doc.pages[0]!;
  const [play, scenes] = pageButtons(page);
  if (!play || !scenes) throw new Error('Expected playback and navigation');
  play.navigation.right = scenes.id;
  play.thumbnailPath = 'portrait.jpg';
  play.thumbnailTimeUs = 900000;
  play.transition = { path: 'intro.mov', sourceInUs: 0, sourceOutUs: 1000000 };
  page.defaultFocusButtonId = scenes.id;
  page.audio = {
    path: 'ambient.wav', sourceInUs: 0, sourceOutUs: 2000000, fadeInUs: 0, fadeOutUs: 0,
    gainDb: -3, loopPlayback: true,
  };
  page.elements.push({
    slot: 'decor', type: 'image', id: 'art', imagePath: 'art.png', x: 72, y: 102,
    width: 160, height: 120, zIndex: 2, rotation: 3, frame: 'tape',
  });
  page.background = { ...page.background, motion: 'breathe', pan: .3, zoom: 1.4 };
  for (const media of [
    { filmId: 'finale' },
    { imagePath: 'custom.png', filmId: undefined },
    { video: { path: 'clip.mov', sourceInUs: 500000, sourceOutUs: 2000000 }, filmId: undefined },
  ]) {
    const designed = composeLook({ ...page, background: { ...page.background, ...media } }, 'Vellum');
    const blank = blankLook(designed);
    expect(designed.background.look).toBe('Vellum');
    expect(blankLook(blank)).toEqual(blank);
    expect(blank.background.look).toBeUndefined();
    expect(blank.background.accent).toBeUndefined();
    expect(blank.background).toMatchObject({ ...media, motion: 'breathe', zoom: 1.4, pan: .3, color: '#000000' });
    expect(blank.titleConfig).toMatchObject({ text: page.titleConfig.text, fontFamily: 'Arial' });
    expect(blank.defaultFocusButtonId).toBe(scenes.id);
    expect(blank.audio).toEqual(page.audio);
    expect(blank.elements).toEqual(designed.elements.map(item =>
      item.slot === 'button' ? { ...item, style: expect.any(Object) } : item,
    ));
    const saved = documentToConfig({ ...doc, pages: [blank, ...doc.pages.slice(1)] });
    const decoded = Schema.decodeUnknownSync(WorkspaceMenuConfigViewSchema)(JSON.parse(JSON.stringify(saved)));
    expect(documentToConfig(documentFromConfig(decoded))).toEqual(saved);
  }
});

test('collections offer distinct choices and each new look round-trips through projects', () => {
  expect(Object.keys(designCollections).length).toBeGreaterThanOrEqual(9);
  for (const collection of Object.values(designCollections)) expect(collection.length).toBeGreaterThanOrEqual(2);
  expect(new Set(menuLooks).size).toBe(menuLooks.length);
  const doc = menu();
  for (const look of looks) {
    const page = composeLook(doc.pages[0]!, look);
    const saved = documentToConfig({ ...doc, pages: [page, ...doc.pages.slice(1)] });
    const decoded = Schema.decodeUnknownSync(WorkspaceMenuConfigViewSchema)(JSON.parse(JSON.stringify(saved)));
    expect(documentFromConfig(decoded).pages[0]?.background.look).toBe(look);
    const title = headline(page.titleConfig, page.background);
    expect(title.y + title.height).toBeLessThan(Math.min(...pageButtons(page).map(b => b.y)));
    expect(title.x).toBeGreaterThanOrEqual(36);
    expect(title.x + title.width).toBeLessThanOrEqual(684);
  }
});

test('the spacing control reflects collection typography and keeps custom values', () => {
  const iris = composeLook(menu().pages[0]!, 'Iris');
  expect(iris.titleConfig.tracking).toBe(.26);
  expect(composeLook(iris, 'Quiet').titleConfig.tracking).toBe(.15);
  expect(composeLook(iris, 'Alpine').titleConfig.tracking).toBeUndefined();
  iris.titleConfig.tracking = .05;
  expect(composeLook(iris, 'Quiet').titleConfig.tracking).toBe(.05);
});

test('changing collections or choosing blank leaves every chapter caption attached to its still', () => {
  const film = films[0]!;
  const chapters = Array.from({ length: 6 }, (_, index) => ({
    id: 'chapter-' + index, title: 'Chapter ' + index, filmId: film.id, filmTimeUs: index * 500000,
  }));
  const { state } = generateChapterPages(menu(), film, chapters, () => crypto.randomUUID(), films.length);
  const original = state.pages.find(page => page.kind === 'chapter')!;
  for (const look of looks) {
    const chapter = composeLook(original, look);
    const title = headline(chapter.titleConfig, chapter.background);
    expect(title.y + title.height).toBeLessThan(Math.min(...original.elements.map(item => item.y)));
    for (const page of [chapter, blankLook(chapter)]) {
      expect(page.elements).toEqual(original.elements.map(item =>
        item.slot === 'button' ? { ...item, style: expect.any(Object) } : item,
      ));
    }
  }
});

test('each collection renders transparent artwork and vector type through the DVD rasterizer', async () => {
  const page = menu().pages[0]!;
  for (const look of looks) {
    const designed = composeLook(page, look);
    const { x, y, paths } = headline(designed.titleConfig, designed.background);
    expect(paths).toContain('<path');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="480">
      ${treatment(designed.background)}<g transform="translate(${x} ${y})">${paths}</g></svg>`;
    const alpha = await sharp(Buffer.from(svg)).ensureAlpha().extractChannel(3).raw().toBuffer();
    expect(alpha.some(value => value < 245), look).toBe(true);
    expect(alpha.includes(255), look).toBe(true);
  }
});
