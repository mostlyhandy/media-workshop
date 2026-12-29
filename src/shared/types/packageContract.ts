import type {
  ChapterKind,
  SubtitleAssetProvenance,
  SubtitleSemanticRole,
  WorkspaceSubtitlePreparationState,
  WorkspaceVideoFormat,
  WorkspaceAudioFormat,
  WorkspaceAspectRatio,
  WorkspaceQualityPreset,
  WorkspaceDiscFormat,
  WorkspaceDiscCapacity,
  WorkspaceMenuConfigView,
} from './menuContract';

export interface WorkspaceMediaAssetView {
  id: string;
  source_path: string;
  display_name?: string;
  file_size?: number;
  source_duration_us?: number;
  container_start_us: number;
  fingerprint_version?: number;
  fingerprint?: string;
  video_tracks: WorkspaceVideoTrackView[];
  audio_streams: WorkspaceAudioStreamView[];
  subtitle_source_streams: WorkspaceSubtitleSourceStreamView[];
  subtitle_assets: WorkspaceSubtitleAssetView[];
  thumbnail_path: string | null;
}

export interface WorkspaceFilmView {
  start_chapter_thumbnail_path?: string;
  start_chapter_thumbnail_time_us?: number;
  thumbnail_time_us?: number;
  id: string;
  name: string;
  start_chapter_label: string | null;
  clips: WorkspaceClipView[];
  chapters: WorkspaceFilmChapterView[];
  subtitle_streams: WorkspaceFilmSubtitleStreamView[];
  thumbnail_path: string | null;
  poster_clip_id: string | null;
  poster_source_time_us: number | null;
}

export interface WorkspaceClipView {
  id: string;
  media_asset_id: string;
  selected_audio_stream_index: number | null;
  retained_segments: WorkspaceRetainedSegmentView[];
}

export interface WorkspaceRetainedSegmentView {
  id: string;
  start_us: number;
  end_us: number;
}

export interface WorkspaceFilmChapterView {
  thumbnail_path?: string;
  thumbnail_time_us?: number;
  id: string;
  title: string;
  clip_id: string;
  source_time_us: number;
  kind: ChapterKind;
}

export interface WorkspaceVideoTrackView {
  index: number;
  codec: string;
  width: number;
  height: number;
  frame_rate: number;
  bit_rate?: number;
  aspect_ratio: string;
}

export interface WorkspaceAudioStreamView {
  index: number;
  codec: string;
  channels: number;
  sample_rate: number;
  bit_rate?: number;
  language: string | null;
  source_default: boolean;
}

export interface WorkspaceSubtitleSourceStreamView {
  id: string;
  index: number;
  codec: string;
  language: string | null;
  supported_text: boolean;
  was_enabled: boolean;
  source_default: boolean;
}

export interface WorkspaceSubtitleAssetView {
  id: string;
  provenance: SubtitleAssetProvenance;
  external_source_path?: string;
  codec: string;
  language: string | null;
  source_stream_index: number | null;
  file_path: string | null;
  source_fingerprint: string | null;
  creator: string | null;
  creator_version: string | null;
  preparation_state: WorkspaceSubtitlePreparationState;
}

export interface WorkspaceFilmSubtitleStreamView {
  id: string;
  name: string;
  dvd_language: string;
  role: SubtitleSemanticRole;
  enabled: boolean;
  is_default: boolean;
  contributions: WorkspaceClipSubtitleContributionView[];
}

export interface WorkspaceClipSubtitleContributionView {
  clip_id: string;
  subtitle_asset_id: string;
}

export interface WorkspaceProjectSettingsView {
  video_format: WorkspaceVideoFormat;
  output_dir: string;
  temp_dir: string | null;
  audio_format: WorkspaceAudioFormat;
  aspect_ratio: WorkspaceAspectRatio;
  video_bitrate: number;
  audio_bitrate: number;
  audio_sample_rate: number;
  quality_preset: WorkspaceQualityPreset;
  two_pass_encoding: boolean;
  hardware_acceleration: boolean;
  disc_format: WorkspaceDiscFormat;
  disc_capacity: WorkspaceDiscCapacity;
  output_as_iso: boolean;
}

export interface PackageWorkspace {
  media_assets: WorkspaceMediaAssetView[];
  films: WorkspaceFilmView[];
  menu_config: WorkspaceMenuConfigView | null;
  delete_menu_config: boolean;
  project_settings: WorkspaceProjectSettingsView | null;
}
