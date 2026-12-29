import { once } from 'node:events';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron } from 'playwright';
import { checkSubtitleStudio } from './check-subtitle-studio.ts';
import { checkWorkshop } from './check-workshop.ts';
import { checkLayout } from './check-layout.ts';
import { checkDisc } from './check-disc.ts';
import { checkTrim, checkTrimPlayback } from './check-trim.ts';
import { checkChapterPlayhead } from './check-chapter-playhead.ts';

const root = await mkdtemp(join(tmpdir(), 'disc-composer-smoke-'));
const source = join(root, 'Smoke Original.webm');
const output = join(root, 'Smoke DVD');
const image = join(root, 'Smoke DVD.iso');
const archive = join(root, 'Smoke.nvcproject');
const profile = join(root, 'desktop-profile');
const cancelledOutput = join(root, 'Cancelled DVD');
const quitOutput = join(root, 'Quit DVD');
const rendererErrors = [];
const pageErrors = [];
const mainRejections = [];
let app;
let page;

async function launch() {
  const packaged = process.env.WORKSHOP_TEST_APP;
  app = await electron.launch({
    ...(packaged ? {
      executablePath: join(packaged, 'Contents/MacOS/Media Workshop'),
      env: { ...process.env, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', HOME: root },
    } : {}),
    // Keep pixel checks independent of the monitor's color profile.
    args: [...(packaged ? [] : ['.']), '--force-color-profile=srgb', `--user-data-dir=${profile}`],
    chromiumSandbox: process.env.DISC_COMPOSER_TEST_NO_SANDBOX !== '1',
  });
  app.on('console', (entry) => {
    if (entry.text().startsWith('[smoke:unhandled-rejection]')) mainRejections.push(entry.text());
  });
  // Only simulate the choices a human would make in native dialogs.
  await app.evaluate(({ dialog }, { source, output, image, archive }) => {
    process.on('unhandledRejection', (reason) => console.error('[smoke:unhandled-rejection]', reason));
    dialog.showOpenDialog = async (_window, options) => {
      const extensions = options.filters?.[0].extensions ?? [];
      const path = extensions.includes('iso') ? image : extensions.includes('nvcproject') ? archive : source;
      return { canceled: false, filePaths: [path] };
    };
    dialog.showSaveDialog = async (_window, options) => {
      const suffix = options.defaultPath.split('.').at(-1);
      return { canceled: false, filePath: suffix === 'nvcproject' ? archive : suffix === 'iso' ? image : output };
    };
  }, { source, output, image, archive });
  page = await app.firstWindow();
  if (process.platform === 'darwin') {
    const update = await app.evaluate(({ Menu }) => {
      const item = Menu.getApplicationMenu()?.getMenuItemById('workshop-updates');
      return [item?.label, item?.enabled];
    });
    assert.deepEqual(update, ['Check for Updates…', true]);
  }
  page.setDefaultTimeout(12_000);
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (entry) => {
    if (entry.type() === 'error') rendererErrors.push(entry.text());
  });
}

const saved = () => page.getByText('Saved', { exact: true }).waitFor();

async function holdNextEncoder(destination) {
  await app.evaluate(({ dialog }, destination) => {
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination });
    const children = process.getBuiltinModule('node:diagnostics_channel').channel('child_process');
    globalThis.smokeEncoder = new Promise((resolve) => {
      const observe = ({ process: child }) => {
        child.once('spawn', () => {
          if (!child.spawnfile.endsWith('/ffmpeg') ||
              !child.spawnargs.some((arg) => (arg.includes('.disc-composer-') && arg.endsWith('/title-0.mpg')) ||
                (arg.includes('.media-workshop-') && arg.endsWith('/verified.mkv')))) return;
          children.unsubscribe(observe);
          child.kill('SIGSTOP');
          resolve(child.pid);
        });
      };
      children.subscribe(observe);
    });
  }, destination);
}

const encoderPid = () => app.evaluate(() => Promise.race([
  globalThis.smokeEncoder,
  new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error('FFmpeg never reached title encoding.')), 12_000);
    timer.unref();
  }),
]));

async function assertEncoderClean(pid, destination) {
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
  await assert.rejects(stat(destination), { code: 'ENOENT' });
  assert.deepEqual((await readdir(root)).filter((entry) => entry.startsWith('.disc-composer-')), []);
}

async function closeApplication() {
  const child = app.process();
  if (child.exitCode !== null) {
    app = undefined;
    return;
  }
  const timer = setTimeout(() => child.kill('SIGTERM'), 12_000);
  try {
    const exited = once(child, 'exit');
    await app.evaluate(({ app }) => { setImmediate(() => app.quit()); }).catch((error) => {
      if (!/closed/i.test(String(error))) throw error;
    });
    const [code, signal] = await exited;
    app = undefined;
    assert.deepEqual([code, signal], [0, null]);
  } finally {
    clearTimeout(timer);
  }
}

const hasDvdVideo = execFileSync('ffmpeg', ['-hide_banner', '-demuxers'], { encoding: 'utf8' }).includes('dvdvideo');

function checkMenuFrames(folder, height) {
  const inputArgs = hasDvdVideo
    ? ['-f', 'dvdvideo', '-menu', '1', '-menu_vts', '0', '-pgc', '1', '-pg', '1', '-i', folder]
    : ['-i', join(folder, 'VIDEO_TS', 'VIDEO_TS.VOB')];
  const decoded = execFileSync('ffmpeg', [
    '-nostdin', '-v', 'error', ...inputArgs,
    '-map', '0:v:0', '-frames:v', '20', '-an', '-pix_fmt', 'yuv420p', '-f', 'framemd5', '-',
  ], { encoding: 'utf8' });
  assert.match(decoded, new RegExp('^#dimensions 0: 720x' + height + '$', 'm'));
  const frames = decoded.trimEnd().split('\n').filter((line) => !line.startsWith('#'));
  assert.equal(frames.length, 20);
  for (const line of frames) assert.match(line, /, [a-f0-9]{32}$/);
}
async function smoke() {
  execFileSync('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=320x240:r=30000/1001:d=4',
    '-f',
    'lavfi',
    '-i',
    'sine=sample_rate=48000:duration=4',
    '-c:v',
    'libvpx',
    '-threads',
    '2',
    '-deadline',
    'realtime',
    '-cpu-used',
    '8',
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'libopus',
    '-shortest',
    source,
  ]);
  const originalBytes = await readFile(source);
  await launch();
  if (process.env.WORKSHOP_TEST_DVD_DIR) {
    const ffmpeg = await realpath('out/mac-fixtures/bin/ffmpeg');
    const dvd = await realpath(join(process.env.WORKSHOP_TEST_DVD_DIR, 'dvdauthor'));
    const expected = [ffmpeg, await realpath('out/mac-fixtures/bin/ffprobe'), dvd,
      await realpath(join(process.env.WORKSHOP_TEST_DVD_DIR, 'spuunmux'))];
    await page.getByText('No tools selected', { exact: true }).waitFor();
    const initial = await page.evaluate(() => window.discComposer.tools());
    assert.ok(!initial.ffmpeg && !initial.ffprobe && !initial.dvdauthor);
    const approve = async paths => app.evaluate(({ dialog }, expected) => {
      dialog.showOpenDialog = async (_window, options) => ({
        canceled: false, filePaths: [expected[options.title === 'Choose FFmpeg' ? 0 : 2]],
      });
      dialog.showMessageBox = async (_window, options) => {
        if (options.message !== 'Trust and run these media tools?' || options.defaultId !== 0 ||
          !expected.every(path => options.detail.split('\n\n').includes(path))) throw new Error('Unexpected tool approval ' + JSON.stringify({ expected, options }));
        return { response: 1 };
      };
    }, paths);
    await approve(expected.slice(0, 2));
    await page.getByRole('button', { name: 'FFmpeg only…' }).click();
    await page.getByText('After restart', { exact: true }).waitFor();
    await closeApplication();
    await launch();
    await page.getByRole('button', { name: 'Activity and media tools' }).click();
    await page.getByText('Movie tools ready', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Close', exact: true }).click();
    assert.equal(await page.getByText('Check setup', { exact: true }).count(), 0);
    assert.equal(await realpath(await app.evaluate(({ app }) => app.getPath('userData'))), await realpath(profile));
    await page.getByRole('button', { name: 'New project', exact: true }).click();
    await page.getByRole('navigation', { name: 'DVD authoring stages' }).getByRole('button', { name: /^Burn/ }).click();
    await page.locator('.disc-readiness').getByText(/choose FFmpeg \+ DVD/).waitFor();
    assert.ok(await page.locator('.disc-actions .primary').isDisabled());
    await page.getByRole('button', { name: 'Projects', exact: true }).click();
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = async (_owner, options) => ({ response: options.buttons[1] === 'Delete project' ? 1 : 0 });
    });
    await page.locator('.remove-project').click();
    await page.locator('.remove-project').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Activity and media tools' }).click();
    assert.equal((await page.evaluate(() => window.discComposer.tools())).dvdauthor, false);
    await page.getByRole('button', { name: 'Advanced media tools' }).click();
    await approve(expected);
    await page.getByRole('button', { name: 'FFmpeg + DVD…' }).click();
    const alert = page.locator('.advanced-media [role="alert"]');
    await page.getByText('After restart', { exact: true }).or(alert).waitFor();
    assert.deepEqual(await alert.allTextContents(), []);
    assert.equal((await page.evaluate(() => window.discComposer.tools())).dvdauthor, false);
    await closeApplication();
    await launch();
    await page.waitForFunction(() => window.discComposer?.externalMediaActive);
    const ready = await page.evaluate(() => window.discComposer.tools());
    assert.ok(ready.ffmpeg && ready.ffprobe && ready.dvdauthor && ready.nativeIso && ready.nativeSubpictures);
    console.log('External setup, consent, movie-only mode, restart and DVD selection passed.');
  }
  await page.getByRole('heading', { name: 'Projects', exact: true }).waitFor();
  assert.equal(await realpath(await app.evaluate(({ app }) => app.getPath('userData'))), await realpath(profile));
  assert.equal(await page.title(), 'Media Workshop');
  if (process.env.WORKSHOP_TEST_APP) {
    assert.equal(await app.evaluate(({ app }) => app.isPackaged), true);
    assert.equal(await app.evaluate(() => process.env.PATH), '/usr/bin:/bin:/usr/sbin:/sbin');
  }
  await checkLayout(app, page, 'library');
  const captions = join(root, 'captions.srt');
  const videoWithCaptions = join(root, 'embedded.mkv');
  const exported = join(root, 'shifted.vtt');
  const fixture = '1\n00:00:01,000 --> 00:00:02,000\nA small test.\n';
  await writeFile(captions, fixture);
  execFileSync('ffmpeg', [
    '-nostdin', '-v', 'error', '-i', source, '-i', captions, '-map', '0', '-map', '1', '-c', 'copy', '-metadata:s:s:0', 'language=spa', videoWithCaptions,
  ]);
  if (process.argv.includes('--subtitles')) {
    await checkSubtitleStudio(app, page, root, videoWithCaptions);
    await closeApplication();
    assert.deepEqual([...rendererErrors, ...pageErrors, ...mainRejections], []);
    return;
  }
  await app.evaluate(({ dialog }, { videoWithCaptions, exported }) => {
    const open = dialog.showOpenDialog;
    const save = dialog.showSaveDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = open;
      return { canceled: false, filePaths: [videoWithCaptions] };
    };
    dialog.showSaveDialog = async () => {
      dialog.showSaveDialog = save;
      return { canceled: false, filePath: exported };
    };
  }, { videoWithCaptions, exported });
  const utility = (name) => page.getByRole('navigation', { name: 'Media utilities' })
    .getByRole('button', { name, exact: true }).click();
  await page.getByRole('button', { name: 'Activity and media tools' }).click();
  await page.getByText('Media tools ready').waitFor();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  // Use a real file-backed File so Electron's webUtils can resolve a drop.
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'sample-drop';
    input.hidden = true;
    document.body.append(input);
  });
  await page.locator('#sample-drop').setInputFiles(videoWithCaptions);
  await page.locator('#sample-drop').evaluate((input) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(input.files[0]);
    document.querySelector('.workshop-deck').dispatchEvent(new DragEvent('drop', { dataTransfer, bubbles: true }));
    input.remove();
  });
  await page.getByRole('button', { name: 'Inspect tracks' }).click();
  await page.getByRole('cell', { name: 'subrip' }).waitFor();
  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  await page.getByRole('button', { name: 'Inspect video', exact: true }).click();
  await utility('Media Converter');
  await page.getByRole('button', { name: 'Inspect video', exact: true }).waitFor();
  await utility('Media Inspector');
  await page.getByRole('button', { name: 'Choose videos' }).click();
  await page.locator('.inspector-tool .stage-header button:enabled').waitFor();
  await page.getByRole('cell', { name: 'subrip' }).waitFor();
  await checkLayout(app, page, 'inspector');
  await page.getByRole('button', { name: 'Open in Subtitle Studio' }).click();
  const preview = page.locator('.caption-preview');
  await preview.waitFor();
  assert.match(await preview.innerText(), /A small test\./);
  await checkLayout(app, page, 'subtitles');
  await page.locator('input[type=file]').setInputFiles(captions);
  await page.getByRole('heading', { name: /captions\.srt/ }).waitFor();
  await page.getByLabel('Shift (ms)').fill('-1500');
  assert.equal(await page.getByRole('button', { name: 'Save copy' }).isDisabled(), true);
  await page.getByLabel('Shift (ms)').fill('250');
  await page.getByRole('combobox', { name: 'Format' }).selectOption('vtt');
  await page.getByRole('button', { name: 'Save copy' }).click();
  await page.getByText('Saved a new subtitle file.').waitFor();
  assert.equal(await readFile(exported, 'utf8'), 'WEBVTT\n\n00:00:01.250 --> 00:00:02.250\nA small test.\n');
  assert.equal(await readFile(captions, 'utf8'), fixture);
  const longFile = join(root, 'long.srt');
  const fullCopy = join(root, 'long-copy.srt');
  const longText = Array.from({ length: 203 }, (_, i) =>
    `${i + 1}\n00:00:01,000 --> 00:00:02,000\nCaption ${i + 1}.`).join('\n\n') + '\n';
  await writeFile(longFile, longText);
  await page.locator('input[type=file]').setInputFiles(longFile);
  await page.getByRole('button', { name: 'Next cues' }).click();
  assert.match(await preview.innerText(), /Caption 101\./);
  assert.doesNotMatch(await preview.innerText(), /Caption 203\./);
  await app.evaluate(({ dialog }, filePath) => {
    const save = dialog.showSaveDialog;
    dialog.showSaveDialog = async () => {
      dialog.showSaveDialog = save;
      return { canceled: false, filePath };
    };
  }, fullCopy);
  await page.getByRole('button', { name: 'Save copy' }).click();
  await page.getByText('Saved a new subtitle file.').waitFor();
  assert.equal(await readFile(fullCopy, 'utf8'), longText);
  await page.getByRole('combobox', { name: 'Preview cue range' }).selectOption('2');
  assert.match(await preview.innerText(), /Caption 203\./);
  assert.doesNotMatch(await preview.innerText(), /Caption 1\./);
  await page.getByRole('button', { name: 'Show all', exact: true }).click();
  assert.match(await preview.innerText(), /Caption 1\./);
  assert.match(await preview.innerText(), /Caption 203\./);
  await utility('Disc Composer');
  await page.getByRole('button', { name: /embedded/ }).click();
  await page.getByRole('button', { name: 'Extract subtitles', exact: true }).click();
  const studio = page.locator('main.subtitle-studio');
  await studio.getByRole('button', { name: 'Select stream 2' }).click();
  const extractedFolder = join(root, 'From recent videos');
  await mkdir(extractedFolder);
  await app.evaluate(({ dialog }, folder) => {
    const open = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = open;
      return { canceled: false, filePaths: [folder] };
    };
  }, extractedFolder);
  await studio.getByRole('button', { name: 'Browse output folder' }).click();
  await studio.getByRole('button', { name: 'Extract track', exact: true }).click();
  await studio.getByRole('region', { name: 'Job details' }).getByRole('button', { name: 'Quick edit' }).click();
  await preview.waitFor();
  assert.match(await preview.innerText(), /A small test\./);
  await utility('Disc Composer');
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  const name = () => page.getByRole('textbox', { name: 'Project name' });
  await name().fill('Disc smoke');
  await name().press('Enter');
  const stage = async (name) => {
    await page
      .getByRole('navigation', { name: 'DVD authoring stages' })
      .getByRole('button', { name: new RegExp('^' + name + '( |$)') })
      .click();
    await page.getByRole('heading', { name, exact: true, level: 1 }).waitFor();
  };
  await page.getByRole('button', { name: 'Add originals' }).click();
  await page.locator('.film-strip button').filter({ hasText: 'Smoke Original' }).first().waitFor();
  await page.getByText('Saved', { exact: true }).waitFor();

  const chooseFrame = async (label, seconds) => {
    await page.getByRole('spinbutton', { name: label + ' frame (s)', exact: true }).fill(seconds);
    await page.getByRole('button', { name: 'Set ' + label.toLowerCase() + ' thumbnail', exact: true }).click();
    await page.getByRole('img', { name: label + ' thumbnail', exact: true }).waitFor();
  };
  await chooseFrame('Film', '0.5');
  await checkLayout(app, page, 'content');
  await page.locator('.organizer-sources > summary').click();
  await page.getByRole('button', { name: 'Use in workshop' }).first().click();
  await page.getByRole('button', { name: 'Inspect tracks' }).click();
  await page.getByRole('button', { name: 'Use in project' }).click();
  await saved();
  assert.equal((await page.evaluate(() => window.discComposer.projects()))[0].composition.mediaAssets.length, 1);
  await stage('Trim');
  await page.locator('.monitor video').waitFor();
  await checkLayout(app, page, 'trim');
  await checkTrim(page);
  await page.getByRole('spinbutton', { name: 'Cut start (s)' }).fill('1');
  await page.getByRole('spinbutton', { name: 'Cut end (s)' }).fill('1.5');
  await page.getByRole('button', { name: 'Remove range' }).click();
  await page.getByRole('button', { name: 'Restore range' }).waitFor();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page.getByRole('button', { name: 'Restore range' }).waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await page.getByRole('button', { name: 'Restore range' }).waitFor();

  await checkTrimPlayback(page);
  await stage('Chapters');
  await checkLayout(app, page, 'chapters');
  await page.getByRole('button', { name: 'Find scene changes' }).click();
  await page.waitForFunction(async () => {
    const [job] = await window.discComposer.jobs();
    return job?.kind === 'scenes' && job.state === 'done' && Array.isArray(job.suggestions);
  });
  await page.getByRole('button', { name: 'Activity and media tools' }).click();
  await page.getByRole('dialog', { name: 'Activity' }).getByText('Chapter suggestions ready').waitFor();
  await page.keyboard.press('Escape');
  await checkChapterPlayhead(page);
  await page.getByRole('button', { name: 'Add chapter' }).click();
  const marker = page.getByRole('button', { name: 'Move Chapter 2' });
  await marker.waitFor();
  await marker.press('ArrowRight');
  await page.getByRole('textbox', { name: 'Chapter label', exact: true }).fill('Scene');
  await page.getByRole('button', { name: 'Preview generation' }).focus();
  await page.getByRole('button', { name: 'Move Scene' }).waitFor();

  await stage('Trim');
  const cutStart = page.getByRole('spinbutton', { name: 'Cut start (s)' });
  const cutEnd = page.getByRole('spinbutton', { name: 'Cut end (s)' });
  await cutStart.fill('2');
  await cutEnd.fill('2.5');
  await page.getByRole('button', { name: 'Remove range' }).click();
  await stage('Chapters');
  await page.getByRole('button', { name: 'Review cut in Trim' }).click();
  await page.getByRole('button', { name: 'Play removed' }).waitFor();
  await page.getByText('00:02.000 – 00:02.500', { exact: false }).first().waitFor();
  await stage('Chapters');
  const recover = page.getByRole('button', { name: 'Move to retained footage' });
  await recover.click();
  await page.getByRole('button', { name: 'Move Scene' }).waitFor();
  const undo = page.getByRole('button', { name: 'Undo', exact: true });
  await undo.click();
  await recover.waitFor();
  await undo.click();
  await page.getByRole('button', { name: 'Move Scene' }).waitFor();

  await stage('Trim');
  await cutStart.fill('0.25');
  await page.getByRole('button', { name: 'Trim head' }).click();
  await cutEnd.fill('3.75');
  await page.getByRole('button', { name: 'Trim tail' }).click();
  assert.equal(await page.getByRole('button', { name: 'Restore range' }).count(), 3);

  await stage('Chapters');
  await chooseFrame('Start', '0.375');
  await chooseFrame('Scene', '1.25');
  await page.getByRole('spinbutton', { name: 'Interval (s)' }).fill('1');
  await page.getByRole('button', { name: 'Preview generation' }).click();
  await page.getByRole('button', { name: 'Apply generated markers' }).click();
  await page.getByRole('button', { name: 'Move Chapter 3' }).waitFor();
  await saved();
  const markers = await page.evaluate(async () => (await window.discComposer.projects())[0].composition.films[0].chapters);
  assert.equal(markers.filter((chapter) => chapter.kind === 'generated_interval').length, 2);
  await stage('Menu');
  await page.getByRole('checkbox', { name: 'Include DVD menu' }).click();
  await page.getByRole('button', { name: 'Smoke Original', exact: true }).last().waitFor();
  const liveButton = page.locator('.artboard.editing .art-button').filter({ hasText: 'Smoke Original' });
  await liveButton.click();
  await checkLayout(app, page, 'layer');
  const position = async () => page.evaluate(async () =>
    (await window.discComposer.projects())[0].menu.pages[0].buttons[0]);
  await saved();
  const initialButton = await position();
  const drag = async (locator, x, y) => {
    const box = await locator.boundingBox();
    assert.ok(box);
    const left = box.x + box.width / 2;
    const top = box.y + box.height / 2;
    await page.mouse.move(left, top);
    await page.mouse.down();
    await page.mouse.move(left + x, top + y, { steps: 6 });
    await page.mouse.up();
    await saved();
  };
  await drag(liveButton, 44, -24);
  assert.ok((await position()).x > initialButton.x);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await saved();
  assert.deepEqual(await position(), initialButton);
  await drag(page.locator('.resize-corner'), 20, 8);
  assert.ok((await position()).width > initialButton.width);
  await liveButton.dblclick();
  const editing = page.getByRole('textbox', { name: 'Edit on canvas' });
  await editing.fill('Play the film');
  await editing.press('Enter');
  await saved();
  assert.equal((await position()).label, 'Play the film');
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await saved();
  await liveButton.click();
  await page.getByText('Button thumbnail', {exact:true}).click();
  await chooseFrame('Menu entry', '2.0');
  await page.getByRole('button', { name: 'Designs', exact: true }).click();
  await page.getByText('Theme for all pages').click();
  await page.getByRole('combobox', { name: 'Theme' }).selectOption('screening-room');
  await page.getByText('Theme for all pages').click();
  await page.getByRole('button', { name: 'Cinema designs' }).click();
  await page.getByRole('button', { name: 'Pacific', exact: true }).click();
  await saved();
  assert.equal((await page.evaluate(() => window.discComposer.projects()))[0].menu.pages[0].background.look, 'Pacific');
  await page.getByRole('button', { name: 'Original designs' }).click();
  await page.getByRole('button', { name: 'Afterglow', exact: true }).click();
  await page.getByRole('button', { name: 'Alpine', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Edit undone.' }).getByRole('button', { name: 'Dismiss' }).click();
  await checkLayout(app, page, 'designs');
  const tool = (name) => page.getByRole('button', { name, exact: true });
  await tool('Artwork').click();
  await page.locator('.artwork-find').click();
  await page.locator('.artwork-screen[aria-busy=false] img').waitFor();
  const scrubber = page.getByRole('slider', { name: 'Scrub film' });
  await scrubber.press('Home');
  await tool('Next frame').click();
  await page.locator('.artwork-screen[aria-busy=false] img').waitFor();
  assert.ok(Number(await scrubber.inputValue()) > 0);
  await tool('Add image layer').click();
  await page.locator('.artboard.editing .art-photo img').waitFor();
  await tool('Remove layer').click();
  await tool('Artwork').click();
  await page.locator('.frame-tray button').first().click();
  await page.locator('.artboard.editing .art-photo').waitFor();
  await tool('Duplicate layer').click();
  assert.equal(await page.locator('.artboard.editing .art-photo').count(), 2);
  await tool('Remove layer').click();
  await page.locator('.layer-stack button').filter({ hasText: 'Chapter still' }).click();
  await tool('Remove layer').click();
  await saved();
  assert.equal(await page.locator('.artboard.editing .art-photo').count(), 0);
  await tool('Background').click();
  await checkLayout(app, page, 'background');
  const zoom = page.getByRole('slider', { name: /^Zoom/ });
  await zoom.press('ArrowRight');
  await page.getByRole('slider', { name: /^Position/ }).waitFor();
  await tool('Reset').click();
  assert.equal(await zoom.inputValue(), '1');
  const darken = page.getByRole('slider', { name: /^Darken/ });
  await darken.press('End');
  await tool('Remove still').click();
  assert.equal(await zoom.count(), 0);
  assert.equal(await darken.count(), 1, 'Darken must stay editable without a background image');
  assert.equal(await darken.inputValue(), '0.95');
  await darken.press('Home');
  await saved();
  const solid = await page.evaluate(async () => (await window.discComposer.projects())[0].menu.pages[0].background);
  assert.equal(solid.shade ?? 0, 0);
  assert.ok(!solid.filmId);
  await page.locator('.frame-tray button').first().click();
  await tool('Motion').click();
  await checkLayout(app, page, 'motion');
  await tool('Film montage').click();
  await tool('Cinematic Romance').click();
  await page.locator('.artboard.editing video').first().waitFor();
  await tool('Pause motion').click();
  await tool('Keyframes').click();
  const playhead = page.getByRole('slider', { name: 'Menu playhead' });
  await playhead.press('Home');
  await tool('Next key').click();
  assert.equal(Number(await playhead.inputValue()), 0.17);
  await page.getByRole('checkbox', { name: 'Snap to beats' }).check();
  await playhead.click();
  await tool('Add key').click();
  await saved();
  const sequence = await page.evaluate(async () => (await window.discComposer.projects())[0].menu.pages[0].background.sequence);
  assert.ok(sequence.montage && sequence.shots.length);
  assert.equal(sequence.bpm, 120);
  assert.equal(sequence.tracks.find(t => t.target === ':title').frames.length, 5);
  await tool('Remove key').click();
  await tool('Montage').click();
  await page.getByRole('combobox', { name: 'Film for shot 1' }).waitFor();
  await tool('Clear page motion').click();
  await tool('Effects').click();
  await tool('Pan and return').click();
  await tool('Play motion').click();
  await tool('Pause motion').click();
  await tool('Still').click();
  await tool('Safe area').click();
  await page.locator('.artboard.editing .safe-margin').waitFor();
  await tool('Expand canvas').click();
  assert.equal(await page.locator('.studio-inspector').isVisible(), false);
  await page.keyboard.press('Escape');
  await page.locator('.studio-inspector').waitFor();
  await tool('Safe area').click();
  await tool('Test on TV').click();
  await page.getByRole('group', { name: 'DVD remote' }).waitFor();
  await page.getByRole('button', { name: 'Back to design' }).click();
  await page.locator('.artboard.editing .art-heading').click();
  await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Smoke screening');
  await liveButton.click();
  await saved();
  assert.equal((await page.evaluate(() => window.discComposer.projects()))[0].menu.pages[0].titleConfig.text, 'Smoke screening');
  await page.locator('.artboard.editing .art-heading').click();
  await saved();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');

  await page.getByRole('button', { name: 'Dark mode' }).click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  const size = async (width, height) => {
    await app.evaluate(({ BrowserWindow }, [width, height]) => {
      BrowserWindow.getAllWindows()[0].setContentSize(width, height);
    }, [width, height]);
    await page.waitForFunction(([width, height]) => innerWidth === width && innerHeight === height, [width, height]);
  };
  await size(820, 620);
  assert.ok(await page.getByRole('navigation', { name: 'DVD authoring stages' }).isVisible());
  assert.ok(await page.getByRole('textbox', { name: 'Title', exact: true }).isVisible());
  await tool('Pages and layers').click();
  await page.locator('.layer-stack button').first().click();
  await page.getByRole('textbox', { name: 'Button label' }).waitFor();
  await size(1280, 800);

  assert.equal((await position()).action.type, 'play_film');
  const compileProof = async (height) => {
    await stage('Preview');
    if (height === 480) {
      await page.locator('.directions').waitFor();
      await checkLayout(app, page, 'preview');
      const aspect = page.getByRole('combobox', { name: 'Aspect ratio' });
      await aspect.selectOption('4:3');
      await saved();
      await checkLayout(app, page, 'standard');
      await stage('Menu');
      await page.locator('.look-book').waitFor();
      await checkLayout(app, page, 'classic');
      await stage('Preview');
      await aspect.selectOption('16:9');
      await saved();
    }
    await page.getByRole('button', { name: 'Compile DVD proof' }).click();
    await page.getByText('Compiled DVD menu', { exact: true }).waitFor({ timeout: 45_000 });
    await page.waitForFunction(
      () => (document.querySelector('video[aria-label="Compiled menu playback"]')?.readyState ?? 0) >= 2,
    );
    const proof = await page.evaluate(async () => (await window.discComposer.jobs()).find((job) => job.kind === 'proof'));
    assert.equal(proof.state, 'done');
    checkMenuFrames(proof.output, height);
  };
  await compileProof(480);
  await stage('Burn');
  await checkLayout(app, page, 'burn');
  await size(760, 620);
  await page.getByRole('button', { name: 'Raspberry case' }).click();
  assert.equal(await page.locator('.tray').getAttribute('data-color'), 'berry');
  const { clientWidth, scrollWidth } = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }));
  assert.equal(scrollWidth, clientWidth, 'Burn must fit the workspace excluding the OS scrollbar');
  await size(1280, 800);
  await checkDisc(page);
  await page.getByRole('combobox', { name: 'Format', exact: true }).selectOption('PAL');
  await compileProof(576);
  if (process.env.DISC_COMPOSER_SMOKE_SCREENSHOT)
    await page.screenshot({ path: process.env.DISC_COMPOSER_SMOKE_SCREENSHOT });
  const enter = page.getByRole('button', { name: 'Enter', exact: true });
  await enter.hover();
  const contrast = await enter.evaluate((node) => {
    const { color, backgroundColor } = getComputedStyle(node);
    const luminance = (rgb) => rgb.match(/\d+/g).slice(0, 3).reduce((total, channel, i) => {
      const c = Number(channel) / 255;
      const linear = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      return total + linear * [0.2126, 0.7152, 0.0722][i];
    }, 0);
    const a = luminance(color), b = luminance(backgroundColor);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  assert(contrast >= 4.5, 'Keep the remote Enter label readable on hover');
  await enter.click();
  await page.getByRole('button', { name: 'Pause', exact: true }).click();
  await page.getByRole('combobox', { name: 'Chapter', exact: true }).selectOption({ label: 'Scene' });
  await page.getByRole('combobox', { name: 'Aspect ratio' }).selectOption('4:3');
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await page.getByRole('button', { name: 'Pause', exact: true }).waitFor();
  await page.waitForFunction(
    () => {
      const video = document.querySelector('video');
      return !!video && video.readyState >= 2 && !video.paused;
    },
    undefined,
    { timeout: 10_000 },
  );

  await stage('Burn');
  await page.getByRole('heading', { name: 'Disc plan' }).waitFor();
  await page.getByRole('button', { name: 'Save DVD folder' }).click();
  const authorJob = () => page
    .locator('summary')
    .filter({ hasText: 'Author DVD' })
    .getByText('done · 100%', { exact: false });
  await authorJob().waitFor({ timeout: 30_000 });
  await page.getByRole('heading', { name: 'DVD files created' }).waitFor();
  for (const file of ['VIDEO_TS.IFO', 'VIDEO_TS.VOB', 'VTS_01_0.IFO', 'VTS_01_1.VOB']) {
    assert.ok((await stat(join(output, 'VIDEO_TS', file))).size > 0, file);
  }
  await page.getByRole('combobox', { name: 'Output', exact: true }).selectOption('iso');
  assert.equal(await page.locator('.disc-title').textContent(), 'DVD files');
  await page.getByRole('button', { name: 'Create DVD ISO' }).click();
  const authorSummaries = page.locator('summary').filter({ hasText: 'Author DVD' });
  await authorSummaries.nth(1).waitFor();
  await authorSummaries.first().getByText('done · 100%', { exact: false }).waitFor({ timeout: 45_000 });
  const isoJob = await page.evaluate(async () => (await window.discComposer.jobs()).find((job) => job.kind === 'author'));
  assert.equal(isoJob.output, image);
  assert.ok((await stat(image)).size > 0);
  const tools = await page.evaluate(() => window.discComposer.tools());
  await page.locator('.drive-tools summary').click();
  await page.getByRole('button', { name: 'Verify existing ISO' }).click();
  const verifyJob = page.locator('details').filter({ has: page.locator('summary').filter({ hasText: 'Verify ISO image' }) });
  await verifyJob.locator('summary').getByText('done · 100%', { exact: false }).waitFor();
  await page.getByRole('heading', { name: 'ISO file checked' }).waitFor();
  assert.equal(await page.getByText('DVD written and checked').count(), 0);
  const digest = createHash('sha256').update(await readFile(image)).digest('hex');
  assert.ok((await verifyJob.textContent()).includes('SHA-256 ' + digest));
  if (process.platform !== 'darwin') {
    assert.equal(await page.getByRole('button', { name: 'Burn and verify ISO' }).count(), 0);
    assert.equal(tools.cdrecord, undefined);
    const denied = await page.evaluate(async () => {
      try { await window.discComposer.optical('burn'); }
      catch (error) { return error.message; }
    });
    assert.match(denied, /supported on macOS/);
    if (process.platform === 'linux') {
      const bin = join(root, 'optical-tools');
      const argsFile = join(root, 'cdrecord-args');
      await mkdir(bin);
      for (const [name, body] of Object.entries({
        drutil: "echo 'Type: DVD-R Name: /dev/disk98765\nSpace Free: 4.70GB blocks: 2298496\nWritability: blank'",
        hdiutil: `case "$6" in
          */dvd-burn-*/project.iso)
            test "$1" = burn && test "$5" = -verifyburn && test -s "$6" || exit 2
            printf '%s' "$6" > "$DISC_COMPOSER_SMOKE_BURN_ARGS.direct"
            exit 0;;
        esac
        echo 'hdiutil: burn: no CD/DVD drives present' >&2
        exit 1`,
        cdrecord: `if [ "$1" = -scanbus ]; then
          echo "2,0,0 200) 'SMOKE' 'DVD' '1' Removable CD-ROM"
          exit 0
        fi
        printf '%s\\n' "$@" > "$DISC_COMPOSER_SMOKE_BURN_ARGS"
        echo 'Smoke burner stopped before writing media' >&2
        exit 1`,
      })) await writeFile(join(bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
      const oldPath = await app.evaluate(({ dialog }, { bin, argsFile }) => {
        const previous = process.env.PATH;
        process.env.PATH = bin + ':' + previous;
        process.env.DISC_COMPOSER_SMOKE_BURN_ARGS = argsFile;
        Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
        dialog.showMessageBox = async () => ({ response: 1 });
        return previous;
      }, { bin, argsFile });
      try {
        await page.reload();
        await page.locator('.drive-tools summary').click();
        const picker = page.getByRole('combobox', { name: 'Burn method' });
        assert.equal(await picker.inputValue(), 'auto');
        assert.equal(await picker.locator('option[value=cdrecord]').count(), 1);
        await page.getByRole('button', { name: 'Burn and verify ISO' }).click();
        await page.locator('summary').filter({ hasText: 'Burn' }).getByText(/failed ·/).waitFor();
        const burn = await page.evaluate(async () => (await window.discComposer.jobs()).find((job) => job.kind === 'burn'));
        await page.getByRole('heading', { name: 'DVD burn failed' }).waitFor();
        assert.equal(await page.locator('.disc-table').getAttribute('data-side'), 'back');
        assert.equal(await page.locator('.disc-cover').count(), 0);
        assert.equal(await page.getByText('DVD written and checked').count(), 0);
        assert.match(burn.error, /Smoke burner stopped before writing media/);
        assert.deepEqual((await readFile(argsFile, 'utf8')).trimEnd().split('\n'),
          ['dev=2,0,0', 'gracetime=0', '-v', '-dao', '-data', 'driveropts=burnfree', image]);
        // On this Linux-only synthetic drive the fake drutil exits successfully.
        await picker.selectOption('drutil');
        await page.getByRole('button', { name: 'Burn and verify ISO' }).click();
        await page.getByRole('heading', { name: 'DVD written and checked' }).waitFor();
        assert.equal(await page.locator('.disc-cover').count(), 0);
        await page.getByRole('button', { name: 'Eject disc' }).click();
        await page.getByRole('heading', { name: 'Eject command completed' }).waitFor();
        assert.equal(await page.getByText('DVD written and checked').count(), 0);
        await page.getByRole('button', { name: 'Back to disc plan' }).click();
        const direct = page.getByRole('button', { name: 'Burn to disc', exact: true });
        await page.getByRole('combobox', { name: 'Output', exact: true }).selectOption('disc');
        await app.evaluate(({ dialog }) => {
          dialog.showMessageBox = async (_window, options) => {
            globalThis.smokeConfirm = options;
            return { response: 0 };
          };
        });
        await direct.click();
        await page.waitForFunction(() => document.querySelector('.disc-actions .primary:enabled'));
        const prompt = await app.evaluate(() => globalThis.smokeConfirm);
        assert.equal(prompt.defaultId, 0);
        assert.match(prompt.detail, /disk98765/);
        assert.equal((await page.evaluate(() => window.discComposer.jobs()))[0].kind, 'eject');
        await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 1 }); });
        await direct.click();
        await page.getByRole('heading', { name: 'DVD written and checked' }).waitFor({ timeout: 45000 });
        const temporary = await readFile(argsFile + '.direct', 'utf8');
        assert.ok(temporary.startsWith(profile + '/dvd-burn-'));
        await assert.rejects(stat(temporary), { code: 'ENOENT' });
        await page.getByRole('button', { name: 'Back to disc plan' }).click();
      } finally {
        await app.evaluate((_electron, oldPath) => {
          Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
          process.env.PATH = oldPath;
          delete process.env.DISC_COMPOSER_SMOKE_BURN_ARGS;
        }, oldPath);
      }
    }
  }
  await page.getByRole('combobox', { name: 'Output', exact: true }).selectOption('folder');
  await saved();
  if (process.platform !== 'win32') {
    await holdNextEncoder(cancelledOutput);
    await page.getByRole('button', { name: 'Save DVD folder' }).click();
    const pid = await encoderPid();
    await page.getByRole('heading', { name: 'Preparing DVD files' }).waitFor();
    assert.equal(await page.locator('.disc-table').getAttribute('data-activity'), 'work');
    await page.getByRole('button', { name: 'Cancel job', exact: true }).click();
    await page.getByText(/cancelled ·/).waitFor();
    await page.getByRole('heading', { name: 'DVD authoring cancelled' }).waitFor();
    assert.equal(await page.locator('.disc-table').getAttribute('data-activity'), 'idle');
    await assertEncoderClean(pid, cancelledOutput);
  }

  await page.getByRole('button', { name: 'Light mode' }).click();
  await saved();
  const priorPid = app.process().pid;
  if (process.platform !== 'win32') {
    await holdNextEncoder(quitOutput);
    await page.getByRole('button', { name: 'Save DVD folder' }).click();
    const pid = await encoderPid();
    await closeApplication();
    await assertEncoderClean(pid, quitOutput);
    const history = JSON.parse(await readFile(join(profile, 'jobs.json'), 'utf8'));
    assert.equal(history[0].state, 'cancelled');
  } else await closeApplication();

  await launch();
  assert.notEqual(app.process().pid, priorPid);
  await page.getByRole('heading', { name: 'Burn', level: 1, exact: true }).waitFor();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'light');
  await page.locator('summary').filter({ hasText: 'DVD settings' }).click();
  assert.equal(await page.locator('.disc-job').count(), 0);
  assert.equal(await page.locator('.tray').getAttribute('data-color'), 'berry');
  assert.equal(await page.getByRole('combobox', { name: 'Format', exact: true }).inputValue(), 'PAL');
  assert.equal(await authorJob().count(), 2);
  assert.equal(await page.getByRole('textbox', { name: 'Project name' }).inputValue(), 'Disc smoke');
  await stage('Chapters');
  assert.equal(await page.getByRole('textbox', { name: 'Chapter label', exact: true }).count(), 3);
  await page.getByRole('button', { name: 'Move Scene' }).waitFor();
  await page.getByRole('img', { name: 'Scene thumbnail' }).waitFor();
  await stage('Trim');
  assert.equal(await page.getByRole('button', { name: 'Restore range' }).count(), 3);
  assert.deepEqual(await readFile(source), originalBytes);
  const stored = JSON.parse(await readFile(join(profile, 'jobs.json'), 'utf8'));
  assert.equal(stored.find((job) => job.kind === 'verifyIso').state, 'done');
  // Simulate failed storage only inside this disposable profile, then try closing the window.
  const projectsDir = join(profile, 'projects');
  await page.getByText('Saved', { exact: true }).waitFor();
  await rename(projectsDir, projectsDir + '-held');
  await writeFile(projectsDir, 'test storage fault');
  await name().fill('Recovered edit');
  await name().press('Enter');
  await page.getByText('Unsaved changes', { exact: true }).waitFor();
  const keptOpen = app.evaluate(({ BrowserWindow, dialog }) => new Promise((resolve) => {
    const window = BrowserWindow.getAllWindows()[0];
    dialog.showMessageBoxSync = (_owner, options) => {
      resolve(options.buttons[0]);
      return 0;
    };
    window.close();
  }));
  assert.equal(await keptOpen, 'Keep editing');
  await rm(projectsDir);
  await rename(projectsDir + '-held', projectsDir);
  await page.getByRole('button', { name: 'Retry save' }).click();
  await page.getByText('Saved', { exact: true }).waitFor();
  await page.reload();
  assert.equal(await name().inputValue(), 'Recovered edit');
  const [original] = await page.evaluate(() => window.discComposer.projects());
  const thumbnails = (p) => [
    p.composition.films[0].thumbnailPath, p.composition.films[0].startChapterThumbnailPath,
    p.composition.films[0].chapters[0].thumbnailPath,
    p.menu.pages[0].buttons.find((button) => button.label === 'Smoke Original').thumbnailPath,
  ];
  const originals = await Promise.all(thumbnails(original).map((path) => readFile(path)));
  assert.equal(new Set(originals.map((bytes) => createHash('sha256').update(bytes).digest('hex'))).size, 4);
  await page.getByRole('button', { name: 'Export project', exact: true }).click();
  await page.getByRole('button', { name: 'Save as package' }).click();
  await page.getByText('Project package saved.').waitFor();
  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  await page.locator('.open-project .tray[data-color="berry"]').waitFor();
  await page.getByRole('button', { name: 'Import package' }).click();
  await page.getByRole('heading', { name: 'Content', exact: true }).waitFor();
  await page.reload();
  await page.getByRole('img', { name: 'Film thumbnail', exact: true }).waitFor();
  const imported = (await page.evaluate(() => window.discComposer.projects())).find((p) => p.id !== original.id);
  const importedFilm = imported.composition.films[0];
  assert.equal(imported.menu.pages[0].background.filmId, importedFilm.id);
  assert.equal(imported.menu.pages[0].background.look, 'Alpine');
  assert.equal(imported.menu.pages[0].titleConfig.text, 'Smoke screening');
  assert.deepEqual([importedFilm.thumbnailTimeUs, importedFilm.startChapterThumbnailTimeUs,
    importedFilm.chapters[0].thumbnailTimeUs, imported.menu.pages[0].buttons.find((b) => b.label === 'Smoke Original').thumbnailTimeUs],
    [500000, 375000, 1250000, 2000000]);
  assert.deepEqual(await Promise.all(thumbnails(imported).map((path) => readFile(path))), originals);

  await page.getByRole('button', { name: 'Projects', exact: true }).click();
  const remove = page.getByRole('button', { name: 'Delete Recovered edit' });
  const answer = async (choice) => app.evaluate(({ dialog }, response) => {
    dialog.showMessageBox = async () => ({ response, checkboxChecked: false });
  }, choice);
  await answer(0);
  await remove.first().click();
  await page.waitForFunction(() => !document.querySelector('button[aria-label^="Delete "]:disabled'));
  assert.equal(await remove.count(), 2);
  // Change the saved project while its native confirmation is open.
  await app.evaluate(({ dialog }, previous) => {
    dialog.showMessageBox = async (owner) => {
      const updated = { ...previous, name: 'Edited during confirmation' };
      await owner.webContents.executeJavaScript('window.discComposer.save(...' + JSON.stringify([updated, previous]) + ')');
      return { response: 1 };
    };
  }, original);
  const conflict = await page.evaluate((id) => window.discComposer.deleteProject(id).then(
    () => null, (error) => error.message,
  ), original.id);
  assert.match(conflict, /changed while deletion was being confirmed/);
  const staleSave = await page.evaluate((previous) => window.discComposer.save(
    { ...previous, name: 'Stale edit' }, previous,
  ).then(() => null, (error) => error.message), original);
  assert.match(staleSave, /newer edit or deletion/);
  const latest = await page.evaluate(() => window.discComposer.projects());
  assert.equal(latest.find((item) => item.id === original.id).name, 'Edited during confirmation');
  await page.reload();
  await answer(1);
  await page.getByRole('button', { name: 'Delete Edited during confirmation' }).click();
  await page.waitForFunction(() => document.querySelectorAll('button[aria-label^="Delete "]').length === 1);
  await remove.click();
  await remove.waitFor({ state: 'detached' });
  await page.reload();
  await page.getByText(/Your DVD projects will appear here/).waitFor();
  await page.getByRole('button', { name: 'Clear list' }).click();
  await page.locator('.contact-sheet').waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.discComposer.recentMedia()), []);
  for (const dir of [join(profile, 'packages', imported.id), join(profile, 'thumbnails', original.id), join(profile, 'proofs', original.id)]) {
    await assert.rejects(stat(dir), { code: 'ENOENT' });
  }
  const dialogChoices = async (input, destination) => app.evaluate(({ dialog }, { input, destination }) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [input] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: destination });
  }, { input, destination });
  const streams = (file) => JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'json', file,
  ], { encoding: 'utf8' })).streams.map((stream) => stream.codec_name);
  const converted = join(root, 'movie.mkv');
  await utility('Media Converter');
  await dialogChoices(videoWithCaptions, converted);
  await page.getByRole('button', { name: 'Open video' }).click();
  await page.getByRole('checkbox', { name: /audio/ }).uncheck();
  const saveMkv = page.getByRole('button', { name: 'Save MKV' });
  await checkLayout(app, page, 'converter');
  const x264 = execFileSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).includes(' libx264 ');
  if (x264) await page.getByRole('combobox', { name: 'Video' }).selectOption('h264');
  await saveMkv.click();
  await page.getByText(converted, { exact: true }).waitFor();
  assert.deepEqual(streams(converted), [x264 ? 'h264' : 'vp8', 'subrip']);
  if (process.env.WORKSHOP_TEST_APP && process.platform === 'darwin') {
    const hevc = join(root, 'apple.mkv');
    await dialogChoices(videoWithCaptions, hevc);
    const videoMode = page.getByRole('combobox', { name: 'Video' });
    await videoMode.selectOption('hevc');
    await saveMkv.click();
    await page.getByText(hevc, { exact: true }).waitFor();
    assert.deepEqual(streams(hevc), ['hevc', 'subrip']);
    await videoMode.selectOption('h264');
  }
  if (process.platform !== 'win32') {
    const cancelled = join(root, 'cancelled.mkv');
    await holdNextEncoder(cancelled);
    await saveMkv.click();
    const stopped = await encoderPid();
    await page.getByRole('button', { name: 'Cancel export' }).click();
    await page.getByRole('heading', { name: 'Video conversion cancelled', exact: true }).waitFor();
    assert.equal(await page.evaluate(async () => (await window.discComposer.jobs())[0].state), 'cancelled');
    await assertEncoderClean(stopped, cancelled);
    assert.deepEqual((await readdir(root)).filter((name) => name.startsWith('.media-workshop-')), []);
  }
  const batch = join(root, 'Movies');
  await app.evaluate(({ dialog }, { source, videoWithCaptions, batch }) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [source, videoWithCaptions] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: batch });
  }, { source, videoWithCaptions, batch });
  await page.getByRole('button', { name: 'Open video' }).click();
  await page.getByRole('button', { name: 'Save 2 MKVs' }).click();
  await page.getByText(batch, { exact: true }).waitFor();
  const files = (await readdir(batch)).sort();
  assert.equal(files.length, 2);
  assert.deepEqual(streams(join(batch, files[0])), ['vp8', 'opus']);
  assert.deepEqual(streams(join(batch, files[1])), ['vp8', 'opus', 'subrip']);
  if (hasDvdVideo) {
    const extracted = join(root, 'title-1.mkv');
    await utility('Disc Extractor');
    // Hold a non-modal picker open until the user cancels the pending scan.
    await app.evaluate(({ dialog }) => {
      dialog.showOpenDialog = () => new Promise((resolve) => { globalThis.finishPicker = resolve; });
    });
    await page.getByRole('button', { name: 'Open DVD folder' }).click();
    await page.getByRole('button', { name: 'Cancel scan' }).click();
    await app.evaluate((_electron, path) => globalThis.finishPicker({ canceled: false, filePaths: [path] }), output);
    await page.getByRole('button', { name: 'Cancel scan' }).waitFor({ state: 'detached' });
    assert.equal(await page.locator('.conversion-editor').count(), 0);
    await dialogChoices(output, extracted);
    await page.getByRole('button', { name: 'Open DVD folder' }).click();
    await saveMkv.waitFor();
    await checkLayout(app, page, 'extractor');
    await saveMkv.click();
    await page.getByText(extracted, { exact: true }).waitFor();
    assert.ok(streams(extracted).includes('mpeg2video'));
  }
  if (x264) await checkWorkshop(app, page, root, [source, videoWithCaptions]);
  await checkSubtitleStudio(app, page, root, videoWithCaptions);
  if (process.env.WORKSHOP_TEST_APP && process.platform === 'darwin') {
    const movie = join(root, 'apple.mp4');
    execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', source, '-c:v', 'h264_videotoolbox',
      '-ac', '2', '-c:a', 'aac_at', movie]);
    assert.deepEqual(streams(movie), ['h264', 'aac']);
    await dialogChoices(movie, null);
    await page.evaluate(async () => {
      const api = window.discComposer;
      const [input] = await api.pick('video');
      for (const mode of ['first', 'soundtrack']) {
        const media = document.createElement(mode === 'first' ? 'video' : 'audio');
        media.muted = true;
        let timer;
        try {
          media.src = await api.previewMedia(input, mode);
          await Promise.race([
            new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Playback timeout ' + mode)), 10000); }),
            (async () => {
              await media.play();
              await new Promise((resolve, reject) => {
                media.onseeked = resolve;
                media.onerror = () => reject(Error('Seek failed ' + mode));
                media.currentTime = 2;
              });
              if (media.currentTime < 1.95 || (mode === 'first' && !media.videoWidth)) throw Error('Invalid preview ' + mode);
            })(),
          ]);
        } finally {
          clearTimeout(timer);
          media.pause();
          media.removeAttribute('src');
          media.load();
        }
      }
    });
    console.log('Packaged HEVC with subtitles, H.264/AAC preview and soundtrack playback and seeking passed.');
  }
  assert.deepEqual(await readFile(source), originalBytes);
  assert.equal(createHash('sha256').update(await readFile(image)).digest('hex'), digest);
  assert.ok((await stat(archive)).size > 0);
  await closeApplication();
  assert.deepEqual(rendererErrors, []);
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(mainRejections, []);
  console.log(
    'Electron smoke checked MKV export, inspected a video, extracted a text track, converted subtitles, passed all six stages, decoded 20 frames apiece from authored NTSC and PAL menus, authored a DVD folder and verified an app-built ISO, reaped active encoders on cancel and quit, cold-restarted the profile, generated and customized chapters, transferred a package with thumbnails, and confirmed safe deletion. 0 renderer console errors, page errors, or main-process unhandled rejections.',
  );
}
try {
  await smoke();
} finally {
  if (app) {
    // A failed assertion can leave this disposable profile dirty. Only the
    // failure cleanup may discard edits, never a normal close or a burn prompt.
    await app.evaluate(({ dialog }) => {
      const show = dialog.showMessageBoxSync;
      dialog.showMessageBoxSync = (owner, options) =>
        options.message === 'This project has unsaved changes.' && options.buttons?.[1] === 'Discard unsaved changes'
          ? 1 : show(owner, options);
    }).catch(() => {});
    await closeApplication().catch(error => console.error('Smoke cleanup:', error.message));
  }
  await rm(root, { recursive: true, force: true });
}
