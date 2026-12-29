import { expect, it } from 'vitest';
import type { Job } from '$lib/bridge';
import { createProject } from '$lib/project';
import { clip, film } from '$lib/test/compositionFixture';
import { authoringPhase, encodingProgress } from './disc-progress';

const project = createProject();
project.composition = { mediaAssets: [], films: [film('second', [clip('two', 'b')], { discOrder: 1 }), film('first', [clip('one', 'a')])] };
const stats = (s: number, speed = 1) => 'frame= 123 fps= 25 time=00:00:' + s + '.00 bitrate=4000.0kbits/s speed= ' + speed + 'x';
const job: Job = {
  id: 'test', kind: 'proof', state: 'running', created: '', progress: 0.05,
  logs: ['Encoding first', stats(16), stats(18), stats(20)],
};

it('reports the current film in disc order using stable FFmpeg samples', () => {
  expect(encodingProgress(job, project)).toEqual({
    title: 'Encoding first', fraction: 0.2, eta: 'About 1 min left for this film',
  });
  expect(encodingProgress({ ...job, kind: 'burn', progress: 0.75 * 0.375 }, project)?.title).toBe('Encoding second');
});

it('withholds estimates on changing speeds, pass boundaries, stalls, and two-pass encodes', () => {
  for (const logs of [
    [stats(10)], [stats(1), stats(3), stats(5)], [stats(20), stats(22), stats(25, 3)],
    [stats(20), stats(22), stats(22)], [stats(20), stats(22), stats(10)], [stats(20), 'rendering'],
  ]) expect(encodingProgress({ ...job, logs }, project)?.eta).toBeUndefined();
  expect(encodingProgress(job, { ...project, settings: { ...project.settings, twoPass: true } })?.eta).toBeUndefined();
});

it('never converts optical or authoring milestones to an encoding ETA', () => {
  expect(encodingProgress({ ...job, state: 'done' }, project)).toBeUndefined();
  expect(encodingProgress({ ...job, kind: 'verify' }, project)).toBeUndefined();
  expect(encodingProgress({ ...job, kind: 'burn', progress: 0.8 }, project)).toBeUndefined();
  expect(encodingProgress({ ...job, progress: 0.75 }, project)).toBeUndefined();
  expect(authoringPhase({ ...job, progress: 0.9 })).toBe('Decoding the DVD menu');
});
