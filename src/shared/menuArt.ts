import type { MenuButtonConfig } from './types/menu.types';
import { inflateSync, strFromU8 } from 'fflate';
import data from '../../out/menu/faces.txt?raw';
import designs from '../../out/menu/designs.txt?raw';
import type { designCollections, MenuLook } from './types/menuContract';
import { lettering, type Typeface } from './lettering';
import { xml } from './dvd';
import { normalizeHexColor, type MenuBackground, type TitleConfig } from './types/menu.types';

type Face = 'heavy' | 'script' | 'serif' | 'sans' | 'mono';
const faces: Record<Face, string> = JSON.parse(data);
const templates: Record<MenuLook, string> = JSON.parse(designs);
const fonts = new Map<Face, Typeface>();
function font(key: Face) {
  if (!fonts.has(key)) {
    const bytes = Uint8Array.from(atob(faces[key]), (c) => c.charCodeAt(0));
    fonts.set(key, JSON.parse(strFromU8(inflateSync(bytes))));
  }
  return fonts.get(key)!;
}

// Use the same outlines at every scale, including hosts without the display fonts.
function line(
  face: Face,
  value: string,
  cx: number,
  y: number,
  maxWidth: number,
  height: number,
  color: string,
  slant = 0,
  title?: TitleConfig,
) {
  if (!value.trim()) return '';
  const tracking = Math.min(.3, Math.max(-.06, title?.tracking ?? 0));
  const path = lettering(font(face), value, tracking);
  const lean = slant + (title?.style === 'italic' ? -10 : 0);
  const align = title?.align ?? 'center';
  const pad = title?.style === 'italic' ? Math.abs(Math.tan(lean * Math.PI / 180)) * height : 0;
  const available = Math.max(1, maxWidth - pad);
  if (!path) {
    const size = Math.min(height, available / (Math.max(1, [...value].length) * (1 + tracking)));
    const anchor = align === 'left' ? 'start' : align === 'right' ? 'end' : 'middle';
    const x = cx + (align === 'left' ? -.5 : align === 'right' ? .5 : 0) * available;
    return `<text transform="translate(${x} ${y + height * .85}) skewX(${lean})" font-size="${size}" letter-spacing="${tracking * size}" text-anchor="${anchor}" fill="${color}">${xml(value)}</text>`;
  }
  const { x1, x2, y1, y2 } = path;
  const sx = Math.min((height / Math.max(1, y2 - y1)) * 0.83, available / Math.max(1, x2 - x1));
  const sy = Math.min(height / Math.max(1, y2 - y1), sx * 1.5);
  const gap = (available - (x2 - x1) * sx) / 2;
  const center = cx + (align === 'left' ? -gap : align === 'right' ? gap : 0);
  return `<g fill="${color}" transform="translate(${center} ${y + height / 2}) skewX(${lean}) scale(${sx} ${sy}) translate(${-(x1 + x2) / 2} ${-(y1 + y2) / 2})">${path.paths}</g>`;
}

type CollectionLook = (typeof designCollections)[keyof typeof designCollections][number];
interface Lettering {
  face: Face;
  width: number;
  caps?: boolean;
  lean?: number;
  paper?: boolean;
}

const letteringStyles: Record<CollectionLook, Lettering> = {
  Vellum: { face: 'script', width: 256, paper: true },
  Champagne: { face: 'serif', width: 524 },
  Storybook: { face: 'serif', width: 544, paper: true },
  Album: { face: 'script', width: 262, paper: true },
  Atlas: { face: 'heavy', width: 276, caps: true },
  Riviera: { face: 'script', width: 560 },
  Nocturne: { face: 'heavy', width: 610, caps: true },
  Iris: { face: 'sans', width: 558, caps: true },
  Headliner: { face: 'heavy', width: 552, caps: true, lean: -12 },
  Recital: { face: 'serif', width: 370 },
  Velocity: { face: 'heavy', width: 596, caps: true, lean: -16 },
  Varsity: { face: 'heavy', width: 260, caps: true },
  'Field notes': { face: 'serif', width: 590, paper: true },
  Dispatch: { face: 'mono', width: 272, caps: true },
  Tracking: { face: 'mono', width: 570, caps: true },
  Rewind: { face: 'heavy', width: 242, paper: true },
  Quiet: { face: 'sans', width: 538, paper: true },
  Obsidian: { face: 'serif', width: 580 },
};

// Pick a word break near the midpoint for narrow sleeves. Never change the saved text.
function balancedLines(text: string) {
  const value = text.trim();
  const middle = value.length / 2;
  let split = 0;
  for (const space of value.matchAll(/\s+/g)) {
    if (Math.abs(space.index - middle) < Math.abs(split - middle)) split = space.index;
  }
  return split ? [value.slice(0, split), value.slice(split).trimStart()] : [value];
}

function collectionHeadline(title: TitleConfig, look: CollectionLook, size: number, color: string, accent: string) {
  const style = letteringStyles[look];
  const compact = size <= 34 && title.y < 15;
  const width = compact ? 600 : style.width;
  const text = style.caps ? title.text.toUpperCase() : title.text;
  const lines = width < 300 ? balancedLines(text) : [text];
  const height = Math.min(480, size * (lines.length === 2 ? 2.1 : 1));
  const x = Math.max(0, Math.min(720 - width, title.x * 7.2 - width / 2));
  const y = Math.max(0, Math.min(480 - height, title.y * 4.8));
  const draw = (ink: string) => lines.map((value, index) =>
    line(style.face, value, width / 2, index * size * 1.1, width, size, ink, style.lean, title),
  ).join('');
  // Index and chapter headings cross the photo and the printed panel.
  let paths = compact
    ? `<rect width="${width}" height="${height}" fill="${style.paper ? '#fff9ec' : '#100f17'}" opacity=".92"/>`
    : '';
  if (look === 'Tracking' && !compact) {
    paths += `<g transform="translate(-4 1)">${draw('#ff2877')}</g><g transform="translate(4 -1)">${draw(accent)}</g>`;
  }
  paths += draw(color);
  return { x, y, width, height, paths };
}

export function headline(title: TitleConfig, bg: MenuBackground) {
  const { look } = bg;
  const color = normalizeHexColor(title.color, '#ffffff');
  const accent = normalizeHexColor(bg.accent, '#ff5215');
  const words = title.text.trim().split(/\s+/);
  const first = words.shift() ?? '';
  const rest = words.join(' ');
  const original = title.fontFamily === 'Original';
  const alpine = original && look === 'Alpine' && title.fontSize > 40;
  const sleeve = original && look === 'Side A' && title.fontSize > 40;
  const paper = original && look === 'First edition' && title.fontSize > 40;
  const size = Math.min(180, Math.max(12, title.fontSize));
  if (original && look && Object.hasOwn(letteringStyles, look))
    return collectionHeadline(title, look as CollectionLook, size, color, accent);
  const width = Math.min(652, alpine ? size * 3.04 : paper ? size * 4.8 : sleeve ? size * 3.7 : size * 10);
  const height = alpine ? size * 2.14 : (paper || sleeve) && rest ? size * 2 : size;
  const x = Math.max(0, Math.min(720 - width, title.x * 7.2 - width / 2));
  const y = Math.max(0, Math.min(480 - height, title.y * 4.8));
  let paths: string;
  if (alpine) {
    paths =
      `<g transform="rotate(-6 ${width / 2} ${height / 2})">` +
      line('heavy', first.toUpperCase(), width * 0.5, size * 0.17, width * 0.88, size * 1.19, color, -15, title) +
      line('script', rest, width * 0.54, size * 1.25, width * 0.87, size * 0.71, accent, 0, title) +
      '</g>';
  } else if (paper || sleeve) {
    const face = sleeve ? 'heavy' : 'serif';
    paths =
      line(face, first, width / 2, 0, width, size, color, 0, title) +
      line(face, rest, width / 2, size, width, size, color, 0, title);
  } else {
    const face =
      title.fontFamily === 'Script' || (original && (look === 'Afterglow' || look === 'Air mail'))
        ? 'script'
        : title.fontFamily === 'Serif' || (original && look === 'Palace')
          ? 'serif'
          : title.fontFamily === 'Heavy' || (original && (look === 'Rushes' || look === 'Pacific'))
            ? 'heavy'
            : 'sans';
    const silver = original && look === 'Silver screen';
    paths = line(
      face,
      silver ? [...title.text.toUpperCase()].join(' ') : original && look === 'Rushes' ? title.text.toUpperCase() : title.text,
      width / 2,
      0,
      width,
      height,
      color,
      original && look === 'Pacific' ? -12 : 0,
      title,
    );
  }
  return { x, y, width, height, paths };
}

export function treatment(bg: MenuBackground) {
  const { look } = bg;
  const accent = normalizeHexColor(bg.accent, '#ff5215');
  const art = look && Object.hasOwn(templates, look) ? templates[look].replaceAll('@accent', accent) : '';
  return art + `<rect width="720" height="480" opacity="${Math.min(0.95, Math.max(0, bg.shade ?? 0))}"/>`;
}

export function crop(bg: MenuBackground) {
  return { zoom: Math.max(1, Math.min(3, bg.zoom ?? 1)), pan: Math.max(0, Math.min(1, bg.pan ?? 0.5)) };
}

export function prints(ids: string[]) {
  return [-6, 3, -4].flatMap((rotation, i) => {
    const filmId = ids[i % ids.length];
    return filmId
      ? [
          {
            filmId,
            x: 62 + i * 205,
            y: 153 + (i === 1 ? -14 : 0),
            width: 188,
            height: 156,
            rotation,
            frame: 'tape' as const,
          },
        ]
      : [];
  });
}

export interface Picture {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
  frame?: string;
}
export function mat(pic: Picture) {
  const rotation = Math.min(30, Math.max(-30, pic.rotation ?? 0));
  const framed = pic.frame === 'print' || pic.frame === 'tape';
  const rim = framed ? Math.min(8, pic.width * 0.05, pic.height * 0.06) : 0;
  return { rotation, rim, tape: pic.frame === 'tape' };
}

export function buttonArt(button: MenuButtonConfig) {
  const { width, height, label, style, action } = button;
  const ink = normalizeHexColor(style.fontColor, '#ffffff');
  const size = Math.max(1, Math.min(height * 0.58, style.fontSize));
  const icon = width > 140 && label.length <= 16 && height > 34 && !button.thumbnailPath;
  const glyph =
    action.type === 'navigate_page'
      ? 'M1 1h6v6H1ZM10 1h6v6H10ZM1 10h6v6H1ZM10 10h6v6H10Z'
      : action.type === 'back'
        ? 'M0 8L12 0V16Z'
        : 'M2 0L15 8 2 16Z';
  return (
    (icon
      ? `<path transform="translate(${width * 0.17} ${height / 2 - 9}) scale(.87 1.12)" d="${glyph}" fill="${ink}"/>`
      : '') +
    line(
      style.fontWeight === 'bold' ? 'heavy' : 'sans',
      label,
      width * (icon ? 0.58 : 0.5),
      (height - size) / 2,
      width * (icon ? 0.58 : 0.89),
      size,
      ink,
    )
  );
}

export function plainTitleBox(title:TitleConfig){
  const width=Math.min(720,Math.max(title.fontSize,title.text.length*title.fontSize*.6));
  return {
    x:title.x*7.2-width*(title.align==='center'?.5:title.align==='right'?1:0),
    y:title.y*4.8,
    width,
    height:title.fontSize*1.4
  };
}
