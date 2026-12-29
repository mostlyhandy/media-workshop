import { Effect } from 'effect';
import { runTool } from './tools';

export interface HardwareEncoder {
  name: string;
  args: string[];
}

export function appleEncoder(codec: 'h264' | 'hevc', quality: number): HardwareEncoder {
  return { name: 'VideoToolbox', args: ['-c:v', codec + '_videotoolbox', '-allow_sw', '0', '-q:v', String(quality)] };
}

const candidates: HardwareEncoder[] = process.platform === 'darwin' ? [
  appleEncoder('h264', 65),
] : [
  { name: 'NVENC', args: ['-c:v', 'h264_nvenc', '-rc:v', 'vbr', '-cq:v', '20', '-b:v', '0'] },
  { name: 'Quick Sync', args: ['-c:v', 'h264_qsv', '-global_quality:v', '20'] },
  { name: 'AMF', args: ['-c:v', 'h264_amf', '-rc:v', 'cqp', '-qp_i:v', '20', '-qp_p:v', '20'] },
];

// An encoder listed by FFmpeg may lack a compatible device or driver.
// Require a real encode using the chosen settings before trying the source.
export const findHardwareEncoder = Effect.fn('Workshop.findHardwareEncoder')(function* () {
  for (const encoder of candidates) {
    const result = yield* Effect.result(runTool('ffmpeg', [
      '-nostdin', '-v', 'error', '-xerror', '-f', 'lavfi', '-i', 'color=s=640x360:r=25:d=0.2',
      ...encoder.args, '-frames:v', '3', '-f', 'null', '-',
    ], { timeoutMs: 10_000 }));
    if (result._tag === 'Success') return encoder;
  }
});
