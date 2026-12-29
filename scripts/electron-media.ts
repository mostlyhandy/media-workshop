import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import koffi from 'koffi';
import { digest } from './stage-mac-media';

const version = '45.8.2';
const archive = 'ffmpeg-v' + version + '-darwin-arm64.zip';
const url = 'https://github.com/electron/electron/releases/download/v' + version + '/' + archive;
const checksum = '82ad36e0e33d49ca1b8e24f018d0feb74f642c1f8c2f1d3d119a344d2fc1d40c';
const library = '987be5c7e8cb6dc3ec4913f1078b85b5b91d04e53ebce392a9c7a01c3c56d028';
const binary = (app: string) => join(app, 'Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libffmpeg.dylib');

// Install only in the freshly built app. Never mutate the Electron install or a running user's copy.
export function stagePlayback(app: string) {
  assert.equal(readFileSync('node_modules/electron/dist/version', 'utf8').trim(), version, 'Review Electron playback sources');
  assert.equal(JSON.parse(readFileSync('node_modules/electron/checksums.json', 'utf8'))[archive], checksum);
  const cache = resolve('dist/media-prep');
  mkdirSync(cache, { recursive: true });
  const zip = join(cache, archive);
  const temporary = mkdtempSync(join(cache, 'playback-'));
  try {
    const input = join(temporary, archive);
    if (!existsSync(zip)) {
      execFileSync('curl', ['--proto', '=https', '--fail', '--location', '--retry', '2', '--max-time', '120', '-o', input, url]);
      assert.equal(digest(input), checksum, 'Unexpected Electron playback download');
      renameSync(input, zip);
    }
    assert.equal(digest(zip), checksum, 'Unexpected cached Electron playback archive');
    const output = join(temporary, 'libffmpeg.dylib');
    writeFileSync(output, execFileSync('/usr/bin/unzip', ['-p', zip, 'libffmpeg.dylib'], { maxBuffer: 4 * 1024 * 1024 }),
      { flag: 'wx', mode: 0o755 });
    assert.equal(digest(output), library, 'Unexpected playback library');
    execFileSync('/usr/bin/lipo', ['-verify_arch', 'arm64', output]);
    // The first entry for a dylib is its own install name.
    const links = execFileSync('/usr/bin/otool', ['-L', output], { encoding: 'utf8' }).trimEnd().split('\n').slice(1);
    assert.deepEqual(links.map(line => line.trim().split(' ')[0]), ['@loader_path/libffmpeg.dylib', '/usr/lib/libSystem.B.dylib']);
    renameSync(output, binary(app));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

export function verifyPlayback(app: string) {
  const path = binary(app);
  assert.equal(digest(path), library, 'Expected the reviewed unsigned Chromium playback library');
  const ffmpeg = koffi.load(path);
  try {
    // The pinned library exports the public iterator. The first AVCodec field is
    // const char *name. Read it while the library is loaded, after the hash check.
    const next = ffmpeg.func('void *av_codec_iterate(_Inout_ void **opaque)');
    const isDecoder = ffmpeg.func('int av_codec_is_decoder(void *codec)');
    const decoders = [];
    const state = [null];
    for (let codec = next(state); codec; codec = next(state)) {
      const name = koffi.decode(codec, 'const char *');
      assert.equal(isDecoder(codec), 1, 'Unexpected playback encoder: ' + name);
      decoders.push(name);
    }
    assert.deepEqual(decoders.sort(), [
      'flac', 'libopus', 'mp3', 'pcm_alaw', 'pcm_f32le', 'pcm_mulaw', 'pcm_s16be', 'pcm_s16le',
      'pcm_s24be', 'pcm_s24le', 'pcm_s32le', 'pcm_u8', 'vorbis',
    ], 'Review Electron playback decoders');
  } finally {
    ffmpeg.unload();
  }
}
