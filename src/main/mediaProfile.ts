import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readProfile(resources: string): 'standard' | 'extended' {
  const manifest = JSON.parse(readFileSync(join(resources, 'MediaToolLicenses', 'manifest.json'), 'utf8'));
  if (manifest?.profile === 'standard' || manifest?.profile === 'extended') return manifest.profile;
  throw new Error('Invalid Media Workshop tool profile. Reinstall the app.');
}

export const standardBuild = process.platform === 'darwin' && !process.defaultApp &&
  !!process.resourcesPath && readProfile(process.resourcesPath) === 'standard';
export const standardTools = ['ffmpeg', 'ffprobe', 'dvdauthor', 'workshop-apple'] as const;
export const macMediaTools = ['ffmpeg', 'ffprobe', 'dvdauthor', 'spumux', 'genisoimage', 'cdrecord'] as const;
