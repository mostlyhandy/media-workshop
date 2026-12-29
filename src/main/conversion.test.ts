import { Effect, type Layer } from 'effect';
import { mkdtemp, readFile, readdir, realpath, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { newId } from '$lib/project';
import { decodeRequest } from './contracts';
import { conversionBatch, convert, convertBatch, prepareConversion, scanConversions } from './conversion';
import { AuthoringLive } from './runtime';
import { resolveTool, runTool, withCancellation } from './tools';

const run = <A, E>(program: Effect.Effect<A, E, Layer.Success<typeof AuthoringLive>>) =>
  Effect.runPromise(Effect.provide(program, AuthoringLive));
const dvd = !!(await resolveTool('dvdauthor')) &&
  (await run(runTool('ffmpeg', ['-hide_banner', '-demuxers']))).stdout.includes('dvdvideo');
const iso = (await resolveTool('mkisofs')) ? 'mkisofs' : await resolveTool('genisoimage') ? 'genisoimage' : null;
let root: string;
const noop = () => {};
beforeAll(async () => { root = await realpath(await mkdtemp(join(tmpdir(), 'workshop-batch-'))); });
afterAll(async () => { await rm(root, { recursive: true, force: true }); });

async function video(name: string, seconds = 1) {
  const file = join(root, name);
  await run(runTool('ffmpeg', [
    '-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=720x480:r=30000/1001:d=' + seconds,
    '-f', 'lavfi', '-i', 'sine=sample_rate=48000:duration=' + seconds,
    ...(name.endsWith('.vob') ? ['-target', 'ntsc-dvd'] : ['-c:v', 'mpeg4', '-c:a', 'pcm_s16le']), file,
  ]));
  return file;
}

it('rejects empty, malformed and oversized batch requests', async () => {
  const item = { id: newId(), tracks: [0] };
  for (const payload of [[[], 'copy'], [[item], 'unsafe'], [[{ ...item, tracks: [-1] }], 'copy'],
    [Array(101).fill(item), 'h264']])
    await expect(run(decodeRequest('startConversion', payload))).rejects.toMatchObject({ _tag: 'IpcContractError' });
});

it('publishes a verified folder once, keeping per-file selections and hiding failed batches', async () => {
  const a = await video('first.mkv');
  const b = await video('second.mkv');
  const { plans, warnings } = await run(scanConversions('video', [a, join(root, 'missing'), b]));
  expect(warnings).toHaveLength(1);
  expect(plans.map((p) => p.source.asset?.linkedPath)).toEqual([a, b]);
  const items = plans.map(({ source }, i) => ({ id: source.id, tracks: i ? [0] : [0, 1] }));
  await expect(run(conversionBatch(plans, [...items, items[0]!], 'copy'))).rejects.toThrow(/once/);
  await expect(run(conversionBatch(plans, [{ id: newId(), tracks: [0] }], 'copy'))).rejects.toThrow(/current/);
  const batch = (await run(conversionBatch(plans, items, 'copy'))).map((item, index) =>
    ({ ...item, filename: index + '.mkv' }));
  const folder = join(root, 'exports');
  const outputs: string[] = [];
  const save = (path: string) => run(convertBatch(batch, 'copy', path, noop, (file) => outputs.push(file)));
  await save(folder);
  expect(await readdir(folder)).toHaveLength(2);
  for (const [index, item] of items.entries()) {
    const plan = await run(prepareConversion(join(folder, index + '.mkv'), 'video', 1));
    expect(plan.source.tracks).toHaveLength(item.tracks.length);
  }
  await expect(save(folder)).rejects.toThrow(/already exists/);
  const controller = new AbortController();
  await expect(run(withCancellation(convertBatch(batch, 'copy', folder + '-cancelled', (_, line) => {
    if (line.startsWith('2 of 2')) controller.abort();
  }, (file) => outputs.push(file)), controller.signal))).rejects.toMatchObject({ _tag: 'CancelledError' });
  await expect(readdir(folder + '-cancelled')).rejects.toMatchObject({ code: 'ENOENT' });
  await truncate(b, 0);
  await expect(save(folder + '-failed')).rejects.toThrow(/changed/);
  expect(outputs).toEqual([folder]);
  expect((await readdir(root)).filter((name) => name.startsWith('.media-workshop-') || name.endsWith('-failed'))).toEqual([]);
});

it('retries an unavailable hardware encoder in software and verifies the staged MKV', async () => {
  const plan = await run(prepareConversion(await video('fallback.mkv'), 'video', 1));
  const destination = join(root, 'software.mkv');
  const lines: string[] = [];
  await run(convert(plan, [0, 1], 'h264', destination, (_, line) => lines.push(line), noop,
    Effect.succeed({ name: 'Missing', args: ['-c:v', 'missing_encoder'] })));
  expect(lines.some((line) => line.includes('Retrying with libx264'))).toBe(true);
  expect((await run(prepareConversion(destination, 'video', 1))).source.tracks.map((t) => t.codec))
    .toEqual(['h264', 'pcm_s16le']);
});

it.skipIf(!dvd)('discovers actual DVD titles with frames and durations and exports the chosen title', async () => {
  const folder = join(root, 'dvd');
  await video('short.vob');
  await video('long.vob', 3);
  const xml = join(root, 'titles.xml');
  await writeFile(xml, '<dvdauthor format="ntsc"><vmgm/><titleset><titles>' +
    '<pgc><vob file="short.vob"/></pgc><pgc><vob file="long.vob"/></pgc></titles></titleset></dvdauthor>');
  await run(runTool('dvdauthor', ['-o', folder, '-x', xml], { cwd: root }));
  const image = join(root, 'dvd.iso');
  if (iso) await run(runTool(iso, ['-dvd-video', '-o', image, folder]));
  for (const path of iso ? [folder, image] : [folder]) {
    const { plans, warnings } = await run(scanConversions(path === folder ? 'dvd-folder' : 'dvd-iso', [path]));
    expect(warnings).toEqual([]);
    expect(plans.map(({ title }) => title)).toEqual([1, 2]);
    for (const plan of plans) expect(plan.source.thumbnail).toMatch(/^data:image\/jpeg;base64,\/9j/);
    const second = plans[1]!;
    expect(second.source.duration).toBeGreaterThan(2.5);
    const output = path + '.mkv';
    await run(convert(second, second.source.tracks.map((t) => t.index), 'copy', output, noop, noop));
    expect((await readFile(output)).length).toBeGreaterThan(0);
    expect((await run(prepareConversion(output, 'video', 1))).source.duration).toBeGreaterThan(2.5);
  }
});
