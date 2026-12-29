import { Context, Effect, Layer } from 'effect';
import { mkdir, lstat, stat, writeFile, link, readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import {
  authorXml,
  dvdPreflight,
  dvdauthorArgs,
  filmEncodeArgs,
  xml,
  type AuthoredTitle,
} from '$lib/dvd';
import type { Project } from '$lib/project';
import { menuIssues } from '$lib/menuTargets';
import { writeSrt, type Cue } from '$lib/subtitles';
import { muxText } from './dvdSubpicture';
import { MediaProbe, makePreviewVideo } from './media';
import { MenuRendererService, type AuthoringContext, type MenuSource } from './menu';
import { recordArtifacts } from './storage';
import { publishDirectory } from './publish';
import { AuthoringError, BurnError, CancelledError, ConflictError, IsoBuildError, attempt, errno, io } from './errors';
import { staging, openedFile } from './resources';
import { localFile, resolveTool, runTool, withCancellation } from './tools';
import { externalBuild, standardBuild } from './mediaProfile';
import { authorDvdNavigation } from './dvdNavigation';
import { verifyDvdNavigation } from './dvdNavigationVerify';
import { writeDvdImage } from './dvdImage';

const authorIo = <A>(operation: () => PromiseLike<A>) => io(operation, AuthoringError);
const isoIo = <A>(operation: () => PromiseLike<A>) => io(operation, IsoBuildError);
const burnIo = <A>(operation: () => PromiseLike<A>) => io(operation, BurnError);

const pathAbsent = Effect.fn('DvdAuthoringService.checkDestination')(function* (path: string) {
  if (yield* authorIo(() => lstat(path)).pipe(
    Effect.catchTag('AuthoringError', (error) => errno(error.cause) === 'ENOENT' ? Effect.succeed(false) : Effect.fail(error)),
  )) yield* new ConflictError({ message: 'Choose a new output name. An item already exists there.' });
});

const buildIso = Effect.fn('DvdAuthoringService.buildIso')(function* (
  work: string, folder: string, name: string, discBytes: number, signal?: AbortSignal,
) {
  const image = join(work, 'disc.iso');
  const label =
    name
      .toUpperCase()
      .replace(/[^A-Z0-9_]/g, '_')
      .slice(0, 32) || 'DVD_VIDEO';
  if (standardBuild) {
    yield* isoIo(() => writeDvdImage(folder, image, label, discBytes, signal));
  } else {
    const iso = (yield* isoIo(() => resolveTool('mkisofs')))
      ? 'mkisofs'
      : (yield* isoIo(() => resolveTool('genisoimage')))
        ? 'genisoimage'
        : null;
    if (!iso) return yield* new IsoBuildError({ message: 'Install mkisofs or genisoimage to write a DVD-Video ISO.' });
    yield* runTool(iso, ['-dvd-video', '-udf', '-V', label, '-o', image, folder], { signal });
  }
  const verified = yield* isoIo(() => localFile(image));
  const size = (yield* isoIo(() => stat(verified))).size;
  if (!size || size > discBytes)
    return yield* new IsoBuildError({ message: 'ISO size is outside the selected DVD capacity.' });
  yield* Effect.scoped(Effect.gen(function* () {
    const handle = yield* openedFile(verified, 'r', IsoBuildError);
    yield* isoIo(() => handle.sync());
  }));
  return verified;
});

const authorDisc = Effect.fn('DvdAuthoringService.build')(function* (
  project: Project,
  destination: string,
  signal: AbortSignal | undefined,
  report: (progress: number, line: string) => void,
  proof = false,
) {
  if (standardBuild && project.settings.audio !== 'PCM')
    return yield* new AuthoringError({ message: 'Choose PCM in Burn settings for DVD authoring in this edition.' });
  if (externalBuild && !(yield* authorIo(() => resolveTool('dvdauthor'))))
    return yield* new AuthoringError({ message: 'Choose FFmpeg + DVD in Advanced media tools, then restart before authoring.' });
  const media = yield* MediaProbe;
  const menu = yield* MenuRendererService;
  return yield* withCancellation(Effect.scoped(Effect.gen(function* () {
    yield* pathAbsent(destination);
    const work = yield* staging(join(dirname(destination), '.disc-composer-'), AuthoringError);
    const used = new Set(
      project.composition.films.flatMap((film) => film.clips.map((clip) => clip.mediaAssetId)),
    );
    const sourceFiles = yield* Effect.forEach(project.composition.mediaAssets.filter((asset) => used.has(asset.id)),
      (asset) => authorIo(async () => ({ asset, before: await stat(asset.linkedPath, { bigint: true }) })),
      { concurrency: 4 },
    );
    const assets = yield* Effect.forEach(project.composition.mediaAssets, (asset) =>
      used.has(asset.id) ? media.check(asset) : Effect.succeed(asset), { concurrency: 4 },
    );
    const refreshed = { ...project, composition: { ...project.composition, mediaAssets: assets } };
    const issues = menuIssues(refreshed);
    if (issues.length) return yield* new AuthoringError({ message: issues.join('\n') });
    const { plans, bitrate, discBytes } = yield* attempt(() => dvdPreflight(refreshed), AuthoringError);
    let useMenuFile = false;
    if (proof && project.menu.enabled) {
      const { stdout } = yield* runTool('ffmpeg', ['-hide_banner', '-demuxers'], { signal });
      useMenuFile = !stdout.includes('dvdvideo');
      // VIDEO_TS.VOB contains every menu page, first-play clip and transition.
      const { pages, firstPlay } = project.menu;
      if (useMenuFile && (pages.length !== 1 || firstPlay || pages[0]!.buttons.some((button) => button.transition)))
        return yield* new AuthoringError({
          message: externalBuild
            ? 'Choose FFmpeg with dvdvideo support in Advanced media tools to preview multiple pages, first-play video or transitions.'
            : 'Install FFmpeg with dvdvideo support to preview multiple menu pages, first-play video or transitions.',
        });
    }
    const titleFiles = new Map<string, MenuSource>();
    const titles: AuthoredTitle[] = [];
    for (const [index, { film, plan }] of plans.entries()) {
      const progress = 0.05 + (index / plans.length) * 0.65;
      report(progress, `Encoding ${film.name}`);
      const context: AuthoringContext = { work, signal, onLog: (line) => report(progress, line) };
      plan.inputs = yield* authorIo(() => Promise.all(plan.inputs.map(localFile)));
      let file = join(work, `title-${index}.mpg`);
      const prefix = ['-nostdin', '-v', 'error', '-stats', '-stats_period', '2'];
      const log = join(work, `pass-${index}`);
      if (project.settings.twoPass)
        yield* runTool(
          'ffmpeg',
          [...prefix, ...filmEncodeArgs(plan, project.settings, '-', bitrate, { number: 1, log })],
          context,
        );
      yield* runTool(
        'ffmpeg',
        [
          ...prefix,
          ...filmEncodeArgs(
            plan,
            project.settings,
            file,
            bitrate,
            project.settings.twoPass ? { number: 2, log } : undefined,
          ),
        ],
        context,
      );
      titleFiles.set(film.id, { file, film, timeline: plan.timeline });
      const tracks = film.subtitleStreams.filter((stream) => stream.isEnabled);
      const textTracks: Cue[][] = [];
      for (const [trackIndex, track] of tracks.entries()) {
        const { cues, impact } = yield* media.loadSubtitleCues(refreshed, film, track.id, signal, plan.timeline);
        if (impact.parseFailures || impact.overlaps)
          return yield* new AuthoringError({
            message: `Review "${track.name}" in "${film.name}". The assembled subtitle track has malformed or overlapping cues.`,
          });
        if (standardBuild && impact.tooShort)
          return yield* new AuthoringError({
            message: `Review "${track.name}" in "${film.name}". A retained subtitle is shorter than one DVD frame.`,
          });
        if (!cues.length)
          return yield* new AuthoringError({
            message: `"${track.name}" has no retained subtitle cues. Disable the track or adjust its contributions.`,
          });
        if (standardBuild) {
          textTracks.push(cues);
          continue;
        }
        const srt = join(work, `subtitle-${index}-${trackIndex}.srt`);
        const descriptor = `${srt}.xml`;
        const output = `${srt}.mpg`;
        const ntsc = project.settings.format === 'NTSC';
        yield* authorIo(() => writeFile(srt, writeSrt(cues)));
        const font = yield* menu.subtitleFont();
        yield* authorIo(() => writeFile(
          descriptor,
          `<subpictures format="${project.settings.format}"><stream><textsub filename="${xml(srt)}" characterset="UTF-8" font="${xml(font)}" fontsize="24" horizontal-alignment="center" vertical-alignment="bottom" left-margin="40" right-margin="40" top-margin="24" bottom-margin="30" subtitle-fps="${ntsc ? '29.97' : '25'}" movie-fps="${ntsc ? '29.97' : '25'}" movie-width="720" movie-height="${ntsc ? 480 : 576}" force="no"/></stream></subpictures>`,
        ));
        yield* runTool('spumux', ['-m', 'dvd', '-s', String(trackIndex), descriptor], {
          ...context,
          input: file,
          output,
        });
        file = output;
      }
      if (textTracks.length) {
        const output = join(work, `title-${index}-subtitles.mpg`);
        yield* authorIo(() => muxText(file, output, textTracks, project.settings, signal));
        file = output;
      }
      const firstClip = film.clips.find((clip) => clip.selectedAudioStreamIndex !== null);
      const language =
        assets
          .find((asset) => asset.id === firstClip?.mediaAssetId)
          ?.audioStreams.find((stream) => stream.index === firstClip?.selectedAudioStreamIndex)
          ?.language ?? null;
      titles.push({
        id: film.id,
        file,
        chapters: plan.chapters,
        audioLanguage: language,
        subtitles: tracks.map((track) => ({
          language: track.dvdLanguage,
          isDefault: track.isDefault,
        })),
      });
    }
    const menuVobs = project.menu.enabled
      ? yield* menu.render(refreshed, titleFiles, {
          work,
          signal,
          onLog: (line) => report(0.75, line),
        })
      : undefined;
    const folder = join(work, 'disc');
    const descriptor = join(work, 'disc.xml');
    yield* authorIo(() => mkdir(folder));
    yield* authorIo(() => writeFile(descriptor, authorXml(project.settings, titles, project.menu, menuVobs)));
    report(0.85, 'Authoring VIDEO_TS');
    const native = standardBuild && !project.menu.enabled &&
      (yield* authorIo(() => authorDvdNavigation(folder, project.settings, titles, signal)));
    if (!native) yield* runTool('dvdauthor', dvdauthorArgs(folder, descriptor), {
      signal,
      onLog: (line) => report(0.85, line),
    });
    yield* authorIo(() => verifyDvdNavigation(folder, signal, titles.map((title) => title.chapters.length)));
    if (proof && menuVobs?.pages.length) {
      const preview = join(folder, 'preview');
      yield* authorIo(() => mkdir(preview));
      for (const index of menuVobs.pages.keys()) {
        report(0.9, `Decoding authored menu ${index + 1}`);
        yield* makePreviewVideo(
          useMenuFile ? join(folder, 'VIDEO_TS', 'VIDEO_TS.VOB') : { dvdFolder: folder, menuPgc: index + 1 },
          join(preview, `menu-${index}.webm`), 'first', signal,
        );
      }
    }
    const videoFiles = yield* authorIo(() => readdir(join(folder, 'VIDEO_TS')));
    const actualSize = (
      yield* authorIo(() => Promise.all(videoFiles.map((file) => stat(join(folder, 'VIDEO_TS', file)))))
    ).reduce((sum, file) => sum + file.size, 0);
    const menuBytes = yield* authorIo(() => stat(join(folder, 'VIDEO_TS', 'VIDEO_TS.VOB')).then(
      (file) => file.size,
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return 0;
      },
    ));
    if (menuBytes > 1_073_709_056)
      return yield* new AuthoringError({ message: 'The authored DVD menu exceeds the menu VOB size limit.' });
    if (actualSize > discBytes)
      return yield* new AuthoringError({ message: 'The authored files exceed the selected DVD capacity.' });

    const isIso = project.settings.output === 'iso';
    if (isIso) report(0.95, 'Creating DVD image');
    const image = isIso ? yield* buildIso(work, folder, project.name, discBytes, signal) : undefined;
    if (!isIso && proof) {
      const names = videoFiles.map((file) => join('VIDEO_TS', file));
      for (const index of menuVobs?.pages.keys() ?? []) names.push(join('preview', `menu-${index}.webm`));
      yield* recordArtifacts(folder, names);
    }
    for (const { asset, before } of sourceFiles) {
      const after = yield* authorIo(() => stat(asset.linkedPath, { bigint: true }));
      if (after.dev !== before.dev || after.ino !== before.ino || after.size !== before.size ||
          after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs)
        return yield* new AuthoringError({ message: `Original "${asset.displayName}" changed during authoring. Check the source and retry.` });
    }
    if (signal?.aborted) return yield* new CancelledError({ message: 'Job cancelled.', cause: signal.reason });
    if (image !== undefined) {
      yield* isoIo(() => link(image, destination)).pipe(
        Effect.mapError((error) => errno(error.cause) === 'EEXIST'
          ? new ConflictError({ message: 'Choose a new output name. An item already exists there.' }) : error),
      );
    } else yield* attempt(() => publishDirectory(folder, destination, signal), AuthoringError);
    report(1, `Published ${basename(destination)}`);
    return destination;
  })), signal);
});

export class DvdAuthoringService extends Context.Service<DvdAuthoringService, {
  readonly build: typeof authorDisc;
}>()('DiscComposer/DvdAuthoringService') {
  static readonly live = Layer.succeed(this, { build: authorDisc });
}

export const buildDisc = Effect.fn('DvdAuthoringService.execute')(function* (
  ...args: Parameters<typeof authorDisc>
) {
  return yield* (yield* DvdAuthoringService).build(...args);
});

type OpticalOperation = 'erase' | 'verify' | 'eject';

const driveStatus = Effect.fn('BurnService.status')(function* () {
  if (process.platform !== 'darwin') return yield* new BurnError({ message: 'Optical drives are supported on macOS.' });
  return (yield* runTool('drutil', ['status'], { timeoutMs: 15_000 })).stdout;
});

const optical = Effect.fn('BurnService.optical')(function* (
  operation: OpticalOperation,
  signal: AbortSignal | undefined,
  onLog: (line: string) => void,
  iso?: string,
) {
  const status = yield* driveStatus();
  const devices = [...new Set(status.match(/\/dev\/disk\d+\b/g))];
  if (operation === 'eject' && devices.length === 0) {
    yield* runTool('drutil', ['eject'], { signal, onLog });
    return;
  }
  const [device] = devices;
  if (devices.length !== 1 || !device) return yield* new BurnError({ message: 'Connect one optical drive with a disc inserted.' });
  if (operation === 'verify') {
    if (!iso || !/\.iso$/i.test(iso)) return yield* new BurnError({ message: 'Choose an authored ISO image.' });
    const path = yield* burnIo(() => localFile(iso));
    yield* verifyImage(path, device, signal, onLog);
  } else {
    yield* runTool('drutil', operation === 'erase' ? ['erase', 'quick', device] : ['eject', device], {
      signal,
      onLog,
    });
  }
});

const verifyImage = Effect.fn('BurnService.verify')(function* (
  path: string,
  device: string,
  signal: AbortSignal | undefined,
  onLog: (line: string) => void,
) {
  return yield* withCancellation(Effect.scoped(Effect.gen(function* () {
    const image = yield* openedFile(path, 'r', BurnError);
    const size = (yield* burnIo(() => image.stat())).size;
    if (!size || size % 2048 !== 0)
      return yield* new BurnError({ message: 'The ISO size does not match DVD sector boundaries.' });
    const drive = yield* openedFile(device, 'r', BurnError);
    const buffer = Buffer.alloc(262_144);
    const expected = Buffer.alloc(buffer.length);
    let last = -1;
    for (let offset = 0; offset < size;) {
      const limit = Math.min(size - offset, buffer.length);
      const [disc, iso] = yield* Effect.all([
        burnIo(() => drive.read(buffer, 0, limit, offset)),
        burnIo(() => image.read(expected, 0, limit, offset)),
      ], { concurrency: 2 });
      if (
        disc.bytesRead !== limit ||
        iso.bytesRead !== limit ||
        !buffer.subarray(0, limit).equals(expected.subarray(0, limit))
      ) {
        return yield* new BurnError({ message: `Disc and image differ at sector ${offset / 2048} or later.` });
      }
      offset += limit;
      const percent = Math.floor((offset * 100) / size);
      if (percent >= last + 5 || percent === 100) {
        last = percent;
        onLog(`Verified ${percent}% of the image.`);
      }
    }
  })), signal);
});

export class BurnService extends Context.Service<BurnService, {
  readonly status: typeof driveStatus;
  readonly run: typeof optical;
}>()('DiscComposer/BurnService') {
  static readonly live = Layer.succeed(this, { status: driveStatus, run: optical });
}
