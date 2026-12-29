import { createReadStream, createWriteStream } from 'node:fs';
import { once } from 'node:events';
import { link, mkdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable, Transform } from 'node:stream';
import { createHash } from 'node:crypto';
import { Effect, Schema } from 'effect';
import { openPromise, type Entry, type ZipFile as ReadZip } from 'yauzl';
import { ZipFile } from 'yazl';
import { createProject, mapProjectPaths, reconcileProject, type Project } from '$lib/project';
import type { PackageWorkspace } from '$lib/types/packageContract';
import { toFilmComposition, toWireFilmComposition } from '$lib/services/packageComposition';
import { documentFromConfig, documentToConfig } from '$lib/services/menuExperienceDocument';
import { dvdRate } from '$lib/dvd';
import { compileFilmTimeline } from '$lib/services/filmTimeline';
import { reclaimPackage, recordArtifacts } from './storage';
import { PackageWorkspaceSchema, ProjectNameSchema } from '$lib/schemas';
import { decodeJson } from './contracts';
import { ConflictError, ProjectStoreError, ValidationError, attempt, errno, failure, io } from './errors';
import { staging } from './resources';
import { publishDirectory } from './publish';
import { localFile } from './tools';

const packageIo = <A>(operation: () => PromiseLike<A>) => io(operation, ProjectStoreError);
const invalid = (message: string) => new ValidationError({ message });

const format = 'nvc-disc-composer-project';
const manifestName = 'manifest.json';
const maxManifest = 16 * 1024 * 1024;
const maxFiles = 10_000;
const PackageAssetSchema = Schema.Struct({
  archive_path: Schema.String.check(Schema.makeFilter(safeName)),
  size: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  sha256: Schema.String.check(Schema.isPattern(/^[\da-f]{64}$/i)),
});

export const ManifestSchema = Schema.Struct({
  format: Schema.Literal(format),
  version: Schema.Literal(1),
  exported_at: Schema.String,
  project: Schema.Struct({ name: ProjectNameSchema, thumbnail_path: Schema.NullOr(Schema.String) }),
  workspace: PackageWorkspaceSchema,
  assets: Schema.Array(PackageAssetSchema),
});

type PackageAsset = typeof PackageAssetSchema.Type;

function workspaceFor(project: Project): PackageWorkspace {
  return {
    ...toWireFilmComposition(project.composition),
    menu_config: project.menu,
    delete_menu_config: false,
    project_settings: {
      video_format: project.settings.format,
      output_dir: '',
      temp_dir: null,
      audio_format: project.settings.audio,
      aspect_ratio: project.settings.aspect,
      video_bitrate: project.settings.videoKbps,
      audio_bitrate: project.settings.audioKbps,
      audio_sample_rate: project.importedEncoding?.audio_sample_rate ?? 48_000,
      quality_preset: project.importedEncoding?.quality_preset ?? 'Balanced',
      two_pass_encoding: project.settings.twoPass,
      hardware_acceleration: project.importedEncoding?.hardware_acceleration ?? false,
      disc_format: project.settings.capacity,
      disc_capacity: project.settings.capacity === 'DVD-5' ? 'single' : 'dual',
      output_as_iso: project.settings.output === 'iso',
    },
  };
}

export function projectFromWorkspace(name: string, workspace: PackageWorkspace): Project {
  if (
    typeof name !== 'string' ||
    !name.trim() ||
    name.length > 200 ||
    !Array.isArray(workspace.media_assets) ||
    !Array.isArray(workspace.films)
  )
    throw new Error('Project manifest contains invalid workspace metadata.');
  const project = createProject(name);
  const settings = workspace.project_settings;
  if (settings) {
    if (
      !['NTSC', 'PAL'].includes(settings.video_format) ||
      !['4:3', '16:9'].includes(settings.aspect_ratio) ||
      !['AC3', 'MP2', 'PCM'].includes(settings.audio_format)
    )
      throw new Error('Project package contains unsupported DVD settings.');
    project.importedEncoding = {
      quality_preset: settings.quality_preset,
      hardware_acceleration: settings.hardware_acceleration,
      audio_sample_rate: settings.audio_sample_rate,
    };
    project.settings = {
      format: settings.video_format,
      aspect: settings.aspect_ratio,
      audio: settings.audio_format,
      capacity:
        settings.disc_capacity === 'dual' || settings.disc_format === 'DVD-9' ? 'DVD-9' : 'DVD-5',
      output: settings.output_as_iso === false ? 'folder' : 'iso',
      twoPass: !!settings.two_pass_encoding,
      videoKbps:
        Number.isSafeInteger(settings.video_bitrate) && settings.video_bitrate > 0
          ? settings.video_bitrate
          : project.settings.videoKbps,
      audioKbps:
        Number.isSafeInteger(settings.audio_bitrate) && settings.audio_bitrate > 0
          ? settings.audio_bitrate
          : project.settings.audioKbps,
    };
  }
  project.composition = toFilmComposition(workspace);
  if (workspace.menu_config) project.menu = documentToConfig(documentFromConfig(workspace.menu_config));
  const rate = dvdRate(project.settings.format);
  for (const film of project.composition.films)
    compileFilmTimeline(film, project.composition.mediaAssets, rate);
  return project;
}

async function checksum(
  stream: Readable,
  expected?: PackageAsset,
  target?: string,
): Promise<{ size: number; sha256: string }> {
  const hash = createHash('sha256');
  let size = 0;
  const inspect = (chunk: Buffer) => {
    size += chunk.length;
    if (expected && size > expected.size) return new Error('Package entry exceeded its declared size.');
    hash.update(chunk);
    return null;
  };
  if (target)
    await pipeline(
      stream,
      new Transform({
        transform(chunk: Buffer, _encoding, done) {
          done(inspect(chunk), chunk);
        },
      }),
      createWriteStream(target, { flags: 'wx', mode: 0o600 }),
    );
  else for await (const chunk of stream) {
    const error = inspect(chunk as Buffer);
    if (error) throw error;
  }
  const sha256 = hash.digest('hex');
  if (expected && (size !== expected.size || sha256 !== expected.sha256.toLowerCase()))
    throw new Error(`Media checksum failed for ${expected.archive_path}.`);
  return { size, sha256 };
}

export const exportPackage = Effect.fn('ProjectPackage.export')(function* (project: Project, destination: string) {
  return yield* Effect.scoped(Effect.gen(function* () {
    const paths = new Set<string>();
    mapProjectPaths(project, (path) => {
      if (path) paths.add(path);
      return path;
    });
    if (paths.size > maxFiles) return yield* invalid('Project has too many referenced files.');
    const mapping = new Map<string, string>();
    const staged = yield* staging(join(dirname(destination), '.disc-package-'), ProjectStoreError);
    const entries: Array<{ source: string; asset: PackageAsset }> = [];
    for (const path of paths) {
      const source = yield* packageIo(() => localFile(path));
      const archive_path = `media/${String(entries.length + 1).padStart(4, '0')}-${basename(source)
        .replace(/[^a-z0-9._-]/gi, '_')
        .slice(-150)}`;
      mapping.set(path, archive_path);
      const sum = yield* packageIo(() => checksum(createReadStream(source)));
      entries.push({ source, asset: { archive_path, ...sum } });
    }
    const portable = mapProjectPaths(project, (path) => mapping.get(path) ?? path);
    const manifest: typeof ManifestSchema.Type = {
      format,
      version: 1,
      exported_at: new Date().toISOString(),
      project: { name: project.name, thumbnail_path: portable.thumbnailPath ?? null },
      workspace: workspaceFor(portable),
      assets: entries.map((entry) => entry.asset),
    };
    const content = Buffer.from(JSON.stringify(manifest));
    if (content.length > maxManifest) return yield* invalid('Project manifest exceeds 16 MiB.');
    const archive = new ZipFile();
    const cancellation = new AbortController();
    const readers: Promise<void>[] = [];
    const temporary = join(staged, 'project.nvcproject');
    yield* Effect.scoped(Effect.gen(function* () {
      const result = yield* Effect.acquireRelease(
        attempt(() => {
          const output = createWriteStream(temporary, { flags: 'wx', mode: 0o600 });
          const write = pipeline(archive.outputStream, output, { signal: cancellation.signal });
          void write.catch(() => {});
          archive.on('error', (error) => (archive.outputStream as Readable).destroy(error));
          archive.addBuffer(content, manifestName);
          for (const { source, asset } of entries) {
            archive.addReadStreamLazy(asset.archive_path, { compress: false, size: asset.size }, (callback) => {
              if (cancellation.signal.aborted) {
                callback(new Error('Package export stopped.'), Readable.from([]));
                return;
              }
              const hash = createHash('sha256');
              const verifier = new Transform({
                transform(chunk: Buffer, _encoding, done) {
                  hash.update(chunk);
                  done(null, chunk);
                },
                flush(done) {
                  done(hash.digest('hex') === asset.sha256 ? null : new Error('A source changed during export.'));
                },
              });
              readers.push(pipeline(createReadStream(source), verifier, { signal: cancellation.signal })
                .catch((error) => { archive.emit('error', error); }));
              callback(null, verifier);
            });
          }
          archive.end();
          return write;
        }, ProjectStoreError),
        (write) => Effect.promise(async () => {
          cancellation.abort();
          await Promise.allSettled([write, ...readers]);
        }),
      );
      yield* Effect.tryPromise({ try: () => result, catch: (cause) => new ProjectStoreError(failure(cause)) });
    }));
    yield* packageIo(() => link(temporary, destination)).pipe(
      Effect.mapError((error) => errno(error.cause) === 'EEXIST'
        ? new ConflictError({ message: 'Choose a new package name. An item already exists there.', cause: error.cause })
        : error),
    );
  }));
});

function safeName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^media\/[\p{L}\p{N}][^/\\:\u0000-\u001f]*$/u.test(value) &&
    !/[. ]$/.test(value) &&
    value.length <= 250
  );
}

async function readArchiveManifest(zip: ReadZip) {
  if (zip.entryCount > maxFiles + 1) throw new Error('Project package contains too many files.');
  const entries = new Map<string, Entry>();
  const folded = new Set<string>();
  for await (const entry of zip.eachEntry()) {
    const name = entry.fileName;
    if (name !== manifestName && !safeName(name))
      throw new Error('Package contains an unsafe archive name.');
    const comparison = name.normalize('NFC').toLowerCase();
    if (folded.has(comparison)) throw new Error('Package contains duplicate names.');
    folded.add(comparison);
    entries.set(name, entry);
  }
  const header = entries.get(manifestName);
  if (!header || header.uncompressedSize > maxManifest)
    throw new Error('Project manifest is missing or too large.');
  const body = await zip.openReadStreamPromise(header);
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of body) {
    bytes += (chunk as Buffer).length;
    if (bytes > maxManifest) throw new Error('Project manifest is too large.');
    chunks.push(chunk as Buffer);
  }
  return { entries, manifestText: Buffer.concat(chunks).toString('utf8') };
}

export const importPackage = Effect.fn('ProjectPackage.import')(function* <E, R>(
  input: string,
  root: string,
  persist: (project: Project) => Effect.Effect<void, E, R>,
) {
  return yield* Effect.scoped(Effect.gen(function* () {
    yield* packageIo(() => mkdir(root, { recursive: true }));
    const stage = yield* staging(join(root, '.import-'), ProjectStoreError);
    const source = yield* packageIo(() => localFile(input));
    const zip = yield* Effect.acquireRelease(packageIo(() => openPromise(source, {
      autoClose: false,
      strictFileNames: true,
      validateEntrySizes: true,
    })), (archive) => Effect.promise(async () => {
      const closed = once(archive, 'close');
      archive.close();
      await closed;
    }));
    const { entries, manifestText } = yield* packageIo(() => readArchiveManifest(zip));
    const manifest = yield* decodeJson(ManifestSchema, manifestText);
    if (entries.size !== manifest.assets.length + 1)
      return yield* invalid('Package entries do not match the manifest.');
    const workspace = yield* attempt(() => projectFromWorkspace(manifest.project.name, manifest.workspace), ValidationError);
    workspace.thumbnailPath = manifest.project.thumbnail_path;
    const project = reconcileProject(workspace);
    const finalRoot = join(root, project.id);
    const valid = new Set<string>();
    yield* packageIo(() => mkdir(join(stage, 'media')));
    for (const asset of manifest.assets) {
      const name = asset.archive_path;
      const entry = entries.get(name);
      if (
        !entry ||
        valid.has(name) ||
        entry.uncompressedSize !== asset.size
      )
        return yield* invalid('Package has an invalid media entry.');
      valid.add(name);
      yield* packageIo(async () => checksum(await zip.openReadStreamPromise(entry), asset, join(stage, name)));
    }
    const result = yield* attempt(() => mapProjectPaths(project, (path) => {
      if (!path) return path;
      if (!valid.has(path)) throw new Error('Project references undeclared package media.');
      return join(finalRoot, path);
    }), ValidationError);
    yield* recordArtifacts(stage, [...valid]);
    // Commit both the published media and its project record, or roll back the media.
    yield* Effect.uninterruptible(Effect.gen(function* () {
      yield* attempt(() => publishDirectory(stage, finalRoot), ProjectStoreError);
      yield* persist(result).pipe(Effect.onError(() =>
        reclaimPackage(finalRoot).pipe(Effect.orDie),
      ));
    }));
    return result;
  }));
});
