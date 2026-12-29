import { expect, it } from 'vitest';
import { asset, clip, film } from './test/compositionFixture';
import { compileFilmTimeline, NTSC_OUTPUT_FRAME_RATE } from './services/filmTimeline';
import {
  anchorShot,
  buttonTrack,
  cameraTrack,
  directPage,
  directions,
  keyAt,
  montageAt,
  resolveShot,
  sampleTrack,
  validSequence,
  withTrack,
} from './menuSequence';
import { createDefaultDocument } from './services/menuExperienceDocument';

it('retains the selected source frame across edits and detects a removed shot', () => {
  const original = asset('feature', { durationSeconds: 90 });
  const timeline = (startSeconds: number) =>
    compileFilmTimeline(
      film('main', [clip('a', 'feature', { segments: [{ startSeconds, endSeconds: 50 }] })]),
      [original],
      NTSC_OUTPUT_FRAME_RATE,
    );
  const shot = anchorShot(timeline(1), 5000000)!;
  expect(resolveShot(timeline(3), shot)).toBe(3000000);
  expect(resolveShot(timeline(9), shot)).toBeUndefined();
  expect(resolveShot(timeline(1), shot)).toBe(5000000);
});

it('rejects bad timing, unordered keys and moving DVD targets', () => {
  const sequence = withTrack({}, buttonTrack, [keyAt(1), keyAt(0)]);
  expect(validSequence(sequence)).toBe(true);
  expect(validSequence({ ...sequence, bpm: 1 })).toBe(false);
  expect(validSequence({ ...sequence, montage: true })).toBe(false);
  expect(validSequence(withTrack({}, cameraTrack, [keyAt(0.1), keyAt(0.1)]))).toBe(false);
  expect(validSequence(withTrack({}, cameraTrack, [keyAt(0.1, { scale: 0.8 })]))).toBe(false);
  expect(validSequence(withTrack({}, buttonTrack, [keyAt(0.5, { x: 2 })]))).toBe(false);
  expect(sampleTrack([keyAt(0.2), keyAt(0.6, { rotation: 90, scale: 2 })], 0.4).rotation).toBeCloseTo(45);
});

it('keeps user artwork and original shots when changing direction or restoring the backdrop', () => {
  const page = createDefaultDocument().pages[0]!;
  const shots = [{ filmId: 'a', clipId: 'b', sourceTimeUs: 0 }];
  page.background.sequence = withTrack({ bpm: 104 }, 'photo', [keyAt(0.5)]);
  for (const direction of directions) {
    const preset = directPage(page, direction, shots);
    const seq = preset.background.sequence!;
    expect(validSequence(seq)).toBe(true);
    const end = montageAt(seq, direction.duration, 1);
    if (direction.join !== 'cut')
      expect(end.overlap).toBeCloseTo(montageAt(seq, direction.duration, 0).elapsed);
    const restored = directPage(preset, direction, []).background.sequence!;
    expect(restored).toMatchObject({ bpm: 104, montage: false, shots });
    expect(restored.tracks?.at(-1)).toEqual(page.background.sequence.tracks![0]);
  }
});
