import { Effect } from 'effect';
import { chapterSchedule, dvdRate } from '$lib/dvd';
import { compileFilmTimeline } from '$lib/services/filmTimeline';
import { sceneSuggestions } from '$lib/scenes';
import type { DiscSettings } from '$lib/project';
import type { WorkspaceFilm, WorkspaceMediaAsset } from '$lib/types/workspaceComposition.types';
import { attempt, ValidationError } from './errors';
import { checkOriginal, fileInput } from './media';
import { runTool } from './tools';

export const scanScenes = Effect.fn('Scenes.scan')(function* (
  film: WorkspaceFilm, assets: readonly WorkspaceMediaAsset[], format: DiscSettings['format'],
  report: (progress: number, line: string) => void,
) {
  const rate = dvdRate(format);
  const timeline = yield* attempt(() => compileFilmTimeline(film, assets, rate), ValidationError);
  const chapters = yield* attempt(() => chapterSchedule(film, timeline, rate), ValidationError);
  const ids = new Set(film.clips.map((clip) => clip.mediaAssetId));
  const sources = assets.filter((asset) => ids.has(asset.id));
  const cuts = new Map<string, number[]>();
  const total = sources.reduce((sum, source) => sum + source.sourceDurationUs, 0);
  let completed = 0;
  for (const asset of sources) {
    const checked = yield* checkOriginal(asset);
    if (checked.availability !== 'available')
      return yield* new ValidationError({ message: 'Relink ' + asset.displayName + ' in Content before scanning.' });
    const times: number[] = [];
    const message = 'Scanning ' + asset.displayName;
    report(completed / total, message);
    let lastPercent = 0;
    yield* runTool('ffmpeg', [
      '-nostdin', '-hide_banner', '-nostats', '-progress', 'pipe:1', ...fileInput(asset.linkedPath),
      '-map', '0:V:0', '-an', '-sn', '-vf',
      "scale=192:-2,select='gt(scene,0.30)',metadata=mode=print:key=lavfi.scene_score",
      '-fps_mode', 'vfr', '-f', 'null', '-',
    ], {
      onLog(line) {
        const match = /Parsed_metadata_.*\bpts_time:\s*([\d.]+)/.exec(line);
        if (!match) return;
        const us = Math.round(Number(match[1]) * 1e6);
        if (Number.isSafeInteger(us) && us - (times.at(-1) ?? -1_000_000) >= 400_000) times.push(us);
      },
      onStdoutLine(line) {
        if (!line.startsWith('out_time_us=')) return;
        const progress = Math.min(0.99, (completed + Number(line.slice(12))) / total);
        if (progress >= lastPercent + 0.01) {
          report(progress, message);
          lastPercent = progress;
        }
      },
    });
    cuts.set(asset.id, times);
    completed += asset.sourceDurationUs;
  }
  return sceneSuggestions(timeline, cuts, chapters);
});
