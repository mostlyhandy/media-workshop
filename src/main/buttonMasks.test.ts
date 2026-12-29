import { createHash } from 'node:crypto';
import { PNG } from 'pngjs';
import { expect, it } from 'vitest';
import { buttonMasks } from './buttonMasks';

const fixture = (height: number) =>
  Array.from({ length: 36 }, (_, i) => ({
    id: String(i),
    name: 'button' + i,
    navigation: undefined,
    x0: 120 * (i % 6),
    x1: 120 * (i % 6) + 114,
    y0: (Math.floor(i / 6) * height) / 6,
    y1: ((Math.floor(i / 6) + 1) * height) / 6 - 4,
    focus: i % 2 ? '#ffaaff' : '#ff8800',
    select: i % 2 ? '#112233' : '#008800',
    shape: (['circle', 'rounded', 'rectangle'] as const)[i % 3]!,
    radius: i === 1 ? 120 : 15,
  }));

// Golden RGBA pixels from the original full-color renderer. Cover both palettes,
// three shapes, clamped radii and buttons touching the raster boundary.
it.each([
  [
    480,
    '7e24d73d6985b2a23016798f2db3cd5dfb1a54410f2789de21e041f1164ac611',
    '20b589920b982255610a8cd2b8ae8d6e2f8ba046cbeb5592e1d2db651e1a4d45',
  ],
  [
    576,
    '6f3634bfc22f2b327e7d0f9863e36c40604e83a2d9634b15618e9654759fdde9',
    '6c1ee62da9d06fbd133bac64f853b36eb3d88a8a3907b571f04c9ac1c04e7582',
  ],
] as const)('preserves every focus and activation pixel at 720 × %i', async (height, focus, select) => {
  const masks = await buttonMasks(fixture(height), height);
  const pixels = (bytes: Buffer) => {
    const decoded = PNG.sync.read(bytes, { checkCRC: true });
    expect([decoded.width, decoded.height]).toEqual([720, height]);
    return createHash('sha256').update(decoded.data).digest('hex');
  };
  expect(pixels(masks.focus)).toBe(focus);
  expect(pixels(masks.select)).toBe(select);
});
