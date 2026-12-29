import { standardBuild } from './mediaProfile';
import { externalMediaActive } from './externalMedia';
import { Effect } from 'effect';
import { chmod, lstat, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join } from 'node:path';
import type { VideoExportKind } from '$lib/bridge';
import { seconds } from '$lib/dvd';
import { collectionPage, movieFile, type Movie, type MovieTrack } from '$lib/movie-collection';
import type { Project } from '$lib/project';
import { mp4Language } from '$lib/subtitleLanguage';
import { writeSrt } from '$lib/subtitles';
import type { WorkspaceMediaAsset } from '$lib/types/workspaceComposition.types';
import { chapterMetadata, compileVideo, type VideoPlan, type VideoSource } from '$lib/video-export';
import { decodeJson } from './contracts';
import { appleEncoder } from './conversion-encoder';
import { AuthoringError, attempt, errno, io } from './errors';
import { fileInput, inspectMedia, MediaProbe, ProbeSchema } from './media';
import { publishExclusive } from './publish';
import { staging } from './resources';
import { localFile, runTool } from './tools';

const fileIo = <A>(operation: () => PromiseLike<A>) => io(operation, AuthoringError);
const invalid = (message: string) => new AuthoringError({ message });
const write = (path: string, text: string) =>
  fileIo(() => writeFile(path, text, { flag: 'wx', mode: 0o600 }));
const timeoutMs = 24 * 3_600_000;
type Report = (progress: number, line: string) => void;

const sourceInfo = Effect.fn('VideoExport.source')(function* (asset: WorkspaceMediaAsset) {
  const path = yield* fileIo(() => localFile(asset.linkedPath));
  const { streams } = yield* inspectMedia(path);
  const video = streams.find((s) => s.index === asset.videoTracks[0]?.index &&
    s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!video?.width || !video.height || video.width < 1 || video.height < 1)
    return yield* invalid(`Check the video track in “${asset.displayName}”.`);
  if (video.color_transfer === 'smpte2084' || video.color_transfer === 'arib-std-b67')
    return yield* invalid(`Use an SDR original for “${asset.displayName}”. Digital export cannot preserve HDR.`);
  const [x, y] = (video.display_aspect_ratio ?? '').split(':').map(Number);
  const aspect = x && y ? x / y : video.width / video.height;
  let width = 2 * Math.ceil(Math.max(video.width, video.height * aspect) / 2);
  let height = 2 * Math.ceil(Math.max(video.height, video.width / aspect) / 2);
  if (video.side_data_list?.some((data) => Math.abs(data.rotation ?? 0) % 180 === 90))
    [width, height] = [height, width];
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width > 8192 || height > 8192)
    return yield* invalid(`Unsupported picture size in “${asset.displayName}”.`);
  const [num = 0, den = 0] = (video.avg_frame_rate ?? '').split('/').map(Number);
  const fps = num / den;
  if (!(fps >= 1 && fps <= 240))
    return yield* invalid(`Check the frame rate in “${asset.displayName}”.`);
  const rate = Number.isSafeInteger(num) && Number.isSafeInteger(den) && den > 0 && den <= 1001
    ? { numerator: num, denominator: den }
    : { numerator: Math.round(fps * 1000), denominator: 1000 };
  return {
    path, width, height, rate, video: video.index,
    audio: streams.filter((s) => s.codec_type === 'audio' &&
      asset.audioStreams.some((track) => track.index === s.index)).map((s) => s.index),
  } satisfies VideoSource;
});

const subtitles = Effect.fn('VideoExport.subtitles')(function* (project: Project, plan: VideoPlan) {
  const media = yield* MediaProbe;
  const tracks = new Map<string, MovieTrack>();
  let defaultTrack: MovieTrack | undefined;
  for (const { film, timeline, offset } of plan.timelines) {
    const occurrences = new Map<string, number>();
    for (const stream of film.subtitleStreams.filter((track) => track.isEnabled)) {
      const { cues, impact } = yield* media.loadSubtitleCues(project, film, stream.id, undefined, timeline, plan.rate);
      if (!cues.length || impact.parseFailures || impact.overlaps)
        return yield* invalid(`Review “${stream.name}” in “${film.name}”. Subtitles need retained, valid, non-overlapping cues.`);
      // Join corresponding programs across films without merging two same-language tracks in a film.
      const language = stream.dvdLanguage.trim().toLowerCase();
      const program = language + '/' + stream.role;
      const index = occurrences.get(program) ?? 0;
      occurrences.set(program, index + 1);
      const key = program + '/' + index;
      const track: MovieTrack = tracks.get(key) ?? { name: stream.name, language, isDefault: false, cues: [] };
      if (!defaultTrack && stream.isDefault) {
        defaultTrack = track;
        track.isDefault = true;
      }
      for (const cue of cues)
        track.cues.push({ ...cue, startUs: offset + cue.startUs, endUs: offset + cue.endUs });
      tracks.set(key, track);
    }
  }
  return [...tracks.values()];
});

const verify = Effect.fn('VideoExport.verify')(function* (file: string, plan: VideoPlan, tracks: MovieTrack[]) {
  const { stdout } = yield* runTool('ffprobe', [
    '-v', 'error', '-show_streams', '-show_format', '-show_chapters', '-count_packets', '-of', 'json', ...fileInput(file),
  ], { timeoutMs });
  const { format, streams, chapters } = yield* decodeJson(ProbeSchema, stdout);
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audio = streams.find((stream) => stream.codec_type === 'audio');
  const text = streams.filter((stream) => stream.codec_type === 'subtitle');
  if (video?.codec_name !== 'h264' || video.width !== plan.width || video.height !== plan.height ||
      Number(video.nb_read_packets) !== plan.frames || audio?.codec_name !== 'aac' || !(Number(audio.nb_read_packets) > 0) ||
      !(Math.abs(Number(audio.duration) * 1e6 - plan.durationUs) <= 25_000) ||
      !(Math.abs(Number(format.duration) * 1e6 - plan.durationUs) <= Math.max(50_000, plan.durationUs / plan.frames)) ||
      text.length !== tracks.length || text.some((s, i) => s.codec_name !== 'mov_text' ||
        s.tags?.language !== mp4Language(tracks[i]!.language) || !(Number(s.nb_read_packets) > 0)) ||
      chapters?.length !== plan.chapters.length || chapters.some((c, i) =>
        c.tags?.title !== plan.chapters[i]!.label || !(Math.abs(Number(c.start_time) * 1e6 - plan.chapters[i]!.timeUs) <= 1001)))
    return yield* invalid('The MP4 failed verification. Check the source tracks, cuts and chapter markers.');
});

const encode = Effect.fn('VideoExport.encode')(function* (
  work: string, file: string, title: string, plan: VideoPlan, tracks: MovieTrack[], report: Report,
) {
  const metadata = join(work, 'chapters.txt');
  const graph = join(work, 'filters.txt');
  yield* write(metadata, yield* attempt(() => chapterMetadata(plan), AuthoringError));
  yield* write(graph, plan.graph);
  const args = [
    '-nostdin', '-v', 'error', '-xerror', '-n', '-progress', 'pipe:2', '-nostats', '-filter_complex_threads', '2',
    ...plan.inputs.flatMap((input) => [
      '-threads', '2', '-ss', input.start, '-t', input.duration, ...fileInput(input.path),
    ]),
    '-f', 'ffmetadata', ...fileInput(metadata),
  ];
  for (const [i, track] of tracks.entries()) {
    const path = join(work, i + '.srt');
    yield* write(path, writeSrt(track.cues));
    args.push('-f', 'srt', ...fileInput(path));
  }
  args.push('-/filter_complex', graph, '-map', '[picture]', '-map', '[sound]',
    '-map_metadata', String(plan.inputs.length), '-map_chapters', String(plan.inputs.length));
  for (const [i, track] of tracks.entries()) {
    args.push('-map', (plan.inputs.length + i + 1) + ':s:0', '-disposition:s:' + i, track.isDefault ? 'default' : '0',
      '-metadata:s:s:' + i, 'handler_name=' + track.name.replaceAll('\0', ''));
    args.push('-metadata:s:s:' + i, 'language=' + mp4Language(track.language));
  }
  const render = (native: boolean, audio: 'aac_at' | 'aac') => {
    let progress = 0;
    const video = native ? appleEncoder('h264', 72).args : ['-c:v', 'libx264', '-crf', '18', '-threads:v', '4'];
    return runTool('ffmpeg', [
      ...args, '-metadata', 'title=' + title.replaceAll('\0', ''), ...video,
      '-r', plan.fps, '-pix_fmt', 'yuv420p', '-c:a', audio, '-b:a', '192k',
      '-c:s', 'mov_text', '-movflags', '+faststart', file,
    ], {
      timeoutMs,
      onLog(line) {
        const match = /^out_time_us=(\d+)$/.exec(line);
        if (!match) return;
        const next = Math.min(95, Math.floor(Number(match[1]) * 95 / plan.durationUs));
        if (next > progress) report((progress = next) / 100, `Encoding ${title} · ${next}%`);
      },
    });
  };
  if (process.platform === 'darwin') {
    report(0, 'Encoding with VideoToolbox and AudioToolbox');
    // Each encoder can fall back once. A missing audio encoder should not
    // move video encoding to the CPU, or vice versa.
    let videoToolbox = true;
    let audio: 'aac_at' | 'aac' = 'aac_at';
    while (true) {
      const result = yield* Effect.result(render(videoToolbox, audio));
      if (result._tag === 'Success') break;
      const error = result.failure;
      if (error._tag !== 'ToolExitError' || (standardBuild && !externalMediaActive())) return yield* error;
      if (audio === 'aac_at' && /Unknown encoder.*\baac_at\b/i.test(error.stderr)) {
        audio = 'aac';
        report(0, 'AudioToolbox unavailable. Retrying audio with FFmpeg AAC.');
      } else if (videoToolbox && /videotoolbox|VTCompressionSession|Unrecognized option ['"]?allow_sw/i.test(error.stderr)) {
        videoToolbox = false;
        report(0, 'VideoToolbox unavailable. Retrying video with libx264.');
      } else return yield* error;
      yield* fileIo(() => rm(file, { force: true }));
    }
  } else yield* render(false, 'aac');
  report(0.96, 'Checking picture, sound, chapters and subtitles');
  yield* fileIo(() => chmod(file, 0o600));
  yield* verify(file, plan, tracks);
});

const snapshot = (path: string) => fileIo(async () => {
  const info = await stat(path, { bigint: true });
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('/');
});

export const exportVideo = Effect.fn('VideoExport.export')(function* (
  project: Project, kind: VideoExportKind, destination: string, report: Report, published: (path: string) => void,
) {
  if (!isAbsolute(destination) || /[\x00-\x1f]/.test(destination) ||
      (kind === 'mp4' && extname(destination).toLowerCase() !== '.mp4'))
    return yield* invalid('Choose a new local output ' + (kind === 'mp4' ? 'file ending in .mp4.' : 'folder.'));
  if (yield* fileIo(() => lstat(destination).then(() => true, (error) => {
    if (errno(error) !== 'ENOENT') throw error;
    return false;
  }))) return yield* invalid('File or folder already exists. Choose a different name.');
  const films = [...project.composition.films].sort((a, b) => a.discOrder - b.discOrder);
  if (!films.length) return yield* invalid('Add a film before exporting.');
  const media = yield* MediaProbe;
  report(0, 'Checking originals');
  const ids = new Set(films.flatMap((film) => film.clips.map((clip) => clip.mediaAssetId)));
  const assets = project.composition.mediaAssets.filter((asset) => ids.has(asset.id));
  const sources = new Map<string, VideoSource>();
  const stamps = new Map<string, string>();
  for (const asset of assets) {
    stamps.set(asset.linkedPath, yield* snapshot(asset.linkedPath));
    if ((yield* media.check(asset)).availability !== 'available')
      return yield* invalid(`Relink “${asset.displayName}” before exporting.`);
    sources.set(asset.id, yield* sourceInfo(asset));
  }
  const collection = kind === 'collection';
  const groups = collection ? films.map((film) => [film]) : [films];
  return yield* Effect.scoped(Effect.gen(function* () {
    const root = yield* staging(join(dirname(destination), '.media-workshop-'), AuthoringError);
    const output = join(root, collection ? 'collection' : 'movie.mp4');
    if (collection) yield* fileIo(() => mkdir(output, { mode: 0o700 }));
    const movies: Movie[] = [];
    for (const [index, group] of groups.entries()) {
      const title = collection ? group[0]!.name : project.name;
      const work = join(root, String(index));
      yield* fileIo(() => mkdir(work));
      const plan = yield* attempt(() => compileVideo(group, assets, sources), AuthoringError);
      const tracks = yield* subtitles(project, plan);
      const file = collection ? join(output, movieFile(index) + '.mp4') : output;
      const update: Report = (progress, line) => report((index + progress) / groups.length, line);
      update(0, `Encoding ${title} · ${plan.width} × ${plan.height} · ${plan.chapters.length} chapters · ${tracks.length} subtitle tracks`);
      yield* encode(work, file, title, plan, tracks, update);
      if (collection) {
        const poster = join(output, movieFile(index) + '.jpg');
        const lastFrameUs = Math.floor((plan.frames - 1) * 1e6 * plan.rate.denominator / plan.rate.numerator);
        const time = Math.min(plan.timelines[0]!.posterUs, lastFrameUs);
        yield* runTool('ffmpeg', [
          '-nostdin', '-v', 'error', '-xerror', '-n', '-ss', seconds(Math.max(0, time)), ...fileInput(file),
          '-map', '0:v:0', '-frames:v', '1', '-vf', "scale='min(1280,iw)':-2", '-q:v', '2', '-update', '1', poster,
        ]);
        if (!(yield* fileIo(() => stat(poster))).size) return yield* invalid('Could not create the poster for ' + title);
        movies.push({ title, chapters: plan.chapters, tracks, durationUs: plan.durationUs });
      }
    }
    if (collection) yield* write(join(output, 'index.html'), collectionPage(project.name, movies));
    for (const [path, before] of stamps) {
      if (before !== (yield* snapshot(path))) return yield* invalid('An original changed during export. Check it and try again.');
    }
    yield* attempt(() => {
      publishExclusive(output, destination, collection ? 'movie collection' : 'MP4');
      published(destination);
    }, AuthoringError);
    return destination;
  }));
});
