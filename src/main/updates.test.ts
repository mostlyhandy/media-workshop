import { expect, it, vi } from 'vitest';
import { checkForUpdates, releasesPage, selectUpdate } from './updates';

function release(version: string) {
  return {
    tag_name: 'v' + version, published_at: '2026-12-28', draft: false, prerelease: version.includes('-'),
    html_url: 'https://example.org/',
    assets: [{ name: 'Media-Workshop-' + version + '-arm64.zip', state: 'uploaded', size: 123 }],
  };
}

it('offers later alphas in numeric order and allows graduation to beta or stable', () => {
  const current = '0.0.1-alpha';
  const later = release('0.0.10-alpha');
  later.assets[0]!.name = 'Media-Workshop-0.0.10-alpha-arm64.dmg';
  expect(selectUpdate(current, [release(current)]).status).toBe('current');
  expect(selectUpdate(current, [later, release('0.0.2-alpha')])).toEqual({
    status: 'available', version: '0.0.10-alpha', url: releasesPage + '/tag/v0.0.10-alpha',
  });
  expect(selectUpdate(current, [release('0.0.1-beta.1')])).toMatchObject({ version: '0.0.1-beta.1' });
  expect(selectUpdate(current, [release('0.0.1'), release('0.0.1-beta.9')])).toMatchObject({ version: '0.0.1' });
  expect(selectUpdate('0.0.1-beta.1', [later]).status).toBe('empty');
  expect(selectUpdate('0.0.1', [later]).status).toBe('empty');
  expect(selectUpdate(current, [release('0.0.02-alpha'), release('0.0.2-alpha.1'),
    { ...later, prerelease: false }, { ...later, draft: true }]).status).toBe('empty');
});

it('compares numeric versions and only opens the canonical tag page', () => {
  const updates = ['0.1.0-beta.2', '0.1.0-beta.10', '0.1.0-beta.3'].map(release);
  expect(selectUpdate('0.1.0-beta.1', updates)).toEqual({
    status: 'available', version: '0.1.0-beta.10', url: releasesPage + '/tag/v0.1.0-beta.10',
  });
  expect(selectUpdate('0.1.0-beta.10', updates).status).toBe('current');
  expect(selectUpdate('0.2.0', [release('0.1.0'), release('0.3.0-beta.1')]).status).toBe('current');
  expect(selectUpdate('0.1.0-beta.1', [release('0.1.0')]).status).toBe('available');
});

it('ignores drafts, source-only, malformed, mismatched or incomplete releases', () => {
  const next = release('1.0.0');
  expect(selectUpdate('0.1.0-beta.1', [
    { ...next, draft: true }, { ...next, assets: [] }, { ...next, published_at: null },
    { ...next, prerelease: true }, release('1.0.0/../../evil'), release('1.0.0-beta.0'),
    { ...next, assets: [null, { ...next.assets[0], size: 0 }, { ...next.assets[0], state: 'new' }] },
    { ...next, assets: release('1.1.0').assets },
  ]).status).toBe('empty');
  expect(() => selectUpdate('0.1.0', {})).toThrow();
});

it('requests only public release metadata and distinguishes a failed check from no releases', async () => {
  const request = vi.fn(async () => Response.json([]));
  expect((await checkForUpdates('0.1.0-beta.1', request)).status).toBe('empty');
  expect(request).toHaveBeenCalledWith('https://api.github.com/repos/mostlyhandy/media-workshop/releases?per_page=100',
    expect.objectContaining({ credentials: 'omit', redirect: 'error' }));
  await expect(checkForUpdates('0.1.0', async () => new Response('', { status: 403 }))).rejects.toThrow('403');
});

it('keeps Standard and External downloads separate on the same releases page', () => {
  const standard = release('1.0.0');
  const external = release('2.0.0');
  external.assets[0]!.name = 'Media-Workshop-External-2.0.0-arm64.dmg';
  expect(selectUpdate('0.1.0', [standard], true).status).toBe('empty');
  expect(selectUpdate('0.1.0', [external]).status).toBe('empty');
  expect(selectUpdate('0.1.0', [standard, external], true)).toMatchObject({ version: '2.0.0' });
  expect(selectUpdate('0.1.0', [standard, external])).toMatchObject({ version: '1.0.0' });
});
