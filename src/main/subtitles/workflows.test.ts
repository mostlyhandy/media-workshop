import { execFileSync, spawnSync } from 'node:child_process'
import { chmod, link, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import { createClient } from '@libsql/client/sqlite3'
import { Effect, Layer, ManagedRuntime } from 'effect'
import { pathToFileURL } from 'node:url'
import { defaultSettings, type Job, type OcrCapability, type Request, type Settings } from '$lib/subtitles/contracts'
import { Database } from './database'
import type { Inference } from './ocr'
import { failure, OcrWorkerError } from '$lib/subtitles/errors'
import { inPath, python } from './process'
import { appLive, JobScheduler, PythonOcrWorker, SettingsStore, ToolkitDb } from './toolkit'
import type { Runtime } from './process'

const resources = process.cwd()
const runtime = { packaged: false, resources }
const ffmpeg = await inPath(process.env.NVC_FFMPEG_BIN ?? 'ffmpeg').catch(() => undefined)
const spumux = await inPath('spumux').catch(() => undefined)
const ffprobe = await inPath(process.env.NVC_FFPROBE_BIN ?? 'ffprobe').catch(() => undefined)
const spuunmux = await inPath(process.env.NVC_SPUUNMUX_BIN ?? 'spuunmux').catch(() => undefined)
const attrs = process.platform === 'linux' && await inPath('setfattr').catch(() => undefined) && await inPath('getfattr').catch(() => undefined)
const workerPython = await python(runtime, join(resources, 'ml-workers')).catch(() => undefined)
const hasWorker = workerPython && spawnSync(workerPython, ['-c', 'import pytesseract, numpy, PIL']).status === 0
let scratch: string
let toolkit: Awaited<ReturnType<typeof openToolkit>> | undefined
async function openToolkit(root: string, runtime: Runtime, changed?: () => void, mock?: {
  capabilities(): Promise<OcrCapability[]>
  infer(imagePath: string): Promise<{ text: string; confidence: number }>
}) {
  const inference: Inference | undefined = mock && {
    capabilities: () => Effect.tryPromise({
      try: () => mock.capabilities(), catch: (cause) => new OcrWorkerError(failure(cause)),
    }),
    infer: (path) => Effect.tryPromise({
      try: () => mock.infer(path), catch: (cause) => new OcrWorkerError(failure(cause)),
    }),
  }
  const testRuntime = ManagedRuntime.make(appLive(root, runtime, changed, inference && Layer.succeed(PythonOcrWorker, inference)))
  await testRuntime.runPromise(Effect.asVoid(JobScheduler))
  const scheduler = <A, E>(run: (value: typeof JobScheduler.Service) => Effect.Effect<A, E>) =>
    testRuntime.runPromise(Effect.flatMap(JobScheduler, run))
  return {
    submit: (request: Request) => scheduler((toolkit) => toolkit.submit(request)),
    saveSettings: (settings: Settings) => scheduler((toolkit) => toolkit.saveSettings(settings)),
    settings: () => testRuntime.runPromise(Effect.flatMap(SettingsStore, (store) => store.read())),
    probe: (file: string) => scheduler((toolkit) => toolkit.probe(file)),
    cancel: (id: string) => scheduler((toolkit) => toolkit.cancel(id)),
    resume: (id: string) => scheduler((toolkit) => toolkit.resume(id)),
    exportQuality: (id: string, path: string) => scheduler((toolkit) => toolkit.exportQuality(id, path)),
    database: {
      job: (id: string) => testRuntime.runPromise(Effect.flatMap(ToolkitDb, (db) => db.job(id))),
      artifacts: () => testRuntime.runPromise(Effect.flatMap(ToolkitDb, (db) => db.artifacts())),
    },
    close: () => testRuntime.dispose(),
  }
}

const movieOf = (subtitle: string, movie: string, codec = 'srt', language = 'eng') => {
  execFileSync(ffmpeg!, ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=s=48x48:r=3:d=2',
    '-i', subtitle, '-map', '0:v', '-map', '1:s', '-c:v', 'ffv1', '-c:s', codec,
    '-metadata:s:s:0', 'language=' + language, '-metadata:s:s:0', 'title=Original', '-disposition:s:0', 'forced', movie])
}
const sample = '1\n00:00:00,200 --> 00:00:01,800\n[DOOR SLAMS] Hello.\n\n'
const service = () => {
  if (!toolkit) throw new Error('Test did not open the toolkit')
  return toolkit
}
async function waitJob(id: string): Promise<Job> {
  for (let attempt = 0; attempt < 600; attempt++) {
    const job = await service().database.job(id)
    if (job && !['pending', 'running'].includes(job.status)) return job
    await delay(25)
  }
  throw new Error('Job timeout: ' + id)
}
const run = async (request: Request) => waitJob(await service().submit(request))
const completed = async (request: Request) => {
  const job = await run(request)
  expect(job.status, job.error).toBe('completed')
  return job
}

beforeEach(async () => { scratch = await realpath(await mkdtemp(join(tmpdir(), 'subtitle-tests-'))) })
afterEach(async () => {
  try { await toolkit?.close() } finally {
    toolkit = undefined
    await rm(scratch, { recursive: true, force: true })
  }
})

describe('file-backed SQLite', () => {
  it('rejects an unreadable OCR checkpoint and continues with the next queued job', async () => {
    const input = join(scratch, 'sample.srt')
    const path = join(scratch, 'nvc_subtitle_toolkit.db')
    await writeFile(input, sample)
    const [damaged, next] = await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const db = yield* Database.open(path, 'migrations')
      const damaged = yield* db.enqueue({ request: { kind: 'ocr', input, language: 'eng', preprocessing: 'none' }, settings: defaultSettings })
      const next = yield* db.enqueue({ request: { kind: 'quality_check', input }, settings: defaultSettings })
      return [damaged, next] as const
    })))
    const raw = createClient({ url: pathToFileURL(path).href })
    try {
      await raw.execute({ sql: "UPDATE jobs SET state_json='{' WHERE id=?", args: [damaged] })
    } finally { raw.close() }
    toolkit = await openToolkit(scratch, runtime)
    expect(await waitJob(damaged)).toMatchObject({ status: 'failed', error: expect.stringMatching(/checkpoint/i) })
    expect((await waitJob(next)).status).toBe('completed')
    await expect(toolkit.resume(damaged)).rejects.toThrow(/checkpoint/i)
  })

  it('fails a subtitle rewrite with invalid UTF-8 and preserves the destination', async () => {
    const input = join(scratch, 'source.srt')
    const outputPath = join(scratch, 'destination.srt')
    await writeFile(input, Buffer.concat([Buffer.from(sample.trimEnd()), Buffer.from([0xe9])]))
    await writeFile(outputPath, 'existing subtitle')
    toolkit = await openToolkit(join(scratch, 'profile'), runtime)
    const job = await run({ kind: 'sync', input, outputPath, conflict: 'move_to_subfolder',
      adjustment: { mode: 'manual', offsetMs: 200, speedFactor: 1 } })
    expect(job.status).toBe('failed')
    expect(await readFile(outputPath, 'utf8')).toBe('existing subtitle')
  })

  it('leaves an existing file untouched and never claims it as an output when skipping', async () => {
    const input = join(scratch, 'movie.srt')
    const outputPath = join(scratch, 'movie.vtt')
    await writeFile(input, sample)
    await writeFile(outputPath, 'earlier work')
    toolkit = await openToolkit(join(scratch, 'profile'), runtime)
    const skipped = await completed({ kind: 'convert', input, format: 'vtt', conflict: 'skip' })
    expect(skipped.result?.kind).toBe('skipped')
    expect(await toolkit.database.artifacts()).toEqual([])
    expect(await readFile(outputPath, 'utf8')).toBe('earlier work')
  })

  it('records typed workflow results, artifact links, settings, and an interrupted job', async () => {
    const input = join(scratch, 'first.srt')
    const output = join(scratch, 'first.vtt')
    await writeFile(input, sample)
    const data = join(scratch, 'profile')
    toolkit = await openToolkit(data, runtime)
    await toolkit.saveSettings({ ...defaultSettings, appearance: { ...defaultSettings.appearance, themeMode: 'light' } })
    const conversion = await completed({ kind: 'convert', input, outputPath: output, format: 'vtt' })
    expect(await readFile(output, 'utf8')).toMatch(/^WEBVTT\n\n/)
    const quality = await completed({ kind: 'quality_check', input: output })
    const report = join(scratch, 'quality.json')
    await toolkit.exportQuality(quality.id, report)
    expect(JSON.parse(await readFile(report, 'utf8'))).toMatchObject({ input: output, cueCount: 1 })
    await writeFile(report, 'previous report')
    await expect(toolkit.exportQuality(quality.id, report)).rejects.toThrow(/already exists/)
    expect(await readFile(report, 'utf8')).toBe('previous report')
    await toolkit.close()
    toolkit = undefined
    const interrupted = await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const db = yield* Database.open(join(data, 'nvc_subtitle_toolkit.db'), join(resources, 'migrations'))
      const id = yield* db.enqueue({ request: { kind: 'quality_check', input }, settings: defaultSettings })
      yield* db.claim()
      return id
    })))
    toolkit = await openToolkit(data, runtime)
    expect(await toolkit.settings()).toMatchObject({ appearance: { themeMode: 'light' } })
    expect(await toolkit.database.job(conversion.id)).toMatchObject({ result: { kind: 'convert', artifact: { path: output } } })
    expect(await toolkit.database.job(interrupted)).toMatchObject({ status: 'failed', phase: 'Interrupted' })
    expect(await toolkit.database.artifacts()).toEqual([expect.objectContaining({ path: output, exists: true, quality: expect.objectContaining({ input: output }) })])
    await rename(output, output + '.old')
    expect(await toolkit.database.artifacts()).toEqual([expect.objectContaining({ path: output, exists: false })])
    const replacement = await completed({ kind: 'convert', input, outputPath: output, format: 'vtt' })
    expect((await toolkit.database.artifacts())[0]).toMatchObject({ jobId: replacement.id, quality: undefined })
  })

  it('preserves defaultOutputDir verbatim when saving settings with spaces in directory names', async () => {
    const dirWithSpace = join(scratch, 'Exports ')
    toolkit = await openToolkit(join(scratch, 'profile'), runtime)
    const prepared: Settings = {
      ...defaultSettings,
      fileHandling: {
        ...defaultSettings.fileHandling,
        defaultOutputDir: dirWithSpace,
        subfolderName: 'conflicts',
      },
    }
    expect(await toolkit.saveSettings(prepared)).toMatchObject({
      fileHandling: { defaultOutputDir: dirWithSpace, subfolderName: 'conflicts' },
    })
  })

  it('rolls back both schema and version on a failed migration and permits a clean retry', async () => {
    const path = join(scratch, 'rollback.db')
    const file = join(scratch, '1_test.sql')
    const open = () => Effect.runPromise(Effect.scoped(Database.open(path, scratch)))
    await writeFile(file, 'CREATE TABLE probe(id INTEGER); INSERT INTO missing VALUES (1);')
    await expect(open()).rejects.toThrow(/missing/)
    await writeFile(file, 'CREATE TABLE probe(id INTEGER);')
    await open()
    const raw = createClient({ url: pathToFileURL(path).href })
    try {
      expect((await raw.execute('SELECT version FROM electron_migrations')).rows.map(row => row.version)).toEqual([1])
      expect((await raw.execute('SELECT * FROM probe')).rows).toHaveLength(0)
    } finally { raw.close() }
  })

  it('recognizes an existing migration ledger and preserves earlier job records', async () => {
    const path = join(scratch, 'nvc_subtitle_toolkit.db')
    const raw = createClient({ url: pathToFileURL(path).href })
    try {
      await raw.execute('CREATE TABLE _sqlx_migrations (version INTEGER PRIMARY KEY, success INTEGER NOT NULL)')
      const versions = ['20250117000001_initial_schema', '20260630000001_job_runner_fields', '20260713000001_remove_duplicate_history',
        '20260713000002_remove_duplicate_subtitles', '20260713000003_reconcile_jobs_and_settings', '20260713000004_remove_settings_description']
      for (const version of versions) {
        await raw.executeMultiple(await readFile(join(resources, 'migrations', version + '.sql'), 'utf8'))
        await raw.execute('INSERT INTO _sqlx_migrations VALUES (' + version.split('_')[0] + ',1)')
      }
      const at = new Date().toISOString()
      const result = JSON.stringify({ outputPath: join(scratch, 'older.vtt'), targetFormat: 'vtt', subtitleCount: 1 })
      await raw.execute({
        sql: "INSERT INTO jobs(id,job_type,status,input_path,params_json,progress,created_at,started_at,completed_at,queued_at,updated_at,attempt,run_id,result_json) VALUES ('existing','convert','completed','old.srt','{}',100,?,?,?,?,?,1,'prior-run',?)",
        args: [at, at, at, at, at, result],
      })
    } finally { raw.close() }
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const migrated = yield* Database.open(path, join(resources, 'migrations'))
      expect(yield* migrated.job('existing')).toMatchObject({ status: 'completed', previousResult: { targetFormat: 'vtt' } })
      expect(yield* migrated.artifacts()).toEqual([expect.objectContaining({ format: 'vtt', exists: false })])
    })))
  })
})

describe.skipIf(!ffmpeg)('real FFmpeg jobs', () => {
  it('caches FFprobe on disk and invalidates it after same-path replacement', async () => {
    const srt = join(scratch, 'source.srt')
    const movie = join(scratch, 'sample.mkv')
    const data = join(scratch, 'profile')
    await writeFile(srt, sample)
    movieOf(srt, movie)
    toolkit = await openToolkit(data, runtime)
    expect(await toolkit.probe(movie)).toMatchObject({ cached: false, streams: [{ title: 'Original', language: 'eng', forced: true }] })
    expect((await toolkit.probe(movie)).cached).toBe(true)
    await toolkit.close()
    toolkit = await openToolkit(data, runtime)
    expect((await toolkit.probe(movie)).cached).toBe(true)
    const db = createClient({ url: pathToFileURL(join(data, 'nvc_subtitle_toolkit.db')).href })
    try { await db.execute({ sql: 'UPDATE video_cache SET subtitle_streams_json=?', args: ['{"streams":[]}'] }) }
    finally { db.close() }
    expect(await toolkit.probe(movie)).toMatchObject({ cached: false, streams: [{ title: 'Original' }] })
    movieOf(srt, movie)
    expect((await toolkit.probe(movie)).cached).toBe(false)
  })

  it('keeps original tracks, sets both new flags, applies umask and preserves overwritten mode and xattrs', async () => {
    const srt = join(scratch, `source ["it's $5"].srt`)
    const movie = join(scratch, `sample ["it's $5"].mkv`)
    const output = join(scratch, `embedded ["it's $5"].mkv`)
    await writeFile(srt, sample)
    movieOf(srt, movie)
    const videoBefore = await readFile(movie)
    const doEmbed = (conflict: 'ask' | 'move_to_subfolder') => completed({ kind: 'embed', input: movie, outputPath: output, conflict,
      subtitles: [{ path: srt, language: 'spa', title: 'New track', forced: true, default: true }] })
    toolkit = await openToolkit(join(scratch, 'profile'), runtime)
    const previous = process.umask(0o027)
    try { await doEmbed('ask') } finally { process.umask(previous) }
    expect((await stat(output)).mode & 0o777).toBe(0o640)
    const probe = await toolkit.probe(output)
    expect(probe.streams).toMatchObject([
      { language: 'eng', title: 'Original', forced: true, default: false },
      { language: 'spa', title: 'New track', forced: true, default: true },
    ])
    await chmod(output, 0o604)
    if (attrs) execFileSync('setfattr', ['-n', 'user.test', '-v', '0x61626300ff', output])
    await doEmbed('move_to_subfolder')
    expect((await stat(output)).mode & 0o777).toBe(0o604)
    if (attrs) expect(execFileSync('getfattr', ['-n', 'user.test', '--only-values', '--absolute-names', output]))
      .toEqual(Buffer.from('61626300ff', 'hex'))
    expect(await readFile(movie)).toEqual(videoBefore)
    const alias = join(scratch, 'hardlink.mkv')
    await link(movie, alias)
    const rejected = await run({ kind: 'embed', input: movie, outputPath: alias, conflict: 'move_to_subfolder',
      subtitles: [{ path: srt, forced: false, default: false }] })
    expect(rejected.error).toContain('hard link')
    expect(await readFile(alias)).toEqual(videoBefore)
    const changed = await run({ kind: 'embed', input: movie, outputPath: output, conflict: 'move_to_subfolder',
      subtitles: [{ path: join(scratch, 'no-subtitle.srt'), forced: false, default: false }] })
    expect(changed.status).toBe('failed')
    expect((await toolkit.probe(output)).streams).toHaveLength(2)
  })

  it('extracts selected text and PGS tracks from real video and batch directories', async () => {
    const inputDir = join(scratch, 'input')
    const outputDir = join(scratch, 'outputs')
    const subtitle = join(scratch, 'source.srt')
    const sup = join(scratch, 'source.sup')
    const movie = join(inputDir, 'text.mkv')
    const pgsMovie = join(inputDir, 'nested', 'pgs.mkv')
    await mkdir(dirname(pgsMovie), { recursive: true })
    await writeFile(subtitle, sample)
    await writeFile(sup, Buffer.from((await readFile('src/main/subtitles/fixtures/pgs_two_cues.sup.hex', 'utf8')).trim(), 'hex'))
    movieOf(subtitle, movie)
    movieOf(sup, pgsMovie, 'copy')
    toolkit = await openToolkit(join(scratch, 'profile'), runtime)
    const options = { outputDir, format: 'vtt', languages: ['eng'], codecs: [], forcedOnly: true } as const
    const single = await completed({ ...options, kind: 'extract', input: movie, streamIndex: 1 })
    expect(single.result).toMatchObject({ artifacts: [{ format: 'vtt', streamIndex: 1 }] })
    const batch = await completed({ ...options, kind: 'extract_batch', input: inputDir, maxConcurrent: 2,
      recursive: true, conflict: 'skip' })
    expect(batch.result).toMatchObject({ kind: 'extract_batch', scanned: 2, skipped: [{ path: movie }],
      artifacts: [{ format: 'sup', path: join(outputDir, 'nested', 'pgs.1.sup') }] })
    expect((await readFile(join(outputDir, 'nested', 'pgs.1.sup'))).subarray(0, 2).toString()).toBe('PG')
  })

  it('does not partially extract a multi-track batch file when its naming template collides', async () => {
    const inputDir = join(scratch, 'input')
    const outputDir = join(scratch, 'outputs')
    const sub1 = join(scratch, 'first.srt')
    const sub2 = join(scratch, 'second.srt')
    const movie = join(inputDir, 'two-tracks.mkv')
    await mkdir(inputDir, { recursive: true })
    await writeFile(sub1, sample)
    await writeFile(sub2, sample.replace('Hello.', 'Second.'))
    execFileSync(ffmpeg!, ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=s=48x48:r=3:d=2',
      '-i', sub1, '-i', sub2, '-map', '0:v', '-map', '1:s', '-map', '2:s', '-c:v', 'ffv1', '-c:s', 'srt', movie])
    toolkit = await openToolkit(join(scratch, 'profile'), runtime)
    const batch = await completed({
      kind: 'extract_batch', input: inputDir, outputDir, format: 'srt', namingTemplate: '{basename}.{format}',
      languages: [], codecs: [], forcedOnly: false, recursive: false, maxConcurrent: 1,
    })
    expect(batch.result).toMatchObject({ kind: 'extract_batch', artifacts: [], failures: [{ path: movie }] })
    expect(await readdir(outputDir)).toEqual([])
  })

  it.each([
    ['English', 'english'],
    ['Straße', 'STRASSE'],
  ])('rejects case-colliding batch outputs across tracks with %s and %s titles', async (firstTitle, secondTitle) => {
    const inputDir = join(scratch, 'input')
    const outputDir = join(scratch, 'outputs')
    const sub1 = join(scratch, 'first.srt')
    const sub2 = join(scratch, 'second.srt')
    const movie = join(inputDir, 'case-tracks.mkv')
    await mkdir(inputDir, { recursive: true })
    await writeFile(sub1, sample)
    await writeFile(sub2, sample.replace('Hello.', 'Second.'))
    execFileSync(ffmpeg!, ['-nostdin', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=s=48x48:r=3:d=2',
      '-i', sub1, '-i', sub2, '-map', '0:v', '-map', '1:s', '-map', '2:s', '-c:v', 'ffv1', '-c:s', 'srt',
      '-metadata:s:s:0', 'title=' + firstTitle, '-metadata:s:s:1', 'title=' + secondTitle, movie])
    toolkit = await openToolkit(join(scratch, 'profile'), runtime)
    const batch = await completed({
      kind: 'extract_batch', input: inputDir, outputDir, format: 'srt', namingTemplate: '{title}.{format}',
      languages: [], codecs: [], forcedOnly: false, recursive: false, maxConcurrent: 1, conflict: 'move_to_subfolder',
    })
    expect(batch.result).toMatchObject({ kind: 'extract_batch', artifacts: [], failures: [{ path: movie }] })
    expect(await readdir(outputDir)).toEqual([])
  })

  it('does not publish a truncated input or mistake a title for an FFmpeg warning', async () => {
    const subtitle = join(scratch, 'track.srt')
    const movie = join(scratch, 'source.mkv')
    const output = join(scratch, 'output.mkv')
    await writeFile(subtitle, sample)
    movieOf(subtitle, movie)
    toolkit = await openToolkit(join(scratch, 'profile'), runtime)
    const request = { kind: 'embed', input: movie, outputPath: output, conflict: 'move_to_subfolder',
      subtitles: [{ path: subtitle, forced: false, default: false, title: 'File ended prematurely' }] } as const
    await completed(request)
    const destination = await readFile(output)
    const source = await readFile(movie)
    // Leave the first subtitle packet readable so a partial extraction can exit zero.
    await writeFile(movie, source.subarray(0, Math.floor(source.length * 0.8)))
    const failed = await run(request)
    expect(failed.status).toBe('failed')
    expect(await readFile(output)).toEqual(destination)
    const extracted = join(scratch, 'source.1.srt')
    await writeFile(extracted, 'previous extraction')
    const extraction = await run({ kind: 'extract', input: movie, outputDir: scratch, format: 'srt',
      languages: [], codecs: [], forcedOnly: false, conflict: 'move_to_subfolder' })
    expect(extraction.status).toBe('failed')
    expect(await readFile(extracted, 'utf8')).toBe('previous extraction')
    expect((await readdir(scratch)).some((path) => path.startsWith('.subtitle-toolkit-'))).toBe(false)
  })

  it('names published files in cancelled batch history after restart', async () => {
    const movies = join(scratch, 'movies')
    const output = join(scratch, 'outputs')
    const data = join(scratch, 'profile')
    await mkdir(movies)
    const subtitle = join(scratch, 'track.srt')
    const first = join(movies, 'a.mkv')
    const second = join(movies, 'b.mkv')
    await writeFile(subtitle, sample)
    movieOf(subtitle, first)
    await link(first, second)
    const helper = join(scratch, 'paused-ffmpeg')
    await writeFile(helper, ['#!/usr/bin/env python3', 'import os, sys, time',
      'if ' + JSON.stringify(second) + ' in sys.argv: time.sleep(20)',
      'exe = ' + JSON.stringify(ffmpeg), 'os.execv(exe, [exe, *sys.argv[1:]])'].join('\n'), { mode: 0o700 })
    vi.stubEnv('NVC_FFMPEG_BIN', helper)
    try {
      toolkit = await openToolkit(data, runtime)
      const id = await toolkit.submit({ kind: 'extract_batch', input: movies, outputDir: output, format: 'srt',
        languages: [], codecs: [], forcedOnly: false, recursive: false, maxConcurrent: 1 })
      const published = join(output, 'a.1.srt')
      await vi.waitFor(() => stat(published), { timeout: 10_000 })
      await toolkit.cancel(id)
      await toolkit.close()
      toolkit = await openToolkit(data, runtime)
      expect(await toolkit.database.job(id)).toMatchObject({ status: 'cancelled', phase: expect.stringContaining(published) })
      expect(await readdir(output)).toEqual(['a.1.srt'])
    } finally { vi.unstubAllEnvs() }
  })

  it.skipIf(!spumux || !ffprobe || !spuunmux)('indexes and decodes multiple DVD cues spanning several packs', async () => {
    // Repeated text makes a two-colour DVD bitmap spanning several MPEG sectors.
    const lines = [55, 120, 185, 250].map(y =>
      '<text x="36" y="' + y + '" font-size="50" font-family="Arial" font-weight="bold">HELLO WORLD</text>')
    await sharp(Buffer.from('<svg width="500" height="270" xmlns="http://www.w3.org/2000/svg">' +
      '<rect width="500" height="270" fill="white"/>' + lines.join('') + '</svg>'))
      .removeAlpha().threshold(128).png().toFile(join(scratch, 'pattern.png'))
    const frames = [1, 3, 5]
    const xml = frames.map(time => '<spu image="pattern.png" start="00:00:0' + time + '.00" end="00:00:0' + (time + 1) + '.00" />')
    await writeFile(join(scratch, 'mux.xml'), '<subpictures format="NTSC"><stream>' + xml.join('') + '</stream></subpictures>')
    const base = execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=720x480:r=30000/1001:d=7',
      '-target', 'ntsc-dvd', '-f', 'dvd', 'pipe:1'], { maxBuffer: 20_000_000 })
    const dvd = execFileSync(spumux!, ['-m', 'dvd', 'mux.xml'], { cwd: scratch, input: base, stdio: 'pipe', maxBuffer: 20_000_000 })
    const sub = join(scratch, 'multi.sub')
    const idx = join(scratch, 'multi.idx')
    execFileSync(ffmpeg!, ['-v', 'error', '-i', 'pipe:0', '-map', '0:s:0', '-c', 'copy', '-f', 'vob', sub], { input: dvd, stdio: 'pipe' })
    const packets = (file: string) => JSON.parse(execFileSync(ffprobe!, ['-v', 'error', '-f', 'mpeg',
      '-show_entries', 'packet=pos,size,pts_time', '-of', 'json', '-i', file], { encoding: 'utf8' })).packets as
      { pos: string; size: string; pts_time: string }[]
    const source = packets(sub)
    expect(source).toHaveLength(3)
    expect(source.every(row => Number(row.size) > 2048)).toBe(true)
    const header = (await readFile('src/main/subtitles/fixtures/vobsub_one_cue.idx', 'utf8')).split('timestamp:')[0]!
    const rows = frames.map((time, i) => 'timestamp: 00:00:0' + time + ':000, filepos: ' +
      (Math.floor(Number(source[i]!.pos) / 2048) * 2048).toString(16).padStart(9, '0'))
    await writeFile(idx, header + rows.join('\n') + '\n')
    const movie = join(scratch, 'multi.mkv')
    movieOf(idx, movie, 'copy', 'dut')
    const recognize = process.env.REQUIRE_SUBTITLE_OCR === '1'
    toolkit = await openToolkit(join(scratch, 'profile'), runtime, undefined, recognize ? undefined : {
      capabilities: async () => [tesseract], infer: async () => ({ text: 'Bitmap cue', confidence: 1 }),
    })
    await completed({ kind: 'extract', input: movie, format: 'srt', languages: [], codecs: [], forcedOnly: false })
    const pair = join(scratch, 'multi.1.sub')
    const index = await readFile(join(scratch, 'multi.1.idx'), 'utf8')
    expect(index).toContain('id: nl, index: 0')
    expect(index.trim().split('\n').slice(-3)).toEqual(rows)
    expect(packets(pair).map(row => Number(row.pts_time))).toEqual(frames)
    const ocr = await completed({ kind: 'ocr', input: pair, language: 'eng', preprocessing: 'none' })
    expect(ocr.result).toMatchObject({ artifact: { cueCount: 3 }, frames: frames.map(time => ({
      startMs: time * 1000, text: recognize ? expect.stringMatching(/HELLO WORLD/i) : 'Bitmap cue',
    })) })
  })

  it('extracts a real VobSub pair and decodes it into OCR frames', async () => {
    const idx = join(scratch, 'source.idx')
    const sub = join(scratch, 'source.sub')
    const movie = join(scratch, 'dvd.mkv')
    const outputDir = join(scratch, 'extracted')
    await writeFile(idx, await readFile('src/main/subtitles/fixtures/vobsub_one_cue.idx'))
    await writeFile(sub, Buffer.from((await readFile('src/main/subtitles/fixtures/vobsub_one_cue.sub.hex', 'utf8')).trim(), 'hex'))
    movieOf(idx, movie, 'copy')
    const profile = join(scratch, `profile ["it's $7 & tax"]`)
    const alias = join(scratch, 'profile alias')
    await mkdir(profile)
    await symlink(profile, alias, 'dir')
    toolkit = await openToolkit(alias, runtime, undefined, {
      capabilities: async () => [tesseract],
      infer: async () => ({ text: 'Decoded DVD', confidence: 0.96 }),
    })
    const extraction = await completed({ kind: 'extract', input: movie, outputDir, format: 'srt', languages: [], codecs: [], forcedOnly: false })
    const pair = join(outputDir, 'dvd.1.sub')
    expect(extraction.result).toMatchObject({ artifacts: [{ format: 'vob_sub', path: pair, companion: join(outputDir, 'dvd.1.idx') }] })
    expect((await stat(pair)).size).toBeGreaterThan(0)
    const index = await readFile(join(outputDir, 'dvd.1.idx'), 'utf8')
    expect(index).toContain('id: en, index: 0')
    expect(index).toContain('palette: 000000, ffffff,')
    expect(index).toContain('timestamp: 00:00:01:033, filepos: 000000000')
    if (!spuunmux) return
    const ocr = await completed({ kind: 'ocr', input: pair, language: 'eng', preprocessing: 'none' })
    expect(ocr.result).toMatchObject({ artifact: { cueCount: 1 }, frames: [{ text: 'Decoded DVD' }] })
  })
})

const tesseract: OcrCapability = { engine: 'tesseract', label: 'Tesseract', languages: ['eng'], available: true, reason: null, accelerated: false }

it.skipIf(!hasWorker || process.platform === 'win32')('reaps active Python inference on job cancellation and shutdown', async () => {
  const input = join(scratch, 'source.sup')
  const pidFile = join(scratch, 'inference-pids')
  const binary = join(scratch, 'slow-tesseract')
  await writeFile(input, Buffer.from((await readFile('src/main/subtitles/fixtures/pgs_two_cues.sup.hex', 'utf8')).trim(), 'hex'))
  // Exercise the production worker and pytesseract with a helper stuck inside native inference.
  await writeFile(binary, [
    '#!/usr/bin/env python3', 'import os, signal, sys, time',
    'if "--version" in sys.argv: print("tesseract 5.5.0")',
    'elif "--list-langs" in sys.argv: print("List of available languages (1):\\neng")',
    'else:', '    signal.signal(signal.SIGTERM, signal.SIG_IGN)',
    '    with open(' + JSON.stringify(pidFile) + ', "w") as f: print(os.getppid(), os.getpid(), file=f)',
    '    time.sleep(20)',
  ].join('\n'), { mode: 0o700 })
  vi.stubEnv('NVC_PYTHON', workerPython)
  vi.stubEnv('NVC_TESSERACT_BIN', binary)
  try {
    const data = join(scratch, 'profile')
    toolkit = await openToolkit(data, runtime)
    for (const stop of ['cancel', 'close']) {
      const id = await toolkit.submit({ kind: 'ocr', input, language: 'eng', preprocessing: 'none' })
      const pids = await vi.waitFor(async () => {
        const text = await readFile(pidFile, 'utf8')
        expect(text).toMatch(/^\d+ \d+\n$/)
        return text.trim().split(' ').map(Number)
      }, { timeout: 10_000 })
      if (stop === 'cancel') await toolkit.cancel(id)
      else {
        await toolkit.close()
        toolkit = await openToolkit(data, runtime)
      }
      expect((await toolkit.database.job(id))?.status).toBe('cancelled')
      await vi.waitFor(() => {
        for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow(/ESRCH/)
      })
      await rm(pidFile)
      await expect(stat(join(scratch, 'source.ocr.srt'))).rejects.toMatchObject({ code: 'ENOENT' })
    }
  } finally { vi.unstubAllEnvs() }
})

it('resumes a failed OCR checkpoint after restart without re-running accepted cues', async () => {
  const sup = join(scratch, 'source.sup')
  const data = join(scratch, 'profile')
  await writeFile(sup, Buffer.from((await readFile('src/main/subtitles/fixtures/pgs_two_cues.sup.hex', 'utf8')).trim(), 'hex'))
  let calls = 0
  const inference = {
    capabilities: async () => [{ ...tesseract, languages: ['eng'] }],
    infer: async (image: string) => {
      expect((await readFile(image)).subarray(1, 4).toString()).toBe('PNG')
      calls++
      if (calls === 2) throw new Error('Test inference interruption')
      return { text: calls === 1 ? 'First accepted cue' : 'Retried second cue', confidence: 0.9 }
    },
  }
  toolkit = await openToolkit(data, runtime, undefined, inference)
  const failed = await run({ kind: 'ocr', input: sup, language: 'en', preprocessing: 'auto' })
  expect(failed).toMatchObject({ status: 'failed', resumable: true })
  expect(failed.error).toContain('Test inference interruption')
  await toolkit.close()
  toolkit = await openToolkit(data, runtime, undefined, inference)
  const resumed = await waitJob(await toolkit.resume(failed.id))
  expect(resumed.status, resumed.error).toBe('completed')
  expect(resumed.result).toMatchObject({ frames: [{ text: 'First accepted cue' }, { text: 'Retried second cue' }] })
  expect(resumed.parentId).toBe(failed.id)
  expect(calls).toBe(3)
  expect(await readFile(join(scratch, 'source.ocr.srt'), 'utf8')).toContain('00:00:03,000 --> 00:00:05,000\nRetried second cue')
})
