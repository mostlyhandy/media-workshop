import { Effect } from 'effect';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { io } from './errors';

type FailureClass<E> = new (failure: { message: string; cause?: unknown }) => E;

export const staging = <E>(prefix: string, ErrorClass: FailureClass<E>) =>
  Effect.acquireRelease(io(() => mkdtemp(prefix), ErrorClass), (path) =>
    Effect.promise(() => rm(path, { recursive: true, force: true })),
  );

export const openedFile = <E>(path: string, flags: string, ErrorClass: FailureClass<E>) =>
  Effect.acquireRelease(io(() => open(path, flags), ErrorClass), (file) =>
    Effect.promise(() => file.close()),
  );
