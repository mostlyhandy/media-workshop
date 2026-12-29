import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { macMediaTools, standardTools } from '../src/main/mediaProfile';

export const sources = {
  'libdvdnav-7.0.0.tar.xz': ['https://download.videolan.org/pub/videolan/libdvdnav/7.0.0/libdvdnav-7.0.0.tar.xz', 'a2a18f5ad36d133c74bf9106b6445806fa253b09141a46392550394b647b221e'],
  'cdrkit.tar.gz': ['https://deb.debian.org/debian/pool/main/c/cdrkit/cdrkit_1.1.11.orig.tar.gz', 'd1c030756ecc182defee9fe885638c1785d35a2c2a297b4604c0e0dcc78e47da'],
  'cdrkit-debian.tar.xz': ['https://deb.debian.org/debian/pool/main/c/cdrkit/cdrkit_1.1.11-5.debian.tar.xz', '938a25278f3f3c172870bf6656eab9d8d3e7c00f11aaea26479e9a94896c1f8f'],
  'ffmpeg.tar.xz': ['https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz', '8c3850283eb25fa026482078a04051e0be17347b09ef81a0849bec15a96e002e'],
  'libdvdread.tar.xz': ['https://download.videolan.org/pub/videolan/libdvdread/7.1.1/libdvdread-7.1.1.tar.xz', 'a0d47876548bec806774bbf8dbf20bb19ba139464383156b32eb8e59915b90a9'],
  'dvd.tar.gz': ['https://downloads.sourceforge.net/project/dvdauthor/dvdauthor-0.7.2.tar.gz', '3020a92de9f78eb36f48b6f22d5a001c47107826634a785a62dfcd080f612eb7'],
  'cdrtools.tar.gz': ['https://downloads.sourceforge.net/project/cdrtools/alpha/cdrtools-3.02a09.tar.gz', 'c7e4f732fb299e9b5d836629dadf5512aa5e6a5624ff438ceb1d056f4dcb07c2'],
} as const;

// FFmpeg's configure names are not always the same as its runtime labels.
export const encoders = {
  video: ['ffv1', 'h264_videotoolbox', 'hevc_videotoolbox', 'libvpx_vp8', 'libx264',
    'mjpeg', 'mpeg2video', 'png', 'rawvideo', 'wrapped_avframe'],
  audio: ['aac_at', 'ac3', 'libopus', 'mp2', 'pcm_s16be', 'pcm_s16le', 'pcm_s24le'],
  subtitle: ['ass', 'movtext', 'srt', 'subrip', 'webvtt'],
};

export const standardEncoders = Object.values(encoders).flat().filter(name => !['libx264', 'ac3', 'mp2'].includes(name));
export const standardDecoders = [
  'h264_workshop', 'hevc_workshop', 'aac_at', 'ffv1', 'vp8', 'vp9', 'mpeg1video', 'mpeg2video',
  'dvvideo', 'rawvideo', 'wrapped_avframe', 'mjpeg', 'png', 'bmp', 'gif', 'tiff', 'webp',
  'pcm_*', 'flac', 'alac', 'mp3float', 'mp2float', 'opus', 'vorbis',
  'ass', 'ssa', 'srt', 'subrip', 'movtext', 'dvdsub', 'pgssub', 'webvtt', 'text',
];
export const standardOutput = resolve('out/mac-standard');
export const standardSources = Object.fromEntries(Object.entries(sources).filter(([key]) => !key.startsWith('cdr')));

export const brew = process.env.WORKSHOP_MEDIA_PREFIX ?? '/opt/homebrew/opt';
if (!/^\/[A-Za-z0-9_./-]+$/.test(brew)) throw new Error('Use an absolute media dependency prefix without spaces.');
export const output = resolve('out/mac-media');
export const digest = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

export function checkHelper(path: string) {
  execFileSync('/usr/bin/lipo', ['-verify_arch', 'arm64', path]);
  const links = execFileSync('/usr/bin/otool', ['-L', path], { encoding: 'utf8' }).trimEnd().split('\n').slice(1);
  if (!links.length || links.some(line => !/^\s+\/(System\/Library|usr\/lib)\//.test(line)))
    throw new Error(`Unexpected runtime dependency in ${path}: ${links.join('\n')}`);
}

export function stage(work: string, destination = output) {
  const standard = destination === standardOutput;
  const prepared = join(work, 'prepared');
  const bin = join(prepared, 'bin');
  const notices = join(prepared, 'licenses');
  mkdirSync(bin, { recursive: true });
  mkdirSync(notices, { recursive: true });
  const ffmpeg = join(work, 'ffmpeg-9.0.2');
  const dvd = join(work, 'dvdauthor');
  const kit = join(work, 'cdrkit-1.1.11');
  const cdrtools = join(brew, 'cdrtools');
  if (!standard && basename(realpathSync(cdrtools)) !== '3.02a09') throw new Error('Review the new cdrtools source and licenses.');
  const paths = { 'workshop-apple': resolve('out/apple'), ffmpeg, ffprobe: ffmpeg, dvdauthor: join(dvd, 'src'), spumux: join(dvd, 'src'),
    genisoimage: join(kit, 'build/genisoimage'), cdrecord: join(cdrtools, 'bin') };
  const binaries = (standard ? standardTools : macMediaTools).map(name => {
    const path = join(bin, name);
    copyFileSync(join(paths[name], name), path);
    // Strip build paths and timestamps from our locally compiled binaries only.
    if (name === 'dvdauthor' || name === 'spumux' || name === 'genisoimage')
      execFileSync('/usr/bin/strip', ['-S', path]);
    checkHelper(path);
    return { name, unsignedInputSHA256: digest(path) };
  });
  function include(name: string, folder: string, ...files: string[]) {
    mkdirSync(join(notices, name), { recursive: true });
    for (const file of files)
      copyFileSync(join(folder, file), join(notices, name, file.replace(/^\.brew\//, '').replaceAll('/', '-')));
  }
  include('ffmpeg', ffmpeg, 'LICENSE.md', 'COPYING.GPLv2', 'COPYING.LGPLv2.1');
  include('libdvdread', join(work, 'libdvdread-7.1.1'), 'AUTHORS', 'COPYING');
  include('libdvdnav', join(work, 'libdvdnav-7.0.0'), 'COPYING');
  include('dvdauthor', dvd, 'AUTHORS', 'COPYING');
  if (!standard) {
    include('cdrkit', kit, 'COPYING', 'FORK', 'ABOUT');
    include('cdrkit', join(work, 'debian'), 'copyright', 'patches/series');
    include('cdrtools', join(work, 'cdrtools-3.02'), 'CDDL.Schily.txt', 'GPL-2.0.txt',
      'LGPL-2.1.txt', 'cdrecord/COPYING');
  }
  const components = Object.entries({
    x264: ['COPYING', 'lib/libx264.a'],
    opus: ['COPYING', 'lib/libopus.a'], libvpx: ['LICENSE', 'lib/libvpx.a'],
    libpng: ['LICENSE', 'lib/libpng.a'], freetype: ['LICENSE.TXT', 'lib/libfreetype.a'],
    brotli: ['LICENSE', 'lib/libbrotlidec.a', 'lib/libbrotlicommon.a'], cdrtools: ['COPYING'],
  } as const).filter(([name]) => !standard || !['x264', 'cdrtools', 'brotli', 'freetype'].includes(name)).map(([name, [license, ...files]]) => {
    const dir = realpathSync(join(brew, name));
    include(name, dir, license, '.brew/' + name + '.rb');
    return { name, version: basename(dir), inputs: files.map(file => ({ file, sha256: digest(join(dir, file)) })) };
  });
  include('build', 'scripts', 'build-mac-media.ts', 'stage-mac-media.ts');
  copyFileSync('packaging/MEDIA-TOOLS.md', join(notices, 'README.md'));
  if (standard) {
    include('toolchain', 'out/apple', 'COPYRIGHT-library.html', 'MIT.txt', 'Apache-2.0.txt', 'compiler.txt');
    include('build', 'scripts', 'apple-decoders.ts', 'build-apple.ts');
    include('build', 'native/video', 'workshopdec.c');
    include('build', 'native/apple', 'adapter.m', 'main.rs');
    const runtime = join(prepared, 'runtime/tools');
    mkdirSync(runtime, { recursive: true });
    const tool = join(runtime, 'spuunmux');
    copyFileSync(join(dvd, 'src/spuunmux'), tool);
    execFileSync('/usr/bin/strip', ['-S', tool]);
    checkHelper(tool);
    writeFileSync(join(notices, 'changes.txt'), 'Media Workshop, 2026-12-29. Added VideoToolbox decoders to FFmpeg configure, libavcodec/Makefile and allcodecs.c. See build/apple-decoders.ts and workshopdec.c. Disabled the optional CSS loader in libdvdread.\n');
  }
  writeFileSync(join(notices, 'manifest.json'), JSON.stringify({
    profile: standard ? 'standard' : 'extended', sources: standard ? standardSources : sources, components, binaries,
    ...(standard ? { spuunmux: digest(join(prepared, 'runtime/tools/spuunmux')) } : {}),
  }, null, 2) + '\n');
  mkdirSync(dirname(destination), { recursive: true });
  if (existsSync(destination)) renameSync(destination, join(work, 'previous'));
  renameSync(prepared, destination);
}
