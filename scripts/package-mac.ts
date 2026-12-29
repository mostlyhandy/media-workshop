import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { macMediaTools, standardTools } from '../src/main/mediaProfile';
import { checkHelper, digest, output as extendedOutput, standardOutput } from './stage-mac-media';
import { localApp, verifyMac } from './verify-mac';
import { macNotices } from './mac-notices';
import { stageExternal } from './external-package';
import { stagePlayback } from './electron-media';

assert.ok(process.platform === 'darwin' && process.arch === 'arm64', 'Use an Apple Silicon Mac.');
const args = ['--mac', '--arm64', '--dir', '--publish', 'never', '-c.electronDist=node_modules/electron/dist'];
const env = { ...process.env };
for (const key of Object.keys(env)) {
  if (/^(?:APPLE_|(?:WIN_)?CSC_)/.test(key)) delete env[key];
}
env.CSC_IDENTITY_AUTO_DISCOVERY = 'false';

const standard = process.argv.includes('--standard');
const external = process.argv.includes('--external');
assert.ok(process.argv.filter(arg => ['--external', '--standard', '--extended'].includes(arg)).length <= 1);

function verifyInputs() {
  const output = standard ? standardOutput : extendedOutput;
  const helpers = standard ? standardTools : macMediaTools;
  const bin = join(output, 'bin');
  const notices = join(output, 'licenses');
  assert.deepEqual(readdirSync(bin).sort(), [...helpers].sort(), 'Run bun run prepare:mac first.');
  const manifest = JSON.parse(readFileSync(join(notices, 'manifest.json'), 'utf8'));
  assert.equal(manifest.profile, standard ? 'standard' : 'extended');
  const inputs = helpers.map(name => {
    const path = join(bin, name);
    checkHelper(path);
    return { name, unsignedInputSHA256: digest(path) };
  });
  assert.equal(digest(join(notices, 'README.md')), digest('packaging/MEDIA-TOOLS.md'), 'Refresh media helper notices.');
  assert.deepEqual(manifest.binaries, inputs, 'Media helpers changed. Run bun run prepare:mac.');
  for (const script of ['build-mac-media.ts', 'stage-mac-media.ts'])
    assert.equal(digest(join(notices, 'build', script)), digest(join('scripts', script)), 'Run bun run prepare:mac again.');
  const runtime = resolve('out/mac-subtitles');
  if (standard) {
    for (const file of ['scripts/apple-decoders.ts', 'scripts/build-apple.ts', 'native/video/workshopdec.c',
      'native/apple/main.rs', 'native/apple/adapter.m'])
      assert.equal(digest(join(notices, 'build', file.split('/').pop()!)), digest(file), 'Refresh Standard helpers.');
    assert.equal(digest(join(output, 'runtime/tools/spuunmux')), manifest.spuunmux);
  } else {
    const expected = ['tools/tesseract', 'tools/spuunmux', 'tessdata/eng.traineddata', 'licenses/build-mac-subtitles.ts'];
    assert.deepEqual(readdirSync(join(runtime, 'tools')).sort(), ['spuunmux', 'tesseract']);
    for (const name of ['tesseract', 'spuunmux']) checkHelper(join(runtime, 'tools', name));
    const subtitleManifest = JSON.parse(readFileSync(join(runtime, 'licenses/manifest.json'), 'utf8'));
    assert.deepEqual(subtitleManifest.files, expected.map(file => ({ file, sha256: digest(join(runtime, file)) })),
      'Run bun run prepare:mac:subtitles to refresh subtitle helpers.');
    assert.equal(digest(join(runtime, 'licenses/build-mac-subtitles.ts')), digest('scripts/build-mac-subtitles.ts'),
      'Run bun run prepare:mac:subtitles to refresh the recipe.');
  }
}
const work = mkdtempSync(resolve('out/mac-config-'));
try {
  const config = JSON.parse(readFileSync('package.json', 'utf8')).build;
  if (external) stageExternal(work);
  else verifyInputs();
  if (standard || external) {
    const from = external ? work : 'out/mac-standard';
    config.mac.extraFiles = [{ from: join(from, 'bin'), to: 'Helpers' }];
    config.mac.extraResources = [
      { from: join(from, 'licenses'), to: 'MediaToolLicenses' },
      ...(standard ? [{ from: 'out/mac-standard/runtime', to: 'runtime' }] : []),
      { from: 'migrations', to: 'migrations', filter: ['*.sql'] },
    ];
  }
  if (external || standard || process.argv.includes('--extended'))
    config.directories.output = external ? 'dist/external' : standard ? 'dist/standard' : 'dist/extended';
  const file = join(work, 'builder.json');
  writeFileSync(file, JSON.stringify(config));
  execFileSync(resolve('node_modules/.bin/electron-builder'), [...args, '--config', file], { stdio: 'inherit', env });
} finally {
  rmSync(work, { recursive: true, force: true });
}
stagePlayback(localApp);
macNotices(join(localApp, 'Contents/Resources'), 'stage');
await verifyMac(localApp);
