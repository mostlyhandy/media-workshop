import { join } from 'node:path';
import { appLive } from './subtitles/toolkit';
import type { Runtime } from './subtitles/process';
import { Context, Effect, FiberMap, Layer } from 'effect';
import { BurnService, DvdAuthoringService } from './author';
import { Jobs } from './jobs';
import { MediaProbe } from './media';
import { MenuRendererService } from './menu';
import { ProjectStore } from './storage';
import { ToolRunner } from './tools';
import { ThumbnailService } from './thumbnails';

export class AppScope extends Context.Service<AppScope, FiberMap.FiberMap<symbol>>()('DiscComposer/AppScope') {
  static readonly live = Layer.effect(this, FiberMap.make<symbol>());
}

export const AuthoringLive = Layer.mergeAll(ToolRunner.live, MediaProbe.live, MenuRendererService.live, DvdAuthoringService.live);

// Share one queue across windows. Defer SQLite and OCR until the first studio
// request so even a damaged subtitle database cannot block project recovery.
function subtitleContext(root: string, runtime: Runtime, changed: () => void) {
  return Effect.gen(function* () {
    const scope = yield* Effect.scope;
    return yield* Effect.cached(Layer.buildWithScope(appLive(join(root, 'subtitle-studio'), runtime, changed), scope));
  });
}
export class SubtitleContext extends Context.Service<SubtitleContext, Effect.Success<ReturnType<typeof subtitleContext>>>()('MediaWorkshop/SubtitleContext') {}

export const AppLive = (root: string, runtime: Runtime, changed: () => void) => Layer.mergeAll(
  Layer.effect(SubtitleContext, subtitleContext(root, runtime, changed)),
  AppScope.live, AuthoringLive, ThumbnailService.live, ProjectStore.live(root), Jobs.live(root), BurnService.live,
);
