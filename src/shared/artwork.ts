import type { CompiledFilmTimeline } from './types/filmComposition.types';

export type ArtworkSource =
  | { kind: 'frame'; timeUs: number }
  | { kind: 'cover'; assetId: string; stream: number };

export interface ArtworkPreview {
  source: ArtworkSource;
  original: string;
  url: string;
}

export interface ArtworkSuggestions {
  picks: ArtworkPreview[];
  skipped: number;
}

// Cover short films in full. For a feature, distribute the same decode budget
// across the edit, giving even short retained segments a turn when possible.
export function artworkWindows({ spans }: CompiledFilmTimeline) {
  const budget = 12;
  const length = 3_000_000;
  const selected = spans.length <= budget ? spans : Array.from({ length: budget }, (_, i) =>
    spans[Math.round(i * (spans.length - 1) / (budget - 1))]!);
  const counts = selected.map((): number => 1);
  const duration = (i: number) => selected[i]!.filmEndUs - selected[i]!.filmStartUs;
  for (let i = counts.length; i < budget; i++) {
    let best = -1;
    for (const j of counts.keys()) {
      if (duration(j) <= counts[j]! * length) continue;
      if (best < 0 || duration(j) / counts[j]! > duration(best) / counts[best]!) best = j;
    }
    if (best < 0) break;
    counts[best] = counts[best]! + 1;
  }
  return selected.flatMap((span, index) => {
    const count = counts[index]!;
    const width = duration(index) / count;
    return Array.from({ length: count }, (_, i) => {
      const start = span.sourceStartUs + Math.floor(i * width + Math.max(0, width - length) / 2);
      const end = Math.min(start + length, span.sourceStartUs + Math.floor((i + 1) * width));
      return { span, start, end };
    });
  });
}
