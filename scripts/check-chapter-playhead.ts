import assert from 'node:assert/strict';
import type { Page } from 'playwright';

/** The smoke film has the source range from 1 to 1.5 seconds removed. */
export async function checkChapterPlayhead(page: Page): Promise<void> {
  const video = page.locator('video[aria-label="Video preview"]');
  const position = page.getByRole('spinbutton', { name: 'Chapter position (s)' });
  const add = page.getByRole('button', { name: 'Add chapter' });
  const scrub = async (seconds: number): Promise<void> => {
    await video.evaluate((node: HTMLVideoElement, at) => {
      node.currentTime = at;
    }, seconds);
  };
  await page.waitForFunction(() => (document.querySelector('video')?.readyState ?? 0) >= 2);
  const removed = page.getByText('Choose a frame in retained footage.');
  await scrub(1.25);
  await removed.waitFor();
  assert.equal(await add.isDisabled(), true);
  await scrub(2.2);
  await removed.waitFor({ state: 'hidden' });
  assert.equal(await position.inputValue(), '1.7');
  assert.equal(await add.isEnabled(), true);
}
