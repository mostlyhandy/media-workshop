import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';

export interface Picture {
  stream: number;
  start: number; // relative 90 kHz presentation clock
  end?: number; // absent for a forced, indefinite menu overlay
  attributes: Buffer;
  render: () => Promise<Buffer>;
}

const sector = 2048;
// A pack at the DVD program mux rate (10.08 Mbps), in 27 MHz ticks.
const transfer = Math.ceil(sector * 8 * 27_000_000 / 10_080_000);
const lead = 45000;
const bufferKiB = 58;

function clock(pack: Buffer) {
  const bits = pack.readUIntBE(4, 6);
  const high = Math.floor(bits / 2 ** 43) & 7;
  const mid = Math.floor(bits / 2 ** 27) & 32767;
  const low = (bits >>> 11) & 32767;
  return ((high * 32768 + mid) * 32768 + low) * 300 + ((bits >>> 1) & 511);
}

function setClock(pack: Buffer, value: number) {
  const base = Math.floor(value / 300);
  pack.writeUIntBE(0x440004000401 + Math.floor(base / 2 ** 30) * 2 ** 43 +
    ((base >>> 15) & 32767) * 2 ** 27 + (base & 32767) * 2048 + value % 300 * 2, 4, 6);
}

function timestamp(pack: Buffer, offset: number) {
  return ((pack[offset]! >> 1) & 7) * 2 ** 30 +
    (pack.readUInt16BE(offset + 1) >> 1) * 32768 + (pack.readUInt16BE(offset + 3) >> 1);
}

function padding(pack: Buffer, start: number) {
  pack.writeUInt32BE(0x1be, start);
  pack.writeUInt16BE(sector - start - 6, start + 4);
}

// dvdauthor consumes this padding pack and remaps picture and highlight
// palette indices into the PGC's CLUT. It occupies no space on the disc.
function metadata(picture: Picture, origin: number) {
  const pack = Buffer.alloc(sector, 0xff);
  padding(pack, 14);
  pack.write('dvdauthor-data\0', 20, 'ascii');
  pack.set([2, 1, 0x20 + picture.stream], 35);
  pack.writeUInt32BE(origin + picture.start, 38);
  pack.writeUInt32BE(picture.end === undefined ? 0xffffffff : origin + picture.end, 42);
  pack.set(picture.attributes, 46);
  return pack;
}

// PRIVATE_STREAM_1 carries a substream id in every PES. Only the first
// fragment carries PTS and the subpicture decoder buffer declaration.
function* packets(spu: Buffer, stream: number, pts: number) {
  for (let offset = 0; offset < spu.length;) {
    const pack = Buffer.alloc(sector, 0xff);
    pack.writeUInt32BE(0x1bd, 14);
    pack[20] = 0x81;
    pack[21] = offset ? 0 : 0x81;
    const header = offset ? 0 : 8;
    if (!offset) {
      pack[23] = 0x21 | ((pts >>> 30) << 1);
      pack.writeUInt16BE(((pts >>> 15) & 32767) * 2 + 1, 24);
      pack.writeUInt16BE((pts & 32767) * 2 + 1, 26);
      pack.set([0x1e, 0x60, bufferKiB], 28);
    }
    const capacity = sector - 24 - header;
    const count = Math.min(spu.length - offset, capacity);
    const spare = capacity - count;
    const stuffing = spare < 6 ? spare : 0;
    pack[22] = header + stuffing;
    const data = 24 + pack[22];
    pack[data - 1] = 0x20 + stream;
    spu.copy(pack, data, offset, offset + count);
    pack.writeUInt16BE(data + count - 20, 18);
    if (spare >= 6) padding(pack, data + count);
    offset += count;
    yield pack;
  }
}

export async function multiplex(input: string, output: string, pictures: Picture[], signal?: AbortSignal) {
  let origin: number | undefined;
  let pending = 0;
  let next = 0;
  let afterNav = false;
  let header: Buffer | undefined;
  const queued = new Map<number, { pts: number; bytes: number }[]>();

  // Insert in decode order, borrowing slack between packs and paying back
  // any clock displacement at the next gap. Never split a NAV/video pair.
  async function* insert(until: number) {
    if (origin === undefined || !header) return;
    while (pending < pictures.length) {
      const picture = pictures[pending]!;
      const pts = origin + picture.start;
      const earliest = (pts - lead) * 300;
      if (earliest > until) break;
      if (origin + (picture.end ?? picture.start) >= 0xffffffff)
        throw new Error('Subtitle exceeds the DVD authoring clock range.');
      signal?.throwIfAborted();
      const spu = await picture.render();
      next = Math.max(next, earliest);
      // Several short cues may be in flight for the selected track. A
      // decoder must hold each complete SPU until its presentation time.
      const buffer = (queued.get(picture.stream) ?? []).filter(entry => entry.pts * 300 > next);
      buffer.push({ pts, bytes: spu.length });
      if (buffer.reduce((sum, entry) => sum + entry.bytes, 0) > bufferKiB * 1024)
        throw new Error('These subtitles exceed the DVD decoder buffer. Shorten the text or space the cues farther apart.');
      queued.set(picture.stream, buffer);
      const info = metadata(picture, origin);
      header.copy(info);
      setClock(info, next);
      yield info;
      for (const pack of packets(spu, picture.stream, pts)) {
        header.copy(pack);
        setClock(pack, next);
        next += transfer;
        if (next >= pts * 300) throw new Error('DVD subtitle data would arrive after its presentation time.');
        yield pack;
      }
      pending++;
    }
  }

  async function* mux(source: AsyncIterable<Buffer>) {
    let tail = Buffer.alloc(0);
    for await (const chunk of source) {
      signal?.throwIfAborted();
      const bytes = tail.length ? Buffer.concat([tail, chunk]) : chunk;
      let start = 0;
      let pos = 0;
      for (; pos + sector <= bytes.length; pos += sector) {
        const pack = bytes.subarray(pos, pos + sector);
        if (pack.readUInt32BE() !== 0x1ba || pack.readUInt32BE(10) !== 0x0189c3f8)
          throw new Error('Expected DVD-rate MPEG-2 packs from the film encoder.');
        const scr = clock(pack);
        const id = pack[17];
        if (!header) {
          if (id !== 0xbb) throw new Error('Missing initial DVD navigation pack.');
          header = Buffer.from(pack.subarray(0, 14));
        }
        if (origin !== undefined && !afterNav && pending < pictures.length &&
          (origin + pictures[pending]!.start - lead) * 300 <= scr) {
          if (pos > start) yield bytes.subarray(start, pos);
          yield* insert(scr);
          start = pos;
        }
        if (id === 0xe0 && origin === undefined && (pack[21]! & 0x80)) origin = timestamp(pack, 23);
        afterNav = id === 0xbb;
        if (next > scr) {
          if (next - scr > 27_000_000 / 10)
            throw new Error('DVD subtitles exceed the available multiplexing bandwidth.');
          if ((id === 0xe0 || id === 0xbd || id === 0xc0) && (pack[21]! & 0x80)) {
            const deadline = timestamp(pack, pack[21]! & 0x40 ? 28 : 23);
            if (next + transfer >= deadline * 300)
              throw new Error('DVD subtitle insertion would delay video or audio decoding.');
          }
          setClock(pack, next);
        }
        next = Math.max(next, scr) + transfer;
      }
      if (pos > start) yield bytes.subarray(start, pos);
      tail = Buffer.from(bytes.subarray(pos));
    }
    if (tail.length || origin === undefined || afterNav) throw new Error('Incomplete DVD program stream.');
    yield* insert(Infinity);
  }
  await pipeline(createReadStream(input, { highWaterMark: 512 * 1024 }), mux,
    createWriteStream(output, { flags: 'wx' }), { signal });
}
