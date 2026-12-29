import { Effect, Schema } from 'effect';
import { decodeJson } from './contracts';
import { MediaProbeError, failure } from './errors';
import { runTool } from './tools';

const positive = Schema.Int.check(Schema.isGreaterThan(0));
const dimensions = { width: positive, height: positive };
const inspection = Schema.Struct({
  ...dimensions,
  durationUs: positive,
  frameRate: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
});
const thumbnail = Schema.Struct({
  ...dimensions,
  actualUs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});

// The caller supplies a canonical local file. AVFoundation reports display
// dimensions and duration, while ffprobe still owns demuxer stream indexes.
export const appleInspect = Effect.fn('AppleMedia.inspect')(function* (source: string, signal?: AbortSignal) {
  const { stdout } = yield* runTool('workshop-apple', ['inspect', source], { signal, timeoutMs: 30_000 });
  return yield* decodeJson(inspection, stdout).pipe(
    Effect.mapError((cause) => new MediaProbeError(failure(cause))),
  );
});

export const appleFrame = Effect.fn('AppleMedia.frame')(function* (
  source: string, positionUs: number, width: number, destination: string,
) {
  const { stdout } = yield* runTool('workshop-apple',
    ['frame', source, String(positionUs), String(width), destination], { timeoutMs: 30_000 });
  const frame = yield* decodeJson(thumbnail, stdout).pipe(
    Effect.mapError((cause) => new MediaProbeError(failure(cause))),
  );
  if (frame.width !== width) return yield* new MediaProbeError({ message: 'Unexpected Apple thumbnail width.' });
});
