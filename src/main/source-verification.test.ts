import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { checkInstalledNotices, checkInventory, checkRegistry } from '../../scripts/verify-source';

const digest = createHash('sha256').update('original').digest('hex');
const index = digest + '  ./source.txt\n';

test('source list covers every file exactly once except the index itself', () => {
  const files = new Map([['SHA256SUMS', 'index'], ['source.txt', digest]]);
  checkInventory(index, files);
  expect(() => checkInventory(index + index, files)).toThrow(/duplicate/);
  expect(() => checkInventory(index.replace('source', 'other'), files)).toThrow(/Unknown/);
  expect(() => checkInventory(index, new Map(files).set('source.txt', 'different'))).toThrow(/Changed/);
  expect(() => checkInventory(index, new Map(files).set('extra', digest))).toThrow(/Unlisted/);
});

test('registry inputs require the locked version and hash, excluding local workspace members', () => {
  const lock = `[[package]]
name = "local"

[[package]]
name = "example"
version = "1.2.3"
source = "registry+https://example.invalid"
checksum = "${digest}"
`;
  const path = 'librsvg-crates/example-1.2.3.crate';
  const files = new Map([[path, digest]]);
  expect([...checkRegistry(lock, files)]).toEqual([path]);
  expect(() => checkRegistry(lock + lock, files)).toThrow(/Bad dependency/);
  expect(() => checkRegistry(lock.replace('1.2.3', '1.2.4'), files)).toThrow(/Missing/);
  expect(() => checkRegistry(lock, new Map([[path, 'changed']]))).toThrow(/changed/);
  expect(() => checkRegistry('', files)).toThrow(/Missing registry/);
});

test('installed originals must match both notice trees even when supplements are present', () => {
  const app = mkdtempSync(join(tmpdir(), 'notice comparison '));
  try {
    const resources = join(app, 'Contents/Resources');
    const license = join(resources, 'Notices/LICENSE');
    const helper = join(resources, 'MediaToolLicenses/tool/COPYING');
    mkdirSync(join(resources, 'Notices'), { recursive: true });
    mkdirSync(join(resources, 'MediaToolLicenses/tool'), { recursive: true });
    writeFileSync(license, 'original');
    writeFileSync(helper, 'original');
    const files = new Map([['notices/app/LICENSE', digest], ['notices/standard/tool/COPYING', digest],
      ['notices/supplement/LICENSE', 'updated']]);
    expect(checkInstalledNotices(app, files)).toBe(2);
    writeFileSync(helper, 'changed');
    expect(() => checkInstalledNotices(app, files)).toThrow(/COPYING/);
    rmSync(helper);
    expect(() => checkInstalledNotices(app, files)).toThrow(/Missing installed/);
    symlinkSync(license, helper);
    expect(() => checkInstalledNotices(app, files)).toThrow(/Unexpected notice/);
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});
