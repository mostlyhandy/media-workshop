import sharp from 'sharp';
import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { writeDvdImage } from '../src/main/dvdImage';
import { readProfile, standardTools } from '../src/main/mediaProfile';
import { macMediaTools, packagedMacTool } from '../src/main/tools';
import { checkHelper, digest, encoders, sources, standardSources } from './stage-mac-media';
import { codecNames, verifyStandardCodecs } from './codec-inventory';
import { verifyExternal } from './external-package';
import { verifyPlayback } from './electron-media';
import { macNotices } from './mac-notices';

const external = process.argv.includes('--external');
const standard = process.argv.includes('--standard');
export const localApp = resolve('dist', external ? 'external' : standard ? 'standard' : process.argv.includes('--extended') ? 'extended' : '',
  'mac-arm64/Media Workshop.app');

export async function verifyMac(app: string) {
  const resources = join(app, 'Contents/Resources');
  assert.equal(readProfile(resources), external ? 'external' : standard ? 'standard' : 'extended');
  const helpers = external ? ['workshop-apple'] as const : standard ? standardTools : macMediaTools;
  macNotices(resources, 'verify');
  verifyPlayback(app);
  assert.deepEqual(readdirSync(join(app, 'Contents/Helpers')).sort(), [...helpers].sort());
  if (external) verifyExternal(app);
  else verifyHelperNotices(resources);
  function verifyHelperNotices(resources: string) {
    for (const notice of [...(standard ? ['build/workshopdec.c', 'changes.txt',
      'toolchain/COPYRIGHT-library.html', 'toolchain/Apache-2.0.txt', 'toolchain/MIT.txt', 'toolchain/compiler.txt'] :
      ['cdrkit/COPYING', 'cdrtools/CDDL.Schily.txt', 'x264/COPYING']), 'ffmpeg/COPYING.GPLv2',
      'ffmpeg/COPYING.LGPLv2.1', 'dvdauthor/COPYING', 'libdvdread/COPYING', 'libdvdnav/COPYING'])
      assert.ok(readFileSync(join(resources, 'MediaToolLicenses', notice)).length, notice);
    if (!standard) for (const notice of ['dvdauthor.txt', 'leptonica.txt', 'libpng.txt', 'tesseract.txt'])
      assert.ok(readFileSync(join(resources, 'runtime/licenses', notice)).length, notice);
    for (const [staged, packaged] of [
      [standard ? 'out/mac-standard/licenses' : 'out/mac-media/licenses', 'MediaToolLicenses'],
      ['out/mac-subtitles/licenses', 'runtime/licenses'],
    ] as const) {
      if (standard && packaged === 'runtime/licenses') continue;
      for (const file of readdirSync(staged, { recursive: true, encoding: 'utf8' })) {
        const source = join(staged, file);
        if (statSync(source).isFile())
          assert.ok(readFileSync(source).equals(readFileSync(join(resources, packaged, file))), 'Changed notice: ' + file);
      }
    }
  }
  const work = mkdtempSync(resolve('dist/verify-mac-'));
  const env = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: work, LC_ALL: 'C', VIDEO_FORMAT: 'NTSC' };
  function run(name: typeof helpers[number] | 'tar', args: string[], input?: Buffer) {
    return execFileSync(packagedMacTool(name, resources)!, args, {
      cwd: work, env, input, maxBuffer: 16 * 1024 * 1024, timeout: name === 'workshop-apple' && args[0] === 'ocr' ? 600_000 : 60_000, stdio: 'pipe',
    });
  }
  try {
    for (const tool of helpers) checkHelper(packagedMacTool(tool, resources)!);
    const runtime = join(resources, 'runtime');
    if (standard && !external) {
      assert.deepEqual(readdirSync(runtime), ['tools']);
      assert.deepEqual(readdirSync(join(runtime, 'tools')), ['spuunmux']);
      checkHelper(join(runtime, 'tools/spuunmux'));
    }
    if (standard || external) {
      assert.equal(JSON.parse(run('workshop-apple', ['capabilities']).toString()).visionEnglish, true);
      const frame = join(work, 'english.png');
      await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="680" height="130">' +
        '<rect width="680" height="130" fill="white"/><text x="30" y="90" font-family="sans-serif" font-size="64">HELLO WORLD</text></svg>'))
        .png().toFile(frame);
      const reading = JSON.parse(run('workshop-apple', ['ocr', frame, 'eng']).toString());
      assert.match(reading.text, /HELLO WORLD/i);
      assert.ok(reading.confidence > 0 && reading.confidence <= 1);
    } else {
      for (const tool of ['spuunmux', 'tesseract']) checkHelper(join(runtime, 'tools', tool));
      const languages = execFileSync(join(runtime, 'tools/tesseract'), ['--list-langs', '--tessdata-dir', join(runtime, 'tessdata')], {
        cwd: work, env, encoding: 'utf8', timeout: 10_000,
      });
      assert.match(languages, /^eng$/m);
    }
    assert.ok(readFileSync(join(resources, 'migrations/20250117000001_initial_schema.sql'), 'utf8').length);
    if (external) {
      console.log('Verified external edition helper, Vision OCR, playback, notices and absence of bundled media programs.');
      return;
    }
    const manifest = JSON.parse(readFileSync(join(resources, 'MediaToolLicenses/manifest.json'), 'utf8'));
    assert.equal(manifest.components.find((item: { name: string }) => item.name === 'libvpx')?.version,
      '1.17.0', 'Review libvpx-PATENTS against the new archive');
    assert.deepEqual(manifest.sources, standard ? standardSources : sources);
    assert.deepEqual(manifest.binaries, helpers.map(name => ({
      name, unsignedInputSHA256: digest(packagedMacTool(name, resources)!),
    })));
    if (standard) {
      assert.equal(digest(join(runtime, 'tools/spuunmux')), manifest.spuunmux);
      assert.deepEqual(manifest.components.map((component: { name: string }) => component.name), ['opus', 'libvpx', 'libpng']);
    } else {
      const subtitles = JSON.parse(readFileSync(join(runtime, 'licenses/manifest.json'), 'utf8'));
      assert.deepEqual(subtitles.files, ['tools/tesseract', 'tools/spuunmux', 'tessdata/eng.traineddata', 'licenses/build-mac-subtitles.ts']
        .map(file => ({ file, sha256: digest(join(runtime, file)) })));
    }
    const listed = (option: string) => run('ffmpeg', ['-hide_banner', option]).toString();
    if (standard) {
      verifyStandardCodecs('ffmpeg', listed);
      verifyStandardCodecs('ffprobe', option => run('ffprobe', ['-hide_banner', option]).toString());
    } else {
      const expected = Object.values(encoders).flat().map(name => name === 'movtext' ? 'mov_text'
        : name === 'libvpx_vp8' ? 'libvpx' : name);
      assert.deepEqual(codecNames(listed('-encoders')), expected.sort(), 'Review the packaged FFmpeg encoders');
      assert.ok(!codecNames(listed('-decoders')).includes('vvc'));
    }
    assert.deepEqual(listed('-muxers').split('\n').flatMap(line => /^\s+E\s+(\S+)/.exec(line)?.[1] ?? []).sort(),
      ['ass', 'dvd', 'framemd5', 'image2', 'image2pipe', 'matroska', 'mov', 'mp4', 'null', 'ogg',
        'rawvideo', 's16le', 'srt', 'sup', 'vob', 'wav', 'webm', 'webvtt']);
    assert.deepEqual([...new Set(listed('-protocols').split('\n').filter(s => s.startsWith('  ')).map(s => s.trim()))].sort(),
      ['fd', 'file', 'pipe']);
    for (const codec of ['h264', 'hevc']) {
      const file = codec + '.mp4';
      run('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30:d=1',
        '-f', 'lavfi', '-i', 'sine=r=48000:d=1', '-ac', '2', '-c:v', codec + '_videotoolbox',
        '-allow_sw', '0', '-q:v', '72', '-c:a', 'aac_at', '-b:a', '192k', ...(codec === 'hevc' ? ['-tag:v', 'hvc1'] : []), file]);
      const { streams } = JSON.parse(run('ffprobe', ['-v', 'error', '-show_streams', '-count_frames', '-of', 'json', file]).toString());
      assert.equal(streams[0].codec_name, codec);
      assert.equal(streams[0].nb_read_frames, '30');
      assert.equal(streams[1].codec_name, 'aac');
      assert.ok(Number(streams[1].nb_read_frames) > 0);
      if (standard) {
        const path = join(work, file);
        const info = JSON.parse(run('workshop-apple', ['inspect', path]).toString());
        assert.equal(info.width, 640);
        const jpeg = join(work, codec + '.jpg');
        run('workshop-apple', ['frame', path, '500000', '320', jpeg]);
        assert.ok(statSync(jpeg).size > 1000);
        const frames = (seek: boolean) => run('ffmpeg', ['-v', 'error', '-xerror', ...(seek ? ['-ss', '0.5'] : []),
          '-i', file, '-map', '0:v', '-f', 'framemd5', '-']).toString().split('\n')
          .filter(row => row.startsWith('0,')).map(row => row.split(',').at(-1));
        const decoded = frames(false);
        assert.equal(decoded.length, 30);
        assert.deepEqual(frames(true), decoded.slice(15));
      }
    }
    run('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=720x480:r=30000/1001',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '2', '-target', 'ntsc-dvd',
      ...(standard ? ['-c:a', 'pcm_s16be', '-af', 'asetnsamples=n=480:p=0', '-maxrate:v', '8000k'] : []), 'title.mpg']);
    writeFileSync(join(work, 'caption.srt'), '1\n00:00:00,200 --> 00:00:01,300\nWorkshop\n\n');
    writeFileSync(join(work, 'caption.xml'), `<subpictures format="NTSC"><stream>
      <textsub filename="caption.srt" characterset="UTF-8" font="/System/Library/Fonts/Helvetica.ttc"
        fontsize="24" movie-width="720" movie-height="480" movie-fps="29.97" subtitle-fps="29.97"/>
      </stream></subpictures>`);
    if (!standard) writeFileSync(join(work, 'mux.mpg'), run('spumux', ['-m', 'dvd', 'caption.xml'], readFileSync(join(work, 'title.mpg'))));
    run('dvdauthor', ['-o', 'dvd', '-t', standard ? 'title.mpg' : 'mux.mpg']);
    run('dvdauthor', ['-o', 'dvd', '-T']);
    if (standard) await writeDvdImage(join(work, 'dvd'), join(work, 'test.iso'), 'WORKSHOP', 4_700_000_000);
    else run('genisoimage', ['-dvd-video', '-udf', '-o', 'test.iso', 'dvd']);
    const ifo = run('tar', ['-xOf', 'test.iso', 'VIDEO_TS/VIDEO_TS.IFO']);
    assert.equal(ifo.subarray(0, 12).toString(), 'DVDVIDEO-VMG');
    // A mountable UDF filesystem alone does not guarantee DVD-Video order.
    const iso = readFileSync(join(work, 'test.iso'));
    const title = readFileSync(join(work, 'dvd/VIDEO_TS/VTS_01_0.IFO'));
    const video = readFileSync(join(work, 'dvd/VIDEO_TS/VTS_01_1.VOB'));
    const sectors = [iso.indexOf(ifo), iso.lastIndexOf(ifo), iso.indexOf(title),
      iso.indexOf(video), iso.lastIndexOf(title)];
    assert.ok(sectors.every((offset, i) => offset % 2048 === 0 && offset > (sectors[i - 1] ?? 0)),
      'Expected sector-aligned VMG, backup, title IFO, video and title backup');
    const streams = run('ffprobe', ['-v', 'error', '-f', 'dvdvideo', '-title', '1', '-trim', '0',
      '-show_entries', 'stream=codec_name', 'test.iso']).toString();
    assert.match(streams, /mpeg2video/);
    assert.match(streams, standard ? /pcm_dvd/ : /dvd_subtitle/);
    run('ffmpeg', ['-v', 'error', '-f', 'dvdvideo', '-title', '1', '-trim', '0', '-i', 'test.iso',
      '-frames:v', '1', '-f', 'null', '-']);
    if (!standard) run('cdrecord', ['-version']);
    console.log(`Verified ${app} with PATH=${env.PATH} (DVD authoring, ISO extraction and decoding).`);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

if (process.argv[1]?.endsWith('/verify-mac.ts')) await verifyMac(resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? localApp));
