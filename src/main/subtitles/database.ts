import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, stat } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { Effect, Result, Schema } from 'effect'
import { failure, io, SubtitleDbError } from '$lib/subtitles/errors'
import { defaultSettings, Format, IssueType, JobResult, ProbeData, QualityReport, Request, Settings, type Artifact, type Job,
  type Probe, type RecentArtifact } from '$lib/subtitles/contracts'

export const JobSpec = Schema.Struct({ request: Request, settings: Settings })
export type JobSpec = typeof JobSpec.Type
const now = () => new Date().toISOString()
const optional = (value: unknown) => typeof value === 'string' ? value : undefined
const record = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const numeric = (value: unknown) => typeof value === 'number' ? value : undefined
const dbIo = <A>(run: () => Promise<A>) => io(run, (cause) => new SubtitleDbError(failure(cause)))
type Row = Record<string, SQLOutputValue>
type Statement = string | { sql: string; args: SQLInputValue[] }
const query = (db: DatabaseSync, statement: Statement) => {
  const { sql, args } = typeof statement === 'string' ? { sql: statement, args: [] } : statement
  return db.prepare(sql).all(...args)
}

function transaction(db: DatabaseSync, run: () => void) {
  db.exec('BEGIN IMMEDIATE')
  try {
    run()
    db.exec('COMMIT')
  } catch (err) {
    // Older Node builds lack isTransaction. Still roll back on a live connection.
    if (db.isTransaction !== false) db.exec('ROLLBACK')
    throw err
  }
}
const decodeJson = <S extends Schema.Constraint & { DecodingServices: never }>(schema: S, value: unknown) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(value).pipe(
    Effect.mapError((cause) => new SubtitleDbError(failure(cause))),
  )
const optionalJson = <S extends Schema.Constraint & { DecodingServices: never }>(schema: S, value: unknown) =>
  decodeJson(schema, value).pipe(Effect.catchTag('SubtitleDbError', () => Effect.succeed(undefined)))
const decodeCheckpoint = (value: unknown) => decodeJson(Schema.Unknown, value).pipe(
  Effect.mapError((cause) => new SubtitleDbError({ cause, message: 'Invalid OCR checkpoint: ' + cause.message })),
)

export function artifactFormat(path: string): Artifact['format'] | undefined {
  const suffix = extname(path).toLowerCase().slice(1)
  if (suffix === 'ssa') return 'ass'
  if (suffix === 'sup') return 'sup'
  if (suffix === 'sub') return 'vob_sub'
  if (Schema.is(Format)(suffix)) return suffix
}

function legacyArtifact(source: string, output: Record<string, unknown>): Artifact | undefined {
  const path = optional(output.outputPath)
  if (!path) return
  const format = artifactFormat(path)
  if (!format) return
  const stream = record(output.streamInfo)
  return { source, path, format, language: optional(stream?.language), streamIndex: numeric(stream?.index),
    cueCount: numeric(output.subtitleCount) ?? numeric(output.cleanedCues) ?? numeric(output.adjustedCount)
      ?? numeric(output.totalFrames),
    confidence: numeric(output.avgConfidence),
    companion: format === 'vob_sub' ? path.slice(0, -3) + 'idx' : undefined }
}

function legacyQuality(output: Record<string, unknown>): JobResult | undefined {
  if (!Array.isArray(output.issues) || !Schema.is(Format)(output.format)) return
  const issues = output.issues.flatMap((value) => {
    const issue = record(value)
    const start = numeric(issue?.startTime)
    const end = numeric(issue?.endTime)
    if (!issue || start === undefined || end === undefined || !Schema.is(IssueType)(issue.issueType)) return []
    return [{ index: issue.index, type: issue.issueType, startMs: start * 1000, endMs: end * 1000,
      preview: issue.textPreview, description: issue.description }]
  })
  const report = { input: output.subtitlePath, format: output.format, score: output.score, cueCount: output.subtitleCount, issues }
  if (issues.length === output.issues.length && Schema.is(QualityReport)(report)) return { kind: 'quality_check', report }
}

const asJob = Effect.fn('ToolkitDb.decodeJob')(function* (row: Row): Effect.fn.Return<Job> {
  const previousResult = yield* optionalJson(Schema.Unknown, row.result_json)
  const body = record(previousResult)
  const spec = yield* optionalJson(JobSpec, row.params_json)
  const current = spec !== undefined
  const kind = (spec ? spec.request.kind : Array.isArray(body?.outputs) && row.job_type === 'extract'
    ? 'extract_batch' : row.job_type) as Job['kind']
  const decoded = current && (body?.kind === kind || body?.kind === 'skipped') ? yield* optionalJson(JobResult, row.result_json) : undefined
  const result = decoded ?? (body && !current && kind === 'quality_check' ? legacyQuality(body) : undefined)
  return {
    id: String(row.id), kind, input: String(row.input_path), output: optional(row.output_path),
    status: row.status as Job['status'], progress: Number(row.progress), phase: optional(row.phase) || String(row.status),
    createdAt: String(row.created_at), startedAt: optional(row.started_at), completedAt: optional(row.completed_at),
    attempt: Number(row.attempt), parentId: optional(row.parent_job_id), error: optional(row.error)
      ?? (current && row.status === 'completed' && !result ? 'The saved job result is missing or invalid.' : undefined),
    resumable: current && kind === 'ocr' && (row.status === 'failed' || row.status === 'cancelled') && row.state_json !== null,
    result,
    previousResult: current ? undefined : previousResult,
  }
})

export function resultArtifacts(job: Job): Artifact[] {
  const result = job.result
  if (result) {
    if ('artifacts' in result) return result.artifacts
    if ('artifact' in result) return [result.artifact]
    return []
  }
  if (job.kind === 'embed' || job.kind === 'quality_check') return []
  const old = record(job.previousResult)
  const entries = Array.isArray(old?.outputs) ? old.outputs : [old]
  return entries.flatMap((entry) => {
    const row = record(entry)
    const artifact = row && legacyArtifact(optional(row.sourcePath) ?? job.input, row)
    return artifact ? [artifact] : []
  })
}

export class Database {
  private constructor(private readonly client: DatabaseSync) {}

  static open = Effect.fn('ToolkitDb.open')(function* (path: string, migrationDir: string) {
    yield* dbIo(() => mkdir(dirname(path), { recursive: true }))
    const client = yield* Effect.acquireRelease(Effect.try({
      try: () => new DatabaseSync(path),
      catch: (cause) => new SubtitleDbError(failure(cause)),
    }), (client) => Effect.sync(() => client.close()))
    yield* dbIo(async () => {
      client.exec('PRAGMA busy_timeout = 5000')
      const check = query(client, 'PRAGMA quick_check(1)')[0]?.quick_check
      if (check !== 'ok') throw new Error('SQLite integrity check failed: ' + String(check))
      client.exec('PRAGMA journal_mode = WAL')
      client.exec('CREATE TABLE IF NOT EXISTS electron_migrations (version INTEGER PRIMARY KEY)')
      const legacy = query(client, "SELECT 1 FROM sqlite_master WHERE name='_sqlx_migrations'").length > 0
      const applied = new Set(query(client, 'SELECT version FROM electron_migrations').map((row) => Number(row.version)))
      if (legacy) {
        for (const row of query(client, 'SELECT version FROM _sqlx_migrations WHERE success=1')) applied.add(Number(row.version))
      }
      for (const file of (await readdir(migrationDir)).filter((file) => /^\d+_.+\.sql$/.test(file)).sort()) {
        const version = Number(file.split('_', 1)[0])
        if (applied.has(version)) continue
        const migration = await readFile(join(migrationDir, file), 'utf8')
        transaction(client, () => {
          client.exec(migration)
          client.prepare('INSERT INTO electron_migrations VALUES (?)').run(version)
        })
      }
    })
    return new Database(client)
  })

  private execute(statement: Statement) {
    return dbIo(async () => ({ rows: query(this.client, statement) }))
  }

  private batch(statements: Statement[]) {
    return dbIo(async () => transaction(this.client, () => {
      for (const statement of statements) query(this.client, statement)
    }))
  }

  settings = Effect.fn('ToolkitDb.settings')(function* (this: Database) {
    const { rows: [row] } = yield* this.execute("SELECT value FROM settings WHERE key='app_settings'")
    return row ? yield* decodeJson(Settings, row.value) : defaultSettings
  })

  saveSettings = Effect.fn('ToolkitDb.saveSettings')(function* (this: Database, settings: Settings) {
    yield* this.execute({
      sql: "INSERT INTO settings(key,value,updated_at) VALUES ('app_settings',?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at",
      args: [JSON.stringify(settings), now()],
    })
    return settings
  })

  getProbe = Effect.fn('ToolkitDb.getProbe')(function* (this: Database, key: string) {
    const rows = (yield* this.execute({
      sql: 'UPDATE video_cache SET access_count=access_count+1,last_accessed=? WHERE cache_key=? RETURNING subtitle_streams_json',
      args: [now(), key],
    })).rows
    return yield* optionalJson(ProbeData, rows[0]?.subtitle_streams_json)
  })

  cacheProbe = Effect.fn('ToolkitDb.cacheProbe')(function* (this: Database, key: string, path: string, value: Omit<Probe, 'cached'>) {
    yield* this.batch([
      { sql: 'DELETE FROM video_cache WHERE path=? AND cache_key<>?', args: [path, key] },
      { sql: 'INSERT OR REPLACE INTO video_cache VALUES (?,?,?,?,?,?,?)',
        args: [key, path, value.duration ?? null, JSON.stringify(value), now(), now(), 1] },
      'DELETE FROM video_cache WHERE cache_key IN (SELECT cache_key FROM video_cache ORDER BY last_accessed DESC LIMIT -1 OFFSET 1000)',
    ])
  })

  enqueue = Effect.fn('ToolkitDb.enqueue')(function* (this: Database, spec: JobSpec, checkpoint?: unknown, parentId?: string) {
    const id = randomUUID()
    const at = now()
    const output = 'outputPath' in spec.request ? spec.request.outputPath : undefined
    yield* this.execute({
      sql: 'INSERT INTO jobs(id,job_type,input_path,output_path,params_json,state_json,created_at,queued_at,updated_at,parent_job_id,phase) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      args: [id, spec.request.kind === 'extract_batch' ? 'extract' : spec.request.kind, spec.request.input,
        output ?? null, JSON.stringify(spec), checkpoint === undefined ? null : JSON.stringify(checkpoint), at, at, at, parentId ?? null, 'Queued'],
    })
    return id
  })

  recover = Effect.fn('ToolkitDb.recover')(function* (this: Database) {
    const at = now()
    yield* this.execute({
      sql: "UPDATE jobs SET status='failed',completed_at=?,updated_at=?,heartbeat_at=NULL,error='Application closed before the job finished',phase='Interrupted' WHERE status='running'",
      args: [at, at],
    })
    // Historic pending jobs retain their rows. Their old runner parameters need a fresh submission.
    const pending = (yield* this.execute("SELECT id,params_json FROM jobs WHERE status='pending'")).rows
    const legacy = yield* Effect.filter(pending, (row) => optionalJson(JobSpec, row.params_json).pipe(Effect.map((spec) => spec === undefined)))
    if (legacy.length) yield* this.batch(legacy.map((row) => ({
      sql: "UPDATE jobs SET status='cancelled',completed_at=?,updated_at=?,cancel_requested=1,phase='Submit again with this version' WHERE id=? AND status='pending'",
      args: [at, at, String(row.id)],
    })))
  })

  claim = Effect.fn('ToolkitDb.claim')(function* (this: Database) {
    for (;;) {
      const at = now()
      const runId = randomUUID()
      const row = (yield* this.execute({
        sql: "UPDATE jobs SET status='running',phase='Starting',started_at=?,heartbeat_at=?,updated_at=?,attempt=attempt+1,run_id=? WHERE id=(SELECT id FROM jobs WHERE status='pending' ORDER BY queued_at,rowid LIMIT 1) RETURNING id,params_json,state_json",
        args: [at, at, at, runId],
      })).rows[0]
      if (!row) return
      const id = String(row.id)
      const decoded = yield* Effect.result(Effect.all({
        spec: decodeJson(JobSpec, row.params_json),
        checkpoint: row.state_json === null ? Effect.succeed(undefined) : decodeCheckpoint(row.state_json),
      }))
      if (Result.isSuccess(decoded)) return { id, runId, ...decoded.success }
      yield* this.fail(id, runId, decoded.failure.message)
    }
  })

  progress = Effect.fn('ToolkitDb.progress')(function* (this: Database, id: string, runId: string, phase: string, percent: number, checkpoint?: unknown) {
    const at = now()
    const bounded = Number.isFinite(percent) ? Math.min(99, Math.max(0, percent)) : 0
    yield* this.execute({
      sql: "UPDATE jobs SET progress=max(progress,?),phase=?,updated_at=?,heartbeat_at=?,state_json=COALESCE(?,state_json) WHERE id=? AND run_id=? AND status='running'",
      args: [bounded, phase, at, at, checkpoint ? JSON.stringify(checkpoint) : null, id, runId],
    })
  })

  complete = Effect.fn('ToolkitDb.complete')(function* (this: Database, id: string, runId: string, value: JobResult) {
    const result = yield* Schema.decodeUnknownEffect(JobResult)(value).pipe(
      Effect.mapError((cause) => new SubtitleDbError(failure(cause))),
    )
    const at = now()
    const path = 'output' in result ? result.output : 'artifact' in result ? result.artifact.path
      : 'artifacts' in result ? result.artifacts[0]?.path : undefined
    yield* this.execute({
      sql: "UPDATE jobs SET status='completed',phase='Complete',progress=100,completed_at=?,updated_at=?,heartbeat_at=NULL,state_json=NULL,result_json=?,output_path=? WHERE id=? AND run_id=? AND status='running'",
      args: [at, at, JSON.stringify(result), path ?? null, id, runId],
    })
  })

  fail = Effect.fn('ToolkitDb.fail')(function* (this: Database, id: string, runId: string, message: string) {
    const at = now()
    yield* this.execute({
      sql: "UPDATE jobs SET status='failed',phase='Failed',completed_at=?,updated_at=?,heartbeat_at=NULL,error=? WHERE id=? AND run_id=? AND status='running'",
      args: [at, at, message.trim() || 'Unknown job failure', id, runId],
    })
  })

  cancel = Effect.fn('ToolkitDb.cancel')(function* (this: Database, id: string, runId?: string, phase = 'Cancelled') {
    const at = now()
    yield* this.execute({
      sql: "UPDATE jobs SET status='cancelled',phase=?,completed_at=?,updated_at=?,heartbeat_at=NULL,cancel_requested=1 WHERE id=? AND ((? IS NULL AND status='pending') OR (run_id=? AND status='running'))",
      args: [phase, at, at, id, runId ?? null, runId ?? null],
    })
  })

  resume = Effect.fn('ToolkitDb.resume')(function* (this: Database, id: string) {
    const row = (yield* this.execute({
      sql: "SELECT params_json,state_json FROM jobs WHERE id=? AND job_type='ocr' AND status IN ('failed','cancelled') AND state_json IS NOT NULL",
      args: [id],
    })).rows[0]
    if (!row) return yield* new SubtitleDbError({ message: 'This job has no OCR checkpoint to resume' })
    return yield* this.enqueue(yield* decodeJson(JobSpec, row.params_json), yield* decodeCheckpoint(row.state_json), id)
  })

  job = Effect.fn('ToolkitDb.job')(function* (this: Database, id: string) {
    const row = (yield* this.execute({ sql: 'SELECT * FROM jobs WHERE id=?', args: [id] })).rows[0]
    return row ? yield* asJob(row) : undefined
  })

  jobs = Effect.fn('ToolkitDb.jobs')(function* (this: Database) {
    const rows = (yield* this.execute("SELECT * FROM jobs ORDER BY status IN ('pending','running') DESC, created_at DESC,rowid DESC LIMIT 250")).rows
    return yield* Effect.forEach(rows, asJob)
  })

  artifacts = Effect.fn('ToolkitDb.artifacts')(function* (this: Database): Effect.fn.Return<RecentArtifact[], SubtitleDbError> {
    const rows = (yield* this.execute("SELECT * FROM jobs WHERE status='completed' AND result_json IS NOT NULL ORDER BY completed_at DESC,rowid DESC LIMIT 250")).rows
    const jobs = yield* Effect.forEach(rows, asJob)
    const quality = new Map<string, { report: QualityReport; jobId: string }>()
    const artifacts = new Map<string, Omit<RecentArtifact, 'exists'>>()
    for (const job of jobs) {
      if (job.result?.kind === 'quality_check' && !quality.has(job.result.report.input)) {
        quality.set(job.result.report.input, { report: job.result.report, jobId: job.id })
      }
      for (const artifact of resultArtifacts(job)) {
        const scan = quality.get(artifact.path)
        if (!artifacts.has(artifact.path)) artifacts.set(artifact.path, {
          ...artifact, jobId: job.id, completedAt: job.completedAt, quality: scan?.report, qualityJobId: scan?.jobId,
        })
      }
    }
    const exists = (path: string) => stat(path).then((entry) => entry.isFile(), () => false)
    return yield* dbIo(() => Promise.all([...artifacts.values()].slice(0, 250).map(async (artifact) => ({
      ...artifact, exists: await exists(artifact.path) && (!artifact.companion || await exists(artifact.companion)),
    }))))
  })
}
