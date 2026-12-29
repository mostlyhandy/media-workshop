import type { menuLayout } from '../shared/menuLayout';
import { crc32, deflate } from 'node:zlib';
import { promisify } from 'node:util';

type Layout = ReturnType<typeof menuLayout>;
const compress = promisify(deflate);

// DVD focus and selection share every pixel apart from their palette.
// Each row begins with PNG filter 0. Index 0 is transparent, 1 and 2 are the allowed color pairs.
function raster(layout: Layout, height: number) {
  const colors: Layout = [];
  const pixels = Buffer.alloc(721 * height);
  for (const button of layout) {
    let index = colors.findIndex((pair) => pair.focus === button.focus && pair.select === button.select);
    if (index === -1) index = colors.push(button) - 1;
    const halfWidth = (button.x1 - button.x0) / 2;
    const halfHeight = (button.y1 - button.y0) / 2;
    const radius = Math.max(0, Math.min(button.radius ?? 0, halfWidth, halfHeight));
    for (let y = button.y0; y < button.y1; y++)
      for (let x = button.x0; x < button.x1; x++) {
        const sx = Math.min(x - button.x0, button.x1 - 1 - x);
        const sy = Math.min(y - button.y0, button.y1 - 1 - y);
        if (button.shape === 'circle') {
          const dx = halfWidth - sx - 0.5;
          const dy = halfHeight - sy - 0.5;
          if ((dx / halfWidth) ** 2 + (dy / halfHeight) ** 2 > 1) continue;
          if (
            halfWidth > 3 &&
            halfHeight > 3 &&
            (dx / (halfWidth - 3)) ** 2 + (dy / (halfHeight - 3)) ** 2 < 1
          )
            continue;
        } else if (button.shape === 'rounded' && radius > 3 && sx < radius && sy < radius) {
          const distance = Math.hypot(radius - sx - 0.5, radius - sy - 0.5);
          if (distance > radius || distance < radius - 3) continue;
        } else if (sx > 2 && sy > 2) continue;
        pixels[y * 721 + x + 1] = index + 1;
      }
  }

  return { pixels, colors };
}

function chunk(type: string, data: Buffer) {
  const block = Buffer.alloc(12 + data.length);
  block.writeUInt32BE(data.length);
  block.write(type, 4, 4, 'ascii');
  data.copy(block, 8);
  block.writeUInt32BE(crc32(block.subarray(4, -4)), block.length - 4);
  return block;
}

export async function buttonMasks(layout: Layout, height: number) {
  const { pixels, colors } = raster(layout, height);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(720);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 3; // Indexed color
  const signature = Buffer.from('89504e470d0a1a0a', 'hex');
  const dimensions = chunk('IHDR', header);
  const transparent = chunk('tRNS', Buffer.from([0]));
  const image = chunk('IDAT', await compress(pixels, { level: 1 }));
  const end = chunk('IEND', Buffer.alloc(0));
  const encode = (role: 'focus' | 'select') => {
    const rgb = '000000' + colors.map((button) => button[role].slice(1)).join('');
    return Buffer.concat([
      signature,
      dimensions,
      chunk('PLTE', Buffer.from(rgb, 'hex')),
      transparent,
      image,
      end,
    ]);
  };
  return { focus: encode('focus'), select: encode('select') };
}
