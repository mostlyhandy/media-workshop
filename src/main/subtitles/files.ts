import { publishExclusive } from '../captions'
import { chmod, lstat, mkdir, mkdtemp, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { Effect, Result, Semaphore } from 'effect'
import { CancelledError, failure, io, ValidationError } from '$lib/subtitles/errors'
import { errorMessage, type Conflict } from '$lib/subtitles/contracts'
import { inPath, type Processes } from './process'

export class OutputConflict extends Error {}
export interface OutputPolicy { mode: Conflict; subfolder: string }

export async function inputFile(path: string) {
  if (!isAbsolute(path)) throw new Error('Choose an absolute input file path')
  const canonical = await realpath(path)
  if (!(await stat(canonical)).isFile()) throw new Error('Input must be a regular file: ' + path)
  return canonical
}

export async function inputDirectory(path: string) {
  if (!isAbsolute(path)) throw new Error('Choose an absolute input directory')
  const canonical = await realpath(path)
  if (!(await stat(canonical)).isDirectory()) throw new Error('Input must be a directory: ' + path)
  return canonical
}

export function folderName(name: string) {
  if (!name || name !== name.trim() || /[/\\\0]/.test(name) || ['.', '..'].includes(name)) {
    throw new Error('Conflict folder must be a single directory name')
  }
  return name
}

export async function outputFile(path: string, extensions: readonly string[]) {
  if (!isAbsolute(path) || !extensions.includes(extname(path).toLowerCase().slice(1))) {
    throw new Error('Choose an absolute output path ending with ' + extensions.map((ext) => '.' + ext).join(' or '))
  }
  await mkdir(dirname(path), { recursive: true })
  return join(await realpath(dirname(path)), basename(path))
}

export function extensionPath(directory: string, name: string, ext: string) {
  return join(directory, name.toLowerCase().endsWith('.' + ext) ? name : name + '.' + ext)
}

export async function entry(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
}

export async function protectInputs(path: string, inputs: readonly string[]) {
  const output = await entry(path)
  for (const input of inputs) {
    if (path === input) throw new Error('Output path resolves to an input file: ' + path)
    if (!output) continue
    const original = await stat(input)
    if (output.dev === original.dev && output.ino === original.ino) throw new Error('Output is a hard link to an input: ' + path)
  }
}

export const fileIo = <A>(run: () => Promise<A>) =>
  io(run, (cause) => cause instanceof OutputConflict ? cause : new ValidationError(failure(cause)))

export function checkCancelled(signal: AbortSignal) {
  return Effect.suspend(() => signal.aborted
    ? Effect.fail(new CancelledError({ message: 'Cancelled' })) : Effect.void)
}

export function tempDirectory(prefix: string) {
  return Effect.acquireRelease(fileIo(() => mkdtemp(prefix)),
    (directory) => fileIo(() => rm(directory, { recursive: true, force: true })).pipe(Effect.orDie))
}

export function stage<A, E, R>(destination: string, work: (directory: string) => Effect.Effect<A, E, R>) {
  return Effect.scoped(Effect.flatMap(tempDirectory(join(dirname(destination), '.subtitle-toolkit-')), work))
}

interface StagedOutput { temporary: string; destination: string }

async function reserveConflict(path: string, subfolder: string) {
  const parent = dirname(path)
  const directory = join(parent, folderName(subfolder))
  await mkdir(directory, { recursive: true })
  if (await realpath(directory) !== directory) throw new Error('Conflict folder must be a regular directory')
  const ext = extname(path)
  const base = basename(path, ext)
  for (let number = 0; number < 10000; number++) {
    const backup = join(directory, base + (number ? '.' + number : '') + ext)
    const linked = await publishExclusive(path, backup).then(() => true, (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error
      return false
    })
    if (linked) return backup
  }
  throw new Error('Could not find a free conflict backup path for ' + path)
}

type Preserve = (oldPath: string, staged: string, mode: number) => Effect.Effect<void, ValidationError | OutputConflict>

async function rollbackOutput(destination: string, published: BigIntStats, backup?: string) {
  // Capture the file at the path, then restore with a no-replace link. A
  // writer can replace the destination even while rollback is in progress.
  const withdrawn = join(dirname(destination), 'subtitle-toolkit-withdrawn-' + randomUUID() + extname(destination))
  await rename(destination, withdrawn)
  let changed: boolean
  try {
    const file = await lstat(withdrawn, { bigint: true })
    changed = file.dev !== published.dev || file.ino !== published.ino || file.size !== published.size || file.mtimeNs !== published.mtimeNs
    const restore = changed ? withdrawn : backup
    if (restore) await publishExclusive(restore, destination)
  } catch (cause) {
    throw new Error(errorMessage(cause) + '\nRecovery file: ' + withdrawn, { cause })
  }
  await unlink(withdrawn)
  if (changed) throw new Error('Destination changed after publication: ' + destination)
  if (backup) await unlink(backup)
}

export class Outputs {
  // Reserve all destinations together, including both members of a VobSub pair.
  private readonly pending = new Map<string, { lock: Semaphore.Semaphore; users: number }>()

  publish = Effect.fn('Outputs.publish')(function* (this: Outputs, staged: StagedOutput[], policy: OutputPolicy,
    signal: AbortSignal, preserve?: Preserve) {
    const destinations = staged.map(({ destination }) => resolve(destination)).sort()
    if (new Set(destinations).size !== destinations.length) return yield* new ValidationError({ message: 'Duplicate output paths' })
    // Canonical lock ordering lets disjoint publications proceed without deadlocks.
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => destinations.map((path) => {
        const entry = this.pending.get(path) ?? { lock: Semaphore.makeUnsafe(1), users: 0 }
        entry.users++
        this.pending.set(path, entry)
        return { path, entry }
      })),
      (entries) => entries.reduceRight((write, { entry }) => entry.lock.withPermit(write),
        Effect.uninterruptible(this.write(staged, policy, signal, preserve))),
      (entries) => Effect.sync(() => {
        for (const { path, entry } of entries) if (--entry.users === 0) this.pending.delete(path)
      }),
    )
  })

  private write = Effect.fn('Outputs.write')(function* (this: Outputs, staged: StagedOutput[], policy: OutputPolicy,
    signal: AbortSignal, preserve?: Preserve) {
    const entries = yield* fileIo(() => Promise.all(staged.map(async (output) => ({
      ...output, current: await entry(output.destination),
    }))))
    for (const { current, destination } of entries) {
      if (current && !current.isFile()) return yield* new ValidationError({ message: 'Output destination is not a regular file: ' + destination })
      if (current && (policy.mode === 'ask' || policy.mode === 'skip')) return yield* Effect.fail(new OutputConflict('Output already exists: ' + destination))
    }
    const backups = new Map<string, string>()
    const written: { destination: string; identity: BigIntStats }[] = []
    const publication = yield* Effect.result(Effect.gen(function* () {
      for (const output of entries) {
        if (!output.current) continue
        if (preserve) yield* preserve(output.destination, output.temporary, output.current.mode)
        backups.set(output.destination, yield* fileIo(() => reserveConflict(output.destination, policy.subfolder)))
      }
      yield* checkCancelled(signal)
      for (const { current, temporary, destination } of entries) {
        let identity = entries.length > 1 ? yield* fileIo(() => lstat(temporary, { bigint: true })) : undefined
        if (current) {
          const latest = yield* fileIo(() => entry(destination))
          if (latest?.ino !== current.ino || latest.dev !== current.dev || latest.size !== current.size || latest.mtimeMs !== current.mtimeMs) {
            return yield* Effect.fail(new OutputConflict('Destination changed during the job: ' + destination))
          }
          yield* fileIo(() => rename(temporary, destination))
        } else {
          const method = yield* fileIo(() => publishExclusive(temporary, destination)).pipe(Effect.mapError((error) =>
            error instanceof ValidationError && (error.cause as NodeJS.ErrnoException)?.code === 'EEXIST'
              ? new OutputConflict(error.message) : error))
          if (identity && method === 'copied') identity = yield* fileIo(() => lstat(destination, { bigint: true }))
        }
        if (identity) written.push({ destination, identity })
      }
    }))
    if (Result.isFailure(publication)) {
      const rollback = yield* Effect.promise(() => Promise.allSettled(written.map(async ({ destination, identity }) => {
        await rollbackOutput(destination, identity, backups.get(destination))
        backups.delete(destination)
      })))
      const errors = rollback.flatMap((item) => item.status === 'rejected' ? [errorMessage(item.reason)] : [])
      if (errors.length) {
        const recovery = backups.size ? '\nRecovery files: ' + [...backups.values()].join(', ') : ''
        return yield* new ValidationError({ message: publication.failure.message + '\nOutput rollback failed: ' + errors.join(', ') + recovery })
      }
    } else {
      return
    }
    for (const backup of backups.values()) yield* fileIo(() => unlink(backup))
    if (Result.isFailure(publication)) return yield* Effect.fail(publication.failure)
  })

  text = Effect.fn('Outputs.text')(function* (this: Outputs, path: string, text: string, policy: OutputPolicy, signal: AbortSignal) {
    yield* stage(path, (directory) => Effect.gen({ self: this }, function* () {
      const temporary = join(directory, basename(path))
      yield* fileIo(() => writeFile(temporary, text, { flag: 'wx' }))
      yield* this.publish([{ temporary, destination: path }], policy, signal)
    }))
  })
}

export const preserveEmbedAttributes = Effect.fn('MediaToolRunner.preserveEmbedAttributes')(function* (
  processes: Processes, oldPath: string, staged: string, mode: number, warning: (message: string) => void,
) {
  // Apply permissions after copying xattrs, which may require a writable file.
  const warn = (error: unknown) => Effect.sync(() => warning('Could not preserve embed attributes: ' + errorMessage(error)))
  if (process.platform === 'darwin') {
    yield* Effect.gen(function* () {
      const { stdout } = yield* processes.run('/usr/bin/xattr', [oldPath], { timeout: 5000 })
      for (const name of stdout.toString().split('\n')) {
        if (name !== 'com.apple.FinderInfo' && !name.startsWith('com.apple.metadata:')) continue
        yield* Effect.gen(function* () {
          const { stdout: value } = yield* processes.run('/usr/bin/xattr', ['-px', name, oldPath], { timeout: 5000 })
          yield* processes.run('/usr/bin/xattr', ['-wx', name, value.toString().replace(/\s/g, ''), staged], { timeout: 5000 })
        }).pipe(Effect.catch(warn))
      }
    }).pipe(Effect.catch(warn))
  } else if (process.platform === 'linux') {
    yield* Effect.gen(function* () {
      const [get, set] = yield* fileIo(() => Promise.all([inPath('getfattr'), inPath('setfattr')]))
      const { stdout } = yield* processes.run(get, ['-d', '-m', '^user\\.', '-e', 'hex', '--absolute-names', '--', oldPath], { timeout: 5000 })
      for (const line of stdout.toString().split('\n')) {
        const attribute = /^(user\.[^=]+)=(0x[0-9a-f]*|"")$/i.exec(line)
        if (!attribute) continue
        const [, name = '', value = ''] = attribute
        yield* processes.run(set, ['-n', name, '-v', value === '""' ? '' : value, '--', staged], { timeout: 5000 }).pipe(Effect.catch(warn))
      }
    }).pipe(Effect.catch(warn))
  }
  yield* fileIo(() => chmod(staged, mode & 0o777))
})
