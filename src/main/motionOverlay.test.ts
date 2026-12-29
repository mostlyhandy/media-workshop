import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect } from 'effect';
import { expect, it } from 'vitest';
import { motionOverlay } from './motionOverlay';
import { runTool, ToolRunner } from './tools';

const identity = { at: 0, x: 0, y: 0, rotation: 0, scale: 1, opacity: 1 };
const defaults = {
  stem: 'menu-1',
  height: 576,
  rate: '25',
  durationUs: 800_000,
  aspect: '4:3' as const,
  inputIndex: 1,
  base: 'backdrop',
};
const red = '<rect width="20" height="40" fill="red"/>';

it.each([
  [576, '25', 800_000, '4:3'],
  [480, '30000/1001', 667_333, '16:9'],
] as const)(
  'composites ordered layers over all 20 frames at height %i',
  async (height, rate, durationUs, aspect) => {
    const work = await mkdtemp(join(tmpdir(), 'menu-motion-'));
    try {
      const layers = [
        { art: '<rect width="720" height="60" fill="blue"/>' },
        { art: '<rect y="50" width="720" height="10" fill="white"/>' },
        {
          art: red,
          track: {
            x: 10,
            y: 20,
            frames: [
              { ...identity, at: 0.1, opacity: 0 },
              { ...identity, at: 0.9, x: 160 },
            ],
          },
        },
        { art: '<rect x="28" width="4" height="40" fill="lime"/>' },
        {
          art: '<circle cx="240" cy="110" r="6" fill="red"/>',
          track: {
            x: 150,
            y: 110,
            frames: [identity, { ...identity, at: 0.5, rotation: 90, scale: 2, y: 10 }],
          },
        },
        {
          art: '<rect x="400" width="100" height="40" fill="lime" fill-opacity=".5"/>',
          track: { x: 450, y: 20, frames: [{ ...identity, opacity: 0.5 }] },
        },
      ];
      const { inputs, filters, output } = await motionOverlay({
        ...defaults,
        work,
        height,
        rate,
        durationUs,
        aspect,
        layers,
      });
      expect(inputs.filter((arg) => arg === '-i')).toHaveLength(5);
      const path = join(work, 'frames.rgb');
      await Effect.runPromise(
        runTool('ffmpeg', [
          '-nostdin',
          '-v',
          'error',
          '-filter_complex_threads',
          '2',
          '-f',
          'lavfi',
          '-i',
          `testsrc=s=720x${height}:r=${rate}`,
          ...inputs,
          '-filter_complex',
          [`[0:v]null[backdrop]`, ...filters].join(';'),
          '-map',
          `[${output}]`,
          '-t',
          `${durationUs}us`,
          '-pix_fmt',
          'rgb24',
          '-f',
          'rawvideo',
          path,
        ]).pipe(Effect.provide(ToolRunner.live)),
      );
      const data = await readFile(path);
      expect(data.length).toBe(20 * 720 * height * 3);
      const pixel = (n: number, x: number, y: number) => {
        const offset = 3 * ((n * height + Math.round((y * height) / 480)) * 720 + x);
        return [...data.subarray(offset, offset + 3)];
      };
      // The multiply and RGB conversion filters can round a channel by one.
      const near = (actual: number[], expected: number[]) => {
        for (const [i, channel] of expected.entries())
          expect(Math.abs(actual[i]! - channel)).toBeLessThanOrEqual(2);
      };
      expect(pixel(0, 10, 20)).toEqual([0, 0, 255]);
      expect(pixel(2, 10, 20)).toEqual([0, 0, 255]);
      // At a quarter of the interval smoothstep gives .15625, or 25 px.
      expect(pixel(6, 30, 20)).toEqual([0, 255, 0]);
      near(pixel(6, 35, 20), [40, 0, 215]);
      expect(pixel(6, 47, 20)).toEqual([0, 0, 255]);
      near(pixel(10, 90, 20), [128, 0, 127]);
      near(pixel(19, 170, 20), [255, 0, 0]);
      expect(pixel(19, 10, 20)).toEqual([0, 0, 255]);
      near(pixel(19, 450, 20), [0, 64, 191]);
      const display = aspect === '4:3' ? 4 / 3 : 16 / 9;
      near(pixel(5, 245, 115 + 90 * Math.SQRT1_2 * display), [255, 0, 0]);
      near(pixel(19, 150, 120 + 120 * display), [255, 0, 0]);
      expect(pixel(0, 100, 400)).not.toEqual(pixel(19, 100, 400));
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  },
);

it('rejects invalid motion before writing any artwork', async () => {
  const work = await mkdtemp(join(tmpdir(), 'menu-motion-invalid-'));
  try {
    const track = { x: 10, y: 20, frames: [identity] };
    const options = { ...defaults, work, layers: [{ art: red }, { art: red, track }] };
    for (const frames of [
      [],
      [identity, identity],
      [{ ...identity, rotation: NaN }],
      [{ ...identity, opacity: 1.1 }],
      [{ ...identity, x: Infinity }],
      [{ ...identity, scale: 0 }],
    ]) {
      await expect(
        motionOverlay({ ...options, layers: [{ art: red }, { art: red, track: { ...track, frames } }] }),
      ).rejects.toThrow(/Invalid menu/);
    }
    await expect(motionOverlay({ ...options, stem: '../escape' })).rejects.toThrow(/Invalid menu/);
    await expect(motionOverlay({ ...options, base: 'x];[0:v' })).rejects.toThrow(/Invalid menu/);
    await expect(motionOverlay({ ...options, signal: AbortSignal.abort() })).rejects.toThrow();
    expect(await readdir(work)).toEqual([]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

it('bounds the staged artwork and filter graph at six eight-key tracks', async () => {
  const work = await mkdtemp(join(tmpdir(), 'menu-motion-limit-'));
  try {
    const frames = Array.from({ length: 8 }, (_, i) => ({
      at: i / 7,
      x: (i * 10) / 7,
      y: (-i * 11) / 7,
      scale: 1 + i / 7,
      rotation: (-i * 45) / 7,
      opacity: 1 - i / 7,
    }));
    const animated = { art: red, track: { x: 10, y: 20, frames } };
    const layers = Array.from({ length: 6 }, () => [
      { art: red },
      { ...animated, track: { ...animated.track, frames: [...frames] } },
    ]).flat();
    layers.push({ art: red });
    const options = { ...defaults, work, layers };
    await expect(motionOverlay({ ...options, layers: [...layers, animated] })).rejects.toThrow(/track/);
    const { inputs, filters, output } = await motionOverlay(options);
    expect(inputs.filter((arg) => arg === '-i')).toHaveLength(13);
    expect(await readdir(work)).toHaveLength(13);
    const graph = ['[0:v]null[backdrop]', ...filters].join(';');
    expect(graph.length).toBeLessThan(110_000);
    const script = join(work, 'motion.ffgraph');
    await writeFile(script, graph);
    await Effect.runPromise(
      runTool('ffmpeg', [
        '-nostdin',
        '-v',
        'error',
        '-filter_complex_threads',
        '2',
        '-f',
        'lavfi',
        '-i',
        'color=s=720x576:r=25',
        ...inputs,
        '-/filter_complex',
        script,
        '-map',
        `[${output}]`,
        '-frames:v',
        '3',
        '-f',
        'null',
        '-',
      ]).pipe(Effect.provide(ToolRunner.live)),
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
