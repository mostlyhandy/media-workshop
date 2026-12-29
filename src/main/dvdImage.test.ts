import { readdirSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect } from 'effect';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { writeDvdImage } from './dvdImage';
import { resolveTool, runTool, ToolRunner, type Tool } from './tools';

const block = 2048;
const capacity = 4_700_000_000;
let root: string;
let folder: string;
let video: string;
let image: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'dvd-image-'));
  folder = join(root, 'disc');
  video = join(folder, 'VIDEO_TS');
  image = join(root, 'disc.iso');
});
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

const write = (size = capacity, signal?: AbortSignal) => writeDvdImage(folder, image, 'DVD_TEST', size, signal);

function vob(sectors: number, marker: number) {
  const bytes = Buffer.alloc(sectors * block, marker);
  for (let i = 0; i < sectors; i++) bytes.writeUInt32BE(0x000001ba, i * block);
  return bytes;
}

async function fixture(sets = 1) {
  await mkdir(video, { recursive: true });
  const manager = Buffer.alloc(3 * block);
  manager.write('DVDVIDEO-VMG');
  manager.writeUInt32BE(31, 12);
  manager.writeUInt32BE(2, 28);
  manager.writeUInt16BE(sets, 62);
  manager.writeUInt32BE(1, 196);
  manager.writeUInt16BE(sets, block);
  manager.writeUInt32BE(7 + 12 * sets, block + 4);
  for (let i = 0; i < sets; i++) {
    const record = block + 8 + i * 12;
    manager[record + 6] = i + 1;
    manager[record + 7] = 1;
    manager.writeUInt32BE(32 + i * 24, record + 8);
    const set = Buffer.alloc(2 * block);
    set.write('DVDVIDEO-VTS');
    set.writeUInt32BE(23, 12);
    set.writeUInt32BE(1, 28);
    set.writeUInt32BE(2, 192);
    set.writeUInt32BE(3, 196);
    const prefix = join(video, 'VTS_' + String(i + 1).padStart(2, '0') + '_');
    await writeFile(prefix + '0.IFO', set);
    await writeFile(prefix + '0.BUP', set);
    await writeFile(prefix + '0.VOB', vob(1, 11));
    await writeFile(prefix + '1.VOB', vob(10, 12));
    await writeFile(prefix + '2.VOB', vob(9, 13));
  }
  await writeFile(join(video, 'VIDEO_TS.IFO'), manager);
  await writeFile(join(video, 'VIDEO_TS.BUP'), manager);
  return manager;
}

// Walk each format from its own volume descriptor, without using writer constants or helpers.
function isoDirectory(bytes: Buffer, record: number) {
  const start = bytes.readUInt32LE(record + 2) * block;
  const end = start + bytes.readUInt32LE(record + 10);
  const files = new Map<string, [number, number]>();
  for (let offset = start; offset < end;) {
    const length = bytes[offset]!;
    if (!length) {
      offset += block - offset % block;
      continue;
    }
    const name = bytes.subarray(offset + 33, offset + 33 + bytes[offset + 32]!).toString().replace(/;1$/, '');
    const sector = bytes.readUInt32LE(offset + 2);
    expect(bytes.readUInt32BE(offset + 6)).toBe(sector);
    if (name.length > 1) files.set(name, [sector, bytes.readUInt32LE(offset + 10)]);
    offset += length;
  }
  return files;
}

function udfDirectory(bytes: Buffer, partition: number, entry: number) {
  const files = new Map<string, [number, number]>();
  const address = (position: number) => partition + bytes.readUInt32LE(position);
  function allocation(at: number) {
    const data = at * block;
    expect(bytes.readUInt16LE(data)).toBe(261);
    const extent = data + 176 + bytes.readUInt32LE(data + 168);
    return [address(extent + 4), bytes.readUInt32LE(extent)] as const;
  }
  const [start, size] = allocation(entry);
  for (let i = 0; i < size;) {
    const field = start * block + i;
    expect(bytes.readUInt16LE(field)).toBe(257);
    expect(bytes.readUInt32LE(field + 12)).toBe(Math.floor(field / block) - partition);
    const length = bytes[field + 19]!;
    const offset = 38 + bytes.readUInt16LE(field + 36);
    if (length) {
      const name = bytes.toString('ascii', field + offset + 1, field + offset + length);
      const target = address(field + 24);
      files.set(name, bytes[field + 18]! & 2 ? [target, 0] : [...allocation(target)]);
    }
    i += Math.ceil((offset + length) / 4) * 4;
  }
  return files;
}

it('shares every extent across ISO and UDF, spanning directories, title sets and split VOBs', async () => {
  await fixture(10);
  await write();
  const bytes = await readFile(image);
  const pvd = block * 16;
  expect(bytes.toString('ascii', pvd + 1, pvd + 6)).toBe('CD001');
  expect(bytes.toString('ascii', pvd + 40, pvd + 72).trim()).toBe('DVD_TEST');
  expect(bytes.readUInt32LE(pvd + 80) * block).toBe(bytes.length);
  const rootRecord = pvd + 156;
  const isoRoot = isoDirectory(bytes, rootRecord);
  expect([...isoRoot.keys()]).toEqual(['AUDIO_TS', 'VIDEO_TS']);
  let record = bytes.readUInt32LE(rootRecord + 2) * block;
  for (let i = 0; i < 3; i++) record += bytes[record]!;
  const iso = isoDirectory(bytes, record);

  expect(bytes.toString('ascii', block * 19 + 1, block * 19 + 6)).toBe('NSR02');
  const main = bytes.readUInt32LE(256 * block + 20);
  const reserve = bytes.readUInt32LE(256 * block + 28);
  expect(bytes.readUInt32LE(bytes.length - block + 12)).toBe(bytes.length / block - 1);
  for (const start of [main, reserve]) {
    const partition = bytes.readUInt32LE((start + 2) * block + 188);
    const logical = (start + 3) * block;
    expect(bytes.readUInt16LE(logical + 240)).toBe(0x0102);
    const set = partition + bytes.readUInt32LE(logical + 252);
    const udfRoot = udfDirectory(bytes, partition, partition + bytes.readUInt32LE(set * block + 404));
    expect([...udfRoot.keys()]).toEqual(['AUDIO_TS', 'VIDEO_TS']);
    expect(udfDirectory(bytes, partition, udfRoot.get('AUDIO_TS')![0]).size).toBe(0);
    expect(udfDirectory(bytes, partition, udfRoot.get('VIDEO_TS')![0])).toEqual(iso);
  }
  expect([...iso.keys()].sort()).toEqual((await readdir(video)).sort());
  for (const [name, [sector, size]] of iso)
    expect(bytes.subarray(sector * block, sector * block + size).equals(await readFile(join(video, name)))).toBe(true);
  const base = iso.get('VIDEO_TS.IFO')![0];
  expect(iso.get('VIDEO_TS.BUP')![0]).toBe(base + 29);
  for (const [i, name] of ['0.IFO', '0.VOB', '1.VOB', '2.VOB', '0.BUP'].entries())
    expect(iso.get('VTS_01_' + name)![0]).toBe(base + 32 + [0, 2, 3, 13, 22][i]!);
  expect(iso.get('VTS_10_0.IFO')![0]).toBe(base + 32 + 9 * 24);
});

it('counts headers, padding and the final anchor against capacity and never overwrites', async () => {
  await fixture();
  await write();
  const bytes = await readFile(image);
  await expect(write(bytes.length - 1)).rejects.toThrow(/capacity/);
  await writeFile(image, 'keep');
  await expect(write(bytes.length)).rejects.toMatchObject({ code: 'EEXIST' });
  expect(await readFile(image, 'utf8')).toBe('keep');
  expect((await readdir(root)).sort()).toEqual(['disc', 'disc.iso']);
});

it('rejects corrupt pointers, backups, MPEG sectors, partial sectors and unexpected content', async () => {
  const manager = await fixture();
  manager.writeUInt32BE(31, block + 16);
  await writeFile(join(video, 'VIDEO_TS.IFO'), manager);
  await expect(write()).rejects.toThrow(/offset/);
  manager.writeUInt32BE(32, block + 16);
  await writeFile(join(video, 'VIDEO_TS.IFO'), manager);
  manager[500] = 1;
  await writeFile(join(video, 'VIDEO_TS.BUP'), manager);
  await expect(write()).rejects.toThrow(/backup/);
  await fixture();
  const title = join(video, 'VTS_01_2.VOB');
  await writeFile(title, Buffer.alloc(9 * block));
  await expect(write()).rejects.toThrow(/MPEG/);
  await truncate(title, 9 * block - 1);
  await expect(write()).rejects.toThrow(/sector/);
  await truncate(title, 8 * block);
  await expect(write()).rejects.toThrow(/sector count/);
  await rm(title);
  await symlink(join(video, 'VTS_01_1.VOB'), title);
  await expect(write()).rejects.toThrow(/Invalid DVD file/);
  await writeFile(join(folder, 'notes.txt'), 'keep');
  await expect(write()).rejects.toThrow(/Unexpected DVD content/);
  expect(await readFile(join(folder, 'notes.txt'), 'utf8')).toBe('keep');
  expect(await readdir(root)).toEqual(['disc']);
});

it('cancels before starting and while writing, without leaving a partial image', async () => {
  await fixture();
  await expect(write(capacity, AbortSignal.abort(new Error('stop')))).rejects.toThrow('stop');
  const controller = new AbortController();
  const signal = controller.signal;
  const check = signal.throwIfAborted.bind(signal);
  vi.spyOn(signal, 'throwIfAborted').mockImplementation(() => {
    if (readdirSync(root).length > 1) controller.abort(new Error('cancel image'));
    check();
  });
  await expect(write(capacity, signal)).rejects.toThrow('cancel image');
  expect(await readdir(root)).toEqual(['disc']);
});

const run = async (tool: Tool, args: string[], stdoutPrefix?: number) =>
  (await Effect.runPromise(Effect.provide(runTool(tool, args, { cwd: root, stdoutPrefix }), ToolRunner.live))).stdout;
const haveAuthor = !!await resolveTool('dvdauthor');
const haveReader = !!await resolveTool('ffprobe') && (await run('ffprobe', ['-hide_banner', '-demuxers'])).includes('dvdvideo');
if (process.env.DISC_COMPOSER_REQUIRE_DVD === '1' && (!haveAuthor || !haveReader))
  throw new Error('DVD image tests require dvdauthor and FFprobe with dvdvideo support.');

it.skipIf(!haveAuthor)('reads an authored menu image through dvdvideo and macOS tar when available', async () => {
  await run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=720x480:r=30000/1001',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '2', '-target', 'ntsc-dvd', '-threads', '1', 'title.mpg']);
  await writeFile(join(root, 'dvd.xml'), '<dvdauthor dest="disc" jumppad="yes"><vmgm><menus><video format="ntsc"/>' +
    '<pgc entry="title"><vob file="title.mpg"/><post>jump title 1;</post></pgc></menus></vmgm>' +
    '<titleset><titles><pgc><vob file="title.mpg"/></pgc></titles></titleset></dvdauthor>');
  await run('dvdauthor', ['-x', 'dvd.xml']);
  await write();
  const bytes = await readFile(image);
  const manager = await readFile(join(video, 'VIDEO_TS.IFO'));
  const start = bytes.indexOf(manager);
  expect(start).toBeGreaterThan(0);
  expect(bytes.indexOf(await readFile(join(video, 'VIDEO_TS.VOB')))).toBe(start + manager.readUInt32BE(192) * block);
  expect(bytes.lastIndexOf(manager)).toBe(start + (manager.readUInt32BE(12) + 1) * block - manager.length);
  if (haveReader) {
    const probe = (input: string) => run('ffprobe', ['-v', 'error', '-f', 'dvdvideo', '-title', '1', '-trim', '0',
      '-show_entries', 'stream=codec_name', '-of', 'json', input]);
    const result = await probe(image);
    expect(result).toMatch(/mpeg2video/);
    expect(result).toMatch(/ac3/);
    expect(result).toBe(await probe(folder));
  }
  if (process.platform === 'darwin') {
    expect(await run('tar', ['-xOf', image, 'VIDEO_TS/VIDEO_TS.IFO'], 12)).toBe('DVDVIDEO-VMG');
    expect(await run('tar', ['-xOf', image, 'VIDEO_TS/VTS_01_0.IFO'], 12)).toBe('DVDVIDEO-VTS');
  }
});
