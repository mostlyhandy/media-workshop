import { expect, it } from 'vitest';
import type { Job } from '$lib/bridge';
import { displayJob, discStatus, opticalJob } from './disc-status';

const job: Job = {
  id: 'burn-1',
  kind: 'burn',
  state: 'running',
  logs: [],
  progress: 0.5,
  created: '',
};

it('shows live work globally but only shows completion for a job started here', () => {
  expect(displayJob(job, undefined)).toBe(job);
  const done = { ...job, state: 'done' } as const;
  expect(displayJob(done, undefined)).toBeUndefined();
  expect(displayJob(done, 'other')).toBeUndefined();
  expect(displayJob(done, done.id)).toBe(done);
  expect(discStatus(done).title).toBe('DVD written and checked');
});

it('only confirms a disc after the burn or comparison actually succeeds', () => {
  for (const kind of ['burn', 'verify'] as const) {
    for (const state of ['failed', 'interrupted', 'cancelled'] as const) {
      const status = discStatus({ ...job, kind, state, progress: 1 });
      expect(status.title).toContain(state);
      expect(status.message).toContain('unconfirmed');
    }
    expect(discStatus({ ...job, kind, state: 'running', progress: 1 }).message).toContain(
      'leave the disc in place',
    );
  }
  for (const kind of ['author', 'verifyIso', 'proof', 'erase', 'eject'] as const) {
    expect(discStatus({ ...job, kind, state: 'done' }).message).not.toContain('eject it now');
  }
});

it('distinguishes drive jobs without measured progress from image and folder work', () => {
  for (const kind of ['burn', 'verify', 'erase', 'eject'] as const) expect(opticalJob(kind)).toBe(true);
  expect(opticalJob('author')).toBe(false);
  expect(opticalJob('verifyIso')).toBe(false);
});

it('distinguishes project preparation, writing and verification and explains a changed disc', () => {
  expect(discStatus(job).title).toBe('Preparing your DVD');
  expect(discStatus({ ...job, progress: 0.8 }).title).toBe('Writing and checking DVD');
  expect(discStatus({ ...job, progress: 0.9 }).title).toBe('Checking the DVD');
  const error = 'The drive or disc changed. Check the blank DVD and start again.';
  expect(discStatus({ ...job, state: 'failed', error }).message).toContain(error);
});
