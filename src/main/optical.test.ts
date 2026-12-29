import { Effect, Layer } from 'effect';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import { burnCommand, burnImage, cdrecordTarget } from './optical';
import * as tools from './tools';

const temp = await mkdtemp(join(tmpdir(), 'dvd-test-'));
const path = join(temp, 'Film & extras.iso');
await writeFile(path, Buffer.alloc(2048));
afterAll(() => rm(temp, { recursive: true, force: true }));
const blank = 'Type: DVD-R Name: /dev/disk4\nSpace Free: 4.70GB blocks: 2298496\nWritability: blank';
const media = Effect.succeed({ stdout: blank, stderr: '' });
const device = '/dev/disk4';
const scan = "  2,0,0 200) 'HL-DT-ST' 'BD-RE BU40N' '1.05' Removable CD-ROM";
afterEach(() => vi.restoreAllMocks());

it('passes the image and device as individual arguments to each burner', () => {
  expect(burnCommand('hdiutil', device, path)).toEqual(['burn', '-device', device, '-noeject', '-verifyburn', path]);
  expect(burnCommand('drutil', '1', path)).toEqual(['-drive', '1', 'burn', '-verify', path]);
  expect(burnCommand('cdrecord', '2,0,0', path)).toEqual(['dev=2,0,0', 'gracetime=0', '-v', '-dao', '-data', 'driveropts=burnfree', path]);
  expect(() => burnCommand('cdrecord', device, path)).toThrow(/address/);
  expect(() => cdrecordTarget(scan + '\n' + scan.replace('2,0,0', '2,1,0'))).toThrow(/exactly one/);
  expect(() => cdrecordTarget('  2,0,0 200) *')).toThrow(/exactly one/);
});

it('rechecks the DVD, scans for a single drive, burns and verifies after a pre-write refusal', async () => {
  vi.spyOn(tools, 'resolveTool').mockResolvedValue('/opt/local/bin/cdrecord');
  const run = vi.fn<typeof tools.ToolRunner.Service.run>()
    .mockReturnValueOnce(media)
    .mockReturnValueOnce(Effect.fail(new tools.ToolExitError('hdiutil', 1, 'hdiutil: burn: no CD/DVD drives present')))
    .mockReturnValueOnce(Effect.succeed({ stdout: scan, stderr: '' }))
    .mockReturnValueOnce(media)
    .mockReturnValueOnce(Effect.succeed({ stdout: '', stderr: '' }));
  const verify = vi.fn(() => Effect.void);
  const signal = new AbortController().signal;
  const log = vi.fn();
  await Effect.runPromise(burnImage(path, device, signal, log, verify).pipe(
    Effect.provide(Layer.succeed(tools.ToolRunner, { run })),
  ));
  expect(run.mock.calls.map(([tool, args]) => [tool, args])).toEqual([
    ['drutil', ['status']], ['hdiutil', burnCommand('hdiutil', device, path)],
    ['cdrecord', ['-scanbus']], ['drutil', ['status']], ['cdrecord', burnCommand('cdrecord', '2,0,0', path)],
  ]);
  expect(verify).toHaveBeenCalledWith(path, device, signal, log);
});

it.each(['verification failed', 'write failed after 32 sectors\nhdiutil: burn: no CD/DVD drives present'])('never retries an ambiguous burn failure: %s', async (stderr) => {
  vi.spyOn(tools, 'resolveTool').mockResolvedValue('/opt/local/bin/cdrecord');
  const run = vi.fn<typeof tools.ToolRunner.Service.run>()
    .mockReturnValueOnce(media)
    .mockReturnValue(Effect.fail(new tools.ToolExitError('hdiutil', 1, stderr)));
  const program = burnImage(path, device, new AbortController().signal, vi.fn(), () => Effect.void);
  await expect(Effect.runPromise(program.pipe(
    Effect.provide(Layer.succeed(tools.ToolRunner, { run })),
  ))).rejects.toThrow(stderr);
  expect(run).toHaveBeenCalledTimes(2);
});

it('rejects a larger image even if the blank media report is unchanged', async () => {
  const oversized = join(temp, 'large.iso');
  await writeFile(oversized, Buffer.alloc(4096));
  const run = vi.fn<typeof tools.ToolRunner.Service.run>()
    .mockReturnValue(Effect.succeed({ stdout: blank.replace('2298496', '1'), stderr: '' }));
  await expect(Effect.runPromise(burnImage(oversized, device, undefined, vi.fn(), () => Effect.void).pipe(
    Effect.provide(Layer.succeed(tools.ToolRunner, { run })),
  ))).rejects.toThrow(/too large/);
  expect(run).toHaveBeenCalledTimes(1);
});

it('stops if the DVD is no longer blank after scanning the fallback drive', async () => {
  const run = vi.fn<typeof tools.ToolRunner.Service.run>()
    .mockReturnValueOnce(Effect.succeed({ stdout: scan, stderr: '' }))
    .mockReturnValueOnce(Effect.succeed({ stdout: blank.replace('blank', 'erasable'), stderr: '' }));
  await expect(Effect.runPromise(burnImage(path, device, undefined, vi.fn(), () => Effect.void, 'cdrecord').pipe(
    Effect.provide(Layer.succeed(tools.ToolRunner, { run })),
  ))).rejects.toThrow(/may contain data/);
  expect(run.mock.calls.map(([tool, args]) => [tool, args])).toEqual([
    ['cdrecord', ['-scanbus']], ['drutil', ['status']],
  ]);
});
