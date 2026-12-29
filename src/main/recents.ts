import { Effect, Schema, Semaphore } from 'effect';
import { isAbsolute, join, relative, sep } from 'node:path';
import { atomicJson, readJson } from './storage';
import type { RecentMedia } from '$lib/bridge';

const history = Schema.Array(Schema.Struct({
  path: Schema.String, name: Schema.String, duration: Schema.Finite,
}));
// Files owned by an imported package disappear with their project. Don't offer
// them as independent originals in a second project.
export function recentList(root: string, previous: readonly RecentMedia[], next: RecentMedia) {
  const rel = relative(root, next.path);
  if (!isAbsolute(next.path) || !(isAbsolute(rel) || rel.startsWith('..' + sep))) return [...previous];
  return [next, ...previous.filter((entry) => entry.path !== next.path)].slice(0, 12);
}

export function recentStore(root: string) {
  const file = join(root, 'recent-media.json');
  const lock = Semaphore.makeUnsafe(1);
  const list = () => readJson(file, history).pipe(Effect.map((rows) => [...(rows ?? [])]));
  const remember = (entry: RecentMedia) => lock.withPermit(
    Effect.flatMap(list(), (rows) => atomicJson(file, recentList(root, rows, entry))),
  );
  return { list, remember, clear: () => lock.withPermit(atomicJson(file, [])) };
}
