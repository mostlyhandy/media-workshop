import { writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import sharp from 'sharp';
import { fileInput } from './media';

interface Frame {
  at: number;
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
}

interface Track {
  x: number;
  y: number;
  frames: readonly Frame[];
}

interface Layer {
  art: string;
  track?: Track;
  movie?: { input: number; x: number; y: number };
}

interface Options {
  work: string;
  stem: string;
  height: number;
  rate: string;
  durationUs: number;
  aspect: '16:9' | '4:3';
  inputIndex: number;
  base: string;
  layers: readonly Layer[];
  signal?: AbortSignal;
}

const within = (n: number, min: number, max: number) => Number.isFinite(n) && n >= min && n <= max;

function validate({ work, stem, base, height, rate, aspect, durationUs, inputIndex, layers }: Options) {
  if (
    !isAbsolute(work) ||
    /[\x00-\x1f]/.test(work) ||
    !/^[\w-]{1,100}$/.test(stem) ||
    !/^(?:[\w-]+|\d+:v)$/.test(base) ||
    !Number.isSafeInteger(inputIndex) ||
    inputIndex < 0 ||
    inputIndex > Number.MAX_SAFE_INTEGER - layers.length ||
    !((height === 480 && rate === '30000/1001') || (height === 576 && rate === '25')) ||
    !(aspect === '16:9' || aspect === '4:3') ||
    !Number.isSafeInteger(durationUs) ||
    !within(durationUs, 1, 60_000_000)
  )
    throw new Error('Invalid menu overlay settings.');

  // One DVD button fade can span multiple groups split by artwork.
  const tracks = new Set<readonly Frame[]>();
  // At most 36 button groups and five other tracks.
  let groups = 0;
  for (const { track, movie } of layers) {
    if (
      movie &&
      (!Number.isSafeInteger(movie.input) ||
        movie.input < 1 ||
        movie.input >= inputIndex ||
        !within(movie.x, 0, 720) ||
        !within(movie.y, 0, height))
    )
      throw new Error('Invalid movie placement.');
    if (!track) continue;
    if (
      ++groups > 41 ||
      tracks.add(track.frames).size > 6 ||
      !within(track.x, -360, 1080) ||
      !within(track.y, 0, 720) ||
      !Array.isArray(track.frames) ||
      !within(track.frames.length, 1, 8)
    )
      throw new Error('Invalid menu motion track.');
    let previous = -1;
    for (const f of track.frames) {
      if (
        !within(f.at, 0, 1) ||
        f.at <= previous ||
        !within(f.x, -720, 720) ||
        !within(f.y, -480, 480) ||
        !within(f.scale, 0.25, 3) ||
        !within(f.rotation, -180, 180) ||
        !within(f.opacity, 0, 1)
      )
        throw new Error('Invalid menu motion keyframe.');
      previous = f.at;
    }
  }
}

// Store each interval's clamped smoothstep once per expression. Adding its
// weighted delta holds the first/last value outside the keyframed range.
function curves(frames: readonly Frame[], total: number, counter: 'on-1' | 'N') {
  const intervals = frames.slice(1).map((end, i) => ({ start: frames[i]!, end, i }));
  const weights = intervals
    .map(({ start, end, i }) => {
      const u = `ld(${i})`;
      return (
        `st(${i},clip((${counter}-${start.at * total})/${(end.at - start.at) * total},0,1));` +
        `st(${i},${u}*${u}*(3-2*${u}));`
      );
    })
    .join('');
  function value(key: Exclude<keyof Frame, 'at'>) {
    let sum = String(frames[0]![key]);
    for (const { start, end, i } of intervals) {
      if (end[key] !== start[key]) sum += `+(${end[key] - start[key]})*ld(${i})`;
    }
    return `(${sum})`;
  }
  return { weights, value };
}

// Keep the per-frame work local to the artwork. A rotating layer can
// reach its furthest extent between keys, so bound its whole swept disk.
function extent(data: Buffer, height: number, sar: number, track?: Track) {
  let left = 720,
    top = height,
    right = 0,
    bottom = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < 720; x++) {
      if (!data[(y * 720 + x) * 4 + 3]) continue;
      left = Math.min(left, x);
      right = Math.max(right, x + 1);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y + 1);
    }
  }
  if (!right) return { left: 0, top: 0, width: 1, height: 1 };
  if (track) {
    const px = track.x;
    const py = (track.y * height) / 480;
    const dx = Math.max(Math.abs(px - left), Math.abs(right - px)) + 1;
    const dy = Math.max(Math.abs(py - top), Math.abs(bottom - py)) + 1;
    const radius = Math.hypot(dx * sar, dy);
    const rotates = track.frames.some((f) => f.rotation !== 0);
    for (const f of track.frames) {
      const x = px + f.x;
      const y = py + (f.y * height) / 480;
      const w = f.scale * (rotates ? radius / sar : dx);
      const h = f.scale * (rotates ? radius : dy);
      left = Math.max(0, Math.min(left, Math.floor(x - w)));
      right = Math.min(720, Math.max(right, Math.ceil(x + w)));
      top = Math.max(0, Math.min(top, Math.floor(y - h)));
      bottom = Math.min(height, Math.max(bottom, Math.ceil(y + h)));
    }
  }
  return { left, top, width: right - left, height: bottom - top };
}

function transform(track: Track, total: number, height: number, sar: number, box: ReturnType<typeof extent>) {
  // Perspective's output counter is one-based. geq's N starts at zero.
  const { weights, value } = curves(track.frames, total, 'on-1');
  // Perspective maps the four corners in one resampling pass. Rotate in
  // square display pixels, then return to the DVD's anamorphic raster.
  const px = track.x - box.left + 2;
  const py = (track.y * height) / 480 - box.top + 2;
  const angle = `${weights}st(8,${value('rotation')}*PI/180);`;
  const scale = value('scale');
  const corners = [];
  for (let i = 0; i < 4; i++) {
    const dx = (i % 2 ? box.width + 4 : 0) - px;
    const dy = (i >= 2 ? box.height + 4 : 0) - py;
    corners.push(
      `x${i}='${angle}${px}+${value('x')}+${scale}*(${dx}*cos(ld(8))-${dy / sar}*sin(ld(8)))'`,
      `y${i}='${angle}${py}+${value('y')}*${height}/480+${scale}*(${dx * sar}*sin(ld(8))+${dy}*cos(ld(8)))'`,
    );
  }
  return `perspective=sense=destination:eval=frame:${corners.join(':')},crop=iw-4:ih-4:2:2`;
}

export async function motionOverlay(options: Options) {
  validate(options);
  const { work, stem, height, rate, durationUs, layers, signal } = options;
  const total = (durationUs / 1_000_000) * (height === 480 ? 30_000 / 1001 : 25);
  const sar = ((options.aspect === '16:9' ? 16 / 9 : 4 / 3) * height) / 720;
  const groups: Layer[] = [];
  for (const layer of layers) {
    if (!layer.art && !layer.movie) continue;
    const previous = groups.at(-1);
    if (previous && !previous.track && !layer.track && !previous.movie && !layer.movie)
      previous.art += layer.art;
    else groups.push({ ...layer });
  }

  const inputs: string[] = [];
  const filters: string[] = [];
  let output = options.base;
  let index = options.inputIndex;
  for (const [i, { art, track, movie }] of groups.entries()) {
    signal?.throwIfAborted();
    if (movie) {
      const label = 'chapterMovie' + i;
      filters.push(`[${output}][m${movie.input}]overlay=x=${movie.x}-w/2:y=${movie.y}-h/2:format=rgb[${label}]`);
      output = label;
      continue;
    }
    const path = join(work, `${stem}-overlay-${i}.png`);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="${height}" viewBox="0 0 720 480" preserveAspectRatio="none">${art}</svg>`;
    const data = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();
    const box = extent(data, height, sar, track);
    const png = await sharp(data, { raw: { width: 720, height, channels: 4 } })
      .extract(box)
      .png()
      .toBuffer();
    await writeFile(path, png, { flag: 'wx', signal });
    inputs.push('-framerate', rate, ...fileInput(path));
    const id = `motion${index}`;
    let source = `${index++}:v`;
    if (track) {
      const moving = track.frames.some((f) => f.x || f.y || f.scale !== 1 || f.rotation);
      // Interpolate premultiplied pixels. A transparent gutter prevents
      // perspective from extending the outermost artwork pixel off the edge.
      const chain = ['format=gbrap', 'premultiply=inplace=1'];
      if (moving) chain.push('pad=iw+4:ih+4:2:2:color=black@0');
      chain.push('loop=loop=-1:size=1:start=0');
      if (moving) chain.push(transform(track, total, height, sar, box));
      filters.push(`[${source}]${chain.join(',')}[${id}Art]`);
      source = id + 'Art';
      if (track.frames.some((f) => f.opacity !== 1)) {
        // Evaluate once per frame on a single pixel, then multiply all
        // four premultiplied planes by that same opacity.
        const { weights, value } = curves(track.frames, total, 'N');
        filters.push(
          `nullsrc=s=1x1:r=${rate},format=gray,geq=lum='${weights}round(255*${value('opacity')})',` +
            `format=gbrap,colorchannelmixer=aa=0:ag=1,scale=${box.width}:${box.height}:flags=neighbor[${id}Mask]`,
          `[${source}][${id}Mask]blend=all_mode=multiply[${id}Faded]`,
        );
        source = id + 'Faded';
      }
    }
    filters.push(
      `[${output}][${source}]overlay=x=${box.left}:y=${box.top}:format=rgb:alpha=${track ? 'premultiplied' : 'straight'}[${id}]`,
    );
    output = id;
  }
  return { inputs, filters, output };
}
