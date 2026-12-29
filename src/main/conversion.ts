import { externalBuild, standardBuild } from './mediaProfile';
import { currentMediaTools, externalMediaActive } from './externalMedia';
import { Effect } from 'effect';
import { lstat, mkdir, readdir, realpath, chmod, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join } from 'node:path';
import type { ConversionKind, ConversionSelection, ConversionSource, ConversionTrack, VideoMode } from '$lib/bridge';
import { newId } from '$lib/project';
import { decodeJson } from './contracts';
import { appleEncoder, findHardwareEncoder, type HardwareEncoder } from './conversion-encoder';
import { attempt, errno, io, MediaProbeError } from './errors';
import { fileInput, MediaProbe, ProbeSchema } from './media';
import { publishExclusive } from './publish';
import { staging } from './resources';
import { localFile, runTool, type ToolRunner } from './tools';

const read = <T>(work: () => Promise<T>) => io(work, MediaProbeError);
const invalid = (message: string) => new MediaProbeError({ message });

interface Input {
  path: string;
  kind: ConversionKind;
  title?: number;
}

export interface ConversionPlan extends Input {
  source: ConversionSource;
  stamp: string;
}

// Restrict DVD probing to the selected local title set. Notice edits to the
// VOB files too, even when the containing folder's mtime has not changed.
async function snapshot(input: Input) {
  const paths: string[] = [];
  if (input.kind === 'dvd-folder') {
    const folder = basename(input.path).toUpperCase() === 'VIDEO_TS' ? input.path : join(input.path, 'VIDEO_TS');
    if (!(await lstat(folder)).isDirectory()) throw new Error('Choose a DVD folder containing VIDEO_TS.');
    const files = (await readdir(folder)).filter((file) => /\.(ifo|vob|bup)$/i.test(file)).sort();
    if (!files.some((name) => /^VIDEO_TS\.IFO$/i.test(name))) throw new Error('Missing VIDEO_TS.IFO.');
    paths.push(...files.map((file) => join(folder, file)));
  } else paths.push(input.path);
  const stamps = [];
  for (const path of paths) {
    const info = await lstat(path, { bigint: true });
    if (!info.isFile()) throw new Error('Choose regular files without symlinks.');
    stamps.push([path, info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join(':'));
  }
  return stamps.join('\n');
}

// Match Remux Studio's indexed DVD reads and explicit track mapping. Preserve
// short authored segments instead of letting the demuxer trim them.
function inputArgs(input: Input, preindex = true) {
  return input.kind === 'video' ? fileInput(input.path)
    : ['-f', 'dvdvideo', '-title', String(input.title), '-preindex', preindex ? '1' : '0', '-trim', '0', ...fileInput(input.path)];
}

const probe = Effect.fn('Workshop.probeTitle')(function* (input: Input, verify = false, indexed = true) {
  const scan = Effect.fn('Workshop.scanStreams')(function* (preindex: boolean) {
    const { stdout } = yield* runTool('ffprobe', [
      '-v', 'error', '-show_streams', '-show_format', '-show_chapters', '-of', 'json',
      ...(verify ? ['-count_packets'] : []), ...inputArgs(input, preindex),
    ], { timeoutMs: verify || input.kind !== 'video' ? 3_600_000 : 120_000 });
    return yield* decodeJson(ProbeSchema, stdout);
  });
  const result = yield* scan(indexed);
  const tracks: ConversionTrack[] = [];
  for (const stream of result.streams) {
    const type = stream.codec_type;
    if (stream.disposition?.attached_pic || (type !== 'video' && type !== 'audio' && type !== 'subtitle')) continue;
    if (verify && !(Number(stream.nb_read_packets) > 0))
      return yield* invalid(`Output ${type} track ${stream.index} contains no packets.`);
    const codec = stream.codec_name ?? 'unknown';
    const bits = Number(stream.bits_per_raw_sample ?? stream.bits_per_sample);
    const target = codec === 'mov_text' ? 'subrip'
      : codec === 'pcm_dvd' || codec === 'pcm_bluray' ? (bits === 16 ? 'pcm_s16le' : 'pcm_s24le') : codec;
    tracks.push({
      type, codec, target, index: stream.index, width: stream.width, height: stream.height, channels: stream.channels,
      language: stream.tags?.language ?? 'und', isDefault: !!stream.disposition?.default, forced: !!stream.disposition?.forced,
      hdr: ['smpte2084', 'arib-std-b67'].includes(stream.color_transfer ?? ''),
    });
  }
  // With a single chapter, indexed DVD reads can omit format.duration.
  // In that case take only the duration from the IFO-based read.
  const duration = Number(result.format.duration ??
    (input.kind !== 'video' ? (yield* scan(!indexed)).format.duration : undefined));
  const chapters = (result.chapters ?? []).map((chapter) => Number(chapter.start_time));
  if (!Number.isFinite(duration) || duration <= 0 || !tracks.some((track) => track.type === 'video')
      || chapters.some((start) => !Number.isFinite(start)))
    return yield* invalid('No playable title with a known duration. Check the file or DVD title number.');
  return { tracks, duration, chapters, startTime: Number(result.format.start_time ?? 0) };
});

export const prepareConversion = Effect.fn('Workshop.prepareConversion')(function* (
  path: string, kind: ConversionKind, title: number, indexed = true,
) {
  const file = yield* read(() => kind === 'dvd-folder' ? realpath(path) : localFile(path));
  if (kind === 'dvd-iso' && extname(file).toLowerCase() !== '.iso') return yield* invalid('Choose a DVD ISO image.');
  if (kind !== 'video' && (!Number.isInteger(title) || title < 1 || title > 99)) return yield* invalid('Choose DVD title 1–99.');
  const input = { kind, path: file, title: kind === 'video' ? undefined : title };
  const stamp = yield* read(() => snapshot(input));
  const info = yield* probe(input, false, indexed);
  if (stamp !== (yield* read(() => snapshot(input)))) return yield* invalid('The source changed. Open it again.');
  const name = kind === 'dvd-folder'
    ? basename(file).toUpperCase() === 'VIDEO_TS' ? basename(dirname(file)) : basename(file)
    : basename(file, extname(file));
  return { ...input, stamp, source: { id: newId(), name, title: input.title, ...info } };
});

const durationTolerance = (seconds: number) => Math.min(3, Math.max(0.25, seconds * 0.002));

const thumbnail = Effect.fn('Workshop.conversionThumbnail')(function* (plan: ConversionPlan) {
  return yield* Effect.scoped(Effect.gen(function* () {
    const folder = yield* staging(join(tmpdir(), 'workshop-frame-'), MediaProbeError);
    const file = join(folder, 'frame.jpg');
    const seek = ['-ss', String(Math.min(3, plan.source.duration / 5))];
    // DVD navigation cannot seek reliably before opening a title.
    yield* runTool('ffmpeg', [
      '-nostdin', '-v', 'error', '-n',
      ...(plan.title ? [...inputArgs(plan, false), ...seek] : [...seek, ...inputArgs(plan)]),
      '-map', '0:V:0', '-frames:v', '1', '-threads:v', '1',
      '-vf', 'scale=320:180:force_original_aspect_ratio=decrease:reset_sar=1', file,
    ], { timeoutMs: 30_000 });
    return 'data:image/jpeg;base64,' + (yield* read(() => readFile(file))).toString('base64');
  }));
});

type ReadAsset = (path: string) => Effect.Effect<NonNullable<ConversionSource['asset']>, Error, MediaProbe | ToolRunner>;

export const scanConversions = Effect.fn('Workshop.scanConversions')(function* (
  kind: ConversionKind, paths: string[], importMedia?: ReadAsset,
) {
  const plans: ConversionPlan[] = [];
  const warnings: string[] = [];
  const videos = kind === 'video';
  if (!videos && externalBuild && externalMediaActive() && currentMediaTools().current?.dvdReader === false)
    return yield* invalid('Choose FFmpeg and FFprobe with dvdvideo support in Advanced media tools to read DVD titles.');
  const readAsset = importMedia ?? (yield* MediaProbe).read;
  // DVD title numbers are contiguous. Only an explicit end-of-directory
  // response ends a scan normally. A broken title must not hide later ones.
  for (let i = 0; i < (videos ? paths.length : 99); i++) {
    const path = paths[videos ? i : 0]!;
    const title = i + 1;
    const result = yield* Effect.result(prepareConversion(path, kind, title, false));
    if (result._tag === 'Failure') {
      const error = result.failure;
      if (!videos) {
        if (error._tag !== 'ToolExitError') {
          if (error._tag !== 'MediaProbeError' || !error.message.startsWith('No playable title')) return yield* error;
        } else if (/Title \d+ not found|title out of range/i.test(error.stderr)) break;
        else if (!/Title \d+ has invalid headers/i.test(error.stderr)) {
          if (/Unknown input format|Unknown format/i.test(error.stderr))
            return yield* invalid('Install FFmpeg and FFprobe with dvdvideo support to read DVD titles.');
          return yield* invalid('Cannot read DVD title ' + title + '. Choose an unprotected DVD folder or ISO.');
        }
      }
      warnings.push((videos ? basename(path) : 'Title ' + title) + ' — ' + error.message);
      continue;
    }
    const plan: ConversionPlan = result.success;
    if (videos) {
      const asset = yield* Effect.result(readAsset(plan.path));
      if (asset._tag === 'Failure') {
        warnings.push(basename(path) + ' — ' + asset.failure.message);
        continue;
      }
      plan.source.asset = asset.success;
    }
    plan.source.thumbnail = yield* thumbnail(plan).pipe(Effect.catch(() => Effect.succeed(undefined)));
    plans.push(plan);
  }
  if (!plans.length) return yield* invalid(warnings.join('\n') || 'No playable titles. Choose an unprotected DVD.');
  return { plans, warnings };
});

// Container field labels disagree across formats and can miss a change mid-title.
// Inspect every decoded frame without retaining the full frame list.
const scanFields = Effect.fn('Workshop.scanFields')(function* (input: Input, index: number) {
  const orders = new Set<'progressive' | 'tff' | 'bff'>();
  let count = 0;
  let unknown = false;
  yield* runTool('ffprobe', [
    '-v', 'error', '-select_streams', String(index), '-show_frames',
    '-show_entries', 'frame=interlaced_frame,top_field_first', '-of', 'compact',
    ...inputArgs(input),
  ], {
    timeoutMs: 24 * 3_600_000,
    onStdoutLine(line) {
      if (!line.startsWith('frame|')) return;
      const flags = /\|interlaced_frame=([01])\|top_field_first=([01])(?:\||$)/.exec(line);
      if (!flags) { unknown = true; return; }
      orders.add(flags[1] === '0' ? 'progressive' : flags[2] === '1' ? 'tff' : 'bff');
      count++;
    },
  });
  const [order] = orders;
  if (!order || unknown || orders.size > 1)
    return yield* invalid('Mixed or unknown frame scan order. Choose Copy original to preserve the video.');
  return { order, count };
});

// A dropped track can own the container's tail. Only rescan on a mismatch,
// and stream packet timestamps so a feature film never fills the stdout buffer.
const selectedDuration = Effect.fn('Workshop.selectedDuration')(function* (
  plan: ConversionPlan, selected: number[], actual: number,
) {
  const { source } = plan;
  if (selected.length === source.tracks.length ||
      Math.abs(actual - source.duration) <= durationTolerance(source.duration)) return source.duration;

  const ends = new Map<number, number>();
  yield* runTool('ffprobe', [
    '-v', 'error', '-show_packets', '-show_entries', 'packet=stream_index,pts_time,duration_time',
    '-of', 'csv=p=0', ...inputArgs(plan),
  ], {
    onStdoutLine(line) {
      const [stream, pts, length] = line.split(',', 3);
      const index = Number(stream);
      if (!selected.includes(index) || !Number.isFinite(Number(pts))) return;
      const end = Number(pts) + (Number(length) || 0);
      ends.set(index, Math.max(ends.get(index) ?? -Infinity, end));
    },
  });
  const duration = Math.max(...ends.values()) - source.startTime;
  if (ends.size !== selected.length || !Number.isFinite(duration) || duration <= 0)
    return yield* invalid('Cannot verify the length of the selected tracks.');
  return duration;
});

export function verifyConversion(source: ConversionSource, expected: ConversionTrack[],
  actual: Pick<ConversionSource, 'duration' | 'tracks' | 'chapters'>) {
  if (actual.tracks.length !== expected.length) throw new Error('Output track count changed.');
  for (const [index, track] of expected.entries()) {
    const result = actual.tracks[index]!;
    if (track.type !== result.type || track.target !== result.codec || track.language !== result.language
        || track.isDefault !== result.isDefault || track.forced !== result.forced
        || track.width !== result.width || track.height !== result.height || track.channels !== result.channels
        || track.hdr !== result.hdr)
      throw new Error('Output verification failed for source track ' + track.index + '.');
  }
  if (Math.abs(actual.duration - source.duration) > durationTolerance(source.duration))
    throw new Error('Output duration differs from the selected tracks.');
  if (actual.chapters.length !== source.chapters.length ||
      source.chapters.some((time, i) => Math.abs(time - actual.chapters[i]!) > 0.15))
    throw new Error('Output chapter markers changed.');
}

const validateTracks = Effect.fn('Workshop.validateTracks')(function* (
  plan: ConversionPlan, selected: number[], mode: VideoMode,
) {
  const tracks = plan.source.tracks.filter((track) => selected.includes(track.index));
  if (new Set(selected).size !== selected.length || tracks.length !== selected.length ||
      tracks.filter((track) => track.type === 'video').length !== 1)
    return yield* invalid('Select one video and any available audio or subtitle tracks.');
  if (mode !== 'copy' && tracks.some((track) => track.hdr))
    return yield* invalid('Use stream copy for HDR video.');
  if (mode === 'hevc' && process.platform !== 'darwin')
    return yield* invalid('HEVC encoding requires Apple VideoToolbox on macOS.');
  return tracks;
});

export const conversionBatch = Effect.fn('Workshop.conversionBatch')(function* (
  plans: ConversionPlan[], items: ConversionSelection[], mode: VideoMode,
) {
  const batch = [];
  const seen = new Set<string>();
  for (const item of items) {
    const plan = plans.find((candidate) => candidate.source.id === item.id);
    if (!plan || seen.has(item.id)) return yield* invalid('Choose each source once from the current batch.');
    seen.add(item.id);
    yield* validateTracks(plan, item.tracks, mode);
    batch.push({ plan, selected: item.tracks });
  }
  if (!batch.length) return yield* invalid('Choose at least one source.');
  return batch;
});

const checkDestination = Effect.fn('Workshop.checkDestination')(function* (destination: string) {
  const exists = yield* read(() => lstat(destination).then(() => true, (error) => {
    if (errno(error) !== 'ENOENT') throw error;
    return false;
  }));
  if (exists) return yield* invalid('File or folder already exists. Choose a different name.');
});

const checkSource = Effect.fn('Workshop.checkSource')(function* (plan: ConversionPlan) {
  if (plan.stamp !== (yield* read(() => snapshot(plan)))) return yield* invalid('The source changed. Open it again.');
});

type Report = (progress: number, line: string) => void;
type Published = (path: string) => void;

export const convert = Effect.fn('Workshop.convert')(function* (
  plan: ConversionPlan, selected: number[], mode: VideoMode, destination: string,
  report: Report, published: Published,
  hardware: Effect.Effect<HardwareEncoder | undefined, never, ToolRunner> = findHardwareEncoder(),
) {
  const tracks = yield* validateTracks(plan, selected, mode);
  if (extname(destination).toLowerCase() !== '.mkv') return yield* invalid('Choose a new .mkv filename.');
  yield* checkDestination(destination);
  const target = mode === 'hevc' ? 'hevc' : 'h264';
  const label = target === 'hevc' ? 'HEVC' : 'H.264';
  const expected = tracks.map((track) => mode !== 'copy' && track.type === 'video' ? { ...track, target } : track);
  return yield* Effect.scoped(Effect.gen(function* () {
    yield* checkSource(plan);
    // The title browser reads the IFO duration quickly. Index only exported
    // titles to get precise chapter timing without scanning the whole disc.
    if (plan.title) {
      report(0, 'Indexing DVD title ' + plan.title);
      const indexed = yield* probe(plan);
      if (JSON.stringify(indexed.tracks) !== JSON.stringify(plan.source.tracks))
        return yield* invalid('DVD tracks changed during indexing. Open the disc again.');
      plan = { ...plan, source: { ...plan.source, ...indexed } };
    }
    const { source } = plan;
    const folder = yield* staging(join(dirname(destination), '.media-workshop-'), MediaProbeError);
    // Exercise the exact no-replace primitive on this volume before a long encode.
    const marker = join(folder, 'probe');
    yield* read(() => writeFile(marker, '', { flag: 'wx', mode: 0o600 }));
    yield* attempt(() => publishExclusive(marker, marker + '.moved', 'MKV on this volume'), MediaProbeError);
    const file = join(folder, 'verified.mkv');
    const args = [
      '-nostdin', '-v', 'error', '-xerror', '-n', '-progress', 'pipe:2', '-nostats',
      '-noautorotate', ...inputArgs(plan),
      ...tracks.flatMap((track) => ['-map', '0:' + track.index]), '-map_chapters', '0', '-c', 'copy',
    ];
    expected.forEach((track, i) => {
      if (track.target !== track.codec && track.type !== 'video') args.push('-c:' + i, track.target);
      const flags = [track.isDefault && 'default', track.forced && 'forced'].filter(Boolean);
      args.push('-disposition:' + i, flags.join('+') || '0');
    });
    const video = tracks.find((track) => track.type === 'video')!;
    if (mode !== 'copy') report(0, 'Checking video frame order');
    const fields = mode !== 'copy' ? yield* scanFields(plan, video.index) : undefined;
    if (mode === 'hevc' && fields?.order !== 'progressive')
      return yield* invalid('Apple HEVC needs progressive video. Choose Copy original or H.264 to keep interlaced fields.');
    const appleOnly = standardBuild && !externalMediaActive();
    if (appleOnly && (mode === 'software' || (fields && fields.order !== 'progressive')))
      return yield* invalid('Standard requires progressive video for Apple encoding. Choose Copy original to preserve the fields or select external media tools.');
    const software = ['-c:v', 'libx264', '-crf', '20', '-preset', 'medium', '-threads:v', '2'];
    if (fields && fields.order !== 'progressive')
      software.push('-flags:v', '+ilme+ildct', '-x264-params', fields.order + '=1');
    const write = Effect.fn('Workshop.writeConversion')(function* (encoder?: HardwareEncoder) {
      const codec = fields ? encoder?.args ?? software : [];
      const action = fields ? 'Encoding ' + label + ' with ' + (encoder?.name ?? 'libx264') : 'Copying video';
      report(0.01, action + ' to ' + basename(destination));
      let percent = 0;
      yield* runTool('ffmpeg', [...args, ...codec, '-default_mode', 'passthrough', file], {
        timeoutMs: 24 * 3_600_000,
        onLog(line) {
          const match = /^out_time_us=(\d+)$/.exec(line);
          if (!match) return;
          const next = Math.min(90, Math.floor(Number(match[1]) * 0.00009 / source.duration));
          if (next > percent) report((percent = next) / 100, action + ' · ' + next + '%');
        },
      });
      report(0.92, 'Checking tracks, duration and chapters');
      yield* read(() => chmod(file, 0o600));
      const actual = yield* probe({ kind: 'video', path: file }, true);
      const duration = yield* selectedDuration(plan, selected, actual.duration);
      yield* attempt(() => verifyConversion({ ...source, duration }, expected, actual), MediaProbeError);
      if (fields) {
        const output = actual.tracks.find((track) => track.type === 'video')!;
        const encoded = yield* scanFields({ path: file, kind: 'video' }, output.index);
        if (encoded.order !== fields.order || encoded.count !== fields.count)
          return yield* invalid(label + ' changed the frame count or field order. Choose Copy original.');
      }
    });
    const encoder = mode === 'h264' && fields?.order === 'progressive' ? yield* hardware : undefined;
    if (appleOnly && mode === 'h264' && !encoder)
      return yield* invalid('Apple H.264 encoding is unavailable. Choose Copy original or select external media tools.');
    if (mode === 'hevc') {
      // Never silently deliver AVC for an explicit HEVC request.
      yield* write(appleEncoder('hevc', 70));
    } else if (encoder) {
      // Never retry interruptions, source changes or publication conflicts.
      const result = yield* Effect.result(write(encoder));
      if (result._tag === 'Failure') {
        if (appleOnly || result.failure._tag === 'CancelledError') return yield* result.failure;
        yield* checkSource(plan);
        yield* read(() => rm(file, { force: true }));
        report(0, encoder.name + ' failed. Retrying with libx264.');
        yield* write();
      }
    } else yield* write();
    yield* checkSource(plan);
    yield* attempt(() => {
      publishExclusive(file, destination, 'MKV');
      published(destination);
    }, MediaProbeError);
    return destination;
  }));
});

export const convertBatch = Effect.fn('Workshop.convertBatch')(function* (
  batch: { plan: ConversionPlan; selected: number[]; filename: string }[],
  mode: VideoMode, destination: string, report: Report, published: Published,
) {
  if (batch.length === 1) return yield* convert(batch[0]!.plan, batch[0]!.selected, mode, destination, report, published);
  yield* checkDestination(destination);
  return yield* Effect.scoped(Effect.gen(function* () {
    const work = yield* staging(join(dirname(destination), '.media-workshop-'), MediaProbeError);
    const folder = join(work, 'batch');
    yield* read(() => mkdir(folder, { mode: 0o700 }));
    const hardware = yield* Effect.cached(findHardwareEncoder());
    for (const [index, item] of batch.entries()) {
      const prefix = (index + 1) + ' of ' + batch.length + ' · ' + item.filename;
      yield* convert(item.plan, item.selected, mode, join(folder, item.filename),
        (progress, line) => report((index + progress) / batch.length, prefix + ' · ' + line),
        () => {}, hardware,
      ).pipe(Effect.mapError((error) => invalid(prefix + ' — ' + error.message)));
    }
    for (const { plan } of batch) yield* checkSource(plan);
    yield* attempt(() => {
      publishExclusive(folder, destination, 'MKV folder');
      published(destination);
    }, MediaProbeError);
    return destination;
  }));
});
