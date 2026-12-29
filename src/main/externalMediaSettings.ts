import { join } from 'node:path';
import { Effect, Schema } from 'effect';
import type { MediaToolsAction, MediaToolsPair, MediaToolsStatus } from '$lib/bridge';
import { atomicJson, readJson } from './storage';
import { io, ValidationError } from './errors';
import {
  checkExternalMedia, currentMediaTools, selectedMediaTool, startExternalMedia, type PinnedPair, type Probe,
} from './externalMedia';

const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const selection = Schema.Union([Schema.Literal('built-in'), Schema.Struct({
  ffmpeg: Schema.String, ffprobe: Schema.String,
  version: Schema.String.check(Schema.isPattern(/^n?\d+\.\d+[\w.+-]{0,64}$/)),
  hashes: Schema.Struct({ ffmpeg: digest, ffprobe: digest }),
})]);

interface Dialogs {
  pick(): Promise<string | undefined>;
  consent(paths: Pick<MediaToolsPair, 'ffmpeg' | 'ffprobe'>): Promise<boolean>;
}

function summary(pair: PinnedPair | null): MediaToolsPair | null {
  return pair && { ffmpeg: pair.ffmpeg, ffprobe: pair.ffprobe, version: pair.version };
}

export const openExternalMedia = Effect.fn('MediaTools.open')(function* (root: string, dialogs: Dialogs, probe: Probe) {
  const file = join(root, 'external-media.json');
  const saved = yield* readJson(file, selection).pipe(Effect.catch(() => Effect.succeed('invalid' as const)));
  yield* io(() => startExternalMedia(saved === 'built-in' ? null : saved), ValidationError);
  let next: MediaToolsPair | null | undefined;
  let checking: AbortController | undefined;

  const status = (): MediaToolsStatus => {
    const { current, blocked } = currentMediaTools();
    return { current: summary(current), blocked, next };
  };

  return Effect.fn('MediaTools.configure')(function* (action: MediaToolsAction) {
    if (action === 'cancel') {
      checking?.abort();
      return status();
    }
    if (action === 'status') {
      // Re-check the running pair when opening settings, even after a job failed.
      yield* Effect.promise(() => selectedMediaTool('ffmpeg').catch(() => undefined));
      return status();
    }
    if (checking) return yield* new ValidationError({ message: 'Finish checking media tools first.' });
    const controller = new AbortController();
    checking = controller;
    return yield* Effect.gen(function* () {
      let choice: PinnedPair | null = null;
      if (action === 'choose') {
        const result = yield* io(async () => {
          const path = await dialogs.pick();
          if (!path || controller.signal.aborted) return null;
          return checkExternalMedia(path, dialogs.consent, probe, controller.signal);
        }, ValidationError).pipe(Effect.catch(error => controller.signal.aborted ? Effect.succeed(null) : Effect.fail(error)));
        if (!result || controller.signal.aborted) return status();
        choice = result;
      }
      yield* atomicJson(file, choice ?? 'built-in');
      const { current, blocked } = currentMediaTools();
      const unchanged = !blocked && current?.ffmpeg === choice?.ffmpeg && current?.ffprobe === choice?.ffprobe
        && current?.hashes.ffmpeg === choice?.hashes.ffmpeg && current?.hashes.ffprobe === choice?.hashes.ffprobe;
      next = unchanged ? undefined : summary(choice);
      return status();
    }).pipe(Effect.ensuring(Effect.sync(() => { checking = undefined; })));
  });
});
