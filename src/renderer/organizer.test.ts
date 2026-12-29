import { expect, it } from 'vitest';
import { createProject } from '$lib/project';
import { asset, clip, composition, film, us } from '$lib/test/compositionFixture';
import { applyPoster, dropPosition, posterTime } from './organizer';

it('drops onto a position in either direction, including the near edge of a slot', () => {
  expect(dropPosition(0, 2, 0.5)).toEqual({ index: 2, edge: 'after' });
  expect(dropPosition(2, 0, 0.5)).toEqual({ index: 0, edge: 'before' });
  expect(dropPosition(0, 2, 0.1).index).toBe(1);
  expect(dropPosition(2, 0, 0.9).index).toBe(1);
  expect(dropPosition(0, 1, 0.1).index).toBe(0);
});

const clips = [
  clip('first', 'a', { segments: [{ startSeconds: 5, endSeconds: 10 }] }),
  clip('second', 'b', { segments: [{ startSeconds: 2, endSeconds: 4 }, { startSeconds: 10, endSeconds: 18 }] }),
];
const movie = film('one', clips);
const project = { ...createProject(), composition: composition([asset('a'), asset('b')], [movie]) };

it('saves a decoded frame after a cut and projects the anchor through a reorder', () => {
  const saved = applyPoster(project, project, movie, 'poster', us(7), us(7.02));
  const result = saved.composition.films[0]!;
  expect(result.posterAnchor).toEqual({ clipId: 'second', sourceTimeUs: us(10.02) });
  expect(result.thumbnailTimeUs).toBe(us(7));
  expect(posterTime(saved, { ...result, clips: [...clips].reverse() })).toBe(us(2.02));
  const reordered = { ...project, composition: { ...project.composition, films: [{ ...movie, clips: [...clips].reverse() }] } };
  const updated = applyPoster(reordered, project, movie, 'poster', us(7), us(7.02));
  expect(updated.composition.films[0]!.thumbnailTimeUs).toBe(us(2.02));
});

it('refuses stale frames after the original changes or the clip disappears', () => {
  const replaced = { ...project, composition: composition([asset('a'), { ...asset('b'), fingerprint: 'new' }], [movie]) };
  const removed = { ...project, composition: composition([asset('a')], [film('one', clips.slice(0, 1))]) };
  for (const value of [replaced, removed])
    expect(() => applyPoster(value, project, movie, 'poster', us(7), us(7))).toThrow(/film changed/);
});
