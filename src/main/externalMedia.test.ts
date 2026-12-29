import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { Effect } from 'effect';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { decodeRequest } from './contracts';
import { runExternalProbe } from './tools';
import { checkExternalMedia, discoverMedia, externalMediaActive, selectedMediaTool, startExternalMedia, type Probe } from './externalMedia';
import { openExternalMedia } from './externalMediaSettings';

const run = Effect.runPromise;
let root: string;
let ffmpeg: string;
let ffprobe: string;
const native = (name: string) => Buffer.concat([Buffer.from('cffaedfe', 'hex'), Buffer.from(name)]);
const encoders = ['libx264', 'h264_videotoolbox', 'hevc_videotoolbox', 'aac', 'libopus', 'libvpx',
  'ffv1', 'mpeg2video', 'ac3', 'pcm_s16be', 'pcm_s16le', 'rawvideo'];
const decoders = ['h264', 'hevc', 'aac', 'mpeg2video', 'ac3', 'ffv1', 'rawvideo', 'pcm_s16le'];
function listing(command: string, args: readonly string[]) {
  switch (args[1]) {
    case '-version': return basename(command) + ' version 8.1.2 Copyright ...\n';
    case '-demuxers': return 'Demuxers:\n D d lavfi   Virtual input\n D   dvdvideo    DVD-Video\n';
    case '-protocols': return 'Supported file protocols:\nInput:\n  file\n  pipe\nOutput:\n  file\n  pipe\n';
    case '-encoders': return encoders.map(name => ' V....D ' + name + ' description').join('\n');
    case '-decoders': return decoders.map(name => ' VFS..D ' + name + ' description').join('\n');
    default: throw new Error('Unexpected probe arguments');
  }
}

const probe = vi.fn<Probe>(async (path, args) => ({ stdout: listing(path, args) }));
const dialogs = {
  pick: vi.fn(async (): Promise<string | undefined> => ffmpeg),
  consent: vi.fn(async () => true),
};
const launch = (profile = root) => run(openExternalMedia(profile, dialogs, probe));
beforeEach(async () => {
  vi.resetAllMocks();
  root = await realpath(await mkdtemp(join(tmpdir(), 'media tools-')));
  ffmpeg = join(root, 'ffmpeg');
  ffprobe = join(root, 'ffprobe');
  for (const tool of [ffmpeg, ffprobe]) await writeFile(tool, native(tool), { mode: 0o755 });
});
afterEach(async () => {
  await startExternalMedia(null);
  await rm(root, { force: true, recursive: true });
});

it('accepts only actions over IPC and runs nothing after picker or consent cancellation', async () => {
  for (const payload of [['choose', ffmpeg], [ffmpeg], ['approve']])
    await expect(run(decodeRequest('mediaTools', payload))).rejects.toMatchObject({ _tag: 'IpcContractError' });
  const configure = await launch();
  dialogs.pick.mockResolvedValueOnce(undefined);
  expect((await run(configure('choose'))).next).toBeUndefined();
  expect(dialogs.consent).not.toHaveBeenCalled();
  dialogs.consent.mockResolvedValueOnce(false);
  expect((await run(configure('choose'))).next).toBeUndefined();
  expect(probe).not.toHaveBeenCalled();
  await expect(readFile(join(root, 'external-media.json'))).rejects.toMatchObject({ code: 'ENOENT' });
});

it('reviews resolved paths, pins both files within one profile and switches only on restart', async () => {
  const bin = join(root, 'links');
  await mkdir(bin);
  const link = join(bin, 'ffmpeg');
  await symlink(ffmpeg, link);
  dialogs.pick.mockResolvedValueOnce(link);
  const configure = await launch();
  const pair = { ffmpeg, ffprobe, version: '8.1.2' };
  expect(await run(configure('choose'))).toMatchObject({ current: null, next: pair });
  expect(dialogs.consent).toHaveBeenCalledWith({ ffmpeg, ffprobe });
  expect(dialogs.consent.mock.invocationCallOrder[0]).toBeLessThan(probe.mock.invocationCallOrder[0]!);
  expect(new Set(probe.mock.calls.map(call => call[0]))).toEqual(new Set([ffmpeg, ffprobe]));
  expect(await selectedMediaTool('ffmpeg')).toBeUndefined();
  expect(externalMediaActive()).toBe(false);
  probe.mockClear();
  await launch(join(root, 'other'));
  expect(await selectedMediaTool('ffprobe')).toBeUndefined();
  const restarted = await launch();
  expect(externalMediaActive()).toBe(true);
  expect(await selectedMediaTool('ffmpeg')).toBe(ffmpeg);
  expect(await selectedMediaTool('ffprobe')).toBe(ffprobe);
  expect(probe).not.toHaveBeenCalled();
  expect(await run(restarted('reset'))).toMatchObject({ current: pair, next: null });
  expect(await selectedMediaTool('ffmpeg')).toBe(ffmpeg);
  await launch();
  expect(await selectedMediaTool('ffmpeg')).toBeUndefined();
});

it.each(['ffmpeg', 'ffprobe'])('blocks the entire pair across restarts if %s changes', async (name) => {
  const configure = await launch();
  await run(configure('choose'));
  const active = await launch();
  await writeFile(join(root, name), native('replaced'));
  await expect(selectedMediaTool('ffmpeg')).rejects.toThrow(/changed/);
  expect((await run(active('status'))).blocked).toMatch(/changed/);
  expect(externalMediaActive()).toBe(false);
  const blocked = await launch();
  await expect(selectedMediaTool('ffprobe')).rejects.toThrow(/changed/);
  await run(blocked('reset'));
  await expect(selectedMediaTool('ffmpeg')).rejects.toThrow(/changed/);
  await launch();
  expect(await selectedMediaTool('ffmpeg')).toBeUndefined();
});

it('rejects replacements at consent and between probes', async () => {
  const configure = await launch();
  dialogs.consent.mockImplementationOnce(async () => {
    await writeFile(ffprobe, native('replacement'));
    return true;
  });
  await expect(run(configure('choose'))).rejects.toThrow(/changed/);
  expect(probe).not.toHaveBeenCalled();
  probe.mockImplementationOnce(async (path, args) => {
    await writeFile(ffmpeg, native('replacement'));
    return { stdout: listing(path, args) };
  });
  await expect(run(configure('choose'))).rejects.toThrow(/changed/);
  expect(probe).toHaveBeenCalledTimes(1);
});

it('keeps a malformed selection blocked until the user resets it and restarts', async () => {
  await writeFile(join(root, 'external-media.json'), '{');
  const configure = await launch();
  await expect(selectedMediaTool('ffmpeg')).rejects.toThrow(/unreadable/);
  expect((await run(configure('reset'))).next).toBeNull();
  await launch();
  expect(await selectedMediaTool('ffprobe')).toBeUndefined();
  expect(probe).not.toHaveBeenCalled();
});

it('rejects a missing sibling and a script before asking for consent', async () => {
  const configure = await launch();
  await rm(ffprobe);
  await expect(run(configure('choose'))).rejects.toThrow(/ffprobe/);
  await writeFile(ffprobe, '#!/bin/sh', { mode: 0o755 });
  await expect(run(configure('choose'))).rejects.toThrow(/native/);
  expect(dialogs.consent).not.toHaveBeenCalled();
  expect(probe).not.toHaveBeenCalled();
});

it('accepts Apple AAC in place of the software AAC encoder', async () => {
  const configure = await launch();
  probe.mockImplementation(async (path, args) => {
    const output = listing(path, args);
    return { stdout: args[1] === '-encoders' ? output.replace(' aac ', ' aac_at ') : output };
  });
  expect((await run(configure('choose'))).next?.ffmpeg).toBe(ffmpeg);
});

it.each([
  ['ffmpeg', '-version', '8.1.2', '7.0', '8 or later'],
  ['ffprobe', '-version', '8.1.2', '8.1.1', 'matching'],
  ['ffprobe', '-demuxers', 'dvdvideo', 'dvdvideo2', 'dvdvideo'],
  ['ffmpeg', '-demuxers', 'lavfi', 'lav', 'lavfi'],
  ['ffmpeg', '-protocols', '  pipe', '  pipeline', 'pipe'],
  ['ffmpeg', '-encoders', 'libvpx', 'libvpx-vp9', 'libvpx'],
  ['ffmpeg', '-encoders', 'libx264', 'libx264rgb libx264', 'libx264'],
  ['ffmpeg', '-encoders', 'libopus', 'opus', 'libopus'],
  ['ffmpeg', '-encoders', ' aac ', ' aac_other ', 'AAC'],
  ['ffmpeg', '-decoders', 'rawvideo', 'raw', 'rawvideo'],
])('rejects incompatible %s %s entries for %s without losing the prior choice', async (name, option, from, to, error) => {
  const configure = await launch();
  await run(configure('choose'));
  probe.mockImplementation(async (path, args) => {
    const output = listing(path, args);
    return { stdout: path === join(root, name) && args[1] === option ? output.replace(from, to) : output };
  });
  await expect(run(configure('choose'))).rejects.toThrow(error);
  await launch();
  expect(await selectedMediaTool('ffmpeg')).toBe(ffmpeg);
});

it('allows cancellation during validation and rejects concurrent changes', async () => {
  const configure = await launch();
  let markStarted!: () => void;
  const started = new Promise<void>(resolve => { markStarted = resolve; });
  probe.mockImplementationOnce((_path, _args, signal) => new Promise((_resolve, reject) => {
    signal!.addEventListener('abort', () => reject(signal!.reason), { once: true });
    markStarted();
  }));
  const checking = run(configure('choose'));
  await started;
  await expect(run(configure('reset'))).rejects.toThrow(/Finish checking/);
  await run(configure('cancel'));
  expect((await checking).next).toBeUndefined();
  expect(probe).toHaveBeenCalledTimes(1);
  await launch();
  expect(await selectedMediaTool('ffmpeg')).toBeUndefined();
});

if (process.platform === 'darwin' && process.env.WORKSHOP_TEST_EXTERNAL) {
  it('checks the prepared FFmpeg fixture pair through the production probe', async () => {
    const fixture = await realpath('out/mac-fixtures/bin/ffmpeg');
    const choice = await checkExternalMedia(fixture, async () => true, runExternalProbe, new AbortController().signal);
    expect(choice?.ffmpeg).toBe(fixture);
    await startExternalMedia(choice);
    expect(await selectedMediaTool('ffprobe')).toBe(await realpath('out/mac-fixtures/bin/ffprobe'));
  });
}

async function dvdFixture() {
  const folder = join(root, 'DVD programs');
  await mkdir(folder);
  const dvd = { dvdauthor: join(folder, 'dvdauthor'), spuunmux: join(folder, 'spuunmux') };
  for (const path of Object.values(dvd)) await writeFile(path, native(path), { mode: 0o755 });
  probe.mockImplementation(async (path, args) => ({
    stdout: args[0] === '-h' ? 'DVDAuthor::' + basename(path) + ', version 0.7.2.\n' : listing(path, args),
  }));
  return dvd;
}

const externalLaunch = () => run(openExternalMedia(root, dialogs, probe, true));

it('discovers complete pairs in separate locations without starting a process', async () => {
  await expect(discoverMedia([])).rejects.toThrow(/Choose ffmpeg manually/);
  expect(await discoverMedia([root])).toEqual({ file: ffmpeg, dvd: undefined });
  const dvd = await dvdFixture();
  expect(await discoverMedia([join(root, 'DVD programs'), root])).toEqual({ file: ffmpeg, dvd: dvd.dvdauthor });
  expect(probe).not.toHaveBeenCalled();
  const standard = await launch();
  for (const action of ['detect', 'chooseDvd'] as const) await expect(run(standard(action))).rejects.toThrow(/external edition/);
});

it.each(['dvdauthor', 'spuunmux'] as const)('isolates external preferences and blocks every tool on a changed %s', async name => {
  const dvd = await dvdFixture();
  const configure = await externalLaunch();
  dialogs.pick.mockResolvedValueOnce(ffmpeg).mockResolvedValueOnce(dvd.dvdauthor);
  expect((await run(configure('chooseDvd'))).next).toMatchObject({ ffmpeg, ffprobe, dvd, dvdReader: true });
  expect(dialogs.consent).toHaveBeenCalledWith({ ffmpeg, ffprobe, dvd });
  expect(dialogs.consent.mock.invocationCallOrder[0]).toBeLessThan(probe.mock.invocationCallOrder[0]!);
  await launch();
  expect(await selectedMediaTool('ffmpeg')).toBeUndefined();
  const restarted = await externalLaunch();
  expect(await selectedMediaTool(name)).toEqual(dvd[name]);
  await writeFile(dvd[name], native('changed'));
  await expect(selectedMediaTool('ffprobe')).rejects.toThrow(/changed/);
  await externalLaunch();
  await expect(selectedMediaTool('dvdauthor')).rejects.toThrow(/changed/);
  await run(restarted('reset'));
  await externalLaunch();
  expect(await selectedMediaTool(name)).toBeUndefined();
});

it('runs nothing after cancelled DVD selection or consent and rejects mismatched versions', async () => {
  const dvd = await dvdFixture();
  const configure = await externalLaunch();
  dialogs.pick.mockResolvedValueOnce(ffmpeg).mockResolvedValueOnce(undefined);
  await run(configure('chooseDvd'));
  expect(dialogs.consent).not.toHaveBeenCalled();
  dialogs.pick.mockResolvedValueOnce(ffmpeg).mockResolvedValueOnce(dvd.dvdauthor);
  dialogs.consent.mockResolvedValueOnce(false);
  await run(configure('chooseDvd'));
  expect(probe).not.toHaveBeenCalled();
  dialogs.pick.mockResolvedValueOnce(ffmpeg).mockResolvedValueOnce(dvd.dvdauthor);
  probe.mockImplementation(async (path, args) => ({
    stdout: args[0] === '-h' ? 'DVDAuthor::' + basename(path) + ', version 0.7.' + (path === dvd.spuunmux ? '1.' : '2.')
      : listing(path, args),
  }));
  await expect(run(configure('chooseDvd'))).rejects.toThrow(/matching dvdauthor/);
  expect((await run(configure('status'))).next).toBeUndefined();
});

it('allows movies without DVD tools and reports incomplete reader support after restart', async () => {
  const configure = await externalLaunch();
  probe.mockImplementation(async (path, args) => ({ stdout: listing(path, args).replace('dvdvideo', 'other') }));
  expect((await run(configure('choose'))).next?.dvdReader).toBe(false);
  const restart = await externalLaunch();
  expect((await run(restart('status'))).current?.dvdReader).toBe(false);
  expect(await selectedMediaTool('ffmpeg')).toBe(ffmpeg);
  expect(await selectedMediaTool('dvdauthor')).toBeUndefined();
});

if (process.platform === 'darwin' && process.env.WORKSHOP_TEST_HOMEBREW === '1') {
  it('checks the local Homebrew tools with the production probes', async () => {
    const { file, dvd } = await discoverMedia(['/opt/homebrew/bin']);
    expect(dvd).toBeDefined();
    const selected = await checkExternalMedia(file, async paths =>
      [paths.ffmpeg, paths.ffprobe, paths.dvd!.dvdauthor, paths.dvd!.spuunmux].every(path =>
        path.startsWith('/opt/homebrew/Cellar/')), runExternalProbe, new AbortController().signal, { dvd });
    expect(selected?.dvd).toBeDefined();
    console.log('Checked local media tools', selected?.version, 'DVD reader', selected?.dvdReader);
  });
}
