import { Effect, Layer } from 'effect';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { defaultSettings } from '$lib/subtitles/contracts';
import { appleFrame, appleInspect } from './apple';
import { Outputs } from './subtitles/files';
import { Ocr } from './subtitles/ocr';
import { Processes } from './subtitles/process';
import { WorkerSupervisor } from './subtitles/worker';
import { ToolRunner } from './tools';

vi.mock('./mediaProfile', async (original) => ({
  ...await original<typeof import('./mediaProfile')>(), standardBuild: true,
}));

it('rejects invalid duration and mismatched thumbnail dimensions from the Apple helper', async () => {
  const runner = Layer.succeed(ToolRunner, {
    run: () => Effect.succeed({
      stdout: JSON.stringify({ width: 640, height: 360, frameRate: 25, durationUs: 0, actualUs: 0 }), stderr: '',
    }),
  });
  await expect(Effect.runPromise(appleInspect('/movie.mov').pipe(Effect.provide(runner))))
    .rejects.toMatchObject({ _tag: 'MediaProbeError' });
  await expect(Effect.runPromise(appleFrame('/movie.mov', 0, 320, '/frame.jpg').pipe(Effect.provide(runner))))
    .rejects.toThrow(/width/);
});

it('automatically recognizes English PGS cues in Standard with only the packaged Vision helper', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'apple-ocr-')));
  try {
    const runtime = { packaged: true, resources: join(root, 'Resources') };
    const helper = join(root, 'Helpers', 'workshop-apple');
    await mkdir(runtime.resources);
    await mkdir(join(root, 'Helpers'));
    await writeFile(helper, '', { mode: 0o700 });
    const input = join(root, 'cues.sup');
    const outputPath = join(root, 'cues.srt');
    const fixture = await readFile('src/main/subtitles/fixtures/pgs_two_cues.sup.hex', 'utf8');
    await writeFile(input, Buffer.from(fixture.trim(), 'hex'));
    const processes = new Processes();
    const reply = (result: object) => Effect.succeed({ stdout: Buffer.from(JSON.stringify(result)), stderr: '' });
    const run = vi.spyOn(processes, 'run')
      .mockReturnValueOnce(reply({ visionEnglish: true, metal: false }))
      .mockReturnValueOnce(reply({ text: 'First cue', confidence: 1 }))
      .mockReturnValueOnce(reply({ text: 'Second cue', confidence: 0.9 }))
      .mockReturnValueOnce(reply({ text: 'Invalid', confidence: 2 }));
    const signal = new AbortController().signal;
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      const worker = new WorkerSupervisor(processes, runtime, yield* Effect.scope, () => {});
      yield* Effect.addFinalizer(() => worker.stop());
      const service = new Ocr(processes, runtime, new Outputs(), worker, root);
      const result = yield* service.run({ kind: 'ocr', input, outputPath, language: 'en', preprocessing: 'auto' },
        defaultSettings, undefined, { signal, warning: () => {}, update: () => Effect.void });
      expect(result.frames.map(frame => frame.engine)).toEqual(['vision', 'vision']);
      expect(run.mock.calls.map(([program, args]) => [program, ...args])).toEqual([
        [helper, 'capabilities'], ...result.frames.map(frame => [helper, 'ocr', frame.imagePath, 'eng']),
      ]);
      const invalid = yield* Effect.result(worker.infer(result.frames[0]!.imagePath, 'vision', 'eng', signal));
      expect(invalid).toMatchObject({ _tag: 'Failure', failure: { _tag: 'OcrWorkerError' } });
    })));
    expect(await readFile(outputPath, 'utf8')).toMatch(/First cue[\s\S]*Second cue/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
