import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { openPromise } from 'yauzl';
import { version } from '../../package.json';
import { packagePilot } from '../../scripts/package-pilot';

const hash = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const base = 'Media-Workshop-' + version;
const root = 'Media Workshop Standard ' + version + '/';
const names = [base + '-arm64.dmg', base + '-arm64.zip', base + '-source.zip'];

async function fixture() {
  const folder = await mkdtemp(join(tmpdir(), 'standard pilot '));
  const destination = join(folder, 'private');
  const downloads = new Map<string, string>();
  const source = new Map<string, string>();
  for (const name of names) {
    await writeFile(join(folder, name), name);
    downloads.set(name, hash(name));
  }
  await writeFile(join(folder, 'receipt.json'), 'never distribute');
  for (const name of ['LICENSE', 'librsvg-components.txt', 'libvpx-PATENTS', 'LGPL-3.0-only.txt', 'GPL-3.0-only.txt']) {
    const data = await readFile(name === 'LICENSE' ? name : join('packaging/notices', name));
    const corrected = name === 'librsvg-components.txt' || name === 'libvpx-PATENTS';
    source.set('notices/' + (corrected ? 'supplement/' : 'app/') + name, hash(data));
  }
  return { folder, destination, downloads, source, build: () => packagePilot(folder, destination, downloads, source) };
}

test('a pilot kit contains just the complete offline handoff and never replaces another kit', async () => {
  const { folder, build, downloads } = await fixture();
  try {
    const { output, sha256 } = await build();
    const zip = await openPromise(output);
    const entries = new Map<string, string>();
    try {
      for await (const entry of zip.eachEntry()) {
        let text = '';
        for await (const chunk of await zip.openReadStreamPromise(entry)) text += chunk;
        entries.set(entry.fileName, text);
      }
    } finally { zip.close(); }
    expect(entries.size).toBe(10);
    for (const name of names) expect(entries.get(root + 'Downloads/' + name)).toBe(name);
    const sums = [...downloads].map(([file, digest]) => digest + '  ' + file + '\n').join('');
    expect(entries.get(root + 'Downloads/SHA256SUMS')).toBe(sums);
    const guide = entries.get(root + 'Start Here.html')!;
    expect(guide).toContain(sums.trimEnd());
    expect(guide).not.toMatch(/\{\{|https?:\/\/|<script|receipt\.json/);
    const links = [...guide.matchAll(/href="([^"]+)"/g)].map(m => m[1]);
    expect(links).toHaveLength(6);
    for (const link of links) expect(entries.has(root + link)).toBe(true);
    expect([...entries.keys()].some(path => path.includes('receipt'))).toBe(false);
    await expect(build()).rejects.toMatchObject({ code: 'EEXIST' });
    expect(hash(await readFile(output))).toBe(sha256);
  } finally { await rm(folder, { recursive: true, force: true }); }
});

test('missing or modified files cannot leave an apparently complete kit', async () => {
  const { folder, build, source, destination, downloads } = await fixture();
  try {
    const installer = join(folder, names[0]!);
    await writeFile(installer, 'changed after verification');
    await expect(build()).rejects.toThrow(/contents changed/);
    await rm(installer);
    await expect(build()).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readdir(destination)).toEqual([]);
    source.delete('notices/supplement/libvpx-PATENTS');
    await expect(build()).rejects.toThrow(/Notice differs/);
    downloads.delete(names[2]!);
    await expect(build()).rejects.toThrow();
  } finally { await rm(folder, { recursive: true, force: true }); }
});
