import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { languageCode, type AuthoredTitle } from '$lib/dvd';
import {
  dvdTime, maxPart, nativeTitleSectors, scanTitle, sectorSize, setPrefix, ticks, writeVobs, type Profile, type Title,
} from './dvdNavigationPacks';

// DVD table pointers are relative to the table, while the management header
// addresses whole sectors from the beginning of the IFO. End offsets are inclusive.
function table(count: number, size: number) {
  const bytes = Buffer.alloc(size);
  bytes.writeUInt16BE(count);
  bytes.writeUInt32BE(size - 1, 4);
  return bytes;
}

function directory(entries: Buffer[], type?: 'title' | 'router') {
  const stride = type ? 8 : 4;
  let pos = 8 + entries.length * stride;
  const data = table(entries.length, entries.reduce((sum, entry) => sum + entry.length, pos));
  entries.forEach((entry, i) => {
    if (type === 'title') data[8 + i * stride] = 0x81 + i;
    if (type === 'router' && !i) data[8] = 0x82; // VMGM title-menu entry
    data.writeUInt32BE(pos, 8 + i * stride + stride - 4);
    entry.copy(data, pos);
    pos += entry.length;
  });
  return data;
}

function management(signature: string, tables: [number, Buffer][]) {
  const sectors = 1 + tables.reduce((n, [, bytes]) => n + Math.ceil(bytes.length / sectorSize), 0);
  const ifo = Buffer.alloc(sectors * sectorSize);
  ifo.write(signature);
  ifo.writeUInt32BE(sectors - 1, 0x1c);
  ifo[0x21] = 0x11;
  let next = 1;
  for (const [offset, bytes] of tables) {
    ifo.writeUInt32BE(next, offset);
    bytes.copy(ifo, next * sectorSize);
    next += Math.ceil(bytes.length / sectorSize);
  }
  return ifo;
}

// A global JumpTT is legal in the manager. Titles can only JumpVTS_TT
// within the same set, so crossing sets uses CallSS to a manager chain.
function command(pgc: Buffer, action: 'global' | 'local' | 'router' | 'exit', target = 0) {
  const start = 236;
  pgc.writeUInt16BE(start, 228);
  pgc.writeUInt16BE(1, start + (action === 'global' ? 0 : 2));
  pgc.writeUInt16BE(15, start + 6);
  const opcode = { exit: 0x3001, global: 0x3002, local: 0x3003, router: 0x3008 }[action];
  pgc.writeUInt16BE(opcode, start + 8);
  if (action === 'router') {
    pgc.writeUInt16BE(target, start + 10);
    pgc.writeUInt16BE(0x01c0, start + 12); // Resume cell 1, VMGM PGC
  } else pgc.writeUInt16BE(target, start + 12);
}

interface SetPlan {
  titles: Title[];
  ifo: Buffer;
}

function manager(sets: SetPlan[], profile: Profile) {
  const count = sets.reduce((sum, set) => sum + set.titles.length, 0);
  const search = table(count, 8 + 12 * count);
  const tables: [number, Buffer][] = [[0xc4, search]];
  if (sets.length > 1) {
    let first = 1;
    const chains = directory(sets.map(({ titles }) => {
      const chain = Buffer.alloc(252);
      dvdTime(chain, 4, 0, profile);
      command(chain, 'global', first);
      first += titles.length;
      return chain;
    }), 'router');
    const language = table(1, 16 + chains.length);
    language.write('en', 8);
    language[11] = 0x80;
    language.writeUInt32BE(16, 12);
    chains.copy(language, 16);
    tables.push([0xc8, language]);
  }
  const attributes = sets.map(({ ifo }) => {
    const entry = Buffer.alloc(776);
    entry.writeUInt32BE(entry.length - 1);
    ifo.copy(entry, 264, 0x200, 0x20c);
    return entry;
  });
  tables.push([0xd0, directory(attributes)]);
  const vmg = management('DVDVIDEO-VMG', tables);
  let sector = Math.max(32, 2 * vmg.length / sectorSize);
  vmg.writeUInt32BE(sector - 1, 0x0c);
  let pos = sectorSize + 8;
  for (const [i, set] of sets.entries()) {
    for (const [j, title] of set.titles.entries()) {
      vmg[pos] = 0x3c;
      vmg[pos + 1] = 1;
      vmg.writeUInt16BE(title.boundaries.length - 1, pos + 2);
      vmg[pos + 6] = i + 1;
      vmg[pos + 7] = j + 1;
      vmg.writeUInt32BE(sector, pos + 8);
      pos += 12;
    }
    sector += set.ifo.readUInt32BE(12) + 1;
  }
  vmg.writeUInt16BE(1, 0x26);
  vmg.writeUInt16BE(1, 0x28);
  vmg[0x2a] = 1;
  vmg.writeUInt16BE(sets.length, 0x3e);
  vmg.write('Media Workshop', 0x40);
  vmg.writeUInt32BE(1024 + 252 - 1, 0x80);
  vmg.writeUInt32BE(1024, 0x84);
  const firstPlay = vmg.subarray(1024);
  dvdTime(firstPlay, 4, 0, profile);
  command(firstPlay, 'global', 1);
  return vmg;
}

function timeMap(title: Title, profile: Profile) {
  const duration = title.frames * ticks(profile);
  const interval = Math.max(1, Math.ceil(duration / (90_000 * 65535)));
  const count = Math.floor(duration / (90_000 * interval));
  const map = Buffer.alloc(4 + count * 4);
  map[0] = interval;
  map.writeUInt16BE(count, 2);
  let index = 0;
  let cell = 1;
  for (let i = 1; i <= count; i++) {
    while (index + 1 < title.units.length && title.units[index + 1]!.frame * ticks(profile) <= i * interval * 90_000)
      index++;
    const unit = title.units[index]!;
    map.writeUInt32BE(unit.sector + (unit.cell === cell ? 0 : 0x80000000), 4 * i);
    cell = unit.cell;
  }
  return map;
}

function titleSet(titles: Title[], profile: Profile, language: string | null, nextSet: number | undefined) {
  const cells = table(titles.length, 8 + 12 * titles.reduce((sum, t) => sum + t.boundaries.length - 1, 0));
  const addresses = Buffer.alloc(4 + 4 * titles.reduce((sum, t) => sum + t.units.length, 0));
  addresses.writeUInt32BE(addresses.length - 1);
  let cellOffset = 8;
  let address = 4;
  const chapters: Buffer[] = [];
  const programs = titles.map((title, i) => {
    const { units, boundaries, frames, endSector } = title;
    for (const unit of units) address = addresses.writeUInt32BE(unit.sector, address);
    const count = boundaries.length - 1;
    const parts = Buffer.alloc(4 * count);
    chapters.push(parts);
    const playback = 252 + count + count % 2;
    const positions = playback + 24 * count;
    const pgc = Buffer.alloc(positions + 4 * count);
    pgc[2] = pgc[3] = count;
    dvdTime(pgc, 4, frames, profile);
    pgc[12] = 0x80; // Audio stream 0 enabled
    for (let j = 0; j < 16; j++) pgc.writeUInt32BE(0x108080, 164 + j * 4);
    if (i + 1 < titles.length) command(pgc, 'local', i + 2);
    else if (nextSet) command(pgc, 'router', nextSet);
    else command(pgc, 'exit');
    pgc.writeUInt16BE(252, 230);
    pgc.writeUInt16BE(playback, 232);
    pgc.writeUInt16BE(positions, 234);
    for (let j = 0; j < count; j++) {
      const first = units[boundaries[j]!]!;
      const next = units[boundaries[j + 1]!];
      const last = units[boundaries[j + 1]! - 1]!;
      const end = (next?.sector ?? endSector) - 1;
      parts.writeUInt16BE(i + 1, 4 * j);
      parts.writeUInt16BE(j + 1, 4 * j + 2);
      pgc[252 + j] = j + 1;
      const pos = playback + j * 24;
      pgc[pos] = j ? 0x08 : 0x02; // seamless within title, STC reset at title start
      dvdTime(pgc, pos + 4, (next?.frame ?? frames) - first.frame, profile);
      pgc.writeUInt32BE(first.sector, pos + 8);
      pgc.writeUInt32BE(last.sector, pos + 16);
      pgc.writeUInt32BE(end, pos + 20);
      pgc.writeUInt16BE(i + 1, positions + j * 4);
      pgc[positions + j * 4 + 3] = j + 1;
      cells.writeUInt16BE(i + 1, cellOffset);
      cells[cellOffset + 2] = j + 1;
      cells.writeUInt32BE(first.sector, cellOffset + 4);
      cellOffset = cells.writeUInt32BE(end, cellOffset + 8);
    }
    return pgc;
  });

  const vts = management('DVDVIDEO-VTS', [
    [0xc8, directory(chapters)], [0xcc, directory(programs, 'title')],
    [0xd4, directory(titles.map((t) => timeMap(t, profile)))], [0xe0, cells], [0xe4, addresses],
  ]);
  const sectors = vts.length / sectorSize;
  vts.writeUInt32BE(nativeTitleSectors(sectors, titles.at(-1)!.endSector) - 1, 0x0c);
  vts.writeUInt32BE(sectorSize - 1, 0x80);
  vts.writeUInt32BE(sectors, 0xc4);
  vts[0x200] = (profile.format === 'PAL' ? 0x50 : 0x40) | (profile.aspect === '16:9' ? 12 : 3);
  vts[0x203] = 1;
  const audio = { AC3: 0x00c1, MP2: 0x4041, PCM: 0x8001 }[profile.audio];
  vts.writeUInt16BE(audio | (language ? 0x0400 : 0), 0x204);
  if (language) vts.write(language, 0x206);
  return vts;
}

// Called only for menu-free projects, in a fresh job staging directory.
// Returning false guarantees no output was created. All I/O failures propagate.
export async function authorDvdNavigation(
  folder: string, profile: Profile, inputs: readonly AuthoredTitle[], signal?: AbortSignal,
): Promise<boolean> {
  signal?.throwIfAborted();
  if (!inputs.length || inputs.length > 99) return false;
  if (inputs.some((t) => t.subtitles.length ||
    !t.chapters.length || t.chapters.length > 99 || t.chapters[0]!.frame !== 0)) return false;
  const groups: { language: string | null; titles: Title[] }[] = [];
  for (const input of inputs) {
    const language = languageCode(input.audioLanguage);
    if (groups.at(-1)?.language !== language) groups.push({ language, titles: [] });
    const titles = groups.at(-1)!.titles;
    const title = await scanTitle(input, profile, titles.at(-1)?.endSector ?? 0, signal);
    if (!title || title.endSector > 9 * maxPart) return false;
    titles.push(title);
  }
  const sets = groups.map(({ language, titles }, i) => ({
    titles, ifo: titleSet(titles, profile, language, i + 1 < groups.length ? i + 2 : undefined),
  }));
  const vmg = manager(sets, profile);
  signal?.throwIfAborted();
  const directory = join(folder, 'VIDEO_TS');
  await mkdir(directory);
  await mkdir(join(folder, 'AUDIO_TS'));
  async function writePair(name: string, bytes: Buffer) {
    for (const extension of ['IFO', 'BUP'])
      await writeFile(join(directory, `${name}.${extension}`), bytes, { flag: 'wx', signal });
  }
  for (const [i, set] of sets.entries()) {
    await writeVobs(directory, i + 1, set.titles, profile, signal);
    await writePair(setPrefix(i + 1) + '0', set.ifo);
  }
  await writePair('VIDEO_TS', vmg);
  return true;
}
