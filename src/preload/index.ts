import { contextBridge, ipcRenderer, webUtils } from 'electron';
import { macFullscreenChannel, studioChanged, type Bridge } from '../shared/bridge';

if (process.platform === 'darwin') {
  ipcRenderer.on(macFullscreenChannel, (_event, fullscreen: boolean) => {
    document.documentElement?.toggleAttribute('data-mac-fullscreen', fullscreen);
  });
}

const invoke = <T>(name: string, ...args: unknown[]): Promise<T> =>
  ipcRenderer.invoke(`disc:${name}`, ...args) as Promise<T>;
const bridge: Bridge = {
  desktop: true,
  studio: {
    settings: () => invoke('studio:settings'),
    saveSettings: (settings) => invoke('studio:saveSettings', settings),
    probe: (path) => invoke('studio:probe', path),
    submit: (request) => invoke('studio:submit', request),
    jobs: () => invoke('studio:jobs'),
    job: (id) => invoke('studio:job', id),
    cancel: (id) => invoke('studio:cancel', id),
    resume: (id) => invoke('studio:resume', id),
    artifacts: () => invoke('studio:artifacts'),
    exportQuality: (id, path) => invoke('studio:exportQuality', id, path),
    capabilities: () => invoke('studio:capabilities'),
    diagnostics: () => invoke('studio:diagnostics'),
    clearDiagnostics: () => invoke('studio:clearDiagnostics'),
    exportDiagnostics: (path) => invoke('studio:exportDiagnostics', path),
    pick: (options) => invoke('studio:pick', options),
    reveal: (path) => invoke('studio:reveal', path),
    readText: (path) => invoke('studio:readText', path),
    changed: (callback) => {
      const listener = () => callback();
      ipcRenderer.on(studioChanged, listener);
      return () => { ipcRenderer.removeListener(studioChanged, listener); };
    },
  },
  macTitleBar: process.platform === 'darwin',
  appleVideo: process.platform === 'darwin',
  externalBuild: process.argv.includes('--workshop-external'),
  standardBuild: process.argv.includes('--workshop-standard'),
  externalMediaActive: process.argv.includes('--workshop-external-active'),
  externalMediaAvailable: process.argv.includes('--workshop-external-available'),
  mediaTools: (action) => invoke('mediaTools', action),
  recentMedia: () => invoke('recentMedia'),
  clearRecentMedia: () => invoke('clearRecentMedia'),
  activity: () => invoke('activity'),
  scanScenes: (project, film) => invoke('scanScenes', project, film),
  projects: () => invoke('projects'),
  save: (project, previous) => invoke('save', project, previous),
  deleteProject: (id) => invoke('deleteProject', id),
  chooseThumbnail: (id, path, time) => invoke('chooseThumbnail', id, path, time),
  discoverArtwork: (...args) => invoke('discoverArtwork', ...args),
  previewArtwork: (...args) => invoke('previewArtwork', ...args),
  saveArtwork: (...args) => invoke('saveArtwork', ...args),
  cancelArtwork: (id) => invoke('cancelArtwork', id),
  chooseConversion: (scanId, kind, paths) => invoke('chooseConversion', scanId, kind, paths),
  cancelConversionScan: (scanId) => invoke('cancelConversionScan', scanId),
  startConversion: (items, mode) => invoke('startConversion', items, mode),
  verifyIso: () => invoke('verifyIso'),
  pick: (kind) => invoke('pick', kind),
  exportCaptions: (name, format, text) => invoke('exportCaptions', name, format, text),
  extractCaptions: (asset, index) => invoke('extractCaptions', asset, index),
  importMedia: (path) => invoke('importMedia', path),
  dropMedia: (file) => invoke('dropMedia', webUtils.getPathForFile(file)),
  mediaDuration: (path) => invoke('mediaDuration', path),
  frameUrl: (path, position) => invoke('frameUrl', path, position),
  mediaUrl: (path) => invoke('mediaUrl', path),
  previewMedia: (path, audio) => invoke('previewMedia', path, audio),
  relink: (asset, path) => invoke('relink', asset, path),
  relinkFolder: (project, folder) => invoke('relinkFolder', project, folder),
  checkSources: (project) => invoke('checkSources', project),
  exportPackage: (project) => invoke('exportPackage', project),
  importPreviousProjects: () => invoke('importPreviousProjects'),
  importPackage: () => invoke('importPackage'),
  prepareSubtitle: (asset, source, id) => invoke('prepareSubtitle', asset, source, id),
  subtitles: (project, film, stream) => invoke('subtitles', project, film, stream),
  tools: () => invoke('tools'),
  jobs: () => invoke('jobs'),
  author: (project) => invoke('author', project),
  exportVideo: (project, kind) => invoke('exportVideo', project, kind),
  proof: (project) => invoke('proof', project),
  proofMedia: (project, page) => invoke('proofMedia', project, page),
  burnProject: (project) => invoke('burnProject', project),
  optical: (operation, method) => invoke('optical', operation, method),
  revealOutput: (id) => invoke('revealOutput', id),
  cancel: (id) => invoke('cancel', id),
  driveStatus: () => invoke('driveStatus'),
};
contextBridge.exposeInMainWorld('discComposer', bridge);
