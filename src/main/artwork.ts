import { Effect } from 'effect';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { artworkWindows, type ArtworkPreview, type ArtworkSource } from '$lib/artwork';
import { dvdRate, seconds } from '$lib/dvd';
import type { Project } from '$lib/project';
import { compileFilmTimeline } from '$lib/services/filmTimeline';
import type { CompiledTimelineSpan } from '$lib/types/filmComposition.types';
import type { WorkspaceMediaAsset } from '$lib/types/workspaceComposition.types';
import { artworkPicks, measureArtwork, type Candidate } from './artworkRanking';
import { attempt, io, MediaProbeError, ValidationError } from './errors';
import { checkOriginal, fileInput, inspectMedia } from './media';
import { staging } from './resources';
import { publishArtifact, validProjectId } from './storage';
import { localFile, runTool } from './tools';

const fileIo = <A>(operation: () => PromiseLike<A>) => io(operation, MediaProbeError);
const invalid = (message: string) => new ValidationError({ message });

function filmSources(project: Project, filmId: string) {
  const { films, mediaAssets } = project.composition;
  const film = films.find((item) => item.id === filmId);
  if (!film) throw invalid('Select a film first.');
  const timeline = compileFilmTimeline(film, mediaAssets, dvdRate(project.settings.format));
  const ids = new Set(timeline.spans.map((span) => span.mediaAssetId));
  const assets = new Map(mediaAssets.filter((a) => ids.has(a.id)).map((a) => [String(a.id), a]));
  return { timeline, assets };
}

const original = Effect.fn('Artwork.original')(function* (asset: WorkspaceMediaAsset) {
  if ((yield* checkOriginal(asset)).availability !== 'available')
    return yield* invalid('Relink ' + asset.displayName + ' in Content first.');
  return yield* fileIo(() => localFile(asset.linkedPath));
});

const covers = Effect.fn('Artwork.covers')(function* (path: string) {
  const { streams } = yield* inspectMedia(path);
  return streams.filter((s) => s.codec_type === 'video' && s.disposition?.attached_pic === 1
    && s.index >= 0 && (s.width ?? 0) > 0 && (s.height ?? 0) > 0)
    .sort((a, b) => b.width! * b.height! - a.width! * a.height!);
});

const jpeg = (path: string) => fileIo(() => readFile(path));
const dataUrl = (image: Buffer) => 'data:image/jpeg;base64,' + image.toString('base64');
const dimensions = (size: number) =>
  `scale=w='max(2,round(${size}*min(1,dar)))':h='max(2,round(${size}*min(1,1/dar)))',setsar=1`;
// Keep all source pixels when correcting non-square samples. Bound pathological
// aspect ratios and oversized pictures before encoding the project copy.
const fullSize = "scale=w='max(1,min(8192*min(1,dar),max(iw,round(ih*dar))))':"
  + "h='max(1,min(8192*min(1,1/dar),max(ih,round(iw/dar))))',setsar=1";
const baseArgs = ['-nostdin', '-hide_banner', '-nostats', '-filter_threads', '1', '-threads', '2', '-max_pixels', '67108864'];

type Range = { start: number; end: number };
type Input = Range | { stream: number };

type DecodeMode = 'scan' | 'preview' | 'save' | 'previous';
// Use actual presentation timestamps in integer microseconds throughout.
const decodeAttempt = Effect.fn('Artwork.decodeAttempt')(function* (
  path: string,
  input: Input,
  output: string | null,
  mode: DecodeMode,
  seekUs: number,
) {
  let firstPts: number | undefined;
  const scan = mode === 'scan';
  const times: number[] = [];
  const stream = 'stream' in input;
  const filters = stream
    ? []
    : [
        'settb=AVTB',
        ...(seekUs ? ['showinfo@seek=checksum=0'] : []),
        `trim=start_pts=${input.start}:end_pts=${input.end}`,
      ];
  if (scan)
    filters.push(
      dimensions(240),
      "select='isnan(prev_selected_t)+gt(scene,0.22)+gte(t-prev_selected_t,0.6)'",
    );
  if (!stream) filters.push('showinfo=checksum=0');
  if (mode === 'preview') filters.push(dimensions(960));
  if (mode === 'save') filters.push(fullSize);
  const limit = scan ? 10 : mode === 'previous' ? 512 : 1;
  yield* runTool(
    'ffmpeg',
    [
      ...baseArgs,
      ...(stream ? [] : ['-copyts', '-start_at_zero']),
      ...(seekUs ? ['-ss', seconds(seekUs)] : []),
      // Each retry replaces only its own job-scoped scratch image.
      '-y',
      ...fileInput(path),
      '-map',
      stream ? `0:${input.stream}` : '0:V:0',
      '-an',
      '-sn',
      '-dn',
      '-vf',
      filters.join(','),
      '-frames:v',
      String(limit),
      '-fps_mode',
      'passthrough',
      '-threads',
      '1',
      ...(output === null
        ? ['-f', 'null', '-']
        : mode === 'save'
          ? ['-c:v', 'png', '-update', '1', output]
          : ['-pix_fmt', 'yuvj444p', '-q:v', '3', ...(scan ? [] : ['-update', '1']), output]),
    ],
    {
      timeoutMs: 15_000,
      onLog(line) {
        if (firstPts === undefined && line.includes('showinfo@seek')) {
          const first = /\bn:\s*0\s+pts:\s*(-?\d+)/.exec(line);
          if (first) firstPts = Number(first[1]);
        }
        const match = /Parsed_showinfo_.*\bn:\s*\d+\s+pts:\s*(-?\d+)/.exec(line);
        if (match && times.length < limit) times.push(Number(match[1]));
      },
    },
  );
  if (!stream && times.some((time) => !Number.isSafeInteger(time) || time < input.start || time >= input.end))
    return yield* invalid('The original returned a frame outside the retained interval.');
  return { times, firstPts };
});

// MPEG program and transport streams can byte-seek past the GOP we need.
// Verify that decoding actually reached the requested time from the left.
// This also distinguishes a legitimate VFR gap from a skipped keyframe.
const decode = Effect.fn('Artwork.decode')(function* (
  path: string,
  input: Input,
  output: string | null,
  mode: DecodeMode,
) {
  if ('stream' in input) return (yield* decodeAttempt(path, input, output, mode, 0)).times;
  const prerolls = /\.(?:vob|mpe?g|m2ts|mts|ts)$/i.test(path)
    ? [2000000, 10000000]
    : [50000, 2000000, 10000000];
  for (const preroll of prerolls) {
    const seekUs = Math.max(0, input.start - preroll);
    const { times, firstPts } = yield* decodeAttempt(path, input, output, mode, seekUs);
    if (!seekUs || times[0] === input.start || (firstPts !== undefined && firstPts <= input.start))
      return times;
  }
  return yield* invalid('Unable to locate this frame precisely. Try an earlier point in the film.');
});

function frameAt(span: CompiledTimelineSpan, pts: number) {
  return { kind: 'frame' as const, timeUs: span.filmStartUs + (pts - span.sourceStartUs) };
}

export const discoverArtwork = Effect.fn('Artwork.discover')(function* (
  root: string, project: Project, filmId: string,
) {
  const { timeline, assets } = yield* attempt(() => filmSources(project, filmId), ValidationError);
  const work = yield* staging(join(root, '.discover-'), MediaProbeError);
  const candidates: Candidate[] = [];
  const embedded: ArtworkPreview[] = [];
  const sources = new Map<string, string | null>();
  let skipped = 0;
  for (const [i, window] of artworkWindows(timeline).entries()) {
    const { span } = window;
    const asset = assets.get(span.mediaAssetId)!;
    if (!sources.has(asset.id)) {
      const path = yield* original(asset).pipe(Effect.catch(() => Effect.succeed(null)));
      sources.set(asset.id, path);
      if (path && embedded.length < 4) {
        const pictures = yield* covers(path).pipe(Effect.catch(() => Effect.succeed([])));
        for (const { index: stream } of pictures.slice(0, 2)) {
          const output = join(work, `cover-${i}-${stream}.jpg`);
          const image = yield* decode(path, { stream }, output, 'preview').pipe(
            Effect.andThen(jpeg(output)), Effect.catch(() => Effect.succeed(null)),
          );
          if (image) {
            embedded.push({ source: { kind: 'cover', assetId: asset.id, stream },
              original: asset.displayName, url: dataUrl(image) });
            break;
          }
        }
      }
    }
    const path = sources.get(asset.id);
    if (!path) {
      skipped++;
      continue;
    }
    const times = yield* decode(path, window, join(work, `${i}-%02d.jpg`), 'scan')
      .pipe(Effect.catch(() => Effect.succeed([])));
    if (!times.length) skipped++;
    for (const [index, pts] of times.entries()) {
      const image = yield* jpeg(join(work, `${i}-${String(index + 1).padStart(2, '0')}.jpg`));
      const score = yield* fileIo(() => measureArtwork(image));
      if (!score) continue;
      const source = frameAt(span, pts);
      candidates.push({
        ...score, timeUs: source.timeUs, preview: { source, original: asset.displayName, url: dataUrl(image) },
      });
    }
  }
  return { picks: [...embedded, ...artworkPicks(candidates, timeline.authoredDurationUs)], skipped };
}, Effect.scoped);

export const previewArtwork = Effect.fn('Artwork.preview')(function* (
  root: string, project: Project, filmId: string, timeUs: number, step: 'seek' | 'previous' | 'next',
) {
  const { timeline: { spans }, assets } = yield* attempt(() => filmSources(project, filmId), ValidationError);
  const cursor = timeUs + (step === 'previous' ? -1 : step === 'next' ? 1 : 0);
  const index = spans.findIndex((span) => span.filmStartUs <= cursor && cursor < span.filmEndUs);
  if (index < 0) return yield* invalid('Choose a time within the film.');
  const work = yield* staging(join(root, '.scrub-'), MediaProbeError);
  const output = join(work, 'preview.jpg');
  for (const span of [spans[index], spans[index + (step === 'previous' ? -1 : 1)]]) {
    if (!span) break;
    const asset = assets.get(span.mediaAssetId)!;
    const path = yield* original(asset);
    const position = Math.min(span.sourceEndUs - 1, Math.max(span.sourceStartUs,
      span.sourceStartUs + (cursor - span.filmStartUs)));
    const preview = (start: number) => decode(path, { start, end: span.sourceEndUs }, output, 'preview');
    let pts = step === 'previous' ? undefined : (yield* preview(position))[0];
    // Scrubbing at the tail and stepping backwards both need the last frame
    // before a boundary, including on variable-rate material.
    if (pts === undefined && step !== 'next') {
      const end = position + 1;
      for (const lookback of [1_000_000, 15_000_000]) {
        const start = Math.max(span.sourceStartUs, end - lookback);
        const prior = yield* decode(path, { start, end }, null, 'previous');
        if (prior.length) {
          pts = (yield* preview(prior.at(-1)!))[0];
          break;
        }
        if (start === span.sourceStartUs) break;
      }
    }
    if (pts !== undefined)
      return { source: frameAt(span, pts), original: asset.displayName, url: dataUrl(yield* jpeg(output)) };
    if (step === 'seek') break;
  }
  return yield* invalid('No frame in that direction. Try another point on the film.');
}, Effect.scoped);

export const saveArtwork = Effect.fn('Artwork.save')(function* (
  root: string, project: Project, filmId: string, source: ArtworkSource,
) {
  const { timeline, assets } = yield* attempt(() => filmSources(project, filmId), ValidationError);
  let input: Input;
  let path: string;
  if (source.kind === 'cover') {
    const asset = assets.get(source.assetId);
    if (!asset) return yield* invalid('Choose an original used in this film.');
    path = yield* original(asset);
    if (!(yield* covers(path)).some((picture) => picture.index === source.stream))
      return yield* invalid('The embedded cover is unavailable.');
    input = { stream: source.stream };
  } else {
    const span = timeline.spans.find((s) => s.filmStartUs <= source.timeUs && source.timeUs < s.filmEndUs);
    if (!span) return yield* invalid('Choose a frame within the film.');
    path = yield* original(assets.get(span.mediaAssetId)!);
    const start = span.sourceStartUs + (source.timeUs - span.filmStartUs);
    input = { start, end: start + 1 };
  }
  const base = join(root, 'thumbnails');
  const folder = join(base, yield* attempt(() => validProjectId(project.id), ValidationError));
  for (const dir of [base, folder]) {
    yield* fileIo(() => mkdir(dir, { recursive: true }));
    if (!(yield* fileIo(() => lstat(dir))).isDirectory()) return yield* invalid('Unexpected artwork folder.');
  }
  const work = yield* staging(join(folder, '.artwork-'), MediaProbeError);
  const name = `${source.kind === 'frame' ? 'Frame' : 'Cover'}-${randomUUID()}.png`;
  const output = join(work, name);
  const pts = yield* decode(path, input, output, 'save');
  if ((source.kind === 'frame' && !pts.length) || !(yield* fileIo(() => lstat(output))).size)
    return yield* invalid('This frame is no longer available. Try a different frame.');
  yield* publishArtifact(work, folder, name);
  return join(folder, name);
}, Effect.scoped);
