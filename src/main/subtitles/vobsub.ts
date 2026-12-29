import { writeFile } from 'node:fs/promises';
import { Effect, Schema } from 'effect';
import { subtitleLanguage } from '$lib/subtitleLanguage';
import { validation } from '$lib/subtitles/errors';
import { fileIo } from './files';
import { resolveTool, type Processes, type Runtime } from './process';

const metadata = Schema.fromJsonString(Schema.Struct({
  streams: Schema.Array(Schema.Struct({
    width: Schema.optional(Schema.Int), height: Schema.optional(Schema.Int),
    extradata: Schema.optional(Schema.String),
  })),
}));
const packets = Schema.fromJsonString(Schema.Struct({
  packets: Schema.Array(Schema.Struct({ pts_time: Schema.String, pos: Schema.String })),
}));

function indexHeader(json: string, language?: string) {
  const stream = Schema.decodeUnknownSync(metadata)(json).streams[0];
  if (!stream) throw new Error('Missing DVD subtitle stream.');
  // FFprobe reports the codec private block as hex plus a printable column.
  const hex = (stream.extradata ?? '').split('\n').map(line =>
    line.slice(10, 49).replace(/ /g, '')).join('');
  const extra = Buffer.from(hex, 'hex').toString('ascii');
  const size = /^size:\s*(\d+x(?:480|576))\s*$/im.exec(extra)?.[1]
    ?? (stream.width && [480, 576].includes(stream.height ?? 0) ? stream.width + 'x' + stream.height : undefined);
  if (!size) throw new Error('No valid DVD subtitle dimensions in the source.');
  const palette = /^palette:\s*((?:[a-f\d]{6},\s*){15}[a-f\d]{6})\s*$/im.exec(extra)?.[1];
  const code = subtitleLanguage(language ?? '');
  return ['# VobSub index file, v7 (do not modify this line!)', 'size: ' + size,
    ...(palette ? ['palette: ' + palette] : []), 'langidx: 0', 'id: ' + (code.length === 2 ? code : '--') + ', index: 0'];
}

function indexRows(json: string) {
  const rows = Schema.decodeUnknownSync(packets)(json).packets;
  if (!rows.length) throw new Error('The DVD subtitle stream is empty.');
  let previous = -1;
  return rows.map(packet => {
    const ms = Math.round(Number(packet.pts_time) * 1000);
    const sector = Math.floor(Number(packet.pos) / 2048) * 2048;
    if (!Number.isSafeInteger(ms) || ms < 0 || !Number.isSafeInteger(sector) || sector <= previous)
      throw new Error('Could not index DVD subtitle packets without losing timing.');
    previous = sector;
    const time = [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
      .map(value => String(value).padStart(2, '0')).join(':') + ':' + String(ms % 1000).padStart(3, '0');
    return 'timestamp: ' + time + ', filepos: ' + sector.toString(16).padStart(9, '0');
  });
}

// FFmpeg writes the DVD private stream. Index the actual muxed sectors so
// file positions also work for cues spanning multiple MPEG program packs.
export const indexVobSub = Effect.fn('Media.indexVobSub')(function* (
  processes: Processes, runtime: Runtime, input: string, stream: number, sub: string, idx: string, signal: AbortSignal, language?: string,
) {
  const probe = yield* resolveTool(runtime, 'ffprobe');
  const options = ['-v', 'error', '-protocol_whitelist', 'file', '-of', 'json'];
  const source = yield* processes.run(probe, [...options, '-select_streams', String(stream),
    '-show_entries', 'stream=width,height,extradata', '-show_data', '-i', input], { signal });
  const output = yield* processes.run(probe, [...options, '-f', 'mpeg', '-select_streams', 's:0',
    '-show_entries', 'packet=pts_time,pos', '-i', sub], { signal });
  const text = yield* validation(() => [...indexHeader(source.stdout.toString(), language), ...indexRows(output.stdout.toString())].join('\n') + '\n');
  yield* fileIo(() => writeFile(idx, text, { flag: 'wx' }));
});
