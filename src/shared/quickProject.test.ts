import { expect, test } from 'vitest';
import { Schema } from 'effect';
import { ProjectSchema } from './schemas';
import { asset, us } from './test/compositionFixture';
import { applyCover, assemble, attachCaption, fitQuality, quickMenu } from './quickProject';
import { mp4Language, subtitleLanguage } from './subtitleLanguage';
import { dvdPreflight, dvdRate } from './dvd';
import { menuIssues } from './menuTargets';
import { subtitleAssetId } from './services/filmTimeline';
import { documentFromConfig } from './services/menuExperienceDocument';
import { remoteWarnings } from './menuStudio';
import { splitFilmAtFilmTime, splitFilmIntoSeparateFilms, trimClipHeadTo } from './services/filmCompositionEditing';
import { ids, newId } from './project';

const videos = Array.from({ length: 36 }, (_, i) => asset(newId(), { name: 'Run ' + (i + 1) }));

test('a quick movie keeps source anchors, a matching poster and playable chapter pages', () => {
  const project = assemble(videos.slice(0, 4), false);
  project.menu = quickMenu(project, 'Obsidian');
  const poster = applyCover(project, { asset: videos[2]!, timeUs: us(3) }, '/tmp/cover.jpg');
  expect(poster.settings).toMatchObject({ aspect: '4:3', format: 'PAL' });
  const film = poster.composition.films[0]!;
  expect(film.posterAnchor).toEqual({ clipId: film.clips[2]!.id, sourceTimeUs: us(3) });
  expect(film.thumbnailTimeUs).toBe(us(203));
  expect(film.chapters.map(c => c.label)).toEqual(['Run 2', 'Run 3', 'Run 4']);
  expect(poster.menu.pages[0]!.background.imagePath).toBe('/tmp/cover.jpg');
  expect(poster.menu.pages[1]!.buttons.filter(b => b.action.type === 'play_chapter')).toHaveLength(4);
  expect(menuIssues(poster)).toEqual([]);
  expect(dvdPreflight(poster).duration).toBe(400);
  expect(Schema.decodeUnknownSync(ProjectSchema)(poster).menu).toMatchObject({ enabled: true });
});

test.each([1, 3, 9, 10, 36])('separate titles have a remote-accessible index at %i films', count => {
  const project = assemble(videos.slice(0, count), true);
  project.menu = quickMenu(project, 'Afterglow');
  const ready = fitQuality(project);
  expect(ready.settings.videoKbps).toBe(dvdPreflight(ready).recommendedKbps);
  expect(menuIssues(ready)).toEqual([]);
  expect(documentFromConfig(ready.menu).pages.flatMap(remoteWarnings)).toEqual([]);
  expect(ready.menu.pages.flatMap(p => p.buttons.flatMap(b =>
    b.action.type === 'play_film' ? [b.action.filmId] : []))).toEqual(ready.composition.films.map(f => f.id));
});

test('apply copy adds a selectable stream only to matching clips and keeps existing streams', () => {
  const original = assemble(videos.slice(0, 3), false);
  const video = videos[1]!;
  const prepare = () => ({
    id: subtitleAssetId(newId()), mediaAssetId: video.id, codec: 'srt', language: 'spa',
    provenance: { kind: 'external' as const, sourcePath: '/tmp/edit.srt' },
    preparationState: 'ready' as const, filePath: '/tmp/edit.srt',
  });
  const copy = prepare();
  const first = attachCaption(original, video, copy);
  const second = attachCaption(first, video, prepare());
  expect(original.composition.films[0]!.subtitleStreams).toHaveLength(0);
  expect(second.composition.films[0]!.subtitleStreams).toHaveLength(2);
  expect(second.composition.films[0]!.subtitleStreams[0]).toMatchObject({
    dvdLanguage: 'es', isEnabled: true, isDefault: false,
    contributions: [{ clipId: original.composition.films[0]!.clips[1]!.id, subtitleAssetId: copy.id }],
  });
  expect(() => attachCaption(original, video, copy, 'missing')).toThrow(/film/);
});

test('extracted and imported tracks keep their language across DVD and MP4 tags', () => {
  for (const [dvd, mp4] of Object.entries({ en: 'eng', de: 'deu', pl: 'pol', tl: 'tgl', he: 'heb', zh: 'zho' })) {
    expect(subtitleLanguage(mp4)).toBe(dvd);
    expect(mp4Language(dvd)).toBe(mp4);
  }
  expect(['iw', 'in', 'ji', 'und', 'spa', ''].map(mp4Language)).toEqual(['heb', 'ind', 'yid', 'und', 'spa', 'und']);
  const variants = 'alb arm baq bur chi cze dut fre geo ger gre ice mac mao may per rum slo tib wel'.split(' ');
  expect(variants.map(subtitleLanguage)).toEqual('sq hy eu my zh cs nl fr ka de el is mk mi ms fa ro sk bo cy'.split(' '));
  expect(subtitleLanguage('und')).toBe('und');
});

test('the saved poster follows the footage through both split commands and clears on a cut', () => {
  const project = applyCover(assemble(videos.slice(0, 2), false), { asset: videos[1]!, timeUs: us(3) }, '/cover.png');
  const { composition } = project;
  const film = composition.films[0]!;
  const rate = dvdRate(project.settings.format);
  for (const result of [
    splitFilmIntoSeparateFilms(composition, film.id, [], ids),
    splitFilmAtFilmTime(composition, film.id, us(100), [], rate, ids),
  ]) {
    const [a, b] = result.composition.films;
    expect(a!.thumbnailPath).toBeNull();
    expect(b!.thumbnailPath).toBe('/cover.png');
    expect(b!.thumbnailTimeUs).toBe(us(3));
  }
  const trimmed = trimClipHeadTo(composition, film.id, film.clips[1]!.id, us(5), ids);
  expect(trimmed.composition.films[0]!.thumbnailPath).toBeNull();
});

test('five-minute suggestions for a long movie are optional and never create a short tail', () => {
  const sources = [asset(newId(), { durationSeconds: 1210 })];
  expect(assemble(sources, false).composition.films[0]!.chapters).toHaveLength(0);
  const initial = assemble(sources, false, true);
  expect(initial.composition.films[0]!.chapters.map(c => c.anchor.sourceTimeUs)).toEqual([us(300), us(600), us(900)]);
});
