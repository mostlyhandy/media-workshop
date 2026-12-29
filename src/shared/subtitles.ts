import { dvdTimestamp } from './dvd';
import { minimumOutputFrameDurationUs } from './services/filmTimeline';
import type {
  CompiledFilmTimeline,
  FilmSubtitleStream,
  OutputFrameRate,
} from './types/filmComposition.types';

export interface Cue {
  startUs: number;
  endUs: number;
  text: string;
}

export function readSrt(source: string): { cues: Cue[]; failures: number } {
  const cues: Cue[] = [];
  let failures = 0;
  const timestamp = (hours: string, minutes: string, seconds: string, millis: string): number =>
    (+hours * 3600 + +minutes * 60 + +seconds) * 1_000_000 + Number(millis.padEnd(3, '0')) * 1000;
  for (const block of source
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trim()
    .split(/\n[ \t]*\n/)) {
    if (!block.trim()) continue;
    const lines = block.split('\n');
    const index = /^\s*\d+\s*$/.test(lines[0] ?? '') ? 1 : 0;
    const match = /^\s*(\d+):(\d\d):(\d\d)[,.](\d{1,3})\s+-->\s+(\d+):(\d\d):(\d\d)[,.](\d{1,3})/.exec(
      lines[index] ?? '',
    );
    const text = lines
      .slice(index + 1)
      .join('\n')
      .trim();
    if (!match || !text || [match[2], match[3], match[6], match[7]].some((part) => Number(part) > 59)) {
      failures++;
      continue;
    }
    const startUs = timestamp(match[1]!, match[2]!, match[3]!, match[4]!);
    const endUs = timestamp(match[5]!, match[6]!, match[7]!, match[8]!);
    if (endUs <= startUs || !Number.isSafeInteger(endUs)) {
      failures++;
      continue;
    }
    cues.push({ startUs, endUs, text });
  }
  return { cues, failures };
}

export const writeSrt = (cues: readonly Cue[]): string =>
  cues
    .map(
      (cue, index) =>
        `${index + 1}\n${dvdTimestamp(cue.startUs).replace('.', ',')} --> ${dvdTimestamp(cue.endUs).replace('.', ',')}\n${cue.text}\n`,
    )
    .join('\n');

export interface CueSet {
  cues: readonly Cue[];
  failures: number;
  mediaAssetId: string;
}

export function projectSubtitles(
  timeline: CompiledFilmTimeline,
  stream: FilmSubtitleStream,
  sets: ReadonlyMap<string, CueSet>,
  rate: OutputFrameRate,
) {
  const impact = {
    source: 0,
    removed: 0,
    split: 0,
    coalesced: 0,
    clipped: 0,
    shifted: 0,
    tooShort: 0,
    parseFailures: 0,
    overlaps: 0,
  };
  const cues: Cue[] = [];
  const min = minimumOutputFrameDurationUs(rate);
  for (const contribution of stream.contributions) {
    const spans = timeline.spans.filter((span) => span.clipId === contribution.clipId);
    const set = sets.get(contribution.subtitleAssetId);
    if (!spans.length || !set || spans.some((span) => span.mediaAssetId !== set.mediaAssetId))
      throw new Error('Subtitle contribution does not match its clip source.');
    impact.source += set.cues.length;
    impact.parseFailures += set.failures;
    for (const cue of set.cues) {
      let clipped = false;
      let shifted = false;
      const fragments: Cue[] = [];
      for (const span of spans) {
        const start = Math.max(cue.startUs, span.sourceStartUs);
        const end = Math.min(cue.endUs, span.sourceEndUs);
        if (start >= end) continue;
        const offset = span.filmStartUs - span.sourceStartUs;
        fragments.push({ startUs: start + offset, endUs: end + offset, text: cue.text });
        clipped ||= start !== cue.startUs || end !== cue.endUs;
        shifted ||= offset !== 0;
      }
      if (!fragments.length) {
        impact.removed++;
        continue;
      }
      impact.split += fragments.length - 1;
      if (clipped) impact.clipped++;
      if (shifted) impact.shifted++;
      const merged: Cue[] = [];
      for (const fragment of fragments) {
        const previous = merged.at(-1);
        if (previous?.endUs === fragment.startUs) {
          previous.endUs = fragment.endUs;
          impact.coalesced++;
        } else merged.push(fragment);
      }
      for (const fragment of merged) {
        if (fragment.endUs - fragment.startUs < min) impact.tooShort++;
        else cues.push(fragment);
      }
    }
  }
  cues.sort((left, right) => left.startUs - right.startUs || left.endUs - right.endUs);
  let lastEnd = 0;
  for (const cue of cues) {
    if (cue.startUs < lastEnd) impact.overlaps++;
    lastEnd = Math.max(lastEnd, cue.endUs);
  }
  return { cues, impact };
}
