import { joins, validSequence } from './menuSequence';
import { menuEntrances, menuLights, menuLooks, stillMotions } from './types/menuContract';
import { Effect, Schema } from 'effect';
import { stages } from './project';
import type {
  ChapterId, ClipId, FilmId, FilmSubtitleStreamId, MediaAssetId, Microseconds, SegmentId,
  SubtitleAssetId,
} from './types/filmComposition.types';

export const ProjectIdSchema = Schema.String.check(Schema.isPattern(/^[\da-f-]{36}$/i));
export const ProjectNameSchema = Schema.String.check(
  Schema.isPattern(/\S/), Schema.isMaxLength(200),
);

const ImportedEncodingSchema = Schema.Struct({
  quality_preset: Schema.Literals(['Maximum', 'HighQuality', 'Balanced', 'Fast', 'Minimum', 'Custom']),
  hardware_acceleration: Schema.Boolean,
  audio_sample_rate: Schema.Finite,
});

const MediaAssetIdSchema = Schema.declare((value): value is MediaAssetId => typeof value === 'string');

const MicrosecondsSchema = Schema.declare((value): value is Microseconds => typeof value === 'number' && Number.isSafeInteger(value));

const MediaAssetAvailabilitySchema = Schema.Literals(['available', 'missing', 'changed']);

const SubtitleAssetIdSchema = Schema.declare((value): value is SubtitleAssetId => typeof value === 'string');

const SubtitleAssetProvenanceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal('external'), sourcePath: Schema.String }),
  Schema.Struct({
    kind: Schema.Literal('prepared_embedded'),
    managedPath: Schema.String,
    sourceStreamIndex: Schema.Finite,
    sourceFingerprint: Schema.String,
    creator: Schema.NullOr(Schema.String),
    toolVersion: Schema.NullOr(Schema.String),
  }),
]);

const SubtitleAssetSchema = Schema.Struct({
  id: SubtitleAssetIdSchema,
  mediaAssetId: MediaAssetIdSchema,
  language: Schema.String,
  codec: Schema.String,
  provenance: SubtitleAssetProvenanceSchema,
});

const MediaAssetSchema = Schema.Struct({
  id: MediaAssetIdSchema,
  linkedPath: Schema.String,
  fingerprint: Schema.NullOr(Schema.String),
  sourceDurationUs: MicrosecondsSchema,
  containerStartUs: MicrosecondsSchema,
  availability: MediaAssetAvailabilitySchema,
  subtitleAssets: Schema.Array(SubtitleAssetSchema),
});

const WorkspaceVideoTrackSchema = Schema.Struct({
  index: Schema.Finite,
  codec: Schema.String,
  width: Schema.Finite,
  height: Schema.Finite,
  frameRate: Schema.Finite,
  bitRate: Schema.NullOr(Schema.Finite),
  aspectRatio: Schema.String,
});

const WorkspaceAudioStreamSchema = Schema.Struct({
  index: Schema.Finite,
  codec: Schema.String,
  channels: Schema.Finite,
  sampleRate: Schema.Finite,
  bitRate: Schema.NullOr(Schema.Finite),
  language: Schema.NullOr(Schema.String),
  sourceDefault: Schema.Boolean,
});

const WorkspaceSubtitleSourceStreamSchema = Schema.Struct({
  id: Schema.String,
  index: Schema.Finite,
  codec: Schema.String,
  language: Schema.NullOr(Schema.String),
  supportedText: Schema.Boolean,
  wasEnabled: Schema.Boolean,
  sourceDefault: Schema.Boolean,
});

const SubtitlePreparationStateSchema = Schema.Literals(['pending', 'ready', 'failed', 'unsupported']);

const WorkspaceSubtitleAssetSchema = Schema.Struct({
  ...SubtitleAssetSchema.fields,
  preparationState: SubtitlePreparationStateSchema,
  filePath: Schema.NullOr(Schema.String),
});

export const WorkspaceMediaAssetSchema = Schema.Struct({
  ...MediaAssetSchema.fields,
  displayName: Schema.String,
  fileSizeBytes: Schema.NullOr(Schema.Finite),
  thumbnailPath: Schema.NullOr(Schema.String),
  videoTracks: Schema.Array(WorkspaceVideoTrackSchema),
  audioStreams: Schema.Array(WorkspaceAudioStreamSchema),
  subtitleSourceStreams: Schema.Array(WorkspaceSubtitleSourceStreamSchema),
  subtitleAssets: Schema.Array(WorkspaceSubtitleAssetSchema),
});

const FilmIdSchema = Schema.declare((value): value is FilmId => typeof value === 'string');

const ClipIdSchema = Schema.declare((value): value is ClipId => typeof value === 'string');

const SegmentIdSchema = Schema.declare((value): value is SegmentId => typeof value === 'string');

const RetainedSegmentSchema = Schema.Struct({
  id: SegmentIdSchema,
  sourceStartUs: MicrosecondsSchema,
  sourceEndUs: MicrosecondsSchema,
});

const ClipSchema = Schema.Struct({
  id: ClipIdSchema,
  mediaAssetId: MediaAssetIdSchema,
  selectedAudioStreamIndex: Schema.NullOr(Schema.Finite),
  segments: Schema.Array(RetainedSegmentSchema),
});

const ChapterIdSchema = Schema.declare((value): value is ChapterId => typeof value === 'string');

const ChapterKindSchema = Schema.Literals(['manual', 'generated_join', 'generated_interval']);

const ChapterAnchorSchema = Schema.Struct({ clipId: ClipIdSchema, sourceTimeUs: MicrosecondsSchema });

const FilmChapterSchema = Schema.Struct({
  thumbnailPath: Schema.optional(Schema.String),
  thumbnailTimeUs: Schema.optional(Schema.Finite),
  id: ChapterIdSchema,
  label: Schema.String,
  kind: ChapterKindSchema,
  anchor: ChapterAnchorSchema,
});

const FilmSubtitleStreamIdSchema = Schema.declare((value): value is FilmSubtitleStreamId => typeof value === 'string');

const SubtitleSemanticRoleSchema = Schema.Literals(['subtitles', 'captions', 'commentary', 'other']);

const FilmSubtitleContributionSchema = Schema.Struct({ clipId: ClipIdSchema, subtitleAssetId: SubtitleAssetIdSchema });

const FilmSubtitleStreamSchema = Schema.Struct({
  id: FilmSubtitleStreamIdSchema,
  name: Schema.String,
  dvdLanguage: Schema.String,
  role: SubtitleSemanticRoleSchema,
  isEnabled: Schema.Boolean,
  isDefault: Schema.Boolean,
  contributions: Schema.Array(FilmSubtitleContributionSchema),
});

const FilmPosterAnchorSchema = Schema.Struct({ clipId: ClipIdSchema, sourceTimeUs: MicrosecondsSchema });

const FilmSchema = Schema.Struct({
  id: FilmIdSchema,
  name: Schema.String,
  discOrder: Schema.Finite,
  clips: Schema.Array(ClipSchema),
  chapters: Schema.Array(FilmChapterSchema),
  subtitleStreams: Schema.Array(FilmSubtitleStreamSchema),
  posterAnchor: Schema.NullOr(FilmPosterAnchorSchema),
  startChapterLabelOverride: Schema.NullOr(Schema.String),
});

const WorkspaceFilmSchema = Schema.Struct({
  ...FilmSchema.fields,
  startChapterThumbnailPath: Schema.optional(Schema.String),
  startChapterThumbnailTimeUs: Schema.optional(Schema.Finite),
  thumbnailTimeUs: Schema.optional(Schema.Finite),
  thumbnailPath: Schema.NullOr(Schema.String),
});

const FilmCompositionSchema = Schema.Struct({
  mediaAssets: Schema.Array(WorkspaceMediaAssetSchema),
  films: Schema.Array(WorkspaceFilmSchema),
});

const WorkspaceMenuPageKindSchema = Schema.Literals(['main', 'index', 'chapter']);

const WorkspaceMenuVideoClipSchema = Schema.Struct({ path: Schema.String, sourceInUs: Schema.Finite, sourceOutUs: Schema.Finite });

const WorkspaceMenuStillMotionSchema = Schema.Literals(stillMotions);

const MotionKeySchema = Schema.Struct({
  at: Schema.Finite, x: Schema.Finite, y: Schema.Finite, scale: Schema.Finite,
  rotation: Schema.Finite, opacity: Schema.Finite,
});
const MenuSequenceSchema = Schema.Struct({
  tracks: Schema.optional(Schema.Array(Schema.Struct({target: Schema.String, frames: Schema.Array(MotionKeySchema)}))),
  shots: Schema.optional(Schema.Array(Schema.Struct({
    filmId: Schema.String, clipId: Schema.String, sourceTimeUs: Schema.Finite,
  }))),
  join: Schema.optional(Schema.Literals(joins)),
  montage: Schema.optional(Schema.Boolean),
  chapterMotion: Schema.optional(Schema.Boolean),
  bpm: Schema.optional(Schema.Finite),
  beatOffset: Schema.optional(Schema.Finite),
}).check(Schema.makeFilter(validSequence));

const WorkspaceMenuBackgroundSchema = Schema.Struct({
  sequence: Schema.optional(MenuSequenceSchema),
  light: Schema.optional(Schema.Literals(menuLights)),
  entrance: Schema.optional(Schema.Literals(menuEntrances)),
  entranceMs: Schema.optional(Schema.Finite),
  filmId: Schema.optional(Schema.String),
  look: Schema.optional(Schema.Literals(menuLooks)),
  accent: Schema.optional(Schema.String),
  zoom: Schema.optional(Schema.Finite),
  pan: Schema.optional(Schema.Finite),
  shade: Schema.optional(Schema.Finite),
  color: Schema.String,
  imagePath: Schema.optional(Schema.String),
  video: Schema.optional(WorkspaceMenuVideoClipSchema),
  motion: WorkspaceMenuStillMotionSchema,
});

const WorkspaceMenuAudioSchema = Schema.Struct({
  path: Schema.String,
  sourceInUs: Schema.Finite,
  sourceOutUs: Schema.Finite,
  gainDb: Schema.Finite,
  fadeInUs: Schema.Finite,
  fadeOutUs: Schema.Finite,
  loopPlayback: Schema.Boolean,
});

const WorkspaceMenuFontWeightSchema = Schema.Literals(['normal', 'bold', 'light']);

const WorkspaceMenuShadowConfigSchema = Schema.Struct({
  enabled: Schema.Boolean,
  color: Schema.String,
  offsetX: Schema.Finite,
  offsetY: Schema.Finite,
  blur: Schema.Finite,
});

const WorkspaceMenuDvdStateStyleSchema = Schema.Struct({ focusedColor: Schema.String, activatedColor: Schema.String });

const WorkspaceMenuButtonShapeSchema = Schema.Literals(['rectangle', 'rounded', 'circle']);

const WorkspaceMenuButtonStyleSchema = Schema.Struct({
  fontFamily: Schema.String,
  fontSize: Schema.Finite,
  fontColor: Schema.String,
  fontWeight: WorkspaceMenuFontWeightSchema,
  backgroundColor: Schema.String,
  backgroundOpacity: Schema.Finite,
  borderColor: Schema.optional(Schema.String),
  borderWidth: Schema.optional(Schema.Finite),
  borderRadius: Schema.optional(Schema.Finite),
  padding: Schema.optional(Schema.Finite),
  shadow: Schema.optional(WorkspaceMenuShadowConfigSchema),
  dvdStates: WorkspaceMenuDvdStateStyleSchema,
  shape: Schema.optional(WorkspaceMenuButtonShapeSchema),
});

const WorkspaceMenuButtonActionSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal('play_film'), filmId: Schema.String }),
  Schema.Struct({ type: Schema.Literal('play_chapter'), filmId: Schema.String, chapterId: Schema.String }),
  Schema.Struct({ type: Schema.Literal('navigate_page'), pageId: Schema.String }),
  Schema.Struct({ type: Schema.Literal('play_all') }),
  Schema.Struct({ type: Schema.Literal('back') }),
  Schema.Struct({ type: Schema.Literal('unassigned_film'), reason: Schema.String }),
]);

const WorkspaceMenuButtonNavigationSchema = Schema.Struct({
  up: Schema.optional(Schema.String),
  down: Schema.optional(Schema.String),
  left: Schema.optional(Schema.String),
  right: Schema.optional(Schema.String),
});

export const WorkspaceMenuButtonConfigSchema = Schema.Struct({
  thumbnailPath: Schema.optional(Schema.String),
  thumbnailTimeUs: Schema.optional(Schema.Finite),
  id: Schema.String,
  label: Schema.String,
  x: Schema.Finite,
  y: Schema.Finite,
  width: Schema.Finite,
  height: Schema.Finite,
  zIndex: Schema.optional(Schema.Finite),
  style: WorkspaceMenuButtonStyleSchema,
  action: WorkspaceMenuButtonActionSchema,
  navigation: WorkspaceMenuButtonNavigationSchema,
  transition: Schema.optional(WorkspaceMenuVideoClipSchema),
});

const WorkspaceMenuFontStyleSchema = Schema.Literals(['normal', 'italic']);

const WorkspaceMenuTextAlignSchema = Schema.Literals(['left', 'center', 'right']);

const WorkspaceMenuOutlineConfigSchema = Schema.Struct({ enabled: Schema.Boolean, color: Schema.String, width: Schema.Finite });

const WorkspaceMenuTitleConfigSchema = Schema.Struct({
  tracking: Schema.optional(Schema.Finite),
  text: Schema.String,
  fontFamily: Schema.String,
  fontSize: Schema.Finite,
  color: Schema.String,
  weight: WorkspaceMenuFontWeightSchema,
  style: WorkspaceMenuFontStyleSchema,
  align: WorkspaceMenuTextAlignSchema,
  x: Schema.Finite,
  y: Schema.Finite,
  shadow: Schema.optional(WorkspaceMenuShadowConfigSchema),
  outline: Schema.optional(WorkspaceMenuOutlineConfigSchema),
});

const WorkspaceMenuTextElementStylesSchema = Schema.Struct({
  fontSize: Schema.optional(Schema.Finite),
  fontFamily: Schema.optional(Schema.String),
  color: Schema.optional(Schema.String),
  fontWeight: Schema.optional(WorkspaceMenuFontWeightSchema),
  shadow: Schema.optional(WorkspaceMenuShadowConfigSchema),
});

const WorkspaceMenuMediaSourceSchema = Schema.Union([
  Schema.Struct({ type: Schema.Literal('film_poster'), filmId: Schema.String }),
  Schema.Struct({
    type: Schema.Literal('film_motion'),
    filmId: Schema.String,
    sourceInUs: Schema.Finite,
    sourceOutUs: Schema.Finite,
  }),
  Schema.Struct({
    type: Schema.Literal('chapter_still'),
    filmId: Schema.String,
    chapterId: Schema.String,
  }),
]);

const WorkspaceMenuShapeElementStylesSchema = Schema.Struct({
  backgroundColor: Schema.optional(Schema.String),
  backgroundOpacity: Schema.optional(Schema.Finite),
});

const WorkspaceMenuCustomElementSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('text'),
    id: Schema.String,
    x: Schema.Finite,
    y: Schema.Finite,
    width: Schema.Finite,
    height: Schema.Finite,
    zIndex: Schema.optional(Schema.Finite),
    text: Schema.String,
    styles: Schema.optional(WorkspaceMenuTextElementStylesSchema),
  }),
  Schema.Struct({
    type: Schema.Literal('image'),
    id: Schema.String,
    x: Schema.Finite,
    y: Schema.Finite,
    width: Schema.Finite,
    height: Schema.Finite,
    zIndex: Schema.optional(Schema.Finite),
    imagePath: Schema.optional(Schema.String),
    rotation: Schema.optional(Schema.Finite),
    frame: Schema.optional(Schema.Literals(['plain', 'print', 'tape'])),
    mediaSource: Schema.optional(WorkspaceMenuMediaSourceSchema),
  }),
  Schema.Struct({
    type: Schema.Literal('shape'),
    id: Schema.String,
    x: Schema.Finite,
    y: Schema.Finite,
    width: Schema.Finite,
    height: Schema.Finite,
    zIndex: Schema.optional(Schema.Finite),
    styles: Schema.optional(WorkspaceMenuShapeElementStylesSchema),
  }),
]);

export const WorkspaceMenuPageSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: WorkspaceMenuPageKindSchema,
  filmId: Schema.optional(Schema.String),
  durationUs: Schema.Finite,
  loopPlayback: Schema.Boolean,
  background: WorkspaceMenuBackgroundSchema,
  audio: Schema.optional(WorkspaceMenuAudioSchema),
  buttons: Schema.mutable(Schema.Array(WorkspaceMenuButtonConfigSchema)),
  defaultFocusButtonId: Schema.optional(Schema.String),
  fontFamily: Schema.String,
  fontSize: Schema.Finite,
  titleConfig: WorkspaceMenuTitleConfigSchema,
  customElements: Schema.mutable(Schema.Array(WorkspaceMenuCustomElementSchema)),
});

export const WorkspaceMenuConfigViewSchema = Schema.Struct({
  enabled: Schema.Boolean,
  templateId: Schema.NullOr(Schema.String),
  mainPageId: Schema.String,
  pages: Schema.mutable(Schema.Array(WorkspaceMenuPageSchema)),
  firstPlay: Schema.optional(WorkspaceMenuVideoClipSchema),
});

export const DiscSettingsSchema = Schema.Struct({
  format: Schema.Literals(['NTSC', 'PAL']),
  aspect: Schema.Literals(['4:3', '16:9']),
  audio: Schema.Literals(['AC3', 'MP2', 'PCM']),
  capacity: Schema.Literals(['DVD-5', 'DVD-9']),
  output: Schema.Literals(['folder', 'iso']),
  twoPass: Schema.Boolean,
  videoKbps: Schema.Finite,
  audioKbps: Schema.Finite,
});

export const ProjectSchema = Schema.Struct({
  version: Schema.Literal(1),
  id: ProjectIdSchema,
  name: ProjectNameSchema,
  stage: Schema.Literals(stages),
  thumbnailPath: Schema.optional(Schema.NullOr(Schema.String)),
  importedEncoding: Schema.optional(ImportedEncodingSchema),
  composition: FilmCompositionSchema,
  menu: WorkspaceMenuConfigViewSchema,
  settings: DiscSettingsSchema,
});

export const WorkspaceVideoTrackViewSchema = Schema.Struct({
  index: Schema.Finite,
  codec: Schema.String,
  width: Schema.Finite,
  height: Schema.Finite,
  frame_rate: Schema.Finite,
  bit_rate: Schema.optional(Schema.Finite),
  aspect_ratio: Schema.String,
});

export const WorkspaceAudioStreamViewSchema = Schema.Struct({
  index: Schema.Finite,
  codec: Schema.String,
  channels: Schema.Finite,
  sample_rate: Schema.Finite,
  bit_rate: Schema.optional(Schema.Finite),
  language: Schema.NullOr(Schema.String),
  source_default: Schema.Boolean,
});

export const WorkspaceSubtitleSourceStreamViewSchema = Schema.Struct({
  id: Schema.String,
  index: Schema.Finite,
  codec: Schema.String,
  language: Schema.NullOr(Schema.String),
  supported_text: Schema.Boolean,
  was_enabled: Schema.Boolean,
  source_default: Schema.Boolean,
});

export const WorkspaceSubtitleAssetViewSchema = Schema.Struct({
  id: Schema.String,
  provenance: Schema.Literals(['external', 'prepared_embedded']),
  external_source_path: Schema.optional(Schema.String),
  codec: Schema.String,
  language: Schema.NullOr(Schema.String),
  source_stream_index: Schema.NullOr(Schema.Finite),
  file_path: Schema.NullOr(Schema.String),
  source_fingerprint: Schema.NullOr(Schema.String),
  creator: Schema.NullOr(Schema.String),
  creator_version: Schema.NullOr(Schema.String),
  preparation_state: SubtitlePreparationStateSchema,
});

export const WorkspaceMediaAssetViewSchema = Schema.Struct({
  id: Schema.String,
  source_path: Schema.String,
  display_name: Schema.optional(Schema.String),
  file_size: Schema.optional(Schema.Finite),
  source_duration_us: Schema.optional(Schema.Finite),
  container_start_us: Schema.Finite,
  fingerprint_version: Schema.optional(Schema.Finite),
  fingerprint: Schema.optional(Schema.String),
  video_tracks: Schema.mutable(Schema.Array(WorkspaceVideoTrackViewSchema)),
  audio_streams: Schema.mutable(Schema.Array(WorkspaceAudioStreamViewSchema)),
  subtitle_source_streams: Schema.mutable(Schema.Array(WorkspaceSubtitleSourceStreamViewSchema)),
  subtitle_assets: Schema.mutable(Schema.Array(WorkspaceSubtitleAssetViewSchema)),
  thumbnail_path: Schema.NullOr(Schema.String),
});

export const WorkspaceRetainedSegmentViewSchema = Schema.Struct({ id: Schema.String, start_us: Schema.Finite, end_us: Schema.Finite });

export const WorkspaceClipViewSchema = Schema.Struct({
  id: Schema.String,
  media_asset_id: Schema.String,
  selected_audio_stream_index: Schema.NullOr(Schema.Finite),
  retained_segments: Schema.mutable(Schema.Array(WorkspaceRetainedSegmentViewSchema)),
});

export const WorkspaceFilmChapterViewSchema = Schema.Struct({
  thumbnail_path: Schema.optional(Schema.String),
  thumbnail_time_us: Schema.optional(Schema.Finite),
  id: Schema.String,
  title: Schema.String,
  clip_id: Schema.String,
  source_time_us: Schema.Finite,
  kind: ChapterKindSchema,
});

export const WorkspaceClipSubtitleContributionViewSchema = Schema.Struct({ clip_id: Schema.String, subtitle_asset_id: Schema.String });

export const WorkspaceFilmSubtitleStreamViewSchema = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  dvd_language: Schema.String,
  role: SubtitleSemanticRoleSchema,
  enabled: Schema.Boolean,
  is_default: Schema.Boolean,
  contributions: Schema.mutable(Schema.Array(WorkspaceClipSubtitleContributionViewSchema)),
});

export const WorkspaceFilmViewSchema = Schema.Struct({
  start_chapter_thumbnail_path: Schema.optional(Schema.String),
  start_chapter_thumbnail_time_us: Schema.optional(Schema.Finite),
  thumbnail_time_us: Schema.optional(Schema.Finite),
  id: Schema.String,
  name: Schema.String,
  start_chapter_label: Schema.NullOr(Schema.String),
  clips: Schema.mutable(Schema.Array(WorkspaceClipViewSchema)),
  chapters: Schema.mutable(Schema.Array(WorkspaceFilmChapterViewSchema)),
  subtitle_streams: Schema.mutable(Schema.Array(WorkspaceFilmSubtitleStreamViewSchema)),
  thumbnail_path: Schema.NullOr(Schema.String),
  poster_clip_id: Schema.NullOr(Schema.String),
  poster_source_time_us: Schema.NullOr(Schema.Finite),
});

const WorkspaceVideoFormatSchema = Schema.Literals(['NTSC', 'PAL']);

const WorkspaceAudioFormatSchema = Schema.Literals(['AC3', 'MP2', 'PCM']);

const WorkspaceAspectRatioSchema = Schema.Literals(['4:3', '16:9']);

const WorkspaceQualityPresetSchema = Schema.Literals(['Maximum', 'HighQuality', 'Balanced', 'Fast', 'Minimum', 'Custom']);

const WorkspaceDiscFormatSchema = Schema.Literals(['DVD-5', 'DVD-9']);

const WorkspaceDiscCapacitySchema = Schema.Literals(['single', 'dual']);

export const WorkspaceProjectSettingsViewSchema = Schema.Struct({
  video_format: WorkspaceVideoFormatSchema,
  output_dir: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed(''))),
  temp_dir: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  audio_format: WorkspaceAudioFormatSchema,
  aspect_ratio: WorkspaceAspectRatioSchema,
  video_bitrate: Schema.Finite.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  audio_bitrate: Schema.Finite.pipe(Schema.withDecodingDefaultKey(Effect.succeed(0))),
  audio_sample_rate: Schema.Finite.pipe(Schema.withDecodingDefaultKey(Effect.succeed(48_000))),
  quality_preset: WorkspaceQualityPresetSchema.pipe(Schema.withDecodingDefaultKey(Effect.succeed('Balanced'))),
  two_pass_encoding: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  hardware_acceleration: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  disc_format: WorkspaceDiscFormatSchema.pipe(Schema.withDecodingDefaultKey(Effect.succeed('DVD-5'))),
  disc_capacity: WorkspaceDiscCapacitySchema.pipe(Schema.withDecodingDefaultKey(Effect.succeed('single'))),
  output_as_iso: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(true))),
});

export const PackageWorkspaceSchema = Schema.Struct({
  media_assets: Schema.mutable(Schema.Array(WorkspaceMediaAssetViewSchema)),
  films: Schema.mutable(Schema.Array(WorkspaceFilmViewSchema)),
  menu_config: Schema.NullOr(WorkspaceMenuConfigViewSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
  delete_menu_config: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  project_settings: Schema.NullOr(WorkspaceProjectSettingsViewSchema).pipe(Schema.withDecodingDefaultKey(Effect.succeed(null))),
});

const JobKindSchema = Schema.Literals(['mp4', 'collection', 'convert', 'extract', 'author', 'burn', 'erase', 'verify', 'eject', 'verifyIso', 'proof', 'scenes']);

export const JobSchema = Schema.Struct({
  id: Schema.String,
  kind: JobKindSchema,
  state: Schema.Literals(['running', 'done', 'failed', 'cancelled', 'interrupted']),
  progress: Schema.Finite,
  output: Schema.optional(Schema.String),
  error: Schema.optional(Schema.String),
  logs: Schema.mutable(Schema.Array(Schema.String)),
  created: Schema.String,
  proofKey: Schema.optional(Schema.String),
  suggestions: Schema.optional(Schema.mutable(Schema.Array(Schema.Int))),
});
