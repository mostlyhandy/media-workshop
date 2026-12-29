export interface Outline {
  advance: number;
  path: string;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
  kern: Record<number, number>;
}

export interface Typeface {
  em: number;
  codes: Record<string, number>;
  glyphs: Record<number, Outline>;
  longest: number;
}

export function lettering(face: Typeface, value: string, tracking = 0) {
  const text = value.normalize('NFC');
  let x = 0;
  let previous: Outline | undefined;
  let x1 = Infinity,
    y1 = Infinity,
    x2 = -Infinity,
    y2 = -Infinity;
  let paths = '';
  for (let i = 0; i < text.length;) {
    // Longest first so ffi wins over ff and fi.
    let n = tracking ? 1 : Math.min(face.longest, text.length - i);
    while (n > 1 && !Object.hasOwn(face.codes, text.slice(i, i + n))) n--;
    const id = face.codes[text.slice(i, i + n)];
    if (!id) return;
    const glyph = face.glyphs[id]!;
    if (previous) x += (previous.kern[id] ?? 0) + face.em * tracking;
    if (glyph.path) {
      x1 = Math.min(x1, x + glyph.x1);
      x2 = Math.max(x2, x + glyph.x2);
      y1 = Math.min(y1, glyph.y1);
      y2 = Math.max(y2, glyph.y2);
      paths += `<path transform="translate(${x} 0)" d="${glyph.path}"/>`;
    }
    x += glyph.advance;
    previous = glyph;
    i += n;
  }
  if (paths) return { paths, x1, y1, x2, y2 };
}
