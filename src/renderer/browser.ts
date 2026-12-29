import { Schema } from 'effect';
import { ProjectSchema } from '$lib/schemas';
import type { Bridge } from '$lib/bridge';
import type { Project } from '$lib/project';
import { newId } from '$lib/project';
import { mediaAssetId } from '$lib/services/filmTimeline';
import { microseconds } from '$lib/types/filmComposition.types';

const key = 'disc-composer-projects';
export const message = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': Error: /,
    '',
  );
const decodeProjects = Schema.decodeUnknownPromise(Schema.fromJsonString(Schema.mutable(Schema.Array(ProjectSchema))));
const projects = async (): Promise<Project[]> => decodeProjects(localStorage.getItem(key) ?? '[]');
const requiresDesktop = async (): Promise<never> => {
  throw new Error('Open Media Workshop on the desktop for this operation.');
};
const mediaUrl = async (path: string): Promise<string> => {
  const database = await databaseOpen();
  const blob = await new Promise<Blob | undefined>((resolve, reject) => {
    const request = database.transaction('media').objectStore('media').get(path);
    request.onsuccess = () => {
      const stored: unknown = request.result;
      resolve(stored instanceof Blob ? stored : undefined);
    };
    request.onerror = () => reject(request.error);
  }).finally(() => database.close());
  if (!blob) throw new Error('The browser no longer has this original.');
  return URL.createObjectURL(blob);
};
const databaseOpen = (): Promise<IDBDatabase> =>
  new Promise((resolve, reject) => {
    const request = indexedDB.open('disc-composer-preview', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('media');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
export const browser: Bridge = {
  desktop: false,
  macTitleBar: false,
  appleVideo: false,
  externalBuild: false,
  standardBuild: false,
  externalMediaActive: false,
  externalMediaAvailable: false,
  mediaTools: requiresDesktop,
  recentMedia: async () => [],
  clearRecentMedia: requiresDesktop,
  activity: async () => null,
  scanScenes: requiresDesktop,
  projects,
  save: async (project, previous) => navigator.locks.request(key, async () => {
    const current = await projects();
    const existing = current.find((item) => item.id === project.id) ?? null;
    const base = previous && Schema.decodeUnknownSync(ProjectSchema)(previous);
    if (JSON.stringify(existing) !== JSON.stringify(base))
      throw new Error('A newer edit or deletion prevents this save. Reopen the project to use its latest version.');
    localStorage.setItem(
      key,
      JSON.stringify([...current.filter((item) => item.id !== project.id), project]),
    );
  }),
  deleteProject: async (id) => navigator.locks.request(key, async () => {
    const list = await projects();
    const project = list.find((project) => project.id === id);
    if (!project || !confirm(`Delete "${project.name}"?`)) return false;
    const remaining = list.filter((item) => item.id !== id);
    const used = new Set(remaining.flatMap((item) => item.composition.mediaAssets.map((asset) => asset.linkedPath)));
    const unused = project.composition.mediaAssets.map((asset) => asset.linkedPath).filter((path) => !used.has(path));
    localStorage.setItem(key, JSON.stringify(remaining));
    if (unused.length) {
      const database = await databaseOpen();
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction('media', 'readwrite');
        for (const path of unused) tx.objectStore('media').delete(path);
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error);
      }).finally(() => database.close());
    }
    return true;
  }),
  chooseThumbnail: requiresDesktop,
  discoverArtwork: requiresDesktop,
  previewArtwork: requiresDesktop,
  saveArtwork: requiresDesktop,
  cancelArtwork: requiresDesktop,
  chooseConversion: requiresDesktop,
  cancelConversionScan: requiresDesktop,
  startConversion: requiresDesktop,
  verifyIso: requiresDesktop,
  dropMedia: async (file) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement('video');
    video.preload = 'metadata';
    try {
      await new Promise<void>((resolve, reject) => {
        video.onloadedmetadata = () => resolve();
        video.onerror = () => reject(new Error('The browser cannot decode the selected video.'));
        video.src = url;
      });
      const id = mediaAssetId(newId());
      const path = `browser:${id}`;
      const database = await databaseOpen();
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('media', 'readwrite');
        transaction.objectStore('media').put(file, path);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
      }).finally(() => database.close());
      return {
        id,
        linkedPath: path,
        displayName: file.name.replace(/\.[^.]+$/, ''),
        availability: 'available',
        fingerprint: null,
        fileSizeBytes: file.size,
        sourceDurationUs: microseconds(Math.round(video.duration * 1_000_000)),
        containerStartUs: microseconds(0),
        thumbnailPath: null,
        audioStreams: [],
        subtitleAssets: [],
        subtitleSourceStreams: [],
        videoTracks: [
          {
            index: 0,
            codec: '',
            width: video.videoWidth,
            height: video.videoHeight,
            frameRate: 0,
            bitRate: null,
            aspectRatio: '',
          },
        ],
      };
    } finally {
      URL.revokeObjectURL(url);
    }
  },
  pick: requiresDesktop,
  extractCaptions: requiresDesktop,
  exportCaptions: async (name, format, text) => {
    const file = document.createElement('a');
    file.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
    file.download = name + '.edited.' + format;
    file.click();
    setTimeout(() => URL.revokeObjectURL(file.href), 30_000);
    return true;
  },
  importMedia: requiresDesktop,
  mediaDuration: requiresDesktop,
  frameUrl: requiresDesktop,
  mediaUrl,
  previewMedia: mediaUrl,
  relink: requiresDesktop,
  relinkFolder: requiresDesktop,
  checkSources: async (project) => [...project.composition.mediaAssets],
  importPreviousProjects: requiresDesktop,
  exportPackage: requiresDesktop,
  importPackage: requiresDesktop,
  prepareSubtitle: requiresDesktop,
  subtitles: requiresDesktop,
  tools: async () => ({}),
  jobs: async () => [],
  author: requiresDesktop,
  exportVideo: requiresDesktop,
  proof: requiresDesktop,
  proofMedia: async () => null,
  burnProject: requiresDesktop,
  optical: requiresDesktop,
  revealOutput: requiresDesktop,
  cancel: requiresDesktop,
  driveStatus: requiresDesktop,
};

export const api = window.discComposer ?? browser;
