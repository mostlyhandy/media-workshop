import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fontPath, fonts, licenses, licensePath } from './menu-inputs';

const task = process.argv[2];
if (task !== 'menu' && task !== 'effect') throw new Error('Expected menu or effect');
const entry = task === 'menu' ? 'scripts/menu-assets.ts' : 'scripts/check-effect.ts';
const dir = resolve('out/aot');
mkdirSync(dir, { recursive: true });
const bun = process.execPath;
const revision = execFileSync(bun, ['--revision'], { encoding: 'utf8' }).trim();

function digest(seed: string, files: string[]) {
  const hash = createHash('sha256').update(seed);
  for (const file of files) {
    const bytes = readFileSync(file);
    hash.update(JSON.stringify([file, bytes.length])).update(bytes);
  }
  return hash.digest('hex');
}

const sources = [entry, 'scripts/aot.ts', 'bun.lock', 'tsconfig.json'];
if (task === 'menu')
  sources.push('scripts/menu-inputs.ts', 'scripts/menu-templates.ts', 'src/shared/types/menuContract.ts');
const key = digest([revision, process.platform, process.arch].join('/'), sources);
const program = resolve(dir, task + '-' + key + '.aot');

function run() {
  const compatible =
    !process.env.BUN_OPTIONS && !Object.keys(process.env).some((k) => k.startsWith('BUN_JSC_'));
  if (compatible && !existsSync(program)) {
    const stage = resolve(dir, randomUUID() + '.aot');
    try {
      const result = spawnSync(
        bun,
        [
          'compile',
          '--no-compile-runtime',
          '--compile-in-place',
          '--no-compile-autoload-bunfig',
          '--no-compile-autoload-dotenv',
          resolve(entry),
          '--outfile',
          stage,
        ],
        { stdio: 'inherit' },
      );
      if (result.status === 0) renameSync(stage, program);
    } finally {
      rmSync(stage, { force: true });
    }
  }
  const native = compatible && existsSync(program);
  console.log(`${task} · Bun ${revision} · ${native ? 'AOT' : 'source fallback'}`);
  // A failed check or generator must fail the caller in either mode.
  execFileSync(bun, [native ? '--aot-program-file=' + program : entry], { stdio: 'inherit' });
}

// Cache the generated artwork, never the outcome of a code check.
if (task === 'effect') run();
else {
  mkdirSync('out/menu', { recursive: true });
  const inputs = digest(key, [
    ...Object.values(fonts).map(([family, weight]) => fontPath(family, weight)),
    ...licenses.map(licensePath),
  ]);
  const outputs = ['out/menu/faces.txt', 'out/menu/designs.txt', 'out/menu/licenses.txt'];
  const stamp = resolve(dir, 'menu.sha256');
  if (
    existsSync(stamp) &&
    outputs.every((file) => existsSync(file)) &&
    readFileSync(stamp, 'utf8') === digest(inputs, outputs)
  ) {
    console.log('Menu artwork unchanged');
  } else {
    run();
    const temp = stamp + '.' + randomUUID();
    writeFileSync(temp, digest(inputs, outputs));
    renameSync(temp, stamp);
  }
}
