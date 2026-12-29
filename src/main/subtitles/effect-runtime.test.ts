import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Effect, Fiber, Layer, Result } from 'effect'
import { TestClock } from 'effect/testing'
import { afterEach, expect, it, vi } from 'vitest'
import { Database } from './database'
import { tempDirectory } from './files'
import { Processes, python } from './process'
import { appServices, PythonOcrWorker, workerLive } from './toolkit'
import { defaultSettings } from '$lib/subtitles/contracts'

// Use the real Unix transport and process scope while controlling when a reply is sent.
const script = String.raw`
import json
import os
from pathlib import Path
import socketserver
import sys
import threading

socket = sys.argv[sys.argv.index("--socket") + 1]
root = Path(__file__).parent

class Request(socketserver.StreamRequestHandler):
    def handle(self):
        call = json.loads(self.rfile.readline())
        method = call["method"]
        payload = call["params"]["payload"]
        reply = {"jsonrpc": "2.0", "id": call["id"]}
        if method == "ping":
            reply["result"] = {"worker_id": 0}
        elif method == "worker.cancel":
            (root / "cancelling").touch()
            reply["result"] = {"operation_id": payload["operation_id"], "cancelled": True}
        elif method == "shutdown":
            reply["result"] = {}
        elif payload["image_path"] == "invalid":
            reply["result"] = {"text": "out of bounds", "confidence": 2}
        elif payload["image_path"] == "blocked":
            (root / "running").write_text(f"{os.getpid()}\n{socket}\n")
            threading.Event().wait()
        elif payload["image_path"] == "held":
            (root / "running").write_text(f"{os.getpid()}\n{socket}\n")
            while not (root / "release").exists():
                threading.Event().wait(0.02)
            reply["result"] = {"text": "finished", "confidence": 1}
        else:
            reply["result"] = {"text": "ready", "confidence": 1}
        self.wfile.write((json.dumps(reply) + "\n").encode())

with socketserver.ThreadingUnixStreamServer(socket, Request) as server:
    server.daemon_threads = True
    server.serve_forever()
`

const runtime = { packaged: false, resources: process.cwd() }
const resolvedPython = await python(runtime, 'ml-workers').catch(() => undefined)
const hasPython = !!resolvedPython
afterEach(() => { vi.unstubAllEnvs() })

function withWorker<A, E>(test: (worker: typeof PythonOcrWorker.Service, root: string) => Effect.Effect<A, E>) {
  vi.stubEnv('NVC_PYTHON', resolvedPython)
  return Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const root = yield* tempDirectory(join(tmpdir(), 'subtitle-worker-test-'))
    const fixture = join(root, 'ml-workers')
    yield* Effect.promise(() => mkdir(fixture))
    yield* Effect.promise(() => writeFile(join(fixture, 'main.py'), script))
    const live = workerLive.pipe(Layer.provide(appServices(root, { ...runtime, resources: root })))
    return yield* Effect.gen(function* () {
      const worker = yield* PythonOcrWorker
      yield* worker.infer('warmup', 'tesseract', 'eng', new AbortController().signal)
      return yield* test(worker, fixture)
    }).pipe(Effect.provide(live))
  })))
}

function running(root: string) {
  return Effect.promise(() => vi.waitFor(async () => {
    const [pid, socket] = (await readFile(join(root, 'running'), 'utf8')).split('\n')
    if (!pid || !socket) throw new Error('Worker has not received the request')
    return { pid: Number(pid), socket }
  }))
}

function assertReaped(pid: number, socket: string) {
  return Effect.promise(async () => {
    expect(() => process.kill(pid, 0)).toThrow(/ESRCH/)
    await expect(stat(dirname(socket))).rejects.toMatchObject({ code: 'ENOENT' })
  })
}

it.skipIf(!hasPython || process.platform === 'win32')('returns a typed OCR timeout and reaps the worker before returning', () =>
  withWorker((worker, root) => Effect.gen(function* () {
    const task = yield* Effect.forkChild(Effect.result(worker.infer('blocked', 'tesseract', 'eng', new AbortController().signal)))
    const { pid, socket } = yield* running(root)
    yield* TestClock.adjust(119_999)
    expect(task.pollUnsafe()).toBeUndefined()
    yield* TestClock.adjust(1)
    expect(yield* Fiber.join(task)).toMatchObject({ failure: { _tag: 'TimeoutError' } })
    yield* assertReaped(pid, socket)
  }).pipe(Effect.provide(TestClock.layer()))),
)

it.skipIf(!hasPython || process.platform === 'win32')('sends cooperative cancellation and reaps a worker that ignores it', () =>
  withWorker((worker, root) => Effect.gen(function* () {
    const controller = new AbortController()
    const task = yield* Effect.forkChild(Effect.result(worker.infer('blocked', 'tesseract', 'eng', controller.signal)))
    const { pid, socket } = yield* running(root)
    controller.abort()
    yield* Effect.promise(() => vi.waitFor(() => stat(join(root, 'cancelling'))))
    yield* TestClock.adjust(1000)
    expect(yield* Fiber.join(task)).toMatchObject({ failure: { _tag: 'CancelledError' } })
    yield* assertReaped(pid, socket)
  }).pipe(Effect.provide(TestClock.layer()))),
)

it.skipIf(!hasPython || process.platform === 'win32')('rejects an OCR response outside the inference schema', () =>
  withWorker((worker) => Effect.gen(function* () {
    const exit = yield* Effect.result(worker.infer('invalid', 'tesseract', 'eng', new AbortController().signal))
    expect(exit).toMatchObject({ failure: { _tag: 'OcrWorkerError', transport: true } })
  })),
)

it.skipIf(!hasPython || process.platform === 'win32')('cancels a queued inference without retiring the active worker', () =>
  withWorker((worker, root) => Effect.gen(function* () {
    const active = yield* Effect.forkChild(worker.infer('held', 'tesseract', 'eng', new AbortController().signal))
    const { pid } = yield* running(root)
    const controller = new AbortController()
    const queued = yield* Effect.forkChild(Effect.result(worker.infer('blocked', 'tesseract', 'eng', controller.signal)))
    yield* Effect.sleep(100)
    controller.abort()
    expect(yield* Fiber.join(queued)).toMatchObject({ failure: { _tag: 'CancelledError' } })
    expect(() => process.kill(pid, 0)).not.toThrow()
    yield* Effect.promise(() => writeFile(join(root, 'release'), ''))
    expect(yield* Fiber.join(active)).toMatchObject({ text: 'finished' })
    yield* Effect.promise(() => expect(stat(join(root, 'cancelling'))).rejects.toMatchObject({ code: 'ENOENT' }))
  })),
)

it('rejects malformed results before they can mark a job complete', () =>
  Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const root = yield* tempDirectory(join(tmpdir(), 'subtitle-db-test-'))
    const db = yield* Database.open(join(root, 'db.sqlite'), 'migrations')
    const id = yield* db.enqueue({ request: { kind: 'quality_check', input: '/test.srt' }, settings: defaultSettings })
    const claimed = yield* db.claim()
    if (!claimed) throw new Error('Job was not claimed')
    const outcome = yield* Effect.result(db.complete(id, claimed.runId, {
      kind: 'quality_check', report: { input: '/test.srt', format: 'srt', issues: [], cueCount: 0, score: Number.NaN },
    }))
    expect(Result.isFailure(outcome) && outcome.failure._tag).toBe('SubtitleDbError')
    expect(yield* db.job(id)).toMatchObject({ status: 'running' })
  }))),
)

it('flushes the final stdout line without a trailing newline and preserves split UTF-8 sequences in onLine', async () => {
  const lines: string[] = []
  await Effect.runPromise(new Processes().run(process.execPath, [
    '-e',
    'const b = Buffer.from("café\\ntrailing"); process.stdout.write(b.subarray(0, 4)); setTimeout(() => process.stdout.write(b.subarray(4)), 20)',
  ], { onLine: (line) => lines.push(line) }))
  expect(lines).toEqual(['café', 'trailing'])
})
