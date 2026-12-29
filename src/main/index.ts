import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from 'electron';
import { createReadStream, mkdirSync } from 'node:fs';
import { mkdir, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, join } from 'node:path';
import { Readable } from 'node:stream';
import { createHash } from 'node:crypto';
import { Context, Effect, Fiber, FiberMap, ManagedRuntime, type Layer } from 'effect';
import { studioChanged, macFullscreenChannel, type PickKind } from '$lib/bridge';
import { mapProjectPaths, newId, type Project } from '$lib/project';
import { buildDisc, BurnService } from './author';
import { exportVideo } from './video-export';
import { projectDvd } from '$lib/dvd';
import type { BlankDvd } from '$lib/dvd-media';
import { blankDvd } from './optical';
import { burnProject, writeDvd } from './optical-project';
import { MediaProbe } from './media';
import { conversionBatch, convertBatch, scanConversions, type ConversionPlan } from './conversion';
import { exportCaptions, extractCaptions } from './captions';
import { exportPackage, importPackage } from './packages';
import { ProjectStore } from './storage';
import { localFile, resolveTool, runExternalProbe, withCancellation, type Tool } from './tools';
import { standardBuild, externalBuild } from './mediaProfile';
import { currentMediaTools, externalMediaActive } from './externalMedia';
import { openExternalMedia } from './externalMediaSettings';
import { verifyIso } from './verifyIso';
import { recentStore } from './recents';
import { scanScenes } from './scenes';
import { discoverArtwork, previewArtwork, saveArtwork } from './artwork';
import { Jobs } from './jobs';
import { installUpdateMenu } from './updateMenu';
import { readPreviousProjects } from './legacy';
import { StudioAccess, readQuickEdit } from './subtitles/access';
import { JobScheduler, SettingsStore, PythonOcrWorker, ToolkitDb, AppScope as StudioScope } from './subtitles/toolkit';
import { AppLive, AppScope, SubtitleContext } from './runtime';
import { ThumbnailService } from './thumbnails';
import { decodeRequest, type Channel, type Reply, type RequestArgs } from './contracts';
import { BurnError, IpcContractError, MediaProbeError, ProjectStoreError, ValidationError, attempt, failure, io } from './errors';

protocol.registerSchemesAsPrivileged([
  {
    scheme: 'disc-media',
    privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true },
  },
]);
// Retain the old workspace, Chromium storage and instance lock across the
// product rename. Explicit test and demo profiles remain fully isolated.
if (!app.commandLine.hasSwitch('user-data-dir')) {
  const profile = join(app.getPath('appData'), 'Disc Composer');
  mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
}
const hasLock = app.requestSingleInstanceLock();
if (!hasLock) app.quit();

const media = new Map<string, string>();
const tokens = new Map<string, string>();
const allowed = new Set<string>();
const folders = new Set<string>();
const filters: Record<Exclude<PickKind, 'folder'>, Electron.FileFilter> = {
  video: {
    name: 'Video',
    extensions: [
      'mp4',
      'm4v',
      'mov',
      'mkv',
      'avi',
      'mpg',
      'mpeg',
      'webm',
      'ts',
      'mts',
      'm2ts',
      'vob',
      'wmv',
    ],
  },
  image: { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'tiff', 'bmp'] },
  audio: { name: 'Audio', extensions: ['wav', 'mp3', 'm4a', 'flac', 'aac', 'ogg', 'aiff'] },
  subtitle: { name: 'Subtitles', extensions: ['srt', 'ass', 'ssa', 'vtt', 'smi'] },
};
let window: BrowserWindow | null = null;
type AppServices = Layer.Success<ReturnType<typeof AppLive>>;
let studioTimer: ReturnType<typeof setTimeout> | undefined;
let studioJobs: typeof JobScheduler.Service | undefined;
const createRuntime = (root: string) => ManagedRuntime.make(AppLive(root, {
  packaged: app.isPackaged, resources: app.isPackaged ? process.resourcesPath : app.getAppPath(),
}, () => {
  if (disposing) return;
  studioTimer ??= setTimeout(() => {
    studioTimer = undefined;
    if (window && !window.isDestroyed()) window.webContents.send(studioChanged);
  }, 100);
}));
let runtime: ReturnType<typeof createRuntime> | undefined;
let currentJobs: typeof Jobs.Service | undefined;
let quitRequested = false;
let disposing = false;
let disposed = false;
const devUrl = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
const externalMediaAvailable = app.isPackaged && process.platform === 'darwin';

function runEntry<A, E>(program: Effect.Effect<A, E, AppServices>): Promise<A> {
  if (!runtime || disposing) return Promise.reject(new Error('Media Workshop is closing.'));
  return runtime.runPromise(Effect.gen(function* () {
    const requests = yield* AppScope;
    return yield* Fiber.join(yield* FiberMap.run(requests, Symbol(), program));
  }));
}

const newProjectPaths = (project: Project): void => {
  mapProjectPaths(project, (path) => {
    if (path) allowed.add(path);
    return path;
  });
};
const checkPath = (path: string): string => {
  if (!isAbsolute(path) || !allowed.has(path))
    throw new ValidationError({ message: 'Choose this file through Media Workshop first.' });
  return path;
};
const authorize = (path: string) => attempt(() => checkPath(path), ValidationError);
const verifyPaths = (project: Project) => attempt(() =>
  mapProjectPaths(project, (path) => (path ? checkPath(path) : path)), ValidationError,
);

function owner(): BrowserWindow {
  if (!window || window.isDestroyed()) throw new IpcContractError({ message: 'Open a Media Workshop window.' });
  return window;
}

const nativeDialog = <A>(operation: () => PromiseLike<A>) => Effect.tryPromise({
  try: operation,
  catch: (cause) => new IpcContractError(failure(cause)),
});

const types: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
};

function urlFor(path: string): string {
  const token = tokens.get(path) ?? newId();
  media.set(token, path);
  tokens.set(path, token);
  return `disc-media://asset/${token}`;
}

const serveMedia = Effect.fn('IPC.serveMedia')(function* (request: Request) {
  const url = new URL(request.url);
  if (url.hostname !== 'asset' || !['GET', 'HEAD'].includes(request.method))
    return new Response(null, { status: 404 });
  const path = media.get(url.pathname.slice(1));
  if (!path) return new Response(null, { status: 404 });
  return yield* Effect.gen(function* () {
    const file = yield* io(() => localFile(path), MediaProbeError);
    const { size } = yield* io(() => stat(file), MediaProbeError);
    const headers = new Headers({
      'content-type': types[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'accept-ranges': 'bytes',
    });
    const range = request.headers.get('range');
    const match = range && /^bytes=(\d*)-(\d*)$/.exec(range);
    if (range && (!match || (!match[1] && !match[2]))) return new Response(null, { status: 416 });
    const start = match ? (match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))) : 0;
    const end = match?.[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
    if (start >= size || end < start)
      return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } });
    headers.set('content-length', String(end - start + 1));
    if (match) headers.set('content-range', `bytes ${start}-${end}/${size}`);
    const body =
      request.method === 'HEAD'
        ? null
        : (Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream<Uint8Array>);
    return new Response(body, { status: match ? 206 : 200, headers });
  }).pipe(Effect.catchTag('MediaProbeError', () => Effect.succeed(new Response(null, { status: 404 }))));
});

function proofKey(project: Project): string {
  return createHash('sha256')
    .update(JSON.stringify(['dvd-menu-pgc-v2', project.id, project.composition, project.menu, project.settings]))
    .digest('hex');
}

function register(root: string, mediaTools?: Effect.Success<ReturnType<typeof openExternalMedia>>): void {
  const handle = <Name extends Channel, E, R extends AppServices>(
    name: Name, fn: (...args: Readonly<RequestArgs<Name>>) => Effect.Effect<Reply<Name>, E, R>,
  ): void => {
    ipcMain.handle(`disc:${name}`, (event, ...payload: unknown[]) => runEntry(Effect.gen(function* () {
      const frame = event.senderFrame;
      if (!window || event.sender !== window.webContents || !frame || frame !== event.sender.mainFrame)
        return yield* new IpcContractError({ message: 'Invalid request sender.' });
      const args = yield* decodeRequest(name, payload);
      return yield* fn(...args);
    }).pipe(
      Effect.catchTag('IpcContractError', (error) => Effect.fail(new ValidationError({ message: failure(error).message }))),
      Effect.match({
        onFailure: (error) => ({ ok: false as const, message: failure(error).message }),
        onSuccess: (value) => ({ ok: true as const, value }),
      }),
    )).then((result) => {
      if (!result.ok) throw new Error(result.message);
      return result.value;
    }));
  };

  if (mediaTools) handle('mediaTools', mediaTools);
  const access = new StudioAccess(allowed);
  const studio = Effect.gen(function* () {
    const context = yield* (yield* SubtitleContext);
    const scheduler = Context.get(context, JobScheduler);
    studioJobs = scheduler;
    return { scheduler, db: Context.get(context, ToolkitDb), settings: Context.get(context, SettingsStore),
      worker: Context.get(context, PythonOcrWorker), state: Context.get(context, StudioScope) };
  });
  handle('studio:pick', ({ kind, extensions, suggested }) => nativeDialog(async () => {
    const filters = extensions?.length ? [{ name: 'Supported files', extensions: [...extensions] }] : undefined;
    const path = kind === 'save'
      ? (await dialog.showSaveDialog(owner(), { filters, defaultPath: suggested && basename(suggested) })).filePath
      : (await dialog.showOpenDialog(owner(), { filters, properties: [kind === 'directory' ? 'openDirectory' : 'openFile'] })).filePaths[0];
    return path ? access.pick(kind, path) : undefined;
  }));
  handle('studio:settings', () => Effect.flatMap(studio, ({ settings }) => settings.read()));
  handle('studio:saveSettings', (value) => Effect.gen(function* () {
    const { settings, scheduler } = yield* studio;
    const previous = (yield* settings.read()).fileHandling.defaultOutputDir;
    yield* attempt(() => access.folder(value.fileHandling.defaultOutputDir, previous), ValidationError);
    return yield* scheduler.saveSettings(value);
  }));
  handle('studio:probe', (path) => Effect.gen(function* () {
    yield* authorize(path);
    return yield* (yield* studio).scheduler.probe(path);
  }));
  handle('studio:submit', (request) => Effect.gen(function* () {
    const { scheduler, settings } = yield* studio;
    const previous = (yield* settings.read()).fileHandling.defaultOutputDir;
    yield* attempt(() => access.request(request, previous), ValidationError);
    return yield* scheduler.submit(request);
  }));
  handle('studio:jobs', () => Effect.gen(function* () {
    const jobs = yield* (yield* studio).db.jobs();
    for (const job of jobs) access.job(job);
    return jobs;
  }));
  handle('studio:job', (id) => Effect.gen(function* () {
    const job = yield* (yield* studio).db.job(id);
    if (job) access.job(job);
    return job;
  }));
  handle('studio:cancel', (id) => Effect.flatMap(studio, ({ scheduler }) => scheduler.cancel(id)));
  handle('studio:resume', (id) => Effect.flatMap(studio, ({ scheduler }) => scheduler.resume(id)));
  handle('studio:artifacts', () => Effect.gen(function* () {
    const items = yield* (yield* studio).db.artifacts();
    for (const item of items) if (item.exists) access.artifact(item);
    return items;
  }));
  handle('studio:exportQuality', (id, path) => Effect.gen(function* () {
    yield* attempt(() => access.output(path), ValidationError);
    yield* (yield* studio).scheduler.exportQuality(id, path);
  }));
  handle('studio:capabilities', () => Effect.flatMap(studio, ({ worker }) => worker.capabilities()));
  handle('studio:diagnostics', () => Effect.map(studio, ({ state }) => state.diagnostics()));
  handle('studio:clearDiagnostics', () => Effect.map(studio, ({ state }) => state.clearDiagnostics()));
  handle('studio:exportDiagnostics', (path) => Effect.gen(function* () {
    yield* attempt(() => access.output(path), ValidationError);
    yield* (yield* studio).scheduler.exportDiagnostics(path);
  }));
  handle('studio:readText', (path) => Effect.gen(function* () {
    yield* authorize(path);
    return yield* io(() => readQuickEdit(path), ValidationError);
  }));
  handle('studio:reveal', (path) => Effect.gen(function* () {
    yield* authorize(path);
    const file = yield* io(() => localFile(path), ValidationError);
    shell.showItemInFolder(file);
  }));

  const save = Effect.fn('ProjectStore.saveFromWindow')(function* (project: Project, previous: Project | null) {
    yield* verifyPaths(project);
    yield* (yield* ProjectStore).save(project, previous);
  });
  const recents = recentStore(root);
  handle('recentMedia', Effect.fn('IPC.recentMedia')(function* () {
    const rows = yield* recents.list();
    for (const row of rows) allowed.add(row.path);
    return rows;
  }));
  handle('clearRecentMedia', recents.clear);
  handle('activity', Effect.fn('IPC.activity')(function* () {
    return (yield* Jobs).activity();
  }));
  handle('scanScenes', Effect.fn('IPC.scanScenes')(function* (project, filmId) {
    yield* verifyPaths(project);
    const film = project.composition.films.find((item) => item.id === filmId);
    if (!film) return yield* new ValidationError({ message: 'Select a film first.' });
    return yield* (yield* Jobs).start('scenes', (report) =>
      scanScenes(film, project.composition.mediaAssets, project.settings.format, report));
  }));
  const importMedia = Effect.fn('MediaProbe.importFromWindow')(function* (path: string) {
    const asset = yield* (yield* MediaProbe).read(path);
    allowed.add(asset.linkedPath);
    yield* recents.remember({ path: asset.linkedPath, name: asset.displayName, duration: asset.sourceDurationUs })
      .pipe(Effect.catch((error) => Effect.sync(() => console.warn('Could not save recent media', error.message))));
    return asset;
  });
  const pickIso = () => nativeDialog(() => dialog.showOpenDialog(owner(), {
    properties: ['openFile'], filters: [{ name: 'DVD image', extensions: ['iso'] }],
  })).pipe(Effect.map((choice) => choice.canceled ? undefined : choice.filePaths[0]));

  handle('projects', Effect.fn('IPC.projects')(function* () {
    const result = yield* (yield* ProjectStore).list();
    for (const project of result) newProjectPaths(project);
    return result.sort((a, b) => a.name.localeCompare(b.name));
  }));
  handle('save', save);
  handle('deleteProject', Effect.fn('IPC.deleteProject')(function* (id) {
    const store = yield* ProjectStore;
    const project = yield* store.read(id);
    if (!project) {
      const pending = yield* store.read(id, true);
      if (pending?.id !== id) return yield* new ValidationError({ message: 'Project is unavailable.' });
      yield* (yield* Jobs).whenIdle(store.resumeDeletion(id));
      return true;
    }
    if (project.id !== id) return yield* new ValidationError({ message: 'Project record has an inconsistent ID.' });
    const answer = yield* nativeDialog(() => dialog.showMessageBox(owner(), {
      type: 'warning', buttons: ['Cancel', 'Delete project'], defaultId: 0, cancelId: 0,
      message: `Delete "${project.name}"?`,
      detail: 'This removes its saved edits, imported package copies, thumbnails and DVD proofs. Original files and published DVDs are kept.',
    }));
    if (answer.response !== 1) return false;
    yield* (yield* Jobs).whenIdle(store.delete(project));
    return true;
  }));
  handle('pick', Effect.fn('IPC.pick')(function* (kind) {
    const result = yield* nativeDialog(() => dialog.showOpenDialog(
      owner(),
      kind === 'folder'
        ? { properties: ['openDirectory'] }
        : {
            properties: ['openFile', ...(kind === 'video' ? ['multiSelections' as const] : [])],
            filters: [filters[kind]],
          },
    ));
    result.filePaths.forEach((path) => (kind === 'folder' ? folders : allowed).add(path));
    return result.filePaths;
  }));
  let conversions: ConversionPlan[] = [];
  let scan: { id: string; controller: AbortController } | undefined;
  handle('cancelConversionScan', Effect.fn('IPC.cancelConversionScan')(function* (id) {
    if (scan?.id === id) scan.controller.abort();
  }));
  handle('chooseConversion', Effect.fn('IPC.chooseConversion')(function* (id, kind, paths) {
    scan?.controller.abort();
    const controller = new AbortController();
    scan = { id, controller };
    // A non-modal picker can still be open when the user clicks Cancel scan.
    return yield* Effect.gen(function* () {
      if (kind === 'video') {
        if (!paths.length) return yield* new ValidationError({ message: 'Choose one or more videos.' });
        for (const path of paths) yield* authorize(path);
      } else {
        if (paths.length) return yield* new ValidationError({ message: 'Choose a DVD through the file picker.' });
        const choice = yield* nativeDialog(() => dialog.showOpenDialog(owner(),
          kind === 'dvd-folder' ? { properties: ['openDirectory'] } : {
            properties: ['openFile'], filters: [{ name: 'DVD ISO', extensions: ['iso'] }],
          },
        ));
        if (controller.signal.aborted || choice.canceled || !choice.filePaths[0]) return null;
        paths = [choice.filePaths[0]];
      }
      const result = yield* withCancellation(scanConversions(kind, [...new Set(paths)], importMedia), controller.signal)
        .pipe(Effect.catchTag('CancelledError', () => Effect.succeed(null)));
      if (!result || controller.signal.aborted) return null;
      // Keep the other utility's most recent selection usable when switching tools.
      conversions = [...conversions.filter(p => (p.kind === 'video') !== (kind === 'video')), ...result.plans];
      return { sources: result.plans.map((plan) => plan.source), warnings: result.warnings };
    }).pipe(Effect.ensuring(Effect.sync(() => { if (scan?.controller === controller) scan = undefined; })));
  }));
  handle('startConversion', Effect.fn('IPC.startConversion')(function* (items, mode) {
    const firstPlan = conversions.find(p => p.source.id === items[0]?.id);
    const selected = yield* conversionBatch(conversions.filter(p => p.kind === firstPlan?.kind), items, mode);
    const batch = selected.map(({ plan, selected }, index) => {
      const prefix = items.length === 1 ? '' : String(index + 1).padStart(2, '0') + ' ';
      const suffix = plan.title ? '.title-' + plan.title : '.converted';
      return { plan, selected, filename: prefix + safeName(plan.source.name) + suffix + '.mkv' };
    });
    const first = batch[0]!;
    const multiple = batch.length > 1;
    const choice = yield* nativeDialog(() => dialog.showSaveDialog(owner(), {
      title: multiple ? 'Name a new folder for the MKVs' : 'Save a new MKV',
      defaultPath: multiple ? 'Media Workshop exports' : first.filename,
      filters: multiple ? [] : [{ name: 'Matroska video', extensions: ['mkv'] }],
    }));
    const file = choice.filePath;
    if (choice.canceled || !file) return null;
    return yield* (yield* Jobs).start(first.plan.title ? 'extract' : 'convert', (report, published) =>
      convertBatch(batch, mode, file, report, published),
    );
  }));
  handle('extractCaptions', Effect.fn('IPC.extractCaptions')(function* (asset, index) {
    yield* authorize(asset.linkedPath);
    return yield* extractCaptions(asset, index);
  }));
  handle('exportCaptions', Effect.fn('IPC.exportCaptions')(function* (name, format, text) {
    const choice = yield* nativeDialog(() => dialog.showSaveDialog(owner(), {
      title: 'Save a new subtitle file',
      defaultPath: safeName(name) + '.edited.' + format,
      filters: [{ name: format.toUpperCase(), extensions: [format] }],
    }));
    if (choice.canceled || !choice.filePath) return false;
    yield* exportCaptions(choice.filePath, format, text);
    allowed.add(choice.filePath);
    return choice.filePath;
  }));
  handle('importMedia', (path) => Effect.flatMap(authorize(path), importMedia));
  handle('dropMedia', importMedia);
  handle('frameUrl', Effect.fn('IPC.frameUrl')(function* (path, time) {
    const source = yield* authorize(path);
    return urlFor(yield* (yield* ThumbnailService).frame(join(root, 'frames'), source, time));
  }));
  handle('chooseThumbnail', Effect.fn('IPC.chooseThumbnail')(function* (id, path, time) {
    const source = yield* authorize(path);
    const result = yield* (yield* ThumbnailService).frame(join(root, 'thumbnails', id), source, time, true);
    allowed.add(result);
    return result;
  }));
  const artwork = new Map<'scan' | 'frame', { id: string; controller: AbortController }>();
  const artworkRequest = Effect.fn('IPC.artwork')(function* <A, E, R>(
    slot: 'scan' | 'frame', id: string, project: Project, work: Effect.Effect<A, E, R>,
  ) {
    yield* verifyPaths(project);
    artwork.get(slot)?.controller.abort();
    const controller = new AbortController();
    artwork.set(slot, { id, controller });
    const contents = owner().webContents;
    const stop = () => controller.abort();
    contents.once('destroyed', stop);
    contents.once('did-start-loading', stop);
    return yield* withCancellation(work, controller.signal).pipe(Effect.ensuring(Effect.sync(() => {
      contents.off('destroyed', stop);
      contents.off('did-start-loading', stop);
      if (artwork.get(slot)?.controller === controller) artwork.delete(slot);
    })));
  });
  handle('cancelArtwork', (id) => Effect.sync(() => {
    for (const request of artwork.values()) if (request.id === id) request.controller.abort();
  }));
  handle('discoverArtwork', (id, project, filmId) =>
    artworkRequest('scan', id, project, discoverArtwork(root, project, filmId)));
  handle('previewArtwork', (id, project, filmId, time, step) =>
    artworkRequest('frame', id, project, previewArtwork(root, project, filmId, time, step)));
  handle('saveArtwork', (id, project, filmId, source) =>
    artworkRequest('frame', id, project, saveArtwork(root, project, filmId, source)).pipe(
      Effect.tap((path) => Effect.sync(() => { allowed.add(path); })),
    ));
  handle('mediaDuration', Effect.fn('IPC.mediaDuration')(function* (path) {
    return yield* (yield* MediaProbe).duration(yield* authorize(path));
  }));
  handle('mediaUrl', Effect.fn('IPC.mediaUrl')(function* (path) {
    const source = yield* authorize(path);
    return urlFor(yield* io(() => localFile(source), MediaProbeError));
  }));
  handle('previewMedia', Effect.fn('IPC.previewMedia')(function* (path, audio) {
    const source = yield* authorize(path);
    return urlFor(yield* (yield* ThumbnailService).preview(join(root, 'preview'), source, audio));
  }));
  handle('checkSources', Effect.fn('IPC.checkSources')(function* (project) {
    yield* verifyPaths(project);
    const media = yield* MediaProbe;
    return yield* Effect.forEach(project.composition.mediaAssets, media.check, { concurrency: 4 });
  }));
  handle('relink', Effect.fn('IPC.relink')(function* (asset, path) {
    const linked = yield* (yield* MediaProbe).relink(asset, yield* authorize(path));
    allowed.add(linked.linkedPath);
    return linked;
  }));
  handle('relinkFolder', Effect.fn('IPC.relinkFolder')(function* (project, folder) {
    yield* verifyPaths(project);
    if (!folders.has(folder)) return yield* new ValidationError({ message: 'Choose a folder through Media Workshop first.' });
    const result = yield* (yield* MediaProbe).relinkFolder(project.composition.mediaAssets, folder);
    for (const asset of result) allowed.add(asset.linkedPath);
    return result;
  }));
  handle('prepareSubtitle', Effect.fn('IPC.prepareSubtitle')(function* (asset, source, id) {
    yield* authorize(asset.linkedPath);
    const folder = join(root, 'subtitles', id);
    const result = yield* (yield* MediaProbe).prepareSubtitle(
      asset, folder, typeof source === 'string' ? yield* authorize(source) : source,
    );
    if (result.filePath) allowed.add(result.filePath);
    // A user-selected alias (for example /var on macOS) may canonicalize to a
    // different path in the prepared asset. Authorize only the resolved selection.
    if (result.provenance.kind === 'external') allowed.add(result.provenance.sourcePath);
    return result;
  }));
  handle('subtitles', Effect.fn('IPC.subtitles')(function* (project, filmId, streamId) {
    yield* verifyPaths(project);
    const film = project.composition.films.find((film) => film.id === filmId);
    if (!film) return yield* new ValidationError({ message: 'Film is unavailable.' });
    return yield* (yield* MediaProbe).loadSubtitleCues(project, film, streamId);
  }));
  handle('exportPackage', Effect.fn('IPC.exportPackage')(function* (project) {
    yield* verifyPaths(project);
    const choice = yield* nativeDialog(() => dialog.showSaveDialog(owner(), {
      defaultPath: `${safeName(project.name)}.nvcproject`,
      filters: [{ name: 'Disc Composer project', extensions: ['nvcproject'] }],
    }));
    if (!choice.filePath || choice.canceled) return false;
    yield* exportPackage(project, choice.filePath);
    return true;
  }));
  handle('importPackage', Effect.fn('IPC.importPackage')(function* () {
    const choice = yield* nativeDialog(() => dialog.showOpenDialog(owner(), {
      properties: ['openFile'],
      filters: [{ name: 'Disc Composer project', extensions: ['nvcproject'] }],
    }));
    const input = choice.filePaths[0];
    if (!input || choice.canceled) return null;
    const store = yield* ProjectStore;
    const project = yield* importPackage(input, join(root, 'packages'), store.save);
    newProjectPaths(project);
    return project;
  }));
  handle('importPreviousProjects', Effect.fn('IPC.importPreviousProjects')(function* () {
    const choice = yield* nativeDialog(() => dialog.showOpenDialog(owner(), {
      defaultPath: join(app.getPath('appData'), 'com.nvc.disc-composer', 'nvc-projects.db'),
      properties: ['openFile'],
      filters: [{ name: 'Disc Composer database', extensions: ['db', 'sqlite', 'sqlite3'] }],
    }));
    const input = choice.filePaths[0];
    if (!input || choice.canceled) return 0;
    const store = yield* ProjectStore;
    let count = 0;
    for (const project of yield* readPreviousProjects(input)) {
      if (!(yield* store.importPrevious(project))) continue;
      newProjectPaths(project);
      count++;
    }
    return count;
  }));
  handle('tools', Effect.fn('IPC.tools')(function* () {
    const tools: Tool[] = ['ffmpeg', 'ffprobe', 'dvdauthor', 'spumux', 'genisoimage', 'mkisofs', '7zz', '7z', ...(process.platform === 'darwin' ? (['tar'] as const) : [])];
    if (process.platform === 'darwin') tools.push('hdiutil', 'drutil', 'cdrecord');
    const available = Object.fromEntries(yield* Effect.forEach(tools, (tool) =>
      io(async () => [tool, !!(await resolveTool(tool))] as const, ValidationError), { concurrency: 4 },
    ));
    if (externalBuild) available.dvdReader = currentMediaTools().current?.dvdReader === true;
    return { ...available, nativeIso: standardBuild, nativeSubpictures: standardBuild };
  }));
  handle('jobs', Effect.fn('IPC.jobs')(function* () {
    return (yield* Jobs).list();
  }));
  handle('revealOutput', Effect.fn('IPC.revealOutput')(function* (id) {
    const job = (yield* Jobs).list().find(item => item.id === id);
    if (!job || job.state !== 'done' || !job.output || !isAbsolute(job.output) ||
      !['author', 'convert', 'extract', 'mp4', 'collection'].includes(job.kind))
      return yield* new ValidationError({ message: 'Choose a completed export.' });
    const path = job.output;
    yield* io(() => stat(path), MediaProbeError);
    shell.showItemInFolder(path);
  }));
  handle('cancel', Effect.fn('IPC.cancel')(function* (id) {
    yield* (yield* Jobs).cancel(id);
  }));
  handle('exportVideo', Effect.fn('IPC.exportVideo')(function* (project, kind) {
    yield* verifyPaths(project);
    const name = safeName(project.name);
    const choice = yield* nativeDialog(() => dialog.showSaveDialog(owner(), kind === 'mp4' ? {
      title: 'Save a new MP4', defaultPath: name + '.mp4',
      filters: [{ name: 'MP4 video', extensions: ['mp4'] }],
    } : {
      title: 'Name a new folder for your movie collection', defaultPath: name + ' Collection',
    }));
    const destination = choice.filePath;
    if (choice.canceled || !destination) return null;
    return yield* (yield* Jobs).start(kind, (report, published) =>
      exportVideo(project, kind, destination, report, published),
    );
  }));
  handle('author', Effect.fn('IPC.author')(function* (project) {
    yield* verifyPaths(project);
    const isIso = project.settings.output === 'iso';
    const name = safeName(project.name);
    const choice = yield* nativeDialog(() => dialog.showSaveDialog(owner(), {
      defaultPath: isIso ? `${name}.iso` : `${name} DVD`,
      ...(isIso ? { filters: [{ name: 'DVD image', extensions: ['iso'] }] } : {}),
    }));
    const destination = choice.filePath;
    if (!destination || choice.canceled) return null;
    return yield* (yield* Jobs).start('author', (report) => buildDisc(project, destination, undefined, report));
  }));
  handle('proofMedia', Effect.fn('IPC.proofMedia')(function* (project, pageId) {
    yield* verifyPaths(project);
    const job = (yield* Jobs).list()
      .find((job) => job.kind === 'proof' && job.state === 'done' && job.proofKey === proofKey(project));
    const index = project.menu.pages.findIndex((page) => page.id === pageId);
    if (!job?.output || index < 0) return null;
    const path = join(job.output, 'preview', `menu-${index}.webm`);
    return yield* io(() => localFile(path), MediaProbeError).pipe(
      Effect.match({ onFailure: () => null, onSuccess: urlFor }),
    );
  }));
  handle('proof', Effect.fn('IPC.proof')(function* (project) {
    yield* verifyPaths(project);
    const folder = join(root, 'proofs', project.id);
    yield* io(() => mkdir(folder, { recursive: true }), ProjectStoreError);
    return yield* (yield* Jobs).start('proof', (report) => buildDisc(
      { ...project, settings: { ...project.settings, output: 'folder' } },
      join(folder, newId()), undefined, report, true,
    ), proofKey(project));
  }));
  handle('verifyIso', Effect.fn('IPC.verifyIso')(function* () {
    const path = yield* pickIso();
    return path ? yield* (yield* Jobs).start('verifyIso', (report) => verifyIso(path, undefined, report)) : null;
  }));
  handle('driveStatus', Effect.fn('IPC.driveStatus')(function* () {
    return yield* (yield* BurnService).status();
  }));
  const confirmBurn = (source: string, target: BlankDvd) => nativeDialog(() => dialog.showMessageBox(owner(), {
    type: 'warning',
    buttons: ['Cancel', 'Burn and verify'],
    defaultId: 0, cancelId: 0,
    message: 'Write to the blank DVD and verify it?',
    detail: [source, `${target.drive} · ${target.device}`,
      `${target.media} · ${(target.bytes / 1e9).toFixed(2)} GB free`,
      'Leave this disc in the drive. Writing cannot be undone.'].join('\n'),
  }));
  handle('burnProject', Effect.fn('IPC.burnProject')(function* (project) {
    yield* verifyPaths(project);
    const target = yield* blankDvd(yield* (yield* BurnService).status());
    const prepared = yield* attempt(() => projectDvd(project, target.bytes), BurnError);
    const source = `“${safeName(project.name)}” · ${prepared.project.settings.videoKbps} kb/s video`;
    if ((yield* confirmBurn(source, target)).response !== 1) return null;
    return yield* (yield* Jobs).start('burn', (report) => burnProject(root, prepared.project, target, report));
  }));
  handle('optical', Effect.fn('IPC.optical')(function* (operation, method = 'auto') {
    if (process.platform !== 'darwin') return yield* new BurnError({ message: 'Optical drives are supported on macOS.' });
    const burn = yield* BurnService;
    let iso: string | undefined;
    if (operation === 'burn' || operation === 'verify') {
      const image = yield* pickIso();
      if (!image) return null;
      if (operation === 'burn') {
        const target = yield* blankDvd(yield* burn.status());
        if ((yield* confirmBurn(image, target)).response !== 1) return null;
        return yield* (yield* Jobs).start('burn', (report) => writeDvd(image, target, report, method));
      }
      iso = image;
    }
    if (operation === 'erase') {
      const confirmation = yield* nativeDialog(() => dialog.showMessageBox(owner(), {
        type: 'warning',
        buttons: ['Cancel', 'Erase disc'],
        defaultId: 0, cancelId: 0,
        message: 'Erase the disc in the optical drive?',
      }));
      if (confirmation.response !== 1) return null;
    }
    return yield* (yield* Jobs).start(operation, (report) =>
      burn.run(operation, undefined, (line) => report(0.5, line), iso),
    );
  }));
}

function safeName(name: string): string {
  return (
    name
      .replace(/[^\p{L}\p{N} ._-]/gu, '_')
      .trim()
      .slice(0, 100)
      .replace(/^\.+|[. ]+$/g, '') || 'Disc Composer'
  );
}

function createWindow(): void {
  window = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 760,
    minHeight: 565,
    backgroundColor: '#f6f5f1',
    title: 'Media Workshop',
    // Keep native macOS controls, centered in the renderer’s 56-point toolbar.
    ...(process.platform === 'darwin' && {
      titleBarStyle: 'hidden' as const,
      trafficLightPosition: { x: 17, y: 21 },
    }),
    webPreferences: {
      additionalArguments: [
        ...(externalBuild ? ['--workshop-external'] : []),
        ...(standardBuild ? ['--workshop-standard'] : []),
        ...(externalMediaAvailable ? ['--workshop-external-available'] : []),
        ...(externalMediaActive() ? ['--workshop-external-active'] : []),
      ],
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  const current = window;
  if (process.platform === 'darwin') {
    // Native macOS fullscreen does not set Chromium's fullscreen media query.
    const syncInset = () => current.webContents.send(macFullscreenChannel, current.isFullScreen());
    current.on('enter-full-screen', syncInset);
    current.on('leave-full-screen', syncInset);
    current.webContents.on('dom-ready', syncInset);
  }
  current.webContents.setWindowOpenHandler(({ url }) => {
    if (url === 'https://ffmpeg.org/' || url === 'https://dvdauthor.sourceforge.net/')
      void shell.openExternal(url);
    return { action: 'deny' };
  });
  current.webContents.on('will-navigate', (event) => event.preventDefault());
  current.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  );
  current.webContents.on('will-prevent-unload', (event) => {
    const leave = dialog.showMessageBoxSync(current, {
      type: 'warning',
      buttons: ['Keep editing', 'Discard unsaved changes'],
      defaultId: 0,
      cancelId: 0,
      message: 'This project has unsaved changes.',
    });
    if (leave === 1) event.preventDefault();
    else quitRequested = false;
  });
  current.on('close', (event) => {
    if (quitRequested || (!currentJobs?.busy() && !studioJobs?.busy())) return;
    event.preventDefault();
    void dialog.showMessageBox(current, {
      message: 'A media job is running. Cancel it or wait before closing.',
    });
  });
  current.on('closed', () => {
    if (window === current) window = null;
    if (quitRequested) finishQuit();
  });
  if (devUrl) void current.loadURL(devUrl);
  else void current.loadFile(join(__dirname, '../renderer/index.html'));
}

function finishQuit(): void {
  if (disposing) return;
  disposing = true;
  clearTimeout(studioTimer);
  void (runtime?.dispose() ?? Promise.resolve()).then(
    () => {
      disposed = true;
      app.quit();
    },
    (error) => {
      console.error('Could not finish closing Media Workshop:', error);
      app.exit(1);
    },
  );
}

if (hasLock) {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore();
    window?.focus();
  });
  app.on('activate', () => {
    if (!window && currentJobs && !quitRequested) createWindow();
  });
  app.on('before-quit', (event) => {
    if (disposed) return;
    event.preventDefault();
    if (quitRequested) return;
    quitRequested = true;
    // Let the renderer resolve its unsaved edits before closing the runtime.
    if (window && !window.isDestroyed()) window.close();
    else finishQuit();
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  void app.whenReady().then(async () => {
    if (quitRequested) return;
    const root = app.getPath('userData');
    runtime = createRuntime(root);
    const mediaTools = externalMediaAvailable ? await runEntry(openExternalMedia(root, {
      pick: async (name) => {
        const dvd = name === 'dvdauthor';
        const result = await dialog.showOpenDialog(owner(), {
          title: dvd ? 'Choose DVDAuthor' : 'Choose FFmpeg', buttonLabel: 'Select', properties: ['openFile', 'showHiddenFiles'],
          message: dvd ? 'Choose dvdauthor with spuunmux beside it.' : 'Choose the ffmpeg executable. Media Workshop will look for ffprobe beside it.',
        });
        return result.canceled ? undefined : result.filePaths[0];
      },
      consent: async ({ ffmpeg, ffprobe, dvd }) => {
        const result = await dialog.showMessageBox(owner(), {
          type: 'warning', message: 'Trust and run these media tools?',
          detail: [
            ffmpeg, ffprobe, ...(dvd ? [dvd.dvdauthor, dvd.spuunmux] : []),
            'These programs can access your files with your permissions. Continue only if you trust their source.',
            'Media Workshop will run them now to check compatibility. If all pass, it will use them after you quit and reopen the app.',
          ].join('\n\n'),
          buttons: ['Cancel', 'Trust and check'], defaultId: 0, cancelId: 0,
        });
        return result.response === 1;
      },
    }, runExternalProbe, externalBuild)) : undefined;
    currentJobs = await runEntry(Jobs);
    if (quitRequested) return;
    protocol.handle('disc-media', (request) => runEntry(serveMedia(request)));
    register(root, mediaTools);
    installUpdateMenu();
    createWindow();
  }).catch((error) => {
    if (quitRequested) return;
    dialog.showErrorBox('Media Workshop could not open', failure(error).message);
    process.exitCode = 1;
    finishQuit();
  });
}
