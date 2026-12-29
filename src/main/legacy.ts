import { DatabaseSync } from 'node:sqlite';
import type { WorkspaceQualityPreset } from '$lib/types/menuContract';
import { DEFAULT_DVD_STATES } from '$lib/types/menu.types';
import { Effect, Schema, Struct } from 'effect';
import {
  ProjectIdSchema, ProjectNameSchema, WorkspaceAudioStreamViewSchema, WorkspaceClipSubtitleContributionViewSchema,
  WorkspaceClipViewSchema, WorkspaceFilmChapterViewSchema, WorkspaceFilmSubtitleStreamViewSchema,
  WorkspaceFilmViewSchema, WorkspaceMediaAssetViewSchema, WorkspaceMenuConfigViewSchema,
  WorkspaceMenuButtonConfigSchema, WorkspaceMenuPageSchema,
  WorkspaceProjectSettingsViewSchema, WorkspaceRetainedSegmentViewSchema, WorkspaceSubtitleAssetViewSchema,
  WorkspaceSubtitleSourceStreamViewSchema, WorkspaceVideoTrackViewSchema,
} from '$lib/schemas';
import { projectFromWorkspace } from './packages';
import { checkOriginal } from './media';
import { localFile } from './tools';
import { decodeJson } from './contracts';
import { ProjectStoreError, ValidationError, attempt, failure, io } from './errors';

const legacyIo = <A>(operation: () => PromiseLike<A>) => io(operation, ProjectStoreError);
const text = Schema.String;
const numeric = Schema.Finite;
const nullableText = Schema.NullOr(text);
const projectRow = Schema.Struct({ id: ProjectIdSchema, name: ProjectNameSchema, thumbnail_path: nullableText });
const legacyMenuConfig = WorkspaceMenuConfigViewSchema.mapFields(Struct.omit(['enabled']));
// Earlier workspaces stored a single still menu directly on the menu row.
const buttonFields = WorkspaceMenuButtonConfigSchema.fields;
const singlePageMenu = Schema.Struct({
  pages: Schema.optional(Schema.Never),
  mainPageId: Schema.optional(Schema.Never),
  templateId: nullableText,
  background_image: nullableText,
  background_video: Schema.Null,
  backgroundColor: text,
  font_family: text,
  font_size: numeric,
  titleConfig: WorkspaceMenuPageSchema.fields.titleConfig,
  customElements: WorkspaceMenuPageSchema.fields.customElements,
  buttons: Schema.Array(Schema.Struct({
    ...buttonFields,
    navigation: buttonFields.navigation.pipe(Schema.withDecodingDefaultKey(Effect.succeed({}))),
    style: Schema.Struct({
      ...buttonFields.style.fields,
      dvdStates: buttonFields.style.fields.dvdStates.pipe(Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_DVD_STATES))),
    }),
  })),
});

const readMenu = Effect.fn('ProjectStore.readMenu')(function* (json: string) {
  const config = yield* decodeJson(Schema.Union([legacyMenuConfig, singlePageMenu]), json);
  if (config.pages) return config;
  const mainPageId = 'main-menu';
  return {
    templateId: config.templateId, mainPageId,
    pages: [{
      id: mainPageId, name: 'Main menu', kind: 'main' as const, durationUs: 5_000_000, loopPlayback: false,
      background: { color: config.backgroundColor, imagePath: config.background_image ?? undefined, motion: 'still' as const },
      fontFamily: config.font_family, fontSize: config.font_size, titleConfig: config.titleConfig,
      buttons: [...config.buttons], defaultFocusButtonId: config.buttons[0]?.id, customElements: config.customElements,
    }],
  };
});
const menuRow = Schema.Struct({ enabled: numeric, config_json: text, background_path: nullableText });
const settingsRow = Schema.Struct({
  quality_preset: text, audio_sample_rate: numeric, hardware_acceleration: numeric, settings_json: nullableText,
  video_format: text, audio_format: text, aspect_ratio: Schema.Literals(['4:3', '16:9']),
  disc_format: text, two_pass_encoding: numeric, video_bitrate: numeric, audio_bitrate: numeric,
});

const mediaRow = Schema.Struct({
  ...WorkspaceMediaAssetViewSchema.fields,
  file_size: Schema.optional(Schema.NullOr(numeric)),
  source_duration_us: Schema.optional(Schema.NullOr(numeric)),
  fingerprint_version: Schema.optional(Schema.NullOr(numeric)),
  fingerprint: Schema.optional(nullableText),
}).mapFields(Struct.omit(['video_tracks', 'audio_streams', 'subtitle_source_streams', 'subtitle_assets']));
const videoRow = Schema.Struct({ ...WorkspaceVideoTrackViewSchema.fields, bit_rate: Schema.NullOr(numeric) });
const audioRow = Schema.Struct({
  ...WorkspaceAudioStreamViewSchema.fields, bit_rate: Schema.NullOr(numeric), source_default: numeric,
});
const subtitleRow = Schema.Struct({
  ...WorkspaceSubtitleSourceStreamViewSchema.fields, supported_text: numeric, was_enabled: numeric, source_default: numeric,
});
const filmRow = WorkspaceFilmViewSchema.mapFields(Struct.omit(['clips', 'chapters', 'subtitle_streams']));
const clipRow = WorkspaceClipViewSchema.mapFields(Struct.omit(['retained_segments']));
const streamRow = Schema.Struct({ ...WorkspaceFilmSubtitleStreamViewSchema.fields, enabled: numeric, is_default: numeric })
  .mapFields(Struct.omit(['contributions']));

function previousQualityPreset(raw: string): WorkspaceQualityPreset {
  const key = raw.toLowerCase().replace(/[ _-]/g, '');
  if (key === 'high') return 'HighQuality';
  const presets: readonly WorkspaceQualityPreset[] = ['Maximum', 'HighQuality', 'Balanced', 'Fast', 'Minimum', 'Custom'];
  const preset = presets.find((item) => item.toLowerCase() === key);
  if (!preset) throw new Error(`Unknown project quality preset: ${raw}`);
  return preset;
}

export const readPreviousProjects = Effect.fn('ProjectStore.readPreviousProjects')(function* (path: string) {
  return yield* Effect.scoped(Effect.gen(function* () {
    const source = yield* legacyIo(() => localFile(path));
    const db = yield* Effect.acquireRelease(
      attempt(() => new DatabaseSync(source, { readOnly: true }), ProjectStoreError),
      (db) => Effect.sync(() => db.close()),
    );
    yield* attempt(() => db.exec('PRAGMA trusted_schema=OFF; BEGIN'), ProjectStoreError);
    const rows = <S extends Schema.Constraint>(schema: S, sql: string, id?: string) =>
      attempt(() => {
        const statement = db.prepare(sql);
        return id === undefined ? statement.all() : statement.all(id);
      }, ProjectStoreError).pipe(Effect.flatMap((input) =>
        Schema.decodeUnknownEffect(Schema.Array(schema))(input).pipe(
          Effect.mapError((cause) => new ValidationError(failure(cause))),
        ),
      ));
    const projects = yield* rows(projectRow, 'SELECT id, name, thumbnail_path FROM projects ORDER BY name, id');
    return yield* Effect.forEach(projects, (row) => Effect.gen(function* () {
      const media = yield* rows(mediaRow,
        'SELECT id, source_path, file_size, duration_us AS source_duration_us, container_start_us, fingerprint_version, fingerprint, thumbnail_path FROM media_assets WHERE project_id = ? ORDER BY added_at, id',
        row.id,
      );
      const assets = yield* Effect.forEach(media, (asset) => Effect.gen(function* () {
        const video = yield* rows(videoRow,
          'SELECT stream_index AS "index", codec, width, height, frame_rate, bit_rate, aspect_ratio FROM media_asset_video_streams WHERE media_asset_id = ? ORDER BY stream_index', asset.id);
        const audio = yield* rows(audioRow,
          'SELECT stream_index AS "index", codec, channels, sample_rate, bit_rate, language, source_default FROM media_asset_audio_streams WHERE media_asset_id = ? ORDER BY stream_index', asset.id);
        const subtitles = yield* rows(subtitleRow,
          'SELECT id, stream_index AS "index", codec, language, supported_text, was_enabled, source_default FROM media_asset_subtitle_streams WHERE media_asset_id = ? ORDER BY stream_index', asset.id);
        return {
          ...asset,
          file_size: asset.file_size ?? undefined,
          source_duration_us: asset.source_duration_us ?? undefined,
          fingerprint_version: asset.fingerprint_version ?? undefined,
          fingerprint: asset.fingerprint ?? undefined,
          video_tracks: video.map((track) => ({ ...track, bit_rate: track.bit_rate ?? undefined })),
          audio_streams: audio.map((track) => ({ ...track, bit_rate: track.bit_rate ?? undefined, source_default: !!track.source_default })),
          subtitle_source_streams: subtitles.map((track) => ({
            ...track, supported_text: !!track.supported_text, was_enabled: !!track.was_enabled, source_default: !!track.source_default,
          })),
          subtitle_assets: [...yield* rows(WorkspaceSubtitleAssetViewSchema,
            'SELECT id, provenance, codec, language, source_stream_index, file_path, source_fingerprint, creator, creator_version, preparation_state FROM subtitle_assets WHERE media_asset_id = ? ORDER BY created_at, id', asset.id)],
        };
      }));
      const filmRows = yield* rows(filmRow,
        'SELECT id, name, start_chapter_label, thumbnail_path, poster_clip_id, poster_source_time_us FROM films WHERE project_id = ? ORDER BY display_order', row.id);
      const films = yield* Effect.forEach(filmRows, (film) => Effect.gen(function* () {
        const clipRows = yield* rows(clipRow,
          'SELECT id, media_asset_id, selected_audio_stream_index FROM film_clips WHERE film_id = ? ORDER BY clip_order', film.id);
        const streamRows = yield* rows(streamRow,
          'SELECT id, name, language AS dvd_language, semantic_role AS role, is_enabled AS enabled, is_default FROM film_subtitle_streams WHERE film_id = ? ORDER BY stream_order', film.id);
        return {
          ...film,
          clips: yield* Effect.forEach(clipRows, (clip) => Effect.gen(function* () {
            const segments = yield* rows(WorkspaceRetainedSegmentViewSchema,
              'SELECT id, source_start_us AS start_us, source_end_us AS end_us FROM clip_segments WHERE clip_id = ? ORDER BY segment_order', clip.id);
            return { ...clip, retained_segments: [...segments] };
          })),
          chapters: [...yield* rows(WorkspaceFilmChapterViewSchema,
            "SELECT id, coalesce(title, 'Chapter') AS title, clip_id, source_time_us, kind FROM film_chapters WHERE film_id = ? ORDER BY chapter_index", film.id)],
          subtitle_streams: yield* Effect.forEach(streamRows, (stream) => Effect.gen(function* () {
            const contributions = yield* rows(WorkspaceClipSubtitleContributionViewSchema,
              'SELECT clip_id, subtitle_asset_id FROM clip_subtitle_contributions WHERE film_subtitle_stream_id = ? ORDER BY clip_id', stream.id);
            return { ...stream, enabled: !!stream.enabled, is_default: !!stream.is_default, contributions: [...contributions] };
          })),
        };
      }));
      const [menu] = yield* rows(menuRow,
        'SELECT enabled, config_json, background_path FROM menus WHERE project_id = ?',
        row.id,
      );
      const [settings] = yield* rows(settingsRow,
        'SELECT settings_json, quality_preset, audio_sample_rate, hardware_acceleration, video_format, audio_format, aspect_ratio, disc_format, two_pass_encoding, video_bitrate, audio_bitrate FROM project_settings WHERE project_id = ?',
        row.id,
      );
      const menuConfig = menu ? yield* readMenu(menu.config_json) : null;
      const background = menu?.background_path;
      const menuWithDefaults = menuConfig && menu ? {
        ...menuConfig,
        enabled: !!menu.enabled,
        pages: menuConfig.pages.map((page) => page.id === menuConfig.mainPageId && !page.background.imagePath && background
          ? { ...page, background: { ...page.background, imagePath: background } } : page),
      } : null;
      const projectSettings = yield* Effect.gen(function* () {
        if (!settings) return null;
        if (settings.settings_json) return yield* decodeJson(WorkspaceProjectSettingsViewSchema, settings.settings_json);
        const quality = yield* attempt(() => previousQualityPreset(settings.quality_preset), ValidationError);
        const data = {
                video_format: settings.video_format.toLowerCase() === 'pal' ? 'PAL' : 'NTSC',
                audio_format: settings.audio_format.toUpperCase(),
                aspect_ratio: settings.aspect_ratio,
                disc_format:
                  settings.disc_format.toLowerCase().replace('-', '') === 'dvd9' ? 'DVD-9' : 'DVD-5',
                disc_capacity:
                  settings.disc_format.toLowerCase().replace('-', '') === 'dvd9' ? 'dual' : 'single',
                video_bitrate: settings.video_bitrate,
                audio_bitrate: settings.audio_bitrate,
                audio_sample_rate: settings.audio_sample_rate,
                output_as_iso: true,
                two_pass_encoding: !!settings.two_pass_encoding,
                hardware_acceleration: !!settings.hardware_acceleration,
                quality_preset: quality,
                output_dir: '',
                temp_dir: null,
              };
        return yield* Schema.decodeUnknownEffect(WorkspaceProjectSettingsViewSchema)(data).pipe(
          Effect.mapError((cause) => new ValidationError(failure(cause))),
        );
      });
      const project = yield* attempt(() => projectFromWorkspace(row.name, {
        media_assets: assets, films, delete_menu_config: false, menu_config: menuWithDefaults, project_settings: projectSettings,
      }), ValidationError);
      const mediaAssets = yield* Effect.forEach(project.composition.mediaAssets, checkOriginal, { concurrency: 4 });
      return { ...project, id: row.id, thumbnailPath: row.thumbnail_path, composition: { ...project.composition, mediaAssets } };
    }));
  }));
});
