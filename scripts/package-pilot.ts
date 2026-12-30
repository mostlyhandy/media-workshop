import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, readFileSync } from 'node:fs';
import { link, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ZipFile } from 'yazl';
import { parseRelease } from '../src/main/updates';
import { version } from '../package.json';
import { readSource } from './verify-source';

const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
const base = 'Media-Workshop-' + version;
const names = [base + '-arm64.dmg', base + '-arm64.zip', base + '-source.zip'];

// Only the verified downloads, public notices and offline guide enter the kit.
// No signing receipt, parent directory scan, network operation or release action.
export async function packagePilot(folder: string, destination: string, downloads: ReadonlyMap<string, string>,
  source: ReadonlyMap<string, string>) {
  const release = parseRelease(version);
  assert.ok(release && release.channel !== 'stable');
  assert.deepEqual([...downloads.keys()].sort(), [...names].sort());
  const rows = names.map(name => {
    const sha = downloads.get(name)!;
    assert.match(sha, /^[a-f0-9]{64}$/);
    return sha + '  ' + name + '\n';
  });
  const materials = new Map<string, Buffer>();
  materials.set('Downloads/SHA256SUMS', Buffer.from(rows.join('')));
  for (const name of ['LICENSE', 'librsvg-components.txt', 'libvpx-PATENTS', 'LGPL-3.0-only.txt', 'GPL-3.0-only.txt']) {
    const data = readFileSync(name === 'LICENSE' ? name : join('packaging/notices', name));
    const original = source.get('notices/supplement/' + name) ?? source.get('notices/app/' + name);
    assert.equal(digest(data), original, 'Notice differs from matching source: ' + name);
    materials.set('Notices/' + (name.endsWith('.txt') ? name : name + '.txt'), data);
  }
  const guide = readFileSync('site/pilot.html', 'utf8').replaceAll('{{version}}', version)
    .replace('{{checksums}}', rows.join('').trimEnd())
    .replace('{{icon}}', readFileSync('packaging/icon.png').toString('base64'));
  materials.set('Start Here.html', Buffer.from(guide));
  const root = 'Media Workshop Standard ' + version + '/';
  const expected = new Map<string, string>();
  const archive = new ZipFile();
  const options = { compress: false, mtime: new Date('2026-01-01T12:00:00Z'), mode: 0o100644 };
  for (const [name, data] of materials) {
    archive.addBuffer(data, root + name, options);
    expected.set(root + name, digest(data));
  }
  await mkdir(destination, { recursive: true });
  const work = await mkdtemp(join(destination, 'assembling-'));
  const file = base + '-Standard-US-pilot.zip';
  const temp = join(work, file);
  const output = join(destination, file);
  try {
    archive.on('error', error => (archive.outputStream as Readable).destroy(error));
    const writing = pipeline(archive.outputStream, createWriteStream(temp, { flags: 'wx', mode: 0o600 }));
    for (const name of names) {
      const path = root + 'Downloads/' + name;
      archive.addFile(join(folder, name), path, options);
      expected.set(path, downloads.get(name)!);
    }
    archive.end();
    await writing;
    // Re-read the completed ZIP before making it available. Catch input changes
    // during packaging, missing companions and unexpected entries.
    const { files } = await readSource(temp, new Map());
    assert.deepEqual(files, expected, 'Pilot contents changed after verification');
    const hash = createHash('sha256');
    for await (const bytes of createReadStream(temp)) hash.update(bytes);
    await link(temp, output);
    return { output, sha256: hash.digest('hex') };
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
