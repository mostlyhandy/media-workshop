import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect } from 'effect';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { dvdAudioCodec, dvdRate, timeAt, xml, type AuthoredTitle } from '$lib/dvd';
import { writeDvdImage } from './dvdImage';
import { authorDvdNavigation } from './dvdNavigation';
import { validTitleExtent, type Profile } from './dvdNavigationPacks';
import { verifyDvdNavigation } from './dvdNavigationVerify';
import { resolveTool, runTool, ToolRunner } from './tools';

const run = async (tool: 'ffprobe' | 'ffmpeg' | 'dvdauthor', args: string[]) =>
  (await Effect.runPromise(Effect.provide(runTool(tool, args), ToolRunner.live))).stdout;

const dvdReader = (await run('ffmpeg', ['-hide_banner', '-demuxers'])).includes('dvdvideo') &&
  (await run('ffprobe', ['-hide_banner', '-demuxers'])).includes('dvdvideo');
if (!dvdReader && process.env.DISC_COMPOSER_REQUIRE_DVD === '1')
  throw new Error('The navigation tests require FFmpeg and FFprobe with dvdvideo support.');

let folder: string;
beforeEach(async () => { folder = await mkdtemp(join(tmpdir(), 'dvd-navigation-')); });
afterEach(async () => { await rm(folder, { recursive: true, force: true }); });

const ntsc = { format: 'NTSC', audio: 'AC3', aspect: '16:9' } as const;
const pal = { format: 'PAL', audio: 'AC3', aspect: '4:3' } as const;

async function encode(profile: Profile, id = 'one'): Promise<AuthoredTitle> {
  const file = join(folder, id + '.mpg');
  const rate = dvdRate(profile.format);
  const second = profile.format === 'NTSC' ? 30 : 25;
  const chapters = [0, second].map((frame) => ({
    frame, id: String(frame), label: String(frame), timeUs: timeAt(frame, rate),
  }));
  const height = profile.format === 'NTSC' ? 480 : 576;
  await run('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i',
    `testsrc2=s=720x${height}:r=${rate.numerator}/${rate.denominator}:d=2${id === 'one' ? '' : ',hflip'}`,
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=2',
    '-target', profile.format === 'NTSC' ? 'ntsc-dvd' : 'pal-dvd',
    '-c:a', dvdAudioCodec[profile.audio], ...(profile.audio === 'PCM' ? [] : ['-b:a', '192k']),
    '-threads', '1', '-aspect', profile.aspect, '-sc_threshold', '1000000000',
    '-force_key_frames', String(chapters[1]!.timeUs / 1_000_000), file,
  ]);
  return { file, chapters, id, subtitles: [], audioLanguage: 'eng' };
}

async function frames(input: string[]) {
  const output = await run('ffmpeg', [
    '-v', 'error', ...input, '-map', '0:v:0', '-fps_mode', 'passthrough', '-f', 'framemd5', '-',
  ]);
  return output.split('\n').filter((line) => line && line[0] !== '#').map((line) => line.split(',').at(-1)!.trim());
}

it.each([ntsc, pal])('authors $format from staged packs without altering the source', async (profile) => {
  const input = await encode(profile);
  const before = await readFile(input.file);
  expect(await authorDvdNavigation(folder, profile, [input])).toBe(true);
  await verifyDvdNavigation(folder, undefined, [2]);
  expect(before.equals(await readFile(input.file))).toBe(true);
  for (const name of ['VIDEO_TS', 'VTS_01_0']) {
    const path = join(folder, 'VIDEO_TS', name);
    expect((await readFile(path + '.IFO')).equals(await readFile(path + '.BUP'))).toBe(true);
  }
});

it.skipIf(!dvdReader).each([ntsc, pal])('imports and decodes $format titles and seeks to exact chapter frames', async (profile) => {
  const inputs = [await encode(profile), await encode(profile, 'two')];
  inputs.push({ ...inputs[0]!, id: 'three', audioLanguage: 'spa' });
  expect(await authorDvdNavigation(folder, profile, inputs)).toBe(true);
  await verifyDvdNavigation(folder, undefined, [2, 2, 2]);
  for (const [index, title] of inputs.entries()) {
    const dvd = ['-f', 'dvdvideo', '-trim', '0', '-title', String(index + 1)];
    const probe = JSON.parse(await run('ffprobe', [
      '-v', 'error', ...dvd, '-preindex', '1', '-i', folder,
      '-show_entries', 'stream=codec_name:stream_tags=language:chapter=start_time', '-of', 'json',
    ])) as { streams: unknown[]; chapters: { start_time: string }[] };
    expect(probe.streams).toContainEqual(expect.objectContaining({ codec_name: 'mpeg2video' }));
    expect(probe.streams).toContainEqual(expect.objectContaining({ codec_name: 'ac3', tags: { language: title.audioLanguage } }));
    expect(probe.chapters).toHaveLength(2);
    const chapter = title.chapters[1]!;
    expect(Number(probe.chapters[1]!.start_time)).toBeCloseTo(chapter.timeUs / 1_000_000, 4);
    const source = await frames(['-i', title.file]);
    expect(source).toHaveLength(chapter.frame * 2);
    expect(await frames([...dvd, '-i', folder])).toEqual(source);
    expect(await frames([...dvd, '-chapter_start', '2', '-i', folder])).toEqual(source.slice(chapter.frame));
  }
});

it.skipIf(!dvdReader).each(['AC3', 'MP2', 'PCM'] as const)('decodes %s stereo from an authored PAL title', async (audio) => {
  const profile = { ...pal, audio };
  const title = await encode(profile);
  expect(await authorDvdNavigation(folder, profile, [title])).toBe(true);
  const decoded = await run('ffmpeg', [
    '-v', 'error', '-f', 'dvdvideo', '-trim', '0', '-i', folder, '-map', '0:a:0', '-f', 'framemd5', '-',
  ]);
  expect(decoded.split('\n').filter((line) => line.startsWith('0,')).length).toBeGreaterThan(20);
});

it.skipIf(!await resolveTool('dvdauthor'))('checks fallback discs with a video manager menu and multiple sets', async () => {
  const input = await encode(pal);
  const file = xml(input.file);
  const path = join(folder, 'fallback');
  const descriptor = join(folder, 'fallback.xml');
  await writeFile(descriptor, `<dvdauthor jumppad="yes" format="pal">
    <vmgm><fpc>jump menu 1;</fpc><menus><pgc entry="title"><vob file="${file}"/><post>jump title 1;</post></pgc></menus></vmgm>
    ${['en', 'de'].map((language) => `<titleset><titles><audio lang="${language}"/><pgc>
      <vob file="${file}" chapters="0,1"/><post>call vmgm menu 1;</post></pgc></titles></titleset>`).join('')}
    </dvdauthor>`);
  await run('dvdauthor', ['-o', path, '-x', descriptor]);
  await verifyDvdNavigation(path, undefined, [2, 2]);
  await rm(join(path, 'VIDEO_TS', 'VIDEO_TS.VOB'));
  await expect(verifyDvdNavigation(path)).rejects.toThrow(/menu VOB/);
});

it('rejects bad sector links, missing chapters and mismatched navigation backups', async () => {
  const input = await encode(ntsc);
  expect(await authorDvdNavigation(folder, ntsc, [input])).toBe(true);
  await expect(verifyDvdNavigation(folder, undefined, [3])).rejects.toThrow(/title mapping/);
  const path = join(folder, 'VIDEO_TS', 'VTS_01_1.VOB');
  const bytes = await readFile(path);
  bytes.writeUInt32BE(1, 1345);
  await writeFile(path, bytes);
  await expect(verifyDvdNavigation(folder)).rejects.toThrow(/VOBU link/);
  const backup = join(folder, 'VIDEO_TS', 'VTS_01_0.BUP');
  const copy = await readFile(backup);
  copy[0] = 0;
  await writeFile(backup, copy);
  await expect(verifyDvdNavigation(folder)).rejects.toThrow(/backup/);
});

it('declines unsupported inputs before creating any output, even for a later title', async () => {
  const title = await encode(ntsc);
  const extra = { ...title, id: 'other' };
  for (const other of [
    { ...extra, subtitles: [{ language: 'es', isDefault: false }] },
    { ...extra, chapters: [...title.chapters, { id: 'bad', frame: 31, label: 'Inside GOP', timeUs: 1034367 }] },
  ]) expect(await authorDvdNavigation(folder, ntsc, [title, other])).toBe(false);
  await expect(authorDvdNavigation(folder, ntsc, [title], AbortSignal.abort(new Error('cancelled'))))
    .rejects.toThrow('cancelled');
  await writeFile(title.file, Buffer.alloc(2048));
  await expect(authorDvdNavigation(folder, ntsc, [title])).rejects.toThrow(/pack header/);
  await writeFile(title.file, Buffer.alloc(2047));
  await expect(authorDvdNavigation(folder, ntsc, [title])).rejects.toThrow(/Incomplete/);
  expect(await readdir(folder)).toEqual(['one.mpg']);
});

it('accepts exact and legacy padded short sets but rejects arbitrary sector gaps', () => {
  expect(validTitleExtent(15, 6, 3)).toBe(true);
  expect(validTitleExtent(16, 6, 3)).toBe(true);
  expect(validTitleExtent(17, 6, 3)).toBe(false);
  expect(validTitleExtent(16, 6, 5)).toBe(false);
});

it('separates backup and IFO sectors even on a single-frame title', async () => {
  const file = join(folder, 'tiny.mpg');
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=720x480:r=30000/1001',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '0.033', '-target', 'ntsc-dvd', '-aspect', '16:9', file]);
  const tiny = { file, id: 'tiny', subtitles: [], audioLanguage: null,
    chapters: [{ frame: 0, timeUs: 0, id: 'start', label: 'Start' }] };
  const disc = join(folder, 'tiny');
  await mkdir(disc);
  expect(await authorDvdNavigation(disc, ntsc, [tiny])).toBe(true);
  await verifyDvdNavigation(disc, undefined, [1]);
  const iso = join(folder, 'tiny.iso');
  await writeDvdImage(disc, iso, 'TINY', 4_700_000_000);
  const image = await readFile(iso);
  const ifo = await readFile(join(disc, 'VIDEO_TS', 'VTS_01_0.IFO'));
  const first = image.indexOf(ifo); // IFO followed by its identical backup.
  expect(first).toBeGreaterThan(0);
  expect(Math.floor((first + ifo.length - 1) / 32768)).toBeLessThan(Math.floor(image.lastIndexOf(ifo) / 32768));
});
