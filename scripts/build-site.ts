import { strict as assert } from 'node:assert';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { parseRelease, releasesPage } from '../src/main/updates';
import { version } from '../package.json';

const local = process.argv.includes('--local');
const release = process.argv.includes('--release');
assert.ok(!(local && release), 'Choose one download destination');
const output = resolve(local ? 'dist/preview' : release ? 'dist/release-site' : 'dist/site');
mkdirSync(output, { recursive: true });
for (const file of ['style.css', 'tour.js']) copyFileSync(join('site', file), join(output, file));
for (const image of ['burn.webp', 'designs.webp', 'playback.webp'])
  copyFileSync(join('docs/images', image), join(output, image));
copyFileSync('packaging/icon.png', join(output, 'icon.png'));
let html = readFileSync('site/index.html', 'utf8');
if (local || release) {
  const parsed = parseRelease(version);
  assert.ok(parsed && parsed.channel !== 'stable');
  const base = local ? 'downloads/' : releasesPage + '/download/v' + version + '/';
  const name = base + 'Media-Workshop-' + version;
  const downloads = '<div id="install"><a class="primary" download href="' + name +
    '-arm64.dmg">↓ Download for Mac</a><small>' + (local ? 'Private preview · ' : '') +
    'Apple Silicon · macOS 27+</small><small>' + version + ' · <a download href="' + name +
    '-arm64.zip">ZIP</a> · <a href="' + base + 'SHA256SUMS">Checksums</a> · ' +
    '<a download href="' + name + '-source.zip">Source &amp; licenses</a></small>' +
    (release ? '<small><a href="' + releasesPage + '/tag/v' + version + '">Release notes and limitations</a></small>' : '') +
    '</div>';
  assert.ok(html.includes('<div id="install">'));
  html = html.replace(/<div id="install">[\s\S]*?<\/div>/, downloads);
}
writeFileSync(join(output, 'index.html'), html);
await sharp('packaging/installer.svg').png().toFile('dist/installer.png');
console.log(output);
