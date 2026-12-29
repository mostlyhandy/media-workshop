import assert from 'node:assert/strict';

// Runtime names from the reviewed Standard build. Keep this independent of configure
// flags, where one wildcard or a newly selected dependency can enable more codecs.
export const reviewedEncoders = [
  'ffv1', 'h264_videotoolbox', 'hevc_videotoolbox', 'mjpeg', 'mpeg2video', 'png', 'rawvideo',
  'libvpx', 'wrapped_avframe', 'aac_at', 'libopus', 'pcm_s16be', 'pcm_s16le', 'pcm_s24le',
  'ass', 'mov_text', 'srt', 'subrip', 'webvtt',
] as const;
export const reviewedDecoders = [
  'bmp', 'dvvideo', 'ffv1', 'gif', 'h264_workshop', 'hevc_workshop', 'mjpeg', 'mpeg1video',
  'mpeg2video', 'png', 'rawvideo', 'tiff', 'vp8', 'vp9', 'webp', 'wrapped_avframe',
  'aac_at', 'alac', 'flac', 'mp2float', 'mp3float', 'opus', 'vorbis',
  'pcm_alaw', 'pcm_alaw_at', 'pcm_bluray', 'pcm_dvd', 'pcm_f16le', 'pcm_f24le', 'pcm_f32be',
  'pcm_f32le', 'pcm_f64be', 'pcm_f64le', 'pcm_lxf', 'pcm_mulaw', 'pcm_mulaw_at', 'pcm_s16be',
  'pcm_s16be_planar', 'pcm_s16le', 'pcm_s16le_planar', 'pcm_s24be', 'pcm_s24daud', 'pcm_s24le',
  'pcm_s24le_planar', 'pcm_s32be', 'pcm_s32le', 'pcm_s32le_planar', 'pcm_s64be', 'pcm_s64le',
  'pcm_s8', 'pcm_s8_planar', 'pcm_sga', 'pcm_u16be', 'pcm_u16le', 'pcm_u24be', 'pcm_u24le',
  'pcm_u32be', 'pcm_u32le', 'pcm_u8', 'pcm_vidc',
  'ssa', 'ass', 'dvdsub', 'pgssub', 'mov_text', 'srt', 'subrip', 'text', 'webvtt',
] as const;

export function codecNames(list: string) {
  const lines = list.trimEnd().split(/\r?\n/);
  const separator = lines.findIndex(line => line.trim() === '------');
  assert.ok(separator >= 0, 'Missing FFmpeg codec table');
  return lines.slice(separator + 1).map(line => {
    const name = /^\s*[VAS][A-Z.]{5}\s+(\S+)/.exec(line)?.[1];
    assert.ok(name, 'Unrecognized FFmpeg codec row: ' + line);
    return name;
  }).sort();
}

export function verifyStandardCodecs(tool: string, list: (option: string) => string) {
  for (const [option, expected] of [['-encoders', reviewedEncoders], ['-decoders', reviewedDecoders]] as const) {
    const actual = codecNames(list(option));
    assert.deepEqual(actual, [...expected].sort(), 'Review ' + tool + ' ' + option + ': ' + actual.join(', '));
  }
  const config = list('-buildconf');
  assert.match(config, /--enable-gpl\b/);
  assert.doesNotMatch(config, /--enable-(?:nonfree|libx26[45])\b/);
}
