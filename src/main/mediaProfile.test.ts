import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect, type Layer } from 'effect';
import { expect, it, vi } from 'vitest';
import { addOriginal, createProject, setDvdAudioDefault } from '$lib/project';
import { discReadiness, missingDvdTools } from '../renderer/disc-readiness';
import { createButtonElement, documentFromConfig, documentToConfig } from '$lib/services/menuExperienceDocument';
import { buildDisc } from './author';
import { MenuRendererService } from './menu';
import { probeMedia } from './media';
import { readProfile } from './mediaProfile';
import { AuthoringLive } from './runtime';
import { resolveTool, runExternalProbe, runTool } from './tools';

vi.mock('./mediaProfile', async (original) => ({
  ...await original<typeof import('./mediaProfile')>(), standardBuild: true,
}));

const run = <A, E>(program: Effect.Effect<A, E, Layer.Success<typeof AuthoringLive>>) =>
  Effect.runPromise(Effect.provide(program, AuthoringLive));

it('requires a known packaged profile and never guesses a fallback', async () => {
  const root = await mkdtemp(join(tmpdir(), 'profile-'));
  try {
    const dir = join(root, 'MediaToolLicenses');
    await mkdir(dir);
    expect(() => readProfile(root)).toThrow();
    for (const profile of ['standard', 'extended', 'external', 'unknown']) {
      await writeFile(join(dir, 'manifest.json'), JSON.stringify({ profile }));
      if (profile === 'unknown') expect(() => readProfile(root)).toThrow(/Invalid/);
      else expect(readProfile(root)).toBe(profile);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('preserves a saved audio choice and directs Standard users to Burn settings', async () => {
  const saved = createProject();
  saved.settings.audio = 'MP2';
  setDvdAudioDefault('PCM');
  try {
    const fresh = createProject();
    expect(fresh.settings.audio).toBe('PCM');
    fresh.settings.output = 'iso';
    fresh.menu.enabled = true;
    expect(missingDvdTools(fresh, {
      ffmpeg: true, ffprobe: true, dvdauthor: true, nativeIso: true, nativeSubpictures: true,
    }, false)).toEqual([]);
    expect(discReadiness(saved, false, undefined, true).problems[0]).toMatchObject({
      message: expect.stringMatching(/MP2.*PCM/), fix: { settings: true },
    });
    await expect(run(buildDisc(saved, 'unused', undefined, () => {}))).rejects.toThrow(/Choose PCM/);
    expect(saved.settings.audio).toBe('MP2');
  } finally {
    setDvdAudioDefault('AC3');
  }
});

it('rejects relative executable names and cancellation before launching a probe', async () => {
  await expect(runExternalProbe('ffmpeg', [])).rejects.toThrow(/selected/);
  await expect(runExternalProbe('/unused/ffprobe', [], AbortSignal.abort(new Error('stop')))).rejects.toThrow('stop');
});

const author = await resolveTool('dvdauthor');
const dvd = (await run(runTool('ffmpeg', ['-hide_banner', '-demuxers']))).stdout.includes('dvdvideo');
it.skipIf(!dvd).each(['PAL', 'NTSC'] as const)('round-trips a %s PCM film through the native ISO path', async format => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'native-dvd-')));
  try {
    const file = join(root, 'original.mkv');
    const image = join(root, 'disc.iso');
    const rate = format === 'NTSC' ? '30000/1001' : '25';
    await run(runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x240:r=' + rate + ':d=2',
      '-f', 'lavfi', '-i', 'sine=r=48000:d=2', '-c:v', 'ffv1', '-c:a', 'pcm_s16le', file]));
    const before = await readFile(file);
    const project = addOriginal(createProject(), await run(probeMedia(file)), true);
    project.settings = { ...project.settings, format, audio: 'PCM', output: 'iso' };
    project.menu.enabled = false;
    const log: string[] = [];
    await run(buildDisc(project, image, undefined, (_, line) => log.push(line)));
    expect(log.join('\n')).not.toMatch(/underflow|overflow|dvdauthor,/i);
    const input = ['-f', 'dvdvideo', '-title', '1', '-trim', '0'];
    const result = await run(runTool('ffprobe', ['-v', 'error', ...input, '-show_streams', '-of', 'json', image]));
    expect(JSON.parse(result.stdout).streams).toEqual(expect.arrayContaining([
      expect.objectContaining({ codec_name: 'mpeg2video', height: format === 'NTSC' ? 480 : 576 }),
      expect.objectContaining({ codec_name: 'pcm_dvd', channels: 2, sample_rate: '48000' }),
    ]));
    await run(runTool('ffmpeg', ['-v', 'error', '-xerror', ...input, '-i', image, '-map', '0:v', '-map', '0:a', '-f', 'null', '-']));
    if (author) {
      const document = documentFromConfig(project.menu);
      const page = document.pages[0]!;
      const play = createButtonElement(page, { label: 'Play', action: { type: 'play_all' } });
      project.menu = documentToConfig({
        ...document, enabled: true, isConfigured: true,
        pages: [{ ...page, durationUs: 5_000_000, elements: [play], defaultFocusButtonId: play.id,
          background: { color: '#000000', filmId: project.composition.films[0]!.id, motion: 'still' } }],
      });
      const menu = join(root, 'with-menu.iso');
      await run(buildDisc(project, menu, undefined, (_, line) => log.push(line)));
      const probe = await run(runTool('ffprobe', ['-v', 'error', '-f', 'dvdvideo', '-menu', '1', '-menu_vts', '0',
        '-pgc', '1', '-pg', '1', '-show_streams', '-of', 'json', menu]));
      expect(JSON.parse(probe.stdout).streams).toEqual(expect.arrayContaining([
        expect.objectContaining({ codec_name: 'mpeg2video' }), expect.objectContaining({ codec_name: 'pcm_dvd' }),
      ]));
      expect(log.join('\n')).not.toMatch(/buffer (underflow|overflow)/i);
    }
    expect(before.equals(await readFile(file))).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each(['mono', '5.1'])('normalizes %s first-play audio to stereo LPCM', async layout => {
  const work = await realpath(await mkdtemp(join(tmpdir(), 'menu-pcm-')));
  try {
    const path = join(work, 'clip.mkv');
    await run(runTool('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=s=320x240:r=25:d=1',
      '-f', 'lavfi', '-i', 'anullsrc=cl=' + layout + ':r=44100:d=1', '-c:v', 'ffv1', '-c:a', 'pcm_s16le', path]));
    const project = createProject();
    project.settings.audio = 'PCM';
    project.menu.pages = [];
    project.menu.firstPlay = { path, sourceInUs: 0, sourceOutUs: 1_000_000 };
    const result = await run(Effect.gen(function* () {
      return yield* (yield* MenuRendererService).render(project, new Map(), { work, onLog: () => {} });
    }));
    const output = await run(runTool('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', result.firstPlay!]));
    expect(JSON.parse(output.stdout).streams).toContainEqual(expect.objectContaining({
      codec_name: 'pcm_dvd', channels: 2, sample_rate: '48000',
    }));
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});
