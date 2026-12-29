import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export function readProfile(resources: string): 'standard' | 'extended' | 'external' {
  const manifest = JSON.parse(readFileSync(join(resources, 'MediaToolLicenses', 'manifest.json'), 'utf8'));
  if (manifest?.profile === 'standard' || manifest?.profile === 'extended' || manifest?.profile === 'external') return manifest.profile;
  throw new Error('Invalid Media Workshop tool profile. Reinstall the app.');
}

const profile = process.platform === 'darwin' && !process.defaultApp && process.resourcesPath
  ? readProfile(process.resourcesPath) : undefined;
export const externalBuild = profile === 'external';
// Both editions use the native PCM, ISO, subpicture and Vision paths.
export const standardBuild = profile === 'standard' || externalBuild;
export const standardTools = ['ffmpeg', 'ffprobe', 'dvdauthor', 'workshop-apple'] as const;
export const macMediaTools = ['ffmpeg', 'ffprobe', 'dvdauthor', 'spumux', 'genisoimage', 'cdrecord'] as const;
