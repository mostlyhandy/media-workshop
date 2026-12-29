import { channel } from 'node:diagnostics_channel';
import type { ChildProcess } from 'node:child_process';
import { Effect, Fiber, Layer } from 'effect';
import { TestClock } from 'effect/testing';
import { expect, it } from 'vitest';
import { createProject } from '$lib/project';
import { ProjectSchema } from '$lib/schemas';
import { decodeJson, decodeRequest } from './contracts';
import { inspectMedia } from './media';
import { ManifestSchema } from './packages';
import { ToolRunner, runTool } from './tools';

const testSource = 'testsrc2=s=64x64:r=25';
const liveArgs = [
  '-nostdin', '-v', 'error', '-re', '-f', 'lavfi', '-i', testSource, '-t', '15', '-f', 'null', '-',
];

const observeTool = () => Effect.acquireRelease(
  Effect.sync(() => {
    const children = channel('child_process');
    let spawned: (pid: number) => void;
    const pid = new Promise<number>((resolve) => { spawned = resolve; });
    const observe = (message: unknown) => {
      const child = (message as { process: ChildProcess }).process;
      child.once('spawn', () => {
        if (child.pid && child.spawnargs.includes(testSource)) spawned(child.pid);
      });
    };
    children.subscribe(observe);
    return { pid, close: () => children.unsubscribe(observe) };
  }),
  (observer) => Effect.sync(observer.close),
);

it('interrupts a live command and waits for the process to close', async () => {
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const observer = yield* observeTool();
    const fiber = yield* runTool('ffmpeg', liveArgs).pipe(Effect.forkChild);
    const pid = yield* Effect.promise(() => observer.pid);
    expect(process.kill(pid, 0)).toBe(true);
    yield* Fiber.interrupt(fiber);
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  })).pipe(Effect.provide(ToolRunner.live)));
});

it('times out a live command at the Effect clock deadline and reaps it before reporting', async () => {
  await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
    const observer = yield* observeTool();
    const fiber = yield* Effect.result(runTool('ffmpeg', liveArgs, { timeoutMs: 1000 })).pipe(Effect.forkChild);
    const pid = yield* Effect.promise(() => observer.pid);
    expect(process.kill(pid, 0)).toBe(true);
    yield* TestClock.adjust('999 millis');
    expect(process.kill(pid, 0)).toBe(true);
    yield* TestClock.adjust('1 millis');
    const result = yield* Fiber.join(fiber);
    expect(result).toMatchObject({ _tag: 'Failure', failure: { _tag: 'TimeoutError' } });
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
  })).pipe(Effect.provide(Layer.mergeAll(ToolRunner.live, TestClock.layer()))));
});

it('validates nested IPC payloads and preserves an older saved record with omitted optional fields', async () => {
  const original = createProject();
  await expect(Effect.runPromise(decodeJson(ProjectSchema, JSON.stringify(original)))).resolves.toEqual(original);
  await expect(Effect.runPromise(decodeRequest('save', [
    { ...original, settings: { ...original.settings, twoPass: 'false' } }, null,
  ]))).rejects.toMatchObject({ _tag: 'IpcContractError' });
  await expect(Effect.runPromise(decodeRequest('chooseThumbnail', [original.id, '/tmp/video.mov', -1])))
    .rejects.toMatchObject({ _tag: 'IpcContractError' });
  await expect(Effect.runPromise(decodeRequest('projects', ['unexpected'])))
    .rejects.toMatchObject({ _tag: 'IpcContractError' });
});

it('rejects incorrect probe output through the injected tool layer', async () => {
  const tool = Layer.succeed(ToolRunner, {
    run: () => Effect.succeed({ stdout: '{"streams":[{"index":"0"}],"format":{}}', stderr: '' }),
  });
  await expect(Effect.runPromise(inspectMedia('/tmp/fixture.mov').pipe(Effect.provide(tool))))
    .rejects.toMatchObject({ _tag: 'MediaProbeError' });
});

it('rejects undeclared shapes in package metadata before extracting media', async () => {
  await expect(Effect.runPromise(decodeJson(ManifestSchema, JSON.stringify({
    format: 'nvc-disc-composer-project',
    version: 1,
    exported_at: new Date().toISOString(),
    project: { name: 'A project', thumbnail_path: null },
    workspace: { films: [], media_assets: [], menu_config: null, delete_menu_config: false, project_settings: null },
    assets: [{ archive_path: 'media/../video.ts', size: 3, sha256: 'a'.repeat(64) }],
  })))).rejects.toMatchObject({ _tag: 'ValidationError' });
});
