import { externalBuild } from '../mediaProfile'
import { packagedMacTool, resolveTool as mediaTool, spawnSubtitleTool } from '../tools'
import type { ChildProcess } from 'node:child_process'
import { constants } from 'node:fs'
import { access, realpath, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join, resolve, sep } from 'node:path'
import { Effect } from 'effect'
import { cancelled, CancelledError, failure, io, MediaToolError, TimeoutError } from '$lib/subtitles/errors'

interface CommandOptions {
  signal?: AbortSignal
  cwd?: string
  timeout?: number
  onLine?: (line: string) => void
  maxOutput?: number
  fatalDiagnostic?: RegExp
}

type Running = {
  child: ChildProcess
  closed: Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals) {
  if (!child.pid) return
  try {
    if (process.platform === 'win32') child.kill(signal)
    else process.kill(-child.pid, signal)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
  }
}

export class Processes {
  spawn(program: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}) {
    return Effect.acquireRelease(
      Effect.try({
        try: () => {
          const child = spawnSubtitleTool(program, args, options)
          let error: Error | undefined
          child.on('error', (cause) => { error = cause })
          // Native OCR helpers share the worker's process group.
          // A group signal can be denied after the leader exits. Throwing here
          // interrupts the other exit listeners and can prevent close from firing.
          if (process.platform !== 'win32') child.once('exit', () => {
            try { signalGroup(child, 'SIGKILL') }
            catch (cause) {
              error ??= cause instanceof Error ? cause : new Error(String(cause))
              console.warn('Could not confirm subtitle helper cleanup:', cause)
            }
          })
          const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>(
            (done) => child.once('close', (code, signal) => done({ code, signal, error })),
          )
          return { child, closed }
        },
        catch: (cause) => new MediaToolError(failure(cause)),
      }),
      (running) => this.reap(running),
    )
  }

  private reap({ child, closed }: Running) {
    return Effect.gen(function* () {
      if (child.exitCode !== null || child.signalCode !== null || !child.pid) {
        yield* Effect.promise(() => closed)
        return
      }
      yield* Effect.sync(() => signalGroup(child, 'SIGTERM'))
      yield* Effect.promise(() => closed).pipe(
        Effect.timeoutOrElse({
          duration: 1500,
          orElse: () => Effect.sync(() => signalGroup(child, 'SIGKILL')).pipe(
            Effect.andThen(Effect.promise(() => closed)),
          ),
        }),
      )
    })
  }

  run = Effect.fn('MediaToolRunner.run')(function* (
    this: Processes, program: string, args: string[], options: CommandOptions = {},
  ) {
    if (options.signal?.aborted) return yield* new CancelledError({ message: 'Cancelled' })
    const command = Effect.scoped(Effect.gen({ self: this }, function* () {
      const { child, closed } = yield* this.spawn(program, args, { cwd: options.cwd })
      return yield* Effect.callback<{ stdout: Buffer; stderr: string }, MediaToolError>((complete) => {
        const output: Buffer[] = []
        let bytes = 0
        let stderr = ''
        let pending = ''
        const fail = (message: string) => complete(Effect.fail(new MediaToolError({ message })))
        let lineFailed = false
        const emitLine = (line: string) => {
          if (lineFailed) return
          try { options.onLine!(line) } catch (cause) {
            lineFailed = true
            complete(Effect.fail(new MediaToolError(failure(cause))))
          }
        }
        if (options.onLine) {
          child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
            const lines = (pending + chunk).split('\n')
            pending = lines.pop() ?? ''
            lines.forEach(emitLine)
          })
        } else {
          child.stdout.on('data', (chunk: Buffer) => {
            bytes += chunk.length
            if (bytes > (options.maxOutput ?? 32 * 1024 * 1024)) fail(program + ' exceeded its output limit')
            else output.push(chunk)
          })
        }
        const appendDiagnostic = (chunk: string) => {
          const text = stderr + chunk
          const fatal = options.fatalDiagnostic?.exec(text)
          if (fatal) fail(fatal[0].trim())
          stderr = text.slice(-32_768)
        }
        child.stderr.setEncoding('utf8').on('data', appendDiagnostic)
        void closed.then(({ code, signal, error }) => {
          if (options.onLine && pending) emitLine(pending)
          appendDiagnostic('\n')
          if (error) complete(Effect.fail(new MediaToolError(failure(error))))
          else if (code !== 0) fail(program + ' exited with ' + (code ?? signal) + (stderr.trim() ? '\n' + stderr.trim() : ''))
          else complete(Effect.succeed({ stdout: Buffer.concat(output), stderr }))
        })
      }).pipe(Effect.timeoutOrElse({
        duration: options.timeout ?? 600_000,
        orElse: () => Effect.fail(new TimeoutError({ message: program + ' timed out' })),
      }))
    }))
    return yield* options.signal ? Effect.raceFirst(command, cancelled(options.signal)) : command
  })
}

export type Tool = 'ffmpeg' | 'ffprobe' | 'spuunmux' | 'tesseract' | 'workshop-apple'
export interface Runtime { packaged: boolean; resources: string }

export async function executable(candidate: string) {
  await access(candidate, constants.X_OK)
  if (!(await stat(candidate)).isFile()) throw new Error('Executable is not a regular file: ' + candidate)
  return candidate
}

export async function inPath(name: string) {
  const candidates = name.includes('/') ? [resolve(name)] : (process.env.PATH ?? '').split(delimiter)
    .filter(isAbsolute).map((directory) => resolve(directory, name))
  for (const candidate of candidates) {
    const found = await executable(candidate).catch(() => undefined)
    if (found) return found
  }
  throw new Error(name + ' executable was not found')
}

export async function packagedPath(root: string, relative: string) {
  const from = await realpath(root)
  const path = join(from, relative)
  const target = await realpath(path)
  if (!target.startsWith(from + sep)) throw new Error('Packaged runtime entry resolves outside the bundle: ' + relative)
  return path
}

export const resolveTool = (runtime: Runtime, name: Tool) =>
  io(() => tool(runtime, name), (cause) => new MediaToolError(failure(cause)))

export async function tool(runtime: Runtime, name: Tool) {
  if (name === 'workshop-apple') {
    const path = runtime.packaged ? packagedMacTool(name, runtime.resources) : await mediaTool(name)
    if (!path) throw new Error('Apple media helper is unavailable')
    return executable(path)
  }
  if (name === 'ffmpeg' || name === 'ffprobe') {
    const override = !runtime.packaged && process.env['NVC_' + name.toUpperCase() + '_BIN']
    if (override) return inPath(override)
    const path = await mediaTool(name)
    if (!path) throw new Error(name + ' is unavailable. Select an FFmpeg installation to use this feature.')
    return path
  }
  if (runtime.packaged && externalBuild && name === 'spuunmux') {
    const path = await mediaTool(name)
    if (!path) throw new Error('Choose DVDAuthor with spuunmux in Advanced media tools to read DVD subtitles.')
    return path
  }
  if (runtime.packaged) return packagedPath(runtime.resources, 'runtime/tools/' + name).then(executable)
  const override = process.env['NVC_' + name.toUpperCase() + '_BIN']
  return override ? inPath(override) : inPath(name)
}

export async function python(runtime: Runtime, workerRoot: string) {
  if (runtime.packaged) return executable(await packagedPath(runtime.resources, 'runtime/python/bin/python3'))
  const override = process.env.NVC_PYTHON
  // Keep the executable's invocation path so symlinked venvs retain their identity.
  if (override) return isAbsolute(override) ? executable(override) : inPath(override)
  const local = join(workerRoot, 'venv', 'bin', 'python3')
  return executable(local).catch(() => inPath('python3'))
}
