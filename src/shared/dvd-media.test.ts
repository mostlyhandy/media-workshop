import { expect, it } from 'vitest';
import { dvdMedia } from './dvd-media';
import { dvdPreflight, projectDvd } from './dvd';
import { createProject } from './project';
import { asset, clip, film } from './test/compositionFixture';

const header = ' Vendor   Product           Rev \n HL-DT-ST BD-RE BU40N       1.05\n';
const blank = header + `
           Type: DVD+R DL             Name: /dev/disk4
       Sessions: 0                    Tracks: 0
     Space Free: 927:32:32         blocks: 4173824
     Space Used: 00:00:00          blocks: 0
    Writability: blank, appendable
       Media ID: TEST-001`;

it('recognizes the empty tray and the exact available DVD sectors', () => {
  expect(dvdMedia(header + ' Type: No Media Inserted')).toMatchObject({
    ready: false, message: 'HL-DT-ST BD-RE BU40N 1.05 · Insert a blank DVD.',
  });
  expect(dvdMedia(blank)).toEqual({
    ready: true,
    target: {
      drive: 'HL-DT-ST BD-RE BU40N 1.05', device: '/dev/disk4', media: 'DVD+R DL',
      mediaId: 'TEST-001', bytes: 4173824 * 2048,
    },
  });
});

it.each([
  '', 'Type: Media Is Busy', blank + '\n' + header + 'Type: No Media Inserted',
  blank + '\n' + blank, blank.replace('blank', 'erasable'), blank.replace('blank', 'not blank'),
  blank.replace('DVD+R DL', 'DVD-ROM'), blank.replace('DVD+R DL', 'CD-R'),
  blank.replace('4173824', '0'), blank.replace('Sessions: 0', 'Sessions: 1'),
  blank.replace('blocks: 0', 'blocks: 34'), blank.replace('disk4', 'disk4s1'),
])('rejects absent, ambiguous, nonblank or unsupported media %#', (status) => {
  expect(dvdMedia(status).ready).toBe(false);
});

it('fits the highest safe bitrate to the actual DVD without changing the saved plan', () => {
  const project = createProject();
  project.composition = {
    mediaAssets: [asset('a', { durationSeconds: 7200 })],
    films: [film('main', [clip('one', 'a', { segments: [{ startSeconds: 0, endSeconds: 7200 }] })])],
  };
  project.settings.videoKbps = 1000;
  project.menu.enabled = false;
  const before = structuredClone(project);
  const small = projectDvd(project, 4_600_000_000);
  expect(small.project.settings.videoKbps).toBe(Math.floor((4_600_000_000 * 0.94 * 8 / 7200 - 192000) / 1000));
  expect(dvdPreflight(small.project).estimatedBytes).toBeLessThanOrEqual(4_600_000_000 * 0.94);
  const large = projectDvd(project, 8_540_000_000);
  expect(large.project.settings).toMatchObject({ capacity: 'DVD-9', output: 'iso' });
  expect(large.plan.bitrate).toBeGreaterThan(small.plan.bitrate);
  expect(project).toEqual(before);
  expect(() => projectDvd(project, 16_000_000)).toThrow(/Trim the films/);
  project.settings.audio = 'PCM';
  expect(projectDvd(project, 8_540_000_000).project.settings.videoKbps).toBe(7383);
  project.composition = { mediaAssets: [asset('a')], films: [film('short', [clip('one', 'a')])] };
  expect(projectDvd(project, 8_540_000_000).project.settings.videoKbps).toBe(8064);
});
