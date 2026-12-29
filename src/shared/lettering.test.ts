import { readFileSync } from 'node:fs';
import { parse } from 'opentype.js';
import { decompress } from 'woff2-encoder';
import { inflateSync, strFromU8 } from 'fflate';
import { expect, test } from 'vitest';
import data from '../../out/menu/faces.txt?raw';
import { lettering, type Typeface } from './lettering';
import { headline } from './menuArt';
import { createDefaultDocument } from './services/menuExperienceDocument';

test.each([
  ['heavy', 'geist', 900],
  ['sans', 'geist', 500],
  ['script', 'yellowtail', 400],
  ['serif', 'playfair-display', 700],
] as const)(
  'compiled %s matches the source outlines, spacing and ligatures',
  async (name, family, weight) => {
    const encoded: string = JSON.parse(data)[name];
    const face: Typeface = JSON.parse(strFromU8(inflateSync(Buffer.from(encoded, 'base64'))));
    const bytes = readFileSync(
      `node_modules/@fontsource/${family}/files/${family}-latin-${weight}-normal.woff2`,
    );
    const font = parse(Uint8Array.from(await decompress(bytes)).buffer);
    for (const title of ['Ski Weekend', 'AVATAR', 'Café', 'office', 'film', 'Play all', 'Scenes']) {
      const options = { features: { liga: true, rlig: true } };
      const reference = font.getPath(title, 0, 0, font.unitsPerEm * 2, options).getBoundingBox();
      const run = lettering(face, title);
      expect(run?.paths.match(/<path /g)?.length, title).toBe(
        font.stringToGlyphs(title).filter((g) => g.path.commands.length).length,
      );
      for (const key of ['x1', 'y1', 'x2', 'y2'] as const)
        expect(run?.[key], title + ' ' + key).toBeCloseTo(reference[key], 4);
    }
    expect(lettering(face, 'Cafe\u0301')).toEqual(lettering(face, 'Café'));
  },
);

test('unsupported text stays escaped in DVD artwork', () => {
  const page = createDefaultDocument().pages[0]!;
  const { paths } = headline({ ...page.titleConfig, text: '旅 <film> & 🎬' }, page.background);
  expect(paths).toContain('旅 &lt;film&gt; &amp; 🎬');
});
