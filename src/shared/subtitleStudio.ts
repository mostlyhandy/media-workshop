import { dvdTimestamp } from './dvd';

export type CaptionFormat = 'srt' | 'vtt';

export interface CaptionSheet {
  format: CaptionFormat;
  blocks: string[];
  cues: { block: number; startUs: number; endUs: number; text: string; prefix: string; arrow: string; suffix: string }[];
  earliest: number;
  latest: number;
  embeddedTimes: boolean;
  hasEmpty: boolean;
}

// Media Workshop incorporates the Subtitle Toolkit block reader under MIT.
// Preserve identifiers, metadata blocks and placement on same-format shifts.
function timestamp(value: string): number {
  const match = /^(?:(\d+):)?([0-5]\d):([0-5]\d)[.,](\d{1,3})$/.exec(value);
  if (!match) throw new Error('Invalid subtitle timestamp ' + value);
  const seconds = Number(match[1] ?? 0) * 3600 + Number(match[2]) * 60 + Number(match[3]);
  const us = seconds * 1_000_000 + Number(match[4]!.padEnd(3, '0')) * 1000;
  if (!Number.isSafeInteger(us)) throw new Error('Subtitle timestamp exceeds the supported range.');
  return us;
}

const timeLine = /^([ \t]*)(\S+)([ \t]+-->[ \t]+)(\S+)([ \t].*)?$/;

export function parseCaptions(source: string): CaptionSheet {
  if (source.includes('\0')) throw new Error('Open a UTF-8 subtitle file.');
  const normalized = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const blocks = normalized.replace(/^\n+|\n+$/g, '').split(/\n[ \t]*\n+/);
  const vtt = /^WEBVTT(?:[ \t]|\n|$)/.test(blocks[0] ?? '');
  const cues: CaptionSheet['cues'] = [];
  let earliest = Infinity;
  let latest = 0;
  for (const [block, content] of blocks.entries()) {
    if (!content.trim()) continue;
    if (vtt && (block === 0 || /^(NOTE(?:[ \t]|$)|STYLE$|REGION$)/m.test(content.split('\n')[0]!))) {
      if (content.includes('-->')) throw new Error('Separate WebVTT headers and notes from cues with a blank line.');
      continue;
    }
    const lines = content.split('\n');
    const timing = lines[0]!.includes('-->') ? 0 : 1;
    const match = timeLine.exec(lines[timing] ?? '');
    const text = lines.slice(timing + 1).join('\n');
    if (!match || text.includes('-->') || (!vtt && timing && !/^\s*\d+\s*$/.test(lines[0]!)))
      throw new Error('Check the timing, text and blank lines around cue ' + (cues.length + 1) + '.');
    const startUs = timestamp(match[2]!);
    const endUs = timestamp(match[4]!);
    if (endUs <= startUs) throw new Error('Cue ' + (cues.length + 1) + ' must end after it starts.');
    earliest = Math.min(earliest, startUs);
    latest = Math.max(latest, endUs);
    // Save the non-time portions once, including an optional cue identifier.
    const prefix = (timing ? lines[0] + '\n' : '') + match[1]!;
    cues.push({ block, startUs, endUs, text, prefix, arrow: match[3]!, suffix: match[5] ?? '' });
  }
  if (!cues.length) throw new Error('No subtitle cues found. Choose an SRT or WebVTT file.');
  const embeddedTimes = vtt && /(?:^X-TIMESTAMP-MAP=|<(?:\d+:)?\d\d:\d\d\.\d{3}>)/m.test(normalized);
  return { format: vtt ? 'vtt' : 'srt', blocks, cues, earliest, latest, embeddedTimes,
    hasEmpty: cues.some((cue) => !cue.text.trim()) };
}

const entities: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', nbsp: '\u00a0', lrm: '\u200e', rlm: '\u200f', quot: '"', apos: "'",
};

function convertText(text: string, format: CaptionFormat) {
  if (format === 'vtt') return text
    .replace(/<\/?font\b[^>\n]*>/gi, '')
    .replace(/&(?!(?:amp|lt|gt|nbsp|lrm|rlm|quot|apos|#\d+|#x[\da-fA-F]+);)/g, '&amp;')
    .replace(/<(?!\/?(?:i|b|u)>)/gi, '&lt;');

  // Strip only real WebVTT annotations, then decode character references once.
  return text
    .replace(/<\/?(?:v|c|lang)(?:[. \t][^>\n]*)?>/gi, '')
    .replace(/&([a-z]+|#\d+|#x[\da-fA-F]+);/g, (reference, key: string) => {
      if (!key.startsWith('#')) return Object.hasOwn(entities, key) ? entities[key]! : reference;
      const point = key.startsWith('#x') ? parseInt(key.slice(2), 16) : Number(key.slice(1));
      if (point < 32 || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) return reference;
      return String.fromCodePoint(point);
    });
}

export const previewSize = 100;

export function renderCaptions(sheet: CaptionSheet, format: CaptionFormat, offsetMs: number): string {
  return render(sheet, format, offsetMs, 0, sheet.cues.length);
}

export function previewCaptions(sheet: CaptionSheet, format: CaptionFormat, offsetMs: number, page: number): string {
  const first = page * previewSize;
  if (!Number.isInteger(page) || first < 0 || first >= sheet.cues.length)
    throw new Error('Choose a page in the subtitle file.');
  return render(sheet, format, offsetMs, first, Math.min(sheet.cues.length, first + previewSize));
}

function render(sheet: CaptionSheet, format: CaptionFormat, offsetMs: number, first: number, end: number): string {
  if (!Number.isSafeInteger(offsetMs)) throw new Error('Enter a whole number of milliseconds.');
  if (sheet.embeddedTimes && (offsetMs !== 0 || format !== sheet.format))
    throw new Error('This WebVTT file uses inline timestamps or a timestamp map. Edit those timings separately.');
  // Validate every cue, including out-of-order cues outside the current preview.
  const offset = offsetMs * 1000;
  if (sheet.earliest + offset < 0 || !Number.isSafeInteger(sheet.latest + offset))
    throw new Error('This shift places a cue outside the timeline.');
  const stamp = (source: number) => {
    const time = dvdTimestamp(source + offset);
    return format === 'vtt' ? time : time.replace('.', ',');
  };
  const shifting = format === sheet.format;
  const from = first === 0 ? 0 : sheet.cues[first]!.block;
  const blocks = shifting ? sheet.blocks.slice(from, sheet.cues[end]?.block) :
    format === 'vtt' && first === 0 ? ['WEBVTT'] : [];
  for (let index = first; index < end; index++) {
    const cue = sheet.cues[index]!;
    const start = stamp(cue.startUs);
    const finish = stamp(cue.endUs);
    if (shifting) {
      const body = cue.text ? '\n' + cue.text : '';
      blocks[cue.block - from] = cue.prefix + start + cue.arrow + finish + cue.suffix + body;
    } else {
      const id = format === 'srt' ? String(index + 1) + '\n' : '';
      const body = convertText(cue.text, format).split('\n').filter((line) => line.trim()).join('\n');
      blocks.push(id + start + ' --> ' + finish + (body ? '\n' + body : ''));
    }
  }
  return blocks.join('\n\n') + '\n';
}
