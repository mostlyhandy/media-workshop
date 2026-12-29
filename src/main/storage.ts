import { link, lstat, mkdir, open, readdir, realpath, readFile, rename, rm, rmdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';
import { mapProjectPaths, type Project } from '$lib/project';
import { randomUUID } from 'node:crypto';
import { Context, Effect, Layer, Schema, Scope, Semaphore } from 'effect';
import { ProjectSchema } from '$lib/schemas';
import { decodeJson } from './contracts';
import { ConflictError, ProjectStoreError, ValidationError, attempt, errno, io } from './errors';

const storeIo = <A>(operation: () => PromiseLike<A>) => io(operation, ProjectStoreError);
const storeError = (message: string) => new ProjectStoreError({ message });
const allowMissing = <A>(effect: Effect.Effect<A, ProjectStoreError>) => effect.pipe(
  Effect.catchTag('ProjectStoreError', (error) => errno(error.cause) === 'ENOENT'
    ? Effect.succeed(null) : Effect.fail(error)),
);

export const atomicJson = Effect.fn('ProjectStore.atomicJson')(function* (path: string, data: unknown, createOnly = false) {
  yield* storeIo(() => mkdir(dirname(path), { recursive: true }));
  const temporary = `${path}.${randomUUID()}.tmp`;
  yield* Effect.scoped(Effect.gen(function* () {
    const scope = yield* Scope.Scope;
    yield* Effect.scoped(Effect.gen(function* () {
      const file = yield* Effect.acquireRelease(
        Effect.gen(function* () {
          const file = yield* storeIo(() => open(temporary, 'wx', 0o600));
          yield* Scope.addFinalizer(scope, Effect.promise(() => rm(temporary, { force: true })));
          return file;
        }),
        (file) => Effect.promise(() => file.close()),
      );
      yield* storeIo(() => file.writeFile(JSON.stringify(data)));
      yield* storeIo(() => file.sync());
    }));
    yield* storeIo(() => createOnly ? link(temporary, path) : rename(temporary, path));
  }));
});

export const readJson = Effect.fn('ProjectStore.readJson')(function* <S extends Schema.Constraint>(path: string, schema: S) {
  const body = yield* allowMissing(storeIo(() => readFile(path, 'utf8')));
  return body === null ? null : yield* decodeJson(schema, body);
});

export function validProjectId(id: string): string {
  if (typeof id !== 'string' || !/^[\da-f-]{36}$/i.test(id)) throw new ValidationError({ message: 'Invalid project ID.' });
  return id;
}

export const listProjects = Effect.fn('ProjectStore.list')(function* (root: string) {
  const folder = join(root, 'projects');
  yield* storeIo(() => mkdir(folder, { recursive: true }));
  const records = (yield* storeIo(() => readdir(folder))).filter((name) => /^[\da-f-]{36}\.json$/i.test(name));
  return yield* Effect.forEach(records, (name) => Effect.gen(function* () {
    const project = yield* readJson(join(folder, name), ProjectSchema);
    if (!project || name !== `${project.id}.json`) return yield* storeError('Project record has an inconsistent ID.');
    return project;
  }), { concurrency: 4 });
});

const artifactTypes = ['packages', 'thumbnails', 'subtitles', 'proofs'] as const;

const artifactFolders = Effect.fn('ProjectStore.artifactFolders')(function* (root: string, id: string) {
  const result: string[] = [];
  for (const type of artifactTypes) {
    const base = join(root, type);
    const folder = join(base, validProjectId(id));
    const baseInfo = yield* allowMissing(storeIo(() => lstat(base)));
    if (!baseInfo) continue;
    if (!baseInfo.isDirectory()) return yield* storeError(`Unexpected link or file in ${base}.`);
    const folderInfo = yield* allowMissing(storeIo(() => lstat(folder)));
    if (!folderInfo) continue;
    if (!folderInfo.isDirectory()) return yield* storeError(`Unexpected link or file in ${base}.`);
    result.push(folder);
  }
  return result;
});

const artifactReceipt = Schema.Array(Schema.Struct({
  name: Schema.String, ino: Schema.Int, size: Schema.Int, mtimeMs: Schema.Finite,
}));

// The producer records the files it created before publishing the package or proof.
export const recordArtifacts = Effect.fn('ProjectStore.recordArtifacts')(function* (folder: string, names: string[], receipt = 'owned-files.json') {
  const files: Array<typeof artifactReceipt.Type[number]> = [];
  for (const name of names) {
    const { ino, size, mtimeMs } = yield* storeIo(() => lstat(join(folder, name)));
    files.push({ name, ino, size, mtimeMs });
  }
  yield* atomicJson(join(folder, receipt), files);
});

// Record the staged inode before exposing the file to other writers.
export const publishArtifact = (work: string, folder: string, name: string) => Effect.uninterruptible(Effect.gen(function* () {
  const receipt = randomUUID() + '.json';
  yield* recordArtifacts(work, [name], receipt);
  const publishedReceipt = join(folder, receipt);
  yield* storeIo(() => link(join(work, receipt), publishedReceipt));
  yield* storeIo(() => link(join(work, name), join(folder, name))).pipe(
    Effect.onError(() => Effect.promise(() => rm(publishedReceipt, { force: true }))),
  );
}));

const removeEmpty = (folder: string) => storeIo(() => rmdir(folder)).pipe(
  Effect.catchTag('ProjectStoreError', (error) =>
    ['ENOENT', 'ENOTDIR', 'ENOTEMPTY', 'EEXIST'].includes(errno(error.cause) ?? '')
      ? Effect.void : Effect.fail(error)),
);

const reclaim = Effect.fn('ProjectStore.reclaim')(function* (folder: string, receipt: string) {
  const path = join(folder, receipt);
  const owned = yield* readJson(path, artifactReceipt);
  if (!owned) return;
  const canonical = yield* storeIo(() => realpath(folder));
  const parents = new Set<string>();
  for (const item of owned) {
    if (isAbsolute(item.name) || item.name.split(/[\\\\/]/).some((part) => !part || part === '..' || part === '.'))
      return yield* storeError('Invalid project artifact record.');
    const target = join(canonical, item.name);
    const parent = dirname(target);
    if ((yield* allowMissing(storeIo(() => realpath(parent)))) !== parent) continue;
    if (parent !== canonical) parents.add(parent);
    const info = yield* allowMissing(storeIo(() => lstat(target)));
    if (info?.isFile() && info.ino === item.ino && info.size === item.size && info.mtimeMs === item.mtimeMs)
      yield* allowMissing(storeIo(() => rm(target)));
  }
  for (const parent of parents) yield* removeEmpty(parent);
  yield* storeIo(() => rm(path));
});

export const reclaimPackage = Effect.fn('ProjectStore.reclaimPackage')(function* (folder: string) {
  yield* reclaim(folder, 'owned-files.json');
  yield* removeEmpty(join(folder, 'media'));
  yield* removeEmpty(folder);
});

export const finishDeletion = Effect.fn('ProjectStore.finishDeletion')(function* (root: string, id: string) {
  for (const folder of yield* artifactFolders(root, id)) {
    switch (basename(dirname(folder))) {
      case 'packages':
        yield* reclaimPackage(folder);
        continue;
      case 'thumbnails':
      case 'subtitles':
        for (const name of yield* storeIo(() => readdir(folder)))
          if (/^(?:[\da-f]{64}|[\da-f-]{36})\.json$/.test(name)) yield* reclaim(folder, name);
        break;
      case 'proofs':
        for (const proof of yield* storeIo(() => readdir(folder, { withFileTypes: true }))) {
          if (!proof.isDirectory() || !/^[\da-f-]{36}$/i.test(proof.name)) continue;
          const output = join(folder, proof.name);
          yield* reclaim(output, 'owned-files.json');
          yield* removeEmpty(join(output, 'AUDIO_TS'));
          yield* removeEmpty(output);
        }
        break;
    }
    yield* removeEmpty(folder);
  }
  yield* storeIo(() => rm(join(root, 'projects', `${validProjectId(id)}.deleting`)));
});

export const deleteProject = Effect.fn('ProjectStore.delete')(function* (root: string, project: Project) {
  const id = yield* attempt(() => validProjectId(project.id), ValidationError);
  const folders = yield* artifactFolders(root, id);
  const directories = yield* storeIo(() => Promise.all(folders.map((dir) => realpath(dir))));
  for (const other of yield* listProjects(root)) {
    if (other.id === id) continue;
    const paths = new Set<string>();
    mapProjectPaths(other, (path) => { paths.add(path); return path; });
    for (const path of paths) {
      const actual = (yield* allowMissing(storeIo(() => realpath(path)))) ?? path;
      if (directories.some((dir) => actual.startsWith(dir + sep)))
        return yield* new ConflictError({ message: `"${other.name}" uses files owned by this project. Relink those files first.` });
    }
  }
  const record = join(root, 'projects', id);
  // Commit the removal before reclaiming generated files. Startup resumes an interrupted cleanup.
  yield* storeIo(() => rename(record + '.json', record + '.deleting'));
  yield* finishDeletion(root, id);
});


const makeStore = Effect.fn('ProjectStore.open')(function* (root: string) {
  const folder = join(root, 'projects');
  const lock = yield* Semaphore.make(1);
  const recordPath = (id: string, pending = false) => join(folder, `${validProjectId(id)}.${pending ? 'deleting' : 'json'}`);
  yield* storeIo(() => mkdir(folder, { recursive: true }));
  for (const name of yield* storeIo(() => readdir(folder))) {
    if (/^[\da-f-]{36}\.deleting$/i.test(name)) {
      yield* finishDeletion(root, name.slice(0, -9)).pipe(Effect.catch((error) =>
        Effect.sync(() => console.error('Could not finish project cleanup:', error)),
      ));
    }
  }
  return {
    list: () => lock.withPermit(listProjects(root)),
    read: (id: string, pending = false) => readJson(recordPath(id, pending), ProjectSchema),
    save: (project: Project, previous: Project | null = null) => lock.withPermit(Effect.gen(function* () {
      const path = recordPath(project.id);
      const current = yield* readJson(path, ProjectSchema);
      // Both snapshots have passed the same schema. JSON omits optional undefined fields just as the file does.
      if (JSON.stringify(current) !== JSON.stringify(previous))
        return yield* new ConflictError({ message: 'A newer edit or deletion prevents this save. Reopen the project to use its latest version.' });
      yield* atomicJson(path, project, current === null);
    })),
    resumeDeletion: (id: string) => lock.withPermit(finishDeletion(root, id)),
    delete: (confirmed: Project) => lock.withPermit(Effect.gen(function* () {
      const current = yield* readJson(recordPath(confirmed.id), ProjectSchema);
      if (JSON.stringify(current) !== JSON.stringify(confirmed))
        return yield* new ConflictError({ message: 'The project changed while deletion was being confirmed. Review it before deleting.' });
      yield* deleteProject(root, confirmed);
    })),
    importPrevious: (project: Project) => lock.withPermit(Effect.gen(function* () {
      const path = recordPath(project.id);
      if (yield* allowMissing(storeIo(() => lstat(path)))) return false;
      yield* atomicJson(path, project, true);
      return true;
    })),
  };
});

export class ProjectStore extends Context.Service<ProjectStore, Effect.Success<ReturnType<typeof makeStore>>>()('DiscComposer/ProjectStore') {
  static live(root: string) {
    return Layer.effect(this, makeStore(root));
  }
}
