import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, writeFileSync, mkdtempSync, renameSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

if (process.platform !== 'darwin') throw new Error('Build workshop-apple on macOS.');
const output = resolve('out/apple');
mkdirSync(output, { recursive: true });
const work = mkdtempSync(join(output, 'build-'));
const adapter = join(work, 'adapter.o');
const program = join(work, 'workshop-apple');
const options = { stdio: 'inherit', env: { ...process.env, MACOSX_DEPLOYMENT_TARGET: '13.0' } } as const;
const frameworks = ['Foundation', 'AVFoundation', 'CoreMedia', 'CoreGraphics', 'CoreImage', 'ImageIO', 'Metal', 'Vision'];

try {
  execFileSync('/usr/bin/clang', ['-fobjc-arc', '-Wall', '-Wextra', '-O2', '-c', 'native/apple/adapter.m', '-o', adapter], options);
  execFileSync('rustc', ['--edition=2024', '--crate-name', 'workshop_apple', '-O', '-C', 'strip=symbols',
    'native/apple/main.rs', '-C', 'link-arg=' + adapter, '-l', 'objc',
    ...frameworks.flatMap(name => ['-l', 'framework=' + name]), '-o', program], options);
  // libstd is linked into the helper. Keep this compiler's library notices.
  const root = execFileSync('rustc', ['--print', 'sysroot'], { encoding: 'utf8' }).trim();
  const docs = join(root, 'share/doc/rust');
  copyFileSync(join(docs, 'COPYRIGHT-library.html'), join(output, 'COPYRIGHT-library.html'));
  for (const license of ['MIT.txt', 'Apache-2.0.txt'])
    copyFileSync(join(docs, 'licenses', license), join(output, license));
  writeFileSync(join(output, 'compiler.txt'), execFileSync('rustc', ['-Vv']));
  renameSync(program, join(output, 'workshop-apple'));
} finally {
  rmSync(work, { recursive: true, force: true });
}
