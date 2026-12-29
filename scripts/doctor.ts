import { tool } from '../src/main/subtitles/process';
import { Effect } from 'effect';
import { findSubtitleFont, resolveTool, runTool, ToolRunner, type Tool } from '../src/main/tools';

let failed = false;
function report(label: string, ok: boolean) {
  console.log(ok ? 'OK     ' : 'Missing', label);
  if (!ok) failed = true;
}

async function installed(label: string, candidates: Tool[]) {
  for (const name of candidates) {
    if (await resolveTool(name)) {
      report(label + ' (' + name + ')', true);
      return;
    }
  }
  report(label + ' — install ' + candidates.join(' or '), false);
}

// Query the same executables the app uses. Do not open a project or a drive.
async function capabilities(tool: 'ffmpeg' | 'ffprobe', list: '-demuxers' | '-encoders', names: string[]) {
  const output = await Effect.runPromise(runTool(tool, ['-hide_banner', list], { timeoutMs: 10_000 }).pipe(
    Effect.provide(ToolRunner.live),
    Effect.map(({ stdout }) => stdout),
    Effect.catch(() => Effect.succeed('')),
  ));
  const available = new Set(output.split('\n').map(row => row.trim().split(/\s+/)[1]));
  for (const name of names) report(tool + ' ' + name, available.has(name));
}

console.log('Media Workshop · full DVD test prerequisites');
await installed('Media tools', ['ffmpeg']);
await installed('Stream inspection', ['ffprobe']);
await capabilities('ffmpeg', '-encoders', ['libx264', 'aac', 'libvpx', 'libopus', 'mpeg2video', 'ac3', 'dvvideo', 'mpeg4']);
for (const name of ['ffmpeg', 'ffprobe'] as const) await capabilities(name, '-demuxers', ['dvdvideo']);
await installed('DVD authoring', ['dvdauthor']);
await installed('Subtitles and buttons', ['spumux']);
await installed('ISO creation', ['mkisofs', 'genisoimage']);
await installed('ISO inspection', process.platform === 'darwin' ? ['7zz', '7z', 'tar'] : ['7zz', '7z']);
report('Subtitle font (or set NVC_SPUMUX_FONT)', !!(await findSubtitleFont()));
console.log('Optional Subtitle Studio helpers');
for (const name of ['tesseract', 'spuunmux'] as const) {
  const path = await tool({ packaged: false, resources: process.cwd() }, name).catch(() => undefined);
  console.log(path ? 'OK     ' : 'Missing', name, name === 'tesseract' ? '(image recognition)' : '(DVD subtitle decoding)');
}
if (failed) {
  console.error('See docs/guides/DEVELOPMENT.md. You can still run bun run test:core.');
  process.exitCode = 1;
}
