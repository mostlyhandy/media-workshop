import { Effect, type Layer } from 'effect';
import { writeFileSync } from 'node:fs';
import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { addOriginal, createProject, ids, type Project } from '$lib/project';
import { microseconds as us } from '$lib/types/filmComposition.types';
import { decodeRequest } from './contracts';
import { Jobs } from './jobs';
import { fileInput, inspectMedia, prepareSubtitle, probeMedia } from './media';
import { AuthoringLive } from './runtime';
import { runTool, ToolExitError, ToolRunner } from './tools';
import { exportVideo } from './video-export';

const run = <A, E>(program: Effect.Effect<A, E, Layer.Success<typeof AuthoringLive>>) =>
  Effect.runPromise(Effect.provide(program, AuthoringLive));
const segment = (start: number, end: number) => ({ id: ids.segment(), sourceStartUs: us(start), sourceEndUs: us(end) });
const ignore = () => {};
let root: string;
let project: Project;
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'workshop-video-')));
  const source = join(root, 'take #1.mov');
  await run(runTool('ffmpeg', [
    '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
    "color=red:s=1280x720:r=25:d=3,drawbox=color=green:t=fill:enable='between(t,1,1.99)',drawbox=color=blue:t=fill:enable='gte(t,2)'",
    '-f', 'lavfi', '-i', 'sine=440:r=48000:d=3', '-f', 'lavfi', '-i', 'sine=880:r=48000:d=3',
    '-map', '0:v', '-map', '1:a', '-map', '2:a', '-c:v', 'mpeg4', '-threads', '2', '-c:a', 'pcm_s16le', source,
  ]));
  const original = await run(probeMedia(source));
  const path = join(root, 'text.srt');
  await writeFile(path, '1\n00:00:01,100 --> 00:00:01,300\nRemoved\n\n2\n00:00:02,300 --> 00:00:02,600\nHello </script>\n');
  const subtitle = await run(prepareSubtitle(original, root, path));
  const asset = { ...original, subtitleAssets: [subtitle] };
  project = addOriginal(createProject('Home <movies>'), asset, true);
  const film = project.composition.films[0]!;
  const clip = {
    ...film.clips[0]!, selectedAudioStreamIndex: 2,
    segments: [segment(200_000, 800_000), segment(2_200_000, 2_800_000)],
  };
  const anchor = (time: number) => ({ clipId: clip.id, sourceTimeUs: us(time) });
  const second = {
    ...film, id: ids.film(), discOrder: 1, name: 'Second <script>',
    clips: [clip, { ...clip, id: ids.clip(), selectedAudioStreamIndex: null, segments: [segment(1_000_000, 1_400_000)] }],
    posterAnchor: anchor(2_400_000),
    chapters: [
      { id: ids.chapter(), kind: 'manual' as const, label: 'Blue #1 & friends', anchor: anchor(2_200_000) },
      { id: ids.chapter(), kind: 'manual' as const, label: 'Parked', anchor: anchor(1_200_000) },
    ],
    subtitleStreams: [{
      id: ids.subtitleStream(), name: 'English', dvdLanguage: 'en', role: 'subtitles' as const,
      isEnabled: true, isDefault: true, contributions: [{ clipId: clip.id, subtitleAssetId: subtitle.id }],
    }],
  };
  const first = {
    ...film, discOrder: 0, name: 'First',
    clips: [{ ...clip, id: ids.clip(), selectedAudioStreamIndex: 1, segments: [segment(1_000_000, 1_800_000)] }],
  };
  project.composition = { mediaAssets: [asset], films: [second, first] };
});
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

async function colors(file: string) {
  const path = file + '.rgb';
  await run(runTool('ffmpeg', ['-nostdin', '-v', 'error', ...fileInput(file), '-map', '0:v:0',
    '-vf', 'scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', '-'], { output: path }));
  const rgb = await readFile(path);
  return Array.from({ length: rgb.length / 3 }, (_, i) => {
    const pixel = rgb.subarray(i * 3, i * 3 + 3);
    return 'RGB'[pixel.indexOf(Math.max(...pixel))];
  }).join('');
}

it('exports the edited disc order, chosen audio, silence, active chapters and retimed text to a single HD MP4', async () => {
  const file = join(root, 'whole.mp4');
  const published = vi.fn();
  expect(await run(exportVideo(project, 'mp4', file, ignore, published))).toBe(file);
  expect(published).toHaveBeenCalledWith(file);
  const { streams } = await run(inspectMedia(file));
  expect(streams.find((stream) => stream.codec_type === 'subtitle')?.tags?.language).toBe('eng');
  expect(streams[0]).toMatchObject({ codec_name: 'h264', width: 1280, height: 720, avg_frame_rate: '25/1' });
  expect(await colors(file)).toBe('G'.repeat(20) + 'R'.repeat(15) + 'B'.repeat(15) + 'G'.repeat(10));
  const pcm = join(root, 'audio.pcm');
  await run(runTool('ffmpeg', ['-nostdin', '-v', 'error', ...fileInput(file),
    '-map', '0:a', '-ac', '1', '-ar', '8000', '-f', 's16le', '-'], { output: pcm }));
  const samples = await readFile(pcm);
  const frequency = (start: number) => {
    let rising = 0;
    for (let i = start; i < start + 1600; i++)
      if (samples.readInt16LE(i * 2) < 0 && samples.readInt16LE(i * 2 + 2) >= 0) rising++;
    return rising * 5;
  };
  expect(Math.abs(frequency(1600) - 440)).toBeLessThanOrEqual(5);
  expect(Math.abs(frequency(8000) - 880)).toBeLessThanOrEqual(5);
  expect(Math.abs(frequency(12800) - 880)).toBeLessThanOrEqual(5);
  expect(frequency(16800)).toBe(0);
  const { stdout } = await run(runTool('ffprobe', ['-v', 'error', '-show_chapters', ...fileInput(file)]));
  expect(stdout).toContain('TAG:title=First');
  expect(stdout).toContain('start_time=0.800000');
  expect(stdout).toContain('start_time=1.400000');
  expect(stdout).toContain('Blue #1 & friends');
  expect(stdout).not.toContain('Parked');
  const { stdout: text } = await run(runTool('ffmpeg', ['-nostdin', '-v', 'error', ...fileInput(file),
    '-map', '0:s:0', '-f', 'srt', '-']));
  expect(text).toContain('00:00:01,500 --> 00:00:01,800');
  expect(text).toContain('Hello');
  expect(text).not.toContain('Removed');
});

it.skipIf(process.platform !== 'darwin')('keeps AudioToolbox when only the Apple video encoder fails', async () => {
  const file = join(root, 'video-fallback.mp4');
  const log: string[] = [];
  await run(Effect.gen(function* () {
    const tools = yield* ToolRunner;
    yield* exportVideo(project, 'mp4', file, ignore, ignore).pipe(Effect.provideService(ToolRunner, {
      run(tool, args, options) {
        if (tool === 'ffmpeg' && args.includes('h264_videotoolbox')) {
          log.push('video failed');
          return Effect.fail(new ToolExitError(tool, 1, 'VTCompressionSession failed'));
        }
        if (args.includes('libx264')) log.push(args[args.indexOf('-c:a') + 1]!);
        return tools.run(tool, args, options);
      },
    }));
  }));
  const encoders = await run(runTool('ffmpeg', ['-hide_banner', '-encoders']));
  expect(log).toEqual(/\baac_at\b/.test(encoders.stdout) ? ['video failed', 'aac_at'] : ['video failed', 'aac_at', 'aac']);
  expect(await colors(file)).toBe('G'.repeat(20) + 'R'.repeat(15) + 'B'.repeat(15) + 'G'.repeat(10));
});

it.skipIf(process.platform !== 'darwin')('keeps VideoToolbox after a missing Apple AAC encoder until video itself fails', async () => {
  const file = join(root, 'audio-fallback.mp4');
  const log: string[] = [];
  await run(Effect.gen(function* () {
    const tools = yield* ToolRunner;
    yield* exportVideo(project, 'mp4', file, ignore, ignore).pipe(Effect.provideService(ToolRunner, {
      run(tool, args, options) {
        if (tool === 'ffmpeg' && args.includes('-c:v')) {
          log.push(args[args.indexOf('-c:v') + 1]! + '/' + args[args.indexOf('-c:a') + 1]!);
          if (args.includes('aac_at')) return Effect.fail(new ToolExitError(tool, 1, "Unknown encoder 'aac_at'"));
          if (args.includes('h264_videotoolbox')) return Effect.fail(new ToolExitError(tool, 1, 'VTCompressionSession failed'));
        }
        return tools.run(tool, args, options);
      },
    }));
  }));
  expect(log).toEqual(['h264_videotoolbox/aac_at', 'h264_videotoolbox/aac', 'libx264/aac']);
  expect(await colors(file)).toBe('G'.repeat(20) + 'R'.repeat(15) + 'B'.repeat(15) + 'G'.repeat(10));
});

it.skipIf(process.platform !== 'darwin')('does not retry or publish after an unrelated encoder error', async () => {
  const file = join(root, 'failed.mp4');
  const published = vi.fn();
  let attempts = 0;
  await expect(run(Effect.gen(function* () {
    const tools = yield* ToolRunner;
    yield* exportVideo(project, 'mp4', file, ignore, published).pipe(Effect.provideService(ToolRunner, {
      run(tool, args, options) {
        if (tool !== 'ffmpeg' || !args.includes('-c:v')) return tools.run(tool, args, options);
        attempts++;
        return Effect.fail(new ToolExitError(tool, 1, "Unknown encoder 'aac_at_other'"));
      },
    }));
  }))).rejects.toThrow(/aac_at_other/);
  expect(attempts).toBe(1);
  expect(published).not.toHaveBeenCalled();
  expect(await readdir(root)).not.toContain('failed.mp4');
});

it.each([0, 0.5])('holds the picture through an audio tail without moving a %s s video offset', async (delay) => {
  const source = join(root, 'offset-' + delay + '.mov');
  await run(runTool('ffmpeg', [
    '-nostdin', '-v', 'error', '-itsoffset', String(delay), '-f', 'lavfi', '-i',
    `color=red:s=160x90:r=30:d=${3 - delay},drawbox=color=blue:t=fill:enable='gte(t,${2 - delay})'`,
    '-f', 'lavfi', '-i', 'sine=440:r=48000:d=3.2', '-fps_mode', 'passthrough',
    '-c:v', 'mpeg4', '-threads', '2', '-c:a', 'pcm_s16le', source,
  ]));
  const movie = addOriginal(createProject('Offset'), await run(probeMedia(source)), true);
  const file = join(root, 'offset-' + delay + '.mp4');
  await run(exportVideo(movie, 'mp4', file, ignore, ignore));
  expect(await colors(file)).toBe('R'.repeat(60) + 'B'.repeat(36));
  const { streams } = await run(inspectMedia(file));
  expect(Number(streams.find((stream) => stream.codec_type === 'audio')?.duration)).toBeCloseTo(3.2, 2);
});

it('publishes only offline assets in order, with escaped names, a retained poster frame and chapter links', async () => {
  const folder = join(root, 'collection');
  await run(exportVideo(project, 'collection', folder, ignore, ignore));
  expect((await readdir(folder)).sort()).toEqual(['film-01.jpg', 'film-01.mp4', 'film-02.jpg', 'film-02.mp4', 'index.html']);
  const page = await readFile(join(folder, 'index.html'), 'utf8');
  expect(page).toContain('Home &lt;movies&gt;');
  expect(page.indexOf('First')).toBeLessThan(page.indexOf('Second &lt;script&gt;'));
  expect(page).toContain('href="film-02.mp4#t=0.600000"');
  expect(page).toContain('Blue #1 &amp; friends');
  expect(page).toContain('Hello &lt;/script&gt;');
  expect(page).not.toMatch(/Parked|Removed|https?:|file:|take #1/);
  expect(await colors(join(folder, 'film-02.jpg'))).toBe('B');
  expect(await colors(join(folder, 'film-01.mp4'))).toBe('G'.repeat(20));
  expect(await colors(join(folder, 'film-02.mp4'))).toBe('R'.repeat(15) + 'B'.repeat(15) + 'G'.repeat(10));
});

it('rejects invalid requests, missing audio and occupied paths, and cleans up failed staging', async () => {
  await expect(run(decodeRequest('exportVideo', [project, 'iso']))).rejects.toMatchObject({ _tag: 'IpcContractError' });
  const file = join(root, 'occupied.mp4');
  await writeFile(file, 'keep me');
  await expect(run(exportVideo(project, 'mp4', file, ignore, ignore))).rejects.toThrow(/already exists/);
  expect(await readFile(file, 'utf8')).toBe('keep me');
  const film = project.composition.films[1]!;
  const broken = { ...film, clips: [{ ...film.clips[0]!, selectedAudioStreamIndex: 99 }] };
  const invalid = { ...project, composition: { ...project.composition, films: [broken] } };
  await expect(run(exportVideo(invalid, 'collection', join(root, 'broken'), ignore, ignore))).rejects.toThrow(/audio/);
  expect((await readdir(root)).filter((item) => item === 'broken' || item.startsWith('.media-workshop-'))).toEqual([]);
});

it('preserves fractional frame rates across mixed-size originals and supplies audio for silent video', async () => {
  const source = join(root, 'silent.mp4');
  await run(runTool('ffmpeg', [
    '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=360x640:r=30000/1001:d=1',
    '-c:v', 'libx264', '-threads', '2', source,
  ]));
  const asset = await run(probeMedia(source));
  const mixed = addOriginal(project, asset, true);
  const silent = mixed.composition.films.at(-1)!;
  const first = project.composition.films[1]!;
  mixed.composition = {
    ...mixed.composition,
    films: [{ ...first, clips: [...first.clips, ...silent.clips] }],
  };
  const file = join(root, 'mixed.mp4');
  await run(exportVideo(mixed, 'mp4', file, ignore, ignore));
  const { streams } = await run(inspectMedia(file));
  expect(streams[0]).toMatchObject({ width: 1280, height: 720, avg_frame_rate: '30000/1001' });
  expect(await colors(file)).toBe('G'.repeat(24) + 'B'.repeat(30));
});

it('keeps a competing file created after staging starts', async () => {
  const file = join(root, 'race.mp4');
  const published = vi.fn();
  await expect(run(exportVideo(project, 'mp4', file, (progress) => {
    if (progress === 0.96) writeFileSync(file, 'another export', { flag: 'wx' });
  }, published))).rejects.toThrow(/publish/);
  expect(published).not.toHaveBeenCalled();
  expect(await readFile(file, 'utf8')).toBe('another export');
  expect((await readdir(root)).filter((item) => item.startsWith('.media-workshop-'))).toEqual([]);
});

it('cancels an in-progress collection through Jobs and persists the result without partial output', async () => {
  const folder = join(root, 'cancelled');
  await run(Effect.gen(function* () {
    const jobs = yield* Jobs;
    let secondFilm!: () => void;
    const started = new Promise<void>((resolve) => { secondFilm = resolve; });
    const job = yield* jobs.start('collection', (report, published) =>
      exportVideo(project, 'collection', folder, (progress, line) => {
        report(progress, line);
        if (progress >= 0.5) secondFilm();
      }, published),
    );
    yield* Effect.promise(() => started);
    yield* jobs.cancel(job.id);
    expect(jobs.busy()).toBe(false);
  }).pipe(Effect.provide(Jobs.live(root))));
  const latest = await run(Effect.map(Jobs, (jobs) => jobs.activity()).pipe(Effect.provide(Jobs.live(root))));
  expect(latest).toMatchObject({ kind: 'collection', state: 'cancelled' });
  expect((await readdir(root)).filter((item) => item === 'cancelled' || item.startsWith('.media-workshop-'))).toEqual([]);
});

it('plays locally and seeks from a chapter in a headless browser', async ({ skip }) => {
  const { chromium } = await import('playwright');
  const { pathToFileURL } = await import('node:url');
  const browser = await chromium.launch().catch((error: unknown) => {
    if (error instanceof Error && error.message.includes("Executable doesn't exist")) return undefined;
    throw error;
  });
  if (!browser) return skip('Install Playwright Chromium to exercise offline playback.');
  try {
    const page = await browser.newPage({ offline: true });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const folder = join(root, 'browser');
    await run(exportVideo(project, 'collection', folder, ignore, ignore));
    await page.goto(pathToFileURL(join(folder, 'index.html')).href);
    await page.locator('nav a').last().click();
    await page.locator('video').last().evaluate((video: HTMLVideoElement) => {
      video.playbackRate = 0.25;
    });
    await page.locator('a[data-time]').last().click();
    const facts = await page.locator('video').last().evaluate(async (video: HTMLVideoElement) => {
      if (!video.error && video.readyState < 3) await new Promise((resolve) => {
        video.addEventListener('playing', resolve, { once: true });
        video.addEventListener('error', resolve, { once: true });
      });
      return {
        error: video.error?.message,
        time: video.currentTime, width: video.videoWidth, playing: !video.paused,
        cues: video.textTracks[0]?.cues?.length, title: video.textTracks[0]?.label,
      };
    });
    expect(errors).toEqual([]);
    expect(facts).toMatchObject({ width: 1280, playing: true, cues: 1, title: 'English' });
    expect(facts.time).toBeGreaterThanOrEqual(0.6);
    expect(facts.time).toBeLessThan(1);
  } finally {
    await browser.close();
  }
});
