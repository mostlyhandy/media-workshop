import { cameraTrack, trackFor, validSequence, type MotionKey } from '$lib/menuSequence';
import { camera, pageEntrance } from '$lib/menuMotion';
import type { MenuBackground } from '$lib/types/menu.types';

// Piecewise cubic easing uses the same normalized time as sampleTrack.
// zoompan evaluates on per output frame, including across multiple input frames.
function curve(keys: readonly MotionKey[], prop: 'x' | 'y' | 'scale', frames: number) {
  let expr = String(keys[0]![prop]);
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1]!,
      b = keys[i]!;
    if (b[prop] === a[prop]) continue;
    const u = `clip((on/${frames}-${a.at})/${b.at - a.at},0,1)`;
    expr += `+(${b[prop] - a[prop]})*pow(${u},2)*(3-2*${u})`;
  }
  return '(' + expr + ')';
}

export function cameraFilter(bg: MenuBackground, frames: number, height: number, rate: string) {
  const clip = bg.sequence?.montage || bg.video;
  if (!clip && !(bg.imagePath || bg.filmId)) return '';
  const keys = trackFor(bg, cameraTrack)?.frames;
  if (keys?.length) {
    if (!validSequence(bg.sequence!)) throw new Error('Invalid menu camera path.');
    const x = curve(keys, 'x', frames),
      y = curve(keys, 'y', frames),
      z = curve(keys, 'scale', frames);
    return `scale=1440:${2 * height},zoompan=z='${z}':x='(iw-iw/zoom)/2-${x}*iw/720/zoom':y='(ih-ih/zoom)/2-${y}*ih/480/zoom':d=${clip ? 1 : Math.ceil(frames)}:s=720x${height}:fps=${rate},`;
  }
  if (clip || bg.motion === 'still') return '';
  const move = camera(bg.motion);
  const t = `on/${frames}`;
  const p = move.returns ? `(.5-.5*cos(2*PI*${t}))` : move.reverse ? `(1-${t})` : t;
  const zoom = move.pan ? '1.15' : `1+.15*${p}`;
  // Give zoompan subpixel headroom so a slow move doesn't hop two DVD
  // pixels at a time when its crop is rounded down to chroma boundaries.
  // Only one still comes in. Generate the entire move from that enlarged
  // frame, letting the output duration trim the final fractional frame.
  // Keep legacy camera moves pixel-compatible with existing projects.
  const scale = move.returns ? `scale=2160:${3 * height},` : '';
  return `${scale}zoompan=z='${zoom}':x='(iw-iw/zoom)*${move.pan ? p : '.5'}':y='(ih-ih/zoom)/2':d=${Math.ceil(frames)}:s=720x${height}:fps=${rate},`;
}

// The effect is baked into the existing cell, before DVD subpictures.
// No extra PGC, no change to highlight geometry or button availability.
export function entranceFilter(bg: MenuBackground, height: number, rate: string, plate?: number) {
  const entry = pageEntrance(bg);
  if (!entry) return '';
  const { kind, color, ms } = entry;
  const d = ms / 1000;
  if (kind === 'burn') {
    if (plate == null || !Number.isSafeInteger(plate) || plate < 0)
      throw new Error('Missing film burn artwork.');
    return `[scene];[scene][${plate}:v]overlay=x='min(360,-720+1080*t/${d})'`;
  }
  if (kind === 'fade' || kind === 'flare') return `,fade=t=in:d=${d}:color=${color}`;
  const width = kind === 'curtain' ? 360 : 720;
  const matte = `color=c=${color}:s=${width}x${height}:r=${rate}:d=${d}`;
  if (kind === 'wipe') return `[scene];${matte}[blind];[scene][blind]overlay=x='720*t/${d}':eof_action=pass`;
  return (
    `[scene];${matte},split[left][right];` +
    `[scene][left]overlay=x='-360*t/${d}':eof_action=pass[half];` +
    `[half][right]overlay=x='360+360*t/${d}':eof_action=pass`
  );
}
