// Only offer published Mac builds. Never execute or navigate to a URL from the response.
export const releasesPage = 'https://github.com/mostlyhandy/media-workshop/releases';
const feed = 'https://api.github.com/repos/mostlyhandy/media-workshop/releases?per_page=100';

// Dictate-style alphas advance the patch number. Betas have a numeric sequence.
export function parseRelease(version: string) {
  const parts = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta\.([1-9]\d*)))?$/.exec(version);
  if (!parts) return;
  const channel = !parts[4] ? 'stable' : parts[4] === 'alpha' ? 'alpha' : 'beta';
  const rank = { alpha: 0, beta: 1, stable: 2 }[channel];
  const order = [...parts.slice(1, 4).map(Number), rank, Number(parts[5] ?? 0)];
  if (order.every(Number.isSafeInteger)) return { channel, rank, order };
}

export function selectUpdate(current: string, entries: unknown, external = false) {
  const installed = parseRelease(current);
  if (!installed || !Array.isArray(entries)) throw new Error('Invalid version or release list');
  let best = installed.order;
  let version: string | undefined;
  let published = false;
  for (const entry of entries) {
    if (!entry || entry.draft !== false || !entry.published_at || typeof entry.tag_name !== 'string' ||
        !entry.tag_name.startsWith('v') || !Array.isArray(entry.assets)) continue;
    const candidate = entry.tag_name.slice(1);
    const parts = parseRelease(candidate);
    if (!parts || entry.prerelease !== (parts.channel !== 'stable') || parts.rank < installed.rank) continue;
    const name = 'Media-Workshop-' + (external ? 'External-' : '') + candidate + '-arm64.';
    if (!entry.assets.some((asset: { name?: string; state?: string; size?: number } | null) =>
      asset?.state === 'uploaded' && (asset.size ?? 0) > 0 &&
      (asset.name === name + 'zip' || asset.name === name + 'dmg'))) continue;
    published = true;
    const changed = parts.order.findIndex((part, i) => part !== best[i]);
    if (changed >= 0 && parts.order[changed]! > best[changed]!) {
      best = parts.order;
      version = candidate;
    }
  }
  return version ? { status: 'available' as const, version, url: releasesPage + '/tag/v' + version }
    : { status: published ? 'current' as const : 'empty' as const };
}

export async function checkForUpdates(version: string, request: typeof globalThis.fetch = globalThis.fetch, external = false) {
  const response = await request(feed, {
    redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10_000),
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Media-Workshop' },
  });
  if (!response.ok) throw new Error('GitHub returned ' + response.status);
  return selectUpdate(version, await response.json(), external);
}
