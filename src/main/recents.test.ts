import { expect, it } from 'vitest';
import { join } from 'node:path';
import { recentList } from './recents';

it('keeps a bounded, deduplicated history and excludes managed project copies', () => {
  const root = join(process.cwd(), 'profile');
  const list = Array.from({length: 12}, (_, n) => ({ name: 'video ' + n, path: join(process.cwd(), n + '.mov'), duration: 42 }));
  const entry = { ...list[7]!, name: 'reopened' };
  expect(recentList(root, list, entry)).toEqual([entry, ...list.filter((item) => item !== list[7])]);
  expect(recentList(root, list, { ...entry, path: join(root, 'packages', '1', 'film.mp4') })).toEqual(list);
  const other = { ...entry, path: root + '-other.mov' };
  expect(recentList(root, list, other)).toEqual([other, ...list.slice(0, 11)]);
});
