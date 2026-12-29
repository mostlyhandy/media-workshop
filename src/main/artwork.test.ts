import { Effect, Layer } from 'effect';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { addOriginal, createProject, ids } from '$lib/project';
import { us } from '$lib/test/compositionFixture';
import { discoverArtwork, previewArtwork, saveArtwork } from './artwork';
import { artworkPicks, measureArtwork } from './artworkRanking';
import { decodeRequest } from './contracts';
import { probeMedia } from './media';
import { runTool, ToolRunner, withCancellation } from './tools';
import { exportPackage, importPackage } from './packages';
import { atomicJson, deleteProject } from './storage';

const run = <A, E>(effect: Effect.Effect<A, E, ToolRunner>) =>
  Effect.runPromise(effect.pipe(Effect.provide(ToolRunner.live)));

let root: string;
beforeEach(async () => { root = await mkdtemp(join(tmpdir(), 'disc-artwork-')); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

async function fixture() {
  const path = join(root, 'short.mp4');
  const cover = join(root, 'poster.png');
  await sharp({ create: { width: 400, height: 600, channels: 3, background: '#ddaabb' } }).png().toFile(cover);
  await run(runTool('ffmpeg', [
    '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
    "testsrc2=size=640x360:rate=25:duration=5,drawbox=color=black:t=fill:enable='lt(t,0.5)',drawbox=color=red:t=fill:enable='between(t,1.2,2.99)',drawbox=color=blue:t=fill:enable='gte(t,3)'",
    '-i', cover, '-map', '0:0', '-map', '1:0', '-c:v:0', 'mpeg4', '-c:v:1', 'copy',
    '-disposition:v:1', 'attached_pic', path,
  ]));
  const asset = await run(probeMedia(path));
  const project = addOriginal(createProject(), asset, true);
  const film = project.composition.films[0]!;
  const clip = film.clips[0]!;
  project.composition = { ...project.composition, films: [{ ...film, clips: [{ ...clip, segments: [
    { id: ids.segment(), sourceStartUs: us(0), sourceEndUs: us(1.19) },
    { id: ids.segment(), sourceStartUs: us(3.01), sourceEndUs: us(4.98) },
  ] }] }] };
  return { path, asset, project, id: film.id };
}

it('finds distinct retained scenes and the embedded cover, and transfers full-size copies', async () => {
  const { path, project, id, asset } = await fixture();
  const before = await readFile(path);
  const { picks, skipped } = await run(discoverArtwork(root, project, id));
  expect(skipped).toBe(0);
  const cover = picks.find((p) => p.source.kind === 'cover');
  expect(cover?.source).toEqual({ kind: 'cover', assetId: asset.id, stream: 1 });
  const times = picks.flatMap((p) => p.source.kind === 'frame' ? [p.source.timeUs] : []);
  expect(times.some((t) => t >= 500_000 && t < 1_190_000)).toBe(true);
  expect(times.every((t) => t >= 500_000 && t < 3_160_000)).toBe(true);
  expect(times.filter((t) => t >= 1_190_000)).toHaveLength(1);
  const frame = picks.find((p) => p.source.kind === 'frame' && p.source.timeUs >= 1_190_000)!;
  const saved = await run(saveArtwork(root, project, id, frame.source));
  const poster = await run(saveArtwork(root, project, id, cover!.source));
  expect(await sharp(saved).metadata()).toMatchObject({ width: 640, height: 360, format: 'png' });
  expect(await sharp(poster).metadata()).toMatchObject({ width: 400, height: 600 });
  expect((await sharp(saved).stats()).dominant.b).toBeGreaterThan(240);
  const page = project.menu.pages[0]!;
  page.background = { ...page.background, imagePath: saved };
  page.customElements = [{ type: 'image', imagePath: poster, id: 'cover', x: 5, y: 5, width: 80, height: 120 }];
  const out = join(root, 'export.nvcproject');
  await run(exportPackage(project, out));
  const copy = await run(importPackage(out, join(root, 'packages'), () => Effect.void));
  const imported = copy.menu.pages[0]!;
  expect(imported.background.imagePath).not.toBe(saved);
  expect(await readFile(imported.background.imagePath!)).toEqual(await readFile(saved));
  const layer = imported.customElements[0]!;
  expect(layer.type === 'image' && await readFile(layer.imagePath!)).toEqual(await readFile(poster));
  await run(atomicJson(join(root, 'projects', project.id + '.json'), project));
  await run(deleteProject(root, project));
  expect(await readdir(join(root, 'thumbnails'))).toEqual([]);
  expect(await readFile(path)).toEqual(before);
});

it('detects a scene shorter than the sample interval and follows variable presentation times', async () => {
  const path = join(root, 'cuts.mkv');
  await run(runTool('ffmpeg', [
    '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
    "color=black:s=320x180:r=25:d=2,drawbox=color=yellow:t=fill:enable='between(t,0.2,0.39)'",
    '-vf', "select='not(between(n,6,8))'", '-fps_mode', 'vfr', '-c:v', 'ffv1', path,
  ]));
  const project = addOriginal(createProject(), await run(probeMedia(path)), true);
  const id = project.composition.films[0]!.id;
  const { picks } = await run(discoverArtwork(root, project, id));
  expect(picks.map((p) => p.source)).toEqual([{ kind: 'frame', timeUs: 200_000 }]);
  expect((await run(previewArtwork(root, project, id, 200_000, 'next'))).source)
    .toEqual({ kind: 'frame', timeUs: 360_000 });
  expect((await run(previewArtwork(root, project, id, 360_000, 'previous'))).source)
    .toEqual({ kind: 'frame', timeUs: 200_000 });
});

it('rejects a changed original, out-of-range time and malformed IPC input', async () => {
  const { project, id, asset } = await fixture();
  await expect(run(decodeRequest('saveArtwork', [project.id, project, id,
    { kind: 'cover', assetId: asset.id, stream: '0:V:0' }]))).rejects.toMatchObject({ _tag: 'IpcContractError' });
  await expect(run(previewArtwork(root, project, id, 3_160_000, 'seek'))).rejects.toThrow(/time/);
  project.composition = { ...project.composition, mediaAssets: [{ ...asset, fingerprint: 'changed' }] };
  await expect(run(saveArtwork(root, project, id, { kind: 'frame', timeUs: 0 }))).rejects.toThrow(/Relink/);
  expect(await readdir(root)).not.toContain('thumbnails');
});

it('releases the discovery folder on cancellation during a probe', async () => {
  const { project, id } = await fixture();
  const controller = new AbortController();
  const runner = Layer.succeed(ToolRunner, {
    run: () => Effect.suspend(() => {
      queueMicrotask(() => controller.abort());
      return Effect.never;
    }),
  });
  await expect(Effect.runPromise(withCancellation(discoverArtwork(root, project, id), controller.signal)
    .pipe(Effect.provide(runner)))).rejects.toMatchObject({ _tag: 'CancelledError' });
  expect(await readdir(root)).toEqual(['poster.png', 'short.mp4']);
});

it('prefers a sharper frame and removes near duplicates', async () => {
  const pixels = Buffer.alloc(96 * 64 * 3);
  for (let i = 0; i < pixels.length; i++) pixels[i] = Math.floor(i / 12) % 2 ? 200 : 40;
  const image = sharp(pixels, { raw: { width: 96, height: 64, channels: 3 } });
  const clear = (await measureArtwork(await image.clone().jpeg().toBuffer()))!;
  const blurred = (await measureArtwork(await image.clone().blur(2).jpeg().toBuffer()))!;
  expect(clear.quality).toBeGreaterThan(blurred.quality);
  const candidates = [blurred, clear].map((score, timeUs) => ({
    ...score, timeUs, preview: { source: { kind: 'frame' as const, timeUs }, original: 'clip', url: '' },
  }));
  expect(artworkPicks(candidates, 1_000_000)).toEqual([candidates[1]!.preview]);
});

it('steps on decoded timestamps across half-open trims, including the last retained frame', async () => {
  const { project, id, asset } = await fixture();
  const preview = (time: number, step: 'next' | 'previous' | 'seek') =>
    run(previewArtwork(root, project, id, time, step)).then((p) => p.source);
  expect(await preview(1_160_000, 'next')).toEqual({ kind: 'frame', timeUs: 1_220_000 });
  expect(await preview(1_220_000, 'previous')).toEqual({ kind: 'frame', timeUs: 1_160_000 });
  expect(await preview(3_159_999, 'seek')).toEqual({ kind: 'frame', timeUs: 3_140_000 });
  await expect(run(saveArtwork(root, project, id, { kind: 'frame', timeUs: 1_180_000 }))).rejects.toThrow();
  await expect(run(saveArtwork(root, project, id, { kind: 'cover', assetId: asset.id, stream: 0 }))).rejects.toThrow();
  expect(await readdir(root)).not.toContainEqual(expect.stringMatching(/^\./));
});

it('maps a second original with a nonzero container start and square-corrects anamorphic stills', async () => {
  const { project, id } = await fixture();
  const film = project.composition.films[0]!;
  const path = join(root, 'second.ts');
  await run(runTool('ffmpeg', [
    '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
    'color=green:size=720x576:rate=25:duration=3,setsar=64/45',
    '-c:v', 'mpeg2video', '-g', '5', '-f', 'mpegts', path,
  ]));
  const asset = await run(probeMedia(path));
  expect(asset.containerStartUs).toBeGreaterThan(0);
  project.composition = {
    mediaAssets: [...project.composition.mediaAssets, asset],
    films: [{ ...film, clips: [...film.clips, {
      ...film.clips[0]!, id: ids.clip(), mediaAssetId: asset.id,
      segments: [{ id: ids.segment(), sourceStartUs: us(1), sourceEndUs: us(2) }],
    }] }],
  };
  const frame = await run(previewArtwork(root, project, id, 3_140_000, 'next'));
  expect(frame.original).toBe('second');
  expect(frame.source).toEqual({ kind: 'frame', timeUs: 3_160_000 });
  const saved = await run(saveArtwork(root, project, id, frame.source));
  expect(await sharp(saved).metadata()).toMatchObject({ width: 1024, height: 576 });
});

it.each(['mpg', 'ts'])(
  'steps between non-keyframes and saves the exact scene picks in %s',
  async (format) => {
    const path = join(root, 'long-gop.' + format);
    await run(
      runTool('ffmpeg', [
        '-nostdin',
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=360x288:rate=25:duration=9',
        ...(format === 'mpg'
          ? ['-target', 'pal-dvd']
          : ['-c:v', 'mpeg2video', '-g', '125', '-sc_threshold', '1000000000', '-f', 'mpegts']),
        path,
      ]),
    );
    const project = addOriginal(createProject(), await run(probeMedia(path)), true);
    const id = project.composition.films[0]!.id;
    for (const [time, step, expected] of [
      [1400000, 'seek', 1400000],
      [2000000, 'next', 2040000],
      [4040000, 'previous', 4000000],
      [7680000, 'next', 7720000],
    ] as const) {
      const { source } = await run(previewArtwork(root, project, id, time, step));
      expect(source).toEqual({ kind: 'frame', timeUs: expected });
      await run(saveArtwork(root, project, id, source));
    }
    const { picks } = await run(discoverArtwork(root, project, id));
    expect(picks.length).toBeGreaterThan(1);
    for (const { source } of picks) {
      if (source.kind !== 'frame') throw new Error('Expected a frame');
      expect((await run(previewArtwork(root, project, id, source.timeUs, 'seek'))).source).toEqual(source);
      const image = await run(saveArtwork(root, project, id, source));
      expect((await sharp(image).metadata()).format).toBe('png');
    }
  },
  30000,
);
