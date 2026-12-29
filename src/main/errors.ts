import { Data, Effect } from 'effect';

type Failure = { readonly message: string; readonly cause?: unknown };

export class ProjectStoreError extends Data.TaggedError('ProjectStoreError')<Failure> {}
export class MediaProbeError extends Data.TaggedError('MediaProbeError')<Failure> {}
export class AuthoringError extends Data.TaggedError('AuthoringError')<Failure> {}
export class IsoBuildError extends Data.TaggedError('IsoBuildError')<Failure> {}
export class BurnError extends Data.TaggedError('BurnError')<Failure> {}
export class ValidationError extends Data.TaggedError('ValidationError')<Failure> {}
export class IpcContractError extends Data.TaggedError('IpcContractError')<Failure> {}
export class ConflictError extends Data.TaggedError('ConflictError')<Failure> {}
export class TimeoutError extends Data.TaggedError('TimeoutError')<Failure> {}
export class CancelledError extends Data.TaggedError('CancelledError')<Failure> {}
export class ToolError extends Data.TaggedError('ToolError')<Failure> {}

export const failure = (cause: unknown): Failure => ({
  message: cause instanceof Error ? cause.message : String(cause),
  cause,
});

export const errno = (cause: unknown): string | undefined =>
  typeof cause === 'object' && cause !== null && 'code' in cause && typeof cause.code === 'string'
    ? cause.code
    : undefined;

// Wait for non-cancellable Node operations before their scope releases resources.
export const io = <A, E>(operation: () => PromiseLike<A>, ErrorClass: new (failure: Failure) => E) =>
  Effect.tryPromise({ try: operation, catch: (cause) => new ErrorClass(failure(cause)) }).pipe(
    Effect.uninterruptible,
  );

export const attempt = <A, E>(operation: () => A, ErrorClass: new (failure: Failure) => E) =>
  Effect.try({ try: operation, catch: (cause) => new ErrorClass(failure(cause)) });
