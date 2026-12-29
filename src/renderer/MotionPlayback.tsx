import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { dvdRate } from '$lib/dvd';
import { type Project } from '$lib/project';
import { montageAt, resolveShot, type MenuSequence } from '$lib/menuSequence';
import { projectFilmToSource } from '$lib/services/filmTimeline';
import { compileFilmSafely } from '$lib/services/filmCompositionReadModel';
import { microseconds, type CompiledFilmTimeline } from '$lib/types/filmComposition.types';
import type { MenuAudio } from '$lib/types/menu.types';
import { useMedia } from './Player';

// Only the transport and live media subscribe to ticks. Project, font and
// layout state stay completely outside the playback loop.
export function pageClock() {
  const listeners = new Set<() => void>();
  let time = 0;
  const read = () => time;
  const seek = (value: number) => {
    time = Math.min(1, Math.max(0, value));
    listeners.forEach((fn) => fn());
  };
  const subscribe = (fn: () => void) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  };
  return { seek, read, subscribe };
}
export type PageClock = ReturnType<typeof pageClock>;
export function useTime(clock: PageClock) {
  return useSyncExternalStore(clock.subscribe, clock.read);
}
export function useRun(
  clock: PageClock,
  running: boolean,
  durationUs: number,
  loop: boolean,
  ended?: () => void,
) {
  const finish = useRef(ended);
  useEffect(() => {
    finish.current = ended;
  });
  useEffect(() => {
    if (!running || !Number.isFinite(durationUs) || durationUs <= 0) return;
    if (clock.read() >= 1) clock.seek(0);
    let prev = performance.now();
    let handle: number;
    const tick = (now: number) => {
      const next = clock.read() + (Math.max(0, now - prev) * 1000) / durationUs;
      prev = now;
      if (next >= 1 && !loop) {
        clock.seek(1);
        finish.current?.();
        return;
      }
      clock.seek(next % 1);
      handle = requestAnimationFrame(tick);
    };
    handle = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(handle);
  }, [running, clock, durationUs, loop]);
}

function follow(node: HTMLMediaElement, time: number, playing: boolean) {
  if (!node.readyState) return;
  if (!playing && !node.paused) node.pause();
  if (Math.abs(node.currentTime - time) > (playing ? 0.085 : 0.002) && (!node.seeking || !playing))
    node.currentTime = time;
  if (playing && node.paused && !node.ended) void node.play().catch(() => {});
}

export function TimedVideo({ path, time, playing }: { path: string; time: number; playing: boolean }) {
  const { url, error } = useMedia(path, null);
  const ref = useRef<HTMLVideoElement>(null);
  useLayoutEffect(() => {
    if (ref.current) follow(ref.current, time, playing);
  }, [time, playing, url]);
  if (error) return <span role="status">{error}</span>;
  return url ? (
    <video
      ref={ref}
      key={url}
      muted
      playsInline
      preload="auto"
      src={url}
      onLoadedMetadata={(e) => follow(e.currentTarget, time, playing)}
      onCanPlay={(e) => follow(e.currentTarget, time, playing)}
    />
  ) : null;
}
export function FilmSlice({
  timeline,
  project,
  us,
  playing,
}: {
  timeline: CompiledFilmTimeline;
  project: Project;
  us: number;
  playing: boolean;
}) {
  const point = projectFilmToSource(
    timeline,
    microseconds(Math.max(0, Math.min(timeline.authoredDurationUs - 1, Math.round(us)))),
  );
  const asset = project.composition.mediaAssets.find((a) => a.id === point?.mediaAssetId);
  return point && asset ? (
    <TimedVideo
      path={asset.linkedPath}
      time={point.sourceTimeUs / 1e6}
      playing={playing && us < timeline.authoredDurationUs}
    />
  ) : null;
}
export function MovieLayer({
  clock,
  durationUs,
  timeline,
  project,
  start,
  end,
  playing,
}: {
  clock: PageClock;
  durationUs: number;
  timeline: CompiledFilmTimeline;
  project: Project;
  start: number;
  end: number;
  playing: boolean;
}) {
  const at = useTime(clock);
  return (
    <FilmSlice
      timeline={timeline}
      project={project}
      us={start + ((at * durationUs) % Math.max(1, end - start))}
      playing={playing && at < 1}
    />
  );
}
export function MovieBackdrop({
  clock,
  durationUs,
  path,
  start,
  end,
  playing,
}: {
  clock: PageClock;
  durationUs: number;
  path: string;
  start: number;
  end: number;
  playing: boolean;
}) {
  const at = useTime(clock);
  return (
    <TimedVideo
      path={path}
      time={(start + Math.min(end - start, (at * durationUs) % Math.max(1, end - start))) / 1e6}
      playing={playing && at < 1}
    />
  );
}

export function Montage({
  sequence,
  project,
  clock,
  durationUs,
  playing,
}: {
  sequence: MenuSequence;
  project: Project;
  clock: PageClock;
  durationUs: number;
  playing: boolean;
}) {
  const shots = useMemo(
    () =>
      sequence.shots?.map((shot) => {
        const film = project.composition.films.find((f) => f.id === shot.filmId);
        const timeline =
          film && compileFilmSafely(film, project.composition.mediaAssets, dvdRate(project.settings.format));
        const start = resolveShot(timeline ?? undefined, shot);
        return start != null && timeline ? { timeline, start } : null;
      }),
    [sequence.shots, project.composition, project.settings.format],
  );
  const at = useTime(clock);
  const { index, next, mix, join, elapsed, overlap } = montageAt(sequence, durationUs / 1e6, at);
  if (!shots?.length) return null;
  const blend = join === 'black';
  const layer = (i: number, seconds: number, front: boolean) => {
    const shot = shots[i];
    const opacity = front
      ? join === 'wipe'
        ? 1
        : blend
          ? Math.max(0, 2 * mix - 1)
          : mix
      : blend
        ? Math.max(0, 1 - 2 * mix)
        : 1;
    const clipPath = front && join === 'wipe' ? `inset(0 0 0 ${100 * (1 - mix)}%)` : undefined;
    return (
      <div
        className="art-background"
        style={{ opacity, clipPath }}
        key={shots.length === 1 ? String(front) : i}
      >
        {shot ? (
          <FilmSlice
            timeline={shot.timeline}
            project={project}
            us={shot.start + seconds * 1e6}
            playing={playing && at < 1 && (!front || mix > 0)}
          />
        ) : null}
      </div>
    );
  };
  return (
    <div className="art-background" style={{ background: '#000' }}>
      {layer(index, elapsed, false)}
      {layer(next, overlap, true)}
    </div>
  );
}

export function MotionSound({
  audio,
  clock,
  durationUs,
  playing,
}: {
  audio: MenuAudio;
  clock: PageClock;
  durationUs: number;
  playing: boolean;
}) {
  const { url, error } = useMedia(audio.path, 'soundtrack');
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const player = ref.current;
    if (!player || !url) return;
    const sync = () => {
      const time = clock.read() * durationUs;
      const length = audio.sourceOutUs - audio.sourceInUs;
      if (!playing || time >= durationUs || length <= 0 || (!audio.loopPlayback && time >= length)) {
        player.pause();
        return;
      }
      const fade = Math.min(
        1,
        audio.fadeInUs ? time / audio.fadeInUs : 1,
        audio.fadeOutUs ? (durationUs - time) / audio.fadeOutUs : 1,
      );
      player.volume = Math.max(0, Math.min(1, fade * 10 ** (audio.gainDb / 20)));
      follow(player, (audio.sourceInUs + (time % length)) / 1e6, true);
    };
    const unsubscribe = clock.subscribe(sync);
    player.addEventListener('canplay', sync);
    sync();
    return () => {
      unsubscribe();
      player.removeEventListener('canplay', sync);
      player.pause();
    };
  }, [audio, clock, playing, durationUs, url]);
  if (error) return <span role="status">{error}</span>;
  return url ? <audio key={url} aria-label="Menu audio" ref={ref} src={url} preload="auto" /> : null;
}
