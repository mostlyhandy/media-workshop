import { join } from 'node:path';
import { Effect, Schema } from 'effect';
import type { MediaToolsAction, MediaToolsPair, MediaToolsStatus } from '$lib/bridge';
import { atomicJson, readJson } from './storage';
import { io, ValidationError } from './errors';
import {
  checkExternalMedia, currentMediaTools, discoverMedia, type Paths, selectedMediaTool, startExternalMedia, type PinnedPair, type Probe,
} from './externalMedia';

const digest = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/));
const selection = Schema.Union([Schema.Literal('built-in'), Schema.Struct({
  ffmpeg: Schema.String, ffprobe: Schema.String,
  version: Schema.String.check(Schema.isPattern(/^n?\d+\.\d+[\w.+-]{0,64}$/)),
  dvd: Schema.optional(Schema.Struct({ dvdauthor: Schema.String, spuunmux: Schema.String })),
  dvdReader: Schema.optional(Schema.Boolean),
  hashes: Schema.Struct({ ffmpeg: digest, ffprobe: digest,
    dvdauthor: Schema.optional(digest), spuunmux: Schema.optional(digest) }),
})]);

interface Dialogs {
  pick(name: 'ffmpeg' | 'dvdauthor'): Promise<string | undefined>;
  consent(paths: Paths): Promise<boolean>;
}

function summary(pair: PinnedPair | null): MediaToolsPair | null {
  return pair && { ffmpeg: pair.ffmpeg, ffprobe: pair.ffprobe, version: pair.version, dvd: pair.dvd, dvdReader: pair.dvdReader };
}

export const openExternalMedia = Effect.fn('MediaTools.open')(function* (root: string, dialogs: Dialogs, probe: Probe, external = false) {
  const file = join(root, external ? 'local-media-tools.json' : 'external-media.json');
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
    if (!external && (action === 'detect' || action === 'chooseDvd'))
      return yield* new ValidationError({ message: 'Only the external edition supports local DVD tools.' });
    if (checking) return yield* new ValidationError({ message: 'Finish checking media tools first.' });
    const controller = new AbortController();
    checking = controller;
    return yield* Effect.gen(function* () {
      let choice: PinnedPair | null = null;
      if (action !== 'reset') {
        const result = yield* io(async () => {
          const detected = action === 'detect' ? await discoverMedia() : undefined;
          const path = detected ? detected.file : await dialogs.pick('ffmpeg');
          if (!path || controller.signal.aborted) return null;
          const dvd = action === 'chooseDvd' ? await dialogs.pick('dvdauthor') : detected?.dvd;
          if ((action === 'chooseDvd' && !dvd) || controller.signal.aborted) return null;
          return checkExternalMedia(path, dialogs.consent, probe, controller.signal, external ? { dvd } : undefined);
        }, ValidationError).pipe(Effect.catch(error => controller.signal.aborted ? Effect.succeed(null) : Effect.fail(error)));
        if (!result || controller.signal.aborted) return status();
        choice = result;
      }
      yield* atomicJson(file, choice ?? 'built-in');
      const { current, blocked } = currentMediaTools();
      const unchanged = !blocked && current?.dvdReader === choice?.dvdReader
        && current?.ffmpeg === choice?.ffmpeg && current?.ffprobe === choice?.ffprobe
        && current?.hashes.ffmpeg === choice?.hashes.ffmpeg && current?.hashes.ffprobe === choice?.hashes.ffprobe
        && current?.dvd?.dvdauthor === choice?.dvd?.dvdauthor && current?.dvd?.spuunmux === choice?.dvd?.spuunmux
        && current?.hashes.dvdauthor === choice?.hashes.dvdauthor && current?.hashes.spuunmux === choice?.hashes.spuunmux;
      next = unchanged ? undefined : summary(choice);
      return status();
    }).pipe(Effect.ensuring(Effect.sync(() => { checking = undefined; })));
  });
});
