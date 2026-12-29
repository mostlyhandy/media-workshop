import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { PNG } from 'pngjs';
import type { ElectronApplication, Page } from 'playwright';

const windows = [
  [760, 565],
  [820, 620],
  [1024, 680],
  [1160, 720],
  [1280, 768],
  [1440, 900],
] as const;
const designTools = ['.artboard.editing', '.studio-head .primary', '.studio-tabs button', '.look-book button'];
const anchors = {
  library: ['.projects .stage-header button'],
  inspector: ['.projects .stage-header button', 'tbody button'],
  subtitles: ['.panel-bar .primary', '.caption-preview'],
  converter: ['.stage-header button', '.panel-bar .primary', '.panel select'],
  extractor: ['.stage-header button', '.panel-bar .primary', '.panel select'],
  content: ['.film-strip button', '.originals .panel-bar button'],
  trim: ['.trim-transport button', '.trim-modes button', '.trim-track'],
  chapters: ['.chapter-strip'],
  designs: designTools,
  background: ['.artboard.editing', '.studio-tabs button', '.frame-tray button', '.media-import button'],
  motion: ['.artboard.editing', '.motion-modes button', '.time-scale', '.time-track input'],
  classic: designTools,
  layer: ['.artboard.editing', '.studio-tabs button', '.layer-tools .actions:first-child'],
  preview: ['.directions button', '.menu-stage .artboard'],
  standard: ['.directions button', '.menu-stage .artboard'],
  burn: ['.disc-table', '.disc-actions button', '.disc-capacity meter'],
};

// Compare rendered pixels against the two palettes, ignoring OS-specific text antialiasing.
function colorShare(image: PNG, box: { x: number; y: number; width: number; height: number }, rgb: number[]) {
  let hits = 0;
  let samples = 0;
  for (let y = Math.ceil(box.y); y < box.y + box.height; y += 2) {
    for (let x = Math.ceil(box.x); x < box.x + box.width; x += 2) {
      const offset = 4 * (y * image.width + x);
      if (rgb.every((v, i) => Math.abs(image.data[offset + i]! - v) <= 5)) hits++;
      samples++;
    }
  }
  return hits / samples;
}

export async function checkLayout(app: ElectronApplication, page: Page, screen: keyof typeof anchors) {
  const original = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.getBounds());
  const folder = process.env.DISC_COMPOSER_LAYOUT_DIR;
  if (folder) await mkdir(folder, { recursive: true });
  try {
    for (const [w, h] of windows) {
      const [width, height] = await app.evaluate(
        ({ BrowserWindow }, [w, h]) => {
          const win = BrowserWindow.getAllWindows()[0]!;
          if (w === 760) win.setSize(w, h); // Check the actual minimum window, including native chrome.
          else win.setContentSize(w, h);
          if (process.platform === 'darwin') {
            const lights = win.getWindowButtonPosition();
            if (!lights || lights.x !== 17 || lights.y !== 21) throw new Error('Unexpected traffic light inset');
            if (win.getContentBounds().height !== win.getBounds().height) throw new Error('Extra title bar');
          }
          return win.getContentSize();
        },
        [w, h] as [number, number],
      );
      const label = `${screen}-${width}x${height}`;
      assert.equal(width, w, label);
      if (w !== 760 || process.platform === 'darwin') assert.equal(height, h, label);
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
      await page.evaluate(async () => {
        scrollTo(0, 0);
        await document.fonts.ready;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const shot = await page.screenshot({ animations: 'disabled', scale: 'css' });
      if (folder) await writeFile(join(folder, label + '.png'), shot);
      const result = await page.evaluate(
        (selectors) => {
          const issues: string[] = [];
          const root = document.documentElement;
          const bar = document.querySelector<HTMLElement>('.topbar')!;
          const mac = !!window.discComposer?.macTitleBar;
          if (mac) {
            const rect = bar.getBoundingClientRect();
            if (rect.top !== 0 || rect.height !== 56 || rect.width !== root.clientWidth)
              issues.push('the window toolbar must occupy a single full-width row');
            if (getComputedStyle(bar).getPropertyValue('-webkit-app-region') !== 'drag')
              issues.push('missing title bar drag region');
            for (const button of bar.querySelectorAll('button')) {
              if (button.getBoundingClientRect().left < 80) issues.push('overlapping macOS window controls');
              if (getComputedStyle(button).getPropertyValue('-webkit-app-region') !== 'no-drag')
                issues.push('draggable toolbar button');
            }
          }
          for (const column of document.querySelectorAll<HTMLElement>('.studio-shelf, .studio-outline, .studio-canvas')) {
            if (column.scrollWidth > column.clientWidth + 1) issues.push(column.className + ' overflowing');
          }
          if (root.scrollWidth > root.clientWidth) issues.push('horizontal scroll');
          for (const selector of selectors) {
            const elements = document.querySelectorAll<HTMLElement>(selector);
            if (!elements.length) issues.push('missing ' + selector);
            for (const el of elements) {
              const r = el.getBoundingClientRect();
              if (
                !r.width ||
                !r.height ||
                r.left < -1 ||
                r.right > root.clientWidth + 1 ||
                r.top < -1 ||
                r.bottom > innerHeight + 1
              )
                issues.push(selector + ' outside viewport ' + JSON.stringify(r));
              if (el.matches('.artboard')) {
                const expected =
                  el.closest('[data-aspect]')?.getAttribute('data-aspect') === '4:3' ? 4 / 3 : 16 / 9;
                if (Math.abs(r.width - r.height * expected) > 1) issues.push('distorted DVD artwork');
              }
              if (
                el.matches('button') &&
                !el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
              )
                issues.push('obscured ' + el.textContent);
            }
          }
          return { issues, mac, dark: root.dataset.theme === 'dark' };
        },
        ['.topbar button', ...anchors[screen]],
      );
      assert.equal(result.mac, process.platform === 'darwin', label);
      assert.deepEqual(result.issues, [], label);
      const image = PNG.sync.read(shot);
      const current = await page.locator('nav button[aria-current]').boundingBox();
      assert(
        current && colorShare(image, current, result.dark ? [255, 251, 247] : [39, 35, 31]) > 0.5,
        label + ' active navigation lost its fill',
      );
      if (screen === 'trim') {
        const track = await page.locator('.trim-track').boundingBox();
        assert(track && colorShare(image, track, [255, 104, 27]) > 0.004, label + ' missing trim handles');
      }
      if (screen === 'designs' || screen === 'classic') {
        assert.equal(await page.locator('.look-book button').count(), 5);
        const artwork = await page.locator('.artboard.editing').boundingBox();
        assert(artwork && artwork.width >= 380 && artwork.height >= 230, label + ' canvas too small');
        assert(colorShare(image, artwork, [255, 82, 21]) > 0.002, label + ' Alpine artwork missing');
      }
    }
    console.log(`Layout passed · ${screen} · ${windows.length} sizes`);
  } finally {
    await app.evaluate(
      ({ BrowserWindow }, bounds) => BrowserWindow.getAllWindows()[0]!.setBounds(bounds),
      original,
    );
    await page.waitForFunction(
      ([w, h]) => outerWidth === w && outerHeight === h,
      [original.width, original.height],
    );
    await page.evaluate(() => scrollTo(0, 0));
  }
}
