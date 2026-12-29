import { useEffect, useRef, useState } from 'react';
import { api } from './browser';
import type { DiscSettings } from '$lib/project';
import type { PreviewAudio } from '$lib/bridge';

interface PlayerProps {
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  path: string;
  audio?: number | null | 'first';
  startUs?: number;
  seekRevision?: number;
  endUs?: number;
  playing?: boolean;
  loop?: boolean;
  controls?: boolean;
  aspect?: DiscSettings['aspect'];
  onTime?: (us: number) => void;
  onEnd?: () => void;
  onPlaybackError?: () => void;
}

export function useMedia(
  path: string | undefined,
  audio?: PreviewAudio,
): { url?: string; error?: string } {
  const [state, setState] = useState<{
    path: string;
    audio: PreviewAudio | undefined;
    url?: string;
    error?: string;
  }>();
  useEffect(() => {
    if (!path) return;
    let active = true;
    let url: string | undefined;
    const resolve = audio === undefined ? api.mediaUrl(path) : api.previewMedia(path, audio);
    void resolve.then(
      (value) => {
        url = value;
        if (active) setState({ path, audio, url });
        else if (url.startsWith('blob:')) URL.revokeObjectURL(url);
      },
      (error) => {
        if (active)
          setState({ path, audio, error: error instanceof Error ? error.message : String(error) });
      },
    );
    return () => {
      active = false;
      if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
    };
  }, [path, audio]);
  return state && state.path === path && state.audio === audio ? state : {};
}

export function Player({
  videoRef,
  path,
  audio,
  startUs = 0,
  seekRevision,
  endUs,
  playing,
  loop,
  controls = true,
  aspect,
  onTime,
  onEnd,
  onPlaybackError,
}: PlayerProps) {
  const { url, error } = useMedia(path, audio);
  const localVideo = useRef<HTMLVideoElement>(null);
  const video = videoRef ?? localVideo;
  const ended = useRef(false);
  const [failed, setFailed] = useState<string>();
  const [playError, setPlayError] = useState<{ url: string; message: string }>();
  const play = (node: HTMLVideoElement) => {
    void node.play().catch((cause: unknown) => {
      if (node === video.current && cause instanceof Error && cause.name !== 'AbortError')
        setPlayError({ url: node.src, message: cause.message });
    });
  };
  useEffect(() => {
    const node = video.current;
    ended.current = false;
    if (!node?.readyState) return;
    node.currentTime = startUs / 1_000_000;
  }, [url, startUs, seekRevision]);
  useEffect(() => {
    const node = video.current;
    if (!node?.readyState) return;
    if (playing) play(node);
    else node.pause();
  }, [playing, url, playing === undefined ? undefined : seekRevision]);
  const advance = (): void => {
    if (ended.current) return;
    ended.current = true;
    const node = video.current;
    if (loop && node) {
      node.currentTime = startUs / 1_000_000;
      ended.current = false;
      play(node);
    } else {
      node?.pause();
      onEnd?.();
    }
  };
  // Controlled, bounded playback needs a tighter clock than the native timeupdate event.
  // Keep the latest handlers without resetting the clock on every film time update.
  const sample = (): void => {
    const node = video.current;
    if (!node?.readyState || node.seeking || (playing !== undefined && ended.current)) return;
    const us = Math.round(node.currentTime * 1_000_000);
    if (endUs !== undefined && us >= endUs) advance();
    else onTime?.(us);
  };
  const tick = useRef(sample);
  useEffect(() => { tick.current = sample; });
  useEffect(() => {
    if (!playing || endUs === undefined || !url) return;
    let frame: number;
    const check = (): void => {
      tick.current();
      frame = requestAnimationFrame(check);
    };
    frame = requestAnimationFrame(check);
    return () => cancelAnimationFrame(frame);
  }, [playing, endUs, url]);
  useEffect(() => {
    if (playing && (error || (url && (failed === url || playError?.url === url))))
      onPlaybackError?.();
  }, [playing, error, url, failed, playError, onPlaybackError]);
  if (error || (url && failed === url))
    return (
      <p className="empty" role="status">
        {error ?? 'This video could not be played.'}
      </p>
    );
  if (!url)
    return (
      <p className="empty" role="status">
        Loading video…
      </p>
    );
  return <>
    {playError?.url === url && <p role="status">{playError.message}</p>}
    <video
      key={url}
      ref={video}
      src={url}
      controls={controls}
      playsInline
      preload="auto"
      aria-label="Video preview"
      style={{ aspectRatio: aspect?.replace(':', '/') }}
      onPlaying={() => setPlayError(undefined)}
      onLoadedMetadata={(event) => {
        event.currentTarget.currentTime = startUs / 1_000_000;
        if (playing) play(event.currentTarget);
      }}
      onTimeUpdate={() => {
        if (playing !== false) sample();
      }}
      onEnded={() => { if (playing !== false) advance(); }}
      onError={() => setFailed(url)}
    />
  </>;
}
