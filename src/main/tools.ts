import { constants, createReadStream, createWriteStream } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { externalMediaActive, selectedMediaTool } from './externalMedia';
import { externalBuild, standardBuild, macMediaTools } from './mediaProfile';
import { basename, delimiter, isAbsolute, join } from 'node:path';
import { Context, Data, Effect, Layer } from 'effect';
import { CancelledError, ToolError, TimeoutError, failure } from './errors';
import { pipeline } from 'node:stream/promises';

export type Tool =
  | 'workshop-apple'
  | 'ffmpeg'
  | 'ffprobe'
  | 'dvdauthor'
  | 'spuunmux'
  | 'spumux'
  | 'mkisofs'
  | 'genisoimage'
  | '7zz'
  | '7z'
  | 'tar'
  | 'cdrecord'
  | 'hdiutil'
  | 'drutil'
  | 'diskutil';

export { macMediaTools };

export function packagedMacTool(tool: Tool, resources: string): string | null {
  if (tool === 'workshop-apple' || macMediaTools.some(name => name === tool)) return join(resources, '..', 'Helpers', tool);
  if (tool === 'diskutil') return '/usr/sbin/diskutil';
  if (tool === 'tar' || tool === 'hdiutil' || tool === 'drutil') return join('/usr/bin', tool);
  return null;
}

async function executable(path: string): Promise<boolean> {
  return access(path, constants.X_OK).then(() => stat(path)).then(
    (info) => info.isFile(), () => false,
  );
}

function macResources() {
  return process.platform === 'darwin' && !process.defaultApp && process.resourcesPath;
}

export async function resolveTool(tool: Tool): Promise<string | null> {
  const resources = macResources();
  if (resources) {
    if (externalBuild && (tool === 'ffmpeg' || tool === 'ffprobe' || tool === 'dvdauthor' || tool === 'spuunmux'))
      return await selectedMediaTool(tool) ?? null;
    if (externalBuild && macMediaTools.some(name => name === tool)) return null;
    if (tool === 'ffmpeg' || tool === 'ffprobe') {
      const selected = await selectedMediaTool(tool);
      if (selected) return selected;
    }
    const path = packagedMacTool(tool, resources);
    return path && await executable(path) ? path : null;
  }
  const system =
    process.platform === 'darwin'
      ? ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin', '/usr/bin', '/bin', '/usr/sbin']
      : ['/usr/local/bin', '/usr/bin', '/bin'];
  for (const folder of new Set([...(process.env.PATH ?? '').split(delimiter), ...system])) {
    if (!isAbsolute(folder)) continue;
    const path = join(folder, process.platform === 'win32' ? `${tool}.exe` : tool);
    if (await executable(path)) return path;
  }
  return null;
}

export async function localFile(path: string): Promise<string> {
  if (!isAbsolute(path) || /[\u0000-\u001f]/.test(path))
    throw new Error('Expected an absolute local file path.');
  const canonical = await realpath(path);
  if (!(await stat(canonical)).isFile()) throw new Error(`Expected a regular file at ${path}.`);
  return canonical;
}

export async function findSubtitleFont(): Promise<string | null> {
  const candidates = [
    process.env.NVC_SPUMUX_FONT,
    '/usr/share/fonts/liberation-sans-fonts/LiberationSans-Regular.ttf',
    '/usr/share/fonts/adwaita-sans-fonts/AdwaitaSans-Regular.ttf',
    '/usr/share/fonts/liberation-sans/LiberationSans-Regular.ttf',
    '/usr/share/fonts/liberation/LiberationSans-Regular.ttf',
    '/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/System/Library/Fonts/Supplemental/Arial.ttf',
  ];
  for (const file of candidates) {
    if (!file) continue;
    const path = await localFile(file).catch(() => null);
    if (path) return path;
  }
  return null;
}

// OCR needs a binary stdout stream and a process group for the worker's children.
export function spawnSubtitleTool(program: string, args: readonly string[], options: { cwd?: string; env?: NodeJS.ProcessEnv }) {
  if (!isAbsolute(program)) throw new Error('Expected an absolute tool path.');
  return spawn(program, args, { ...options, shell: false, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
}

interface ToolOptions {
  cwd?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  input?: string;
  output?: string;
  stdoutPrefix?: number;
  onStdoutLine?: (line: string) => void;
  onLog?: (line: string) => void;
}

export class ToolExitError extends Data.TaggedError('ToolExitError')<{
  tool: Tool;
  code: number | null;
  stderr: string;
  message: string;
}> {
  constructor(tool: Tool, code: number | null, stderr: string) {
    super({ tool, code, stderr, message: `${tool} exited with code ${code}: ${stderr.trim().slice(-2400)}` });
  }
}

function spawnTool(command: string, tool: Tool, args: readonly string[], options: ToolOptions) {
  const child = spawn(command, args, {
    cwd: options.cwd,
    windowsHide: true,
    shell: false,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, LC_ALL: 'C', AV_LOG_FORCE_NOCOLOR: '1' },
  });
  let failure: unknown;
  let escalation: NodeJS.Timeout | undefined;
  const stop = (error: unknown): void => {
    failure ??= error;
    child.kill('SIGTERM');
    escalation ??= setTimeout(() => child.kill('SIGKILL'), 2000);
  };
  let stdout = '';
  let stderr = '';
  let pending = '';
  child.stderr.setEncoding('utf8').on('data', (data: string) => {
    stderr = (stderr + data).slice(-262_144);
    if (!options.onLog) return;
    const lines = (pending + data).split(/[\r\n]+/);
    pending = (lines.pop() ?? '').slice(-4096);
    for (const line of lines) if (line) options.onLog(line.slice(-4096));
  });
  let partialLine = '';
  if (!options.output)
    child.stdout.setEncoding('utf8').on('data', (data: string) => {
      if (options.onStdoutLine) {
        const lines = (partialLine + data).split('\n');
        partialLine = lines.pop() ?? '';
        if (partialLine.length > 65_536) {
          partialLine = '';
          return stop(new Error(`${tool} exceeded its line limit.`));
        }
        for (const line of lines) options.onStdoutLine(line);
        return;
      }
      if (options.stdoutPrefix !== undefined) {
        stdout += data.slice(0, Math.max(0, options.stdoutPrefix - stdout.length));
        return;
      }
      if (stdout.length + data.length > 8_388_608) stop(new Error(`${tool} exceeded its output limit.`));
      else stdout += data;
    });
  const closed = new Promise<number | null>((resolve) => {
    child.once('error', (error) => {
      failure ??= error;
    });
    child.once('close', resolve);
  });
  const streams: Promise<void>[] = [];
  if (options.input)
    streams.push(
      pipeline(createReadStream(options.input), child.stdin).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'EPIPE') failure ??= error;
        else stop(error);
      }),
    );
  else child.stdin.end();
  if (options.output)
    streams.push(pipeline(child.stdout, createWriteStream(options.output, { flags: 'wx' })).catch(stop));
  let finished = false;
  const result = closed.then(async (code) => {
    finished = true;
    clearTimeout(escalation);
    await Promise.all(streams);
    if (pending) options.onLog?.(pending);
    if (partialLine) options.onStdoutLine?.(partialLine);
    if (code !== 0 && stderr.trim()) throw new ToolExitError(tool, code, stderr);
    if (failure) throw failure;
    if (code !== 0) throw new ToolExitError(tool, code, stderr);
    return { stdout, stderr };
  });
  // A scope may be interrupted before the Effect attaches the result listener.
  void result.catch(() => {});
  return {
    result,
    async stop() {
      if (!finished) stop(new Error('Tool stopped.'));
      await result.catch(() => {});
    },
  };
}

export async function runExternalProbe(command: string, args: readonly string[], signal?: AbortSignal) {
  const name = basename(command);
  if (!isAbsolute(command) || (name !== 'ffmpeg' && name !== 'ffprobe' && name !== 'dvdauthor' && name !== 'spuunmux'))
    throw new Error('Expected a selected media executable.');
  signal?.throwIfAborted();
  const child = spawnTool(command, name, args, {});
  const active = AbortSignal.any([AbortSignal.timeout(10_000), ...(signal ? [signal] : [])]);
  const abort = () => { void child.stop(); };
  active.addEventListener('abort', abort, { once: true });
  try {
    return await child.result;
  } catch (error) {
    // DVDAuthor 0.7 prints help to stderr and exits nonzero. The caller validates the exact banner.
    if (args.length === 1 && args[0] === '-h' && error instanceof ToolExitError &&
        ((name === 'dvdauthor' && error.code === 1) || (name === 'spuunmux' && error.code === 255)))
      return { stdout: error.stderr, stderr: '' };
    throw error;
  } finally {
    active.removeEventListener('abort', abort);
    active.throwIfAborted();
  }
}

export function withCancellation<A, E, R>(program: Effect.Effect<A, E, R>, signal?: AbortSignal) {
  if (!signal) return program;
  return Effect.suspend(() => {
    const cancelled = () => new CancelledError({
      message: signal.reason instanceof Error ? signal.reason.message : 'Job cancelled.',
      cause: signal.reason,
    });
    if (signal.aborted) return Effect.fail(cancelled());
    return program.pipe(Effect.raceFirst(Effect.callback<never, CancelledError>((resume) => {
      const abort = () => resume(Effect.fail(cancelled()));
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) abort();
      return Effect.sync(() => signal.removeEventListener('abort', abort));
    })));
  });
}

const executeTool = Effect.fn('ToolRunner.run')(function* (
  tool: Tool, args: readonly string[], options: ToolOptions = {},
) {
  const command = yield* Effect.tryPromise({
    try: () => resolveTool(tool),
    catch: (cause) => new ToolError(failure(cause)),
  });
  // VideoToolbox rejects unsupported bitstreams. Never publish a partial decode.
  if (tool === 'ffmpeg' && standardBuild && !externalMediaActive() && args.includes('-i') && !args.includes('-xerror'))
    args = ['-xerror', ...args];
  if (!command) return yield* new ToolError({ message: externalBuild && (tool === 'ffmpeg' || tool === 'ffprobe' || tool === 'dvdauthor')
    ? 'Set up ' + tool + ' in Advanced media tools, then quit and reopen Media Workshop.'
    : macResources()
    ? `Missing ${tool}. Check the Media Workshop installation and macOS version.`
    : `Install ${tool} before running this operation.` });
  return yield* withCancellation(
    Effect.scoped(Effect.gen(function* () {
      const child = yield* Effect.acquireRelease(
        Effect.try({
          try: () => spawnTool(command, tool, args, options),
          catch: (cause) => new ToolError(failure(cause)),
        }),
        (child) => Effect.promise(() => child.stop()),
      );
      return yield* Effect.tryPromise({
        try: () => child.result,
        catch: (cause) => cause instanceof ToolExitError ? cause : new ToolError(failure(cause)),
      });
    })).pipe(Effect.timeoutOrElse({
      duration: options.timeoutMs ?? 3_600_000,
      orElse: () => Effect.fail(new TimeoutError({ message: `${tool} timed out.` })),
    })),
    options.signal,
  );
});

export class ToolRunner extends Context.Service<ToolRunner, {
  readonly run: typeof executeTool;
}>()('DiscComposer/ToolRunner') {
  static readonly live = Layer.succeed(this, { run: executeTool });
}

export const runTool = Effect.fn('ToolRunner.execute')(function* (
  tool: Tool, args: readonly string[], options?: ToolOptions,
) {
    return yield* (yield* ToolRunner).run(tool, args, options);
  });
