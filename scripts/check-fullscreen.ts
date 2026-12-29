import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron } from 'playwright';

// Native macOS fullscreen switches Spaces, so run this separately on a logged-in desktop.
if (process.platform !== 'darwin') throw new Error('This check requires a macOS desktop.');
const profile = await mkdtemp(join(tmpdir(), 'workshop-fullscreen-'));
const folder = process.env.DISC_COMPOSER_LAYOUT_DIR;
try {
  const app = await electron.launch({ args: ['.', `--user-data-dir=${profile}`], chromiumSandbox: true });
  try {
    const page = await app.firstWindow();
    const brand = page.getByRole('button', { name: 'Workshop home' });
    const transition = (enter: boolean) =>
      app.evaluate(({ BrowserWindow }, value) => new Promise<void>((resolve, reject) => {
        const win = BrowserWindow.getAllWindows()[0]!;
        const timer = setTimeout(() => reject(new Error('Fullscreen transition timed out')), 12_000);
        const done = () => {
          clearTimeout(timer);
          resolve();
        };
        if (value) win.once('enter-full-screen', done);
        else win.once('leave-full-screen', done);
        win.setFullScreen(value);
      }), enter);

    async function measure(name: string, fullscreen: boolean) {
      await brand.waitFor();
      await page.waitForFunction((expected) =>
        document.documentElement.hasAttribute('data-mac-fullscreen') === expected,
        fullscreen, { timeout: 5_000 });
      const state = await page.evaluate(async () => {
        await document.fonts.ready;
        const logo = document.querySelector('.topbar .brand')!;
        const bar = document.querySelector('.topbar')!;
        const nav = bar.querySelector('nav')!.getBoundingClientRect();
        return {
          width: innerWidth, height: innerHeight,
          left: logo.getBoundingClientRect().left,
          divider: getComputedStyle(logo, '::before').content,
          edge: parseFloat(getComputedStyle(bar).getPropertyValue('--edge')),
          center: nav.left + nav.width / 2,
        };
      });
      console.log(name, state);
      if (folder) {
        await mkdir(folder, { recursive: true });
        await page.screenshot({ path: join(folder, name + '.png'), scale: 'css' });
      }
      return state;
    }

    const start = await measure('windowed', false);
    await transition(true);
    const full = await measure('fullscreen', true);
    await page.reload();
    const reloaded = await measure('reloaded', true);
    await transition(false);
    const restored = await measure('restored', false);
    assert(start.left >= 80);
    assert.notEqual(start.divider, 'none');
    for (const state of [full, reloaded]) {
      assert.equal(state.left, state.edge);
      assert.equal(state.divider, 'none');
      assert(Math.abs(state.center - state.width / 2) < 1);
    }
    assert.equal(restored.left, start.left);
    assert.equal(restored.divider, start.divider);
  } finally {
    await app.close();
  }
} finally {
  await rm(profile, { recursive: true, force: true });
}
