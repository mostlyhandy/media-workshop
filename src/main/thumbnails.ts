import { Context, Effect, Layer, Semaphore } from 'effect';
import { createHash } from 'node:crypto';
import { link, lstat, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { PreviewAudio } from '$lib/bridge';
import { appleFrame } from './apple';
import { fileInput, makePreviewVideo } from './media';
import { standardBuild } from './mediaProfile';
import { publishArtifact } from './storage';
import { localFile, runTool } from './tools';
import { ConflictError, MediaProbeError, errno, io } from './errors';
import { staging } from './resources';

const fileIo = <A>(operation: () => PromiseLike<A>) => io(operation, MediaProbeError);
const keyFor = (parts: ReadonlyArray<unknown>) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');

const makeThumbnails = Effect.fn('ThumbnailService.open')(function* () {
  const frames = yield* Semaphore.make(1);
  const proxies = yield* Semaphore.make(1);
  const cached = Effect.fn('ThumbnailService.cached')(function* <E, R>(
    folder: string, name: string, render: (path: string) => Effect.Effect<void, E, R>,
    owned = false,
  ) {
    const destination = join(folder, name);
    const present = yield* fileIo(() => lstat(destination)).pipe(
      Effect.catchTag('MediaProbeError', (error) => errno(error.cause) === 'ENOENT'
        ? Effect.succeed(null) : Effect.fail(error)),
    );
    if (present?.isFile()) return destination;
    if (present) return yield* new ConflictError({ message: `Unexpected item at ${destination}.` });
    return yield* Effect.scoped(Effect.gen(function* () {
      yield* fileIo(() => mkdir(folder, { recursive: true }));
      const work = yield* staging(join(folder, '.render-'), MediaProbeError);
      const temporary = join(work, name);
      yield* render(temporary);
      if (owned) yield* publishArtifact(work, folder, name);
      else yield* fileIo(() => link(temporary, destination));
      return destination;
    }));
  });

  const preview = Effect.fn('ThumbnailService.preview')(function* (
    folder: string, path: string, audio: PreviewAudio,
  ) {
    const source = yield* fileIo(() => localFile(path));
    const { size, mtimeMs } = yield* fileIo(() => stat(source));
    const key = keyFor([source, size, mtimeMs, audio]);
    // Chromium-only playback cannot rely on an AAC decoder. The authored
    // menu still uses the original, including its selected range and fades.
    if (audio === 'soundtrack') return yield* proxies.withPermit(cached(folder, `${key}.ogg`, (temporary) =>
      runTool('ffmpeg', ['-nostdin', '-v', 'error', '-n', ...fileInput(source), '-map', '0:a:0',
        '-map_metadata', '-1', '-ac', '2', '-c:a', 'libopus', '-b:a', '160k', temporary]).pipe(Effect.asVoid),
    ));
    return yield* proxies.withPermit(cached(folder, `${key}.webm`, (temporary) =>
      makePreviewVideo(source, temporary, audio),
    ));
  });

  const frame = Effect.fn('ThumbnailService.frame')(function* (
    folder: string, path: string, positionUs: number, owned = false,
  ) {
    const source = yield* fileIo(() => localFile(path));
    const { size, mtimeMs } = yield* fileIo(() => stat(source));
    const width = owned ? 320 : 960;
    const key = keyFor([source, mtimeMs, size, positionUs, width, ...(standardBuild ? ['apple'] : [])]);
    return yield* frames.withPermit(cached(folder, `${key}.jpg`, (temporary) => {
      const fallback = runTool('ffmpeg', [
        '-nostdin', '-v', 'error', '-n', '-ss', String(positionUs / 1_000_000), ...fileInput(source),
        '-map', '0:V:0', '-frames:v', '1', '-vf', `scale=${width}:-2`, '-threads', '1', temporary,
      ], { timeoutMs: 30_000 }).pipe(Effect.asVoid);
      if (!standardBuild) return fallback;
      // Unsupported containers can still be opened with an installed FFmpeg.
      return appleFrame(source, positionUs, width, temporary).pipe(
        Effect.catchTag('ToolExitError', () => fallback),
      );
    }, owned));
  });
  return { frame, preview };
});

export class ThumbnailService extends Context.Service<ThumbnailService, Effect.Success<ReturnType<typeof makeThumbnails>>>()('DiscComposer/ThumbnailService') {
  static readonly live = Layer.effect(this, makeThumbnails());
}
