import { lstat, readFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { Effect, Schema as S } from 'effect'
import type { OcrCapability } from '$lib/subtitles/contracts'
import { CancelledError, failure, io, OcrWorkerError } from '$lib/subtitles/errors'
import assets from '../../../ocr_model_assets.v1.json'
import protocol from '../../../worker_protocol.v1.json'
import { standardBuild } from '../mediaProfile'
import { packagedPath, type Processes, type Runtime, tool } from './process'

const { supported_languages: supported } = assets.engines.tesseract
const tesseract = protocol.engines.find(({ engine }) => engine === 'tesseract')!
const { max_frame_bytes, max_frame_pixels, max_response_bytes } = protocol.limits
const workerError = (cause: unknown) => new OcrWorkerError(failure(cause))
const pngHeader = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const visionCapabilities = S.fromJsonString(S.Struct({ visionEnglish: S.Boolean, metal: S.Boolean }))
const visionResult = S.fromJsonString(S.Struct({
  text: S.String, confidence: S.Finite.check(S.isBetween({ minimum: 0, maximum: 1 })),
}))

// Only prepared PNGs go to the CLI. Tesseract also accepts a text file listing
// other inputs, so validate the actual format before handing over a path.
export async function readFramePng(path: string, signal?: AbortSignal) {
  if (!isAbsolute(path) || path !== resolve(path) || path.includes('\0')) throw new Error('Expected an absolute OCR frame path')
  const info = await lstat(path)
  if (!info.isFile()) throw new Error('OCR frame must be a regular file')
  if (info.size > max_frame_bytes) throw new Error('OCR frame exceeds the worker byte limit')
  const bytes = await readFile(path, { signal })
  if (bytes.length !== info.size || bytes.length < 33 || !bytes.subarray(0, pngHeader.length).equals(pngHeader)) {
    throw new Error('Invalid OCR frame PNG')
  }
  const width = bytes.readUInt32BE(16)
  const height = bytes.readUInt32BE(20)
  if (!width || !height || width * height > max_frame_pixels) throw new Error('OCR frame exceeds the worker pixel limit')
  return bytes
}

const tsvHeader = 'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext'

export function parseTesseractTsv(output: string) {
  const rows = output.split(/\r?\n/)
  if (rows.shift() !== tsvHeader) throw new Error('Invalid Tesseract TSV header')
  let previousLine = ''
  let text = ''
  let characters = 0
  let weighted = 0
  for (const row of rows) {
    if (!row) continue
    const fields = row.split('\t')
    if (fields.length < 12 || !/^[1-5]$/.test(fields[0]!)) throw new Error('Invalid Tesseract TSV row')
    if (fields[0] !== '5') continue
    const word = fields.slice(11).join('\t').trim()
    const confidence = Number(fields[10])
    if (!word || confidence === -1) continue
    if (!fields[10]!.trim() || !Number.isFinite(confidence) || confidence < 0 || confidence > 100) {
      throw new Error('Invalid Tesseract word confidence')
    }
    const line = fields.slice(1, 5).join('\t')
    if (text) text += line === previousLine ? ' ' : '\n'
    previousLine = line
    text += word
    // Match the Python adapter's weighting by Unicode character count.
    const length = Array.from(word).length
    weighted += confidence * length
    characters += length
  }
  return { text, confidence: characters ? weighted / (characters * 100) : 0 }
}

async function command(runtime: Runtime) {
  const program = await tool(runtime, 'tesseract')
  const data = runtime.packaged ? ['--tessdata-dir', await packagedPath(runtime.resources, 'runtime/tessdata')] : []
  return { program, data }
}

export const nativeCapability = Effect.fn('NativeOcr.capability')(function* (
  processes: Processes, runtime: Runtime, signal: AbortSignal,
) {
  const base = standardBuild
    ? { engine: 'vision', label: 'Apple Vision', accelerated: false } as const
    : { engine: 'tesseract', label: tesseract.label, accelerated: tesseract.gpu_accelerated } as const
  const probe = Effect.gen(function* () {
    if (standardBuild) {
      const program = yield* io(() => tool(runtime, 'workshop-apple'), workerError)
      const { stdout } = yield* processes.run(program, ['capabilities'], { signal, timeout: 5000, maxOutput: max_response_bytes })
      const support = yield* S.decodeUnknownEffect(visionCapabilities)(stdout.toString()).pipe(Effect.mapError(workerError))
      if (!support.visionEnglish) return yield* new OcrWorkerError({ message: 'Vision English OCR is unavailable' })
      return { ...base, available: true, languages: ['eng'], reason: null } satisfies OcrCapability
    }
    const { program, data } = yield* io(() => command(runtime), workerError)
    const { stdout } = yield* processes.run(program, ['--list-langs', ...data], { signal, timeout: 5000, maxOutput: max_response_bytes })
    const installed = new Set(stdout.toString().split('\n').map((line) => line.trim()))
    const languages = supported.filter((language) => installed.has(language))
    if (!languages.length) return yield* new OcrWorkerError({ message: 'No supported Tesseract language data is installed' })
    return { ...base, available: true, languages, reason: null } satisfies OcrCapability
  })
  return yield* probe.pipe(Effect.catch((error) => error._tag === 'CancelledError' ? Effect.fail(error)
    : Effect.succeed({ ...base, languages: [], available: false, reason: error.message } satisfies OcrCapability)))
})

export const nativeInfer = Effect.fn('NativeOcr.infer')(function* (
  processes: Processes, runtime: Runtime, imagePath: string, language: string, signal: AbortSignal,
) {
  if (standardBuild ? language !== 'eng' : !supported.includes(language)) {
    return yield* new OcrWorkerError({ message: 'Unsupported ' + (standardBuild ? 'Vision' : 'Tesseract') + ' language: ' + language })
  }
  yield* io(() => readFramePng(imagePath, signal), (cause) =>
    signal.aborted ? new CancelledError({ message: 'OCR cancelled' }) : workerError(cause))
  if (standardBuild) {
    const program = yield* io(() => tool(runtime, 'workshop-apple'), workerError)
    // Keep the supervisor's ten-minute deadline. First-use Vision model
    // compilation can exceed five minutes when the Neural Engine is busy.
    const { stdout } = yield* processes.run(program, ['ocr', imagePath, language],
      { signal, maxOutput: max_response_bytes },
    ).pipe(Effect.catchTag('MediaToolError', (error) => Effect.fail(workerError(error))))
    return yield* S.decodeUnknownEffect(visionResult)(stdout.toString()).pipe(Effect.mapError(workerError))
  }
  const { program, data } = yield* io(() => command(runtime), workerError)
  // Set the TSV renderer directly so packaged tessdata needs no configs/tsv file.
  const { stdout } = yield* processes.run(program,
    [imagePath, 'stdout', ...data, '-l', language, '--psm', '6', '--oem', '1', '-c', 'tessedit_create_tsv=1'],
    { signal, timeout: 120_000, maxOutput: max_response_bytes },
  ).pipe(Effect.catchTag('MediaToolError', (error) => Effect.fail(workerError(error))))
  return yield* Effect.try({ try: () => parseTesseractTsv(stdout.toString()), catch: workerError })
})
