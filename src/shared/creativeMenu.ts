import { Schema } from 'effect';
import { dvdRate } from './dvd';
import {
  buttonTrack, cameraTrack, joins, maxShots, maxTracks, titleTrack, validSequence, type Join, type Shot,
} from './menuSequence';
import { composeLook } from './menuStudio';
import type { Project } from './project';
import { WorkspaceMenuButtonConfigSchema, WorkspaceMenuPageSchema } from './schemas';
import { assetById, compileFilmSafely } from './services/filmCompositionReadModel';
import { pageButtons } from './services/menuExperienceDocument';
import { menuLooks, type MenuLook } from './types/menuContract';
import type { MenuBackground, MenuDocumentState, MenuPageState } from './types/menu.types';

// Give each retained span a turn before sampling longer spans again. Keep the
// source anchor inside the span and leave room for the outgoing dissolve.
export function montageShots(project: Project, durationUs: number, position = 0.28): Shot[] {
  const assets = assetById(project.composition);
  const spans = project.composition.films.flatMap((film) => {
    const timeline = compileFilmSafely(film, project.composition.mediaAssets, dvdRate(project.settings.format));
    return timeline?.spans.filter((span) => {
      const asset = assets.get(span.mediaAssetId);
      return asset?.availability === 'available' && asset.linkedPath && asset.videoTracks.length;
    }) ?? [];
  });
  if (!spans.length) return [];
  const count = Math.min(maxShots, Math.max(spans.length, Math.round(durationUs / 4e6)));
  const room = Math.ceil(durationUs / count) + 720_000;
  const shots: Shot[] = [];
  for (let i = 0; i < count; i++) {
    const index = spans.length > count ? Math.round(i * (spans.length - 1) / (count - 1)) : i % spans.length;
    const span = spans[index]!;
    const usable = Math.max(0, span.sourceEndUs - span.sourceStartUs - room);
    const visits = Math.ceil((count - index) / spans.length);
    const fraction = (Math.floor(i / spans.length) + Math.max(0, Math.min(1, position))) / visits;
    const sourceTimeUs = span.sourceStartUs + Math.floor(fraction * usable);
    shots.push({ filmId: span.filmId, clipId: span.clipId, sourceTimeUs });
  }
  return shots;
}

function withMontage(background: MenuBackground, shots: Shot[], join?: Join): MenuBackground {
  if (!shots.length) return background;
  return {
    ...background,
    sequence: { ...background.sequence, montage: true, shots, join: join ?? background.sequence?.join ?? 'dissolve' },
  };
}

export function autoMotion(project: Project): Project {
  const { menu } = project;
  const main = menu.pages.find((page) => page.id === menu.mainPageId);
  if (!main || main.background.sequence?.shots?.length) return project;
  const shots = montageShots(project, main.durationUs);
  if (!shots.length) return project;
  const pages = menu.pages.map((page) =>
    page === main ? { ...page, background: withMontage(page.background, shots) } : page,
  );
  return { ...project, menu: { ...menu, pages } };
}

// Use the same allow-list on capture and load. Never copy a media reference,
// label, action, shot or artwork layer from one project to another.
const pageFields = WorkspaceMenuPageSchema.fields;
const title = pageFields.titleConfig.fields;
const bg = pageFields.background.fields;
const button = WorkspaceMenuButtonConfigSchema.fields;
const portableTargets = [cameraTrack, titleTrack, buttonTrack] as const;
const portableTrack = Schema.Struct({
  target: Schema.Literals(portableTargets),
  frames: Schema.Array(Schema.Struct({
    at: Schema.Finite, x: Schema.Finite, y: Schema.Finite, scale: Schema.Finite,
    rotation: Schema.Finite, opacity: Schema.Finite,
  })),
});
const DesignSchema = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/\S/), Schema.isMaxLength(48)),
  kind: pageFields.kind,
  background: Schema.Struct({
    look: bg.look, color: bg.color, accent: bg.accent, shade: bg.shade,
    motion: bg.motion, light: bg.light, entrance: bg.entrance, entranceMs: bg.entranceMs,
  }),
  montage: Schema.Boolean,
  join: Schema.optional(Schema.Literals(joins)),
  tracks: Schema.Array(portableTrack).check(Schema.makeFilter((tracks) => validSequence({ tracks }))),
  title: Schema.Struct({
    fontFamily: title.fontFamily, fontSize: title.fontSize, color: title.color, weight: title.weight,
    style: title.style, align: title.align, x: title.x, y: title.y, tracking: title.tracking,
    shadow: title.shadow, outline: title.outline,
  }),
  buttons: Schema.Array(Schema.Struct({
    x: button.x, y: button.y, width: button.width, height: button.height, style: button.style,
  })),
});
export type MenuDesign = typeof DesignSchema.Type;
export const decodeDesigns = Schema.decodeUnknownSync(Schema.Array(DesignSchema));

export function captureDesign(page: MenuPageState, name: string): MenuDesign {
  return Schema.decodeUnknownSync(DesignSchema)({
    name: name.trim(),
    kind: page.kind,
    background: page.background,
    montage: !!page.background.sequence?.montage,
    join: page.background.sequence?.join,
    tracks: page.background.sequence?.tracks?.filter((track) => portableTargets.some((t) => t === track.target)) ?? [],
    title: page.titleConfig,
    buttons: pageButtons(page),
  });
}

export interface Audition {
  design?: MenuDesign;
  allPages: boolean;
  colors: boolean;
  typography: boolean;
  layout: boolean;
  motion: 'keep' | 'montage' | 'saved' | 'backdrop';
  position?: number;
  join?: Join;
}

export function surpriseLook(current?: MenuLook): MenuLook {
  const others = menuLooks.filter((look) => look !== current);
  return others[Math.floor(Math.random() * others.length)]!;
}

function stylePage(page: MenuPageState, design: MenuDesign, options: Audition, filmId?: string): MenuPageState {
  const { colors, typography, layout } = options;
  const { look, color, accent, shade } = design.background;
  const base = layout && look ? composeLook(page, look, filmId) : page;
  const buttons = pageButtons(page);
  const match = design.kind === page.kind && design.buttons.length === buttons.length;
  // Use the destination's adaptive heading and grid when the page structure
  // changes. A chapter caption always stays attached to its own still.
  const heading = match ? design.title : base.titleConfig;
  const { fontFamily, weight, style, tracking, align, outline, shadow } = design.title;
  const background = {
    ...page.background,
    ...(layout && { look, filmId: base.background.filmId }),
    ...(colors && { color, accent, shade }),
  };
  return {
    ...page,
    background,
    titleConfig: {
      ...page.titleConfig,
      ...(layout && { x: heading.x, y: heading.y, align }),
      ...(colors && { color: design.title.color }),
      ...(typography && { fontFamily, weight, style, tracking, outline, shadow, fontSize: heading.fontSize }),
    },
    elements: page.elements.map((element) => {
      if (element.slot !== 'button') return element;
      const index = buttons.indexOf(element);
      const saved = design.buttons[match ? index : 0];
      const fallback = base.elements.find((item) => item.id === element.id && item.slot === 'button');
      if (fallback?.slot !== 'button') return element;
      const s = saved?.style ?? fallback.style;
      const { x, y, width, height } = (match && saved) || fallback;
      return {
        ...element,
        ...(layout && page.kind !== 'chapter' && { x, y, width, height }),
        style: {
          ...element.style,
          ...(colors && {
            fontColor: s.fontColor, backgroundColor: s.backgroundColor, backgroundOpacity: s.backgroundOpacity,
            borderColor: s.borderColor, dvdStates: s.dvdStates,
          }),
          ...(typography && {
            fontFamily: s.fontFamily, fontWeight: s.fontWeight,
            fontSize: match ? s.fontSize : Math.min(s.fontSize, Math.floor(height * 0.65)),
          }),
          ...(layout && {
            shape: s.shape, borderWidth: s.borderWidth, borderRadius: s.borderRadius,
            padding: s.padding, shadow: s.shadow,
          }),
        },
      };
    }),
  };
}

export function auditionMenu(
  project: Project, document: MenuDocumentState, pageId: string, options: Audition,
): MenuDocumentState {
  const source = document.pages.find((page) => page.id === pageId);
  if (!source) return document;
  const design = options.design ?? captureDesign(source, 'Current page');
  const shots = montageShots(project, source.durationUs, options.position);
  const pages = document.pages.map((page) => {
    const active = page.id === pageId;
    if (!active && !options.allPages) return page;
    const styled = active && !options.design ? page : stylePage(page, design, options, shots[0]?.filmId);
    // Motion belongs to the auditioned page. Other pages retain their own
    // sound, timing, backdrop, animation and chapter playback choices.
    if (!active || options.motion === 'keep') return styled;
    let background = styled.background;
    if (options.motion === 'saved') {
      const { motion, light, entrance, entranceMs } = design.background;
      background = { ...background, motion, light, entrance, entranceMs };
      if (design.tracks.length) {
        const previous = background.sequence?.tracks ?? [];
        const retained = previous.filter((track) => !design.tracks.some((t) => t.target === track.target));
        // Never evict destination artwork animation to make space for a preset.
        if (retained.length + design.tracks.length <= maxTracks)
          background.sequence = { ...background.sequence, tracks: [...retained, ...design.tracks] };
      }
    }
    if (options.motion === 'saved' && design.montage && background.sequence?.montage) {
      background = { ...background, sequence: { ...background.sequence, join: options.join ?? design.join } };
    } else if (options.motion === 'montage' || (options.motion === 'saved' && design.montage)) {
      background = withMontage(background, shots, options.join ?? design.join);
    } else if (background.sequence?.montage) {
      background = { ...background, sequence: { ...background.sequence, montage: false } };
    }
    return { ...styled, background };
  });
  return { ...document, pages };
}
