import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { deflateRawSync } from 'node:zlib';
import { parse } from 'opentype.js';
import { decompress } from 'woff2-encoder';
import type { Typeface } from '../src/shared/lettering';
import { menuLooks } from '../src/shared/types/menuContract';
import { template } from './menu-templates';
import { fontPath, fonts, licenses, licensePath } from './menu-inputs';

async function compile(family: string, weight: number): Promise<Typeface> {
  const file = fontPath(family, weight);
  const bytes = await decompress(readFileSync(file));
  const font = parse(Uint8Array.from(bytes).buffer);
  const codes: Typeface['codes'] = {};
  const glyphs: Typeface['glyphs'] = {};
  for (let i = 1; i < font.glyphs.length; i++) {
    for (const code of font.glyphs.get(i).unicodes) {
      const char = String.fromCodePoint(code);
      codes[char] = font.charToGlyphIndex(char);
    }
  }
  // The public type declarations predate OpenType's substitution API.
  interface Substitutions {
    getLigatures(feature: string, script: string): { sub: number[]; by: number }[];
  }
  const substitutions = font.substitution as typeof font.substitution & Substitutions;
  for (const feature of ['liga', 'rlig']) {
    for (const { sub, by } of substitutions.getLigatures(feature, 'latn')) {
      const text = sub.map((id) => String.fromCodePoint(font.glyphs.get(id).unicode ?? 0)).join('');
      const shaped = font.stringToGlyphs(text);
      if (shaped.length === 1 && shaped[0]?.index === by) codes[text] = by;
    }
  }
  const ids = new Set(Object.values(codes));
  for (const id of ids) {
    const glyph = font.glyphs.get(id);
    // Two units per design unit retain half-unit quadratic control points.
    const path = glyph.getPath(0, 0, font.unitsPerEm * 2);
    const { x1, x2, y1, y2 } = path.getBoundingBox();
    const kern: Record<number, number> = {};
    for (const right of ids) {
      const value = font.getKerningValue(id, right);
      if (value) kern[right] = value * 2;
    }
    glyphs[id] = { advance: (glyph.advanceWidth ?? 0) * 2, x1, x2, y1, y2, kern, path: path.toPathData(0) };
  }
  return { em: font.unitsPerEm * 2, codes, glyphs, longest: Math.max(...Object.keys(codes).map((key) => key.length)) };
}

const faces: Record<string, string> = {};
for (const [name, [family, weight]] of Object.entries(fonts)) {
  const face = await compile(family, weight);
  faces[name] = deflateRawSync(JSON.stringify(face), { level: 9 }).toString('base64');
}
const designs = Object.fromEntries(menuLooks.map((look) => [look, template(look)]));
const notices = licenses.map((name) => name + '\n' + readFileSync(licensePath(name), 'utf8')).join('\n\n');
for (const [file, data] of [
  ['licenses.txt', notices],
  ['designs.txt', JSON.stringify(designs)],
  ['faces.txt', JSON.stringify(faces)],
] as const) {
  const target = 'out/menu/' + file;
  const temp = target + '.' + process.pid;
  writeFileSync(temp, data);
  renameSync(temp, target);
}
