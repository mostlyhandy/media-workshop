import { describe, expect, it } from 'vitest';
import { authorXml, chapterSchedule, dvdPreflight, dvdRate, dvdauthorArgs, keyframeSchedule, timeAt } from './dvd';
import { applySourceChecks, createProject, mapProjectPaths, reconcileProject } from './project';
import { projectSubtitles, readSrt } from './subtitles';
import { resolveMenuTarget } from './types/menu.types';
import { menuTargets } from './menuTargets';
import { menuLayout, spumuxMenuXml } from './menuLayout';
import { asset, clip, film, us } from './test/compositionFixture';
import {
  chapterId,
  compileFilmTimeline,
  filmSubtitleStreamId,
  projectFilmToSource,
  subtitleAssetId,
} from './services/filmTimeline';
import { microseconds, type FilmSubtitleStream } from './types/filmComposition.types';
import {
  createButtonElement,
  documentFromConfig,
  documentToConfig
} from './services/menuExperienceDocument';

it('estimates authored streams from retained duration, negotiated rates and menu time', () => {
  const project = createProject();
  project.composition = {
    mediaAssets: [asset('a')],
    films: [film('main', [clip('one', 'a', { segments: [
      { startSeconds: 20, endSeconds: 30 }, { startSeconds: 45, endSeconds: 60 },
    ] })])],
  };
  project.menu.enabled = false;
  expect(dvdPreflight(project).estimatedBytes).toBe(25 * (8_000_000 + 192_000) / 8);
  project.settings.audio = 'PCM';
  project.settings.videoKbps = 9000;
  project.menu.enabled = true;
  const plan = dvdPreflight(project);
  const seconds = project.menu.pages.reduce((n, page) => n + page.durationUs, 0) / 1_000_000;
  expect(seconds).toBeGreaterThan(0);
  expect(plan.estimatedBytes).toBe(Math.ceil(25 * 9_600_000 / 8 + seconds * 8_192_000 / 8));
});

describe.each(['NTSC', 'PAL'] as const)('%s chapter and muxer rules', (format) => {
  const rate = dvdRate(format);
  const source = asset('original');
  const base = film('film', [
    clip('clip', source.id, { segments: [{ startSeconds: 0, endSeconds: 4 }] }),
  ]);
  const timeline = compileFilmTimeline(base, [source], rate);
  const marker = (frame: number) => {
    const projection = projectFilmToSource(timeline, microseconds(timeAt(frame, rate)))!;
    return {
      id: chapterId('chapter-' + frame),
      label: 'Frame ' + frame,
      kind: 'manual' as const,
      anchor: { clipId: projection.clipId, sourceTimeUs: projection.sourceTimeUs },
    };
  };
  const minimum = format === 'NTSC' ? 12 : 10;
  it('refuses below-minimum intervals including between the implicit Start and a marker', () => {
    expect(() => chapterSchedule({ ...base, chapters: [marker(minimum - 1)] }, timeline, rate)).toThrow(
      /"Start" at .*Minimum chapter spacing/,
    );
    expect(() =>
      chapterSchedule({ ...base, chapters: [marker(23), marker(22 + minimum)] }, timeline, rate),
    ).toThrow(/"Frame 23".*"Frame /);
  });
  it('accepts exact minimum and preserves a user marker at frame zero', () => {
    const marks = chapterSchedule(
      { ...base, chapters: [marker(0), marker(minimum), marker(minimum * 2)] },
      timeline,
      rate,
    );
    expect(marks.map((mark) => mark.frame)).toEqual([0, minimum, minimum * 2]);
    expect(marks[0]!.id).toBe('chapter-0');
  });
});

it('suppresses cut keyframes and competing pre-roll inside chapter lead-ins', () => {
  const chapters = [23, 36, 67].map((frame) => ({ id: String(frame), label: '', frame, timeUs: 0 }));
  expect(keyframeSchedule(chapters, [0, 6, 21, 29, 48, 64, 89], 18)).toEqual([
    5, 23, 36, 48, 49, 67, 89,
  ]);
});

it('clips, splits, rejoins and shifts subtitle cues against retained footage', () => {
  const source = asset('original');
  const original = clip('clip', source.id, {
    segments: [
      { startSeconds: 1, endSeconds: 2 },
      { startSeconds: 3, endSeconds: 5 },
    ],
  });
  const target = film('Film', [original]);
  const rate = dvdRate('NTSC');
  const timeline = compileFilmTimeline(target, [source], rate);
  const subtitle = subtitleAssetId('source-subtitle');
  const stream: FilmSubtitleStream = {
    id: filmSubtitleStreamId('sub'),
    name: 'English',
    dvdLanguage: 'en',
    role: 'subtitles',
    isEnabled: true,
    isDefault: true,
    contributions: [{ clipId: original.id, subtitleAssetId: subtitle }],
  };
  const parsed = readSrt(
    '1\n00:00:00,000 --> 00:00:04,000\nRetained\n\n2\n00:00:02,100 --> 00:00:02,700\nRemoved\n\nbroken',
  );
  const result = projectSubtitles(
    timeline, stream, new Map([[subtitle, { ...parsed, mediaAssetId: source.id }]]), rate,
  );
  expect(result.cues).toEqual([{ startUs: 0, endUs: 2_000_000, text: 'Retained' }]);
  expect(result.impact).toMatchObject({
    source: 2,
    removed: 1,
    split: 1,
    coalesced: 1,
    clipped: 1,
    shifted: 1,
    parseFailures: 1,
  });
});

it('generates safe DVD, menu button and directional XML', () => {
  const project = createProject();
  const document = documentFromConfig(project.menu);
  const page = document.pages[0]!;
  const first = createButtonElement(page, {
    id: 'chapter',
    label: 'Chapter',
    action: { type: 'play_chapter', filmId: 'target', chapterId: 'mark' },
    at: { x: 20, y: 40 },
  });
  const second = createButtonElement(page, {
    id: 'all',
    label: 'Play all',
    action: { type: 'play_all' },
    at: { x: 20, y: 170 },
  });
  const menu = documentToConfig({
    ...document,
    isConfigured: true,
    enabled: true,
    pages: [{ ...page, elements: [first, second], defaultFocusButtonId: first.id }],
  });
  const title = {
    id: 'target',
    file: '/a & b/title.mpg',
    audioLanguage: 'eng',
    subtitles: [{ language: 'spa', isDefault: true }],
    chapters: [
      { id: 'start', label: 'Start', timeUs: 0, frame: 0 },
      { id: 'mark', label: 'Mark', timeUs: 1_001_000, frame: 30 },
    ],
  };
  const content = authorXml(project.settings, [title], menu, {
    pages: ['/a & b/menu.mpg'],
    transitions: new Map(),
  });
  expect(content).toContain('g0 = 0; jump title 1 chapter 2;');
  expect(content).toContain('g0 = 1; jump title 1;');
  expect(content).toContain('<pgc><pre>g0 = 0; jump menu 1;</pre></pgc>');
  expect(content).toContain('chapters="00:00:00.000,00:00:01.001"');
  expect(content).toContain('file="/a &amp; b/title.mpg"');
  expect(content).toContain('subtitle = 64;');
  const layout = menuLayout(menu.pages[0]!, 576);
  expect(layout.every((button) => button.y0 % 2 === 0 && button.y1 % 2 === 0)).toBe(true);
  expect(spumuxMenuXml(layout, '/a & b/highlight.png', '/select.png')).toMatch(
    /a &amp; b.*button1.*down="button2"/,
  );
  expect(dvdauthorArgs('/a b/disc', '/control.xml')).toEqual(['-o', '/a b/disc', '-x', '/control.xml']);
});

it('reconciles portable identities, preserving all internal references and source anchors', () => {
  const project = createProject();
  const source = { ...asset('original'), linkedPath: '/original.mov' };
  const original = clip('clip', source.id, { segments: [{ startSeconds: 0, endSeconds: 3 }] });
  const mark = {
    id: chapterId('mark'),
    label: 'Scene',
    kind: 'manual' as const,
    anchor: { clipId: original.id, sourceTimeUs: us(1) },
  };
  const assembled = { ...film('film', [original]), chapters: [mark], posterAnchor: mark.anchor };
  const page = project.menu.pages[0]!;
  const document = documentFromConfig(project.menu);
  const button = createButtonElement(document.pages[0]!, {
    label: 'Scene',
    action: { type: 'play_chapter', filmId: assembled.id, chapterId: mark.id },
  });
  project.menu.pages[0] = {
    ...page,
    filmId: assembled.id,
    buttons: [button],
    customElements: [
      {
        type: 'image',
        id: 'still',
        x: 1,
        y: 1,
        width: 20,
        height: 20,
        mediaSource: { type: 'chapter_still', filmId: assembled.id, chapterId: mark.id },
      },
    ],
  };
  project.composition = { mediaAssets: [source], films: [assembled] };
  const portable = mapProjectPaths(project, () => 'media/0001-original.mov');
  const imported = reconcileProject(portable);
  const current = imported.composition.films[0]!;
  expect(imported.id).not.toBe(project.id);
  expect(current.id).not.toBe(assembled.id);
  expect(current.clips[0]!.mediaAssetId).toBe(imported.composition.mediaAssets[0]!.id);
  expect(current.chapters[0]!.anchor).toEqual({ clipId: current.clips[0]!.id, sourceTimeUs: us(1) });
  expect(imported.menu.pages[0]!.buttons[0]!.action).toEqual({
    type: 'play_chapter',
    filmId: current.id,
    chapterId: current.chapters[0]!.id,
  });
  expect(imported.menu.pages[0]!.customElements[0]!).toMatchObject({
    mediaSource: { filmId: current.id, chapterId: current.chapters[0]!.id },
  });
  expect(imported.composition.mediaAssets[0]!.linkedPath).toBe('media/0001-original.mov');
});

it('applies source checks without overwriting newer edits or relinks', () => {
  const checked = asset('original');
  const project = createProject();
  const updated = { ...checked, thumbnailPath: '/new-thumbnail.jpg' };
  project.composition = { mediaAssets: [updated], films: [] };
  const missing = { ...checked, availability: 'missing' as const };
  expect(applySourceChecks(project, [checked], [missing]).composition.mediaAssets[0]!)
    .toEqual({ ...updated, availability: 'missing' });
  const relinked = { ...updated, linkedPath: '/new-original.mov' };
  project.composition = { mediaAssets: [relinked], films: [] };
  expect(applySourceChecks(project, [checked], [missing]).composition.mediaAssets[0]!).toBe(relinked);
});

it('resolves the implicit Start chapter separately for each film', () => {
  const project = createProject();
  const source = asset('source');
  const first = film('first', [clip('first-clip', source.id)]);
  const second = film('second', [clip('second-clip', source.id)]);
  project.composition = { films: [first, second], mediaAssets: [source] };
  const action = { type: 'play_chapter' as const, filmId: second.id, chapterId: 'start' };
  expect(resolveMenuTarget(action, menuTargets(project))).toMatchObject({ kind: 'chapter', filmId: second.id });
});
