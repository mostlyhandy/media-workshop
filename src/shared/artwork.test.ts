import { expect, it } from 'vitest';
import { artworkWindows } from './artwork';
import { compileFilmTimeline, NTSC_OUTPUT_FRAME_RATE } from './services/filmTimeline';
import { asset, clip, film } from './test/compositionFixture';

it('bounds the scan on a long feature, including short segments and repeated originals', () => {
  const original = asset('feature', { durationSeconds: 7200 });
  const timeline = compileFilmTimeline(film('film', [
    clip('intro', 'feature', { segments: [{ startSeconds: 2, endSeconds: 2.5 }] }),
    clip('main', 'feature', { segments: [{ startSeconds: 15, endSeconds: 7000 }] }),
    clip('outro', 'feature', { segments: [{ startSeconds: 2, endSeconds: 2.5 }] }),
  ]), [original], NTSC_OUTPUT_FRAME_RATE);
  const windows = artworkWindows(timeline);
  expect(windows).toHaveLength(12);
  expect(new Set(windows.map(({ span }) => span.clipId))).toEqual(new Set(['intro', 'main', 'outro']));
  for (const { start, end, span } of windows) {
    expect(start).toBeGreaterThanOrEqual(span.sourceStartUs);
    expect(end).toBeLessThanOrEqual(span.sourceEndUs);
    expect(end - start).toBeLessThanOrEqual(3_000_000);
  }
  const main = windows.filter(({ span }) => span.clipId === 'main');
  expect(main.at(-1)!.start - main[0]!.start).toBeGreaterThan(6_000_000_000);
});
