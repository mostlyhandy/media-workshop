import { Cause, Context, Effect, Exit, FiberMap, Layer, Option, Schema, Semaphore } from 'effect';
import { join } from 'node:path';
import type { Job, JobKind } from '$lib/bridge';
import { newId } from '$lib/project';
import { JobSchema } from '$lib/schemas';
import { atomicJson, readJson } from './storage';
import { CancelledError, ConflictError, failure } from './errors';

type Report = (progress: number, line: string) => void;

const makeJobs = Effect.fn('Jobs.open')(function* (file: string) {
  const admission = yield* Semaphore.make(1);
  const writes = yield* Semaphore.make(1);
  const stored = yield* readJson(file, Schema.Array(JobSchema));
  let jobs: Job[] = (stored ?? []).map((job) => job.state === 'running'
    ? { ...job, state: 'interrupted', error: 'Media Workshop closed before this job finished.' }
    : job);
  let busy = false;
  let dirty = false;
  const list = () => structuredClone(jobs);
  const persist = writes.withPermit(Effect.gen(function* () {
    dirty = false;
    yield* atomicJson(file, list()).pipe(Effect.onError(() => Effect.sync(() => { dirty = true; })));
  }).pipe(Effect.uninterruptible));
  yield* persist;
  yield* Effect.addFinalizer(() => dirty ? persist.pipe(Effect.orDie) : Effect.void);
  const active = yield* FiberMap.make<string, void, never>();

  yield* Effect.forever(Effect.gen(function* () {
    yield* Effect.sleep(700);
    if (dirty) yield* persist.pipe(Effect.catchTag('ProjectStoreError', (error) =>
      Effect.sync(() => {
        process.stderr.write(`Could not save job progress: ${error.message}\n`);
      }),
    ));
  })).pipe(Effect.forkScoped);

  const start = Effect.fn('Jobs.start')(function* <E, R>(
    kind: JobKind, execute: (report: Report, published: (path: string) => void) => Effect.Effect<string | number[] | void, E, R>, proofKey?: string,
  ) {
    return yield* admission.withPermit(Effect.uninterruptible(Effect.gen(function* () {
      if (busy) return yield* new ConflictError({ message: 'Wait for the current media job or cancel it first.' });
      const job: Job = {
        id: newId(), kind, state: 'running', progress: 0, logs: [], created: new Date().toISOString(), proofKey,
      };
      busy = true;
      const previous = jobs;
      jobs = [job, ...jobs].slice(0, 100);
      yield* persist.pipe(Effect.onError(() => Effect.sync(() => {
        busy = false;
        jobs = previous;
      })));
      const report: Report = (progress, line) => {
        job.progress = Math.max(progress, job.progress);
        job.logs = [...job.logs.slice(-199), line];
        dirty = true;
      };
      // Cancellation can arrive during staging cleanup after an exclusive
      // publication. Keep the verified output visible in that case.
      let committed: string | undefined;
      const settle = Effect.fn('Jobs.complete')(function* (exit: Exit.Exit<string | number[] | void, E>) {
        if (Exit.isSuccess(exit) || committed) {
          if (Exit.isSuccess(exit) && Array.isArray(exit.value)) job.suggestions = exit.value;
          else job.output = Exit.isSuccess(exit) && typeof exit.value === 'string' ? exit.value : committed;
          job.state = 'done';
          job.progress = 1;
        } else {
          const error = Option.getOrUndefined(Exit.findErrorOption(exit));
          if (Cause.hasInterruptsOnly(exit.cause) || error instanceof CancelledError) {
            job.state = 'cancelled';
            job.error = 'Job cancelled.';
          } else {
            job.state = 'failed';
            job.error = error === undefined ? Cause.pretty(exit.cause) : failure(error).message;
          }
        }
        yield* persist.pipe(Effect.catchTag('ProjectStoreError', (error) => Effect.sync(() => {
          process.stderr.write(`Could not save the job result: ${error.message}\n`);
          job.logs = [...job.logs.slice(-199), `Could not save job history: ${error.message}`];
        })));
      });
      const work = Effect.uninterruptibleMask((restore) =>
        Effect.exit(restore(Effect.suspend(() => execute(report, (path) => { committed = path; })))).pipe(
          Effect.flatMap(settle),
          Effect.ensuring(Effect.sync(() => { busy = false; })),
        ),
      );
      yield* FiberMap.run(active, job.id, work, { propagateInterruption: false });
      return structuredClone(job);
    })));
  });

  return {
    list,
    activity: (): Job | null => {
      const job = jobs[0];
      return job ? { ...job, logs: job.logs.slice(-1) } : null;
    },
    start,
    busy: () => busy,
    cancel: (id: string) => admission.withPermit(FiberMap.remove(active, id)),
    whenIdle: <A, E, R>(program: Effect.Effect<A, E, R>) => admission.withPermit(
      Effect.gen(function* () {
        if (busy) return yield* new ConflictError({ message: 'Wait for the active job to finish.' });
        return yield* program;
      }),
    ),
  };
});

export class Jobs extends Context.Service<Jobs, Effect.Success<ReturnType<typeof makeJobs>>>()('DiscComposer/Jobs') {
  static live(root: string) {
    return Layer.effect(this, makeJobs(join(root, 'jobs.json')));
  }
}
