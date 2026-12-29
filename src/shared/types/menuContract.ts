export type WorkspaceVideoFormat = 'NTSC' | 'PAL';

export type WorkspaceAudioFormat = 'AC3' | 'MP2' | 'PCM';

export type WorkspaceAspectRatio = '4:3' | '16:9';

export type WorkspaceQualityPreset =
  'Maximum' | 'HighQuality' | 'Balanced' | 'Fast' | 'Minimum' | 'Custom';

export type WorkspaceDiscFormat = 'DVD-5' | 'DVD-9';

export type WorkspaceDiscCapacity = 'single' | 'dual';

export type WorkspaceMenuFontWeight = 'normal' | 'bold' | 'light';

export type WorkspaceMenuFontStyle = 'normal' | 'italic';

export type WorkspaceMenuTextAlign = 'left' | 'center' | 'right';

export type WorkspaceMenuButtonShape = 'rectangle' | 'rounded' | 'circle';

export type WorkspaceMenuPageKind = 'main' | 'index' | 'chapter';

export const stillMotions = [
  'still', 'zoom_in', 'zoom_out', 'drift_left', 'drift_right', 'breathe', 'pan_return',
] as const;
export type WorkspaceMenuStillMotion = (typeof stillMotions)[number];

export const menuEntrances = ['fade', 'flare', 'curtain', 'wipe', 'burn'] as const;
export const menuLights = ['leak', 'dust', 'prism'] as const;

export type WorkspaceMenuMediaSource =
  | { type: 'film_poster'; filmId: string }
  | { type: 'film_motion'; filmId: string; sourceInUs: number; sourceOutUs: number }
  | { type: 'chapter_still'; filmId: string; chapterId: string };

export const DVD_MENU_LIMITS = {
  maxPages: 99,
  maxProgramChains: 99,
  maxButtonsPerPage: 36,
  maxStatePalettes: 2,
  interlacedScanlinePair: 2,
  minDurationUs: 5000000,
  maxDurationUs: 60000000,
  maxFirstPlayDurationUs: 60000000,
  maxTransitionDurationUs: 10000000,
  maxLoopingBackgroundDurationUs: 10000000,
  maxMotionThumbnailDurationUs: 10000000,
  minGainDb: -60,
  maxGainDb: 12,
} as const;

export type ChapterKind = 'manual' | 'generated_join' | 'generated_interval';

export type SubtitleAssetProvenance = 'external' | 'prepared_embedded';

export type SubtitleSemanticRole = 'subtitles' | 'captions' | 'commentary' | 'other';

export type WorkspaceSubtitlePreparationState = 'pending' | 'ready' | 'failed' | 'unsupported';

export interface WorkspaceMenuConfigView {
  enabled: boolean;
  templateId: string | null;
  mainPageId: string;
  pages: WorkspaceMenuPage[];
  firstPlay?: WorkspaceMenuVideoClip;
}

export interface WorkspaceMenuPage {
  id: string;
  name: string;
  kind: WorkspaceMenuPageKind;
  filmId?: string;
  durationUs: number;
  loopPlayback: boolean;
  background: WorkspaceMenuBackground;
  audio?: WorkspaceMenuAudio;
  buttons: WorkspaceMenuButtonConfig[];
  defaultFocusButtonId?: string;
  fontFamily: string;
  fontSize: number;
  titleConfig: WorkspaceMenuTitleConfig;
  customElements: WorkspaceMenuCustomElement[];
}

export const originalLooks = ['Alpine', 'Afterglow', 'Keepsake', 'First edition', 'Silver screen'] as const;
export const cinemaLooks = ['Rushes', 'Side A', 'Palace', 'Pacific', 'Air mail'] as const;
export const designCollections = {
  'Weddings & celebrations': ['Vellum', 'Champagne'],
  'Family archives': ['Storybook', 'Album'],
  'Travel & adventure': ['Atlas', 'Riviera'],
  'Independent cinema': ['Nocturne', 'Iris'],
  'Concerts & performances': ['Headliner', 'Recital'],
  'Sports & highlights': ['Velocity', 'Varsity'],
  'Documentary & editorial': ['Field notes', 'Dispatch'],
  'Vintage VHS & analog': ['Tracking', 'Rewind'],
  'Minimalist typography': ['Quiet', 'Obsidian'],
} as const;
export const menuLooks = [...originalLooks, ...cinemaLooks, ...Object.values(designCollections).flat()] as const;
export type MenuLook = (typeof menuLooks)[number];

export interface WorkspaceMenuBackground {
  sequence?: import('../menuSequence').MenuSequence;
  light?: (typeof menuLights)[number];
  entrance?: (typeof menuEntrances)[number];
  entranceMs?: number;
  filmId?: string;
  look?: MenuLook;
  accent?: string;
  zoom?: number;
  pan?: number;
  shade?: number;
  color: string;
  imagePath?: string;
  video?: WorkspaceMenuVideoClip;
  motion: WorkspaceMenuStillMotion;
}

export interface WorkspaceMenuVideoClip {
  path: string;
  sourceInUs: number;
  sourceOutUs: number;
}

export interface WorkspaceMenuAudio {
  path: string;
  sourceInUs: number;
  sourceOutUs: number;
  gainDb: number;
  fadeInUs: number;
  fadeOutUs: number;
  loopPlayback: boolean;
}

export interface WorkspaceMenuButtonConfig {
  thumbnailPath?: string;
  thumbnailTimeUs?: number;
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex?: number;
  style: WorkspaceMenuButtonStyle;
  action: WorkspaceMenuButtonAction;
  navigation: WorkspaceMenuButtonNavigation;
  transition?: WorkspaceMenuVideoClip;
}

export type WorkspaceMenuButtonAction =
  | { type: 'play_film'; filmId: string }
  | { type: 'play_chapter'; filmId: string; chapterId: string }
  | { type: 'navigate_page'; pageId: string }
  | { type: 'play_all' }
  | { type: 'back' }
  | { type: 'unassigned_film'; reason: string };

export interface WorkspaceMenuButtonNavigation {
  up?: string;
  down?: string;
  left?: string;
  right?: string;
}

export interface WorkspaceMenuButtonStyle {
  fontFamily: string;
  fontSize: number;
  fontColor: string;
  fontWeight: WorkspaceMenuFontWeight;
  backgroundColor: string;
  backgroundOpacity: number;
  borderColor?: string;
  borderWidth?: number;
  borderRadius?: number;
  padding?: number;
  shadow?: WorkspaceMenuShadowConfig;
  dvdStates: WorkspaceMenuDvdStateStyle;
  shape?: WorkspaceMenuButtonShape;
}

export interface WorkspaceMenuDvdStateStyle {
  focusedColor: string;
  activatedColor: string;
}

export interface WorkspaceMenuTitleConfig {
  tracking?: number;
  text: string;
  fontFamily: string;
  fontSize: number;
  color: string;
  weight: WorkspaceMenuFontWeight;
  style: WorkspaceMenuFontStyle;
  align: WorkspaceMenuTextAlign;
  x: number;
  y: number;
  shadow?: WorkspaceMenuShadowConfig;
  outline?: WorkspaceMenuOutlineConfig;
}

export interface WorkspaceMenuShadowConfig {
  enabled: boolean;
  color: string;
  offsetX: number;
  offsetY: number;
  blur: number;
}

export interface WorkspaceMenuOutlineConfig {
  enabled: boolean;
  color: string;
  width: number;
}

export type WorkspaceMenuCustomElement =
  | {
      type: 'text';
      id: string;
      x: number;
      y: number;
      width: number;
      height: number;
      zIndex?: number;
      text: string;
      styles?: WorkspaceMenuTextElementStyles;
    }
  | {
      type: 'image';
      id: string;
      x: number;
      y: number;
      width: number;
      height: number;
      zIndex?: number;
      imagePath?: string;
      rotation?: number;
      frame?: 'plain' | 'print' | 'tape';
      mediaSource?: WorkspaceMenuMediaSource;
    }
  | {
      type: 'shape';
      id: string;
      x: number;
      y: number;
      width: number;
      height: number;
      zIndex?: number;
      styles?: WorkspaceMenuShapeElementStyles;
    };

export interface WorkspaceMenuTextElementStyles {
  fontSize?: number;
  fontFamily?: string;
  color?: string;
  fontWeight?: WorkspaceMenuFontWeight;
  shadow?: WorkspaceMenuShadowConfig;
}

export interface WorkspaceMenuShapeElementStyles {
  backgroundColor?: string;
  backgroundOpacity?: number;
}
export type MenuMediaInspectionResponse =
  | { kind: 'video'; file_path: string; duration_us: number }
  | { kind: 'audio'; file_path: string; duration_us: number }
  | { kind: 'image'; file_path: string; width: number; height: number };
