import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { listPackage } from '@electron/asar';
import { checkHelper, digest } from './stage-mac-media';
import { macMediaTools } from '../src/main/mediaProfile';

const apple = 'out/apple/workshop-apple';
const files = [
  'scripts/build-apple.ts', 'native/apple/main.rs', 'native/apple/adapter.m',
  ...['COPYRIGHT-library.html', 'Apache-2.0.txt', 'MIT.txt', 'compiler.txt'].map(file => 'out/apple/' + file),
];
const notice = (file: string) => join(file.startsWith('out/') ? 'toolchain' : 'build', basename(file));
function manifest() {
  return { profile: 'external', binaries: [{ name: 'workshop-apple', unsignedInputSHA256: digest(apple) }] };
}

// Construct the allowlist in an empty directory. Never copy another profile's runtime.
export function stageExternal(work: string) {
  checkHelper(apple);
  const licenses = join(work, 'licenses');
  mkdirSync(join(work, 'bin'));
  copyFileSync(apple, join(work, 'bin/workshop-apple'));
  for (const file of files) {
    const path = join(licenses, notice(file));
    mkdirSync(dirname(path), { recursive: true });
    copyFileSync(file, path);
  }
  writeFileSync(join(licenses, 'manifest.json'), JSON.stringify(manifest(), null, 2) + '\n');
}

export function verifyExternal(app: string) {
  const resources = join(app, 'Contents/Resources');
  const licenses = join(resources, 'MediaToolLicenses');
  assert.ok(!existsSync(join(resources, 'runtime')), 'Unexpected bundled runtime');
  assert.deepEqual(readdirSync(licenses, { recursive: true, encoding: 'utf8' }).sort(),
    ['build', 'toolchain', 'manifest.json', ...files.map(notice)].sort());
  assert.deepEqual(JSON.parse(readFileSync(join(licenses, 'manifest.json'), 'utf8')), manifest());
  assert.equal(digest(join(app, 'Contents/Helpers/workshop-apple')), digest(apple));
  for (const file of files) {
    assert.ok(readFileSync(file).length);
    assert.equal(digest(join(licenses, notice(file))), digest(file), file);
  }
  const forbidden = new Set<string>([...macMediaTools, 'spuunmux', 'tesseract', 'mkisofs']);
  for (const path of [...readdirSync(app, { recursive: true, encoding: 'utf8' }),
    ...listPackage(join(resources, 'app.asar'), { isPack: false })])
    assert.ok(!forbidden.has(basename(path).toLowerCase()), 'Unexpected bundled media program: ' + path);
}
