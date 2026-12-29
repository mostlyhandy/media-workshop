import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { mkdir, readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, extname, isAbsolute, join, parse, relative, sep } from 'node:path'
import { Effect, Fiber, Queue, Result, Schema } from 'effect'
import { CancelledError, failure, MediaToolError, type SubtitleDbError, validation, ValidationError } from '$lib/subtitles/errors'
import { videoExtensions, type Artifact, type ExtractionRequest, type JobResult,
  type Probe, type Request, type Settings, type Stream } from '$lib/subtitles/contracts'
import { indexVobSub } from './vobsub'
import type { Database } from './database'
import { checkCancelled, extensionPath, fileIo, inputDirectory, inputFile, outputFile, OutputConflict, type OutputPolicy, type Outputs, preserveEmbedAttributes,
  protectInputs, stage } from './files'
import { type Processes, resolveTool, type Runtime } from './process'

const ffmpegOptions = ['-nostdin', '-hide_banner', '-loglevel', 'warning', '-xerror', '-y']
const incompleteInput = /^\[[^\r\n]+\] File ended prematurely\r?\n/m
const fileProtocols = ['-protocol_whitelist', 'file']
const subtitleCodecs = new Set(['subrip', 'srt', 'ass', 'ssa', 'webvtt', 'mov_text', 'text', 'ttml', 'microdvd', 'sami', 'subviewer', 'subviewer1', 'jacosub'])
const pgs = (codec: string) => ['hdmv_pgs_subtitle', 'pgs', 'pgssub'].includes(codec)
const dvd = (codec: string) => ['dvd_subtitle', 'dvdsub'].includes(codec)
const codecOutput = { srt: 'srt', ass: 'ass', vtt: 'webvtt' }
const exactCopy = { srt: ['subrip', 'srt'], ass: ['ass', 'ssa'], vtt: ['webvtt'] }
const placeholders = ['basename', 'language', 'title', 'codec', 'index', 'format']
const supportedVideo = (path: string) => videoExtensions.includes(extname(path).slice(1).toLowerCase())
const claimKey = (path: string) => path.normalize('NFC').toLowerCase().toUpperCase().toLowerCase().normalize('NFC')

export interface Work {
  signal: AbortSignal
  update(phase: string, progress: number, checkpoint?: unknown): Effect.Effect<void, SubtitleDbError>
  warning(message: string): void
}

function normalizedComponent(name: string) {
  return name.replace(/[/\\\u0000-\u001f\u007f<>:"|?*]/g, '_').trim()
}

export function expandTemplate(template: string, values: Partial<Record<string, string>>) {
  if (!template.trim() || /[/\\\u0000-\u001f]/.test(template)) throw new Error('Naming template must produce one filename')
  const expanded = normalizedComponent(template.replace(/\{([^{}]+)\}/g, (_, key: string) => {
    if (!placeholders.includes(key)) throw new Error('Unknown naming placeholder: ' + key)
    return normalizedComponent(values[key] ?? 'unknown')
  }))
  if (!expanded || /[{}]/.test(expanded) || expanded === '.' || expanded === '..') throw new Error('Invalid output filename from template')
  return expanded
}

async function videos(dir: string, recursive: boolean): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const paths: string[] = []
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name.startsWith('.')) continue
    const path = join(dir, entry.name)
    if (entry.isFile() && supportedVideo(path)) paths.push(path)
    if (recursive && entry.isDirectory()) paths.push(...await videos(path, true))
  }
  return paths
}

const RawProbe = Schema.Struct({
  streams: Schema.Array(Schema.Struct({
    index: Schema.Int,
    codec_name: Schema.optional(Schema.String),
    codec_type: Schema.optional(Schema.String),
    tags: Schema.optional(Schema.Struct({ language: Schema.optional(Schema.String), title: Schema.optional(Schema.String) })),
    disposition: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
  })),
  format: Schema.optional(Schema.Struct({ duration: Schema.optional(Schema.String) })),
})
type RawProbe = typeof RawProbe.Type

export class Media {
  private readonly inFlight = new Map<string, ReturnType<Media['inspect']>>()

  constructor(private readonly db: Database, private readonly processes: Processes, private readonly runtime: Runtime,
    private readonly outputs: Outputs) {}

  private rawProbe = Effect.fn('MediaToolRunner.probe')(function* (this: Media, path: string, signal?: AbortSignal) {
    const ffprobe = yield* resolveTool(this.runtime, 'ffprobe')
    const { stdout } = yield* this.processes.run(ffprobe, [
      '-v', 'error', ...fileProtocols, '-show_format', '-show_streams', '-of', 'json', '-i', path,
    ], { signal, timeout: 60_000 })
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(RawProbe))(stdout.toString()).pipe(
      Effect.mapError((cause) => new MediaToolError({ ...failure(cause), message: 'Invalid FFprobe response for ' + path + ': ' + cause.message })),
    )
  })

  private summarize(raw: RawProbe): Omit<Probe, 'cached'> {
    const streams = raw.streams
    const duration = Number(raw.format?.duration)
    return {
      duration: Number.isFinite(duration) && duration > 0 ? duration : undefined,
      streamCount: streams.length,
      videoCount: streams.filter((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic).length,
      streams: streams.filter((stream) => stream.codec_type === 'subtitle').map((stream) => ({
        index: stream.index, codec: stream.codec_name ?? 'unknown', language: stream.tags?.language,
        title: stream.tags?.title, forced: !!stream.disposition?.forced, default: !!stream.disposition?.default,
      })),
    }
  }

  private inspect = Effect.fn('Media.inspect')(function* (
    this: Media, path: string, key: string, metadata: BigIntStats, signal?: AbortSignal,
  ) {
    const value = this.summarize(yield* this.rawProbe(path, signal))
    const latest = yield* fileIo(() => stat(path, { bigint: true }))
    if (metadata.ino === latest.ino && metadata.dev === latest.dev && metadata.size === latest.size
      && metadata.mtimeNs === latest.mtimeNs && metadata.ctimeNs === latest.ctimeNs) {
      yield* this.db.cacheProbe(key, path, value)
    }
    return value
  })

  probe = Effect.fn('Media.probe')(function* (this: Media, file: string, signal?: AbortSignal) {
    const path = yield* fileIo(() => inputFile(file))
    if (!supportedVideo(file)) return yield* new ValidationError({ message: 'Unsupported video extension: ' + file })
    const metadata = yield* fileIo(() => stat(path, { bigint: true }))
    const key = 'electron:1:' + createHash('sha256').update(
      [path, metadata.dev, metadata.ino, metadata.size, metadata.mtimeNs, metadata.ctimeNs].join('\0')).digest('hex')
    const persisted = yield* this.db.getProbe(key)
    if (persisted) return { ...persisted, cached: true }
    if (signal) return { ...yield* this.inspect(path, key, metadata, signal), cached: false }
    const existing = this.inFlight.get(key)
    if (existing) return { ...yield* existing, cached: false }
    const candidate = yield* Effect.cached(this.inspect(path, key, metadata))
    const winner = this.inFlight.get(key)
    if (winner) return { ...yield* winner, cached: false }
    this.inFlight.set(key, candidate)
    return { ...yield* candidate.pipe(Effect.ensuring(Effect.sync(() => this.inFlight.delete(key)))), cached: false }
  })

  embed = Effect.fn('Media.embed')(function* (this: Media, request: Extract<Request, { kind: 'embed' }>, settings: Settings, work: Work) {
    yield* work.update('Inspecting source streams', 5)
    const video = yield* fileIo(() => inputFile(request.input))
    const base = yield* this.probe(request.input, work.signal)
    if (!base.videoCount) return yield* new ValidationError({ message: 'Input contains no video stream' })
    const tracks = yield* fileIo(() => Promise.all(request.subtitles.map(async (subtitle) => {
      const format = extname(subtitle.path).toLowerCase().slice(1)
      if (!['srt', 'ass', 'ssa', 'vtt', 'sup', 'sub', 'idx'].includes(format)) throw new Error('Unsupported subtitle: ' + subtitle.path)
      if (subtitle.language && !/^[a-z]{2,3}$/i.test(subtitle.language)) throw new Error('Subtitle language must be a two- or three-letter code')
      if (subtitle.title && /[\u0000-\u001f]/.test(subtitle.title)) throw new Error('Subtitle title contains a control character')
      const path = await inputFile(subtitle.path)
      if (format !== 'sub' && format !== 'idx') return { ...subtitle, path, inputs: [path] }
      const stem = subtitle.path.slice(0, -3)
      const idx = format === 'idx' ? path : await inputFile(stem + 'idx')
      const sub = format === 'sub' ? path : await inputFile(stem + 'sub')
      return { ...subtitle, path: idx, inputs: [idx, sub] }
    })))
    const defaultDir = settings.fileHandling.defaultOutputDir || dirname(request.input)
    const output = yield* fileIo(() => outputFile(request.outputPath ?? join(defaultDir, parse(request.input).name + '.subbed.mkv'), ['mkv']))
    yield* fileIo(() => protectInputs(output, [video, ...tracks.flatMap(({ inputs }) => inputs)]))
    const policy = outputPolicy(request, settings)
    yield* stage(output, (directory) => Effect.gen({ self: this }, function* () {
      const temporary = join(directory, basename(output))
      const args = [...ffmpegOptions, '-progress', 'pipe:1', ...fileProtocols, '-i', video]
      for (const { path } of tracks) args.push(...fileProtocols, '-i', path)
      args.push('-map', '0')
      tracks.forEach((_, i) => args.push('-map', (i + 1) + ':s:0'))
      args.push('-c', 'copy')
      tracks.forEach(({ language, title, forced, default: defaultTrack }, i) => {
        const index = base.streams.length + i
        if (language) args.push('-metadata:s:s:' + index, 'language=' + language.toLowerCase())
        if (title) args.push('-metadata:s:s:' + index, 'title=' + title)
        args.push('-disposition:s:' + index, [defaultTrack && 'default', forced && 'forced'].filter(Boolean).join('+') || '0')
      })
      yield* work.update('Embedding subtitle tracks', 10)
      const ffmpeg = yield* resolveTool(this.runtime, 'ffmpeg')
      const updates = yield* Queue.sliding<number | 'done'>(1)
      const progress = yield* Effect.forkChild(Effect.gen(function* () {
        for (;;) {
          const percent = yield* Queue.take(updates)
          if (percent === 'done' || work.signal.aborted) return
          yield* work.update('Embedding subtitle tracks', percent)
        }
      }))
      let last = 10
      yield* this.processes.run(ffmpeg, [...args, temporary], {
        signal: work.signal, timeout: 3_600_000, fatalDiagnostic: incompleteInput,
        onLine: (line) => {
          if (!base.duration || !line.startsWith('out_time_us=')) return
          const percent = Math.min(90, Math.round(Number(line.slice(12)) / (base.duration * 1_000_000) * 80) + 10)
          if (percent >= last + 2) {
            last = percent
            Queue.offerUnsafe(updates, percent)
          }
        },
      }).pipe(Effect.onExit(() => Queue.offer(updates, 'done').pipe(Effect.andThen(Fiber.await(progress)), Effect.asVoid)))
      yield* work.update('Verifying staged video', 93)
      const staged = this.summarize(yield* this.rawProbe(temporary, work.signal))
      if (staged.streams.length !== base.streams.length + tracks.length ||
        staged.streamCount !== base.streamCount + tracks.length || staged.videoCount !== base.videoCount ||
        !(yield* fileIo(() => stat(temporary))).size) {
        return yield* new MediaToolError({ message: 'Staged MKV is incomplete. Expected all source streams and every requested subtitle track.' })
      }
      yield* fileIo(() => protectInputs(output, [video, ...tracks.flatMap(({ inputs }) => inputs)]))
      yield* this.outputs.publish([{ temporary, destination: output }], policy, work.signal,
        (oldPath, temp, mode) => preserveEmbedAttributes(this.processes, oldPath, temp, mode, work.warning))
    }))
    return { kind: 'embed' as const, output, streamsAdded: tracks.length }
  })

  private match(stream: Stream, request: ExtractionRequest) {
    if (request.kind === 'extract' && request.streamIndex !== undefined) return stream.index === request.streamIndex
    const inFilter = (filter: readonly string[], value?: string) => !filter.length ||
      filter.some((candidate) => candidate.toLowerCase() === value?.toLowerCase())
    return inFilter(request.languages, stream.language) && inFilter(request.codecs, stream.codec) && (!request.forcedOnly || stream.forced)
  }

  extract = Effect.fn('Media.extract')(function* (this: Media, request: ExtractionRequest, settings: Settings, work: Work) {
    const batch = request.kind === 'extract_batch'
    const sourceDirectory = batch ? yield* fileIo(() => inputDirectory(request.input)) : dirname(request.input)
    const paths = batch ? yield* fileIo(() => videos(sourceDirectory, request.recursive)) : [request.input]
    if (!paths.length) return yield* new ValidationError({ message: 'No supported video files found' })
    const destination = request.outputDir || settings.fileHandling.defaultOutputDir || sourceDirectory
    if (!isAbsolute(destination)) return yield* new ValidationError({ message: 'Choose an absolute output directory' })
    yield* fileIo(() => mkdir(destination, { recursive: true }))
    const root = yield* fileIo(() => realpath(destination))
    const template = request.namingTemplate ?? settings.fileHandling.namingTemplates.extract
    yield* validation(() => expandTemplate(template, {}))
    const policy = outputPolicy(request, settings)
    const artifacts: Artifact[] = []
    const failures: { path: string; message: string }[] = []
    const skipped: { path: string; message: string }[] = []
    const planned: { path: string; stream: Stream; output: string; format: Artifact['format'] }[] = []
    const claims = new Set<string>()
    yield* work.update('Probing video streams', 5)
    for (const [index, path] of paths.entries()) {
      yield* checkCancelled(work.signal)
      yield* Effect.gen({ self: this }, function* () {
        const { streams } = yield* this.probe(path, work.signal)
        const matches = streams.filter((stream) => this.match(stream, request))
        const selected = batch ? matches : matches.slice(0, 1)
        if (!selected.length) {
          if (!batch) return yield* new ValidationError({ message: 'No subtitle stream matches the selection' })
          skipped.push({ path, message: 'No matching subtitle streams' })
        }
        const filePlanned: typeof planned = []
        const fileClaims = new Set<string>()
        for (const stream of selected) {
          const format = pgs(stream.codec) ? 'sup' : dvd(stream.codec) ? 'vob_sub' : request.format
          const ext = format === 'vob_sub' ? 'sub' : format
          const name = yield* validation(() => expandTemplate(template, {
            basename: parse(path).name, language: stream.language ?? 'und', title: stream.title ?? '',
            codec: stream.codec, index: String(stream.index), format: ext,
          }))
          const folder = batch ? join(root, relative(sourceDirectory, dirname(path))) : root
          const output = yield* fileIo(() => outputFile(extensionPath(folder, name, ext), [ext]))
          if (!output.startsWith(root + sep) && root !== sep) {
            return yield* new ValidationError({ message: 'Extraction output resolves outside its directory' })
          }
          const key = claimKey(output)
          if (claims.has(key) || fileClaims.has(key)) {
            return yield* new ValidationError({ message: 'Naming template produces duplicate output ' + output })
          }
          fileClaims.add(key)
          filePlanned.push({ path, stream, output, format })
        }
        for (const key of fileClaims) claims.add(key)
        planned.push(...filePlanned)
      }).pipe(Effect.catch((error) => {
        if (work.signal.aborted || !batch) return Effect.fail(error)
        return Effect.sync(() => { failures.push({ path, message: error.message }) })
      }))
      yield* work.update('Probing video streams', 5 + (index + 1) * 25 / paths.length)
    }
    let done = 0
    const outcomes = yield* Effect.forEach(planned, ({ path, stream, output, format }) => Effect.result(
      Effect.gen({ self: this }, function* () {
        yield* checkCancelled(work.signal)
        const result = yield* Effect.result(this.extractStream(path, stream, output, format, policy, work.signal))
        if (Result.isSuccess(result)) artifacts.push(result.success)
        else if (work.signal.aborted) {
          if (!(result.failure instanceof CancelledError)) failures.push({ path, message: result.failure.message })
          return
        }
        else if (result.failure instanceof OutputConflict && policy.mode === 'skip') skipped.push({ path, message: result.failure.message })
        else if (batch) failures.push({ path, message: result.failure.message })
        else return yield* Effect.fail(result.failure)
        done++
        yield* work.update('Extracting ' + done + ' / ' + planned.length, 30 + done * 65 / planned.length)
      }),
    ), { concurrency: batch ? request.maxConcurrent : 1 })
    if (work.signal.aborted) {
      const files = artifacts.flatMap(({ path, companion }) => companion ? [path, companion] : [path])
      const summary = files.length ? 'Published before cancellation:\n' + files.sort().join('\n') : 'Cancelled'
      return yield* new CancelledError({ message: [summary, ...failures.map(({ path, message }) => path + ': ' + message)].join('\n') })
    }
    const rejected = outcomes.find(Result.isFailure)
    if (rejected) return yield* Effect.fail(rejected.failure)
    artifacts.sort((a, b) => a.path.localeCompare(b.path))
    return { kind: request.kind, artifacts, failures, skipped, scanned: paths.length } satisfies JobResult
  })

  private extractStream = Effect.fn('Media.extractStream')(function* (
    this: Media, file: string, stream: Stream, output: string, format: Artifact['format'], policy: OutputPolicy, signal: AbortSignal,
  ) {
    const source = yield* fileIo(() => inputFile(file))
    const companion = format === 'vob_sub' ? output.slice(0, -3) + 'idx' : undefined
    yield* fileIo(() => protectInputs(output, [source]))
    if (companion) yield* fileIo(() => protectInputs(companion, [source]))
    yield* stage(output, (directory) => Effect.gen({ self: this }, function* () {
      const temp = join(directory, basename(output))
      const ffmpeg = yield* resolveTool(this.runtime, 'ffmpeg')
      const args = [...ffmpegOptions, ...fileProtocols, '-i', source, '-map', '0:' + stream.index]
      if (format === 'vob_sub' && companion) {
        const idx = temp.slice(0, -3) + 'idx'
        yield* this.processes.run(ffmpeg, [...args, '-c:s', 'copy', '-muxpreload', '0', '-muxdelay', '0', '-f', 'vob', temp],
          { signal, fatalDiagnostic: incompleteInput })
        yield* indexVobSub(this.processes, this.runtime, source, stream.index, temp, idx, signal, stream.language)
        if (!(yield* fileIo(() => stat(temp))).size || !(yield* fileIo(() => stat(idx))).size) {
          return yield* new MediaToolError({ message: 'VobSub extraction did not produce both artifacts' })
        }
        yield* this.outputs.publish([{ temporary: temp, destination: output }, { temporary: idx, destination: companion }], policy, signal)
        return
      }
      if (format === 'vob_sub') return yield* new ValidationError({ message: 'Missing VobSub companion destination' })
      if (format === 'sup') args.push('-c:s', 'copy', '-f', 'sup')
      else {
        if (!subtitleCodecs.has(stream.codec)) {
          return yield* new ValidationError({ message: 'Cannot extract subtitle codec ' + stream.codec + ' to ' + format.toUpperCase() })
        }
        args.push('-c:s', exactCopy[format].includes(stream.codec) && format !== 'vtt' ? 'copy' : codecOutput[format])
      }
      yield* this.processes.run(ffmpeg, [...args, temp], { signal, fatalDiagnostic: incompleteInput })
      if (!(yield* fileIo(() => stat(temp))).size) return yield* new MediaToolError({ message: 'Extraction produced an empty subtitle file' })
      yield* this.outputs.publish([{ temporary: temp, destination: output }], policy, signal)
    }))
    return { source: file, path: output, format, companion, language: stream.language, streamIndex: stream.index }
  })
}

export function outputPolicy(request: { conflict?: OutputPolicy['mode'] }, settings: Settings): OutputPolicy {
  return { mode: request.conflict ?? settings.fileHandling.conflictMode, subfolder: settings.fileHandling.subfolderName }
}
