import { strict as assert } from 'node:assert';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const browser = await chromium.launch();
try {
  for (const [width, height] of [[360, 780], [768, 940], [1024, 768], [1440, 900]] as const) {
    const page = await browser.newPage({ viewport: { width, height }, offline: true });
    const errors: string[] = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(pathToFileURL(resolve('dist/site/index.html')).href);
    await page.screenshot({ path: resolve('dist/site-' + width + '.png'), fullPage: true });
    assert.equal(await page.locator('[download]').count(), 0);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    assert.ok(await page.evaluate(() => [...document.images].every(i => i.naturalWidth > 0)));
    const panel = page.locator('.screen');
    const bounds = await panel.evaluate(element => element.clientHeight);
    for (const index of [0, 1, 2]) {
      await page.locator('[data-step="' + index + '"]').click();
      assert.equal(await page.locator('[data-slide]:visible').getAttribute('data-slide'), String(index));
      assert.equal(await panel.evaluate(element => element.clientHeight), bounds);
    }
    await page.getByRole('button', { name: 'Play tour' }).click();
    await page.getByRole('button', { name: 'Pause tour' }).click();
    assert.equal(await page.locator('[data-slide]:visible').getAttribute('data-slide'), '0');
    assert.deepEqual(errors, []);
    await page.close();
    console.log('Product tour passed at ' + width);
  }
} finally {
  await browser.close();
}
