import { Schema as S } from 'effect'

export const NonEmptyPath = S.NonEmptyString.check(S.isTrimmed(), S.isPattern(/^[^\u0000-\u001f]+$/))
const path = NonEmptyPath
export const Format = S.Literals(['srt', 'ass', 'vtt'])
export type Format = typeof Format.Type
export const Engine = S.Literals(['vision', 'tesseract', 'paddleocr', 'easyocr', 'trocr'])
export type Engine = typeof Engine.Type
export const Preprocessing = S.Literals(['auto', 'minimal', 'subtitle', 'aggressive', 'none'])
export type Preprocessing = typeof Preprocessing.Type
const count = S.Int.check(S.isGreaterThanOrEqualTo(0))
const concurrency = S.Int.check(S.isBetween({ minimum: 1, maximum: 10 }))
export const Conflict = S.Literals(['ask', 'skip', 'move_to_subfolder'])
export type Conflict = typeof Conflict.Type
export const videoExtensions = ['mkv', 'mp4', 'avi', 'mov', 'm4v', 'ts', 'm2ts', 'mts', 'wmv', 'flv',
  'webm', 'mpg', 'mpeg', 'vob', 'ogv', '3gp', '3g2', 'f4v', 'asf']
export const subtitleExtensions = ['srt', 'ass', 'ssa', 'vtt']
export const imageExtensions = ['sup', 'sub', 'idx']

export const Settings = S.Struct({
  appearance: S.Struct({
    themeMode: S.Literals(['auto', 'light', 'dark', 'time-of-day']),
    accent: S.String, immersiveAccent: S.Boolean, reduceMotion: S.Boolean, compactMode: S.Boolean,
  }),
  sound: S.Struct({ completionSound: S.String, volume: S.Number.check(S.isBetween({ minimum: 0, maximum: 100 })), enabled: S.Boolean }),
  fileHandling: S.Struct({
    conflictMode: Conflict, subfolderName: path, defaultOutputDir: S.String,
    namingTemplates: S.Struct({ extract: path, ocr: path, sync: path, convert: path }),
  }),
  advanced: S.Struct({ concurrentJobsLimit: concurrency }),
})
export type Settings = typeof Settings.Type
export const defaultSettings: Settings = {
  appearance: { themeMode: 'dark', accent: 'ocean-blue', immersiveAccent: false, reduceMotion: false, compactMode: false },
  sound: { completionSound: 'success-1', volume: 70, enabled: true },
  fileHandling: {
    conflictMode: 'ask', subfolderName: 'conflicts', defaultOutputDir: '',
    namingTemplates: { extract: '{basename}.{index}.{format}', ocr: '{basename}.ocr.{format}',
      sync: '{basename}.synced.{format}', convert: '{basename}.{format}' },
  },
  advanced: { concurrentJobsLimit: 4 },
}

const output = { outputPath: S.optional(path), conflict: S.optional(Conflict) }
const extraction = {
  outputDir: S.optional(path), format: Format, namingTemplate: S.optional(path),
  languages: S.Array(path), codecs: S.Array(path), forcedOnly: S.Boolean, conflict: S.optional(Conflict),
}
export const Adjustment = S.Union([
  S.Struct({ mode: S.Literal('manual'), offsetMs: S.Finite, speedFactor: S.Finite.check(S.isGreaterThan(0)) }),
  S.Struct({ mode: S.Literal('target'), firstMs: S.Finite.check(S.isGreaterThanOrEqualTo(0)), lastMs: S.Finite.check(S.isGreaterThan(0)) }),
  S.Struct({ mode: S.Literal('fps'), sourceFps: S.Finite.check(S.isGreaterThan(0)), targetFps: S.Finite.check(S.isGreaterThan(0)) }),
])
export type Adjustment = typeof Adjustment.Type
export const SubtitleInput = S.Struct({
  path, language: S.optional(path), title: S.optional(path), forced: S.Boolean, default: S.Boolean,
})
export type SubtitleInput = typeof SubtitleInput.Type
export const Request = S.Union([
  S.Struct({ kind: S.Literal('extract'), input: path, ...extraction, streamIndex: S.optional(count) }),
  S.Struct({ kind: S.Literal('extract_batch'), input: path, ...extraction, recursive: S.Boolean, maxConcurrent: concurrency }),
  S.Struct({ kind: S.Literal('embed'), input: path, ...output, subtitles: S.NonEmptyArray(SubtitleInput) }),
  S.Struct({ kind: S.Literal('convert'), input: path, ...output, format: Format }),
  S.Struct({ kind: S.Literal('sync'), input: path, ...output, video: S.optional(path), adjustment: Adjustment }),
  S.Struct({ kind: S.Literal('quality_check'), input: path }),
  S.Struct({ kind: S.Literal('sdh_cleanup'), input: path, ...output, speakers: S.optional(S.Array(path)) }),
  S.Struct({ kind: S.Literal('ocr'), input: path, ...output, engine: S.optional(Engine), language: path, preprocessing: Preprocessing }),
])
export type Request = typeof Request.Type
export type Workflow = Request['kind']
export type ExtractionRequest = Extract<Request, { kind: 'extract' | 'extract_batch' }>

const SubtitleStream = S.Struct({ index: count, codec: S.String, language: S.optional(S.String),
  title: S.optional(S.String), forced: S.Boolean, default: S.Boolean })
export type Stream = typeof SubtitleStream.Type
export const ProbeData = S.Struct({ streams: S.Array(SubtitleStream), streamCount: count, videoCount: count,
  duration: S.optional(S.Finite.check(S.isGreaterThan(0))) })
export type Probe = typeof ProbeData.Type & { cached: boolean }
const Artifact = S.Struct({ path: S.NonEmptyString, source: S.NonEmptyString, format: S.Union([Format, S.Literals(['sup', 'vob_sub'])]),
  companion: S.optional(S.String), language: S.optional(S.String), streamIndex: S.optional(S.Int),
  cueCount: S.optional(S.Int), confidence: S.optional(S.Finite) })
export const IssueType = S.Literals(['empty_text', 'invalid_timing', 'short_duration', 'long_line', 'encoding_issue', 'overlap'])
export const QualityReport = S.Struct({ input: S.String, format: Format, cueCount: S.Int, durationMs: S.optional(S.Finite), score: S.Finite,
  issues: S.mutable(S.Array(S.Struct({ index: S.Int, type: IssueType, startMs: S.Finite, endMs: S.Finite,
    preview: S.String, description: S.String }))) })
const Outcome = S.mutable(S.Array(S.Struct({ path: S.String, message: S.String })))
export const Sha256 = S.String.check(S.isPattern(/^[0-9a-f]{64}$/))
export const OcrFrame = S.Struct({
  index: S.Int.check(S.isGreaterThanOrEqualTo(0)), startMs: S.Int.check(S.isGreaterThanOrEqualTo(0)), endMs: S.Int.check(S.isGreaterThan(0)),
  text: S.String, confidence: S.Finite.check(S.isBetween({ minimum: 0, maximum: 1 })), engine: Engine, sourceHash: Sha256, imageHash: Sha256,
  imagePath: S.NonEmptyString,
})
export const JobResult = S.Union([
  S.Struct({ kind: S.Literal('skipped'), message: S.String }),
  S.Struct({ kind: S.Literals(['extract', 'extract_batch']), artifacts: S.mutable(S.Array(Artifact)), scanned: S.Int,
    failures: Outcome, skipped: Outcome }),
  S.Struct({ kind: S.Literal('embed'), output: S.String, streamsAdded: S.Int }),
  S.Struct({ kind: S.Literal('convert'), artifact: Artifact, sourceFormat: Format, durationMs: S.Finite }),
  S.Struct({ kind: S.Literal('sync'), artifact: Artifact, offsetMs: S.Finite, speedFactor: S.Finite,
    startMs: S.Finite, endMs: S.Finite, videoDuration: S.optional(S.Finite) }),
  S.Struct({ kind: S.Literal('sdh_cleanup'), artifact: Artifact, original: S.Int, changed: S.Int, removed: S.Int, markers: S.Int }),
  S.Struct({ kind: S.Literal('quality_check'), report: QualityReport }),
  S.Struct({ kind: S.Literal('ocr'), artifact: Artifact, frames: S.mutable(S.Array(OcrFrame)), score: S.Finite,
    lowConfidence: S.Int, empty: S.Int, preprocessing: Preprocessing, preprocessingVersion: S.Int }),
])
export type JobResult = typeof JobResult.Type
export type Artifact = typeof Artifact.Type
export type OcrFrame = typeof OcrFrame.Type
export type QualityReport = typeof QualityReport.Type
export type QualityIssue = QualityReport['issues'][number]
export interface OcrCapability {
  engine: Engine
  label: string
  languages: string[]
  available: boolean
  reason: string | null
  accelerated: boolean
}
export interface Job {
  id: string
  kind: Workflow
  input: string
  output?: string
  status: 'pending' | 'running' | 'completed' | 'failed' | 'cancelled'
  progress: number
  phase: string
  createdAt: string
  startedAt?: string
  completedAt?: string
  attempt: number
  error?: string
  resumable: boolean
  parentId?: string
  result?: JobResult
  previousResult?: unknown
}

export interface RecentArtifact extends Artifact {
  jobId: string
  completedAt?: string
  exists: boolean
  quality?: QualityReport
  qualityJobId?: string
}
export interface Diagnostic {
  at: string
  level: 'info' | 'warning' | 'error'
  message: string
}

export const Picker = S.Struct({
  kind: S.Literals(['file', 'directory', 'save']),
  extensions: S.optional(S.Array(S.String.check(S.isPattern(/^[a-z0-9]+$/i)))),
  suggested: S.optional(path),
})
export type Picker = typeof Picker.Type
export type IpcReply<A> = { ok: true; value: A } | { ok: false; error: string }

export interface DesktopApi {
  settings(): Promise<Settings>
  saveSettings(settings: Settings): Promise<Settings>
  probe(path: string): Promise<Probe>
  submit(request: Request): Promise<string>
  jobs(): Promise<Job[]>
  job(id: string): Promise<Job | undefined>
  cancel(id: string): Promise<void>
  resume(id: string): Promise<string>
  artifacts(): Promise<RecentArtifact[]>
  exportQuality(id: string, path: string): Promise<void>
  capabilities(): Promise<OcrCapability[]>
  diagnostics(): Promise<Diagnostic[]>
  clearDiagnostics(): Promise<void>
  exportDiagnostics(path: string): Promise<void>
  pick(options: Picker): Promise<string | undefined>
  reveal(path: string): Promise<void>
  changed(callback: () => void): () => void
}

export const errorMessage = (error: unknown): string => error instanceof Error ? error.message : String(error)
