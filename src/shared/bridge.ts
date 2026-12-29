import type { DesktopApi } from './subtitles/contracts';
import type { Project } from './project';
import type { ArtworkPreview, ArtworkSource, ArtworkSuggestions } from './artwork';
import type { WorkspaceMediaAsset, WorkspaceSubtitleAsset } from './types/workspaceComposition.types';
import type { Cue } from './subtitles';

// Main-to-preload notification only. No window commands are exposed to the page.
export const macFullscreenChannel = 'disc:mac-fullscreen';

export type PickKind = 'video' | 'image' | 'audio' | 'subtitle' | 'folder';
export type BurnMethod = 'auto' | 'drutil' | 'cdrecord';
export type ConversionKind = 'video' | 'dvd-folder' | 'dvd-iso';
export type VideoMode = 'copy' | 'h264' | 'software' | 'hevc';
export type PreviewAudio = number | null | 'first' | 'soundtrack';
export interface ConversionSelection {
  id: string;
  tracks: number[];
}
export interface ConversionScan {
  sources: ConversionSource[];
  warnings: string[];
}
export interface ConversionTrack {
  index: number;
  type: 'video' | 'audio' | 'subtitle';
  codec: string;
  target: string;
  language: string;
  isDefault: boolean;
  forced: boolean;
  width?: number;
  height?: number;
  channels?: number;
  hdr?: boolean;
}
export interface ConversionSource {
  id: string;
  name: string;
  duration: number;
  startTime: number;
  chapters: number[];
  tracks: ConversionTrack[];
  title?: number;
  thumbnail?: string;
  asset?: WorkspaceMediaAsset;
}
export type VideoExportKind = 'mp4' | 'collection';
export type JobKind = VideoExportKind | 'convert' | 'extract' | 'author' | 'burn' | 'erase' | 'verify' | 'eject' | 'verifyIso' | 'proof' | 'scenes';
export interface Job {
  id: string;
  kind: JobKind;
  state: 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted';
  progress: number;
  output?: string;
  error?: string;
  logs: string[];
  created: string;
  proofKey?: string;
  suggestions?: number[];
}
export interface SubtitleReview {
  cues: Cue[];
  impact: {
    source: number;
    removed: number;
    split: number;
    clipped: number;
    shifted: number;
    tooShort: number;
    parseFailures: number;
    overlaps: number;
  };
}
export interface RecentMedia {
  path: string;
  name: string;
  duration: number;
}

export type MediaToolsAction = 'status' | 'choose' | 'detect' | 'chooseDvd' | 'reset' | 'cancel';
export interface MediaToolsPair {
  ffmpeg: string;
  ffprobe: string;
  dvd?: { dvdauthor: string; spuunmux: string };
  dvdReader?: boolean;
  version: string;
}
export interface MediaToolsStatus {
  current: MediaToolsPair | null;
  blocked?: string;
  // Missing means unchanged. Null clears the selection on next launch.
  next?: MediaToolsPair | null;
}

export const studioChanged = 'disc:studio:changed';
export interface StudioBridge extends DesktopApi {
  readText(path: string): Promise<string>;
}

export interface Bridge {
  studio?: StudioBridge;
  recentMedia(): Promise<RecentMedia[]>;
  clearRecentMedia(): Promise<void>;
  activity(): Promise<Job | null>;
  scanScenes(project: Project, filmId: string): Promise<Job>;
  desktop: boolean;
  readonly macTitleBar: boolean;
  readonly appleVideo: boolean;
  readonly externalBuild: boolean;
  readonly standardBuild: boolean;
  readonly externalMediaActive: boolean;
  readonly externalMediaAvailable: boolean;
  mediaTools(action: MediaToolsAction): Promise<MediaToolsStatus>;
  projects(): Promise<Project[]>;
  save(project: Project, previous: Project | null): Promise<void>;
  deleteProject(id: string): Promise<boolean>;
  chooseThumbnail(id: string, source: string, positionUs: number): Promise<string>;
  discoverArtwork(id: string, project: Project, filmId: string): Promise<ArtworkSuggestions>;
  previewArtwork(id: string, project: Project, filmId: string, timeUs: number, step: 'seek' | 'previous' | 'next'): Promise<ArtworkPreview>;
  saveArtwork(id: string, project: Project, filmId: string, source: ArtworkSource): Promise<string>;
  cancelArtwork(id: string): Promise<void>;
  chooseConversion(scanId: string, kind: ConversionKind, paths: string[]): Promise<ConversionScan | null>;
  cancelConversionScan(scanId: string): Promise<void>;
  startConversion(items: ConversionSelection[], mode: VideoMode): Promise<Job | null>;
  verifyIso(): Promise<Job | null>;
  pick(kind: PickKind): Promise<string[]>;
  exportCaptions(name: string, format: 'srt' | 'vtt', text: string): Promise<boolean | string>;
  extractCaptions(asset: WorkspaceMediaAsset, index: number): Promise<string>;
  importMedia(path: string): Promise<WorkspaceMediaAsset>;
  dropMedia(file: File): Promise<WorkspaceMediaAsset>;
  mediaDuration(path: string): Promise<number>;
  frameUrl(path: string, positionUs: number): Promise<string>;
  mediaUrl(path: string): Promise<string>;
  previewMedia(path: string, audio: PreviewAudio): Promise<string>;
  relink(asset: WorkspaceMediaAsset, path: string): Promise<WorkspaceMediaAsset>;
  relinkFolder(project: Project, folder: string): Promise<WorkspaceMediaAsset[]>;
  checkSources(project: Project): Promise<WorkspaceMediaAsset[]>;
  exportPackage(project: Project): Promise<boolean>;
  importPreviousProjects(): Promise<number>;
  importPackage(): Promise<Project | null>;
  prepareSubtitle(asset: WorkspaceMediaAsset, source: string | number, projectId: string): Promise<WorkspaceSubtitleAsset>;
  subtitles(project: Project, filmId: string, streamId: string): Promise<SubtitleReview>;
  tools(): Promise<Record<string, boolean>>;
  jobs(): Promise<Job[]>;
  author(project: Project): Promise<Job | null>;
  exportVideo(project: Project, kind: VideoExportKind): Promise<Job | null>;
  proof(project: Project): Promise<Job>;
  proofMedia(project: Project, pageId: string): Promise<string | null>;
  burnProject(project: Project): Promise<Job | null>;
  optical(operation: 'burn' | 'erase' | 'verify' | 'eject', method?: BurnMethod): Promise<Job | null>;
  revealOutput(jobId: string): Promise<void>;
  cancel(id: string): Promise<void>;
  driveStatus(): Promise<string>;
}

declare global {
  interface Window {
    discComposer?: Bridge;
  }
}
