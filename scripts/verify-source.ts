import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { openPromise } from 'yauzl';
import { reviewed } from './mac-notices';
import { standardSources } from './stage-mac-media';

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
    if (!/^\s*source\s*=/m.test(block)) continue;
    assert.match(block, /^source = "registry\+/m, 'Unexpected dependency source');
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

// The source companion preserves the original signed notices. Corrections made
// later live alongside them, never in place of the records in the signed app.
export function checkInstalledNotices(app: string, files: ReadonlyMap<string, string>) {
  const resources = join(app, 'Contents/Resources');
  let count = 0;
  for (const [folder, prefix] of [['Notices', 'notices/app/'], ['MediaToolLicenses', 'notices/standard/']] as const) {
    const pending = new Set([...files.keys()].filter(name => name.startsWith(prefix)));
    assert.ok(pending.size, 'Missing notice set: ' + prefix);
    const root = join(resources, folder);
    assert.ok(lstatSync(root).isDirectory(), root);
    for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      const path = join(entry.parentPath, entry.name);
      const name = prefix + path.slice(root.length + 1);
      assert.ok(entry.isFile() && pending.delete(name), 'Unexpected notice: ' + path);
      assert.equal(createHash('sha256').update(readFileSync(path)).digest('hex'), files.get(name), name);
      count++;
    }
    assert.equal(pending.size, 0, 'Missing installed notices: ' + [...pending].join(', '));
  }
  return count;
}

const metadata = [
  'inputs.json', 'SHA256SUMS', 'source-pins.json', 'sharp-inputs.json', 'notices/standard/manifest.json',
  'recipes/librsvg-darwin.lock', 'recipes/librsvg-producer.txt',
  'WorkshopSource/package.json', 'notices/app/packages.json', 'recipes/librsvg-darwin.txt',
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
  const { files, contents } = await readSource(archive, expected);
  for (const name of metadata) assert.ok(contents.get(name), 'Missing source metadata: ' + name);
  checkInventory(contents.get('SHA256SUMS')!, files);
  checkMaterials(contents, files, commit, tree, unsignedDigest, version);
  console.log({ tree, tracked: expected.size, checksums: files.size - 1 });
  return files;
}

const upstreamLock = /^recipes\/librsvg\.[a-z]+\.lock$/i;

export async function readSource(archive: string, tracked: ReadonlyMap<string, string>) {
  const expected = new Map(tracked);
  const files = new Map<string, string>();
  const contents = new Map<string, string>();
  const seen = new Set<string>();
  const zip = await openPromise(archive, { autoClose: false, strictFileNames: true, validateEntrySizes: true });
  try {
    for await (const entry of zip.eachEntry()) {
      const name = entry.fileName;
      const key = name.normalize('NFC').toLowerCase().replace(/\/$/, '');
      const root = name.split('/')[0]!;
      if (['workshopsource', 'archives', 'sharp'].includes(root.toLowerCase()))
        assert.ok(['WorkshopSource', 'archives', 'sharp'].includes(root), 'Invalid source path: ' + name);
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
      const chunks: Buffer[] | undefined = metadata.includes(name) || upstreamLock.test(name) ? [] : undefined;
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
  return { files, contents };
}

function checkMaterials(contents: ReadonlyMap<string, string>, files: ReadonlyMap<string, string>,
  commit: string, tree: string, unsignedDigest: string, version: string) {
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
  assert.deepEqual(manifest.sources, standardSources);
  assert.equal(files.get('notices/standard/manifest.json'), inputs.mediaManifestSHA256);
  const pins: Record<string, [string, string, ...string[]]> = JSON.parse(contents.get('source-pins.json')!);
  const check = (file: string, digest: string) => {
    assert.match(digest, /^[0-9a-f]{64}$/);
    assert.equal(files.get(file), digest, 'Missing or changed source input: ' + file);
  };
  // Reviewed Standard dependency set. A change needs another source review.
  assert.equal(Object.keys(pins).length, 12);
  assert.deepEqual(Object.keys(pins).map(file => 'archives/' + file).sort(),
    [...files.keys()].filter(file => file.startsWith('archives/')).sort());
  assert.deepEqual(manifest.components.map((item: { name: string }) => item.name), ['opus', 'libvpx', 'libpng']);
  for (const [file, [, digest]] of Object.entries(pins)) check('archives/' + file, digest);
  for (const [file, pin] of Object.entries(manifest.sources)) assert.deepEqual(pins[file], pin, file);
  for (const item of manifest.components) {
    assert.ok(Object.keys(pins).some(file => file.startsWith(item.name + '-' + item.version + '.tar.')), item.name);
    assert.ok(files.has('notices/standard/' + item.name + '/' + item.name + '.rb'), item.name);
  }
  const sharp: { file: string; sha256: string }[] = JSON.parse(contents.get('sharp-inputs.json')!);
  assert.equal(sharp.length, 32);
  assert.deepEqual(sharp.map(item => item.file).sort(), [...files.keys()].filter(file => file.startsWith('sharp/')).sort());
  for (const item of sharp) check(item.file, item.sha256);
  for (const path of ['native/apple/adapter.m', 'native/apple/main.rs', 'native/video/workshopdec.c',
    'scripts/apple-decoders.ts', 'scripts/build-apple.ts', 'scripts/build-mac-media.ts', 'scripts/stage-mac-media.ts'])
    check('notices/standard/build/' + basename(path), files.get('WorkshopSource/' + path)!);
  const packages: { name: string; version: string; license: string }[] = JSON.parse(contents.get('notices/app/packages.json')!);
  const names = [...files.keys()];
  assert.deepEqual(packages.map(item => item.name + '@' + item.version).sort(), Object.values(reviewed).flat().sort());
  for (const item of packages) {
    assert.ok(Object.hasOwn(reviewed, item.license) && reviewed[item.license]!.includes(item.name + '@' + item.version), item.name);
    const prefix = 'notices/app/npm/' + item.name + '@' + item.version + '/';
    assert.ok(names.some(name => name.startsWith(prefix)), 'Missing npm notice: ' + prefix);
  }
  const locks = [...contents.keys()].filter(file => upstreamLock.test(file));
  assert.equal(locks.length, 1, 'Expected one upstream librsvg lockfile');
  const release = checkRegistry(contents.get(locks[0]!)!, files);
  const resolved = checkRegistry(contents.get('recipes/librsvg-darwin.lock')!, files);
  const producer = contents.get('recipes/librsvg-producer.txt')!.trim().split('\n');
  assert.equal(release.size, 352);
  assert.equal(resolved.size, 348);
  for (const file of resolved) assert.ok(release.has(file), file);
  const graph = new Set(contents.get('recipes/librsvg-darwin.txt')!.trim().split('\n')
    .map(line => line.split(' ').slice(0, 2).join(' ')));
  assert.equal(graph.size, 166);
  assert.equal(producer.length, 164);
  assert.equal(new Set(producer).size, producer.length);
  for (const entry of producer) assert.ok(graph.has(entry), 'Missing producer dependency: ' + entry);
  for (const entry of graph) {
    const [name, v] = entry.split(' v');
    if (name === 'librsvg' || name === 'librsvg-c') assert.ok(files.has('sharp/rsvg-librsvg-' + v + '.tar.xz'), entry);
    else {
      assert.ok(resolved.has('librsvg-crates/' + name + '-' + v + '.crate'), entry);
      assert.ok(names.some(path => path.startsWith('notices/crates/' + name + '-' + v + '/')), entry);
    }
  }
  for (const file of ['librsvg-components.txt', 'libvpx-PATENTS']) {
    const digest = createHash('sha256').update(readFileSync('packaging/notices/' + file)).digest('hex');
    const location = files.has('notices/supplement/' + file) ? 'supplement' : 'app';
    check('notices/' + location + '/' + file, digest);
  }
  for (const file of ['LICENSE', 'media-workshop.bundle', 'archives/chromium-ffmpeg.tar.gz',
    'archives/electron-v45.8.2.tar.gz', 'archives/sharp-libvips.tar.gz', 'recipes/posix.sh',
    'recipes/freetype.rb', 'recipes/libvpx.patch', 'recipes/libdvdread.patch', 'recipes/chromium-DEPS', 'recipes/electron-DEPS',
    'notices/app/electron/LICENSES.chromium.html', 'notices/app/LGPL-3.0-only.txt',
    'notices/standard/changes.txt', 'notices/standard/ffmpeg/COPYING.GPLv2',
    'notices/standard/dvdauthor/COPYING', 'notices/standard/libdvdnav/COPYING', 'notices/standard/libdvdread/COPYING'])
    assert.ok(files.has(file) && files.get(file) !== createHash('sha256').digest('hex'), 'Missing source material: ' + file);
  console.log({ packages: packages.length, archives: Object.keys(pins).length,
    imageInputs: sharp.length, registry: release.size, resolved: resolved.size, producer: producer.length });
}
