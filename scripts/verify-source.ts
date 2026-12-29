import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { openPromise } from 'yauzl';

export function checkInventory(index: string, files: ReadonlyMap<string, string>) {
  const unlisted = new Set(files.keys());
  unlisted.delete('SHA256SUMS');
  for (const row of index.trimEnd().split('\n')) {
    const entry = /^([0-9a-f]{64})  \.\/(.+)$/.exec(row);
    assert.ok(entry && unlisted.delete(entry[2]!), 'Unknown or duplicate source checksum: ' + row);
    assert.equal(files.get(entry[2]!), entry[1], 'Changed source: ' + entry[2]);
  }
  assert.deepEqual([...unlisted], [], 'Unlisted source files: ' + [...unlisted].join(', '));
}

export function checkRegistry(lock: string, files: ReadonlyMap<string, string>) {
  const tracked = new Set<string>();
  for (const block of lock.split(/^\[\[package\]\]$/m)) {
    if (!/^source = "registry\+/m.test(block)) continue;
    const name = /^name = "([^"]+)"$/m.exec(block)?.[1];
    const version = /^version = "([^"]+)"$/m.exec(block)?.[1];
    const digest = /^checksum = "([0-9a-f]{64})"$/m.exec(block)?.[1];
    const file = 'librsvg-crates/' + name + '-' + version + '.crate';
    assert.ok(name && version && digest && !tracked.has(file), 'Bad dependency entry: ' + file);
    assert.equal(files.get(file), digest, 'Missing or changed dependency: ' + file);
    tracked.add(file);
  }
  assert.ok(tracked.size > 0, 'Missing registry package list');
  return tracked;
}

const metadata = [
  'inputs.json', 'SHA256SUMS', 'source-pins.json', 'sharp-inputs.json', 'notices/standard/manifest.json',
  'recipes/librsvg-darwin.lock', 'recipes/librsvg-producer.txt',
  'WorkshopSource/package.json',
];

// The caller first authenticates the complete ZIP against an independent digest.
// Stream files directly from the archive, without writing any archive paths to disk.
export async function verifySource(archive: string, commit: string, unsignedDigest: string, version: string) {
  assert.match(commit, /^[a-f0-9]{40}$/);
  const git = (...args: string[]) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const tree = git('rev-parse', '--verify', commit + '^{tree}').trim();
  const expected = new Map<string, string>();
  for (const row of git('ls-tree', '-rz', tree).split('\0').filter(Boolean)) {
    const match = /^100(?:644|755) blob ([0-9a-f]{40})\t(.+)$/.exec(row);
    assert.ok(match, 'Review new Git entry type: ' + row);
    expected.set('WorkshopSource/' + match[2], match[1]!);
  }
  const tracked = expected.size;
  const files = new Map<string, string>();
  const contents = new Map<string, string>();
  const seen = new Set<string>();
  const zip = await openPromise(archive, { autoClose: false, strictFileNames: true, validateEntrySizes: true });
  try {
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      const key = name.normalize('NFC').toLowerCase().replace(/\/$/, '');
      const mode = (entry.externalFileAttributes >>> 16) & 0o170000;
      assert.ok(!seen.has(key) && !/[\x00-\x1f:\\]/.test(name) &&
        !key.split('/').some(part => !part || part === '.' || part === '..'), 'Invalid source path: ' + name);
      seen.add(key);
      if (name.endsWith('/')) {
        assert.ok(!mode || mode === 0o040000, name);
        continue;
      }
      assert.ok(!mode || mode === 0o100000, 'Expected regular source file: ' + name);
      const hash = createHash('sha256');
      const blob = name.startsWith('WorkshopSource/')
        ? createHash('sha1').update('blob ' + entry.uncompressedSize + '\0') : undefined;
      const chunks: Buffer[] | undefined = metadata.includes(name) || /^recipes\/librsvg\.[a-z]+\.lock$/i.test(name) ? [] : undefined;
      if (chunks) assert.ok(entry.uncompressedSize <= 4 * 1024 * 1024, name);
      for await (const chunk of await zip.openReadStreamPromise(entry)) {
        hash.update(chunk);
        blob?.update(chunk);
        chunks?.push(chunk);
      }
      files.set(name, hash.digest('hex'));
      if (chunks) contents.set(name, Buffer.concat(chunks).toString('utf8'));
      if (blob) {
        assert.equal(blob.digest('hex'), expected.get(name), 'Source differs from signed revision: ' + name);
        expected.delete(name);
      }
    }
  } finally {
    const closed = once(zip, 'close');
    zip.close();
    await closed;
  }
  assert.equal(expected.size, 0, 'Missing tracked sources: ' + [...expected.keys()].join(', '));
  for (const name of metadata) assert.ok(contents.get(name), 'Missing source metadata: ' + name);
  checkInventory(contents.get('SHA256SUMS')!, files);
  const inputs = JSON.parse(contents.get('inputs.json')!);
  assert.equal(inputs.commit, commit);
  assert.equal(inputs.tree, tree);
  assert.equal(inputs.unsignedArchiveSHA256, unsignedDigest);
  assert.equal(inputs.profile, 'standard');
  assert.equal(inputs.version, version);
  const pkg = JSON.parse(contents.get('WorkshopSource/package.json')!);
  assert.equal(pkg.version, version);
  assert.equal(pkg.build.mac.bundleVersion, String(inputs.build));
  const manifest = JSON.parse(contents.get('notices/standard/manifest.json')!);
  assert.equal(manifest.profile, 'standard');
  assert.equal(files.get('notices/standard/manifest.json'), inputs.mediaManifestSHA256);
  const pins: Record<string, [string, string]> = JSON.parse(contents.get('source-pins.json')!);
  const check = (file: string, digest: string) => {
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal(files.get(file), digest, 'Missing or changed source input: ' + file);
  };
  for (const [file, [, digest]] of Object.entries(pins)) check('archives/' + file, digest);
  for (const [file, pin] of Object.entries(manifest.sources)) assert.deepEqual(pins[file], pin, file);
  for (const item of manifest.components) {
    assert.ok(Object.keys(pins).some(file => file.startsWith(item.name + '-' + item.version + '.tar.')), item.name);
    assert.ok(files.has('notices/standard/' + item.name + '/' + item.name + '.rb'), item.name);
  }
  const sharp: { file: string; sha256: string }[] = JSON.parse(contents.get('sharp-inputs.json')!);
  for (const item of sharp) check(item.file, item.sha256);
  const locks = [...contents.keys()].filter(file => /^recipes\/librsvg\.[a-z]+\.lock$/i.test(file));
  assert.equal(locks.length, 1, 'Expected one upstream librsvg lockfile');
  const release = checkRegistry(contents.get(locks[0]!)!, files);
  const resolved = checkRegistry(contents.get('recipes/librsvg-darwin.lock')!, files);
  const producer = contents.get('recipes/librsvg-producer.txt')!.trim().split('\n');
  for (const entry of producer) {
    const [name, v] = entry.split(' v');
    if (name === 'librsvg' || name === 'librsvg-c') assert.ok(files.has('sharp/rsvg-librsvg-' + v + '.tar.xz'), entry);
    else assert.ok(resolved.has('librsvg-crates/' + name + '-' + v + '.crate'), entry);
  }
  for (const file of ['librsvg-components.txt', 'libvpx-PATENTS']) {
    const digest = createHash('sha256').update(readFileSync('packaging/notices/' + file)).digest('hex');
    const location = files.has('notices/supplement/' + file) ? 'supplement' : 'app';
    check('notices/' + location + '/' + file, digest);
  }
  for (const file of ['LICENSE', 'media-workshop.bundle', 'archives/chromium-ffmpeg.tar.gz',
    'archives/sharp-libvips.tar.gz', 'recipes/chromium-DEPS', 'recipes/electron-DEPS',
    'notices/app/electron/LICENSES.chromium.html', 'notices/app/LGPL-3.0-only.txt',
    'notices/standard/changes.txt', 'notices/standard/ffmpeg/COPYING.GPLv2',
    'notices/standard/dvdauthor/COPYING', 'notices/standard/libdvdnav/COPYING', 'notices/standard/libdvdread/COPYING'])
    assert.ok(files.has(file) && files.get(file) !== createHash('sha256').digest('hex'), 'Missing source material: ' + file);
  console.log({ tree, tracked, checksums: files.size - 1, archives: Object.keys(pins).length,
    imageInputs: sharp.length, registry: release.size, resolved: resolved.size, producer: producer.length });
}
