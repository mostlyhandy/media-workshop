import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ElectronApplication, Page } from 'playwright';

// The loading message can come and go between two Playwright polls on a warm cache.
async function checkSourceSwitch(page: Page, change?: () => Promise<unknown>) {
  const ready = (previous = '') => page.waitForFunction((previous) => {
    const video = document.querySelector<HTMLVideoElement>('.monitor video');
    if (!video || video.src === previous || video.readyState < 2) return;
    if (video.closest('.theater') && (video.paused || !video.currentTime)) return;
    return video.src;
  }, previous);
  const first = await ready();
  const snapshot = await page.evaluateHandle(() => {
    const measure = () => Array.from(document.querySelectorAll(
      '.monitor, .monitor + div, .playback-controls > *, .scrub, .remote button, .remote select',
    ), element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x, y + scrollY, width, height];
    });
    const before = measure();
    let loading: typeof before | undefined;
    const observer = new MutationObserver(() => {
      if (document.querySelector('.monitor [role="status"]')) loading = measure();
    });
    observer.observe(document.querySelector('.monitor')!.parentElement!, { childList: true, subtree: true });
    return () => {
      observer.disconnect();
      return { before, loading, after: measure() };
    };
  });
  await change?.(); // Play all advances on its own.
  await ready(await first.jsonValue());
  const { before, loading, after } = await snapshot.evaluate(read => read());
  await snapshot.dispose();
  assert(loading, 'Expected a loading state between sources');
  assert.deepEqual(loading, before, 'Monitor and controls moved while loading');
  assert.deepEqual(after, before, 'Monitor and controls moved on the next source');
}

// Called with the smoke runner's generated movies and disposable Electron profile.
export async function checkWorkshop(app: ElectronApplication, page: Page, root: string, paths: string[]) {
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const stage = (name: string) => page.locator('.topbar nav').getByRole('button', { name, exact: true }).click();
  const current = () => page.evaluate(async () => (await window.discComposer!.projects())[0]!);
  const saved = () => page.getByText('Saved', { exact: true }).waitFor();
  const size = async (width: number, height: number) => {
    await app.evaluate(({ BrowserWindow }, [w, h]) =>
      BrowserWindow.getAllWindows()[0]!.setContentSize(w, h), [width, height] as const);
    await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
  };
  const inspect = async (name: string, selector: string) => {
    await page.locator(selector).first().waitFor();
    for (const [w, h] of [[760, 565], [1280, 800]] as const) {
      await size(w, h);
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      const clipped = await page.evaluate(() => Array.from(document.querySelectorAll('dialog[open], .workspace-main'))
        .filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className));
      assert.deepEqual(clipped, [], name + ' at ' + w);
      if (process.env.DISC_COMPOSER_LAYOUT_DIR) await page.screenshot({
        path: join(process.env.DISC_COMPOSER_LAYOUT_DIR, name + '-' + w + 'x' + h + '.png'), scale: 'css',
      });
    }
  };
  await app.evaluate(({ dialog }, sources) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: sources });
  }, paths);
  await stage('Disc Composer');
  await button('Choose videos').click();
  await button('Make a video DVD').click();
  await page.getByLabel('Disc title').fill('Family films');
  await page.locator('.starter-frames button').last().click();
  await inspect('quick', '.starter-screen img');
  await button('Separate films').click();
  await page.getByRole('switch', { name: 'Start with a menu' }).uncheck();
  await page.getByText(/Playback starts immediately/).waitFor();
  await page.getByRole('switch', { name: 'Start with a menu' }).check();
  await page.getByRole('switch', { name: 'Motion montage' }).check();
  await button('Preview DVD').click();
  await page.locator('.directions').waitFor();
  await saved();
  const project = await current();
  assert.equal(project.name, 'Family films');
  assert.equal(project.composition.films.length, 2);
  assert(project.menu.pages[0]?.background.sequence?.montage);
  assert(project.thumbnailPath && (await stat(project.thumbnailPath)).size > 0);
  await button('Play all').click();
  await checkSourceSwitch(page);
  await stage('Content');
  await inspect('organize', '.film-strip button');
  const order = page.locator('.film-strip button');
  await order.first().press('Alt+ArrowDown');
  await saved();
  assert.equal((await current()).composition.films[0]!.id, project.composition.films[1]!.id);
  await button('Undo').click();
  await saved();
  await button('Combine films').click();
  await order.last().click();
  await page.getByLabel('Mark joins as chapters').check();
  await button('Combine selected films').click();
  await saved();
  assert.equal((await current()).composition.films[0]!.clips.length, 2);
  await size(760, 565);
  await stage('Trim');
  await checkSourceSwitch(page, () => page.getByLabel('Clip to trim').selectOption({ index: 1 }));
  await stage('Chapters');
  await checkSourceSwitch(page, () => page.getByLabel('Chapter position (s)').fill('5'));
  await stage('Preview');
  await page.locator('.remote select').selectOption({ index: 1 });
  await checkSourceSwitch(page, () => button('Next chapter').click());
  await stage('Content');
  await size(1280, 800);
  await button('Undo').click();
  await saved();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
  const search = page.getByRole('combobox', { name: 'Search commands' });
  await search.fill('Menu');
  await search.press('Enter');
  await button('Surprise me').click();
  const audition = page.locator('dialog.design-audition');
  await audition.getByText('Show original', { exact: true }).click();
  await audition.getByText('Show design', { exact: true }).click();
  await audition.getByText('All pages', { exact: true }).click();
  await inspect('audition', 'dialog.design-audition .artboard');
  await button('Cancel').click();
  await saved();
  assert.deepEqual((await current()).menu, project.menu);
  await button('My designs').click();
  await page.getByLabel('Design name').fill('Matinee');
  await button('Save design').click();
  await button('Audition Matinee').click();
  await button('Apply').click();
  await saved();
  await button('Export project').click();
  await button('Print cover or insert').click();
  await page.locator('dialog.print-studio footer button:enabled').waitFor();
  for (const kind of ['wrap', 'insert']) {
    if (kind === 'insert') await button('Insert').click();
    await inspect(kind, 'dialog.print-studio .ps-sheet');
    const bytes = await app.evaluate(async ({ BrowserWindow }) =>
      (await BrowserWindow.getAllWindows()[0]!.webContents.printToPDF({
        printBackground: true, preferCSSPageSize: true, pageSize: 'A4',
      })).length);
    assert(bytes > 3000, 'Expected printed artwork');
  }
  await button('Close print studio').click();
  await button('Find a command').click();
  await search.fill('Subtitle Studio');
  await search.press('Enter');
  await page.locator('.ss-header').getByRole('button', { name: 'Quick edit' }).click();
  await page.getByLabel('Subtitle file').setInputFiles(join(root, 'captions.srt'));
  await page.getByRole('spinbutton', { name: 'Shift (ms)' }).fill('150');
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, join(root, 'corrected.srt'));
  await button('Save copy').click();
  await button('Add subtitles to Family films').click();
  await page.getByRole('dialog').getByRole('button', { name: 'embedded', exact: true }).click();
  await page.getByText(/Subtitles added to/).waitFor();
  await page.locator('.save-state').filter({ hasText: /^(Saved|Unsaved changes)$/ }).waitFor();
  assert.equal(await page.locator('.save-state').innerText(), 'Saved', await page.locator('.notice.error').allInnerTexts().then(lines => lines.join(' ')));
  const [first, second] = (await current()).composition.films;
  assert.equal(first!.subtitleStreams.length, 0);
  const track = second!.subtitleStreams[0]!;
  assert(track.isEnabled && !track.isDefault);
  assert.equal(track.contributions[0]?.clipId, second!.clips[0]!.id);
  await button('Find a command').click();
  await search.fill('Media Inspector');
  await search.press('Enter');
  await button('Choose videos').click();
  await button('Open in Subtitle Studio').click();
  await app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath });
  }, join(root, 'extracted.srt'));
  await button('Save copy').click();
  await button('Add subtitles to Family films').click();
  await page.locator('.film-strip').waitFor();
  await saved();
  const streams = (await current()).composition.films[1]!.subtitleStreams;
  assert.deepEqual(streams.map(stream => stream.dvdLanguage), ['und', 'es']);
  for (const [kind, label] of [['mp4', 'Save a movie'], ['collection', 'Save a digital collection']] as const) {
    const file = join(root, kind === 'mp4' ? 'family.mp4' : 'Family');
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, file);
    await button('Export project').click();
    await button(label).click();
    await page.locator('.export-status').filter({
      hasText: kind === 'mp4' ? /MP4 saved|MP4 export (failed|cancelled)/ :
        /Movie collection saved|Movie collection export (failed|cancelled)/,
    }).waitFor({ timeout: 90_000 });
    const job = await page.evaluate(() => window.discComposer!.activity());
    assert.equal(job?.kind, kind);
    assert.equal(job.state, 'done', job.error);
    assert.equal(job.output, file);
    if (kind === 'mp4') assert((await stat(file)).size > 1000);
    else {
      const html = await readFile(join(file, 'index.html'), 'utf8');
      assert.match(html, /film-02\.mp4/);
      assert.match(html, /A small test/);
    }
    await button('Dismiss export status').click();
  }
  await stage('Burn');
  await page.getByText(/Ready to save/).waitFor();
  assert.equal(await page.locator('.disc-drive').count(), 0);
  await page.reload();
  await page.getByText(/Ready to save/).waitFor();
  assert.equal((await current()).stage, 'Burn');
  console.log('Workshop smoke passed · instant DVD, organizer, auditions, print, MP4, collection and resume');
}
