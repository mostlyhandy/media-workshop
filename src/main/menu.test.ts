import { expect, it } from 'vitest';
import sharp from 'sharp';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect } from 'effect';
import { createProject } from '$lib/project';
import { composeLook } from '$lib/menuStudio';
import { createDefaultDocument, documentToConfig } from '$lib/services/menuExperienceDocument';
import { MenuRendererService, coverArtwork } from './menu';
import { AuthoringLive } from './runtime';
import { runTool } from './tools';

it.each([[1024, 480], [768, 576]] as const)(
  'preserves translucent artwork through the %i × 576 cover crop and DVD resize',
  async (width, height) => {
    const input = await sharp({
      create: { width: 100, height: 100, channels: 4, background: { r: 200, g: 100, b: 50, alpha: 0.5 } },
    }).png().toBuffer();
    const covered = await sharp(input).resize(width, 576, { fit: 'cover' }).png().toBuffer();
    const reference = await sharp(covered).resize(720, height, { fit: 'fill' }).raw().toBuffer();
    const result = await coverArtwork(sharp(input), width, height);
    const pixels = await result.raw().toBuffer();
    expect([...pixels.subarray(0, 4)]).toEqual([...reference.subarray(0, 4)]);
    expect(pixels.equals(reference)).toBe(true);
  },
);

it.each([
  ['NTSC', 'curtain', 'breathe', 'Side A'],
  ['PAL', 'wipe', 'pan_return', 'Rushes'],
  ['NTSC', 'fade', 'still', 'Palace'],
  ['PAL', 'flare', 'still', 'Pacific'],
] as const)('encodes a %s %s on the menu cell with %s motion', async (format, entrance, motion, look) => {
  const work = await mkdtemp(join(tmpdir(), 'menu-cell-'));
  try {
    const project = createProject();
    project.settings.format = format;
    const doc = createDefaultDocument();
    const page = composeLook(doc.pages[0]!, look);
    const imagePath = join(work, 'backdrop.png');
    await sharp(Buffer.from('<svg width="720" height="480"><path fill="#c60636" d="M0 0h720v480H0z"/><circle cx="560" cy="220" r="85" fill="#ffc946"/></svg>'))
      .png().toFile(imagePath);
    page.background = { ...page.background, imagePath, motion, entrance, entranceMs: 600 };
    if (entrance === 'curtain') page.background.light = 'prism';
    if (entrance === 'flare') page.background.light = 'leak';
    page.durationUs = 5_000_000;
    project.menu = documentToConfig({ ...doc, enabled: true, pages: [page] });
    const hashes = await Effect.runPromise(Effect.gen(function* () {
      const renderer = yield* MenuRendererService;
      const { pages } = yield* renderer.render(project, new Map(), { work, onLog() {} });
      const result = yield* runTool('ffmpeg', [
        '-v', 'error', '-i', pages[0]!, '-an', '-vf',
        "select='eq(n,0)+eq(n,30)+eq(n,65)',scale=48:32", '-fps_mode', 'passthrough', '-f', 'framemd5', '-',
      ]);
      return result.stdout.split('\n').filter(line => /^0,/.test(line)).map(line => line.split(',').at(-1));
    }).pipe(Effect.provide(AuthoringLive)));
    expect(hashes).toHaveLength(3);
    expect(hashes[0]).not.toBe(hashes[1]);
    if (motion !== 'still' || page.background.light) expect(hashes[1]).not.toBe(hashes[2]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}, 30000);
