import { Effect, Layer } from 'effect';
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { projectDvd } from '$lib/dvd';
import { addOriginal, createProject } from '$lib/project';
import { asset } from '$lib/test/compositionFixture';
import { BurnService, DvdAuthoringService } from './author';
import { blankDvd } from './optical';
import { burnProject } from './optical-project';
import { MediaProbe } from './media';
import { MenuRendererService } from './menu';
import { ToolExitError, ToolRunner } from './tools';
import { decodeRequest } from './contracts';

const status = 'Type: DVD-R Name: /dev/disk4\nSpace Free: 4.70GB blocks: 2298496\nWritability: blank';
const target = await Effect.runPromise(blankDvd(status));

it('accepts only a project for direct burning, never a renderer-selected device or image path', async () => {
  const project = createProject();
  await expect(Effect.runPromise(decodeRequest('burnProject', [project]))).resolves.toEqual([project]);
  await expect(Effect.runPromise(decodeRequest('burnProject', [project, target.device])))
    .rejects.toMatchObject({ _tag: 'IpcContractError' });
});

it.each([
  { media: status, result: 'verified' },
  { media: status.replace('blank', 'erasable'), result: 'may contain data' },
  { media: status.replace('disk4', 'disk7'), result: 'changed' },
  { media: status.replace('2298496', '2295104'), result: 'changed' },
  { media: status.replace('DVD-R', 'DVD+R'), result: 'changed' },
  { media: status + '\nMedia ID: other', result: 'changed' },
  { media: status, result: 'verification failed' },
  { media: status, result: 'interrupted' },
])('cleans up a staged project DVD after $result ($media)', async ({ media, result }) => {
  const root = await mkdtemp(join(tmpdir(), 'dvd-project-'));
  try {
    const original = addOriginal(createProject(), asset('fixture'), true);
    const prepared = projectDvd(original, target.bytes);
    let staged = '';
    const build: typeof DvdAuthoringService.Service.build = (project, path) => Effect.gen(function* () {
      expect(project.settings.output).toBe('iso');
      expect(path).toMatch(/dvd-burn-[^/]+\/project\.iso$/);
      yield* Effect.promise(() => writeFile(path, Buffer.alloc(2048)));
      staged = yield* Effect.promise(() => realpath(path));
      if (result === 'interrupted') return yield* Effect.interrupt;
      return path;
    });
    const run = vi.fn<typeof ToolRunner.Service.run>((tool, args) => {
      if (tool === 'drutil' && args[0] === 'status') return Effect.succeed({ stdout: media, stderr: '' });
      expect(tool).toBe('hdiutil');
      expect(args).toEqual(['burn', '-device', target.device, '-noeject', '-verifyburn', staged]);
      return result === 'verification failed'
        ? Effect.fail(new ToolExitError(tool, 1, result))
        : Effect.succeed({ stdout: '', stderr: '' });
    });
    const report = vi.fn();
    const task = Effect.runPromise(burnProject(root, prepared.project, target, report).pipe(
      Effect.provide(Layer.succeed(DvdAuthoringService, { build })),
      Effect.provide(Layer.succeed(ToolRunner, { run })),
      Effect.provide(BurnService.live),
      Effect.provide(MediaProbe.live),
      Effect.provide(MenuRendererService.live),
    ));
    if (result === 'verified') {
      await expect(task).resolves.toBeUndefined();
      expect(report).toHaveBeenLastCalledWith(1, 'DVD written and verified.');
    } else if (result === 'interrupted') {
      await expect(task).rejects.toBeDefined();
      expect(staged).not.toBe('');
      expect(run).not.toHaveBeenCalled();
    } else {
      await expect(task).rejects.toThrow(result);
      expect(report).not.toHaveBeenCalledWith(1, expect.anything());
    }
    if (result !== 'interrupted') expect(run).toHaveBeenCalledTimes(media === status ? 2 : 1);
    expect(await readdir(root)).toEqual([]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
