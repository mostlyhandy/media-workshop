// ECMA TR/71, DVD read-only file systems, Annex A. Both trees refer to the
// same payload. ISO addresses are absolute, UDF file addresses start at the partition.
export const sectorSize = 2048;
const partition = 257;
const revision = 0x0102;
const implementation = '*Media Workshop';
const charset = 'OSTA Compressed Unicode';
const blocks = (bytes: number) => Math.ceil(bytes / sectorSize);

interface Extent {
  name: string;
  sector: number;
  size: number;
}

function both16(bytes: Buffer, offset: number, value: number) {
  bytes.writeUInt16LE(value, offset);
  bytes.writeUInt16BE(value, offset + 2);
}

function both32(bytes: Buffer, offset: number, value: number) {
  bytes.writeUInt32LE(value, offset);
  bytes.writeUInt32BE(value, offset + 4);
}

function iso9660(
  sector: (at: number) => Buffer, files: Extent[], sectors: number, label: string, setId: string, date: Date,
) {
  const root = 68;
  const audio = root + 1;
  const video = root + 2;
  const timestamp = Buffer.from([date.getUTCFullYear() - 1900, date.getUTCMonth() + 1, date.getUTCDate(),
    date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds(), 0]);

  function record(name: string, start: number, size: number, directory = true, embedded = false) {
    // Even-sized ISO records followed by six zero bytes of DVD system use
    // (unrestricted, unencrypted), except for the fixed 34-byte PVD root.
    const data = Buffer.alloc(33 + name.length + (name.length % 2 === 0 ? 1 : 0) + (embedded ? 0 : 6));
    data[0] = data.length;
    both32(data, 2, start);
    both32(data, 10, size);
    timestamp.copy(data, 18);
    data[25] = directory ? 2 : 0;
    both16(data, 28, 1);
    data[32] = name.length;
    data.write(name, 33);
    return data;
  }

  // Directory records may never straddle an ISO sector. Every DVD filename
  // has 12 characters, plus the ISO file version suffix.
  const sorted = [...files].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
  let block = video;
  let offset = 80; // "." and ".."
  for (const file of sorted) {
    const entry = record(file.name + ';1', file.sector, file.size, false);
    if (offset + entry.length > sectorSize) {
      block++;
      offset = 0;
    }
    offset += entry.copy(sector(block), offset);
  }
  const videoBytes = (block - video + 1) * sectorSize;
  for (const dir of [root, audio, video]) {
    record('\0', dir, dir === video ? videoBytes : sectorSize).copy(sector(dir));
    record('\x01', root, sectorSize).copy(sector(dir), 40);
  }
  record('AUDIO_TS', audio, sectorSize).copy(sector(root), 80);
  record('VIDEO_TS', video, videoBytes).copy(sector(root), 128);

  const little = sector(66);
  const big = sector(67);
  let pathLength = 0;
  for (const [name, start] of [['\0', root], ['AUDIO_TS', audio], ['VIDEO_TS', video]] as const) {
    for (const table of [little, big]) {
      table[pathLength] = name.length;
      table.write(name, pathLength + 8);
    }
    little.writeUInt32LE(start, pathLength + 2);
    big.writeUInt32BE(start, pathLength + 2);
    little.writeUInt16LE(1, pathLength + 6);
    big.writeUInt16BE(1, pathLength + 6);
    pathLength += 8 + name.length + name.length % 2;
  }

  const pvd = sector(16);
  pvd[0] = 1;
  pvd.write('CD001\x01', 1);
  pvd.fill(32, 8, 72);
  pvd.write(label, 40);
  both32(pvd, 80, sectors);
  both16(pvd, 120, 1);
  both16(pvd, 124, 1);
  both16(pvd, 128, sectorSize);
  both32(pvd, 132, pathLength);
  pvd.writeUInt32LE(66, 140);
  pvd.writeUInt32BE(67, 148);
  record('\0', root, sectorSize, true, true).copy(pvd, 156);
  pvd.fill(32, 190, 813);
  pvd.write(setId, 190);
  pvd.write('MEDIA WORKSHOP', 574);
  const time = date.toISOString().replace(/\D/g, '').slice(0, 16);
  pvd.write(time, 813);
  pvd.write(time, 830);
  pvd.write('0000000000000000', 847);
  pvd.write('0000000000000000', 864);
  pvd[881] = 1;
  sector(17)[0] = 255;
  sector(17).write('CD001\x01', 1);
}

// ECMA-167 descriptor tag. CRC-16 (polynomial 0x1021, initial value zero)
// covers just the descriptor body. The additive checksum covers the tag.
function tag(data: Buffer, id: number, location: number, length = 512) {
  data.writeUInt16LE(id, 0);
  data.writeUInt16LE(2, 2);
  let crc = 0;
  for (const byte of data.subarray(16, length)) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = ((crc << 1) ^ (crc & 0x8000 ? 0x1021 : 0)) & 0xffff;
  }
  data.writeUInt16LE(crc, 8);
  data.writeUInt16LE(length - 16, 10);
  data.writeUInt32LE(location, 12);
  data[4] = data.subarray(0, 16).reduce((sum, byte) => sum + byte, 0) & 255;
}

function dstring(data: Buffer, offset: number, width: number, value: string) {
  data[offset] = 8; // OSTA compressed Unicode, 8-bit
  const count = data.write(value, offset + 1, width - 2, 'ascii');
  data[offset + width - 1] = count + 1;
}

function domain(data: Buffer, offset: number) {
  data.write('*OSTA UDF Compliant', offset + 1);
  data.writeUInt16LE(revision, offset + 24);
  data[offset + 26] = 3; // hard and soft write protection
}

function extent(data: Buffer, offset: number, size: number, location: number) {
  data.writeUInt32LE(size, offset);
  data.writeUInt32LE(location, offset + 4);
}

function anchor(data: Buffer, sector: number) {
  extent(data, 16, 16 * sectorSize, 32);
  extent(data, 24, 16 * sectorSize, 48);
  tag(data, 2, sector);
}

function volumeDescriptors(
  sector: (at: number) => Buffer, label: string, setId: string, time: Buffer, length: number, count: number,
) {
  for (const [i, id] of ['BEA01', 'NSR02', 'TEA01'].entries()) sector(18 + i).write(id + '\x01', 1);
  anchor(sector(256), 256);
  for (const start of [32, 48]) {
    const pvd = sector(start);
    dstring(pvd, 24, 32, label);
    pvd.writeUInt16LE(1, 56);
    pvd.writeUInt16LE(1, 58);
    pvd.writeUInt16LE(2, 60);
    pvd.writeUInt16LE(2, 62);
    pvd.writeUInt32LE(1, 64);
    pvd.writeUInt32LE(1, 68);
    dstring(pvd, 72, 128, setId);
    pvd.write(charset, 201);
    pvd.write(charset, 265);
    time.copy(pvd, 376);
    pvd.write(implementation, 389);
    tag(pvd, 1, start);

    const info = sector(start + 1);
    info.writeUInt32LE(1, 16);
    info.write('*UDF LV Info', 21);
    info.writeUInt16LE(revision, 44);
    info.write(charset, 53);
    dstring(info, 116, 128, label);
    info.write(implementation, 353);
    tag(info, 4, start + 1);

    const physical = sector(start + 2);
    physical.writeUInt32LE(2, 16);
    physical.writeUInt16LE(1, 20); // allocated, partition number 0
    physical[24] = 2;
    physical.write('+NSR02', 25);
    physical.writeUInt32LE(1, 184); // read-only
    physical.writeUInt32LE(partition, 188);
    physical.writeUInt32LE(length, 192);
    physical.write(implementation, 197);
    tag(physical, 5, start + 2);

    const logical = sector(start + 3);
    logical.writeUInt32LE(3, 16);
    logical.write(charset, 21);
    dstring(logical, 84, 128, label);
    logical.writeUInt32LE(sectorSize, 212);
    domain(logical, 216);
    extent(logical, 248, sectorSize * 2, 0); // file set and terminator
    logical.writeUInt32LE(6, 264);
    logical.writeUInt32LE(1, 268);
    logical.write(implementation, 273);
    extent(logical, 432, sectorSize * 2, 64);
    logical.set([1, 6, 1, 0, 0, 0], 440); // type 1, volume 1, partition 0
    tag(logical, 6, start + 3, 446);

    const unallocated = sector(start + 4);
    unallocated.writeUInt32LE(4, 16);
    tag(unallocated, 7, start + 4, 24);
    tag(sector(start + 5), 8, start + 5);
  }

  const integrity = sector(64);
  time.copy(integrity, 16);
  integrity.writeUInt32LE(1, 28); // closed
  integrity.writeUInt32LE(18 + count, 40); // next unique ID
  integrity.writeUInt32LE(1, 72);
  integrity.writeUInt32LE(46, 76);
  integrity.writeUInt32LE(length, 84);
  integrity.write(implementation, 89);
  integrity.writeUInt32LE(count, 120);
  integrity.writeUInt32LE(3, 124);
  for (const offset of [128, 130, 132]) integrity.writeUInt16LE(revision, offset);
  tag(integrity, 9, 64, 134);
  tag(sector(65), 8, 65);

  const set = sector(partition);
  time.copy(set, 16);
  set.writeUInt16LE(3, 28);
  set.writeUInt16LE(3, 30);
  set.writeUInt32LE(1, 32);
  set.writeUInt32LE(1, 36);
  set.write(charset, 49);
  dstring(set, 112, 128, label);
  set.write(charset, 241);
  dstring(set, 304, 32, label);
  extent(set, 400, sectorSize, 2);
  domain(set, 416);
  tag(set, 256, 0);
  tag(sector(partition + 1), 8, 1);
}

function attribute(data: Buffer, offset: number, name: string, length: number) {
  data.writeUInt32LE(2048, offset);
  data[offset + 4] = 1;
  data.writeUInt32LE(length, offset + 8);
  data.writeUInt32LE(length - 48, offset + 12);
  data.write(name, offset + 17);
  data.writeUInt16LE(revision, offset + 40);
  const sum = data.subarray(offset, offset + 48).reduce((total, byte) => total + byte, 0);
  data.writeUInt16LE(sum, offset + 48);
}

function fileEntry(
  data: Buffer, location: number, id: number, start: number, size: number, time: Buffer, directory = false,
) {
  data.writeUInt16LE(4, 20); // strategy 4, single direct entry
  data.writeUInt16LE(1, 24);
  data[27] = directory ? 4 : 5;
  data.writeUInt16LE(0x210, 34); // contiguous, non-relocatable, short allocation
  data.fill(255, 36, 44);
  data.writeUInt32LE(directory ? 0x14a5 : 0x1084, 44);
  data.writeUInt16LE(id === 0 ? 3 : 1, 48);
  data.writeUInt32LE(size, 56);
  data.writeUInt32LE(blocks(size), 64);
  for (const offset of [72, 84, 96]) time.copy(data, offset);
  data.writeUInt32LE(1, 108);
  data.write(implementation, 129);
  data.writeUInt32LE(id, 160);
  data.writeUInt32LE(132, 168);
  data.writeUInt32LE(8, 172);
  data.writeUInt32LE(24, 192);
  data.writeUInt32LE(132, 196);
  tag(data.subarray(176), 262, location, 24);
  attribute(data, 200, '*UDF FreeEASpace', 52);
  attribute(data, 252, '*UDF DVD CGMS Info', 56);
  extent(data, 308, size, start);
  tag(data, 261, location, 316);
}

function identifier(data: Buffer, location: number, entry: number, name = '', directory = true) {
  data.writeUInt16LE(1, 16);
  data[18] = name ? (directory ? 2 : 0) : 10; // unnamed parent
  data[19] = name ? name.length + 1 : 0;
  extent(data, 20, sectorSize, entry);
  if (name) {
    data[38] = 8;
    data.write(name, 39);
  }
  tag(data, 257, location, data.length);
}

export function bridge(sources: Extent[], label: string) {
  // Partition blocks 0/1 contain the file set. Each directory has a file
  // entry and its listing. A DVD filename always occupies a 52-byte FID.
  const listingBytes = 40 + sources.length * 52;
  const firstEntry = 7 + blocks(listingBytes);
  const payload = partition + firstEntry + sources.length;
  const files = sources.map(({ name, size, sector }) => ({ name, size, sector: payload + sector }));
  const last = files.at(-1)!;
  const end = last.sector + blocks(last.size);
  const header = Buffer.alloc(payload * sectorSize);
  const sector = (at: number) => header.subarray(at * sectorSize, (at + 1) * sectorSize);
  const trailer = Buffer.alloc(sectorSize);
  anchor(trailer, end);

  const date = new Date();
  const time = Buffer.alloc(12);
  time.writeUInt16LE(0x1000, 0); // local time with UTC offset zero
  time.writeUInt16LE(date.getUTCFullYear(), 2);
  time.set([date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()], 4);
  const packed = ((date.getUTCFullYear() - 1980) << 25) | ((date.getUTCMonth() + 1) << 21) |
    (date.getUTCDate() << 16) | (date.getUTCHours() << 11) | (date.getUTCMinutes() << 5) | (date.getUTCSeconds() >> 1);
  const setId = (packed >>> 0).toString(16).toUpperCase().padStart(8, '0') + 'WORKSHOP' + label;
  iso9660(sector, files, end + 1, label, setId, date);
  volumeDescriptors(sector, label, setId, time, end - partition, files.length);

  const block = (at: number) => sector(partition + at);
  fileEntry(block(2), 2, 0, 3, 136, time, true);
  identifier(block(3).subarray(0, 40), 3, 2);
  identifier(block(3).subarray(40, 88), 3, 4, 'AUDIO_TS');
  identifier(block(3).subarray(88, 136), 3, 6, 'VIDEO_TS');
  fileEntry(block(4), 4, 16, 5, 40, time, true);
  identifier(block(5).subarray(0, 40), 5, 2);
  fileEntry(block(6), 6, 17, 7, listingBytes, time, true);
  const listing = header.subarray((partition + 7) * sectorSize);
  identifier(listing.subarray(0, 40), 7, 2);
  for (const [i, file] of files.entries()) {
    const offset = 40 + i * 52;
    const entry = firstEntry + i;
    identifier(listing.subarray(offset, offset + 52), 7 + Math.floor(offset / sectorSize), entry, file.name, false);
    fileEntry(block(entry), entry, 18 + i, file.sector - partition, file.size, time);
  }
  return { header, trailer, bytes: (end + 1) * sectorSize };
}
