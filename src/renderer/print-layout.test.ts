import { expect, test } from 'vitest';
import { createProject } from '$lib/project';
import { asset, clip, film, us } from '$lib/test/compositionFixture';
import { printLayout, printPages } from './print-layout';

test('uses disc order, retained durations and the selected film without changing the project', () => {
  const project = createProject();
  const first = film('first', [clip('cut', 'a', {
    segments: [{ startSeconds: 3, endSeconds: 18 }, { startSeconds: 80, endSeconds: 85 }],
  })]);
  const second = { ...film('second', [clip('whole', 'b')], { discOrder: 1 }), thumbnailPath: '/art.jpg' };
  project.composition = { mediaAssets: [asset('a'), asset('b')], films: [second, first] };
  const layout = printLayout(project, second.id);
  expect(layout.entries.map((row) => [row.number, row.name, row.duration])).toEqual([
    ['01', 'first', '00:20'], ['02', 'second', '01:40'],
  ]);
  expect(layout.duration).toBe('02:00');
  expect(layout.artwork[layout.initial]?.picture).toEqual({ path: '/art.jpg' });
  expect(layout.entries[0]?.picture).toEqual({ path: '/tmp/a.mp4', timeUs: us(3) });
  expect(project.composition.films[0]).toBe(second);
});

test('honors the main menu, limits style values to colors and skips a trimmed-out poster anchor', () => {
  const project = createProject();
  const main = project.menu.pages[0]!;
  main.background = { ...main.background, accent: 'url(file:///bad)', imagePath: '/still.png', color: '#AABBCC' };
  project.menu.pages.unshift({ ...main, id: 'other', background: { color: '#000000', motion: 'still' } });
  const retained = clip('clip', 'movie', { segments: [{ startSeconds: 12, endSeconds: 30 }] });
  const movie = film('movie', [retained], { posterAnchor: { clipId: retained.id, sourceTimeUs: us(5) } });
  project.composition = { mediaAssets: [asset('movie')], films: [movie] };
  const layout = printLayout(project, null);
  expect(layout.artwork[layout.initial]?.picture.path).toBe('/still.png');
  expect(layout.entries[0]?.picture?.timeUs).toBe(us(12));
  expect(layout.accent).toBe('#ff974e');
  expect(layout.ground).toBe('#aabbcc');
});

test.each([0, 1, 9, 10, 18, 99])('wrap summarizes and inserts include all %i films once', (count) => {
  const project = createProject();
  project.composition = {
    mediaAssets: [],
    films: Array.from({ length: count }, (_, i) => film('film ' + i, [], { discOrder: i })),
  };
  const { entries } = printLayout(project, null);
  const wrap = printPages(entries, 'wrap');
  expect(wrap).toHaveLength(1);
  expect(wrap[0]!.rows.length + wrap[0]!.more).toBe(count);
  expect(wrap[0]!.more).toBe(count > 9 ? count - 8 : 0);
  const inserts = printPages(entries, 'insert');
  expect(inserts).toHaveLength(Math.max(1, Math.ceil(count / 9)));
  expect(inserts.flatMap((page) => page.rows)).toEqual(entries);
  expect(inserts.every((page) => page.more === 0)).toBe(true);
});
