import { expect, it } from 'vitest';
import { parseCaptions, previewCaptions, renderCaptions } from './subtitleStudio';

const srt = '1\n00:00:01,500 --> 00:00:03,000\nHello\nworld\n\n2\n00:00:03,500 --> 00:00:04,000\nDeuxième\n';

it('converts both ways with exact timing and multiline Unicode text', () => {
  const source = parseCaptions('\uFEFF' + srt.replaceAll('\n', '\r\n'));
  const vtt = renderCaptions(source, 'vtt', 750);
  expect(vtt).toContain('WEBVTT\n\n00:00:02.250 --> 00:00:03.750\nHello\nworld');
  expect(renderCaptions(parseCaptions(vtt), 'srt', -750)).toBe(srt);
});

it('preserves WebVTT notes, cue identifiers, styling and position when shifting', () => {
  const source = 'WEBVTT\n\nNOTE edited\n\nfirst\n00:01.250 --> 00:02.250 align:start\n<i>First.</i>\n';
  expect(renderCaptions(parseCaptions(source), 'vtt', -250)).toBe(
    source.replace('00:01.250 --> 00:02.250', '00:00:01.000 --> 00:00:02.000'),
  );
});

it('converts WebVTT annotations and entities without stripping literal text or decoding twice', () => {
  const sheet = parseCaptions('WEBVTT\n\n00:00.500 --> 00:02.000\n' +
    '<v Jo><c.red.large><lang en><b>A &amp; B</b></lang></c></v>\n&lt;voice&gt; &amp;lt; &#x1F340;');
  const output = renderCaptions(sheet, 'srt', 0);
  expect(output).toBe('1\n00:00:00,500 --> 00:00:02,000\n<b>A & B</b>\n<voice> &lt; 🍀\n');
});

it('escapes bare SRT ampersands and literal less-than signs while preserving formatted text', () => {
  const sheet = parseCaptions(srt.replace('Hello', 'A & B &amp; C < D <i>good</i>'));
  expect(renderCaptions(sheet, 'vtt', 0)).toContain('A &amp; B &amp; C &lt; D <i>good</i>');
  expect(renderCaptions(sheet, 'srt', 0)).toContain('A & B &amp; C < D <i>good</i>');
});

it('drops FFmpeg font wrappers without turning them into visible caption text', () => {
  const line = '<font face="Helvetica" size="22" color="#ffff00">Hello & <i>you</i></font>';
  const sheet = parseCaptions(srt.replace('Hello', line));
  const vtt = renderCaptions(sheet, 'vtt', 0);
  expect(parseCaptions(vtt).cues[0]!.text).toBe('Hello &amp; <i>you</i>\nworld');
  expect(renderCaptions(sheet, 'srt', 0)).toContain(line);
});

it('preserves extracted empty and clear cues, including their order and times', () => {
  const sheet = parseCaptions('1\n00:00:01,000 --> 00:00:01,100\n\n\n' + srt);
  const output = parseCaptions(renderCaptions(sheet, 'vtt', 250));
  expect(output.cues).toHaveLength(3);
  expect(output.cues[0]).toMatchObject({ startUs: 1_250_000, endUs: 1_350_000, text: '' });
  expect(output.cues[1]!.text).toBe('Hello\nworld');
  expect(parseCaptions(renderCaptions(output, 'srt', -250)).cues).toHaveLength(3);
});

it('rejects invalid shifts instead of silently clipping the first subtitle', () => {
  for (const shift of [-1501, 0.5, NaN, Infinity]) {
    expect(() => renderCaptions(parseCaptions(srt), 'srt', shift)).toThrow();
  }
});

it('does not shift only part of a timed WebVTT cue', () => {
  const sheet = parseCaptions('WEBVTT\n\n00:01.000 --> 00:02.000\nOne <00:01.500>two');
  expect(() => renderCaptions(sheet, 'vtt', 250)).toThrow(/inline timestamps/);
});

it('rejects malformed blocks instead of dropping cues', () => {
  for (const bad of ['', 'WEBVTT\n', srt.replace('\n\n2', '\n2'), srt.replace('03,000', '01,000'),
    srt.replace('03,000', '75,000'), 'WEBVTT\n00:01.000 --> 00:02.000\nmissing blank line\n']) {
    expect(() => parseCaptions(bad)).toThrow();
  }
});

it('pages shifted cues without losing notes, identifiers, empty cues or numbering', () => {
  const cues = Array.from({ length: 203 }, (_, i) =>
    'id-' + i + '\n  00:01.000\t--> 00:03.000 align:start' + (i === 100 ? '' : '\nLine ' + i));
  cues.splice(100, 0, 'NOTE near boundary');
  const sheet = parseCaptions('WEBVTT\n\n' + cues.join('\n\n') + '\n\nNOTE end');
  for (const format of ['srt', 'vtt'] as const) {
    const pages = [0, 1, 2].map((page) => previewCaptions(sheet, format, 100, page));
    expect(pages.join('\n')).toBe(renderCaptions(sheet, format, 100));
    expect(pages[1]).toContain(format === 'srt' ? '101\n00:00:01,100' : 'id-100\n  00:00:01.100\t-->');
  }
  expect(() => previewCaptions(sheet, 'vtt', 0, 3)).toThrow(/page/);
});

it('rejects shifts that only fail beyond the first preview page', () => {
  const prefix = 'WEBVTT\n\n' + '00:03.000 --> 00:04.000\nCaption\n\n'.repeat(100);
  const late = parseCaptions(prefix + '00:00.000 --> 00:01.000\nEarlier');
  expect(() => previewCaptions(late, 'vtt', -1, 0)).toThrow(/outside/);
  const timed = parseCaptions(prefix + '00:03.000 --> 00:04.000\n<00:03.200>Later');
  expect(() => previewCaptions(timed, 'vtt', 1, 0)).toThrow(/inline/);
});

it('recognizes timestamp maps with carriage-return line endings on every page', () => {
  const sheet = parseCaptions('\uFEFFWEBVTT\rX-TIMESTAMP-MAP=LOCAL:00:00:00.000,MPEGTS:0\r\r00:01.000 --> 00:02.000\rLine');
  expect(() => previewCaptions(sheet, 'vtt', 10, 0)).toThrow(/timestamp map/);
  expect(() => renderCaptions(sheet, 'srt', 0)).toThrow(/timestamp map/);
});
