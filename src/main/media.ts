import { standardBuild } from './mediaProfile';
import { appleInspect } from './apple';
import { createHash } from 'node:crypto';
import { basename, extname, join, relative, isAbsolute, sep } from 'node:path';
import { chmod, mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { Context, Effect, Layer, Schema } from 'effect';
import { compileFilmTimeline, mediaAssetId, subtitleAssetId } from '$lib/services/filmTimeline';
import { microseconds, type CompiledFilmTimeline } from '$lib/types/filmComposition.types';
import type {
  WorkspaceMediaAsset,
  WorkspaceFilm,
  WorkspaceSubtitleAsset,
} from '$lib/types/workspaceComposition.types';
import { dvdRate } from '$lib/dvd';
import { newId, type Project } from '$lib/project';
import { projectSubtitles, readSrt, type CueSet } from '$lib/subtitles';
import { localFile, runTool } from './tools';
import { decodeJson } from './contracts';
import { MediaProbeError, attempt, failure, io } from './errors';
import { publishArtifact } from './storage';
import { openedFile, staging } from './resources';

const optionalText = Schema.optional(Schema.String);
const optionalInt = Schema.optional(Schema.Int);
export const ProbeSchema = Schema.Struct({
  streams: Schema.Array(Schema.Struct({
    index: Schema.Int,
    codec_type: optionalText,
    codec_name: optionalText,
    width: optionalInt,
    height: optionalInt,
    channels: optionalInt,
    sample_rate: optionalText,
    bits_per_raw_sample: optionalText,
    bits_per_sample: optionalInt,
    color_transfer: optionalText,
    nb_read_packets: optionalText,
    duration: optionalText,
    avg_frame_rate: optionalText,
    bit_rate: optionalText,
    display_aspect_ratio: optionalText,
    side_data_list: Schema.optional(Schema.Array(Schema.Struct({ rotation: Schema.optional(Schema.Finite) }))),
    tags: Schema.optional(Schema.Struct({ language: optionalText })),
    disposition: Schema.optional(Schema.Struct({ default: optionalInt, forced: optionalInt, attached_pic: optionalInt })),
  })),
  chapters: Schema.optional(Schema.Array(Schema.Struct({
    start_time: Schema.String, tags: Schema.optional(Schema.Struct({ title: optionalText })),
  }))),
  format: Schema.Struct({ start_time: optionalText, duration: optionalText }),
});

const mediaIo = <A>(operation: () => PromiseLike<A>) => io(operation, MediaProbeError);
const mediaFailure = (message: string) => new MediaProbeError({ message });

const textCodecs = new Set(['subrip', 'ass', 'ssa', 'mov_text', 'webvtt', 'text', 'sami', 'microdvd']);
export const fileInput = (path: string): string[] => ['-protocol_whitelist', 'file', '-i', path];

export const fingerprint = Effect.fn('MediaProbe.fingerprint')(function* (path: string) {
  return yield* Effect.scoped(Effect.gen(function* () {
    const file = yield* openedFile(path, 'r', MediaProbeError);
    const before = yield* mediaIo(() => file.stat());
    const size = Buffer.alloc(8);
    size.writeBigUInt64LE(BigInt(before.size));
    const hash = createHash('sha256').update('NVC_MEDIA_FINGERPRINT_V1\0').update(size);
    const sample = 1_048_576;
    if (before.size < sample * 3) hash.update(yield* mediaIo(() => file.readFile()));
    else
      for (const offset of [0, Math.floor((before.size - sample) / 2), before.size - sample]) {
        const chunk = Buffer.alloc(sample);
        let read = 0;
        while (read < sample) {
          const { bytesRead } = yield* mediaIo(() => file.read(chunk, read, sample - read, offset + read));
          if (!bytesRead) return yield* mediaFailure('Original changed while it was being checked.');
          read += bytesRead;
        }
        hash.update(chunk);
      }
    const after = yield* mediaIo(() => file.stat());
    if (after.size !== before.size || after.mtimeMs !== before.mtimeMs)
      return yield* mediaFailure('Original changed while it was being checked.');
    return hash.digest('hex');
  }));
});

export const inspectMedia = Effect.fn('MediaProbe.inspect')(function* (path: string, signal?: AbortSignal) {
  const result = yield* runTool(
    'ffprobe',
    ['-v', 'error', '-protocol_whitelist', 'file', '-show_streams', '-show_format', '-of', 'json', path],
    { signal, timeoutMs: 30_000 },
  );
  return yield* decodeJson(ProbeSchema, result.stdout).pipe(
    Effect.mapError((cause) => new MediaProbeError(failure(cause))),
  );
});

export const mediaDuration = Effect.fn('MediaProbe.duration')(function* (path: string) {
  const file = yield* mediaIo(() => localFile(path));
  if (standardBuild) {
    const native = yield* Effect.result(appleInspect(file));
    if (native._tag === 'Success') return native.success.durationUs;
  }
  const { format } = yield* inspectMedia(file);
  const duration = Math.round(Number(format.duration) * 1_000_000);
  if (!Number.isSafeInteger(duration) || duration <= 0)
    return yield* mediaFailure('The selected media has no usable duration.');
  return duration;
});

export const makePreviewVideo = Effect.fn('ThumbnailService.previewVideo')(function* (
  source: string | { dvdFolder: string; menuPgc: number },
  destination: string,
  audio: number | null | 'first',
  signal?: AbortSignal,
) {
  const input = typeof source === 'string'
    ? fileInput(source)
    : [
        '-f', 'dvdvideo', '-menu', '1', '-menu_vts', '0', '-pgc', String(source.menuPgc), '-pg', '1',
        ...fileInput(source.dvdFolder),
      ];
  yield* runTool(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      ...input,
      '-map',
      '0:V:0',
      ...(audio === null ? ['-an'] : ['-map', audio === 'first' ? '0:a:0?' : `0:${audio}`]),
      '-vf',
      "scale=w='min(720,iw)':h='max(2,trunc(ow/dar/2)*2)',setsar=1",
      '-c:v',
      'libvpx',
      '-threads',
      '2',
      '-deadline',
      'realtime',
      '-cpu-used',
      '8',
      '-crf',
      '18',
      '-b:v',
      '1M',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'libopus',
      destination,
    ],
    { signal },
  );
});

export const probeMedia = Effect.fn('MediaProbe.read')(function* (raw: string, signal?: AbortSignal) {
  const path = yield* mediaIo(() => localFile(raw));
  const { streams, format } = yield* inspectMedia(path, signal);
  const videos = streams.filter(
    (stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic,
  );
  const duration = Math.round(Number(format.duration) * 1_000_000);
  if (!videos.length || !Number.isSafeInteger(duration) || duration <= 0)
    return yield* mediaFailure('The selected file needs a video track and a known duration.');
  const asset: WorkspaceMediaAsset = {
    id: mediaAssetId(newId()),
    linkedPath: path,
    displayName: basename(path, extname(path)),
    fingerprint: yield* fingerprint(path),
    sourceDurationUs: microseconds(duration),
    containerStartUs: microseconds(Math.round((Number(format.start_time) || 0) * 1_000_000)),
    availability: 'available',
    fileSizeBytes: (yield* mediaIo(() => stat(path))).size,
    thumbnailPath: null,
    videoTracks: videos.map((stream) => {
      const [numerator = 0, denominator = 1] = (stream.avg_frame_rate ?? '0/1').split('/').map(Number);
      return {
        index: stream.index,
        codec: stream.codec_name ?? 'unknown',
        width: stream.width ?? 0,
        height: stream.height ?? 0,
        frameRate: numerator / denominator || 0,
        bitRate: Number(stream.bit_rate) || null,
        aspectRatio: stream.display_aspect_ratio ?? '',
      };
    }),
    audioStreams: streams
      .filter((stream) => stream.codec_type === 'audio')
      .map((stream) => ({
        index: stream.index,
        codec: stream.codec_name ?? 'unknown',
        channels: stream.channels ?? 0,
        sampleRate: Number(stream.sample_rate) || 0,
        bitRate: Number(stream.bit_rate) || null,
        language: stream.tags?.language ?? null,
        sourceDefault: !!stream.disposition?.default,
      }))
      .sort((a, b) => Number(b.sourceDefault) - Number(a.sourceDefault)),
    subtitleSourceStreams: streams
      .filter((stream) => stream.codec_type === 'subtitle')
      .map((stream) => ({
        id: String(stream.index),
        index: stream.index,
        codec: stream.codec_name ?? 'unknown',
        language: stream.tags?.language ?? null,
        supportedText: textCodecs.has(stream.codec_name ?? ''),
        wasEnabled: false,
        sourceDefault: !!stream.disposition?.default,
      })),
    subtitleAssets: [],
  };
  return asset;
});

export const checkOriginal = Effect.fn('MediaProbe.checkOriginal')(function* (asset: WorkspaceMediaAsset) {
  return yield* Effect.gen(function* (): Effect.fn.Return<WorkspaceMediaAsset, MediaProbeError> {
    const path = yield* mediaIo(() => localFile(asset.linkedPath));
    if (asset.fileSizeBytes != null && (yield* mediaIo(() => stat(path))).size !== asset.fileSizeBytes)
      return { ...asset, availability: 'changed' };
    const actual = yield* fingerprint(path);
    return {
      ...asset,
      fingerprint: asset.fingerprint ?? actual,
      availability: asset.fingerprint && actual !== asset.fingerprint ? 'changed' : 'available',
    };
  }).pipe(Effect.catchTag('MediaProbeError', () => Effect.succeed({ ...asset, availability: 'missing' as const })));
});

export const relinkOriginal = Effect.fn('MediaProbe.relink')(function* (asset: WorkspaceMediaAsset, path: string) {
  const candidate = yield* probeMedia(path);
  if (
    (asset.fileSizeBytes != null && candidate.fileSizeBytes !== asset.fileSizeBytes) ||
    (asset.fingerprint && candidate.fingerprint !== asset.fingerprint) ||
    candidate.sourceDurationUs !== asset.sourceDurationUs
  ) return yield* mediaFailure('The chosen file does not match the saved original.');
  return { ...asset, linkedPath: candidate.linkedPath, fingerprint: candidate.fingerprint, availability: 'available' as const };
});

export const relinkFromFolder = Effect.fn('MediaProbe.relinkFromFolder')(function* (assets: readonly WorkspaceMediaAsset[], selected: string) {
  const checked = yield* Effect.forEach(assets, checkOriginal, { concurrency: 4 });
  const filename = (path: string): string => (path.split(/[/\\]/).at(-1) ?? '').toLowerCase();
  const names = new Set(
    checked.filter((asset) => asset.availability !== 'available').map((asset) => filename(asset.linkedPath)),
  );
  if (!names.size) return checked;
  const root = yield* mediaIo(() => realpath(selected));
  const folders = [root];
  const candidates = new Map<string, string[]>();
  while (folders.length) {
    const folder = folders.pop()!;
    if ((yield* mediaIo(() => realpath(folder))) !== folder) continue;
    for (const entry of yield* mediaIo(() => readdir(folder, { withFileTypes: true }))) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) folders.push(path);
      const name = entry.name.toLowerCase();
      if (entry.isFile() && names.has(name)) candidates.set(name, [...(candidates.get(name) ?? []), path]);
    }
  }
  const result: WorkspaceMediaAsset[] = [];
  for (const asset of checked) {
    let match: WorkspaceMediaAsset | undefined;
    if (asset.availability !== 'available') {
      for (const path of candidates.get(filename(asset.linkedPath)) ?? []) {
        if ((yield* Effect.promise(() => realpath(path).catch(() => null))) !== path) continue;
        const candidate = yield* relinkOriginal(asset, path).pipe(Effect.catch(() => Effect.succeed(undefined)));
        if (!candidate) continue;
        const within = relative(root, candidate.linkedPath);
        if (within === '..' || within.startsWith('..' + sep) || isAbsolute(within)) continue;
        if (match) {
          match = undefined;
          break;
        }
        match = candidate;
      }
    }
    result.push(match ?? asset);
  }
  return result;
});

export const loadSubtitleCues = Effect.fn('MediaProbe.loadSubtitleCues')(function* (
  project: Project,
  film: WorkspaceFilm,
  streamId: string,
  signal?: AbortSignal,
  compiled?: CompiledFilmTimeline,
  rate = dvdRate(project.settings.format),
) {
  const stream = film.subtitleStreams.find((item) => item.id === streamId);
  if (!stream) return yield* mediaFailure('Subtitle stream was removed.');
  const sets = new Map<string, CueSet>();
  for (const contribution of stream.contributions) {
    if (sets.has(contribution.subtitleAssetId)) continue;
    const owner = project.composition.mediaAssets.find((asset) =>
      asset.subtitleAssets.some((subtitle) => subtitle.id === contribution.subtitleAssetId),
    );
    const asset = owner?.subtitleAssets.find((subtitle) => subtitle.id === contribution.subtitleAssetId);
    if (!owner || !asset?.filePath || asset.preparationState !== 'ready')
      return yield* mediaFailure('Prepare every contributing subtitle before authoring.');
    if (
      asset.provenance.kind === 'prepared_embedded' &&
      owner.fingerprint !== asset.provenance.sourceFingerprint
    )
      return yield* mediaFailure('Prepare the embedded subtitle again after relinking its source.');
    const { filePath } = asset;
    const path = yield* mediaIo(() => localFile(filePath));
    if ((yield* mediaIo(() => stat(path))).size > 16_777_216) return yield* mediaFailure('Subtitle file exceeds the 16 MiB limit.');
    sets.set(asset.id, {
      ...readSrt(yield* mediaIo(() => readFile(path, { encoding: 'utf8', signal }))),
      mediaAssetId: owner.id,
    });
  }
  const timeline = compiled ?? (yield* attempt(
    () => compileFilmTimeline(film, project.composition.mediaAssets, rate), MediaProbeError,
  ));
  return yield* attempt(() => projectSubtitles(timeline, stream, sets, rate), MediaProbeError);
});

export const prepareSubtitle = Effect.fn('MediaProbe.prepareSubtitle')(function* (
  asset: WorkspaceMediaAsset,
  root: string,
  selection: string | number,
  signal?: AbortSignal,
) {
  return yield* Effect.scoped(Effect.gen(function* () {
    const id = subtitleAssetId(newId());
    const name = `${id}.srt`;
    const path = join(root, name);
    const stream = typeof selection === 'number'
      ? asset.subtitleSourceStreams.find((item) => item.index === selection)
      : undefined;
    if (typeof selection === 'number' && (!stream?.supportedText || !asset.fingerprint))
      return yield* mediaFailure('This embedded track cannot be prepared as text.');
    const external = typeof selection === 'string';
    const source = yield* mediaIo(() => localFile(external ? selection : asset.linkedPath));
    yield* mediaIo(() => mkdir(root, { recursive: true }));
    const work = yield* staging(join(root, '.subtitle-'), MediaProbeError);
    const temporary = join(work, name);
    if (external && extname(source).toLowerCase() === '.srt') {
      if ((yield* mediaIo(() => stat(source))).size > 16_777_216) return yield* mediaFailure('Subtitle file exceeds the 16 MiB limit.');
      const bytes = yield* mediaIo(() => readFile(source, { signal }));
      const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
        : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
      const text = yield* attempt(() => new TextDecoder(encoding, { fatal: true }).decode(bytes), MediaProbeError);
      const { cues, failures } = readSrt(text);
      if (failures || !cues.length) return yield* mediaFailure('The subtitle file contains missing or malformed cues.');
      yield* mediaIo(() => writeFile(temporary, text, { flag: 'wx', mode: 0o600, signal }));
    } else {
      yield* runTool('ffmpeg', [
        '-nostdin', '-v', 'error', '-xerror', '-n', ...fileInput(source),
        '-map', stream ? `0:${stream.index}` : '0:s:0', '-c:s', 'srt', temporary,
      ], { signal, timeoutMs: 120_000 });
      yield* mediaIo(() => chmod(temporary, 0o600));
    }
    yield* publishArtifact(work, root, name);
    const result: WorkspaceSubtitleAsset = {
      id,
      mediaAssetId: asset.id,
      language: stream?.language ?? 'und',
      codec: 'subrip',
      provenance: stream && asset.fingerprint
        ? {
            kind: 'prepared_embedded', managedPath: path, sourceStreamIndex: stream.index,
            sourceFingerprint: asset.fingerprint, creator: 'ffmpeg', toolVersion: null,
          }
        : { kind: 'external', sourcePath: source },
      filePath: path,
      preparationState: 'ready',
    };
    return result;
  }));
});

export class MediaProbe extends Context.Service<MediaProbe, {
  readonly read: typeof probeMedia;
  readonly duration: typeof mediaDuration;
  readonly relink: typeof relinkOriginal;
  readonly relinkFolder: typeof relinkFromFolder;
  readonly check: typeof checkOriginal;
  readonly prepareSubtitle: typeof prepareSubtitle;
  readonly loadSubtitleCues: typeof loadSubtitleCues;
}>()('DiscComposer/MediaProbe') {
  static readonly live = Layer.succeed(this, {
    read: probeMedia, duration: mediaDuration, relink: relinkOriginal, relinkFolder: relinkFromFolder,
    check: checkOriginal, prepareSubtitle, loadSubtitleCues,
  });
}
