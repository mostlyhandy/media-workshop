import { getSystemErrorName } from 'node:util';
import koffi from 'koffi';

export function publishDirectory(source: string, destination: string, signal?: AbortSignal): void {
  signal?.throwIfAborted();
  publishExclusive(source, destination, 'DVD folder');
}

/** Publish a complete staged file or directory. Never replace an existing destination. */
export function publishExclusive(source: string, destination: string, item: string): void {
  // Node's fs.rename can replace an existing empty directory on POSIX.
  if (process.platform === 'win32') {
    const move = koffi.load('kernel32.dll').func('__stdcall', 'MoveFileW', 'int', ['str16', 'str16']);
    if (!move(source, destination))
      throw new Error('Could not publish ' + item + '. Choose a new, writable destination.');
    return;
  }

  let result: number;
  if (process.platform === 'darwin') {
    const rename = koffi.load('/usr/lib/libSystem.B.dylib')
      .func('int renamex_np(const char *, const char *, unsigned int)');
    result = rename(source, destination, 4); // RENAME_EXCL
  } else if (process.platform === 'linux') {
    const rename = koffi.load(null)
      .func('int renameat2(int, const char *, int, const char *, unsigned int)');
    result = rename(-100, source, -100, destination, 1); // AT_FDCWD, RENAME_NOREPLACE
  } else {
    throw new Error('Exclusive publication is unavailable on this platform.');
  }
  if (result !== 0) {
    const reason = getSystemErrorName(-koffi.errno());
    throw new Error(`Could not publish ${item} (${reason}). Choose a new, writable destination.`);
  }
}
