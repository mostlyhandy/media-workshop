import { Effect, Schema } from 'effect';
import { ProjectIdSchema, ProjectSchema, WorkspaceMediaAssetSchema } from '$lib/schemas';
import { Request, Settings, Picker } from '$lib/subtitles/contracts';
import type { Bridge, StudioBridge } from '$lib/bridge';
import { IpcContractError, ValidationError, failure } from './errors';

type Studio = { [K in Exclude<keyof StudioBridge, 'changed'> as `studio:${K}`]: StudioBridge[K] };
type IpcBridge = Studio & Omit<Bridge, 'studio' | 'desktop' | 'macTitleBar' | 'appleVideo' | 'dropMedia'
  | 'externalBuild' | 'standardBuild' | 'externalMediaActive' | 'externalMediaAvailable'> & { dropMedia(path: string): ReturnType<Bridge['dropMedia']> };
export type Channel = keyof IpcBridge;
export type RequestArgs<Name extends Channel> = Parameters<IpcBridge[Name]>;
export type Reply<Name extends Channel> = Awaited<ReturnType<IpcBridge[Name]>>;

const Path = Schema.String.check(Schema.isMinLength(1), Schema.isPattern(/^[^\u0000-\u001f]+$/));
const Position = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const Empty = Schema.Tuple([]);
const JobId = Schema.String.check(Schema.isUUID());
export const requests = {
  'studio:settings': Empty,
  'studio:saveSettings': Schema.Tuple([Settings]),
  'studio:probe': Schema.Tuple([Path]),
  'studio:submit': Schema.Tuple([Request]),
  'studio:jobs': Empty,
  'studio:job': Schema.Tuple([JobId]),
  'studio:cancel': Schema.Tuple([JobId]),
  'studio:resume': Schema.Tuple([JobId]),
  'studio:artifacts': Empty,
  'studio:exportQuality': Schema.Tuple([JobId, Path]),
  'studio:capabilities': Empty,
  'studio:diagnostics': Empty,
  'studio:clearDiagnostics': Empty,
  'studio:exportDiagnostics': Schema.Tuple([Path]),
  'studio:pick': Schema.Tuple([Picker]),
  'studio:reveal': Schema.Tuple([Path]),
  'studio:readText': Schema.Tuple([Path]),
  recentMedia: Empty,
  mediaTools: Schema.Tuple([Schema.Literals(['status', 'choose', 'detect', 'chooseDvd', 'reset', 'cancel'])]),
  clearRecentMedia: Empty,
  activity: Empty,
  scanScenes: Schema.Tuple([ProjectSchema, Schema.String]),
  projects: Empty,
  save: Schema.Tuple([ProjectSchema, Schema.NullOr(ProjectSchema)]),
  deleteProject: Schema.Tuple([ProjectIdSchema]),
  chooseThumbnail: Schema.Tuple([ProjectIdSchema, Path, Position]),
  discoverArtwork: Schema.Tuple([ProjectIdSchema, ProjectSchema, Schema.String]),
  previewArtwork: Schema.Tuple([
    ProjectIdSchema, ProjectSchema, Schema.String, Position, Schema.Literals(['seek', 'previous', 'next']),
  ]),
  saveArtwork: Schema.Tuple([ProjectIdSchema, ProjectSchema, Schema.String, Schema.Union([
    Schema.Struct({ kind: Schema.Literal('frame'), timeUs: Position }),
    Schema.Struct({ kind: Schema.Literal('cover'), assetId: Schema.String, stream: Position }),
  ])]),
  cancelArtwork: Schema.Tuple([ProjectIdSchema]),
  chooseConversion: Schema.Tuple([
    ProjectIdSchema, Schema.Literals(['video', 'dvd-folder', 'dvd-iso']),
    Schema.mutable(Schema.Array(Path).check(Schema.isMaxLength(100))),
  ]),
  cancelConversionScan: Schema.Tuple([ProjectIdSchema]),
  startConversion: Schema.Tuple([
    Schema.mutable(Schema.Array(Schema.Struct({
      id: ProjectIdSchema,
      tracks: Schema.mutable(Schema.Array(Position).check(Schema.isMinLength(1), Schema.isMaxLength(1024))),
    })).check(Schema.isMinLength(1), Schema.isMaxLength(100))),
    Schema.Literals(['copy', 'h264', 'software', 'hevc']),
  ]),
  verifyIso: Empty,
  pick: Schema.Tuple([Schema.Literals(['video', 'image', 'audio', 'subtitle', 'folder'])]),
  exportCaptions: Schema.Tuple([
    Schema.String.check(Schema.isMaxLength(512)), Schema.Literals(['srt', 'vtt']),
    Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(16_777_216)),
  ]),
  extractCaptions: Schema.Tuple([WorkspaceMediaAssetSchema, Position]),
  importMedia: Schema.Tuple([Path]),
  dropMedia: Schema.Tuple([Path]),
  mediaDuration: Schema.Tuple([Path]),
  frameUrl: Schema.Tuple([Path, Position]),
  mediaUrl: Schema.Tuple([Path]),
  previewMedia: Schema.Tuple([Path, Schema.Union([Position, Schema.Null, Schema.Literals(['first', 'soundtrack'])])]),
  relink: Schema.Tuple([WorkspaceMediaAssetSchema, Path]),
  relinkFolder: Schema.Tuple([ProjectSchema, Path]),
  checkSources: Schema.Tuple([ProjectSchema]),
  exportPackage: Schema.Tuple([ProjectSchema]),
  importPreviousProjects: Empty,
  importPackage: Empty,
  prepareSubtitle: Schema.Tuple([WorkspaceMediaAssetSchema, Schema.Union([Path, Position]), ProjectIdSchema]),
  subtitles: Schema.Tuple([ProjectSchema, Schema.String, Schema.String]),
  tools: Empty,
  jobs: Empty,
  author: Schema.Tuple([ProjectSchema]),
  exportVideo: Schema.Tuple([ProjectSchema, Schema.Literals(['mp4', 'collection'])]),
  proof: Schema.Tuple([ProjectSchema]),
  proofMedia: Schema.Tuple([ProjectSchema, Schema.String]),
  burnProject: Schema.Tuple([ProjectSchema]),
  optical: Schema.Tuple([
    Schema.Literals(['burn', 'erase', 'verify', 'eject']),
    Schema.optional(Schema.Literals(['auto', 'drutil', 'cdrecord'])),
  ]),
  revealOutput: Schema.Tuple([ProjectIdSchema]),
  cancel: Schema.Tuple([ProjectIdSchema]),
  driveStatus: Empty,
} satisfies { [Name in Channel]: Schema.Codec<Readonly<RequestArgs<Name>>, unknown> };

export const decodeRequest = <Name extends Channel>(name: Name, payload: unknown) => {
  // The mapped check above ties each tuple to its corresponding bridge method.
  const schema: { [Key in Channel]: Schema.Codec<Readonly<RequestArgs<Key>>, unknown> } = requests;
  return Schema.decodeUnknownEffect(schema[name])(payload).pipe(
    Effect.mapError((cause) => new IpcContractError({
      message: `Invalid request for ${name}: ${cause.message}`, cause,
    })),
  );
};

export const decodeJson = <S extends Schema.Constraint>(schema: S, input: string) =>
  Schema.decodeUnknownEffect(Schema.fromJsonString(schema))(input).pipe(
    Effect.mapError((cause) => new ValidationError(failure(cause))),
  );
