import assert from 'node:assert/strict';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ElectronApplication, Page } from 'playwright';
import sharp from 'sharp';

async function pgsSample(path: string) {
  const width = 540
  const height = 96
  const pixels = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="540" height="96">
    <rect width="100%" height="100%" fill="white"/>
    <text x="80" y="67" font-family="Arial" font-size="50" font-weight="bold">HELLO WORLD</text>
  </svg>`)).removeAlpha().greyscale().raw().toBuffer()
  const segment = (pts: number, type: number, bytes: Buffer) => {
    const header = Buffer.alloc(13)
    header.write('PG')
    header.writeUInt32BE(pts, 2)
    header[10] = type
    header.writeUInt16BE(bytes.length, 11)
    return Buffer.concat([header, bytes])
  }
  const rle: number[] = []
  for (let row = 0; row < height; row++) {
    const color = (x: number) => pixels[row * width + x]! < 128 ? 1 : 2
    for (let x = 0; x < width;) {
      const value = color(x)
      let run = 1
      while (x + run < width && color(x + run) === value) run++
      if (run === 1) rle.push(value)
      else if (run < 64) rle.push(0, 0x80 | run, value)
      else rle.push(0, 0xc0 | (run >> 8), run & 255, value)
      x += run
    }
    rle.push(0, 0)
  }
  const object = Buffer.alloc(11)
  object.writeUInt16BE(1)
  object[3] = 0xc0
  object.writeUIntBE(rle.length + 4, 4, 3)
  object.writeUInt16BE(width, 7)
  object.writeUInt16BE(height, 9)
  const pcs = Buffer.alloc(19)
  pcs.writeUInt16BE(640)
  pcs.writeUInt16BE(120, 2)
  pcs[7] = 0x80
  pcs[10] = 1
  pcs.writeUInt16BE(1, 11)
  const end = Buffer.from(pcs.subarray(0, 11))
  end[7] = 0
  end[10] = 0
  return writeFile(path, Buffer.concat([
    segment(90_000, 0x16, pcs),
    segment(90_000, 0x17, Buffer.from([1, 0, 0, 0, 0, 0, width >> 8, width & 255, 0, height])),
    segment(90_000, 0x14, Buffer.from([0, 0, 1, 16, 128, 128, 255, 2, 235, 128, 128, 255])),
    segment(90_000, 0x15, Buffer.concat([object, Buffer.from(rle)])),
    segment(90_000, 0x80, Buffer.alloc(0)), segment(270_000, 0x16, end), segment(270_000, 0x80, Buffer.alloc(0)),
  ]))
}

export async function checkSubtitleStudio(app: ElectronApplication, page: Page, root: string, video: string) {
  const folder = join(root, 'Subtitle samples');
  const batch = join(folder, 'Batch');
  await mkdir(batch, { recursive: true });
  await copyFile(video, join(batch, 'Film.mkv'));
  const captions = join(folder, 'Dialogue.srt');
  const sup = join(folder, 'Titles.sup');
  const text = '1\n00:00:01,000 --> 00:00:02,000\n[applause] Hello there.\n\n';
  await writeFile(captions, text);
  await pgsSample(sup);
  const studio = page.locator('main.subtitle-studio');
  const button = (name: string) => studio.getByRole('button', { name, exact: true });
  const header = (name: string) => studio.locator('.ss-header').getByRole('button', { name, exact: true }).click();
  const workflow = (name: string) => studio.getByRole('navigation', { name: 'Subtitle workflows' })
    .getByRole('button', { name, exact: true }).click();
  const pick = async (name: string, file: string) => {
    await app.evaluate(({ dialog }, path) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
      dialog.showSaveDialog = async () => ({ canceled: false, filePath: path });
    }, file);
    await button(name).click();
  };
  const enter = async () => {
    await page.getByRole('button', { name: 'Find a command' }).click();
    const search = page.getByRole('combobox', { name: 'Search commands' });
    await search.fill('Subtitle Studio');
    await search.press('Enter');
    await studio.waitFor();
  };
  const inspect = async (name: string) => {
    for (const [w, h] of [[760, 565], [1280, 800]] as const) {
      await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]!.setContentSize(w, h), [w, h] as const);
      await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [w, h]);
      const clipped = await studio.evaluate(async node => {
        window.scrollTo(0, 0);
        await document.fonts.ready;
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        return [node, ...node.querySelectorAll('button, input, select, .ss-panel')].filter(el => {
          const box = el.getBoundingClientRect();
          return box.width && (box.left < -1 || box.right > innerWidth + 1 || (el.matches('.ss-panel,main') && el.scrollWidth > el.clientWidth + 1));
        }).map(el => el.className || el.tagName);
      });
      assert.deepEqual(clipped, [], name + ' at ' + w);
      if (process.env.DISC_COMPOSER_LAYOUT_DIR) await page.screenshot({
        path: join(process.env.DISC_COMPOSER_LAYOUT_DIR, 'studio-' + name + '-' + w + '.png'), scale: 'css',
      });
    }
  };
  const details = studio.getByRole('region', { name: 'Job details' });
  const submit = async (name: string) => {
    await button(name).click();
    await details.locator('strong[data-status=completed], strong[data-status=failed]').waitFor({ timeout: name === 'Recognize text' ? 630_000 : 30_000 });
    const id = await details.getAttribute('data-job-id');
    assert(id);
    const job = await page.evaluate(id => window.discComposer!.studio!.job(id), id);
    assert.equal(job?.status, 'completed', name + ' · ' + job?.error);
    assert(job.result);
    console.log('Subtitle Studio passed · ' + name);
    return job.result;
  };
  await enter();
  const existing = await page.evaluate(async () => (await window.discComposer!.studio!.jobs()).length);
  await assert.rejects(page.evaluate(path => window.discComposer!.studio!.readText(path), captions), /Choose this file/);
  await header('File settings');
  await studio.getByLabel('Play on completion').uncheck();
  await button('Save settings').click();
  await studio.getByText('Settings saved.').waitFor();
  await workflow('Extract');
  await pick('Choose video', video);
  await studio.getByRole('button', { name: /Select stream/ }).first().click();
  await inspect('extract');
  const track = await submit('Extract track');
  assert(track.kind === 'extract' && track.artifacts.length === 1);
  assert.match(await readFile(track.artifacts[0]!.path, 'utf8'), /A small test/);
  await workflow('Batch');
  await pick('Choose folder', batch);
  const many = await submit('Extract all tracks');
  assert(many.kind === 'extract_batch' && many.artifacts.length === 1 && !many.failures.length);
  await workflow('Embed');
  await pick('Choose video', video);
  await pick('Choose subtitle 1', captions);
  await inspect('embed');
  const embed = await submit('Embed tracks');
  assert(embed.kind === 'embed');
  assert.equal((await page.evaluate(path => window.discComposer!.studio!.probe(path), embed.output)).streams.length, 2);
  await workflow('Convert');
  await pick('Choose subtitles', captions);
  const converted = await submit('Convert subtitles');
  assert(converted.kind === 'convert');
  assert.match(await readFile(converted.artifact.path, 'utf8'), /^WEBVTT/);
  await workflow('Timing');
  await pick('Choose subtitles', captions);
  await studio.getByLabel('Offset (ms)').fill('500');
  const synced = await submit('Adjust timing');
  assert(synced.kind === 'sync');
  assert.match(await readFile(synced.artifact.path, 'utf8'), /00:00:01,500/);
  await workflow('Scan');
  await pick('Choose subtitles', captions);
  await submit('Run quality scan');
  const report = join(folder, 'report.json');
  await pick('Export JSON', report);
  await details.getByText(/Report saved/).waitFor();
  assert.equal(JSON.parse(await readFile(report, 'utf8')).cueCount, 1);
  await workflow('Clean SDH');
  await pick('Choose subtitles', captions);
  const cleaned = await submit('Clean subtitles');
  assert(cleaned.kind === 'sdh_cleanup');
  const dialogue = await readFile(cleaned.artifact.path, 'utf8');
  assert.match(dialogue, /Hello there/);
  assert.doesNotMatch(dialogue, /applause/);
  const available = await page.evaluate(() => window.discComposer!.studio!.capabilities());
  const english = available.some(engine => engine.available && engine.languages.includes('eng'));
  if (english || process.env.WORKSHOP_TEST_APP || process.env.REQUIRE_SUBTITLE_OCR) {
    assert(english, JSON.stringify(available));
    await workflow('OCR');
    await pick('Choose image subtitles', sup);
    await inspect('ocr');
    const result = await submit('Recognize text');
    assert(result.kind === 'ocr');
    assert.match(await readFile(result.artifact.path, 'utf8'), /HELLO WORLD/i);
  } else console.log('English OCR unavailable. Install Tesseract and English data to include recognition.');
  await inspect('results');
  await details.getByRole('button', { name: 'Quick edit' }).click();
  await page.locator('.caption-preview').waitFor();
  await page.getByRole('button', { name: 'All subtitle tools' }).click();
  await header('Outputs');
  await studio.getByLabel('Search outputs').fill('Dialogue');
  await studio.getByText('Dialogue.synced.srt').first().waitFor();
  await inspect('outputs');
  assert.equal(await readFile(captions, 'utf8'), text);
  await page.reload();
  await enter();
  await header('Queue');
  await studio.getByLabel('Filter jobs').waitFor();
  assert.equal((await page.evaluate(() => window.discComposer!.studio!.jobs())).length, existing + (english ? 8 : 7));
  assert.equal(await page.evaluate(async () => (await window.discComposer!.studio!.settings()).sound.enabled), false);
  console.log('Subtitle Studio checks passed · local queue, file grants, reports, Quick edit and reload');
}
