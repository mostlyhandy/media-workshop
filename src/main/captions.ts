import { Effect } from 'effect';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import { dirname, extname, join } from 'node:path';
import type { WorkspaceMediaAsset } from '$lib/types/workspaceComposition.types';
import type { CaptionFormat } from '$lib/subtitleStudio';
import { MediaProbeError, ValidationError, errno, io } from './errors';
import { fileInput, MediaProbe } from './media';
import { staging } from './resources';
import { runTool } from './tools';

export const extractCaptions = Effect.fn('Workshop.extractCaptions')(function* (
  asset: WorkspaceMediaAsset, index: number,
) {
  const current = yield* (yield* MediaProbe).read(asset.linkedPath);
  if (current.fingerprint !== asset.fingerprint || current.linkedPath !== asset.linkedPath)
    return yield* new ValidationError({ message: 'The video changed. Inspect it again.' });
  if (!current.subtitleSourceStreams.some((track) => track.index === index && track.supportedText))
    return yield* new ValidationError({ message: 'Select a text subtitle track.' });
  const { stdout } = yield* runTool('ffmpeg', [
    '-nostdin', '-v', 'error', '-xerror', ...fileInput(current.linkedPath),
    '-map', '0:' + index, '-c:s', 'srt', '-f', 'srt', 'pipe:1',
  ], { timeoutMs: 120_000 });
  return stdout;
});

// Removable volumes can reject hard links. Both paths must fail if another
// writer reaches the destination first. Copies acquire a new file identity.
export async function publishExclusive(source: string, destination: string) {
  try {
    await fs.link(source, destination);
    return 'linked';
  } catch (error) {
    if (!['ENOTSUP', 'EOPNOTSUPP', 'EPERM'].includes(errno(error) ?? '')) throw error;
    await fs.copyFile(source, destination, constants.COPYFILE_EXCL);
    return 'copied';
  }
}

export const exportCaptions = Effect.fn('Workshop.exportCaptions')(function* (
  destination: string, format: CaptionFormat, text: string,
) {
  if (extname(destination).toLowerCase() !== '.' + format)
    return yield* new ValidationError({ message: 'Choose a new filename ending in .' + format });
  yield* Effect.scoped(Effect.gen(function* () {
    const folder = yield* staging(join(dirname(destination), '.captions-'), MediaProbeError);
    const file = join(folder, 'output.' + format);
    yield* io(() => fs.writeFile(file, text, { flag: 'wx', mode: 0o600 }), MediaProbeError);
    yield* io(() => publishExclusive(file, destination), MediaProbeError).pipe(
      Effect.mapError((error) => errno(error.cause) === 'EEXIST'
        ? new ValidationError({ message: 'File already exists. Choose a different name to keep both copies.' })
        : error),
    );
  }));
});
