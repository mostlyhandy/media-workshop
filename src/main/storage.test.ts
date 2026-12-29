import assert from 'node:assert/strict';
import { Effect } from 'effect';
import fs from 'node:fs/promises';
import { mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { asset, clip, film } from '$lib/test/compositionFixture';
import { createProject, setFilmThumbnail } from '$lib/project';
import { exportPackage, importPackage } from './packages';
import { readPreviousProjects } from './legacy';
import { atomicJson, deleteProject, publishArtifact, recordArtifacts } from './storage';
import { Jobs } from './jobs';
import { exportCaptions } from './captions';

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'disc-storage-test-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

it('publishes a complete subtitle copy without replacing any other file', async () => {
  const destination = join(root, 'subtitles.srt');
  await Effect.runPromise(exportCaptions(destination, 'srt', 'original'));
  await expect(Effect.runPromise(exportCaptions(destination, 'srt', 'updated'))).rejects.toThrow(/exists/);
  await expect(Effect.runPromise(exportCaptions(join(root, 'video.mp4'), 'srt', 'updated'))).rejects.toThrow();
  expect(await readFile(destination, 'utf8')).toBe('original');
  expect(await readdir(root)).toEqual(['subtitles.srt']);
});

it.each(['ENOTSUP', 'EOPNOTSUPP', 'EPERM'])('saves a private copy without hard links on %s', async (code) => {
  const destination = join(root, 'captions.vtt');
  const link = vi.spyOn(fs, 'link').mockRejectedValue(Object.assign(new Error(code), { code }));
  try {
    await Effect.runPromise(exportCaptions(destination, 'vtt', 'first version'));
    await expect(Effect.runPromise(exportCaptions(destination, 'vtt', 'later edit'))).rejects.toThrow(/exists/);
    expect(link).toHaveBeenCalledTimes(2);
    expect(await readFile(destination, 'utf8')).toBe('first version');
    if (process.platform !== 'win32') expect((await stat(destination)).mode & 0o077).toBe(0);
    expect(await readdir(root)).toEqual(['captions.vtt']);
  } finally {
    link.mockRestore();
  }
});

it('retains a project and makes an unfinished job visibly interrupted at restart', async () => {
  const file = join(root, 'project.json');
  const project = createProject('Persisted');
  await Effect.runPromise(atomicJson(file, project));
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(project);
  const jobsPath = join(root, 'jobs.json');
  await Effect.runPromise(atomicJson(jobsPath, [
    {
      id: 'job',
      kind: 'author',
      state: 'running',
      progress: 0.5,
      logs: ['Encoding'],
      created: new Date().toISOString(),
    },
  ]));
  const jobs = await Effect.runPromise(Effect.map(Jobs, (service) => service.list()).pipe(
    Effect.provide(Jobs.live(root)),
  ));
  expect(jobs[0]!).toMatchObject({ state: 'interrupted', progress: 0.5, logs: ['Encoding'] });
  expect(JSON.parse(await readFile(jobsPath, 'utf8'))[0].state).toBe('interrupted');
  expect(await readdir(root)).toEqual(['jobs.json', 'project.json']);
});

it('retries a failed history write without reporting a published DVD as failed', async () => {
  const file = join(root, 'jobs.json');
  await Effect.runPromise(Effect.gen(function* () {
    const jobs = yield* Jobs;
    yield* jobs.start('author', () => Effect.promise(async () => {
      await rename(file, file + '.held');
      await mkdir(file);
      return 'published DVD';
    }));
    yield* Effect.promise(() => vi.waitFor(() => expect(jobs.busy()).toBe(false)));
    const [job] = jobs.list();
    expect(job).toMatchObject({ state: 'done', output: 'published DVD' });
    expect(job?.logs.at(-1)).toMatch(/Could not save job history/);
    yield* Effect.promise(async () => {
      await rm(file, { recursive: true });
      await rename(file + '.held', file);
      await vi.waitFor(async () => {
        expect(JSON.parse(await readFile(file, 'utf8'))[0]).toMatchObject({ state: 'done', output: 'published DVD' });
      }, { timeout: 3000 });
    });
  }).pipe(Effect.provide(Jobs.live(root))));
});

it('rejects corrupt packages without publishing a project or leaving staging', async () => {
  const archive = join(root, 'corrupt.nvcproject');
  await writeFile(archive, 'broken archive');
  const workspace = join(root, 'packages');
  await expect(
    Effect.runPromise(importPackage(archive, workspace, () => Effect.fail(new Error('unexpected save')))),
  ).rejects.toThrow();
  expect(await readdir(workspace)).toEqual([]);
});

it('does not overwrite an existing portable project', async () => {
  const archive = join(root, 'existing.nvcproject');
  await writeFile(archive, 'keep this content');
  await expect(Effect.runPromise(exportPackage(createProject(), archive))).rejects.toMatchObject({ _tag: 'ConflictError', cause: { code: 'EEXIST' } });
  expect(await readFile(archive, 'utf8')).toBe('keep this content');
  expect(await readdir(root)).toEqual(['existing.nvcproject']);
});

it.each(['paged', 'single-page'] as const)('reads a previous %s project without changing its database', async (format) => {
  const legacy = join(root, 'nvc-projects.db');
  const oldId = '07d96233-0da9-4379-a436-369263dc6269';
  const db = new DatabaseSync(legacy);
  db.exec(`
    CREATE TABLE projects (id TEXT, name TEXT, thumbnail_path TEXT);
    CREATE TABLE media_assets (id TEXT, project_id TEXT, source_path TEXT, file_size INTEGER, duration_us INTEGER,
      container_start_us INTEGER, fingerprint_version INTEGER, fingerprint TEXT, thumbnail_path TEXT, added_at INTEGER);
    CREATE TABLE media_asset_video_streams (media_asset_id TEXT, stream_index INTEGER, codec TEXT, width INTEGER,
      height INTEGER, frame_rate REAL, bit_rate INTEGER, aspect_ratio TEXT);
    CREATE TABLE media_asset_audio_streams (media_asset_id TEXT, stream_index INTEGER, codec TEXT, channels INTEGER,
      sample_rate INTEGER, bit_rate INTEGER, language TEXT, source_default INTEGER);
    CREATE TABLE media_asset_subtitle_streams (id TEXT, media_asset_id TEXT, stream_index INTEGER, codec TEXT,
      language TEXT, supported_text INTEGER, was_enabled INTEGER, source_default INTEGER);
    CREATE TABLE subtitle_assets (id TEXT, media_asset_id TEXT, provenance TEXT, codec TEXT, language TEXT,
      source_stream_index INTEGER, file_path TEXT, source_fingerprint TEXT, creator TEXT,
      creator_version TEXT, preparation_state TEXT, created_at INTEGER);
    CREATE TABLE films (id TEXT, project_id TEXT, name TEXT, start_chapter_label TEXT, thumbnail_path TEXT,
      poster_clip_id TEXT, poster_source_time_us INTEGER, display_order INTEGER);
    CREATE TABLE film_clips (id TEXT, film_id TEXT, media_asset_id TEXT, selected_audio_stream_index INTEGER, clip_order INTEGER);
    CREATE TABLE clip_segments (id TEXT, clip_id TEXT, source_start_us INTEGER, source_end_us INTEGER, segment_order INTEGER);
    CREATE TABLE film_chapters (id TEXT, film_id TEXT, title TEXT, clip_id TEXT, source_time_us INTEGER, kind TEXT, chapter_index INTEGER);
    CREATE TABLE film_subtitle_streams (id TEXT, film_id TEXT, name TEXT, language TEXT, semantic_role TEXT,
      is_enabled INTEGER, is_default INTEGER, stream_order INTEGER);
    CREATE TABLE clip_subtitle_contributions (film_subtitle_stream_id TEXT, clip_id TEXT, subtitle_asset_id TEXT);
    CREATE TABLE menus (project_id TEXT, enabled INTEGER, config_json TEXT, background_path TEXT);
    CREATE TABLE project_settings (project_id TEXT, settings_json TEXT, video_format TEXT, audio_format TEXT,
      aspect_ratio TEXT, disc_format TEXT, two_pass_encoding INTEGER, video_bitrate INTEGER, audio_bitrate INTEGER,
      quality_preset TEXT, audio_sample_rate INTEGER, hardware_acceleration INTEGER);
    INSERT INTO projects VALUES ('${oldId}', 'Previous cut', '/archive/cover.jpg');
    INSERT INTO media_assets VALUES ('asset', '${oldId}', '/archive/Source.mov', 120000, 4000000, 0, 1, 'abc', NULL, 0);
    INSERT INTO media_asset_video_streams VALUES ('asset', 0, 'h264', 720, 480, 29.97, NULL, '4:3');
    INSERT INTO films VALUES ('film', '${oldId}', 'Feature', 'Opening', NULL, 'clip', 1000000, 0);
    INSERT INTO film_clips VALUES ('clip', 'film', 'asset', NULL, 0);
    INSERT INTO clip_segments VALUES ('left', 'clip', 0, 1500000, 0), ('right', 'clip', 2500000, 4000000, 1);
    INSERT INTO film_chapters VALUES ('marker', 'film', 'Parked', 'clip', 2000000, 'manual', 0);
    INSERT INTO project_settings VALUES ('${oldId}', NULL, 'pal', 'ac3', '4:3', 'dvd9', 1, 6000, 224, 'highquality', 48000, 1);
  `);
  const current = createProject().menu;
  const singlePage = {
    templateId: null, background_image: null, background_video: null, backgroundColor: '#112233',
    font_family: 'Arial', font_size: 36, titleConfig: { ...current.pages[0]!.titleConfig, text: 'Opening night' },
    customElements: [],
    buttons: [{
      id: 'opening', label: 'Opening', x: 72, y: 192, width: 130, height: 120, zIndex: 0,
      target_film_id: 'film', action: { type: 'play_film', filmId: 'film' },
      style: { fontFamily: 'Courier New', fontSize: 20, fontColor: '#ffffff', fontWeight: 'normal',
        backgroundColor: '#1A1A1A', backgroundOpacity: 1, shape: 'rounded' },
    }],
  };
  db.prepare("INSERT INTO menus VALUES (?, 1, json_remove(?, '$.enabled'), ?)").run(
    oldId, JSON.stringify(format === 'paged' ? current : singlePage), '/archive/background.jpg',
  );
  db.close();
  const original = await readFile(legacy);
  const [project] = await Effect.runPromise(readPreviousProjects(legacy));
  assert.ok(project);
  expect(project.composition.mediaAssets[0]).toMatchObject({ linkedPath: '/archive/Source.mov', availability: 'missing' });
  if (format === 'single-page') {
    expect(project.menu.pages).toMatchObject([{
      id: project.menu.mainPageId, titleConfig: { text: 'Opening night' }, background: { color: '#112233' },
      durationUs: 5_000_000, loopPlayback: false, defaultFocusButtonId: 'opening',
      buttons: [{ id: 'opening', label: 'Opening', action: { type: 'play_film', filmId: 'film' },
        x: 72, y: 192, style: { fontFamily: 'Courier New', dvdStates: expect.any(Object) } }],
    }]);
  }
  expect(project).toMatchObject({
    id: oldId,
    thumbnailPath: '/archive/cover.jpg',
    importedEncoding: { quality_preset: 'HighQuality', hardware_acceleration: true, audio_sample_rate: 48000 },
    menu: { enabled: true, pages: [{ background: { imagePath: '/archive/background.jpg' } }] },
    name: 'Previous cut',
    settings: {
      format: 'PAL',
      aspect: '4:3',
      capacity: 'DVD-9',
      twoPass: true,
      videoKbps: 6000,
      audioKbps: 224,
    },
  });
  expect(project.composition.films[0]!).toMatchObject({
    startChapterLabelOverride: 'Opening',
    posterAnchor: { clipId: 'clip', sourceTimeUs: 1_000_000 },
    chapters: [{ id: 'marker', anchor: { clipId: 'clip', sourceTimeUs: 2_000_000 } }],
    clips: [
      {
        id: 'clip',
        segments: [
          { id: 'left', sourceEndUs: 1_500_000 },
          { id: 'right', sourceStartUs: 2_500_000 },
        ],
      },
    ],
  });
  expect(await readFile(legacy)).toEqual(original);
});

it('preserves a new file beside package media when the project save fails', async () => {
  const archive = join(root, 'rollback.nvcproject');
  const original = join(root, 'external.jpg');
  await writeFile(original, 'thumbnail');
  await Effect.runPromise(exportPackage({ ...createProject(), thumbnailPath: original }, archive));
  const imports = join(root, 'imports');
  const result = importPackage(archive, imports, (project) => Effect.gen(function* () {
    yield* Effect.promise(() => writeFile(join(imports, project.id, 'media', 'keep.txt'), 'my edit'));
    return yield* Effect.fail(new Error('Project save failed.'));
  }));
  await expect(Effect.runPromise(result)).rejects.toThrow('Project save failed.');
  const [folder] = await readdir(imports);
  assert.ok(folder);
  const media = join(imports, folder, 'media');
  expect(await readdir(media)).toEqual(['keep.txt']);
  expect(await readFile(join(media, 'keep.txt'), 'utf8')).toBe('my edit');
});

it('refuses to replace or claim a competing thumbnail', async () => {
  const staged = join(root, 'work');
  const folder = join(root, 'thumbnails');
  await Promise.all([mkdir(staged), mkdir(folder)]);
  await writeFile(join(staged, 'frame.jpg'), 'rendered frame');
  await writeFile(join(folder, 'frame.jpg'), 'keep this image');
  await expect(Effect.runPromise(publishArtifact(staged, folder, 'frame.jpg'))).rejects.toMatchObject({ cause: { code: 'EEXIST' } });
  expect(await readdir(folder)).toEqual(['frame.jpg']);
  expect(await readFile(join(folder, 'frame.jpg'), 'utf8')).toBe('keep this image');
});

it('retains imported encoding preferences across portable exports', async () => {
  const project = createProject();
  project.importedEncoding = { quality_preset: 'Maximum', audio_sample_rate: 48000, hardware_acceleration: true };
  const archive = join(root, 'saved.nvcproject');
  await Effect.runPromise(exportPackage(project, archive));
  const restored = await Effect.runPromise(importPackage(archive, join(root, 'imports'), () => Effect.void));
  expect(restored.importedEncoding).toEqual(project.importedEncoding);
});

it('exports distinct chosen frames with the film, the start chapter, and each marked chapter', async () => {
  let project = createProject();
  const video = join(root, 'video.mov');
  await writeFile(video, 'original bytes');
  project.composition = {
    mediaAssets: [{ ...asset('asset'), linkedPath: video }],
    films: [film('film', [clip('clip', 'asset')], {
      chapters: [{ id: 'chapter', label: 'Scene', clipId: 'clip', atSeconds: 2 }],
    })],
  };
  for (const chapter of [undefined, 'start', 'chapter']) {
    const frame = join(root, (chapter ?? 'film') + '.jpg');
    await writeFile(frame, chapter ?? 'film');
    project = setFilmThumbnail(project, 'film', frame, 250_000, chapter);
  }
  const archive = join(root, 'frames.nvcproject');
  await Effect.runPromise(exportPackage(project, archive));
  const restored = await Effect.runPromise(importPackage(archive, join(root, 'packages'), () => Effect.void));
  const [result] = restored.composition.films;
  assert.ok(result);
  expect(await Promise.all([result.thumbnailPath, result.startChapterThumbnailPath,
    result.chapters[0]!.thumbnailPath].map((path) => readFile(path!, 'utf8')))).toEqual(['film', 'start', 'chapter']);
  expect([result.thumbnailTimeUs, result.startChapterThumbnailTimeUs, result.chapters[0]!.thumbnailTimeUs]).toEqual([250_000, 250_000, 250_000]);
  expect(result.chapters[0]!.anchor).toEqual({ clipId: result.clips[0]!.id, sourceTimeUs: 2_000_000 });
});

it('deletes only recorded app artifacts, preserving external originals and unowned or replaced files', async () => {
  const project = createProject();
  const record = join(root, 'projects', project.id + '.json');
  const folder = join(root, 'packages', project.id);
  await mkdir(join(folder, 'media'), { recursive: true });
  const original = join(root, 'Original.mov');
  await writeFile(original, 'camera original');
  project.composition = { mediaAssets: [{ ...asset('a'), linkedPath: original }], films: [] };
  await Effect.runPromise(atomicJson(record, project));
  await writeFile(join(folder, 'media', 'copy.mov'), 'imported copy');
  await writeFile(join(folder, 'media', 'replaced.mov'), 'old');
  await Effect.runPromise(recordArtifacts(folder, ['media/copy.mov', 'media/replaced.mov']));
  await writeFile(join(folder, 'media', 'replaced.mov'), 'replacement original');
  await writeFile(join(folder, 'media', 'unowned.mov'), 'user file');
  await Effect.runPromise(deleteProject(root, project));
  await expect(stat(record)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(await readdir(join(folder, 'media'))).toEqual(['replaced.mov', 'unowned.mov']);
  expect(await readFile(original, 'utf8')).toBe('camera original');
});

it('rejects traversal and refuses to delete package media another project references through a symlink', async () => {
  const project = createProject();
  await Effect.runPromise(atomicJson(join(root, 'projects', project.id + '.json'), project));
  const other = createProject('Second');
  const folder = join(root, 'packages', project.id);
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'file'), 'still in use');
  await symlink(join(folder, 'file'), join(root, 'shared.mov'));
  other.composition = { mediaAssets: [{ ...asset('a'), linkedPath: join(root, 'shared.mov') }], films: [] };
  await Effect.runPromise(atomicJson(join(root, 'projects', other.id + '.json'), other));
  await expect(Effect.runPromise(deleteProject(root, { ...project, id: '../escape' }))).rejects.toThrow(/ID/);
  await expect(Effect.runPromise(deleteProject(root, project))).rejects.toThrow(/Second/);
  expect(await readFile(join(root, 'shared.mov'), 'utf8')).toBe('still in use');
  expect(await readdir(join(root, 'projects'))).toHaveLength(2);
});
