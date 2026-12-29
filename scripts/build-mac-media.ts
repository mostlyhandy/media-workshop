import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { installAppleDecoders } from './apple-decoders';
import { standardDecoders, standardEncoders, standardOutput, brew, digest, encoders, sources as archives, stage } from './stage-mac-media';

if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('Use an Apple Silicon Mac.');
// The test suite generates DV, MPEG-4 and transport stream originals.
// Build the fixture tools separately so packaging cannot select them.
const fixtures = process.argv.includes('--fixtures');
const standard = process.argv.includes('--standard');
if (fixtures && standard) throw new Error('Fixture encoders cannot be packaged.');
const cache = resolve('dist/media-prep');
if (/\s/.test(cache)) throw new Error('FFmpeg requires a build path without whitespace.');
mkdirSync(cache, { recursive: true });
const work = mkdtempSync(join(cache, 'build-'));
process.on('exit', () => rmSync(work, { recursive: true, force: true }));
const ffmpeg = join(work, 'ffmpeg-9.0.2');
const reader = join(work, 'libdvdread-7.1.1');
const dvd = join(work, 'dvdauthor');
const libs = join(work, 'static');
const env = {
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin:' + brew + '/pkgconf/bin:/opt/homebrew/bin', LC_ALL: 'C',
  PKG_CONFIG_LIBDIR: libs, MACOSX_DEPLOYMENT_TARGET: '27.0',
};
function run(cwd: string, command: string, args: string[], extra = {}) {
  execFileSync(command, args, { cwd, env: { ...env, ...extra }, stdio: 'inherit' });
}
mkdirSync(libs);
for (const [file, [url, sha256]] of Object.entries(archives)) {
  if (standard && file.startsWith('cdr')) continue;
  const archive = join(cache, file);
  if (!existsSync(archive)) {
    run(work, 'curl', ['--fail', '--location', '--proto', '=https', '--retry', '2', '-o', file, url]);
    if (digest(join(work, file)) !== sha256) throw new Error(`Incorrect download checksum for ${file}`);
    renameSync(join(work, file), archive);
  }
  if (digest(archive) !== sha256)
    throw new Error(`Incorrect checksum for ${file}`);
  run(work, 'tar', ['xf', archive]);
}

// Debian's GPL fork preserves DVD-Video sector ordering. Build the file writer
// without SCSI transports, Linux librt or libmagic from the build machine.
if (!standard) {
  const kit = join(work, 'cdrkit-1.1.11');
  const patches = join(work, 'debian/patches');
  for (const patch of readFileSync(join(patches, 'series'), 'utf8').trim().split('\n')) {
    run(kit, 'patch', ['-f', '-p1', '-i', join(patches, patch)]);
  }
  const cmake = join(kit, 'genisoimage/CMakeLists.txt');
  const writer = readFileSync(cmake, 'utf8')
    .replace(' -DUSE_SCG ', ' ')
    .replace(' rock.c scsi.c ', ' rock.c ')
    .replace('ADD_EXECUTABLE (genisoimage ', 'LIST(REMOVE_ITEM EXTRA_LIBS "usal" "-lrt")\nADD_EXECUTABLE (genisoimage ');
  writeFileSync(cmake, '# Media Workshop, 2026-12-27: macOS file-only build.\n' + writer);
  writeFileSync(join(kit, 'include/endian.h'), '#include <machine/endian.h>\n');
  run(kit, 'cmake', ['-S', '.', '-B', 'build', '-DCMAKE_BUILD_TYPE=Release', '-DUSE_MAGIC=OFF',
    '-DCMAKE_C_FLAGS=-fcommon -D__THROW=']);
  run(kit, 'cmake', ['--build', 'build', '--target', 'genisoimage', '-j4']);
}

run(dvd, './configure', ['--disable-dvdunauthor'], {
  // Debug paths affect the Mach-O UUID even when stripped after linking.
  CFLAGS: '-O2',
  ac_cv_prog_MAGICKCONFIG: '',
  // The upstream configure check requires the headers even without spumux.
  FREETYPECONFIG: join(brew, 'freetype/bin/freetype-config'),
  CPPFLAGS: `-I${brew}/freetype/include/freetype2`,
  LIBPNG_CFLAGS: `-I${brew}/libpng/include`,
  LIBPNG_LIBS: `${brew}/libpng/lib/libpng.a -lz`,
});
run(dvd, 'make', ['-C', 'src', '-j2', 'dvdauthor', standard ? 'spuunmux' : 'spumux',
  `FREETYPE_LIBS=${brew}/freetype/lib/libfreetype.a ${brew}/brotli/lib/libbrotlidec.a ` +
  `${brew}/brotli/lib/libbrotlicommon.a ${brew}/libpng/lib/libpng.a -lhvf -lz -lbz2`]);

// Homebrew's reader links libdvdcss. Build only the file reader, without the optional runtime loader.
const input = join(reader, 'src/dvd_input.c');
const original = readFileSync(input, 'utf8');
const patched = original.replace('dvdcss_library = dlopen(CSS_LIB, RTLD_LAZY);',
  'dvdcss_library = NULL; /* Media Workshop, 2026-12-27: disable the optional CSS loader. */');
if (original === patched) throw new Error('Review the DVD reader source change.');
writeFileSync(input, patched);
writeFileSync(join(reader, 'config.h'), `#define PACKAGE_VERSION "7.1.1"
#define HAVE_DIRENT_H 1
#define HAVE_SYS_PARAM_H 1
#define HAVE_LIMITS_H 1
#define HAVE_STATIC_ASSERT 1
#define HAVE_STRERROR_R 1
#define HAVE_DECL_STRERROR_R 1
#define HAVE_DLFCN_H 1
#define UNUSED __attribute__((unused))
`);
writeFileSync(join(reader, 'src/dvdread/version.h'), readFileSync(join(reader, 'src/dvdread/version.h.in'), 'utf8')
  .replaceAll('@DVDREAD_VERSION_MAJOR@', '7').replaceAll('@DVDREAD_VERSION_MINOR@', '1').replaceAll('@DVDREAD_VERSION_MICRO@', '1'));
const sources = [...readdirSync(join(reader, 'src')).filter(name => name.endsWith('.c')), 'file/file_posix.c'];
run(reader, 'clang', ['-c', '-O2', '-std=c11', '-I.', '-Isrc', '-Isrc/dvdread', ...sources.map(file => 'src/' + file)]);
run(reader, 'libtool', ['-static', '-o', join(libs, 'libdvdread.a'), ...readdirSync(reader).filter(name => name.endsWith('.o'))]);

// Compile navigation against the very same reader we ship, with no system DVD libraries.
const nav = join(work, 'libdvdnav-7.0.0');
writeFileSync(join(nav, 'src/dvdnav/version.h'), readFileSync(join(nav, 'src/dvdnav/version.h.in'), 'utf8')
  .replaceAll('@DVDNAV_MAJOR@', '7').replaceAll('@DVDNAV_MINOR@', '0').replaceAll('@DVDNAV_SUB@', '0'));
const features = ['DLFCN_H', 'INTTYPES_H', 'MEMORY_H', 'STDINT_H', 'STDLIB_H', 'STRINGS_H',
  'STRING_H', 'SYS_STAT_H', 'SYS_TYPES_H', 'UNISTD_H', 'GETTIMEOFDAY'];
writeFileSync(join(nav, 'config.h'), '#define VERSION "7.0.0"\n' +
  features.map(name => '#define HAVE_' + name + ' 1\n').join(''));
const navFiles = ['src', 'src/vm'].flatMap(dir => readdirSync(join(nav, dir))
  .filter(name => name.endsWith('.c')).map(name => join(dir, name)));
run(nav, 'clang', ['-c', '-O2', '-DHAVE_CONFIG_H', '-DDVDNAV_API_EXPORT', '-I.', '-Isrc',
  '-Isrc/dvdnav', '-I' + join(reader, 'src'), ...navFiles]);
run(nav, 'libtool', ['-static', '-o', join(libs, 'libdvdnav.a'), ...readdirSync(nav).filter(name => name.endsWith('.o'))]);
writeFileSync(join(libs, 'dvdnav.pc'), `Name: libdvdnav
Description: DVD navigation
Version: 7.0.0
Requires.private: dvdread >= 6.0.0
Libs: -L${libs} -ldvdnav
Cflags: -I${nav}/src
`);

for (const [name, pkg] of Object.entries({ libvpx: 'vpx', opus: 'opus', x264: 'x264' })) {
  if (standard && name === 'x264') continue;
  const lib = join(brew, name, 'lib');
  copyFileSync(join(lib, `lib${pkg}.a`), join(libs, `lib${pkg}.a`));
  const pc = readFileSync(join(lib, 'pkgconfig', pkg + '.pc'), 'utf8');
  writeFileSync(join(libs, pkg + '.pc'), pc.replace(/^prefix=.*$/m, 'prefix=' + join(brew, name))
    .replace(/-L\S+/g, '-L' + libs));
}
writeFileSync(join(libs, 'dvdread.pc'), `Name: libdvdread
Description: DVD file reader
Version: 7.1.1
Libs: -L${libs} -ldvdread
Cflags: -I${reader}/src
`);
if (standard) installAppleDecoders(ffmpeg);
run(ffmpeg, './configure', [
  '--disable-autodetect', '--disable-doc', '--disable-debug', '--disable-ffplay',
  '--disable-network', '--disable-devices', '--enable-indev=lavfi',
  '--disable-protocols', '--enable-protocol=file,pipe,fd',
  '--disable-encoders', '--enable-encoder=' + (standard ? standardEncoders : Object.values(encoders).flat()).join(',') +
    (fixtures ? ',mpeg4,dvvideo,aac' : ''),
  '--disable-muxers', '--enable-muxer=ass,framemd5,image2,image2pipe,matroska,mov,mp4,mpeg2dvd,mpeg2vob,' +
    'null,ogg,pcm_s16le,rawvideo,srt,sup,wav,webm,webvtt' + (fixtures ? ',avi,mpegts' : ''),
  '--disable-decoder=vvc', '--disable-parser=vvc', '--disable-demuxer=vvc', '--disable-muxer=vvc',
  '--enable-zlib', '--enable-bzlib', '--enable-iconv', '--extra-libs=-liconv', '--enable-videotoolbox', '--enable-audiotoolbox',
  '--enable-gpl', '--enable-libdvdnav', '--enable-libdvdread', '--enable-libvpx',
  ...(standard ? ['--disable-hwaccels', '--disable-decoders', '--enable-decoder=' + standardDecoders.join(',')] : ['--enable-libx264']), '--enable-libopus', '--pkg-config-flags=--static',
]);
run(ffmpeg, 'make', ['-j4', 'ffmpeg', 'ffprobe']);
stage(work, standard ? standardOutput : fixtures ? resolve('out/mac-fixtures') : undefined);
