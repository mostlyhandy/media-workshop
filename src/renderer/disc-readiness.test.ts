import { expect, it } from 'vitest';
import { createProject } from '$lib/project';
import { asset, clip, film } from '$lib/test/compositionFixture';
import { discReadiness, missingDvdTools } from './disc-readiness';

function disc(duration = 100) {
  const project = createProject();
  project.menu.enabled = false;
  project.composition = {
    mediaAssets: [asset('used', { durationSeconds: duration }), asset('unused', { availability: 'missing' })],
    films: [film('main', [clip('one', 'used', { segments: [{ startSeconds: 0, endSeconds: duration }] })])],
  };
  return project;
}

it('checks only linked originals used in films and directs source repairs to Content', () => {
  const project = disc();
  expect(discReadiness(project, false).problems).toEqual([]);
  project.composition = { ...project.composition, mediaAssets: [asset('used', { availability: 'changed' })] };
  expect(discReadiness(project, false).problems).toContainEqual({
    message: expect.stringContaining('used'), fix: { stage: 'Content' },
  });
  expect(discReadiness(createProject(), false).problems[0]?.fix).toEqual({ stage: 'Content' });
});

it('offers a larger capacity only when it solves a file project’s size problem', () => {
  const project = disc(32_000);
  expect(discReadiness(project, false).problems[0]?.fix).toEqual({ capacity: 'DVD-9' });
  expect(discReadiness(project, true, 4_700_000_000).problems[0]?.fix).toEqual({ stage: 'Trim' });
  expect(discReadiness(project, true, 8_500_000_000).plan?.discBytes).toBe(8_500_000_000);
  expect(project.settings.capacity).toBe('DVD-5');
  expect(discReadiness(disc(60_000), false).problems[0]?.fix).toEqual({ stage: 'Trim' });
});

it('points to the chapter editor for an invalid chapter schedule', () => {
  const project = disc();
  project.composition = { ...project.composition, films: [film('main', [clip('one', 'used')], {
    chapters: [{ id: 'near', label: 'Too soon', clipId: 'one', atSeconds: 0.1 }],
  })] };
  expect(discReadiness(project, false).problems[0]?.fix).toEqual({ stage: 'Chapters' });
});

it('does not require optical tools for either file output', () => {
  const project = disc();
  const tools = { ffmpeg: true, ffprobe: true, dvdauthor: true };
  expect(missingDvdTools(project, tools, false)).toEqual([]);
  project.settings.output = 'iso';
  expect(missingDvdTools(project, tools, false)).toEqual(['mkisofs or genisoimage']);
  expect(missingDvdTools(project, { ...tools, mkisofs: true }, false)).toEqual([]);
  expect(missingDvdTools(project, { ...tools, hdiutil: true }, false)).toEqual(['mkisofs or genisoimage']);
  expect(missingDvdTools(project, tools, true)).toEqual(['drutil', 'hdiutil', 'mkisofs or genisoimage']);
  project.settings.output = 'folder';
  expect(missingDvdTools(project, { ...tools, drutil: true, hdiutil: true }, true)).toEqual(['mkisofs or genisoimage']);
  project.settings.output = 'iso';
  project.menu.enabled = true;
  expect(missingDvdTools(project, { ...tools, genisoimage: true }, false)).toEqual(['spumux']);
});

it('keeps a valid capacity estimate while directing broken menu links to Menu', () => {
  const project = disc();
  project.menu.enabled = true;
  project.menu.pages[0]!.background.filmId = 'removed';
  const { problems, plan } = discReadiness(project, false);
  expect(plan?.estimatedBytes).toBeGreaterThan(0);
  expect(problems).toContainEqual({ message: expect.stringContaining('missing film'), fix: { stage: 'Menu' } });
});
