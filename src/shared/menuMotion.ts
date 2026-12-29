import type { MenuBackground, MenuStillMotion } from './types/menu.types';

export const motionNames: Record<MenuStillMotion, string> = {
  still: 'Still',
  zoom_in: 'Push in',
  zoom_out: 'Pull back',
  drift_left: 'Drift left',
  drift_right: 'Drift right',
  breathe: 'Push and return',
  pan_return: 'Pan and return',
};

export const entrances = {
  fade: { name: 'Fade from black', color: '#000000' },
  flare: { name: 'Projector flash', color: '#ffedc5' },
  wipe: { name: 'Wipe right', color: '#211614' },
  burn: { name: 'Film burn', color: '#260d08' },
  curtain: { name: 'Open curtains', color: '#411827' },
};

export function pageEntrance(bg: MenuBackground) {
  const kind = bg.entrance;
  if (!kind || !Object.hasOwn(entrances, kind)) return;
  const ms = Number.isFinite(bg.entranceMs) ? Math.round(bg.entranceMs!) : 800;
  return { ...entrances[kind], kind, ms: Math.max(200, Math.min(2500, ms)) };
}

// Linear at the frame level for the original moves. A cosine slows the
// returning camera to a stop at both turnarounds and the DVD loop point.
export function camera(motion: MenuStillMotion) {
  const returns = motion === 'breathe' || motion === 'pan_return';
  const pan = motion === 'drift_left' || motion === 'drift_right' || motion === 'pan_return';
  const reverse = motion === 'zoom_out' || motion === 'drift_left';
  return {
    returns, pan, reverse,
    at(t: number) {
      const progress = returns ? .5 - .5 * Math.cos(2 * Math.PI * t) : reverse ? 1 - t : t;
      const zoom = motion === 'still' ? 1 : 1 + .15 * (pan ? 1 : progress);
      const translate = pan ? (zoom - 1) * (.5 - progress) * 100 : 0;
      return { transform: `translateX(${translate}%) scale(${zoom})` };
    },
  };
}

// A transparent, two-frame-wide negative. The encoder and preview expose
// the same 720-unit window as the negative slides past the gate.
export function lightTravel(light: MenuBackground['light']) {
  return light === 'dust' ? 90 : 720;
}

export function lightArt(light: MenuBackground['light']) {
  if (light === 'leak')
    return `<defs><radialGradient id="ember">
      <stop stop-color="#fff1a8" stop-opacity=".85"/>
      <stop offset=".3" stop-color="#ff9a3d" stop-opacity=".6"/>
      <stop offset=".7" stop-color="#ff4918" stop-opacity=".35"/>
      <stop offset="1" stop-color="#f94814" stop-opacity="0"/>
      </radialGradient></defs>
      <g fill="url(#ember)"><ellipse cx="235" cy="20" rx="385" ry="670"/>
      <ellipse cx="1100" cy="450" rx="310" ry="625"/></g>`;
  if (light === 'prism')
    return `<defs><linearGradient id="glass">
      <stop stop-color="#fff" stop-opacity="0"/>
      <stop offset=".29" stop-color="#74e0c4" stop-opacity=".12"/>
      <stop offset=".48" stop-color="#fff4bd" stop-opacity=".4"/>
      <stop offset=".5" stop-color="#ffbd52" stop-opacity=".55"/>
      <stop offset=".57" stop-color="#ff845c" stop-opacity=".25"/>
      <stop offset="1" stop-color="#e655a3" stop-opacity="0"/>
      </linearGradient></defs>
      <g fill="url(#glass)" transform="skewX(-24)">
      <rect x="130" width="345" height="480"/>
      <rect x="485" width="150" height="480"/>
      <rect x="957" width="540" height="480"/></g>`;
  if (light === 'dust') {
    const specks = Array.from({ length: 106 }, (_, i) => {
      const x = (i * i * 13 + 827 * i) % 1440;
      const y = (i * 151 + 23 * (i % 17)) % 480;
      return `<circle cx="${x}" cy="${y}" r="${1 + i % 4}" opacity=".${1 + i % 5}"/>`;
    });
    return `<g fill="#ffedb2">${specks.join('')}</g>`;
  }
  return '';
}

// A 1440-unit plate leaves the left edge clear. The first frame exposes
// its dark right half, then the incandescent edge travels across the page.
export const filmBurn = `<defs>
<linearGradient id="heat" gradientUnits="userSpaceOnUse" x1="400" x2="720">
<stop stop-color="#ee1f00" stop-opacity="0"/><stop offset=".35" stop-color="#ff3006" stop-opacity=".46"/>
<stop offset=".59" stop-color="#ffba26" stop-opacity=".88"/><stop offset=".68" stop-color="#fffacb"/>
<stop offset=".78" stop-color="#ff8219"/><stop offset=".9" stop-color="#a7230a"/><stop offset="1" stop-color="#260d08"/>
</linearGradient></defs>
<path fill="url(#heat)" d="M400 0H1440V480H400Z"/>
<path d="M606 -12Q562 91 612 141T601 273T618 386L594 500" stroke="#fffbe1" fill="none" stroke-width="17" opacity=".55"/>
<path d="M635 -15Q595 81 646 157T628 297T657 500H1440V-15Z" fill="#260d08" opacity=".36"/>`;
