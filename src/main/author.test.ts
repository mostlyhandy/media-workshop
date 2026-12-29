import assert from 'node:assert/strict';
import type { ChildProcess } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { closeSync, mkdirSync, openSync, writeFileSync, writeSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Effect, type Layer } from 'effect';
import { createHash } from 'node:crypto';
import { convert, prepareConversion, verifyConversion } from './conversion';
import * as publication from './publish';
import { AuthoringLive } from './runtime';
import { verifyIso } from './verifyIso';
import { scanScenes } from './scenes';
import { buildDisc } from './author';
import { probeMedia, prepareSubtitle, relinkFromFolder } from './media';
import { exportPackage, importPackage } from './packages';
import { runTool, resolveTool } from './tools';
import { addOriginal, createProject, ids } from '$lib/project';
import { compileFilmEncode, dvdRate, frameAt, timeAt } from '$lib/dvd';
import { microseconds } from '$lib/types/filmComposition.types';
import { compileFilmTimeline, projectFilmToSource } from '$lib/services/filmTimeline';
import {
  createButtonElement,
  createPage,
  documentFromConfig,
  documentToConfig
} from '$lib/services/menuExperienceDocument';

const run = <A, E>(program: Effect.Effect<A, E, Layer.Success<typeof AuthoringLive>>) =>
  Effect.runPromise(Effect.provide(program, AuthoringLive));

const haveDvd = !!(await resolveTool('dvdauthor'));
const haveSpumux = !!(await resolveTool('spumux'));
const isoTool = (await resolveTool('mkisofs')) ? 'mkisofs' : 'genisoimage';
const haveIso = !!(await resolveTool(isoTool));
const dvdDecoder = (await run(runTool('ffmpeg', ['-hide_banner', '-demuxers']))).stdout.includes('dvdvideo');
const requireDvd = process.env.DISC_COMPOSER_REQUIRE_DVD === '1';
if (requireDvd && !(haveDvd && haveSpumux && haveIso && dvdDecoder))
  throw new Error('Install dvdauthor, spumux, ISO tools and an FFmpeg build with dvdvideo.');

let root: string;
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'disc-composer-vitest-')));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

async function synthesize(
  path: string,
  rate = '30000/1001',
  height = 480,
  scene = false,
): Promise<void> {
  await run(runTool('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=s=720x${height}:r=${rate}:d=4${scene ? ",drawbox=color=blue:t=fill:enable='lt(t,1.3)'" : ''}`,
    '-f',
    'lavfi',
    '-i',
    'sine=sample_rate=48000:duration=4',
    '-c:v',
    'mpeg4',
    '-q:v',
    '3',
    '-threads',
    '2',
    '-c:a',
    'aac',
    '-shortest',
    path,
  ]));
}

const options: Parameters<typeof buildDisc>[2] = new AbortController().signal;
const report = (): void => {};
it('suggests a real scene change once, ignoring cuts removed from the film', async () => {
  const source = join(root, 'scenes.mov');
  await synthesize(source, '25', 576, true);
  const asset = await run(probeMedia(source));
  const film = addOriginal(createProject(), asset, true).composition.films[0]!;
  const cuts = await run(scanScenes(film, [asset], 'PAL', report));
  expect(cuts).toHaveLength(1);
  expect(cuts[0]).toBeCloseTo(1_320_000, -3);
  const clip = film.clips[0]!;
  const segments = [{ ...clip.segments[0]!, sourceStartUs: microseconds(1_600_000) }];
  expect(await run(scanScenes({ ...film, clips: [{ ...clip, segments }] }, [asset], 'PAL', report))).toEqual([]);
});

const hashes = async (folder: string, chapter = 1, onlyFirst = false): Promise<string[]> => {
  const { stdout } = await run(runTool('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'dvdvideo',
    '-title',
    '1',
    '-trim',
    '0',
    '-chapter_start',
    String(chapter),
    '-i',
    folder,
    '-map',
    '0:v:0',
    '-an',
    '-fps_mode',
    'passthrough',
    ...(onlyFirst ? ['-frames:v', '1'] : []),
    '-f',
    'framemd5',
    '-',
  ]));
  return stdout
    .split('\n')
    .filter((line) => line && !line.startsWith('#'))
    .map((line) => line.split(',').at(-1)!.trim());
};

it('probes a real source and encodes a DVD-compliant MPEG-2/AC-3 program', async () => {
  const source = join(root, 'compliance.mov');
  await synthesize(source);
  const asset = await run(probeMedia(source));
  expect(asset.videoTracks[0]!).toMatchObject({ codec: 'mpeg4', width: 720, height: 480 });
  const project = addOriginal(createProject(), asset, true);
  const destination = join(root, 'compliance.mpg');
  const plan = compileFilmEncode(project.composition.films[0]!, [asset], project.settings);
  const { filmEncodeArgs } = await import('$lib/dvd');
  await run(runTool('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    ...filmEncodeArgs(plan, project.settings, destination, 4_000_000),
  ]));
  const { stdout } = await run(runTool('ffprobe', [
    '-v',
    'error',
    '-show_streams',
    '-show_format',
    '-of',
    'json',
    destination,
  ]));
  const decoded = JSON.parse(stdout) as { format: { format_name: string }; streams: unknown[] };
  expect(decoded.format.format_name).toBe('mpeg');
  expect(decoded.streams).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        codec_name: 'mpeg2video',
        width: 720,
        height: 480,
        pix_fmt: 'yuv420p',
        r_frame_rate: '30000/1001',
        display_aspect_ratio: '16:9',
      }),
      expect.objectContaining({ codec_name: 'ac3', sample_rate: '48000', channels: 2 }),
      expect.objectContaining({ codec_name: 'dvd_nav_packet' }),
    ]),
  );
});

describe.each(['NTSC', 'PAL'] as const)('real %s chapter navigation', (format) => {
  const rate = dvdRate(format);
  const generate = async (scenario: string, marks: number[], edition?: 'cut' | 'scene' | 'two-pass') => {
    const source = join(root, `${format}-${scenario}.mov`);
    await synthesize(
      source,
      `${rate.numerator}/${rate.denominator}`,
      format === 'NTSC' ? 480 : 576,
      edition === 'scene' || edition === 'two-pass',
    );
    const asset = await run(probeMedia(source));
    const project = addOriginal(createProject(), asset, true);
    project.settings = { ...project.settings, format, aspect: '4:3', twoPass: edition === 'two-pass' };
    const original = project.composition.films[0]!;
    const clip = {
      ...original.clips[0]!,
      segments: [
        {
          id: ids.segment(),
          sourceStartUs: microseconds(500_000),
          sourceEndUs: microseconds(edition === 'cut' ? 1_500_000 : 3_500_000),
        },
        ...(edition === 'cut'
          ? [
              {
                id: ids.segment(),
                sourceStartUs: microseconds(2_000_000),
                sourceEndUs: microseconds(3_500_000),
              },
            ]
          : []),
      ],
    };
    const film = { ...original, clips: [clip] };
    const timeline = compileFilmTimeline(film, [asset], rate);
    const frameCount = frameAt(timeline.authoredDurationUs, rate);
    const frames = marks.map((frame) => (frame < 0 ? frameCount + frame : frame));
    project.composition = {
      ...project.composition,
      films: [
        {
          ...film,
          chapters: frames.map((frame) => {
            const point = projectFilmToSource(timeline, microseconds(timeAt(frame, rate)))!;
            return {
              id: ids.chapter(),
              kind: 'manual',
              label: `Frame ${frame}`,
              anchor: { clipId: point.clipId, sourceTimeUs: point.sourceTimeUs },
            };
          }),
        },
      ],
    };
    return { project, frames, frameCount };
  };
  const minimum = format === 'NTSC' ? 12 : 10;
  it.skipIf(!haveDvd || !dvdDecoder).each([
    { name: 'separate GOPs', marks: [23, 45, 67] },
    { name: 'after an interior cut', marks: [frameAt(1_000_000, rate) + 3], edition: 'cut' as const },
    { name: 'within one GOP', marks: [23, 36] },
    {
      name: 'at existing GOP cadence',
      marks: [format === 'NTSC' ? 36 : 30, format === 'NTSC' ? 49 : 43],
    },
    { name: 'at the minimum spacing', marks: [23, 23 + minimum] },
    { name: 'at zero', marks: [0] },
    { name: 'at the last frame', marks: [-1] },
    { name: 'near the end', marks: [-5] },
    { name: 'after a scene change', marks: [23], edition: 'scene' as const },
    { name: 'after a scene change in a two-pass encode', marks: [23], edition: 'two-pass' as const },
  ])('$name', async ({ name, marks, edition }) => {
    const { project, frames, frameCount } = await generate(name, marks, edition);
    const destination = join(root, `final-${format}-${name}`);
    await run(buildDisc(project, destination, options, report));
    const whole = await hashes(destination);
    expect(whole).toHaveLength(frameCount);
    for (const [index, frame] of frames.entries()) {
      const start = await hashes(destination, index + (frames[0]! === 0 ? 1 : 2), true);
      expect(start).toEqual([whole[frame]]);
    }
  });
  it.each([{ marks: [5] }, { marks: [23, 28] }, { marks: [23, 22 + minimum] }])(
    'refuses muxer-unsafe markers $marks in direct authoring',
    async ({ marks }) => {
      const { project } = await generate(`refuse-${marks.join('-')}`, marks);
      const destination = join(root, `refused-${format}-${marks.join('-')}`);
      await expect(run(buildDisc(project, destination, options, report))).rejects.toThrow(
        /Minimum chapter spacing/,
      );
      await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' });
      expect((await readdir(root)).filter((file) => file.startsWith('.disc-composer-'))).toHaveLength(0);
    },
  );
});

it.each(['ffmpeg', 'dvdauthor', isoTool] as const)('reaps %s and clears staging before returning cancellation', async (tool) => {
  if (tool !== 'ffmpeg' && (!haveDvd || (tool === isoTool && !haveIso))) return;
  const source = join(root, `cancel-${tool}.mov`);
  await synthesize(source);
  const project = addOriginal(createProject(), await run(probeMedia(source)), true);
  if (tool === isoTool) project.settings.output = 'iso';
  const destination = join(root, `cancel-${tool}-output`);
  const controller = new AbortController();
  const children = channel('child_process');
  let pid: number | undefined;
  const observe = (message: unknown): void => {
    const child = (message as { process: ChildProcess }).process;
    child.once('spawn', () => {
      if (basename(child.spawnfile).replace(/\.exe$/i, '') !== tool) return;
      pid = child.pid;
      controller.abort(new Error('Cancelled during authoring'));
    });
  };
  children.subscribe(observe);
  try {
    await expect(run(buildDisc(project, destination, controller.signal, report)))
      .rejects.toThrow('Cancelled during authoring');
  } finally {
    children.unsubscribe(observe);
  }
  expect(pid).toBeDefined();
  expect(() => process.kill(pid!, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await readdir(root)).filter((name) => name.startsWith('.disc-composer-'))).toEqual([]);
});

async function frameFlags(path: string) {
  const { stdout } = await run(runTool('ffprobe', [
    '-v', 'error', '-select_streams', 'v', '-show_frames', '-show_entries',
    'frame=interlaced_frame,top_field_first', '-of', 'csv=p=0', path,
  ]));
  return stdout.split('\n').filter((line) => /^[01],/.test(line)).map((line) => line.slice(0, 3));
}

async function makeFields(file: string, order: string) {
  const progressive = order === 'progressive';
  const rate = progressive ? '30000/1001' : '60000/1001';
  await run(runTool('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=720x480:rate=' + rate + ':duration=1',
    ...(progressive ? [] : ['-vf', 'interlace=scan=' + order, '-flags:v', '+ilme+ildct']),
    ...(file.endsWith('.vob') ? ['-target', 'ntsc-dvd'] : ['-c:v', 'mpeg2video']), file,
  ]));
}

async function checkFields(path: string, target: string, original: string[], dvd = false) {
  const plan = await run(prepareConversion(path, dvd ? 'dvd-folder' : 'video', 1));
  const index = plan.source.tracks.find((track) => track.type === 'video')!.index;
  await run(convert(plan, [index], 'h264', target, report, report));
  expect(await frameFlags(target)).toEqual(original);
}

it.each(['tff', 'bff', 'progressive'])('keeps %s frame flags on VOB, TS and MKV H.264 exports', async (order) => {
  for (const extension of ['vob', 'ts', 'mkv']) {
    const source = join(root, order + '.' + extension);
    await makeFields(source, order);
    const flags = await frameFlags(source);
    expect(flags.length).toBeGreaterThan(10);
    expect(new Set(flags)).toEqual(new Set([order === 'tff' ? '1,1' : order === 'bff' ? '1,0' : '0,0']));
    await checkFields(source, source + '-avc.mkv', flags);
  }
});

it('refuses to flatten interlaced fields or substitute a different codec for HEVC', async () => {
  const source = join(root, 'fields-hevc.mkv');
  const output = join(root, 'rejected-hevc.mkv');
  await makeFields(source, 'tff');
  const plan = await run(prepareConversion(source, 'video', 1));
  await expect(run(convert(plan, [0], 'hevc', output, report, report))).rejects.toThrow(
    process.platform === 'darwin' ? /progressive video/ : /requires Apple VideoToolbox/);
  await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('keeps interlaced DV frames even without a stream field label', async () => {
  const source = join(root, 'capture.avi');
  await run(runTool('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=720x480:rate=30000/1001:duration=1',
    '-pix_fmt', 'yuv411p', '-c:v', 'dvvideo', '-threads:v', '1', source,
  ]));
  const flags = await frameFlags(source);
  expect(flags.length).toBeGreaterThan(10);
  expect(new Set(flags)).toEqual(new Set(['1,0']));
  await checkFields(source, source + '.mkv', flags);
});

it('refuses mixed field order before H.264 encoding even with a progressive opening', async () => {
  const intro = join(root, 'intro.vob');
  const body = join(root, 'body.vob');
  const mixed = join(root, 'mixed.vob');
  await makeFields(intro, 'progressive');
  await makeFields(body, 'tff');
  await writeFile(mixed, Buffer.concat([await readFile(intro), await readFile(body)]));
  expect(new Set(await frameFlags(mixed))).toEqual(new Set(['0,0', '1,1']));
  const plan = await run(prepareConversion(mixed, 'video', 1));
  const progress = vi.fn();
  const video = plan.source.tracks.find((track) => track.type === 'video')!;
  await expect(run(convert(plan, [video.index], 'h264', mixed + '.mkv', progress, report))).rejects.toThrow(/Copy original/);
  expect(progress.mock.calls.some(([, line]) => String(line).startsWith('Writing'))).toBe(false);
  await expect(stat(mixed + '.mkv')).rejects.toMatchObject({ code: 'ENOENT' });
});

it.skipIf(!haveDvd || !dvdDecoder)('keeps interlaced fields through the dvdvideo demuxer', async () => {
  const vob = join(root, 'dvd-fields.vob');
  const folder = join(root, 'field-disc');
  const xml = join(root, 'field-disc.xml');
  await makeFields(vob, 'tff');
  await writeFile(xml, '<dvdauthor format="ntsc"><vmgm/><titleset><titles><pgc><vob file="dvd-fields.vob"/>' +
    '</pgc></titles></titleset></dvdauthor>');
  await run(runTool('dvdauthor', ['-o', folder, '-x', xml], { cwd: root }));
  const flags = await frameFlags(vob);
  expect(new Set(flags)).toEqual(new Set(['1,1']));
  await checkFields(folder, folder + '.mkv', flags, true);
});

it('verifies the selected video duration when dropping longer audio or subtitles', async () => {
  const source = join(root, 'long-tail.mkv');
  const sub = join(root, 'long-tail.srt');
  await writeFile(sub, '1\n00:00:00,300 --> 00:00:04,000\nEnd\n');
  await run(runTool('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=160x120:r=25:d=1',
    '-f', 'lavfi', '-i', 'sine=duration=2', '-i', sub, '-c:v', 'mpeg4', '-c:a', 'pcm_s16le', '-c:s', 'srt', source,
  ]));
  const plan = await run(prepareConversion(source, 'video', 1));
  expect(plan.source.duration).toBeCloseTo(4, 1);
  for (const indices of [[0], [0, 1]]) {
    const out = join(root, 'only-' + indices.length + '.mkv');
    await run(convert(plan, indices, 'copy', out, report, report));
    expect((await run(prepareConversion(out, 'video', 1))).source.duration).toBeCloseTo(indices.length, 1);
  }
});

it('refuses unsupported exclusive publication before writing video', async () => {
  const source = join(root, 'volume.mov');
  const output = join(root, 'cant-publish.mkv');
  await synthesize(source);
  const plan = await run(prepareConversion(source, 'video', 1));
  const move = vi.spyOn(publication, 'publishExclusive').mockImplementation(() => {
    throw new Error('Could not publish MKV (ENOTSUP).');
  });
  const progress = vi.fn();
  try {
    await expect(run(convert(plan, [0], 'copy', output, progress, report))).rejects.toThrow(/ENOTSUP/);
    expect(progress).not.toHaveBeenCalled();
    await expect(stat(output)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await readdir(root)).filter((name) => name.startsWith('.media-workshop-'))).toEqual([]);
  } finally {
    move.mockRestore();
  }
});

it('selects MKV streams, rejects changed sources and never overwrites an output arriving during verification', async () => {
  const source = join(root, 'select.mov');
  const output = join(root, 'selected.mkv');
  await synthesize(source);
  const plan = await run(prepareConversion(source, 'video', 1));
  const video = plan.source.tracks.filter((track) => track.type === 'video');
  const indices = video.map((track) => track.index);
  await run(convert(plan, indices, 'copy', output, report, report));
  const result = await run(prepareConversion(output, 'video', 1));
  expect(result.source.tracks.map((track) => track.type)).toEqual(['video']);
  expect(() => verifyConversion(plan.source, video, { ...result.source, duration: 123 })).toThrow(/duration/);
  expect(() => verifyConversion(plan.source, video, { ...result.source, chapters: [0, 2] })).toThrow(/chapter/);
  expect(() => verifyConversion(plan.source, [], result.source)).toThrow(/count/);
  const collision = join(root, 'later.mkv');
  await expect(run(convert(plan, indices, 'copy', collision, (_, line) => {
    if (line.startsWith('Checking tracks')) writeFileSync(collision, 'preserve me');
  }, report))).rejects.toThrow(/publish/);
  expect(await readFile(collision, 'utf8')).toBe('preserve me');
  await expect(run(convert(plan, [990], 'copy', collision, report, report))).rejects.toThrow(/Select one/);
  await truncate(source, 20);
  await expect(run(convert(plan, indices, 'copy', output + '.mkv', report, report))).rejects.toThrow(/changed/);
  expect((await readdir(root)).filter((name) => name.startsWith('.media-workshop-'))).toEqual([]);
});

it.skipIf(!haveDvd || !dvdDecoder || !haveIso).each(['folder', 'iso'] as const)(
  'extracts an unprotected authored DVD %s title with audio into an MKV', async (output) => {
    const source = join(root, 'input-' + output + '.mov');
    const disc = join(root, output === 'iso' ? 'disc-test.iso' : 'disc-test');
    await synthesize(source);
    const project = addOriginal(createProject(), await run(probeMedia(source)), true);
    project.settings.output = output;
    await run(buildDisc(project, disc, options, report));
    const plan = await run(prepareConversion(disc, output === 'iso' ? 'dvd-iso' : 'dvd-folder', 1));
    expect(plan.source.tracks.map((track) => track.type)).toContain('audio');
    const destination = disc + '.mkv';
    await run(convert(plan, plan.source.tracks.map((track) => track.index), 'copy', destination, report, report));
    const file = await run(probeMedia(destination));
    expect(file.audioStreams.length).toBeGreaterThan(0);
    expect(file.videoTracks[0]?.codec).toBe('mpeg2video');
  },
);

it.skipIf(!haveDvd || !haveIso).each(['folder', 'iso'] as const)(
  'preserves a %s destination created during the job', async (output) => {
    const source = join(root, `collision-${output}.mov`);
    await synthesize(source);
    const project = addOriginal(createProject(), await run(probeMedia(source)), true);
    project.settings.output = output;
    const destination = join(root, `collision-${output}`);
    await expect(run(buildDisc(project, destination, options, (_progress, line) => {
      if (line !== 'Authoring VIDEO_TS') return;
      if (output === 'folder') mkdirSync(destination);
      else writeFileSync(destination, 'original image');
    }))).rejects.toThrow();
    if (output === 'folder') expect(await readdir(destination)).toEqual([]);
    else expect(await readFile(destination, 'utf8')).toBe('original image');
    expect((await readdir(root)).filter((name) => name.startsWith('.disc-composer-'))).toEqual([]);
  },
);

it.skipIf(!haveDvd)('rejects an original changed after encoding without publishing the disc', async () => {
  const source = join(root, 'changed-during-author.mov');
  const destination = join(root, 'changed-during-author');
  await synthesize(source);
  // Pad past the fingerprint samples, then edit a byte without changing the file length.
  await truncate(source, 8 * 1024 * 1024);
  const project = addOriginal(createProject(), await run(probeMedia(source)), true);
  await expect(run(buildDisc(project, destination, options, (_progress, line) => {
    if (line === 'Authoring VIDEO_TS') {
      const fd = openSync(source, 'r+');
      try {
        writeSync(fd, Buffer.from([1]), 0, 1, 3 * 1024 * 1024);
      } finally {
        closeSync(fd);
      }
    }
  }))).rejects.toThrow(/changed during authoring/);
  await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' });
  expect((await readdir(root)).filter((name) => name.startsWith('.disc-composer-'))).toEqual([]);
});

it('finds a missing original in a subfolder and leaves ambiguous copies unresolved', async () => {
  const source = join(root, 'recursive-source.mov');
  await synthesize(source);
  const original = await run(probeMedia(source));
  const missing = { ...original, linkedPath: join(root, 'missing', 'ORIGINAL.mov') };
  const folder = join(root, 'relink');
  const first = join(folder, 'day-one', 'original.mov');
  await mkdir(join(folder, 'day-one'), { recursive: true });
  await copyFile(source, first);
  expect(await run(relinkFromFolder([missing], folder))).toEqual([{ ...original, linkedPath: first }]);
  await copyFile(source, join(folder, 'original.mov'));
  expect(await run(relinkFromFolder([missing], folder))).toEqual([{ ...missing, availability: 'missing' }]);
});

it('refuses a partially malformed SRT before a transcoder can discard cues', async () => {
  const source = join(root, 'with-subtitles.mov');
  await synthesize(source);
  const asset = await run(probeMedia(source));
  const srt = join(root, 'malformed.srt');
  await writeFile(srt, '1\n00:00:00,050 --> 00:00:01,000\nGood cue\n\n2\nbad timing\nLost cue\n');
  const cache = join(root, 'subtitle-cache');
  await expect(run(prepareSubtitle(asset, cache, srt))).rejects.toThrow(/malformed cues/);
  expect(await readdir(cache)).toEqual([]);
});

it.skipIf(!haveDvd || !haveSpumux)('proves each menu page separately or refuses an ambiguous menu video', async () => {
  const source = join(root, 'two-pages.mov');
  await synthesize(source);
  const project = addOriginal(createProject(), await run(probeMedia(source)), true);
  const document = documentFromConfig(project.menu);
  const main = document.pages[0]!;
  const filmId = project.composition.films[0]!.id;
  const other = createPage({ id: 'second', name: 'Second', kind: 'index' });
  const next = createButtonElement(main, { label: 'Next', action: { type: 'navigate_page', pageId: other.id } });
  const play = createButtonElement(other, { label: 'Play', action: { type: 'play_all' } });
  const back = createButtonElement({ ...other, elements: [play] }, { label: 'Back', action: { type: 'back' } });
  project.menu = documentToConfig({
    ...document, enabled: true, isConfigured: true,
    pages: [
      { ...main, durationUs: 5_000_000, elements: [next], defaultFocusButtonId: next.id,
        background: { color: '#000000', filmId, look: 'First edition', motion: 'still' } },
      { ...other, durationUs: 5_000_000, elements: [play, back], defaultFocusButtonId: play.id,
        background: { color: '#ff0000', filmId, look: 'Alpine', motion: 'zoom_in' } },
    ],
  });
  const destination = join(root, 'two-pages');
  const proof = () => run(buildDisc(project, destination, options, report, true));
  if (!dvdDecoder) {
    await expect(proof()).rejects.toThrow(/dvdvideo/);
    await expect(stat(destination)).rejects.toMatchObject({ code: 'ENOENT' });
    return;
  }
  const children = channel('child_process');
  let extractions = 0;
  const count = (message: unknown) => {
    const child = (message as { process: ChildProcess }).process;
    child.once('spawn', () => {
      if (child.spawnargs.includes('scale=1440:-2')) extractions++;
    });
  };
  children.subscribe(count);
  try {
    await proof();
  } finally {
    children.unsubscribe(count);
  }
  expect(extractions).toBe(1);
  const frames = async (index: number) => (await run(runTool('ffmpeg', [
    '-v', 'error', '-i', join(destination, 'preview', `menu-${index}.webm`),
    '-an', '-f', 'framemd5', '-',
  ]))).stdout.trim().split('\n').filter((line) => line.startsWith('0,')).map((line) => line.split(',').at(-1)!.trim());
  const first = await frames(0);
  const second = await frames(1);
  expect(first).toHaveLength(150);
  expect(second).toHaveLength(150);
  expect(first[0]).toMatch(/^[a-f0-9]{32}$/);
  expect(second[0]).toMatch(/^[a-f0-9]{32}$/);
  expect(second[0]).not.toBe(first[0]);
  expect(second.at(-1)).not.toBe(second[0]);
});

it.skipIf(!haveDvd || !haveSpumux || !haveIso)(
  'authors and packages a disc with menu, subtitles and multiple title sets',
  async () => {
    const source = join(root, 'typed menu & subtitles.mov');
    await synthesize(source);
    const asset = await run(probeMedia(source));
    const subtitlePath = join(root, 'script.srt');
    await writeFile(subtitlePath, '1\n00:00:00,100 --> 00:00:01,500\nChapter & credits\n');
    const subtitle = await run(prepareSubtitle(asset, root, subtitlePath));
    const project = addOriginal(
      createProject('Menu and subtitles'),
      { ...asset, subtitleAssets: [subtitle] },
      true,
    );
    const second = await run(probeMedia(source));
    const withFilms = addOriginal(project, second, true);
    const [first, secondFilm] = withFilms.composition.films;
    assert.ok(first && secondFilm);
    withFilms.composition = {
      ...withFilms.composition,
      films: [
        {
          ...first,
          subtitleStreams: [
            {
              id: ids.subtitleStream(),
              name: 'English',
              dvdLanguage: 'en',
              role: 'subtitles',
              isEnabled: true,
              isDefault: true,
              contributions: [{ clipId: first.clips[0]!.id, subtitleAssetId: subtitle.id }],
            },
          ],
        },
        secondFilm,
      ],
    };
    const document = documentFromConfig(withFilms.menu);
    const page = { ...document.pages[0]!, durationUs: 5_000_000 };
    const button = createButtonElement(page, { label: 'Play all', action: { type: 'play_all' } });
    withFilms.menu = documentToConfig({
      ...document,
      enabled: true,
      isConfigured: true,
      pages: [{ ...page, elements: [button], defaultFocusButtonId: button.id }],
    });
    const destination = join(root, 'menu-dvd');
    await run(buildDisc(withFilms, destination, options, report));
    expect(await readdir(join(destination, 'VIDEO_TS'))).toEqual(
      expect.arrayContaining(['VIDEO_TS.VOB', 'VTS_01_1.VOB', 'VTS_02_1.VOB']),
    );
    const image = join(root, 'menu.iso');
    await run(
      buildDisc(
        { ...withFilms, settings: { ...withFilms.settings, output: 'iso' } },
        image,
        options,
        report,
      ),
    );
    expect((await stat(image)).size).toBeGreaterThan(1_000_000);
    const log: string[] = [];
    await run(verifyIso(image, options, (_progress, line) => log.push(line)));
    const digest = createHash('sha256').update(await readFile(image)).digest('hex');
    expect(log).toContain(`Found 2 DVD title set(s) on UDF.`);
    expect(log.at(-1)).toContain(`SHA-256 ${digest}`);
    if (dvdDecoder) expect(await hashes(image)).toEqual(await hashes(destination));

    withFilms.thumbnailPath = source;
    const archive = join(root, 'Project.nvcproject');
    await run(exportPackage(withFilms, archive));
    let saved: string | undefined;
    const restored = await run(importPackage(archive, join(root, 'imports'), (project) => Effect.sync(() => { saved = project.id; })));
    expect(restored.id).toBe(saved);
    const restoredAsset = restored.composition.mediaAssets[0]!;
    expect(restoredAsset.displayName).toBe(asset.displayName);
    expect(restored.thumbnailPath).toBe(restoredAsset.linkedPath);
    const restoredSubtitle = restoredAsset.subtitleAssets[0]!;
    expect(restoredSubtitle.provenance.kind).toBe('external');
    if (restoredSubtitle.provenance.kind === 'external') {
      expect(restoredSubtitle.provenance.sourcePath).not.toBe(restoredSubtitle.filePath);
      expect(await readFile(restoredSubtitle.provenance.sourcePath)).toEqual(await readFile(subtitlePath));
    }
    expect(restored.id).not.toBe(withFilms.id);
    expect(restored.menu.pages[0]!.buttons[0]!.action.type).toBe('play_all');
    expect(restored.composition.films[0]!.subtitleStreams[0]!.contributions[0]!.clipId).toBe(
      restored.composition.films[0]!.clips[0]!.id,
    );
    expect(await readFile(restored.composition.mediaAssets[0]!.linkedPath)).toEqual(
      await readFile(source),
    );
  },
);

it.skipIf(!haveIso)('checks ISO9660 directory entries and rejects incomplete or empty DVD images', async () => {
  const folder = join(root, 'iso inventory');
  const video = join(folder, 'VIDEO_TS');
  await mkdir(video, { recursive: true });
  async function pack(name: string): Promise<string> {
    const image = join(root, name + '.iso');
    await run(runTool(isoTool, ['-quiet', '-o', image, folder]));
    return image;
  }
  await writeFile(join(video, 'VTS_01_0.IFO'), 'DVDVIDEO-VTS');
  await expect(run(verifyIso(await pack('missing manager'), options, report))).rejects.toThrow(/VIDEO_TS.IFO/);
  await writeFile(join(video, 'VIDEO_TS.IFO'), 'DVDVIDEO-VMG');
  await writeFile(join(video, 'VTS_01_1.VOB'), '');
  await expect(run(verifyIso(await pack('empty title'), options, report))).rejects.toThrow(/title set/);
  await writeFile(join(video, 'VTS_01_1.VOB'), 'title payload');
  const lines: string[] = [];
  await run(verifyIso(await pack('ISO9660'), options, (_, line) => lines.push(line)));
  await writeFile(join(video, 'VIDEO_TS.IFO'), 'wrong header');
  await expect(run(verifyIso(await pack('invalid manager'), options, report))).rejects.toThrow(/navigation header/);
  expect(lines).toContain('Found 1 DVD title set(s) on ISO9660.');
  const empty = join(root, 'empty.iso');
  await writeFile(empty, '');
  await expect(run(verifyIso(empty, options, report))).rejects.toThrow(/nonempty/);
  await writeFile(empty, Buffer.alloc(2048));
  await expect(run(verifyIso(empty, options, report))).rejects.toThrow();
});
