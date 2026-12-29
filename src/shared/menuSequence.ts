import type { MenuBackground, MenuElement, MenuPageState, MenuMediaSource } from './types/menu.types';
import type { CompiledFilmTimeline, Film } from './types/filmComposition.types';
import { microseconds } from './types/filmComposition.types';
import { clipId, projectFilmToSource, projectSourceToFilm } from './services/filmTimeline';

export interface MotionKey {
  at: number; // Fraction of the page, so changing its length preserves the choreography.
  x: number;
  y: number;
  scale: number;
  rotation: number;
  opacity: number;
}
export interface MotionTrack {
  target: string;
  frames: readonly MotionKey[];
}
export interface Shot {
  filmId: string;
  clipId: string;
  sourceTimeUs: number;
}
export const joins = ['dissolve', 'wipe', 'black', 'cut'] as const;
export type Join = (typeof joins)[number];
export interface MenuSequence {
  tracks?: readonly MotionTrack[];
  shots?: readonly Shot[];
  join?: Join;
  // A page can retain its normal backdrop while a montage is active.
  montage?: boolean;
  chapterMotion?: boolean;
  bpm?: number;
  beatOffset?: number;
}
export const maxTracks = 6;
export const maxKeys = 8;
export const maxShots = 6;
export const titleTrack = ':title';
export const cameraTrack = ':camera';
export const buttonTrack = ':buttons';
export const keyAt = (at: number, patch: Partial<MotionKey> = {}): MotionKey => ({
  x: 0,
  y: 0,
  rotation: 0,
  scale: 1,
  opacity: 1,
  ...patch,
  at,
});
export function trackFor(bg: MenuBackground, target: string) {
  return bg.sequence?.tracks?.find((track) => track.target === target);
}
export function sampleTrack(frames: readonly MotionKey[], at: number): MotionKey {
  if (!frames.length) return keyAt(at);
  const i = frames.findIndex((key) => key.at >= at);
  if (i < 1) return { ...frames[i < 0 ? frames.length - 1 : 0]!, at };
  const a = frames[i - 1]!,
    b = frames[i]!;
  const u = (at - a.at) / (b.at - a.at);
  const t = u * u * (3 - 2 * u);
  const lerp = (x: number, y: number) => x + (y - x) * t;
  return {
    at,
    x: lerp(a.x, b.x),
    y: lerp(a.y, b.y),
    rotation: lerp(a.rotation, b.rotation),
    scale: lerp(a.scale, b.scale),
    opacity: lerp(a.opacity, b.opacity),
  };
}
export function withTrack(
  sequence: MenuSequence,
  target: string,
  frames: readonly MotionKey[],
): MenuSequence {
  const tracks = (sequence.tracks ?? []).filter((t) => t.target !== target);
  if (frames.length) tracks.push({ target, frames: [...frames].sort((a, b) => a.at - b.at) });
  return { ...sequence, tracks };
}
export function motionLayer(el: MenuElement) {
  return el.slot === 'decor' && !(el.type === 'image' && el.mediaSource?.type === 'film_motion');
}
export function pruneSequence(page: MenuPageState) {
  const seq = page.background.sequence;
  if (!seq?.tracks?.length) return page;
  const live = new Set(page.elements.filter(motionLayer).map((el) => el.id));
  const tracks = seq.tracks.filter(
    (t) => [titleTrack, buttonTrack, cameraTrack].includes(t.target) || live.has(t.target),
  );
  if (tracks.length === seq.tracks.length) return page;
  return { ...page, background: { ...page.background, sequence: { ...seq, tracks } } };
}
export function validSequence(seq: MenuSequence) {
  const between = (n: number, a: number, b: number) => Number.isFinite(n) && n >= a && n <= b;
  const { tracks = [], shots = [] } = seq;
  return (
    tracks.length <= maxTracks &&
    new Set(tracks.map((t) => t.target)).size === tracks.length &&
    tracks.every(
      (track) =>
        track.frames.length > 0 &&
        track.frames.length <= maxKeys &&
        track.frames.every(
          (key, i) =>
            between(key.at, 0, 1) &&
            (!i || key.at > track.frames[i - 1]!.at) &&
            between(key.x, -720, 720) &&
            between(key.y, -480, 480) &&
            between(key.scale, 0.25, 3) &&
            between(key.rotation, -180, 180) &&
            between(key.opacity, 0, 1) &&
            (track.target !== cameraTrack || (key.scale >= 1 && key.rotation === 0 && key.opacity === 1)) &&
            (track.target !== buttonTrack ||
              (key.x === 0 && key.y === 0 && key.scale === 1 && key.rotation === 0)),
        ),
    ) &&
    shots.length <= maxShots &&
    (!seq.montage || shots.length > 0) &&
    shots.every(
      (s) =>
        !!s.filmId.trim() && !!s.clipId.trim() && Number.isSafeInteger(s.sourceTimeUs) && s.sourceTimeUs >= 0,
    ) &&
    (seq.join === undefined || joins.includes(seq.join)) &&
    (seq.bpm === undefined || between(seq.bpm, 40, 240)) &&
    (seq.beatOffset === undefined || between(seq.beatOffset, 0, 60))
  );
}
export function anchorShot(timeline: CompiledFilmTimeline, atUs: number): Shot | undefined {
  const point = projectFilmToSource(timeline, microseconds(Math.round(atUs)));
  if (point) return { filmId: timeline.filmId, clipId: point.clipId, sourceTimeUs: point.sourceTimeUs };
}
export function resolveShot(timeline: CompiledFilmTimeline | undefined, shot: Shot) {
  if (!timeline || timeline.filmId !== shot.filmId || !shot.clipId.trim()) return;
  return projectSourceToFilm(timeline, clipId(shot.clipId), microseconds(shot.sourceTimeUs))?.filmTimeUs;
}
export function montageTiming(sequence: MenuSequence, seconds: number) {
  const count = sequence.shots?.length || 1;
  const slot = seconds / count;
  const join = sequence.join ?? 'dissolve';
  const fade = join === 'cut' ? 0 : Math.min(0.72, slot * 0.3);
  return { slot, fade, join };
}
// Begin immediately after the first crossfade. During the last interval, fade back
// into the first shot so its next frame meets the first frame of the DVD cell.
export function montageAt(sequence: MenuSequence, seconds: number, at: number) {
  const { slot, fade, join } = montageTiming(sequence, seconds);
  const count = sequence.shots?.length || 1;
  const time = Math.max(0, Math.min(seconds, at * seconds));
  const index = Math.min(count - 1, Math.floor(time / slot));
  const elapsed = time - slot * index;
  const mix = fade ? Math.max(0, Math.min(1, (elapsed - slot + fade) / fade)) : 0;
  return { index, next: (index + 1) % count, elapsed: elapsed + fade, overlap: mix * fade, mix, join };
}

export function movingChapter(
  source: MenuMediaSource,
  film: Film,
  timeline: CompiledFilmTimeline,
): MenuMediaSource {
  if (source.type !== 'chapter_still') return source;
  const anchor = film.chapters.find((c) => c.id === source.chapterId)?.anchor;
  const startUs =
    source.chapterId === 'start'
      ? 0
      : anchor && projectSourceToFilm(timeline, anchor.clipId, anchor.sourceTimeUs)?.filmTimeUs;
  const durationUs = timeline.authoredDurationUs;
  if (startUs === undefined || durationUs - startUs < 100_000) return source;
  return {
    type: 'film_motion',
    filmId: source.filmId,
    sourceInUs: startUs,
    sourceOutUs: Math.min(startUs + 4_000_000, durationUs),
  };
}

export const directions = [
  {
    name: 'Cinematic Romance',
    caption: 'Soft dissolve, drifting light',
    light: 'leak',
    join: 'dissolve',
    entrance: 'fade',
    duration: 18,
    pan: 18,
    zoom: 1.1,
    tilt: -3,
    rise: 24,
    scale: 0.94,
  },
  {
    name: 'Opening Night',
    caption: 'Curtains, slow title reveal',
    light: 'dust',
    join: 'black',
    entrance: 'curtain',
    duration: 15,
    pan: 0,
    zoom: 1.16,
    tilt: 0,
    rise: 44,
    scale: 1.18,
  },
  {
    name: 'Headliner',
    caption: 'Fast cuts, prism flash',
    light: 'prism',
    join: 'cut',
    entrance: 'flare',
    duration: 8,
    pan: -46,
    zoom: 1.28,
    tilt: 6,
    rise: 0,
    scale: 1.42,
  },
  {
    name: 'Field Notes',
    caption: 'Quiet pans, floating type',
    light: undefined,
    join: 'wipe',
    entrance: 'wipe',
    duration: 16,
    pan: 62,
    zoom: 1.22,
    tilt: 0,
    rise: -16,
    scale: 1,
  },
  {
    name: 'Home Movies',
    caption: 'Projector dust, film burn',
    light: 'dust',
    join: 'dissolve',
    entrance: 'burn',
    duration: 20,
    pan: -21,
    zoom: 1.12,
    tilt: -6,
    rise: 12,
    scale: 0.84,
  },
  {
    name: 'Photo Finish',
    caption: 'Punchy zoom, sliding title',
    light: undefined,
    join: 'cut',
    entrance: 'wipe',
    duration: 10,
    pan: 40,
    zoom: 1.35,
    tilt: 0,
    rise: 0,
    scale: 1,
  },
] as const;
export type Direction = (typeof directions)[number];

export function directPage(page: MenuPageState, preset: Direction, shots: readonly Shot[]): MenuPageState {
  const { rise: y, tilt: rotation, scale, pan, zoom, light, join, entrance, duration } = preset;
  const x = preset.name === 'Photo Finish' ? -145 : 0;
  const fast = join === 'cut';
  const end = fast ? 0.1 : 0.17;
  const startCamera = { scale: 1 + (zoom - 1) * 0.45, x: -pan * 0.4 };
  const startTitle = { x, y, scale, rotation, opacity: 0 };
  const tracks: MotionTrack[] = [
    { target: titleTrack, frames: [keyAt(0, startTitle), keyAt(end), keyAt(0.9), keyAt(1, startTitle)] },
    {
      target: buttonTrack,
      frames: [
        keyAt(0, { opacity: 0.25 }),
        keyAt(end * 0.65, { opacity: 0.25 }),
        keyAt(end * 1.45),
        keyAt(0.95),
        keyAt(1, { opacity: 0.25 }),
      ],
    },
    {
      target: cameraTrack,
      frames: [
        keyAt(0, startCamera),
        keyAt(0.5, { scale: zoom, x: pan, y: -y * 0.45 }),
        keyAt(1, startCamera),
      ],
    },
  ];
  const previous = page.background.sequence;
  const next = previous?.tracks?.filter((t) => !tracks.some((item) => item.target === t.target)) ?? [];
  return {
    ...page,
    durationUs: Math.max(duration * 1_000_000, (page.audio?.fadeInUs ?? 0) + (page.audio?.fadeOutUs ?? 0)),
    loopPlayback: page.loopPlayback,
    background: {
      ...page.background,
      light,
      motion: 'still',
      entrance,
      entranceMs: fast ? 300 : 850,
      sequence: {
        ...previous,
        tracks: [...tracks, ...next],
        join,
        shots: shots.length ? shots : previous?.shots,
        montage: shots.length > 0,
      },
    },
  };
}
