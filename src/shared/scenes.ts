import type { CompiledFilmTimeline } from './types/filmComposition.types';

// A source may appear in several clips. Map only the half-open retained ranges
// and leave room around authored chapters and the automatic Start button.
export function sceneSuggestions(timeline: CompiledFilmTimeline, cuts: ReadonlyMap<string, readonly number[]>,
  chapters: readonly { timeUs: number }[]) {
  const candidates: number[] = [];
  for (const span of timeline.spans) {
    const times = cuts.get(span.mediaAssetId) ?? [];
    let low = 0, high = times.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (times[middle]! < span.sourceStartUs) low = middle + 1;
      else high = middle;
    }
    for (let i = low; i < times.length && times[i]! < span.sourceEndUs; i++) {
      const time = span.filmStartUs + (times[i]! - span.sourceStartUs);
      if (time < 750_000 || timeline.authoredDurationUs - time < 750_000 ||
          chapters.some((c) => Math.abs(time - c.timeUs) < 750_000) ||
          time - (candidates.at(-1) ?? 0) < 750_000) continue;
      candidates.push(time);
    }
  }
  // Spread suggestions across the whole film, even on a fast-cut montage.
  const count = Math.max(0, Math.min(candidates.length, 99 - chapters.length));
  return Array.from({ length: count }, (_, i) => candidates[Math.floor((i + 0.5) * candidates.length / count)]!);
}
