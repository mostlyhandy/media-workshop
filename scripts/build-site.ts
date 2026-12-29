import { strict as assert } from 'node:assert';
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { version } from '../package.json';

const local = process.argv.includes('--local');
const output = resolve(local ? 'dist/preview' : 'dist/site');
mkdirSync(output, { recursive: true });
for (const file of ['style.css', 'tour.js']) copyFileSync(join('site', file), join(output, file));
for (const image of ['burn.webp', 'designs.webp', 'playback.webp'])
  copyFileSync(join('docs/images', image), join(output, image));
copyFileSync('packaging/icon.png', join(output, 'icon.png'));
let html = readFileSync('site/index.html', 'utf8');
if (local) {
  // Private release rehearsal only. Never turn a preview build into public download links.
  assert.match(version, /^\d+\.\d+\.\d+-beta\.\d+$/);
  const name = 'Media-Workshop-' + version + '-arm64';
  const downloads = '<div id="install"><a class="primary" download href="downloads/' + name +
    '.dmg">↓ Download for Mac</a><small>Private preview · Apple Silicon · macOS 27+</small>' +
    '<small>Beta ' + version + ' · <a download href="downloads/' + name +
    '.zip">ZIP</a> · <a href="downloads/SHA256SUMS">Checksums</a> · ' +
    '<a download href="downloads/Media-Workshop-' + version + '-source.zip">Source</a></small></div>';
  assert.ok(html.includes('<div id="install">'));
  html = html.replace(/<div id="install">[\s\S]*?<\/div>/, downloads);
}
writeFileSync(join(output, 'index.html'), html);
await sharp('packaging/installer.svg').png().toFile('dist/installer.png');
console.log(output);
