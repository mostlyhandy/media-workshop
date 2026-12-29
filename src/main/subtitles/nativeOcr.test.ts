import { mkdir, mkdtemp, realpath, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Effect, Fiber } from 'effect'
import { PNG } from 'pngjs'
import sharp from 'sharp'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cancelled } from '$lib/subtitles/errors'
import protocol from '../../../worker_protocol.v1.json'
import { parseTesseractTsv } from './nativeOcr'
import { Processes, type Runtime, tool } from './process'
import { WorkerSupervisor } from './worker'

const header = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext'
const row = (line: number, confidence: number, word: string, block = 1) =>
  [5, 1, block, 1, line, 1, 0, 0, 10, 10, confidence, word].join('\t')
const tsv = [header, '1\t1\t0\t0\t0\t0\t0\t0\t120\t30\t-1\t', row(1, 90.5, 'Héllo'),
  row(1, 50, '🌙'), row(2, 60, 'café'), row(2, 95, 'OK', 2), ''].join('\r\n')

it('preserves TSV lines and blocks and weights confidence by Unicode character count', () => {
  const result = parseTesseractTsv(tsv)
  expect(result.text).toBe('Héllo 🌙\ncafé\nOK')
  expect(result.confidence).toBeCloseTo((90.5 * 5 + 50 + 60 * 4 + 95 * 2) / 1200)
  expect(parseTesseractTsv(header + '\n' + row(1, 0, ' '))).toEqual({ text: '', confidence: 0 })
})

it('rejects malformed output instead of treating a broken renderer as an empty cue', () => {
  expect(() => parseTesseractTsv('plain text')).toThrow(/header/)
  expect(() => parseTesseractTsv(header + '\n5\t1')).toThrow(/row/)
  for (const score of [NaN, Infinity, -2, 101]) {
    expect(() => parseTesseractTsv(header + '\n' + row(1, score, 'text'))).toThrow(/confidence/)
  }
})

const development = { packaged: false, resources: process.cwd() }
const installed = await tool(development, 'tesseract').catch(() => undefined)
const output = (text: string) => Effect.succeed({ stdout: Buffer.from(text), stderr: '' })
const frame = PNG.sync.write(new PNG({ width: 2, height: 2, fill: true }))
let directory: string
let image: string
beforeEach(async () => {
  for (const key of ['NVC_PYTHON', 'NVC_ML_WORKER_ROOT', 'NVC_OCR_MODEL_DIR']) vi.stubEnv(key, undefined)
  vi.stubEnv('NVC_TESSERACT_BIN', process.execPath)
  directory = await realpath(await mkdtemp(join(tmpdir(), 'ocr-test-')))
  image = join(directory, 'frame with spaces.png')
  await writeFile(image, frame)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(directory, { recursive: true, force: true })
})

function withWorker<A, E>(processes: Processes, run: (worker: WorkerSupervisor) => Effect.Effect<A, E>, runtime: Runtime = development) {
  return Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const worker = new WorkerSupervisor(processes, runtime, yield* Effect.scope, () => {})
    yield* Effect.addFinalizer(() => worker.stop())
    return yield* run(worker)
  })))
}

it('discovers only manifest languages and runs one bounded CLI inference without starting Python', async () => {
  const processes = new Processes()
  const spawn = vi.spyOn(processes, 'spawn')
  const run = vi.spyOn(processes, 'run')
    .mockReturnValueOnce(output('List of available languages (3):\neng\nosd\nfra\n'))
    .mockReturnValueOnce(output(tsv))
  await withWorker(processes, (worker) => Effect.gen(function* () {
    const engines = yield* worker.capabilities()
    expect(engines).toHaveLength(protocol.engines.length)
    expect(engines.filter(({ available }) => available)).toMatchObject([{ engine: 'tesseract', languages: ['eng', 'fra'] }])
    const result = yield* worker.infer(image, 'tesseract', 'fra', new AbortController().signal)
    expect(result).toEqual(parseTesseractTsv(tsv))
  }))
  expect(spawn).not.toHaveBeenCalled()
  expect(run).toHaveBeenCalledTimes(2)
  expect(run).toHaveBeenLastCalledWith(process.execPath,
    [image, 'stdout', '-l', 'fra', '--psm', '6', '--oem', '1', '-c', 'tessedit_create_tsv=1'],
    expect.objectContaining({ timeout: 120_000, maxOutput: protocol.limits.max_response_bytes }))
})

it('keeps bundled Tesseract available without a Python runtime and confines its language data to the bundle', async () => {
  const tools = join(directory, 'runtime/tools')
  const data = join(directory, 'runtime/tessdata')
  const binary = join(tools, 'tesseract')
  await mkdir(tools, { recursive: true })
  await mkdir(data)
  await writeFile(binary, '', { mode: 0o700 })
  vi.stubEnv('NVC_PYTHON', process.execPath)
  const processes = new Processes()
  const run = vi.spyOn(processes, 'run').mockReturnValueOnce(output('eng\n')).mockReturnValueOnce(output(tsv))
  await withWorker(processes, (worker) => Effect.gen(function* () {
    expect((yield* worker.capabilities()).filter(({ available }) => available)).toMatchObject([{ engine: 'tesseract' }])
    yield* worker.infer(image, 'tesseract', 'eng', new AbortController().signal)
  }), { packaged: true, resources: directory })
  expect(run).toHaveBeenCalledWith(binary, ['--list-langs', '--tessdata-dir', data], expect.anything())
  expect(run).toHaveBeenCalledWith(binary, expect.arrayContaining([image, '--tessdata-dir', data]), expect.anything())
})

it('does not advertise an installation with no usable language data', async () => {
  const processes = new Processes()
  vi.spyOn(processes, 'run').mockReturnValue(output('osd\n'))
  const engines = await withWorker(processes, (worker) => worker.capabilities())
  expect(engines.find(({ engine }) => engine === 'tesseract')).toMatchObject({
    available: false, languages: [], reason: expect.stringMatching(/language data/),
  })
})

it('rejects unsupported languages, indirect file lists and oversized frames before launching the CLI', async () => {
  const processes = new Processes()
  const run = vi.spyOn(processes, 'run').mockReturnValue(output(tsv))
  const infer = (path: string, language = 'eng') => withWorker(processes,
    (worker) => worker.infer(path, 'tesseract', language, new AbortController().signal))
  await expect(infer(image, 'eng+osd')).rejects.toThrow(/language/)
  await expect(infer('relative.png')).rejects.toThrow(/absolute/)
  await writeFile(image, '/other-image.png\n')
  await expect(infer(image)).rejects.toThrow(/PNG/)
  const oversized = Buffer.from(frame)
  oversized.writeUInt32BE(protocol.limits.max_frame_pixels, 16)
  await writeFile(image, oversized)
  await expect(infer(image)).rejects.toThrow(/pixel/)
  await truncate(image, protocol.limits.max_frame_bytes + 1)
  await expect(infer(image)).rejects.toThrow(/byte/)
  expect(run).not.toHaveBeenCalled()
})

it('cancels active and queued CLI calls on shutdown', async () => {
  const processes = new Processes()
  const run = vi.spyOn(processes, 'run').mockImplementation((_program, _args, options) => cancelled(options!.signal!))
  await withWorker(processes, (worker) => Effect.gen(function* () {
    const infer = worker.infer(image, 'tesseract', 'eng', new AbortController().signal)
    const active = yield* Effect.forkChild(Effect.result(infer))
    yield* Effect.promise(() => vi.waitFor(() => expect(run).toHaveBeenCalledTimes(1)))
    const waiting = yield* Effect.forkChild(Effect.result(infer))
    yield* worker.stop()
    for (const job of [active, waiting]) expect(yield* Fiber.join(job)).toMatchObject({ failure: { _tag: 'CancelledError' } })
  }))
  expect(run).toHaveBeenCalledTimes(1)
})

it.skipIf(!installed)('reads generated subtitle text with the installed Tesseract CLI', async (context) => {
  vi.stubEnv('NVC_TESSERACT_BIN', installed)
  await sharp(Buffer.from('<svg width="600" height="120" xmlns="http://www.w3.org/2000/svg">' +
    '<rect width="600" height="120" fill="white"/><text x="30" y="80" font-family="sans-serif" font-size="64">HELLO WORLD</text></svg>'))
    .png().toFile(image)
  const result = await withWorker(new Processes(), (worker) => Effect.gen(function* () {
    const options = yield* worker.capabilities()
    if (!options.some((entry) => entry.engine === 'tesseract' && entry.languages.includes('eng'))) return
    return yield* worker.infer(image, 'tesseract', 'eng', new AbortController().signal)
  }))
  if (!result) return context.skip('English language data is unavailable')
  expect(result.text).toBe('HELLO WORLD')
  expect(result.confidence).toBeGreaterThan(0)
  expect(result.confidence).toBeLessThanOrEqual(1)
})
