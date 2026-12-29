import { Schema } from 'effect';
import { expect, test } from 'vitest';
import { auditionMenu, autoMotion, captureDesign, decodeDesigns, montageShots, surpriseLook, type Audition } from './creativeMenu';
import { keyAt, maxShots, resolveShot, validSequence } from './menuSequence';
import { composeLook, startMenu } from './menuStudio';
import { menuIssues, menuTargets } from './menuTargets';
import { createProject, newId } from './project';
import { WorkspaceMenuConfigViewSchema } from './schemas';
import { compileFilmTimeline, NTSC_OUTPUT_FRAME_RATE } from './services/filmTimeline';
import { generateChapterPages } from './services/menuChapterPageGeneration';
import { createDefaultDocument, documentFromConfig, documentToConfig, pageButtons } from './services/menuExperienceDocument';
import { asset, clip, composition, film } from './test/compositionFixture';
import { menuLooks } from './types/menuContract';

function workshop(tag: string) {
  const project = createProject(tag);
  const one = asset(tag + 'a');
  const two = asset(tag + 'b');
  project.composition = composition([one, two], [
    film(tag + 'film', [clip(tag + 'clip', one.id, { segments: [
      { startSeconds: 5, endSeconds: 30 }, { startSeconds: 72, endSeconds: 96 },
    ] })]),
    film(tag + 'extra', [clip(tag + 'outro', two.id)]),
  ]);
  const { films, chapters } = menuTargets(project);
  const start = startMenu(createDefaultDocument(), films, project.name, newId);
  const { state } = generateChapterPages(start, films[0]!, chapters, newId, films.length);
  project.menu = documentToConfig(state);
  return project;
}

const options: Audition = { allPages: true, colors: true, typography: true, layout: true, motion: 'saved' };

test('auto motion selects retained ranges across films and changes only the main backdrop sequence', () => {
  const project = workshop('Summer');
  project.menu.pages.reverse();
  const page = project.menu.pages.find((p) => p.id === project.menu.mainPageId)!;
  page.background.sequence = { join: 'wipe', tracks: [{ target: ':title', frames: [keyAt(0)] }] };
  const before = structuredClone(project);
  const next = autoMotion(project);
  expect(project).toEqual(before);
  expect(autoMotion(next)).toBe(next);
  expect(next.composition).toBe(project.composition);
  const main = next.menu.pages.find((p) => p.id === next.menu.mainPageId)!;
  expect(main).toMatchObject(page);
  expect(next.menu.pages[0]).toBe(project.menu.pages[0]);
  const sequence = main.background.sequence!;
  expect(sequence.montage).toBe(true);
  expect(validSequence(sequence)).toBe(true);
  const shots = sequence.shots!;
  expect(shots.length).toBeLessThanOrEqual(maxShots);
  expect(new Set(shots.map((s) => s.filmId)).size).toBe(2);
  expect(shots.some((s) => s.clipId === 'Summerclip' && s.sourceTimeUs >= 72e6)).toBe(true);
  for (const shot of shots) {
    const film = next.composition.films.find((f) => f.id === shot.filmId)!;
    const timeline = compileFilmTimeline(film, next.composition.mediaAssets, NTSC_OUTPUT_FRAME_RATE);
    expect(resolveShot(timeline, shot)).toBeDefined();
  }
  expect(menuIssues(next)).toEqual([]);
});

test('empty, unavailable and audio-only footage never becomes an automatic shot', () => {
  const project = createProject();
  expect(autoMotion(project)).toBe(project);
  project.composition = composition([
    asset('missing', { availability: 'missing' }), asset('changed', { availability: 'changed' }),
    asset('audio', { videoTrackCount: 0 }),
  ], [film('film', ['missing', 'changed', 'audio'].map((id) => clip(id, id)))]);
  expect(montageShots(project, 15e6)).toEqual([]);
  expect(autoMotion(project)).toBe(project);
});

test('personal designs carry style and geometry without project content, even on decode', () => {
  const source = autoMotion(workshop('PRIVATE'));
  const page = composeLook(documentFromConfig(source.menu).pages[0]!, 'Atlas');
  const button = pageButtons(page)[0]!;
  button.thumbnailPath = '/PRIVATE/photo';
  button.transition = { path: 'PRIVATE-video', sourceInUs: 0, sourceOutUs: 1e6 };
  button.label = 'PRIVATE-label';
  button.navigation.right = 'PRIVATE-link';
  button.x += 12;
  page.titleConfig.fontFamily = 'Script';
  page.background.imagePath = 'PRIVATE-cover';
  const camera = { target: ':camera', frames: [keyAt(0.2, { scale: 1.15 })] };
  page.background.sequence!.tracks = [{ target: 'PRIVATE-layer', frames: [keyAt(0.2)] }, camera];
  const saved = captureDesign(page, '  Sunset  ');
  expect(saved.name).toBe('Sunset');
  const serialized = JSON.stringify(saved);
  expect(serialized).not.toContain('PRIVATE');
  expect(serialized).not.toContain(button.id);
  expect(serialized).not.toContain('play_all');
  const [clean] = decodeDesigns([{
    ...saved, id: 'PRIVATE', title: { ...saved.title, text: 'PRIVATE' }, buttons: [button, ...saved.buttons.slice(1)],
    background: { ...saved.background, sequence: page.background.sequence, imagePath: 'PRIVATE' },
  }]);
  expect(clean).toEqual(saved);
  expect(() => decodeDesigns([{ ...saved, background: { look: 'unknown' } }])).toThrow();

  const target = workshop('Winter');
  const before = documentFromConfig(target.menu);
  const custom = { target: 'Winter-layer', frames: [keyAt(0.5)] };
  before.pages[0]!.background.sequence = { tracks: [custom] };
  const original = structuredClone(before);
  const draft = auditionMenu(target, before, before.mainPageId, { ...options, design: clean });
  expect(before).toEqual(original);
  expect(JSON.stringify(draft)).not.toContain('PRIVATE');
  expect(draft.pages[0]!.background.sequence?.tracks).toEqual([custom, camera]);
  expect(draft.pages[0]!.background.sequence?.shots?.every((s) => s.filmId.startsWith('Winter'))).toBe(true);
  expect(pageButtons(draft.pages[0]!)[0]!.x).toBe(button.x);
  for (const [i, styled] of draft.pages.entries()) {
    const old = before.pages[i]!;
    expect(styled.titleConfig).toMatchObject({ text: old.titleConfig.text, fontFamily: 'Script' });
    expect(styled.background.look).toBe('Atlas');
    expect(styled.defaultFocusButtonId).toBe(old.defaultFocusButtonId);
    expect(styled.elements.filter((el) => el.slot === 'decor')).toEqual(old.elements.filter((el) => el.slot === 'decor'));
    for (const [j, element] of pageButtons(styled).entries()) {
      const previous = pageButtons(old)[j]!;
      expect(element).toMatchObject({
        id: previous.id, label: previous.label, action: previous.action, navigation: previous.navigation,
      });
      if (old.kind === 'chapter') expect(element).toEqual({ ...previous, style: element.style });
    }
    if (i) expect(styled.background.sequence).toEqual(old.background.sequence);
  }
  const menu = Schema.decodeUnknownSync(WorkspaceMenuConfigViewSchema)(JSON.parse(JSON.stringify(documentToConfig(draft))));
  expect(menuIssues({ ...target, menu })).toEqual([]);
});

test('one page and individual style choices leave unrelated edits alone', () => {
  const project = workshop('Movie');
  const doc = documentFromConfig(project.menu);
  const main = doc.pages[0]!;
  const designed = composeLook(main, 'Velocity');
  const design = captureDesign(designed, 'Neon');
  const colors = auditionMenu(project, doc, main.id, {
    ...options, design, typography: false, layout: false, motion: 'keep', allPages: false,
  });
  expect(colors.pages[1]).toBe(doc.pages[1]);
  const styled = colors.pages[0]!;
  expect(styled.titleConfig).toEqual({ ...main.titleConfig, color: design.title.color });
  expect(styled.background.look).toBe(main.background.look);
  expect(styled.background.accent).toBe(design.background.accent);
  expect(styled.background.sequence).toBe(main.background.sequence);
  const unchanged = auditionMenu(project, doc, main.id, {
    ...options, design, colors: false, typography: false, layout: false, motion: 'keep',
  });
  expect(unchanged).toEqual(doc);
  for (const look of menuLooks) expect(surpriseLook(look)).not.toBe(look);
});

test('a saved montage falls back without footage and respects an existing destination edit', () => {
  const source = autoMotion(workshop('Source'));
  const design = captureDesign(documentFromConfig(source.menu).pages[0]!, 'Motion');
  const blank = createProject();
  const empty = documentFromConfig(blank.menu);
  const still = auditionMenu(blank, empty, empty.mainPageId, { ...options, design });
  expect(still.pages[0]!.background.sequence?.montage).toBeFalsy();
  expect(still.pages[0]!.background.filmId).toBeUndefined();
  expect(still.pages[0]!.titleConfig.text).toBe(empty.pages[0]!.titleConfig.text);
  const target = autoMotion(workshop('Target'));
  const doc = documentFromConfig(target.menu);
  const edited = doc.pages[0]!.background.sequence!;
  edited.shots = edited.shots!.slice(0, 1);
  const next = auditionMenu(target, doc, doc.mainPageId, { ...options, design });
  expect(next.pages[0]!.background.sequence?.shots).toEqual(edited.shots);
  const backdrop = auditionMenu(target, doc, doc.mainPageId, { ...options, design, motion: 'backdrop' });
  expect(backdrop.pages[0]!.background.sequence).toMatchObject({ shots: edited.shots, montage: false });
});
