import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { localFile, resolveTool, runTool, withCancellation } from './tools';
import { Effect } from 'effect';
import { IsoBuildError, io } from './errors';
import { openedFile } from './resources';

const isoIo = <A>(operation: () => PromiseLike<A>) => io(operation, IsoBuildError);
const invalid = (message: string) => new IsoBuildError({ message });

export const verifyIso = Effect.fn('DvdAuthoringService.verifyIso')(function* (input: string, signal: AbortSignal | undefined, report: (progress: number, line: string) => void) {
  if (!/\.iso$/i.test(input)) return yield* invalid('Choose an authored .iso image.');
  return yield* withCancellation(Effect.scoped(Effect.gen(function* () {
    const path = yield* isoIo(() => localFile(input));
    const file = yield* openedFile(path, 'r', IsoBuildError);
    const before = yield* isoIo(() => file.stat());
    if (!before.size || before.size % 2048) return yield* invalid('Expected a nonempty DVD image in 2048-byte sectors.');
    const sevenZip = (yield* isoIo(() => resolveTool('7zz')))
      ? '7zz'
      : (yield* isoIo(() => resolveTool('7z')))
        ? '7z'
        : null;
    const useBsdtar = !sevenZip && process.platform === 'darwin' && !!(yield* isoIo(() => resolveTool('tar')));
    const tool = sevenZip ?? (useBsdtar ? 'tar' : '7z');
    report(0, 'Reading the DVD image directory');
    const files = new Map<string, number>();
    let format: 'Iso' | 'Udf' | undefined;
    if (useBsdtar) {
      const { stdout } = yield* runTool('tar', ['-tvf', path], { signal });
      for (const rawLine of stdout.replaceAll('\r\n', '\n').split('\n')) {
        const match = /^-\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\S+\s+\S+\s+(.+)$/.exec(rawLine.trim());
        if (!match) continue;
        const size = Number(match[1]);
        const name = match[2]!.replaceAll('\\', '/').replace(/^\.\//, '');
        if (name && Number.isSafeInteger(size) && size <= before.size) files.set(name, size);
      }
      if (!files.size) return yield* invalid('Expected an ISO9660 or UDF filesystem.');
      const probe = Buffer.alloc(Math.min(before.size, 65_536));
      yield* isoIo(() => file.read(probe, 0, probe.length, 0));
      format = probe.includes('NSR02') || probe.includes('NSR03') || probe.includes('BEA01') ? 'Udf' : 'Iso';
    } else {
      const { stdout } = yield* runTool(tool, ['l', '-slt', '--', path], { signal });
      const [header = '', entries] = stdout.replaceAll('\r\n', '\n').split('\n----------\n');
      const parsed = header.match(/^Type = (Iso|Udf)$/m)?.[1];
      if ((parsed !== 'Iso' && parsed !== 'Udf') || !entries) return yield* invalid('Expected an ISO9660 or UDF filesystem.');
      format = parsed;
      for (const entry of entries.trim().split('\n\n')) {
        const name = entry.match(/^Path = (.+)$/m)?.[1]?.replaceAll('\\', '/');
        const size = Number(entry.match(/^Size = (\d+)$/m)?.[1]);
        if (name && Number.isSafeInteger(size) && size <= before.size && /^Folder = -$/m.test(entry)) files.set(name, size);
      }
    }
    if (!files.get('VIDEO_TS/VIDEO_TS.IFO')) return yield* invalid('Missing or empty VIDEO_TS/VIDEO_TS.IFO.');
    const sets = new Set<string>();
    for (const name of files.keys()) {
      const number = name.match(/^VIDEO_TS\/VTS_(\d{2})_\d\.(?:IFO|VOB)$/)?.[1];
      if (number) sets.add(number);
    }
    if (!sets.size || [...sets].some((id) => id === '00' ||
      !files.get(`VIDEO_TS/VTS_${id}_0.IFO`) || !files.get(`VIDEO_TS/VTS_${id}_1.VOB`)))
      return yield* invalid('Expected a nonempty IFO and title VOB for each DVD title set.');
    const headers: Array<readonly [string, string]> = [['VIDEO_TS/VIDEO_TS.IFO', 'DVDVIDEO-VMG'],
      ...[...sets].map((id) => [`VIDEO_TS/VTS_${id}_0.IFO`, 'DVDVIDEO-VTS'] as const)];
    for (const [name, signature] of headers) {
      const header = useBsdtar
        ? yield* runTool('tar', ['-xOf', path, name], { signal, stdoutPrefix: signature.length })
        : yield* runTool(tool, ['x', '-so', `-t${format}`, '--', path, name], {
            signal, stdoutPrefix: signature.length,
          });
      if (header.stdout !== signature) return yield* invalid(`Invalid DVD navigation header in ${name}.`);
    }
    report(0.1, `Found ${sets.size} DVD title set(s) on ${format === 'Iso' ? 'ISO9660' : 'UDF'}.`);
    if (useBsdtar) {
      const vobs = [...files.keys()].filter((name) => name.startsWith('VIDEO_TS/'));
      yield* runTool('tar', ['-xOf', path, ...vobs], { signal, stdoutPrefix: 0 });
    } else {
      yield* runTool(tool, ['t', `-t${format}`, '--', path, 'VIDEO_TS/*'], { signal });
    }
    const hash = createHash('sha256');
    let bytes = 0;
    let lastPercent = 0;
    const buffer = Buffer.alloc(262_144);
    while (true) {
      const { bytesRead } = yield* isoIo(() => file.read(buffer, 0, buffer.length, bytes));
      if (!bytesRead) break;
      hash.update(buffer.subarray(0, bytesRead));
      bytes += bytesRead;
      const percent = Math.floor(bytes * 100 / before.size);
      if (percent >= lastPercent + 10) {
        report(0.2 + 0.8 * bytes / before.size, `Hashed ${percent}% of the image.`);
        lastPercent = percent;
      }
    }
    const after = yield* isoIo(() => stat(path));
    if (bytes !== before.size || after.dev !== before.dev || after.ino !== before.ino ||
        after.size !== bytes || after.ctimeMs !== before.ctimeMs)
      return yield* invalid('The image changed during verification.');
    report(1, `${bytes} bytes · SHA-256 ${hash.digest('hex')}`);
    return path;
  })), signal);
});
