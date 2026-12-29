import { inflateRawSync } from 'node:zlib';
import { PNG } from 'pngjs';
import sharp from 'sharp';
import fonts from '../../out/menu/faces.txt?raw';
import { lettering, type Typeface } from '$lib/lettering';
import type { menuLayout } from '$lib/menuLayout';
import type { DiscSettings } from '$lib/project';
import type { Cue } from '$lib/subtitles';
import { multiplex, type Picture } from './dvdSubpictureMux';

type Layout = ReturnType<typeof menuLayout>;

function unsupported(reason: string): never {
  throw new Error(`Standard DVD authoring: ${reason} Try Extended with spumux.`);
}

// DVD pixel data consists of separately addressed even and odd scan lines.
// Each run uses 1–4 nibbles. A zero length fills the remainder of the row.
function encode(pixels: Buffer, width: number, x: number, y: number, duration?: number) {
  const height = pixels.length / width;
  const spu = Buffer.alloc(65535);
  let cursor = 8; // reserve two 16-bit words, counting in nibbles
  const nibble = (n: number) => {
    const byte = cursor >> 1;
    if (byte >= spu.length - 32) unsupported('The subtitle bitmap is too complex.');
    spu[byte] = (spu[byte]! << 4) | (n & 15);
    cursor++;
  };
  const field = (first: number) => {
    const offset = cursor / 2;
    for (let row = first; row < height; row += 2) {
      const end = (row + 1) * width;
      for (let start = row * width; start < end;) {
        const color = pixels[start]!;
        let next = start + 1;
        while (next < end && pixels[next] === color) next++;
        const length = next === end ? 0 : Math.min(next - start, 255);
        const code = length * 4 + color;
        if (!length || length >= 64) nibble(code >> 12);
        if (!length || length >= 16) nibble(code >> 8);
        if (!length || length >= 4) nibble(code >> 4);
        nibble(code);
        start = length ? start + length : end;
      }
      if (cursor % 2) nibble(0);
    }
    return offset;
  };
  const top = field(0);
  const bottom = field(1);
  const control = Math.ceil(cursor / 4) * 2;
  const menu = duration === undefined;
  const stop = control + 24;
  const size = menu ? stop : stop + 6;
  spu.writeUInt16BE(size);
  spu.writeUInt16BE(control, 2);
  spu.writeUInt16BE(menu ? control : stop, control + 2);
  // Menus start forced and invisible. PCI button groups supply their colors.
  // Text indices 0..3 are transparent, black, white, and grey.
  spu.set([menu ? 0 : 1, 3, menu ? 0 : 0x21, 0, 4, menu ? 0 : 0xff, menu ? 0 : 0xf0, 5], control + 4);
  spu.writeUIntBE(x * 4096 + x + width - 1, control + 12, 3);
  spu.writeUIntBE(y * 4096 + y + height - 1, control + 15, 3);
  spu[control + 18] = 6;
  spu.writeUInt16BE(top, control + 19);
  spu.writeUInt16BE(bottom, control + 21);
  spu[control + 23] = 0xff;
  if (!menu) {
    spu.writeUInt16BE(duration, stop);
    spu.writeUInt16BE(stop, stop + 2);
    spu.set([2, 0xff], stop + 4);
  }
  return spu.subarray(0, size);
}

let sans: Typeface | undefined;
function lines(text: string, scale: number) {
  if (text.length > 512 || /<\/?[a-z!]|\{\\|[\x00-\x09\x0b-\x1f]/i.test(text))
    unsupported('Use plain subtitle text without styling or control codes.');
  const font = sans ??= JSON.parse(inflateRawSync(Buffer.from(JSON.parse(fonts).sans, 'base64')).toString()) as Typeface;
  const result = [];
  for (const paragraph of text.normalize('NFC').split('\n')) {
    let line = '';
    for (const word of paragraph.trim().match(/ *[^ ]+/g) ?? []) {
      const candidate = line + word;
      const shape = lettering(font, candidate);
      if (!shape) unsupported('A subtitle contains a blank line or a character missing from the bundled font.');
      if ((shape.x2 - shape.x1) * scale / font.em <= 632) line = candidate;
      else {
        const single = lettering(font, word);
        if (!line || !single || (single.x2 - single.x1) * scale / font.em > 632)
          unsupported('A subtitle word is too wide.');
        result.push(lettering(font, line)!);
        line = word.trimStart();
      }
    }
    const last = lettering(font, line);
    if (!last) unsupported('A subtitle line is empty.');
    result.push(last);
  }
  if (result.length > 4) unsupported('A subtitle needs more than four lines.');
  return { result, em: font.em };
}

async function renderText(text: string, settings: DiscSettings, duration: number) {
  const frame = settings.format === 'NTSC' ? 480 : 576;
  const size = frame / 18;
  const scale = size * 720 / (frame * (settings.aspect === '16:9' ? 16 / 9 : 4 / 3));
  const { result, em } = lines(text, scale);
  const pitch = Math.ceil(size * 1.35 / 2) * 2;
  const height = pitch * result.length;
  const paths = result.map(({ paths, x1, x2, y1, y2 }, index) => {
    const baseline = index * pitch + Math.round(size);
    if (baseline + y1 * size / em < 2 || baseline + y2 * size / em > height - 2)
      unsupported('A subtitle exceeds the text area.');
    return `<g transform="translate(320 ${baseline}) scale(${scale / em} ${size / em}) translate(${-(x1 + x2) / 2} 0)">${paths}</g>`;
  });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="${height}">${paths.join('')}</svg>`;
  const alpha = await sharp(Buffer.from(svg)).extractChannel('alpha').raw().toBuffer();
  const pixels = Buffer.alloc(alpha.length);
  // Expand the ink by two pixels for a dark outline on bright scenes.
  for (let i = 0; i < alpha.length; i++) {
    if (alpha[i]! < 64) continue;
    for (let dy = -2; dy <= 2; dy++) {
      const radius = Math.abs(dy) === 2 ? 1 : 2;
      pixels.fill(1, i + dy * 640 - radius, i + dy * 640 + radius + 1);
    }
  }
  for (let i = 0; i < alpha.length; i++)
    if (alpha[i]! >= 64) pixels[i] = alpha[i]! >= 176 ? 2 : 3;
  if (!pixels.includes(2)) unsupported('A subtitle has no visible text.');
  return encode(pixels, 640, 40, frame - height - 30, duration);
}

export function muxText(
  input: string, output: string, tracks: readonly Cue[][], settings: DiscSettings, signal?: AbortSignal,
) {
  if (tracks.length > 32) unsupported('A DVD supports up to 32 subtitle tracks.');
  const pictures = tracks.flatMap((cues, stream) => cues.map(({ startUs, endUs, text }): Picture => {
    const start = Math.round(startUs * 0.09);
    const duration = Math.floor((Math.round(endUs * 0.09) - start) / 1024);
    if (!Number.isSafeInteger(start) || start < 0 || !Number.isInteger(duration) || duration < 1 || duration > 65535)
      unsupported('A subtitle timing is outside the DVD display range.');
    return {
      stream, start, end: start + duration * 1024,
      attributes: Buffer.from([1, 3, 16, 128, 128, 235, 128, 128, 126, 128, 128]),
      render: () => renderText(text, settings, duration),
    };
  }));
  return multiplex(input, output, pictures.sort((a, b) => a.start - b.start), signal);
}

// Studio-range BT.601, in the DVD palette's Y, Cr, Cb order.
function color(rgb: number) {
  const r = rgb >> 16, g = (rgb >> 8) & 255, b = rgb & 255;
  return [
    Math.round(16 + .257 * r + .504 * g + .098 * b),
    Math.round(128 + .439 * r - .368 * g - .071 * b),
    Math.round(128 - .148 * r - .291 * g + .439 * b),
  ];
}

export async function muxButtons(
  input: string, output: string, layout: Layout, masks: { focus: Buffer; select: Buffer }, signal?: AbortSignal,
) {
  const focus = PNG.sync.read(masks.focus);
  const pixels = Buffer.alloc(focus.width * focus.height);
  // buttonMasks renders both states with identical coverage. Use the
  // non-overlapping layout rectangles to assign the original color pairs.
  const pairs: Layout = [];
  for (const button of layout) {
    let index = pairs.findIndex(pair => pair.focus === button.focus && pair.select === button.select);
    if (index < 0) index = pairs.push(button) - 1;
    let visible = false;
    for (let y = button.y0; y < button.y1; y++)
      for (let x = button.x0; x < button.x1; x++) {
        const i = y * 720 + x;
        if (!focus.data[i * 4 + 3]) continue;
        pixels[i] = index + 1;
        visible = true;
      }
    if (!visible) unsupported('A menu button has no visible highlight.');
  }
  if (!pairs.length || pairs.length > 2) unsupported('Invalid menu highlight palette.');
  const colors = [...pairs.map(pair => pair.focus), ...pairs.map(pair => pair.select)]
    .map(hex => color(parseInt(hex.slice(1), 16)));
  for (let i = 0; i < pairs.length; i++)
    if (colors[i]!.join() === colors[i + pairs.length]!.join())
      unsupported('Focus and activation colors are identical in the DVD palette.');
  const alpha = pairs.length === 1 ? 0x00f0 : 0x0ff0;
  const group = Buffer.from([1, colors.length, ...colors.flat(), 2, 1,
    pairs.length === 1 ? 0 : 1, 0, alpha >> 8, alpha & 255,
    pairs.length === 1 ? 0 : 3, pairs.length === 1 ? 0x10 : 0x20, alpha >> 8, alpha & 255,
    3, layout.length]);
  const buttons = layout.map(button => {
    const rect = Buffer.alloc(12);
    rect.writeUInt32BE(1);
    [button.x0, button.y0, button.x1, button.y1].forEach((n, i) => rect.writeUInt16BE(n, 4 + i * 2));
    const links = (['up', 'down', 'left', 'right'] as const).map(direction => {
      const target = layout.find(other => other.id === button.navigation?.[direction]);
      if (!target) unsupported('Missing menu button direction.');
      return target.name + '\0';
    });
    return Buffer.concat([Buffer.from(button.name + '\0'), rect, Buffer.from(links.join(''))]);
  });
  const attributes = Buffer.concat([group, ...buttons]);
  if (attributes.length >= 2048 - 46) unsupported('The DVD navigation table is too large.');
  await multiplex(input, output, [{
    stream: 0, start: 0, attributes, render: async () => encode(pixels, 720, 0, 0),
  }], signal);
}
