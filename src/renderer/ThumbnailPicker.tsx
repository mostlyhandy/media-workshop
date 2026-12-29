import { useState } from 'react';
import { dvdRate } from '$lib/dvd';
import type { Project } from '$lib/project';
import { compileFilmSafely } from '$lib/services/filmCompositionReadModel';
import { projectFilmToSource } from '$lib/services/filmTimeline';
import { microseconds } from '$lib/types/filmComposition.types';
import type { WorkspaceFilm } from '$lib/types/workspaceComposition.types';
import { api } from './browser';
import { useMedia } from './Player';
import type { Attempt } from './workspace';

export function ThumbnailPicker({ label, project, film, path, initialUs = 0, attempt, onChoose }: {
  label: string; project: Project; film: WorkspaceFilm; path?: string | null; initialUs?: number;
  attempt: Attempt; onChoose: (path: string, timeUs: number) => void;
}) {
  const [seconds, setSeconds] = useState(String(initialUs / 1_000_000));
  const [busy, setBusy] = useState(false);
  const { url, error } = useMedia(path ?? undefined);
  if (!api.desktop) return null;
  return <div className="actions thumbnail-picker">
    {error && <span role="status">{error}</span>}
    {url && <img width="72" src={url} alt={`${label} thumbnail`} />}
    <label>{label} frame (s){' '}
      <input type="number" step="0.001" min="0" value={seconds}
        onChange={(event) => setSeconds(event.target.value)} />
    </label>
    <button disabled={busy || !seconds} onClick={() => attempt(async () => {
      const timeline = compileFilmSafely(film, project.composition.mediaAssets, dvdRate(project.settings.format));
      const time = Math.round(Number(seconds) * 1_000_000);
      if (!timeline || !Number.isSafeInteger(time) || time < 0 || time >= timeline.authoredDurationUs)
        throw new Error('Choose a frame within the film.');
      const point = projectFilmToSource(timeline, microseconds(time));
      const asset = project.composition.mediaAssets.find((item) => item.id === point?.mediaAssetId);
      if (!asset || !point) throw new Error('The selected frame is unavailable.');
      setBusy(true);
      try {
        onChoose(await api.chooseThumbnail(project.id, asset.linkedPath, point.sourceTimeUs), time);
      } finally {
        setBusy(false);
      }
    })}>Set {label.toLowerCase()} thumbnail</button>
  </div>;
}
