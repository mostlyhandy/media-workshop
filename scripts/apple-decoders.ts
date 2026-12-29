import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// FFmpeg discovers codecs from allcodecs.c before it resolves configure options.
// The two adapters share a translation unit and use only the parameter-set readers.
export function installAppleDecoders(ffmpeg: string): void {
  if (readFileSync(join(ffmpeg, 'RELEASE'), 'utf8').trim() !== '9.0.2')
    throw new Error('Review the Apple decoders against the new FFmpeg source.');

  function insertBefore(file: string, anchor: string, lines: string) {
    const path = join(ffmpeg, file);
    const source = readFileSync(path, 'utf8');
    if (source.includes(lines + anchor)) return;
    if (source.split(anchor).length !== 2)
      throw new Error(`Unexpected FFmpeg decoder registration in ${file}`);
    writeFileSync(path, source.replace(anchor, lines + anchor));
  }

  insertBefore('configure', 'h264_videotoolbox_encoder_deps=', `h264_workshop_decoder_deps="videotoolbox"
hevc_workshop_decoder_deps="videotoolbox"
h264_workshop_decoder_select="h264parse hevcparse hevc_sei"
hevc_workshop_decoder_select="h264parse hevcparse hevc_sei"
`);
  insertBefore('libavcodec/allcodecs.c', 'extern const FFCodec ff_h264_decoder;', `extern const FFCodec ff_h264_workshop_decoder;
extern const FFCodec ff_hevc_workshop_decoder;
`);
  insertBefore('libavcodec/Makefile', 'OBJS-$(CONFIG_H264_DECODER)', `OBJS-$(CONFIG_H264_WORKSHOP_DECODER)   += workshopdec.o
OBJS-$(CONFIG_HEVC_WORKSHOP_DECODER)   += workshopdec.o
`);
  copyFileSync(new URL('../native/video/workshopdec.c', import.meta.url), join(ffmpeg, 'libavcodec/workshopdec.c'));
}
