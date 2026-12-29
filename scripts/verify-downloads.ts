import assert from 'node:assert/strict';
import { packagePilot } from './package-pilot';
import { checkInstalledNotices, verifySource } from './verify-source';
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { version } from '../package.json';

// Offline rehearsal. Supply the protected workflow receipt and a separately
// recorded digest of the reviewed corresponding source, never the download's own list.
const pilot = process.argv[2] === '--pilot';
const [folder, record, sourceDigest, ...installed] = process.argv.slice(pilot ? 3 : 2);
assert.ok(folder && record && sourceDigest && /^[a-f0-9]{64}$/.test(sourceDigest),
  'Expected downloads folder, trusted signing receipt and reviewed source SHA-256');
const receipt = JSON.parse(readFileSync(record, 'utf8'));
assert.equal(receipt.ticket?.status, 'Accepted');
assert.equal(receipt.imageTicket?.status, 'Accepted');
assert.match(receipt.appSha, /^[0-9a-f]{40}$/);
assert.match(receipt.digest, /^[0-9a-f]{64}$/);
const base = 'Media-Workshop-' + version;
const source = base + '-source.zip';
const expected = new Map<string, string>([
  [base + '-arm64.dmg', receipt.downloads.dmg],
  [base + '-arm64.zip', receipt.downloads.zip],
  [source, sourceDigest],
]);
assert.deepEqual(readdirSync(folder).sort(), [...expected.keys(), 'SHA256SUMS'].sort());
for (const file of [...expected.keys(), 'SHA256SUMS'])
  assert.ok(lstatSync(join(folder, file)).isFile(), 'Expected a regular file: ' + file);
const lines = readFileSync(join(folder, 'SHA256SUMS'), 'utf8').trimEnd().split('\n');
assert.equal(lines.length, expected.size);
for (const [file, digest] of expected) {
  assert.match(digest, /^[a-f0-9]{64}$/);
  assert.ok(lines.includes(digest + '  ' + file), 'Incorrect checksum entry: ' + file);
  const hash = createHash('sha256');
  for await (const data of createReadStream(join(folder, file))) hash.update(data);
  assert.equal(hash.digest('hex'), digest, file);
}
const files = await verifySource(join(folder, source), receipt.appSha, receipt.digest, version);
for (const app of installed) console.log('Matching notices:', checkInstalledNotices(app, files), app);
console.log('Standard downloads match the signing record and reviewed source for ' + receipt.appSha);
if (pilot) {
  const output = await packagePilot(folder, 'dist/pilot', expected, files);
  console.log('Private US pilot kit', output);
}
