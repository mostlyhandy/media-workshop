import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { brew, checkHelper, digest, sources } from './stage-mac-media';

if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Use an Apple Silicon Mac.');
const archives = {
  'dvd.tar.gz': sources['dvd.tar.gz'],
  'leptonica.tar.gz': ['https://github.com/DanBloomberg/leptonica/releases/download/1.87.0/leptonica-1.87.0.tar.gz',
    'c73363397f96eb1295602bf44d708a994ad42046c791bf03ea0505d829bdb6a7'],
  'tesseract.tar.gz': ['https://github.com/tesseract-ocr/tesseract/archive/refs/tags/5.5.3.tar.gz',
    '9218e62793116d42a9f6d14cd9348518b27f382096eea3d0f2d1a24616bb5884'],
} as const;
const cache = resolve('dist/media-prep');
mkdirSync(cache, { recursive: true });
const work = mkdtempSync(join(cache, 'ocr-'));
process.on('exit', () => rmSync(work, { recursive: true, force: true }));
const stage = join(work, 'prepared');
const prefix = join(work, 'deps');
const lept = join(work, 'leptonica-1.87.0');
const tess = join(work, 'tesseract-5.5.3');
const dvd = join(work, 'dvdauthor');
const png = join(brew, 'libpng');
const env = {
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin', LC_ALL: 'C', MACOSX_DEPLOYMENT_TARGET: '27.0',
  PKG_CONFIG_LIBDIR: join(prefix, 'lib/pkgconfig'), CFLAGS: '-O2', CXXFLAGS: '-O2',
};
function run(cwd: string, program: string, args: string[], extra = {}) {
  execFileSync(program, args, { cwd, env: { ...env, ...extra }, stdio: 'inherit' });
}

for (const [file, [url, sha]] of Object.entries(archives)) {
  const path = join(cache, file);
  if (!existsSync(path)) {
    run(work, 'curl', ['--fail', '--location', '--proto', '=https', '--retry', '2', '-o', file, url]);
    if (digest(join(work, file)) !== sha) throw new Error('Incorrect checksum for ' + file);
    renameSync(join(work, file), path);
  }
  if (digest(path) !== sha) throw new Error('Incorrect checksum for ' + file);
  run(work, 'tar', ['xf', path]);
}
const pngLibs = join(png, 'lib/libpng.a') + ' -lz';
run(dvd, './configure', ['--disable-dvdunauthor'], {
  LIBPNG_CFLAGS: '-I' + png + '/include', LIBPNG_LIBS: pngLibs,
  CPPFLAGS: '-I' + brew + '/freetype/include/freetype2',
});
run(dvd, 'make', ['-C', 'src', '-j2', 'spuunmux']);
// Only the PNG decoder is needed for prepared frames. Avoid optional network,
// archive and display dependencies in the signed helper.
mkdirSync(join(prefix, 'lib'), { recursive: true });
copyFileSync(join(png, 'lib/libpng.a'), join(prefix, 'lib/libpng.a'));
run(lept, './configure', ['--prefix=' + prefix, '--disable-shared', '--disable-programs', '--without-jpeg',
  '--without-giflib', '--without-libtiff', '--without-libwebp', '--without-libwebpmux', '--without-libopenjpeg'],
  { CPPFLAGS: '-I' + png + '/include', LDFLAGS: '-L' + prefix + '/lib' });
run(lept, 'make', ['-j4', 'install']);
run(tess, './autogen.sh', []);
run(tess, './configure', ['--prefix=' + prefix, '--disable-shared', '--disable-graphics', '--disable-legacy',
  '--disable-doc', '--without-curl', '--without-archive', '--disable-tessdata-prefix'],
  { CPPFLAGS: '-I' + prefix + '/include -DTESSERACT_DISABLE_DEBUG_FONTS', LIBS: pngLibs });
run(tess, 'make', ['-j4', 'tesseract']);
for (const dir of ['tools', 'tessdata', 'licenses']) mkdirSync(join(stage, dir), { recursive: true });
copyFileSync(join(tess, 'tesseract'), join(stage, 'tools/tesseract'));
copyFileSync(join(dvd, 'src/spuunmux'), join(stage, 'tools/spuunmux'));
for (const name of ['tesseract', 'spuunmux']) checkHelper(join(stage, 'tools', name));
const english = join(stage, 'tessdata/eng.traineddata');
copyFileSync(join(brew, 'tesseract/share/tessdata/eng.traineddata'), english);
if (digest(english) !== '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2')
  throw new Error('Review the new Tesseract English language data.');
copyFileSync(join(tess, 'LICENSE'), join(stage, 'licenses/tesseract.txt'));
copyFileSync(join(lept, 'leptonica-license.txt'), join(stage, 'licenses/leptonica.txt'));
copyFileSync(join(dvd, 'COPYING'), join(stage, 'licenses/dvdauthor.txt'));
copyFileSync(join(png, 'LICENSE'), join(stage, 'licenses/libpng.txt'));
copyFileSync('scripts/build-mac-subtitles.ts', join(stage, 'licenses/build-mac-subtitles.ts'));
const files = ['tools/tesseract', 'tools/spuunmux', 'tessdata/eng.traineddata', 'licenses/build-mac-subtitles.ts'];
writeFileSync(join(stage, 'licenses/manifest.json'), JSON.stringify({ archives,
  english: 'https://github.com/tesseract-ocr/tessdata_fast/blob/4.1.0/eng.traineddata',
  files: files.map(file => ({ file, sha256: digest(join(stage, file)) })) }, null, 2) + '\n');
const output = resolve('out/mac-subtitles');
if (existsSync(output)) renameSync(output, join(work, 'previous'));
renameSync(stage, output);
console.log('Prepared offline subtitle helpers.');
