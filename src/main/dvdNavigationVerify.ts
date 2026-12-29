import { lstat, open, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { navPack, readFully, sectorSize, setPrefix, validTitleExtent } from './dvdNavigationPacks';

function check(valid: boolean, field: string): asserts valid {
  if (!valid) throw new Error(`Invalid DVD navigation: ${field}.`);
}

function table(ifo: Buffer, pointer: number, addressMap = false) {
  const start = ifo.readUInt32BE(pointer) * sectorSize;
  check(start > 0 && start + 8 <= ifo.length, 'IFO table pointer');
  const size = ifo.readUInt32BE(start + (addressMap ? 0 : 4)) + 1;
  check(size >= 8 && start + size <= ifo.length, 'IFO table size');
  return ifo.subarray(start, start + size);
}

interface Cell {
  vob: number;
  id: number;
  first: number;
  end: number;
  lastUnit: number;
}

// Check every navigation pack, including pointers across physical VOB splits.
// This reads one sector per VOBU, not the intervening video and audio payload.
async function verifyPacks(
  ifo: Buffer, files: { path: string; sectors: number }[], menu: boolean, signal?: AbortSignal,
) {
  const pointer = menu ? 0xd8 : 0xe0;
  const list = table(ifo, pointer);
  const map = table(ifo, pointer + 4, true);
  check((list.length - 8) % 12 === 0 && map.length % 4 === 0, 'cell or VOBU table alignment');
  const sectors = files.reduce((sum, file) => sum + file.sectors, 0);
  const cells: Cell[] = [];
  for (let i = 8; i < list.length; i += 12) {
    const first = list.readUInt32BE(i + 4);
    const end = list.readUInt32BE(i + 8) + 1;
    check(first === (cells.at(-1)?.end ?? 0) && first < end && end <= sectors, 'cell sector range');
    cells.push({ vob: list.readUInt16BE(i), id: list[i + 2]!, first, end, lastUnit: -1 });
  }
  check(cells.at(-1)?.end === sectors && map.readUInt32BE(4) === 0, 'VOB coverage');
  const pack = Buffer.alloc(sectorSize);
  let base = 0;
  let entry = 4;
  let cellIndex = 0;
  for (const file of files) {
    const handle = await open(file.path, 'r');
    try {
      while (entry < map.length) {
        signal?.throwIfAborted();
        const sector = map.readUInt32BE(entry);
        if (sector >= base + file.sectors) break;
        const cell = cells[cellIndex];
        const next = entry + 4 < map.length ? map.readUInt32BE(entry + 4) : sectors;
        check(!!cell && sector >= cell.first && sector < next && next <= cell.end, 'VOBU sector range');
        await readFully(handle, pack, (sector - base) * sectorSize);
        check(navPack(pack) && pack.readUInt32BE(45) === sector && pack.readUInt32BE(1035) === sector &&
          pack.readUInt32BE(1039) === next - sector - 1, 'navigation pack address or extent');
        check(pack.readUInt16BE(1055) === cell.vob && pack[1058] === cell.id, 'navigation pack cell');
        const forward = next === cell.end ? 0x3fffffff : next - sector;
        const backward = sector === cell.first ? 0x3fffffff : sector - cell.lastUnit;
        check((pack.readUInt32BE(1345) & 0x3fffffff) === forward &&
          (pack.readUInt32BE(1349) & 0x3fffffff) === backward, 'VOBU link');
        cell.lastUnit = sector;
        if (next === cell.end) cellIndex++;
        entry += 4;
      }
    } finally {
      await handle.close();
    }
    base += file.sectors;
  }
  check(entry === map.length && cellIndex === cells.length, 'incomplete VOBU map');
  return cells;
}

// Media Workshop generates one chain per film and one program per chapter.
function verifyPrograms(ifo: Buffer, counts: number[], cells: Cell[]) {
  const parts = table(ifo, 0xc8);
  const programs = table(ifo, 0xcc);
  check(parts.readUInt16BE() === counts.length && programs.readUInt16BE() === counts.length, 'title count');
  let cellIndex = 0;
  for (const [i, count] of counts.entries()) {
    const part = parts.readUInt32BE(8 + 4 * i);
    const end = i + 1 === counts.length ? parts.length : parts.readUInt32BE(12 + 4 * i);
    const start = programs.readUInt32BE(12 + i * 8);
    const limit = i + 1 === counts.length ? programs.length : programs.readUInt32BE(20 + i * 8);
    const pgc = programs.subarray(start, limit);
    check(end === part + count * 4 && pgc.length >= 236 && pgc[2] === count, 'chapter count');
    const map = pgc.readUInt16BE(230);
    const playback = pgc.readUInt16BE(232);
    const positions = pgc.readUInt16BE(234);
    check(map >= 236 && map + count <= playback && playback + pgc[3]! * 24 <= positions &&
      positions + pgc[3]! * 4 <= pgc.length, 'program chain offsets');
    for (let j = 0; j < count; j++) {
      check(parts.readUInt16BE(part + j * 4) === i + 1 && parts.readUInt16BE(part + j * 4 + 2) === j + 1 &&
        pgc[map + j]! > (j ? pgc[map + j - 1]! : 0) && pgc[map + j]! <= pgc[3]!, 'chapter target');
    }
    for (let j = 0; j < pgc[3]!; j++) {
      const cell = cells[cellIndex++];
      const pos = playback + j * 24;
      check(!!cell && pgc.readUInt16BE(positions + 4 * j) === cell.vob && pgc[positions + 4 * j + 3] === cell.id &&
        pgc.readUInt32BE(pos + 8) === cell.first && pgc.readUInt32BE(pos + 16) === cell.lastUnit &&
        pgc.readUInt32BE(pos + 20) === cell.end - 1, 'program cell');
    }
  }
  check(cellIndex === cells.length, 'unreferenced cells');
}

/** Verify a staged Media Workshop folder, from either authoring engine, before publication. */
export async function verifyDvdNavigation(folder: string, signal?: AbortSignal, chapters?: readonly number[]) {
  signal?.throwIfAborted();
  const directory = join(folder, 'VIDEO_TS');
  const names = new Set(await readdir(directory));
  async function file(name: string) {
    check(names.delete(name), `missing ${name}`);
    const path = join(directory, name);
    const info = await lstat(path);
    check(info.isFile() && info.size > 0 && info.size % sectorSize === 0, name);
    return { path, sectors: info.size / sectorSize };
  }
  async function load(name: string) {
    const primary = await file(name + '.IFO');
    const backup = await file(name + '.BUP');
    check(primary.sectors === backup.sectors && primary.sectors <= 8192, `${name} IFO size`);
    const ifo = await readFile(primary.path, { signal });
    check(ifo.equals(await readFile(backup.path, { signal })), `${name} backup`);
    check(ifo.toString('latin1', 0, 12) === (name === 'VIDEO_TS' ? 'DVDVIDEO-VMG' : 'DVDVIDEO-VTS') &&
      ifo.readUInt32BE(0x1c) + 1 === primary.sectors, `${name} header`);
    return ifo;
  }
  const manager = await load('VIDEO_TS');
  const search = table(manager, 0xc4);
  const sets = manager.readUInt16BE(0x3e);
  const titles = search.readUInt16BE();
  check(sets > 0 && sets <= titles && titles <= 99 && search.length === 8 + titles * 12 &&
    (!chapters || titles === chapters.length), 'title search table');
  const menu = names.has('VIDEO_TS.VOB') ? await file('VIDEO_TS.VOB') : undefined;
  // A command-only VMGM can still have a menu sector pointer. Only a
  // nonempty cell address table requires a physical video menu.
  const hasMenuCells = manager.readUInt32BE(0xd8) !== 0 && table(manager, 0xd8).length > 8;
  check(hasMenuCells === !!menu, 'menu VOB coverage');
  if (menu) {
    check(manager.readUInt32BE(0xc0) === manager.length / sectorSize, 'menu start');
    await verifyPacks(manager, [menu], true, signal);
  }
  let offset = manager.readUInt32BE(12) + 1;
  const used = 2 * manager.length / sectorSize + (menu?.sectors ?? 0);
  check(offset === used || offset === Math.max(32, used), 'manager extent');
  let title = 0;
  for (let set = 1; set <= sets; set++) {
    const prefix = setPrefix(set);
    const ifo = await load(prefix + '0');
    const files: { path: string; sectors: number }[] = [];
    for (let n = 1; n <= 9 && names.has(prefix + n + '.VOB'); n++) files.push(await file(prefix + n + '.VOB'));
    const sectors = files.reduce((sum, f) => sum + f.sectors, 0);
    check(sectors > 0 && ifo.readUInt32BE(0xc4) === ifo.length / sectorSize &&
      validTitleExtent(ifo.readUInt32BE(12) + 1, ifo.length / sectorSize, sectors), 'title set extent');
    const counts: number[] = [];
    while (title < titles && search[14 + title * 12] === set) {
      const pos = 8 + title * 12;
      const count = search.readUInt16BE(pos + 2);
      check(count > 0 && count <= 99 && (!chapters || chapters[title] === count) &&
        search[pos + 7] === counts.length + 1 && search.readUInt32BE(pos + 8) === offset, 'title mapping');
      counts.push(count);
      title++;
    }
    check(counts.length > 0, 'empty title set');
    verifyPrograms(ifo, counts, await verifyPacks(ifo, files, false, signal));
    offset += ifo.readUInt32BE(12) + 1;
  }
  check(title === titles && names.size === 0, 'unexpected or unreferenced files');
}
