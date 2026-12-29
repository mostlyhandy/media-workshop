import { Effect } from 'effect';
import { join } from 'node:path';
import { montageTiming, resolveShot, validSequence, type MenuSequence } from '$lib/menuSequence';
import { seconds } from '$lib/dvd';
import type { AuthoringContext, MenuSource } from './menu';
import { fileInput } from './media';
import { runTool } from './tools';
import { AuthoringError } from './errors';

// Work from the authored, trimmed titles. Never read past a cut in an original.
// Repeat the head as a separate short input so the last dissolve meets frame zero.
export const renderMontage = Effect.fn('MenuMontage.render')(function* (
  sequence: MenuSequence,
  durationUs: number,
  sources: ReadonlyMap<string, MenuSource>,
  stem: string,
  height: number,
  rate: string,
  ctx: AuthoringContext,
) {
  if (!validSequence(sequence) || !sequence.shots?.length)
    return yield* new AuthoringError({ message: 'Choose at least one playable montage shot.' });
  const { slot, fade, join: transition } = montageTiming(sequence, durationUs / 1e6);
  const clips = fade ? [...sequence.shots, sequence.shots[0]!] : sequence.shots;
  const inputs: string[] = [],
    filters: string[] = [];
  for (const [i, shot] of clips.entries()) {
    const source = sources.get(shot.filmId);
    const at = resolveShot(source?.timeline, shot);
    if (!source || at == null)
      return yield* new AuthoringError({
        message: 'A montage frame was trimmed away. Choose another starting point.',
      });
    const before = Math.max(0, at - 2_000_000);
    const length = i === sequence.shots.length ? fade + 0.15 : slot + fade;
    inputs.push(...(before ? ['-ss', seconds(before)] : []), '-threads', '1', ...fileInput(source.file));
    filters.push(
      `[${i}:V:0]trim=start=${seconds(at - before)},setpts=PTS-STARTPTS,fps=${rate},` +
        `scale=720:${height},setsar=1,format=yuv444p,tpad=stop_mode=clone:stop_duration=${length + 0.2},` +
        `trim=duration=${length + 0.001},setpts=PTS-STARTPTS[s${i}]`,
    );
  }
  let current = 's0';
  if (!fade && clips.length > 1) {
    filters.push(clips.map((_, i) => `[s${i}]`).join('') + `concat=n=${clips.length}:v=1:a=0[roll]`);
    current = 'roll';
  } else if (fade) {
    const mode = transition === 'wipe' ? 'wipeleft' : transition === 'black' ? 'fadeblack' : 'fade';
    for (let i = 1; i < clips.length; i++) {
      filters.push(
        `[${current}][s${i}]xfade=transition=${mode}:duration=${fade}:offset=${i * slot}[roll${i}]`,
      );
      current = 'roll' + i;
    }
  }
  filters.push(
    `[${current}]trim=start=${fade},setpts=PTS-STARTPTS,fps=${rate},tpad=stop_mode=clone:stop_duration=0.3,format=yuv420p[loop]`,
  );
  const file = join(ctx.work, stem + '-loop.mkv');
  yield* runTool(
    'ffmpeg',
    [
      '-nostdin',
      '-v',
      'error',
      '-filter_complex_threads',
      '2',
      ...inputs,
      '-filter_complex',
      filters.join(';'),
      '-map',
      '[loop]',
      '-an',
      '-t',
      seconds(durationUs),
      '-c:v',
      'ffv1',
      '-threads',
      '2',
      file,
    ],
    ctx,
  );
  return file;
});
