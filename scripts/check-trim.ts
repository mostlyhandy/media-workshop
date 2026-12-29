import assert from 'node:assert/strict';
import type { Page } from 'playwright';

export async function checkTrim(page: Page): Promise<void> {
  const editor = page.locator('.trim-editor');
  const button = (name: string) => editor.getByRole('button', { name, exact: true });
  const undo = () => page.getByRole('button', { name: 'Undo', exact: true }).click();
  const film = editor.getByLabel('Film time', { exact: true });
  const track = editor.getByRole('group', { name: 'Film timeline' });
  const head = editor.getByRole('slider', { name: 'Piece 1 start' });
  const select = editor.getByRole('combobox', { name: 'Clip to trim' });
  await button('Next frame').click();
  assert.equal(await film.innerText(), '00:00.033');
  await button('Previous frame').click();
  assert.equal(await film.innerText(), '00:00.000');
  const video = await editor.locator('.monitor video').boundingBox();
  const transport = await editor.locator('.trim-transport').boundingBox();
  assert(video && transport && video.y + video.height <= transport.y + 1, 'The film must not cover Trim controls');
  await button('Zoom in').click();
  await button('Pan right').click();
  await button('Fit').click();
  const handle = await head.boundingBox();
  const rect = await track.boundingBox();
  assert(handle && rect);
  const drag = async (cancel: boolean) => {
    await page.mouse.move(handle.x + handle.width / 2, handle.y + 10);
    await page.mouse.down();
    await page.mouse.move(handle.x + rect.width / 5, handle.y + 10, { steps: 4 });
    if (cancel) await page.keyboard.press('Escape');
    await page.mouse.up();
  };
  await drag(true);
  assert.equal(await head.getAttribute('aria-valuenow'), '0');
  await drag(false);
  await button('Restore range').waitFor();
  assert(Number(await head.getAttribute('aria-valuenow')) > 500_000);
  await undo();
  await head.press('ArrowRight');
  await button('Restore range').waitFor();
  await head.press('ArrowLeft');
  await button('Restore range').waitFor({ state: 'detached' });
  await head.press('ArrowUp');
  assert.equal(await head.getAttribute('aria-valuenow'), '33367');
  await head.press('ArrowDown');
  assert.equal(await head.getAttribute('aria-valuenow'), '0');
  await button('Cut').click();
  await track.click({ position: { x: rect.width * 0.2, y: 8 } });
  assert.equal(await select.locator('option').count(), 1);
  const cutBox = await track.boundingBox();
  assert(cutBox);
  await page.mouse.move(cutBox.x + 50, cutBox.y + 55);
  await page.mouse.down();
  await page.mouse.move(cutBox.x + cutBox.width * 0.35, cutBox.y + 55, { steps: 3 });
  await page.mouse.up();
  assert.equal(await select.locator('option').count(), 1);
  assert(Number((await film.innerText()).slice(3)) > 1);
  await track.click({ position: { x: rect.width * 0.5, y: 55 } });
  assert.equal(await select.locator('option').count(), 2);
  assert.equal(await button('Restore range').count(), 0);
  const second = await select.inputValue();
  await button('Arrange').click();
  await button('Move earlier').click();
  assert.equal(await select.inputValue(), second);
  assert.equal(await button('Move earlier').isDisabled(), true);
  assert.equal(await film.innerText(), '00:00.000');
  if (process.env.DISC_COMPOSER_TRIM_SCREENSHOT)
    await page.screenshot({ path: process.env.DISC_COMPOSER_TRIM_SCREENSHOT });
  await undo();
  await undo();
  assert.equal(await select.locator('option').count(), 1);
  await button('Trim').click();
}

export async function checkTrimPlayback(page: Page): Promise<void> {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await button('Review removed').click();
  const scrubber = page.getByRole('slider', { name: 'Removed source time' });
  await scrubber.press('ArrowRight');
  assert.equal(await scrubber.inputValue(), '1033367');
  await scrubber.press('End');
  assert.equal(await scrubber.inputValue(), '1499999');
  await scrubber.press('Home');
  await button('Play removed').click();
  await button('Play removed').waitFor();
  await button('Back to film').click();
  await page.getByRole('group', { name: 'Film timeline' }).press('Home');
  await button('Play film').click();
  await page.waitForFunction(() => {
    const source = document.querySelector('output[aria-label="Source time"]')?.textContent;
    const film = document.querySelector('output[aria-label="Film time"]')?.textContent;
    return source && film && Number(source.slice(3)) - Number(film.slice(3)) > 0.49;
  });
  await button('Pause film').click();
  if (process.env.DISC_COMPOSER_TRIM_SCREENSHOT)
    await page.screenshot({ path: process.env.DISC_COMPOSER_TRIM_SCREENSHOT + '.cut.png', fullPage: true });
}
