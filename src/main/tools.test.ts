import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { macMediaTools, packagedMacTool, resolveTool } from './tools';

it('keeps packaged helpers beside Resources and uses the macOS optical and archive utilities', () => {
  const resources = '/Applications/Media Workshop.app/Contents/Resources';
  for (const tool of macMediaTools)
    expect(packagedMacTool(tool, resources)).toBe(join(resources, '..', 'Helpers', tool));
  expect(packagedMacTool('tar', resources)).toBe('/usr/bin/tar');
  expect(packagedMacTool('hdiutil', resources)).toBe('/usr/bin/hdiutil');
  expect(packagedMacTool('drutil', resources)).toBe('/usr/bin/drutil');
  expect(packagedMacTool('diskutil', resources)).toBe('/usr/sbin/diskutil');
  expect(packagedMacTool('genisoimage', resources)).toBe(join(resources, '..', 'Helpers', 'genisoimage'));
  for (const tool of ['7z', '7zz', 'mkisofs'] as const) expect(packagedMacTool(tool, resources)).toBeNull();
});

it.skipIf(process.platform !== 'darwin')('rejects PATH overrides and missing or non-executable helpers only in the packaged app', async () => {
  const root = await mkdtemp(join(tmpdir(), 'workshop tools-'));
  const fake = join(root, 'ffmpeg');
  const helper = join(root, 'Helpers', 'ffmpeg');
  const resources = join(root, 'Resources');
  try {
    await writeFile(fake, '', { mode: 0o755 });
    await mkdir(join(root, 'Helpers'));
    vi.stubEnv('PATH', root);
    vi.stubGlobal('process', { ...process, resourcesPath: resources, defaultApp: true });
    expect(await resolveTool('ffmpeg')).toBe(fake);
    vi.stubGlobal('process', { ...process, defaultApp: false });
    expect(await resolveTool('ffmpeg')).toBeNull();
    await writeFile(helper, '', { mode: 0o644 });
    expect(await resolveTool('ffmpeg')).toBeNull();
    await chmod(helper, 0o755);
    expect(await resolveTool('ffmpeg')).toBe(helper);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
});
