import assert from 'node:assert/strict';
import type { Page } from 'playwright';

export async function checkDisc(page: Page): Promise<void> {
  const disc = page.getByRole('button', { name: 'Reflective side' });
  await page.locator('.disc-cover img').waitFor();
  await page.waitForFunction(() => {
    const pictures = document.querySelectorAll<HTMLImageElement>('.disc-workspace img');
    return pictures.length >= 2 && Array.from(pictures).every((img) => img.naturalWidth > 0);
  });
  // A list thumbnail must not escape its button and cover the workspace.
  for (const image of await page.locator('.disc-still img').all()) {
    const box = await image.boundingBox();
    assert(box && box.width <= 80 && box.height <= 50);
  }
  const title = page.getByRole('textbox', { name: 'Project name' });
  assert.equal(await title.inputValue(), 'Disc smoke');
  assert(await title.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
  const space = page.getByRole('meter', { name: 'Estimated DVD space used' });
  assert(Number(await space.getAttribute('value')) > 0);
  assert.equal(await space.getAttribute('max'), '4700000000');
  await page.getByRole('button', { name: 'Flip disc' }).click();
  assert.equal(await disc.getAttribute('aria-pressed'), 'true');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await disc.evaluate((el) => getComputedStyle(el).transitionDuration), '0s');
  await disc.press('Space');
  assert.equal(await disc.getAttribute('aria-pressed'), 'false');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('summary').filter({ hasText: 'DVD settings' }).click();
  const capacity = page.getByRole('combobox', { name: 'Capacity', exact: true });
  await capacity.selectOption('DVD-9');
  assert.equal(await space.getAttribute('max'), '8540000000');
  await capacity.selectOption('DVD-5');
}
