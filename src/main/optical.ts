import { Effect } from 'effect';
import { stat } from 'node:fs/promises';
import { BurnError, attempt, io } from './errors';
import type { BurnMethod } from '$lib/bridge';
import { dvdMedia, type BlankDvd } from '$lib/dvd-media';
import { resolveTool, runTool } from './tools';

export function burnCommand(adapter: 'hdiutil' | 'drutil' | 'cdrecord', device: string, iso: string): string[] {
  if (adapter === 'drutil') {
    if (!/^[1-9]\d*$/.test(device)) throw new Error('Invalid drutil drive index.');
    return ['-drive', device, 'burn', '-verify', iso];
  }
  if (adapter === 'hdiutil') {
    if (!/^\/dev\/disk\d+$/.test(device)) throw new Error('Invalid optical device.');
    return ['burn', '-device', device, '-noeject', '-verifyburn', iso];
  }
  if (!/^\d+,\d+,\d+$/.test(device)) throw new Error('Invalid cdrecord device address.');
  return [`dev=${device}`, 'gracetime=0', '-v', '-dao', '-data', 'driveropts=burnfree', iso];
}

export function cdrecordTarget(scan: string): string {
  const devices = new Set([...scan.matchAll(/^\s*(\d+,\d+,\d+)\s+\d+\)\s+'[^\n]+\b(?:CD|DVD|BD)[-\w]*\s*$/gmi)]
    .map((match) => match[1]));
  const [target] = devices;
  if (devices.size !== 1 || !target) throw new Error('The fallback requires exactly one optical drive in the cdrecord scan.');
  return target;
}

export const blankDvd = Effect.fn('BurnService.blankDvd')(function* (status: string) {
  const media = dvdMedia(status);
  if (!media.ready) return yield* new BurnError({ message: media.message });
  return media.target;
});

export const burnImage = Effect.fn('BurnService.burn')(function* <E, R>(
  path: string, device: string, signal: AbortSignal | undefined, onLog: (line: string) => void,
  verify: (path: string, device: string, signal: AbortSignal | undefined, log: (line: string) => void) => Effect.Effect<void, E, R>,
  method: BurnMethod = 'auto',
  expected?: BlankDvd,
) {
  const options = { signal, onLog };
  const size = (yield* io(() => stat(path), BurnError)).size;
  if (!size || size % 2048)
    return yield* new BurnError({ message: 'Choose a complete DVD image in 2048-byte sectors.' });
  const recheck = Effect.gen(function* () {
    const args = method === 'drutil' ? ['-drive', '1', 'status'] : ['status'];
    const { stdout } = yield* runTool('drutil', args, { signal, timeoutMs: 15_000 });
    const current = yield* blankDvd(stdout);
    if (current.device !== device || (expected && (current.drive !== expected.drive ||
        current.media !== expected.media || current.mediaId !== expected.mediaId || current.bytes !== expected.bytes)))
      return yield* new BurnError({ message: 'The drive or disc changed. Check the blank DVD and start again.' });
    if (size > current.bytes)
      return yield* new BurnError({ message: 'The DVD image is too large. Use a larger blank DVD or shorten your films.' });
  });
  if (method === 'drutil') {
    yield* recheck;
    yield* runTool('drutil', burnCommand('drutil', '1', path), options);
    return;
  }
  if (method === 'auto') {
    const command = yield* attempt(() => burnCommand('hdiutil', device, path), BurnError);
    yield* recheck;
    const canFallback = yield* runTool('hdiutil', command, options).pipe(
      Effect.as(false),
      Effect.catchTag('ToolExitError', (error) => Effect.gen(function* () {
        // Only Apple's explicit pre-write rejection permits a second burn attempt.
        if (!/^hdiutil: burn: no CD\/DVD drives present\.?$/i.test(error.stderr.trim()) ||
            !(yield* Effect.promise(() => resolveTool('cdrecord')))) return yield* error;
        return true;
      })),
    );
    if (!canFallback) return;
  }
  const { stdout } = yield* runTool('cdrecord', ['-scanbus'], options);
  const target = yield* attempt(() => cdrecordTarget(stdout), BurnError);
  yield* recheck;
  onLog(`Writing DVD with cdrecord on ${target}.`);
  yield* runTool('cdrecord', burnCommand('cdrecord', target, path), options);
  yield* verify(path, device, signal, onLog);
});
