import { readFile } from 'node:fs/promises'
import { dirname, extname, isAbsolute, join, parse as parsePath } from 'node:path'
import { Cause, Context, Effect, Fiber, FiberMap, Layer, Option, Queue, Scope, Semaphore } from 'effect'
import { errorMessage, type Diagnostic, type JobResult, type Request, type Settings } from '$lib/subtitles/contracts'
import { CancelledError, failure, SubtitleParseError, validation, ValidationError } from '$lib/subtitles/errors'
import { cleanSdh, parse, render, retime, scan, timing } from '$lib/subtitles/subtitles'
import { artifactFormat, Database, type JobSpec } from './database'
import { extensionPath, fileIo, folderName, inputFile, outputFile, OutputConflict, Outputs, protectInputs } from './files'
import { expandTemplate, Media, outputPolicy, type Work } from './media'
import { Ocr, type Inference } from './ocr'
import { Processes, type Runtime } from './process'
import { WorkerSupervisor } from './worker'

class AppState {
  private readonly logs: Diagnostic[] = []

  constructor(readonly root: string, readonly runtime: Runtime, readonly changed: () => void) {}

  diagnostics() { return [...this.logs] }
  clearDiagnostics() { this.logs.length = 0; this.changed() }

  log(level: Diagnostic['level'], message: string) {
    this.logs.unshift({ at: new Date().toISOString(), level, message })
    this.logs.length = Math.min(this.logs.length, 300)
    this.changed()
  }
}

export class AppScope extends Context.Service<AppScope, AppState>()('SubtitleToolkit/AppScope') {}
export class ToolkitDb extends Context.Service<ToolkitDb, Database>()('SubtitleToolkit/ToolkitDb') {}
export class MediaToolRunner extends Context.Service<MediaToolRunner, Processes>()('SubtitleToolkit/MediaToolRunner') {}
export class PythonOcrWorker extends Context.Service<PythonOcrWorker, Inference>()('SubtitleToolkit/PythonOcrWorker') {}
export class SettingsStore extends Context.Service<SettingsStore, SettingsRepository>()('SubtitleToolkit/SettingsStore') {}
export class JobScheduler extends Context.Service<JobScheduler, Toolkit>()('SubtitleToolkit/JobScheduler') {}

class SettingsRepository {
  constructor(private readonly db: Database) {}

  read = () => this.db.settings()

  save = Effect.fn('SettingsStore.save')(function* (this: SettingsRepository, settings: Settings) {
    yield* validation(() => {
      folderName(settings.fileHandling.subfolderName)
      if (settings.fileHandling.defaultOutputDir && !isAbsolute(settings.fileHandling.defaultOutputDir)) {
        throw new Error('Default output directory must be absolute')
      }
      for (const template of Object.values(settings.fileHandling.namingTemplates)) expandTemplate(template, {})
    })
    return yield* this.db.saveSettings(settings)
  })
}

const parseSubtitle = <A>(run: () => A) =>
  Effect.try({ try: run, catch: (cause) => new SubtitleParseError(failure(cause)) })

type Claimed = { id: string; runId: string; spec: JobSpec; checkpoint: unknown }
type Active = FiberMap.FiberMap<string, void, never>

class Toolkit {
  private readonly outputs = new Outputs()
  private readonly media: Media
  private readonly ocr: Ocr
  private readonly controllers = new Map<string, AbortController>()
  private readonly claims = Semaphore.makeUnsafe(1)
  private stopped = false

  constructor(private readonly db: Database, private readonly state: AppState, processes: Processes, inference: Inference,
    private readonly settings: SettingsRepository, private readonly active: Active, private readonly wake: Queue.Queue<void>) {
    this.media = new Media(db, processes, state.runtime, this.outputs)
    this.ocr = new Ocr(processes, state.runtime, this.outputs, inference, state.root)
  }

  busy() { return this.controllers.size > 0 }

  probe(path: string) { return this.media.probe(path) }

  saveSettings = Effect.fn('JobScheduler.saveSettings')(function* (this: Toolkit, settings: Settings) {
    const stored = yield* this.settings.save(settings)
    this.schedule()
    return stored
  })

  submit = Effect.fn('JobScheduler.submit')(function* (this: Toolkit, request: Request) {
    if (this.stopped) return yield* new CancelledError({ message: 'Subtitle Studio is closing' })
    const settings = yield* this.settings.read()
    const id = yield* this.db.enqueue({ request, settings })
    this.state.changed()
    this.schedule()
    return id
  })

  cancel = Effect.fn('JobScheduler.cancel')(function* (this: Toolkit, id: string) {
    const running = yield* this.claims.withPermit(Effect.gen({ self: this }, function* () {
      const controller = this.controllers.get(id)
      if (controller) controller.abort()
      else yield* this.db.cancel(id)
      return yield* FiberMap.get(this.active, id)
    }))
    if (Option.isSome(running)) yield* Fiber.join(running.value)
    this.state.changed()
  })

  resume = Effect.fn('JobScheduler.resume')(function* (this: Toolkit, id: string) {
    if (this.stopped) return yield* new CancelledError({ message: 'Subtitle Studio is closing' })
    const newId = yield* this.db.resume(id)
    this.state.changed()
    this.schedule()
    return newId
  })

  exportQuality = Effect.fn('JobScheduler.exportQuality')(function* (this: Toolkit, id: string, path: string) {
    const result = (yield* this.db.job(id))?.result
    if (result?.kind !== 'quality_check') return yield* new ValidationError({ message: 'The selected job has no quality report' })
    yield* this.exportJson(path, result.report)
  })

  exportDiagnostics(path: string) { return this.exportJson(path, this.state.diagnostics()) }

  private exportJson = Effect.fn('JobScheduler.exportJson')(function* (this: Toolkit, path: string, value: unknown) {
    const output = yield* fileIo(() => outputFile(path, ['json']))
    yield* this.outputs.text(output, JSON.stringify(value, null, 2) + '\n', { mode: 'ask', subfolder: '' }, new AbortController().signal)
  })

  schedule() {
    if (!this.stopped) Queue.offerUnsafe(this.wake, undefined)
  }

  run = Effect.fn('JobScheduler.run')(function* (this: Toolkit) {
    while (!this.stopped) {
      yield* Queue.take(this.wake)
      if (this.stopped) return
      const limit = yield* this.settings.read().pipe(Effect.catchTag('SubtitleDbError', (error) =>
        Effect.sync(() => this.state.log('error', error.message)).pipe(Effect.as(undefined)),
      ))
      if (!limit) continue
      while (!this.stopped && this.controllers.size < limit.advanced.concurrentJobsLimit) {
        const scheduled = yield* this.claims.withPermit(this.dispatch()).pipe(Effect.catchTag('SubtitleDbError', (error) =>
          Effect.sync(() => this.state.log('error', error.message)).pipe(Effect.as(false)),
        ))
        if (!scheduled) break
      }
    }
  })

  private dispatch = Effect.fn('JobScheduler.dispatch')(function* (this: Toolkit) {
    if (this.stopped) return false
    const next = yield* this.db.claim()
    if (!next) return false
    const controller = new AbortController()
    this.controllers.set(next.id, controller)
    if (this.stopped) controller.abort()
    yield* FiberMap.run(this.active, next.id)(this.execute(next, controller.signal).pipe(Effect.ensuring(Effect.sync(() => {
      this.controllers.delete(next.id)
      this.state.changed()
      this.schedule()
    }))))
    this.state.changed()
    return true
  })

  private execute = Effect.fn('JobScheduler.execute')(function* (this: Toolkit, next: Claimed, signal: AbortSignal) {
    const { id, runId, spec, checkpoint } = next
    const work: Work = {
      signal, warning: (message) => this.state.log('warning', message),
      update: (phase, progress, state) => this.db.progress(id, runId, phase, progress, state).pipe(
        Effect.tap(() => Effect.sync(this.state.changed)),
      ),
    }
    yield* this.runWorkflow(spec.request, spec.settings, checkpoint, work).pipe(
      Effect.catch((error) => error instanceof OutputConflict && spec.request.kind !== 'quality_check'
        && outputPolicy(spec.request, spec.settings).mode === 'skip'
        ? Effect.succeed({ kind: 'skipped' as const, message: error.message })
        : Effect.fail(error)),
      Effect.flatMap((result) => this.db.complete(id, runId, result)),
      Effect.catchCause((cause) => {
        const error = Cause.squash(cause)
        const message = errorMessage(error)
        if (signal.aborted) {
          const phase = error instanceof CancelledError ? message : 'Cancelled: ' + message
          return this.db.cancel(id, runId, phase)
        }
        return this.db.fail(id, runId, message).pipe(Effect.tap(() =>
          Effect.sync(() => this.state.log('error', spec.request.kind + ': ' + message)),
        ))
      }),
      Effect.catchTag('SubtitleDbError', (error) => Effect.sync(() => this.state.log('error', error.message))),
    )
  })

  private runWorkflow = Effect.fn('JobScheduler.workflow')(function* (
    this: Toolkit, request: Request, settings: Settings, checkpoint: unknown, work: Work,
  ) {
    const { kind } = request
    if (kind === 'extract' || kind === 'extract_batch') return yield* this.media.extract(request, settings, work)
    if (kind === 'embed') return yield* this.media.embed(request, settings, work)
    if (kind === 'ocr') return yield* this.ocr.run(request, settings, checkpoint, work)
    const input = yield* fileIo(() => inputFile(request.input))
    const format = artifactFormat(request.input)
    if (format !== 'srt' && format !== 'ass' && format !== 'vtt') {
      return yield* new ValidationError({ message: 'Choose an SRT, ASS, SSA or VTT file' })
    }
    yield* work.update('Reading subtitle cues', 15)
    const source = yield* fileIo(() => readFile(input, { signal: work.signal }))
    // The scanner can report replacement characters. Writers must preserve text or fail.
    const decoder = new TextDecoder('utf-8', { fatal: kind !== 'quality_check', ignoreBOM: true })
    const document = yield* parseSubtitle(() => parse(decoder.decode(source), format))
    if (kind === 'quality_check') return { kind, report: scan(document, request.input) } satisfies JobResult
    if (!document.cues.length) return yield* new SubtitleParseError({ message: 'No subtitle cues were found' })

    const outputFormat = kind === 'convert' ? request.format : format
    const sourceExtension = extname(request.input).slice(1).toLowerCase()
    const extension = kind !== 'convert' && sourceExtension === 'ssa' ? 'ssa' : outputFormat
    if (kind === 'convert' && format === outputFormat) return yield* new ValidationError({ message: 'Choose a format different from the source' })
    const naming = settings.fileHandling.namingTemplates
    const defaultName = kind === 'sdh_cleanup' ? '{basename}.cleaned.{format}' : naming[kind]
    const name = yield* validation(() => expandTemplate(defaultName, { basename: parsePath(request.input).name, format: extension }))
    const dir = settings.fileHandling.defaultOutputDir || dirname(request.input)
    const output = yield* fileIo(() => outputFile(request.outputPath ?? extensionPath(dir, name, extension),
      outputFormat === 'ass' && kind !== 'convert' ? ['ass', 'ssa'] : [outputFormat]))
    yield* fileIo(() => protectInputs(output, [input]))
    const publish = (text: string) => Effect.gen({ self: this }, function* () {
      yield* work.update('Writing subtitle file', 90)
      yield* fileIo(() => protectInputs(output, [input]))
      yield* this.outputs.text(output, text, outputPolicy(request, settings), work.signal)
    })
    const artifact = { path: output, source: request.input, format: outputFormat, cueCount: document.cues.length }
    if (kind === 'convert') {
      const text = yield* parseSubtitle(() => render(document.cues, outputFormat))
      yield* publish(text)
      return { kind, artifact, sourceFormat: format, durationMs: timing(document.cues, outputFormat).durationMs } satisfies JobResult
    }
    if (kind === 'sync') {
      const video = request.video ? yield* this.media.probe(request.video, work.signal) : undefined
      const { output: text, ...adjusted } = yield* parseSubtitle(() => retime(document, request.adjustment))
      yield* publish(text)
      return { kind, artifact, ...adjusted, videoDuration: video?.duration } satisfies JobResult
    }
    const { output: text, ...cleaned } = cleanSdh(document, request.speakers)
    yield* publish(text)
    return { kind, artifact: { ...artifact, cueCount: cleaned.original - cleaned.removed }, ...cleaned } satisfies JobResult
  })

  stop = Effect.fn('JobScheduler.stop')(function* (this: Toolkit, dispatcher: Fiber.Fiber<void>) {
    this.stopped = true
    yield* Queue.offer(this.wake, undefined)
    for (const controller of this.controllers.values()) controller.abort()
    yield* Fiber.await(dispatcher)
    yield* FiberMap.awaitEmpty(this.active)
    yield* Queue.shutdown(this.wake)
  })
}

const dbLive = Layer.effect(ToolkitDb, Effect.gen(function* () {
  const { root, runtime } = yield* AppScope
  const db = yield* Database.open(join(root, 'nvc_subtitle_toolkit.db'), join(runtime.resources, 'migrations'))
  yield* db.recover()
  return db
}))
const settingsLive = Layer.effect(SettingsStore, Effect.map(ToolkitDb, (db) => new SettingsRepository(db)))
const schedulerLive = Layer.effect(JobScheduler, Effect.gen(function* () {
  const db = yield* ToolkitDb
  const state = yield* AppScope
  const processes = yield* MediaToolRunner
  const inference = yield* PythonOcrWorker
  const settings = yield* SettingsStore
  const active = yield* FiberMap.make<string, void, never>()
  const wake = yield* Queue.sliding<void>(1)
  const scheduler = new Toolkit(db, state, processes, inference, settings, active, wake)
  const dispatcher = yield* Effect.forkScoped(scheduler.run())
  yield* Effect.addFinalizer(() => scheduler.stop(dispatcher))
  scheduler.schedule()
  return scheduler
}))

export const workerLive = Layer.effect(PythonOcrWorker, Effect.gen(function* () {
  const state = yield* AppScope
  const processes = yield* MediaToolRunner
  const scope = yield* Scope.fork(yield* Effect.scope)
  return yield* Effect.acquireRelease(Effect.sync(() =>
    new WorkerSupervisor(processes, state.runtime, scope, (message) => state.log('warning', message)),
  ), (worker) => worker.stop())
}))

export const appServices = (root: string, runtime: Runtime, changed: () => void = () => {}) =>
  Layer.merge(
    Layer.succeed(AppScope, new AppState(root, runtime, changed)),
    Layer.sync(MediaToolRunner, () => new Processes()),
  )

export function appLive(root: string, runtime: Runtime, changed?: () => void, inferenceLive = workerLive) {
  return schedulerLive.pipe(
    Layer.provideMerge(Layer.merge(settingsLive, inferenceLive)),
    Layer.provideMerge(dbLive),
    Layer.provideMerge(appServices(root, runtime, changed)),
  )
}
