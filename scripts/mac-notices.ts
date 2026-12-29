import { readProfile } from '../src/main/mediaProfile';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { extractFile, listPackage } from '@electron/asar';

// Some native subpackages omit the parent project's
// notice. Review the upstream attribution again when one of these changes.
const upstream: Record<string, string> = {
  '@koromix/koffi-darwin-arm64@3.5.1': 'node_modules/koffi/LICENSE.txt',
  '@img/sharp-libvips-darwin-arm64@1.3.5': 'packaging/notices/sharp-libvips.md',
};

// An upgrade can add code with a new license even if the parent keeps its terms.
export const reviewed: Record<string, string[]> = {
  MIT: ['@img/colour@1.1.0', '@koromix/koffi-darwin-arm64@3.5.1', 'buffer-crc32@1.0.0',
    'effect@4.2.2', 'fflate@0.8.4', 'koffi@3.5.1', 'pend@1.2.0', 'pngjs@7.0.0', 'react@19.3.1',
    'react-dom@19.3.1', 'scheduler@0.28.0', 'yauzl@3.4.0', 'yazl@3.3.1'],
  'Apache-2.0': ['@img/sharp-darwin-arm64@0.35.6', 'detect-libc@2.1.2', 'sharp@0.35.6'],
  ISC: ['semver@7.8.6'],
  'LGPL-3.0-or-later': ['@img/sharp-libvips-darwin-arm64@1.3.5'],
};

export function macNotices(resources: string, mode: 'stage' | 'verify') {
  const asar = join(resources, 'app.asar');
  const folder = join(resources, 'Notices');
  function include(name: string, bytes: Buffer) {
    assert.ok(bytes.length, 'Empty notice: ' + name);
    if (name === 'librsvg-components.txt' || name === 'sharp-versions.json')
      assert.equal(createHash('sha256').update(bytes).digest('hex'), name === 'librsvg-components.txt'
        ? 'b9781cf1117966b098ce6e57acf1b6c08d0e71976ee10df96ac4a50f93db4f01'
        : 'd0211cc39f91a017b11f9fca1a963265d4a9be514c24a2d14f68a6034e5a9222',
      'Review the Apple Silicon image dependencies and their attribution');
    if (name === 'libvpx-PATENTS')
      assert.equal(createHash('sha256').update(bytes).digest('hex'),
        'cc3273e0694ea5896145e0677699b53471b03ea43021ddc50e7923fbb9f5023c',
        'Review the libvpx patent grant');
    // Pin all 33 reviewed sections. A tar symlink such as GLib's COPYING
    // can otherwise produce a non-empty aggregate with an empty license.
    if (name === 'native-components.txt')
      assert.equal(createHash('sha256').update(bytes).digest('hex'),
        '71b556afa8ffc7e20c57466a218fd51b6b2c3deb95a76c2074f8ba9c10e52218',
        'Review the native component license texts and their archive targets');
    const path = join(folder, name);
    if (mode === 'stage') {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, bytes);
    } else assert.ok(bytes.equals(readFileSync(path)), 'Incorrect notice: ' + name);
  }
  for (const name of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'docs/release/REDISTRIBUTION.md',
    'docs/release/STANDARD_RIGHTS.md'])
    include(name.split('/').pop()!, readFileSync(name));
  for (const name of ['LICENSE', 'LICENSES.chromium.html'])
    include('electron/' + name, readFileSync('node_modules/electron/dist/' + name));
  for (const name of [
    'GPL-3.0-only.txt', 'LGPL-3.0-only.txt', 'cgif-LICENSE', 'libnsgif-COPYING',
    'libvips-LICENSE', 'native-components.txt', 'librsvg-components.txt', 'sharp-libvips.md', 'libvpx-PATENTS',
    ...(readProfile(resources) === 'extended' ? ['tessdata-LICENSE'] : []),
  ])
    include(name, readFileSync(join('packaging/notices', name)));
  include('sharp-versions.json', readFileSync('node_modules/@img/sharp-libvips-darwin-arm64/versions.json'));
  include('font-licenses.txt', extractFile(asar, 'out/renderer/font-licenses.txt'));
  const packages = new Set<string>();
  for (const entry of listPackage(asar, { isPack: false })) {
    const path = entry.replace(/^\//, '');
    if (!path.startsWith('node_modules/')) continue;
    const match = path.match(/^(.*node_modules\/(?:@[^/]+\/)?[^@/][^/]*)\//);
    if (match) packages.add(match[1]!);
  }
  const inventory = [];
  for (const path of [...packages].sort()) {
    const { name, version, license } = JSON.parse(extractFile(asar, path + '/package.json').toString());
    assert.ok(typeof name === 'string' && path.endsWith('node_modules/' + name) &&
      typeof version === 'string' && /^[\w.+-]+$/.test(version), path);
    const key = name + '@' + version;
    assert.ok(Object.hasOwn(reviewed, license) && reviewed[license]!.includes(key), 'Review license for ' + key);
    const dir = [path, 'node_modules/' + name].find(d => {
      const file = join(d, 'package.json');
      return existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).version === version;
    });
    assert.ok(dir, 'Missing matching package for ' + key);
    const files = readdirSync(dir).filter(f => /^(licen[cs]e|copying|notice|copyright)(\.|$)/i.test(f));
    if (files.length) {
      for (const file of files) include('npm/' + key + '/' + file, readFileSync(join(dir, file)));
    } else {
      assert.ok(Object.hasOwn(upstream, key), 'Review missing notices for ' + key);
      include('npm/' + key + '/NOTICE', readFileSync(upstream[key]!));
    }
    inventory.push({ name, version, license });
  }
  assert.deepEqual(inventory.map(p => p.name + '@' + p.version).sort(), Object.values(reviewed).flat().sort(),
    'Packaged modules differ from the reviewed set');
  include('packages.json', Buffer.from(JSON.stringify(inventory, null, 2) + '\n'));
}
