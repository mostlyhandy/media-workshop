import { open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import type { AuthoredTitle } from '$lib/dvd';
import type { DiscSettings } from '$lib/project';

export const sectorSize = 2048;

// Keep at least one ECC block between an IFO and its backup, regardless of
// where the title set lands on the disc. Video sectors count toward the gap.
export function nativeTitleSectors(ifo: number, video: number) {
  return 2 * ifo + Math.max(16, video);
}

export function validTitleExtent(total: number, ifo: number, video: number) {
  const used = 2 * ifo + video;
  // Legacy writers use the exact file sizes or a 16-sector minimum for the set.
  return total === used || total === Math.max(16, used) || total === nativeTitleSectors(ifo, video);
}
export const maxPart = 524_272; // 1 GiB less one ECC block
export const setPrefix = (set: number) => `VTS_${String(set).padStart(2, '0')}_`;
export type Profile = Pick<DiscSettings, 'format' | 'aspect' | 'audio'>;

interface Unit {
  sector: number;
  frame: number;
  pts: number;
  references: number[];
  audio: number;
  cell: number;
}

export interface Title {
  file: string;
  units: Unit[];
  // Index of the first VOBU of each chapter, with an exclusive end sentinel.
  boundaries: number[];
  frames: number;
  endSector: number;
}

export const ticks = (profile: Profile) => profile.format === 'PAL' ? 3600 : 3003;

export function dvdTime(buffer: Buffer, offset: number, frames: number, profile: Profile) {
  const pal = profile.format === 'PAL';
  const fps = pal ? 25 : 30;
  const seconds = Math.floor(frames / fps);
  const bcd = (value: number) => Math.floor(value / 10) * 16 + value % 10;
  buffer[offset] = bcd(Math.floor(seconds / 3600));
  buffer[offset + 1] = bcd(Math.floor(seconds / 60) % 60);
  buffer[offset + 2] = bcd(seconds % 60);
  buffer[offset + 3] = (pal ? 0x40 : 0xc0) | bcd(frames % fps);
}

export function navPack(pack: Buffer) {
  return pack.readUInt32BE(0) === 0x1ba && pack.readUInt32BE(14) === 0x1bb &&
    pack.readUInt32BE(38) === 0x1bf && pack.readUInt16BE(42) === 980 && pack[44] === 0 &&
    pack.readUInt32BE(1024) === 0x1bf && pack.readUInt16BE(1028) === 1018 && pack[1030] === 1;
}

export async function readFully(handle: FileHandle, buffer: Buffer, position: number) {
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, position + offset);
    if (!bytesRead) throw new Error('Unexpected end of a DVD file.');
    offset += bytesRead;
  }
}

// Both passes use whole sectors. The buffer belongs to the iterator and is reused.
async function* chunks(file: string, signal?: AbortSignal) {
  const handle = await open(file, 'r');
  try {
    const { size } = await handle.stat();
    if (!size || size % sectorSize) throw new Error('Incomplete DVD program stream.');
    const buffer = Buffer.allocUnsafe(512 * sectorSize);
    for (let pos = 0; pos < size; pos += buffer.length) {
      signal?.throwIfAborted();
      const chunk = buffer.subarray(0, Math.min(size - pos, buffer.length));
      await readFully(handle, chunk, pos);
      yield chunk;
    }
  } finally {
    await handle.close();
  }
}

function presentationTime(pack: Buffer, start: number) {
  if (!(pack[start + 7]! & 0x80)) return undefined;
  return (pack[start + 9]! & 14) * 2 ** 29 +
    (pack.readUInt16BE(start + 10) >> 1) * 32768 + (pack.readUInt16BE(start + 12) >> 1);
}

const picture = Buffer.from([0, 0, 1, 0]);

// Only the staged FFmpeg DVD profile is supported. Collect elementary video for
// one VOBU so a picture start split across two PES packets is counted exactly once.
export async function scanTitle(
  input: AuthoredTitle, profile: Profile, startSector: number, signal?: AbortSignal,
): Promise<Title | undefined> {
  const units: Unit[] = [];
  const boundaries: number[] = [];
  const video = Buffer.allocUnsafe(2 * 1024 * 1024);
  const packets: { end: number; sector: number }[] = [];
  const audio: { pts: number; sector: number }[] = [];
  let audioIndex = 0;
  let sector = startSector;
  let frames = 0;
  let length = 0;
  let pts: number | undefined;
  let nav = startSector;

  function finishUnit() {
    if (pts === undefined || length < 8 || video.readUInt32BE(0) !== 0x1b3) return false;
    const pal = profile.format === 'PAL';
    const aspectRate = (profile.aspect === '16:9' ? 0x30 : 0x20) | (pal ? 3 : 4);
    if (video.readUIntBE(4, 3) !== 720 * 4096 + (pal ? 576 : 480) || video[7] !== aspectRate)
      return false;
    if (units.length && pts !== units[0]!.pts + frames * ticks(profile)) return false;
    if (input.chapters[boundaries.length]?.frame === frames) boundaries.push(units.length);
    if (!boundaries.length) return false;
    const unit = { sector: nav, pts, frame: frames, references: [] as number[], audio: -1, cell: boundaries.length };
    const payload = video.subarray(0, length);
    let index = payload.indexOf(picture);
    while (index >= 0) {
      if (index + 6 > length) return false;
      const type = (payload[index + 5]! >> 3) & 7;
      if (type !== 1 && (type !== 2 || frames === unit.frame)) return false;
      index = payload.indexOf(picture, index + 4);
      if (unit.references.length < 3) {
        const last = packets.find((packet) => packet.end >= (index < 0 ? length : index))!;
        unit.references.push(last.sector - nav);
      }
      frames++;
    }
    if (!unit.references.length) return false;
    units.push(unit);
    // Audio may arrive before or after the corresponding video. Retain only
    // packets still eligible to cover the next unit's presentation time.
    while (audioIndex < units.length && audio.length && audio.at(-1)!.pts > units[audioIndex]!.pts) {
      const current = units[audioIndex++]!;
      const point = audio.findLastIndex((packet) => packet.pts <= current.pts);
      current.audio = audio[Math.max(point, 0)]!.sector;
      if (point > 0) audio.splice(0, point);
    }
    length = 0;
    packets.length = 0;
    pts = undefined;
    return true;
  }

  for await (const chunk of chunks(input.file, signal)) {
    for (let pos = 0; pos < chunk.length; pos += sectorSize, sector++) {
      const pack = chunk.subarray(pos, pos + sectorSize);
      if (pack.readUInt32BE(0) !== 0x1ba) throw new Error('Invalid DVD pack header.');
      if (navPack(pack)) {
        if (sector !== startSector && !finishUnit()) return;
        nav = sector;
        continue;
      }
      if (sector === startSector) return;
      const start = 14 + (pack[13]! & 7);
      const id = pack.readUInt32BE(start);
      const end = start + 6 + pack.readUInt16BE(start + 4);
      const data = start + 9 + pack[start + 8]!;
      if (id === 0x1be) continue;
      if (end > sectorSize || data >= end) throw new Error('Invalid DVD packet length.');
      const time = presentationTime(pack, start);
      if (id === 0x1e0) {
        if (!length) pts = time;
        if (length + end - data > video.length) return;
        length += pack.copy(video, length, data, end);
        packets.push({ end: length, sector });
      } else {
        if (profile.audio === 'MP2' ? id !== 0x1c0 :
          id !== 0x1bd || pack[data] !== (profile.audio === 'PCM' ? 0xa0 : 0x80)) return;
        if (time === undefined) continue;
        audio.push({ pts: time, sector });
      }
    }
  }
  if (!finishUnit() || !audio.length || boundaries.length !== input.chapters.length ||
      units[0]!.pts + frames * ticks(profile) > 0xffffffff) return;
  while (audioIndex < units.length) units[audioIndex++]!.audio = audio.at(-1)!.sector;
  boundaries.push(units.length);
  return { file: input.file, units, boundaries, frames, endSector: sector };
}

const searchSeconds = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5, 10, 30, 60, 120];

function writeNav(pack: Buffer, title: Title, id: number, index: number, profile: Profile) {
  if (!navPack(pack)) throw new Error('Staged DVD navigation pack changed.');
  const { units, boundaries } = title;
  const unit = units[index]!;
  const first = units[boundaries[unit.cell - 1]!]!;
  const end = units[index + 1]?.sector ?? title.endSector;
  const endTime = units[0]!.pts + title.frames * ticks(profile);
  const pci = 45;
  const dsi = 1031;
  pack.fill(0, pci, 1024);
  pack.fill(0, dsi);
  pack.writeUInt32BE(unit.sector, pci);
  pack.writeUInt32BE(unit.pts, pci + 12);
  pack.writeUInt32BE(units[index + 1]?.pts ?? endTime, pci + 16);
  dvdTime(pack, pci + 24, unit.frame - first.frame, profile);
  const scr = ((pack[4]! >> 3) & 7) * 2 ** 30 + (pack[4]! & 3) * 2 ** 28 +
    pack[5]! * 2 ** 20 + (pack[6]! >> 3) * 32768 + (pack[6]! & 3) * 8192 + pack[7]! * 32 + (pack[8]! >> 3);
  pack.writeUInt32BE(scr, dsi);
  pack.writeUInt32BE(unit.sector, dsi + 4);
  pack.writeUInt32BE(end - unit.sector - 1, dsi + 8);
  unit.references.forEach((offset, i) => pack.writeUInt32BE(offset, dsi + 12 + 4 * i));
  pack.writeUInt16BE(id, dsi + 24);
  pack[dsi + 27] = unit.cell;
  dvdTime(pack, dsi + 28, unit.frame - first.frame, profile);
  pack.writeUInt32BE(units[0]!.pts, dsi + 44);
  pack.writeUInt32BE(endTime, dsi + 48);

  // Search pointers are relative, unsigned sector distances confined to a cell.
  const address = (target: number, video: boolean) => {
    const other = units[target];
    return other?.cell === unit.cell ? 0x80000000 + Math.abs(other.sector - unit.sector) :
      video ? 0xbfffffff : 0x3fffffff;
  };
  for (const direction of [-1, 1]) {
    pack.writeUInt32BE(address(index + direction, true), direction > 0 ? 1265 : 1429);
    pack.writeUInt32BE(address(index + direction, false), direction > 0 ? 1345 : 1349);
    let target = index;
    for (const [i, seconds] of searchSeconds.entries()) {
      while (units[target]?.cell === unit.cell && Math.abs(units[target]!.pts - unit.pts) < seconds * 90_000)
        target += direction;
      pack.writeUInt32BE(address(target, false), direction > 0 ? 1341 - i * 4 : 1353 + i * 4);
    }
  }
  const delta = unit.audio - unit.sector;
  pack.writeUInt16BE(Math.abs(delta) >= 0x3fff ? 0x3fff : delta < 0 ? 0x8000 - delta : delta, 1433);
}

export async function writeVobs(directory: string, set: number, titles: Title[], profile: Profile, signal?: AbortSignal) {
  let output: FileHandle | undefined;
  let sector = 0;
  try {
    for (const [i, title] of titles.entries()) {
      let next = 0;
      for await (const chunk of chunks(title.file, signal)) {
        const end = sector + chunk.length / sectorSize;
        while (next < title.units.length && title.units[next]!.sector < end) {
          const pos = (title.units[next]!.sector - sector) * sectorSize;
          writeNav(chunk.subarray(pos, pos + sectorSize), title, i + 1, next++, profile);
        }
        let offset = 0;
        while (sector < end) {
          if (sector % maxPart === 0) {
            await output?.close();
            output = await open(join(directory, `${setPrefix(set)}${1 + sector / maxPart}.VOB`), 'wx');
          }
          const count = Math.min(end - sector, maxPart - sector % maxPart);
          await output!.writeFile(chunk.subarray(offset, offset + count * sectorSize));
          offset += count * sectorSize;
          sector += count;
        }
      }
      if (sector !== title.endSector) throw new Error('Staged DVD title size changed.');
    }
  } finally {
    await output?.close();
  }
}
