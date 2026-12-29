import { createHash, randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { link, lstat, open, readdir, unlink, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { validTitleExtent } from './dvdNavigationPacks';
import { bridge, sectorSize } from './dvdImageBridge';

interface Source {
  name: string;
  path: string;
  info: Stats;
  size: number;
  sector: number;
}

async function readFully(file: FileHandle, bytes: Buffer, position: number) {
  for (let offset = 0; offset < bytes.length;) {
    const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, position + offset);
    if (!bytesRead) throw new Error('DVD file was truncated during imaging.');
    offset += bytesRead;
  }
}

function unchanged(source: Source, current: Stats) {
  const { dev, ino, size, ctimeMs } = source.info;
  if (!current.isFile() || current.dev !== dev || current.ino !== ino ||
      current.size !== size || current.ctimeMs !== ctimeMs)
    throw new Error(`DVD file changed during imaging: ${source.name}.`);
}

async function readSource<T>(source: Source, operation: (file: FileHandle) => Promise<T>) {
  const file = await open(source.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    unchanged(source, await file.stat());
    const result = await operation(file);
    unchanged(source, await file.stat());
    return result;
  } finally {
    await file.close();
  }
}

// TT_SRPT has one entry per title. Multiple titles may share a title set and its start sector.
async function titleSets(file: FileHandle, header: Buffer, size: number) {
  const count = header.readUInt16BE(0x3e);
  const table = Buffer.alloc(sectorSize);
  const offset = header.readUInt32BE(0xc4) * sectorSize;
  if (!count || count > 99 || !offset || offset >= size) throw new Error('Invalid DVD title table pointer.');
  await readFully(file, table, offset);
  const titles = table.readUInt16BE(0);
  if (!titles || titles > 99 || table.readUInt32BE(4) !== 7 + titles * 12)
    throw new Error('Invalid DVD title table length.');
  const starts = new Map<number, number>();
  for (let i = 0; i < titles; i++) {
    const entry = 8 + i * 12;
    const id = table[entry + 6]!;
    const start = table.readUInt32BE(entry + 8);
    if (!id || id > count || (starts.has(id) && starts.get(id) !== start))
      throw new Error('Invalid DVD title set pointer.');
    starts.set(id, start);
  }
  if (starts.size !== count) throw new Error('Missing DVD title set pointer.');
  return starts;
}

async function layout(folder: string, signal?: AbortSignal) {
  const video = join(folder, 'VIDEO_TS');
  if (!(await lstat(folder)).isDirectory() || !(await lstat(video)).isDirectory())
    throw new Error('Expected a DVD folder with a VIDEO_TS directory.');
  for (const name of await readdir(folder)) {
    if (name === 'VIDEO_TS') continue;
    const path = join(folder, name);
    if (name !== 'AUDIO_TS' || !(await lstat(path)).isDirectory() || (await readdir(path)).length)
      throw new Error(`Unexpected DVD content in ${name}. Only VIDEO_TS and empty AUDIO_TS are supported.`);
  }

  const remaining = new Set(await readdir(video));
  const files: Source[] = [];
  let next = 0;
  async function place(name: string, sector = next) {
    signal?.throwIfAborted();
    if (!remaining.delete(name)) throw new Error(`Missing DVD file ${name}.`);
    const path = join(video, name);
    const info = await lstat(path);
    const { size } = info;
    // DVD-Video uses one short allocation descriptor per file (UDF 1.02 §6.9).
    if (!info.isFile() || !size || size % sectorSize || size >= 2 ** 30)
      throw new Error(`Invalid DVD file or sector size: ${name}.`);
    const source = { name, path, size, info, sector };
    files.push(source);
    next = sector + size / sectorSize;
    return source;
  }

  let starts = new Map<number, number>();
  for (let id = 0; id <= starts.size; id++) {
    const base = next;
    if (id && starts.get(id) !== base) throw new Error(`Incorrect DVD title set ${id} offset.`);
    const prefix = id ? `VTS_${String(id).padStart(2, '0')}_` : 'VIDEO_TS';
    const stem = id ? prefix + '0' : prefix;
    const ifo = await place(stem + '.IFO');
    const header = Buffer.alloc(sectorSize);
    const sectors = ifo.size / sectorSize;
    await readSource(ifo, async file => {
      await readFully(file, header, 0);
      if (header.toString('latin1', 0, 12) !== (id ? 'DVDVIDEO-VTS' : 'DVDVIDEO-VMG') ||
          header.readUInt32BE(0x1c) + 1 !== sectors)
        throw new Error(`Invalid DVD navigation header in ${ifo.name}.`);
      if (!id) starts = await titleSets(file, header, ifo.size);
    });

    // Menu pointers can name the following title even when there is no menu VOB.
    const menu = stem + '.VOB';
    const menuStart = header.readUInt32BE(0xc0);
    if ((menuStart || remaining.has(menu)) && menuStart !== sectors)
      throw new Error(`Invalid menu offset in ${ifo.name}.`);
    if (remaining.has(menu)) await place(menu);
    if (id) {
      if (base + header.readUInt32BE(0xc4) !== next) throw new Error(`Invalid title offset in ${ifo.name}.`);
      for (let part = 1; part <= 9; part++) {
        const name = prefix + part + '.VOB';
        if (part > 1 && !remaining.has(name)) break;
        await place(name);
      }
    }
    // The inclusive last sector covers the backup. dvdauthor reserves space
    // before it for small sets, notably a 32-sector VMG with no menu.
    const length = header.readUInt32BE(0x0c) + 1;
    const used = next - base + sectors;
    if (id ? !validTitleExtent(length, sectors, used - 2 * sectors)
      : length !== used && length !== Math.max(used, 32))
      throw new Error(`Invalid DVD sector count in ${ifo.name}.`);
    const backup = await place(stem + '.BUP', base + length - sectors);
    if (backup.size !== ifo.size) throw new Error(`Invalid backup size for ${ifo.name}.`);
  }
  if (remaining.size) throw new Error(`Unexpected DVD file: ${remaining.values().next().value}.`);
  return files;
}

async function copyFiles(output: FileHandle, files: Source[], signal?: AbortSignal) {
  const buffer = Buffer.alloc(512 * 1024);
  let next = 0;
  let ifoHash: string | undefined;
  for (const source of files) {
    signal?.throwIfAborted();
    if (next < source.sector) await output.writeFile(Buffer.alloc((source.sector - next) * sectorSize));
    const vob = source.name.endsWith('.VOB');
    const hash = vob ? undefined : createHash('sha256');
    await readSource(source, async file => {
      for (let position = 0; position < source.size; position += buffer.length) {
        signal?.throwIfAborted();
        const bytes = buffer.subarray(0, source.size - position);
        await readFully(file, bytes, position);
        if (vob) {
          for (let i = 0; i < bytes.length; i += sectorSize)
            if (bytes.readUInt32BE(i) !== 0x000001ba) throw new Error(`Invalid MPEG pack in ${source.name}.`);
        }
        hash?.update(bytes);
        await output.writeFile(bytes);
      }
    });
    if (source.name.endsWith('.IFO')) ifoHash = hash!.digest('hex');
    if (source.name.endsWith('.BUP') && ifoHash !== hash!.digest('hex'))
      throw new Error(`DVD backup does not match its IFO: ${source.name}.`);
    next = source.sector + source.size / sectorSize;
  }
}

export async function writeDvdImage(
  folder: string, image: string, label: string, discBytes: number, signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  if (!/^[A-Z0-9_]{1,32}$/.test(label)) throw new Error('Invalid DVD volume label.');
  const files = await layout(folder, signal);
  const { header, trailer, bytes } = bridge(files, label);
  if (!Number.isSafeInteger(discBytes) || bytes > discBytes)
    throw new Error('ISO size is outside the selected DVD capacity.');

  // Publish only the completed image. link fails atomically if the destination already exists.
  const temporary = join(dirname(image), `dvd-${randomUUID()}.tmp`);
  const output = await open(temporary, 'wx');
  try {
    try {
      await output.writeFile(header);
      await copyFiles(output, files, signal);
      await output.writeFile(trailer);
      if ((await output.stat()).size !== bytes) throw new Error('Incomplete DVD image.');
      await output.sync();
    } finally {
      await output.close();
    }
    signal?.throwIfAborted();
    await link(temporary, image);
  } finally {
    await unlink(temporary);
  }
}
