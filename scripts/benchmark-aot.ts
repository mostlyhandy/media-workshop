import { execFileSync } from 'node:child_process';
import { strict as assert } from 'node:assert';

// Measure warm command latency, including process startup. Prime the AOT cache
// once, then alternate the order to reduce the effect of other work on the host.
const commands = {
  source: ['scripts/check-effect.ts'],
  aot: ['scripts/aot.ts', 'effect'],
  menuCache: ['scripts/aot.ts', 'menu'],
};
type Task = keyof typeof commands;
function time(task: Task): number {
  const start = performance.now();
  const output = execFileSync(process.execPath, commands[task], { encoding: 'utf8' });
  const elapsed = performance.now() - start;
  if (task === 'aot') assert.match(output, / · AOT\r?\n/, 'Bun fell back to source');
  if (task === 'menuCache') assert.match(output, /Menu artwork unchanged/);
  return elapsed;
}
const samples: Record<Task, number[]> = { source: [], aot: [], menuCache: [] };
const order: Task[] = ['source', 'aot', 'menuCache'];
for (const task of order) time(task);
for (let trial = 0; trial < 5; trial++) {
  for (const task of trial % 2 ? order.toReversed() : order) samples[task].push(time(task));
}
const median = (task: Task) => [...samples[task]].sort((a,b) => a-b)[2]!;
console.log(JSON.stringify({
  bun: execFileSync(process.execPath, ['--revision'], { encoding: 'utf8' }).trim(),
  platform: process.platform, arch: process.arch,
  sourceMs: median('source'), aotMs: median('aot'), menuCacheMs: median('menuCache'), samples,
}, null, 2));
