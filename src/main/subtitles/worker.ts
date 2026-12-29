import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect, Exit, Fiber, Result, Schema as S, Scope, Semaphore } from 'effect'
import assets from '../../../ocr_model_assets.v1.json'
import protocol from '../../../worker_protocol.v1.json'
import { Engine, type OcrCapability } from '$lib/subtitles/contracts'
import { cancelled, CancelledError, failure, io, OcrWorkerError, TimeoutError } from '$lib/subtitles/errors'
import { packagedPath, type Processes, python, type Runtime, tool } from './process'
import { standardBuild } from '../mediaProfile'
import { nativeCapability, nativeInfer } from './nativeOcr'

const capabilities = S.Struct({
  protocol_version: S.Literal(1), methods: S.Array(S.String), limits: S.Record(S.String, S.Number),
  engines: S.Array(S.Struct({
    engine: Engine, label: S.String, supported_languages: S.Array(S.String), available: S.Boolean,
    unavailable_reason: S.NullOr(S.String), gpu_accelerated: S.Boolean,
  })),
})
const inference = S.Struct({ text: S.String, confidence: S.Finite.check(S.isBetween({ minimum: 0, maximum: 1 })) })
const envelope = S.fromJsonString(S.Union([
  S.Struct({ jsonrpc: S.Literal('2.0'), id: S.Int, result: S.Unknown, error: S.optional(S.Never) }),
  S.Struct({ jsonrpc: S.Literal('2.0'), id: S.Int, error: S.Struct({ code: S.Int, message: S.String, data: S.optional(S.Unknown) }) }),
]))
const ping = S.Struct({ worker_id: S.Int })
const acknowledgement = S.Record(S.String, S.Unknown)
const cancelAck = S.Struct({ operation_id: S.String.check(S.isUUID()), cancelled: S.Boolean })
type Method = 'ping' | 'shutdown' | 'worker.capabilities' | 'worker.cancel' | 'ocr.process'
type Worker = { socket: string; scope: Scope.Closeable; alive: () => boolean }
const workerIo = <A>(run: () => Promise<A>) => io(run, (cause) => new OcrWorkerError(failure(cause)))
const transportError = (message: string) => new OcrWorkerError({ message, transport: true })

function unavailableNeuralEngines(reason: string): OcrCapability[] {
  return protocol.engines.filter(({ engine }) => engine !== 'tesseract').map((entry) => ({
    engine: S.decodeUnknownSync(Engine)(entry.engine), label: entry.label, accelerated: entry.gpu_accelerated,
    available: false, reason, languages: [],
  }))
}

function response(socketPath: string, request: string) {
  return Effect.callback<string, OcrWorkerError>((resume) => {
    const socket = createConnection(socketPath)
    const chunks: Buffer[] = []
    let size = 0
    let settled = false
    const fail = (message: string) => {
      if (settled) return
      settled = true
      socket.destroy()
      resume(Effect.fail(transportError(message)))
    }
    socket.once('connect', () => socket.write(request))
    socket.on('error', (error) => fail(error.message))
    socket.once('close', () => fail('OCR worker closed the connection without a response'))
    socket.on('data', (chunk: Buffer) => {
      if (settled) return
      size += chunk.length
      if (size > protocol.limits.max_response_bytes) return fail('OCR response exceeds the protocol limit')
      chunks.push(chunk)
      if (!chunk.includes(10)) return
      settled = true
      resume(Effect.succeed(Buffer.concat(chunks).toString()))
      socket.destroy()
    })
    return Effect.sync(() => { settled = true; socket.destroy() }).pipe(Effect.asVoid)
  })
}

export class WorkerSupervisor {
  private worker?: Worker
  private readonly lifecycle = Semaphore.makeUnsafe(1)
  // Bound both the Python worker queue and the number of simultaneous CLI processes.
  private readonly inference = Semaphore.makeUnsafe(1)
  private readonly shutdown = new AbortController()
  private readonly pythonTesseract: boolean
  private id = 0

  constructor(private readonly processes: Processes, private readonly runtime: Runtime,
    private readonly scope: Scope.Scope, private readonly warning: (message: string) => void) {
    // An explicit development worker keeps the full Python protocol, including Tesseract.
    this.pythonTesseract = !standardBuild && !runtime.packaged && !!(process.env.NVC_PYTHON || process.env.NVC_ML_WORKER_ROOT)
  }

  private request<Shape extends S.Constraint & { DecodingServices: never }>(
    worker: Worker, method: Method, schema: Shape, payload: object = {}, timeout = 10_000,
  ) {
    return Effect.gen({ self: this }, function* () {
      const id = ++this.id
      const data = JSON.stringify({ jsonrpc: '2.0', id, method, params: { protocol_version: protocol.protocol_version, payload } }) + '\n'
      if (Buffer.byteLength(data) > protocol.limits.max_request_bytes) {
        return yield* new OcrWorkerError({ message: 'OCR request exceeds the protocol limit' })
      }
      const raw = yield* response(worker.socket, data).pipe(Effect.timeoutOrElse({
        duration: timeout,
        orElse: () => Effect.fail(new TimeoutError({ message: 'OCR worker response timed out' })),
      }))
      const reply = yield* S.decodeUnknownEffect(envelope)(raw).pipe(
        Effect.mapError((error) => transportError('Invalid OCR JSON-RPC response: ' + error.message)),
      )
      if (reply.id !== id) return yield* transportError('Invalid OCR JSON-RPC response ID')
      if (reply.error) {
        const detail = typeof reply.error.data === 'string' ? '\n' + reply.error.data : ''
        return yield* new OcrWorkerError({ message: reply.error.message + detail })
      }
      return yield* S.decodeUnknownEffect(schema)(reply.result).pipe(
        Effect.mapError((error) => transportError('Invalid OCR ' + method + ' result: ' + error.message)),
      )
    })
  }

  private start() {
    return this.lifecycle.withPermit(Effect.uninterruptibleMask((restore) => Effect.gen({ self: this }, function* () {
      if (this.shutdown.signal.aborted) return yield* new CancelledError({ message: 'OCR supervisor is shutting down' })
      if (this.worker?.alive()) return this.worker
      if (this.worker) yield* Scope.close(this.worker.scope, Exit.void)
      this.worker = undefined
      const scope = yield* Scope.fork(this.scope)
      const worker = yield* restore(Scope.provide(this.launch(scope), scope)).pipe(
        Effect.onError(() => Scope.close(scope, Exit.void)),
      )
      if (this.shutdown.signal.aborted) {
        yield* Scope.close(scope, Exit.void)
        return yield* new CancelledError({ message: 'OCR supervisor is shutting down' })
      }
      this.worker = worker
      return worker
    })))
  }

  private launch = Effect.fn('PythonOcrWorker.launch')(function* (this: WorkerSupervisor, scope: Scope.Closeable) {
    const { packaged, resources } = this.runtime
    const root = packaged ? yield* workerIo(() => packagedPath(resources, 'ml-workers'))
      : process.env.NVC_ML_WORKER_ROOT ?? join(resources, 'ml-workers')
    const command = yield* workerIo(() => python(this.runtime, root))
    const env: NodeJS.ProcessEnv = { ...process.env }
    if (packaged) {
      for (const key of Object.keys(env)) {
        if (/^(NVC_|PYTHON|TESSDATA|LD_|DYLD_)/.test(key)) delete env[key]
      }
      env.PATH = '/usr/bin:/bin'
      env.PYTHONNOUSERSITE = '1'
      env.NVC_OCR_MODEL_DIR = yield* workerIo(() => packagedPath(resources, 'runtime/models'))
    }
    if (this.pythonTesseract) {
      const tesseract = yield* workerIo(() => tool(this.runtime, 'tesseract')).pipe(
        Effect.catch((error) => env.NVC_TESSERACT_BIN ? Effect.fail(error) : Effect.succeed(undefined)),
      )
      if (tesseract) env.NVC_TESSERACT_BIN = tesseract
    } else delete env.NVC_TESSERACT_BIN
    Object.assign(env, { PYTHONDONTWRITEBYTECODE: '1', PYTHONUNBUFFERED: '1', NVC_ML_WORKER_ROOT: root })
    const directory = yield* Effect.acquireRelease(workerIo(() => mkdtemp(join(tmpdir(), 'subtitle-ocr-'))),
      (path) => workerIo(() => rm(path, { recursive: true, force: true })).pipe(
        Effect.catch((error) => Effect.sync(() => this.warning(error.message))),
      ))
    const socket = join(directory, 'rpc')
    let log = ''
    let exited = false
    const { child } = yield* this.processes.spawn(command,
      [join(root, 'main.py'), '--worker-id', '0', '--socket', socket, '--log-level', 'WARNING'], { cwd: root, env },
    ).pipe(Effect.mapError((error) => new OcrWorkerError(failure(error))))
    const append = (text: Buffer) => { log = (log + text.toString()).slice(-4000) }
    child.stdout.on('data', append)
    child.stderr.on('data', append)
    child.once('error', (error) => { log += error.message; exited = true })
    child.once('exit', () => { exited = true })
    const worker = { socket, scope, alive: () => !exited }
    const startupError = () => new OcrWorkerError({
      message: 'Python OCR worker failed to start' + (log.trim() ? '\n' + log.trim() : ''),
    })
    yield* Effect.gen({ self: this }, function* () {
      while (!exited) {
        const reply = yield* Effect.result(this.request(worker, 'ping', ping, {}, 400))
        if (Result.isSuccess(reply) && !exited) return
        yield* Effect.sleep(100)
      }
      return yield* startupError()
    }).pipe(Effect.timeoutOrElse({ duration: 15_000, orElse: () => Effect.fail(startupError()) }))
    return worker
  })

  private retire(worker: Worker) {
    return this.lifecycle.withPermit(Effect.gen({ self: this }, function* () {
      if (this.worker === worker) this.worker = undefined
      yield* Scope.close(worker.scope, Exit.void)
    }))
  }

  private pythonCapabilities = Effect.fn('PythonOcrWorker.capabilities')(function* (this: WorkerSupervisor): Effect.fn.Return<OcrCapability[],
    OcrWorkerError | CancelledError | TimeoutError> {
    const worker = yield* this.start()
    const reply = yield* this.request(worker, 'worker.capabilities', capabilities)
    if (reply.methods.join(',') !== protocol.methods.map(({ name }) => name).join(',')
      || Object.entries(protocol.limits).some(([key, value]) => reply.limits[key] !== value)
      || reply.engines.length !== protocol.engines.length
      || new Set(reply.engines.map(({ engine }) => engine)).size !== protocol.engines.length) {
      return yield* new OcrWorkerError({ message: 'Python OCR worker does not match the checked-in protocol' })
    }
    return reply.engines.map((engine) => ({ engine: engine.engine, label: engine.label,
      languages: [...engine.supported_languages], available: engine.available, reason: engine.unavailable_reason,
      accelerated: engine.gpu_accelerated }))
  })

  capabilities = Effect.fn('OcrWorker.capabilities')(function* (this: WorkerSupervisor): Effect.fn.Return<OcrCapability[],
    OcrWorkerError | CancelledError | TimeoutError> {
    if (this.pythonTesseract) return yield* this.pythonCapabilities()
    const native = yield* nativeCapability(this.processes, this.runtime, this.shutdown.signal)
    if (standardBuild) return [native]
    if (this.runtime.packaged) {
      return [native, ...unavailableNeuralEngines('Optional neural models are not included in this build.')]
    }
    if (!process.env[assets.model_root_env]) {
      return [native, ...unavailableNeuralEngines(assets.model_root_env + ' is not set')]
    }
    const optional = yield* Effect.result(this.pythonCapabilities())
    if (Result.isFailure(optional)) {
      if (optional.failure._tag === 'CancelledError') return yield* optional.failure
      return [native, ...unavailableNeuralEngines(optional.failure.message)]
    }
    return [native, ...optional.success.filter(({ engine }) => engine !== 'tesseract')]
  })

  infer = Effect.fn('OcrWorker.infer')(function* (
    this: WorkerSupervisor, imagePath: string, engine: typeof Engine.Type, language: string, signal: AbortSignal,
  ) {
    const active = AbortSignal.any([signal, this.shutdown.signal])
    if (active.aborted) return yield* new CancelledError({ message: 'OCR cancelled' })
    return yield* Effect.scoped(Effect.gen({ self: this }, function* () {
      yield* Effect.raceFirst(this.inference.takeScoped(1), cancelled(active))
      if (active.aborted) return yield* new CancelledError({ message: 'OCR cancelled' })
      if ((engine === 'vision') !== standardBuild)
        return yield* new OcrWorkerError({ message: 'That OCR engine is unavailable in this build.' })
      if (standardBuild || (engine === 'tesseract' && !this.pythonTesseract)) {
        return yield* nativeInfer(this.processes, this.runtime, imagePath, language, active)
      }
      return yield* this.pythonInfer(imagePath, engine, language, signal)
    }))
  })

  private pythonInfer = Effect.fn('PythonOcrWorker.infer')(function* (
    this: WorkerSupervisor, imagePath: string, engine: typeof Engine.Type, language: string, signal: AbortSignal,
  ) {
    const attempt = Effect.gen({ self: this }, function* () {
      const worker = yield* Effect.raceFirst(this.start(), cancelled(signal))
      const operationId = randomUUID()
      const call = yield* Effect.forkChild(this.request(worker, 'ocr.process', inference, {
        operation_id: operationId, image_path: imagePath, engine, language,
      }, 120_000))
      return yield* Effect.raceFirst(Fiber.join(call), cancelled(signal)).pipe(
        Effect.catchTag('CancelledError', (error) => Effect.gen({ self: this }, function* () {
          // Native inference may ignore cancellation. Keep the original socket open
          // during the grace period so Python can finish and reap its own helper.
          yield* Effect.all([
            this.request(worker, 'worker.cancel', cancelAck, { operation_id: operationId }, 1000).pipe(
              Effect.catch((error) => Effect.sync(() => this.warning(error.message))),
            ),
            Fiber.await(call),
          ], { concurrency: 'unbounded' }).pipe(Effect.asVoid, Effect.timeoutOrElse({
            duration: 1000,
            orElse: () => this.retire(worker),
          }))
          return yield* error
        })),
        Effect.catchTag('TimeoutError', (error) => this.retire(worker).pipe(Effect.andThen(Effect.fail(error)))),
        Effect.catchTag('OcrWorkerError', (error) => error.transport
          ? this.retire(worker).pipe(Effect.andThen(Effect.fail(error))) : Effect.fail(error)),
        Effect.onInterrupt(() => this.retire(worker)),
      )
    })
    return yield* attempt.pipe(Effect.catchTag('OcrWorkerError', (error) => {
      if (!error.transport || signal.aborted) return Effect.fail(error)
      this.warning('Restarting the Python OCR worker: ' + error.message)
      return attempt
    }))
  })

  stop = Effect.fn('OcrWorker.stop')(function* (this: WorkerSupervisor) {
    this.shutdown.abort()
    const worker = this.worker
    if (!worker) return
    yield* this.request(worker, 'shutdown', acknowledgement, {}, 1000).pipe(Effect.ignore)
    yield* this.retire(worker)
  })
}
