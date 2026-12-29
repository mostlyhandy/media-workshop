import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { link, mkdir, readFile, readdir, realpath, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { dirname, extname, join, parse, resolve, sep } from 'node:path'
import { Effect, Result, Schema as S } from 'effect'
import { PNG } from 'pngjs'
import protocol from '../../../worker_protocol.v1.json'
import { dvdFrameTime, pgsCues, type Pixels, vobSubStandard } from '$lib/subtitles/bitmap-subtitles'
import { Sha256, type Engine, errorMessage, type JobResult, type OcrCapability, OcrFrame, type Preprocessing,
  type Request, type Settings } from '$lib/subtitles/contracts'
import { render } from '$lib/subtitles/subtitles'
import { checkCancelled, extensionPath, fileIo, inputFile, outputFile, type Outputs, protectInputs, tempDirectory } from './files'
import { expandTemplate, outputPolicy, type Work } from './media'
import { readFramePng } from './nativeOcr'
import { type Processes, type Runtime, resolveTool } from './process'
import { cancelled, failure, validation, ValidationError } from '$lib/subtitles/errors'
import type { WorkerSupervisor } from './worker'

type OcrRequest = Extract<Request, { kind: 'ocr' }>
type Frame = { index: number; startMs: number; endMs: number; load(): Promise<Pixels> }
const preprocessingVersion = 1
const maxFrames = 20_000
const retentionMs = 30 * 24 * 60 * 60 * 1000
const sha = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const Checkpoint = S.Struct({ version: S.Literal(1), fingerprint: Sha256, frames: S.Array(OcrFrame) })
export type Inference = {
  capabilities: OmitThisParameter<WorkerSupervisor['capabilities']>
  infer: OmitThisParameter<WorkerSupervisor['infer']>
}

async function hashFile(path: string, signal: AbortSignal) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, { signal })) hash.update(chunk)
  return hash.digest('hex')
}

async function cachedPng(directory: string, bytes: Buffer) {
  if (bytes.length > protocol.limits.max_frame_bytes) throw new Error('OCR frame exceeds the worker byte limit')
  const hash = sha(bytes)
  const path = join(directory, hash + '.png')
  async function validate() {
    const stored = await readFramePng(path)
    if (sha(stored) !== hash) throw new Error('OCR frame cache checksum mismatch: ' + path)
    const now = new Date()
    await utimes(path, now, now)
  }
  await validate().catch(async (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    const temporary = join(directory, '.' + randomUUID() + '.png')
    await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 }).then(() => link(temporary, path))
      .catch(async (linkError: NodeJS.ErrnoException) => {
        if (linkError.code !== 'EEXIST') throw linkError
        await validate()
      }).finally(() => rm(temporary, { force: true }))
  })
  return { path, hash }
}

async function pruneFrames(directory: string) {
  const cutoff = Date.now() - retentionMs
  for (const name of await readdir(directory)) {
    if (!/^[0-9a-f]{64}\.png$/.test(name)) continue
    const path = join(directory, name)
    const info = await stat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    if (info && info.mtimeMs < cutoff) await rm(path, { force: true })
  }
}

function stripAlpha(image: Pixels) {
  const rgba = image.rgba
  const color = Buffer.allocUnsafe(image.width * image.height * 3)
  for (let i = 0, j = 0; i < color.length; i += 3, j += 4) {
    const a = rgba[j + 3]!
    if (a === 255) {
      color[i] = rgba[j]!
      color[i + 1] = rgba[j + 1]!
      color[i + 2] = rgba[j + 2]!
    } else if (a === 0) {
      color[i] = 255
      color[i + 1] = 255
      color[i + 2] = 255
    } else {
      const alpha = a / 255
      const bg = 255 * (1 - alpha)
      color[i] = Math.round(rgba[j]! * alpha + bg)
      color[i + 1] = Math.round(rgba[j + 1]! * alpha + bg)
      color[i + 2] = Math.round(rgba[j + 2]! * alpha + bg)
    }
  }
  return color
}

function otsu(histogram: Int32Array, count: number) {
  let total = 0
  for (let value = 0; value < 256; value++) total += histogram[value]! * value
  let darkCount = 0
  let darkSum = 0
  let best = -1
  let threshold = 0
  for (let value = 0; value < 255; value++) {
    const frequency = histogram[value]!
    darkCount += frequency
    darkSum += frequency * value
    const lightCount = count - darkCount
    if (!darkCount || !lightCount) continue
    const separation = darkSum / darkCount - (total - darkSum) / lightCount
    const score = darkCount * lightCount * separation ** 2
    if (score > best) { best = score; threshold = value }
  }
  return threshold
}

function preprocess(color: Buffer, width: number, height: number, mode: Preprocessing) {
  if (mode === 'none') return color
  const pixelCount = width * height
  const gray = new Uint8Array(pixelCount)
  const isGreen = (i: number) => {
    const g = color[i + 1]!
    return g > 100 && g > color[i]! + 25 && g > color[i + 2]! + 25
  }
  let greenCount = 0
  if (mode === 'auto') {
    for (let i = 0; i < color.length; i += 3) if (isGreen(i)) greenCount++
  }
  const mask = mode === 'subtitle' || mode === 'aggressive' || (mode === 'auto' && greenCount / pixelCount >= 0.05)
  let lo = 255
  let hi = 0
  for (let i = 0, x = 0; x < pixelCount; i += 3, x++) {
    const value = mask && isGreen(i) ? 255 : Math.round(color[i]! * 0.299 + color[i + 1]! * 0.587 + color[i + 2]! * 0.114)
    gray[x] = value
    if (value < lo) lo = value
    if (value > hi) hi = value
  }
  const histogram = new Int32Array(256)
  const range = hi - lo
  if (range > 0) {
    for (let x = 0; x < pixelCount; x++) {
      const normalized = Math.round((gray[x]! - lo) * 255 / range)
      gray[x] = normalized
      histogram[normalized]!++
    }
    if (mask) {
      const threshold = otsu(histogram, pixelCount)
      for (let x = 0; x < pixelCount; x++) gray[x] = gray[x]! > threshold ? 255 : 0
    }
  }
  const output = Buffer.allocUnsafe(color.length)
  const smooth = mode === 'aggressive' && range > 0
  for (let y = 0; y < height; y++) {
    const rowStart = y * width
    const innerRow = smooth && y > 0 && y + 1 < height
    for (let x = 0; x < width; x++) {
      const index = rowStart + x
      let value = gray[index]!
      if (innerRow && x > 0 && x + 1 < width) {
        let sum = 0
        for (let dy = -1; dy <= 1; dy++) {
          const row = index + dy * width
          sum += gray[row - 1]! + gray[row]! + gray[row + 1]!
        }
        value = sum >= 5 * 255 ? 255 : 0
      }
      const out = index * 3
      output[out] = value
      output[out + 1] = value
      output[out + 2] = value
    }
  }
  return output
}

function png(width: number, height: number, data: Buffer) {
  const image = new PNG({ width, height })
  image.data = data
  return PNG.sync.write(image, { inputColorType: 2, colorType: 2, inputHasAlpha: false })
}

function normalizeLanguage(language: string, engine: Engine) {
  if (engine === 'vision' && /^en(?:-us)?$/i.test(language)) return 'eng'
  const aliases: Readonly<Record<string, string | undefined>> | undefined = protocol.engines.find((row) => row.engine === engine)?.language_aliases
  return aliases?.[language.toLowerCase()] ?? language.toLowerCase()
}

function enginePolicy(request: OcrRequest, available: OcrCapability[]) {
  const usable = (engine: string) => available.find((option) => option.engine === engine && option.available
    && option.languages.includes(normalizeLanguage(request.language, option.engine)))
  // Vision is provided by the app, outside the Python worker protocol.
  const order = request.engine ? [request.engine] : ['vision', ...protocol.ocr_policy.default_primary_order]
  const primary = order.map(usable).find((option) => option !== undefined)
  if (!primary) throw new Error('No available OCR engine supports ' + request.language +
    (request.engine ? ' (' + request.engine + ')' : ''))
  if (primary.engine === 'vision') return [primary]
  return [primary, ...protocol.ocr_policy.escalation_order_by_primary[primary.engine].flatMap((engine) => {
    const option = usable(engine)
    return option ? [option] : []
  })]
}

const bitmapFrames = Effect.fn('Ocr.decodeFrames')(function* (
  file: string, idx: string | undefined, directory: string, processes: Processes, runtime: Runtime, signal: AbortSignal,
) {
  if (!idx) {
    const bytes = yield* fileIo(() => readFile(file, { signal }))
    const cues = yield* pgsCues(bytes)
    return cues.map((cue): Frame => ({
      index: cue.index, startMs: cue.startMs, endMs: cue.endMs, load: async () => cue.pixels(),
    }))
  }
  const indexFile = yield* fileIo(() => readFile(idx, 'utf8'))
  const standard = yield* validation(() => vobSubStandard(indexFile))
  // spuunmux writes the prefix verbatim inside XML attributes.
  const spuunmux = yield* resolveTool(runtime, 'spuunmux')
  yield* processes.run(spuunmux, ['-F', standard, '-o', 'dvd', '-v', '0', file], { signal, cwd: directory })
  const xml = yield* fileIo(() => readFile(join(directory, 'dvd.xml'), 'utf8'))
  return yield* validation(() => Array.from(xml.matchAll(/<spu\s+([^>]+)>/g), (match, index): Frame => {
    const attributes = new Map(Array.from((match[1] ?? '').matchAll(/([a-z]+)="([^"]*)"/gi),
      (attribute) => [attribute[1], attribute[2]]))
    const startMs = dvdFrameTime(attributes.get('start') ?? '')
    const endMs = dvdFrameTime(attributes.get('end') ?? '')
    const filename = attributes.get('image')
    if (!filename || endMs <= startMs) throw new Error('Invalid VobSub cue in spuunmux output')
    const path = resolve(directory, filename.replace(/&amp;/g, '&'))
    if (!path.startsWith(directory + sep)) throw new Error('VobSub frame path escaped the extraction directory')
    return { index, startMs, endMs, load: async () => {
      if (!(await realpath(path)).startsWith(directory + sep)) throw new Error('VobSub frame resolved outside the extraction directory')
      const image = PNG.sync.read(await readFramePng(path, signal))
      return { width: image.width, height: image.height, rgba: image.data }
    } }
  }))
})

export class Ocr {
  private pruning?: Promise<void>

  constructor(private readonly processes: Processes, private readonly runtime: Runtime, private readonly outputs: Outputs,
    private readonly inference: Inference, private readonly root: string) {}

  run = Effect.fn('Ocr.run')(function* (this: Ocr, request: OcrRequest, settings: Settings, prior: unknown, work: Work) {
    const ext = extname(request.input).slice(1).toLowerCase()
    if (!['sup', 'sub', 'idx'].includes(ext)) return yield* new ValidationError({ message: 'Choose a SUP or VobSub file' })
    const file = yield* fileIo(() => inputFile(ext === 'idx' ? request.input.slice(0, -3) + 'sub' : request.input))
    const idx = ext === 'sup' ? undefined : yield* fileIo(() => inputFile(ext === 'idx' ? request.input : request.input.slice(0, -3) + 'idx'))
    const dir = settings.fileHandling.defaultOutputDir || dirname(request.input)
    const name = yield* validation(() => expandTemplate(settings.fileHandling.namingTemplates.ocr, { basename: parse(request.input).name,
      format: 'srt', language: request.language }))
    const output = yield* fileIo(() => outputFile(request.outputPath ?? extensionPath(dir, name, 'srt'), ['srt']))
    const inputs = idx ? [file, idx] : [file]
    yield* fileIo(() => protectInputs(output, inputs))
    yield* work.update('Checking OCR engine support', 2)
    const available = yield* Effect.raceFirst(this.inference.capabilities(), cancelled(work.signal))
    const policy = yield* validation(() => enginePolicy(request, available))
    yield* checkCancelled(work.signal)
    const fingerprints = yield* fileIo(() => Promise.all(inputs.map((path) => hashFile(path, work.signal))))
    const fingerprint = sha(JSON.stringify({ inputs: fingerprints, preprocessing: request.preprocessing, preprocessingVersion,
      language: request.language, engines: policy.map(({ engine }) => engine) }))
    const completed = new Map<number, OcrFrame>()
    if (prior !== undefined) {
      const checkpoint = yield* S.decodeUnknownEffect(Checkpoint)(prior).pipe(
        Effect.mapError((cause) => new ValidationError(failure(cause))),
      )
      if (checkpoint.fingerprint !== fingerprint) {
        return yield* new ValidationError({ message: 'OCR input, preprocessing or engine policy has changed since the checkpoint' })
      }
      for (const frame of checkpoint.frames) {
        if (completed.has(frame.index)) return yield* new ValidationError({ message: 'OCR checkpoint has duplicate frames' })
        completed.set(frame.index, frame)
      }
    }
    const store = join(this.root, 'ocr-frames-v1')
    yield* fileIo(() => mkdir(store, { recursive: true, mode: 0o700 }))
    const cache = yield* fileIo(() => realpath(store))
    this.pruning ??= pruneFrames(cache).catch((error: unknown) => work.warning('Unable to prune older OCR frames: ' + errorMessage(error)))
    yield* fileIo(() => this.pruning ?? Promise.resolve())
    return yield* Effect.scoped(Effect.gen({ self: this }, function* () {
      const directory = yield* tempDirectory(join(cache, 'decode-'))
      yield* work.update('Decoding subtitle images', 5)
      const frames = yield* bitmapFrames(file, idx, directory, this.processes, this.runtime, work.signal)
      if (!frames.length) return yield* new ValidationError({ message: 'No image subtitle cues found' })
      if (frames.length > maxFrames) return yield* new ValidationError({ message: 'Image subtitle exceeds the ' + maxFrames + ' cue limit' })
      const failures: { index: number; message: string }[] = []
      const byIndex = new Map(frames.map((frame) => [frame.index, frame]))
      for (const saved of completed.values()) {
        const frame = byIndex.get(saved.index)
        if (!frame || frame.startMs !== saved.startMs || frame.endMs !== saved.endMs
          || !policy.some(({ engine }) => engine === saved.engine)) {
          return yield* new ValidationError({ message: 'OCR checkpoint no longer matches the cue sequence' })
        }
      }
      for (const [position, frame] of frames.entries()) {
        yield* checkCancelled(work.signal)
        const phase = 'Recognizing image ' + (position + 1) + ' / ' + frames.length
        const image = yield* fileIo(() => frame.load())
        if (!image.width || !image.height || image.width * image.height > protocol.limits.max_frame_pixels) {
          return yield* new ValidationError({ message: 'Image subtitle frame exceeds pixel limits' })
        }
        const color = stripAlpha(image)
        const source = yield* fileIo(() => cachedPng(cache, png(image.width, image.height, color)))
        const prepared = request.preprocessing === 'none' ? source : yield* fileIo(() => cachedPng(cache,
          png(image.width, image.height, preprocess(color, image.width, image.height, request.preprocessing))))
        const saved = completed.get(frame.index)
        if (saved) {
          if (saved.sourceHash !== source.hash || saved.imageHash !== prepared.hash) {
            return yield* new ValidationError({ message: 'OCR checkpoint frame checksum does not match the current image' })
          }
          completed.set(frame.index, { ...saved, imagePath: prepared.path })
          yield* work.update(phase, 10 + (position + 1) * 85 / frames.length)
          continue
        }
        let best: OcrFrame | undefined
        const errors: string[] = []
        for (const { engine } of policy) {
          const recognized = yield* Effect.result(this.inference.infer(prepared.path, engine, normalizeLanguage(request.language, engine), work.signal))
          if (Result.isFailure(recognized)) {
            yield* checkCancelled(work.signal)
            errors.push(engine + ': ' + errorMessage(recognized.failure))
            continue
          }
          const result = recognized.success
          const candidate = { ...result, text: result.text.trim(), engine, index: frame.index, startMs: frame.startMs,
            endMs: frame.endMs, sourceHash: source.hash, imageHash: prepared.hash, imagePath: prepared.path }
          if (!best || ((!best.text || !!candidate.text) && (candidate.confidence > best.confidence || (!best.text && candidate.text)))) best = candidate
          if (candidate.text && candidate.confidence >= protocol.ocr_policy.confidence_threshold) break
        }
        if (best) completed.set(frame.index, best)
        else failures.push({ index: frame.index, message: errors.join('\n') })
        yield* work.update(phase, 10 + (position + 1) * 85 / frames.length,
          { version: 1, fingerprint, frames: [...completed.values()] })
      }
      const results = [...completed.values()].sort((a, b) => a.index - b.index)
      const cues = results.filter(({ text }) => text.length)
      const firstFailure = failures[0]
      if (!cues.length) return yield* new ValidationError({ message: 'OCR produced no subtitle text' + (firstFailure ? '\n' + firstFailure.message : '') })
      if (firstFailure) return yield* new ValidationError({ message: failures.length + ' image cue(s) failed. Resume this job to retry them.\n' + firstFailure.message })
      yield* work.update('Writing SRT', 97)
      yield* fileIo(() => protectInputs(output, inputs))
      yield* this.outputs.text(output, render(cues, 'srt'), outputPolicy(request, settings), work.signal)
      const empty = results.length - cues.length
      const lowConfidence = results.filter((frame) => frame.confidence < protocol.ocr_policy.confidence_threshold).length
      const average = results.reduce((sum, frame) => sum + frame.confidence, 0) / results.length
      const score = Math.max(0, average * 100 - (lowConfidence * 20 + empty * 30) / results.length)
      return { kind: 'ocr', artifact: { path: output, source: request.input, format: 'srt', language: request.language,
        cueCount: cues.length, confidence: average }, frames: results, score, empty, lowConfidence,
        preprocessing: request.preprocessing, preprocessingVersion } satisfies JobResult
    }))
  })
}
