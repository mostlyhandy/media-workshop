import { Data, Effect } from 'effect'
import { errorMessage } from './contracts'

type Failure = { message: string; cause?: unknown }
export class SubtitleDbError extends Data.TaggedError('SubtitleDbError')<Failure> {}
export class OcrWorkerError extends Data.TaggedError('OcrWorkerError')<Failure & { transport?: boolean }> {}
export class MediaToolError extends Data.TaggedError('MediaToolError')<Failure> {}
export class SubtitleParseError extends Data.TaggedError('SubtitleParseError')<Failure> {}
export class ValidationError extends Data.TaggedError('ValidationError')<Failure> {}
export class IpcContractError extends Data.TaggedError('IpcContractError')<Failure> {}
export class TimeoutError extends Data.TaggedError('TimeoutError')<Failure> {}
export class CancelledError extends Data.TaggedError('CancelledError')<Failure> {}

export const failure = (cause: unknown): Failure => ({ cause, message: errorMessage(cause) })

// Wait for non-cancellable Node IO to finish before the enclosing scope closes.
export const io = <A, E>(run: () => Promise<A>, mapError: (cause: unknown) => E) =>
  Effect.uninterruptible(Effect.tryPromise({ try: run, catch: mapError }))

export const validation = <A>(run: () => A) =>
  Effect.try({ try: run, catch: (cause) => new ValidationError(failure(cause)) })
export function cancelled(signal: AbortSignal) {
  return Effect.callback<never, CancelledError>((resume) => {
    const abort = () => resume(Effect.fail(new CancelledError({ message: 'Cancelled' })))
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    return Effect.sync(() => signal.removeEventListener('abort', abort))
  })
}
