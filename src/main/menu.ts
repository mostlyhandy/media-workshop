import { motionOverlay } from './motionOverlay';
import { renderMontage } from './menuMontage';
import { buttonTrack, movingChapter, titleTrack, trackFor, validSequence } from '$lib/menuSequence';
import { buttonArt, plainTitleBox, crop, headline, mat, prints, treatment, type Picture } from '$lib/menuArt';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Context, Effect, Layer } from 'effect';
import sharp from 'sharp';
import { cameraFilter, entranceFilter } from './menuMotion';
import { filmBurn, lightArt, lightTravel } from '$lib/menuMotion';
import { buttonMasks } from './buttonMasks';
import { muxButtons } from './dvdSubpicture';
import { standardBuild } from './mediaProfile';
import { seconds, xml } from '$lib/dvd';
import { menuLayout, spumuxMenuXml } from '$lib/menuLayout';
import { chapterThumbnail, type Project } from '$lib/project';
import {
  normalizeHexColor,
  type MenuButtonConfig,
  type ShadowConfig,
  type MenuVideoClip,
} from '$lib/types/menu.types';
import { microseconds, type CompiledFilmTimeline } from '$lib/types/filmComposition.types';
import { projectFilmToSource, projectSourceToFilm } from '$lib/services/filmTimeline';
import { fileInput, inspectMedia } from './media';
import { findSubtitleFont, localFile, runTool } from './tools';
import { AuthoringError, attempt, io } from './errors';

const menuIo = <A>(operation: () => PromiseLike<A>) => io(operation, AuthoringError);
const invalid = (message: string) => new AuthoringError({ message });

export interface AuthoringContext {
  work: string;
  signal?: AbortSignal;
  onLog: (line: string) => void;
}

export async function coverArtwork(image: ReturnType<typeof sharp>, width: number, height: number) {
  const { data, info } = await image
    .resize(width, 576, { fit: 'cover' })
    .raw()
    .toBuffer({ resolveWithObject: true });
  // Sharp has already undone any premultiplication used internally by the first resize.
  const raw = { width: info.width, height: info.height, channels: info.channels };
  return sharp(data, { raw }).resize(720, height, { fit: 'fill' });
}

async function imageData(path: string): Promise<string> {
  const image = await sharp(await localFile(path), { limitInputPixels: 45_000_000 })
    .resize(1440, 1152, { fit: 'inside' })
    .png()
    .toBuffer();
  return `data:image/png;base64,${image.toString('base64')}`;
}

const box = (value: { x: number; y: number; width: number; height: number }): string =>
  `x="${Number(value.x)}" y="${Number(value.y)}" width="${Number(value.width)}" height="${Number(value.height)}"`;
function shadowFilter(shadow?: ShadowConfig): string {
  if (!shadow?.enabled) return '';
  const color = normalizeHexColor(shadow.color, '#000000');
  return ` style="filter:drop-shadow(${Number(shadow.offsetX)}px ${Number(shadow.offsetY)}px ${Math.max(0, Number(shadow.blur))}px ${color})"`;
}

async function buttonLabel(button: MenuButtonConfig): Promise<string> {
  const style = button.style;
  const inset = Number(style.padding ?? 0) + Number(style.borderWidth ?? 0);
  const width = Math.max(1, Math.floor(button.width - 2 * inset));
  const height = Math.max(1, Math.floor(button.height - 2 * inset));
  const { data, info } = await sharp({
    text: {
      text: `<span foreground="${normalizeHexColor(style.fontColor, '#ffffff')}">${xml(button.label)}</span>`,
      font: `${style.fontFamily} ${style.fontWeight === 'bold' ? 'Bold' : ''} ${style.fontSize}`,
      width,
      align: 'center',
      wrap: 'word-char',
      rgba: true,
    },
  })
    .resize(width, height, { fit: 'inside', withoutEnlargement: true })
    .png()
    .toBuffer({ resolveWithObject: true });
  const x = button.x + (button.width - info.width) / 2;
  const y = button.y + (button.height - info.height) / 2;
  return `<image x="${x}" y="${y}" width="${info.width}" height="${info.height}" href="data:image/png;base64,${data.toString('base64')}"/>`;
}

function text(
  x: number,
  y: number,
  value: string,
  style: {
    fontSize: number;
    fontFamily: string;
    color: string;
    weight?: string;
    align?: string;
    italic?: boolean;
    outline?: { enabled: boolean; color: string; width: number };
    shadow?: ShadowConfig;
  },
): string {
  const anchor = style.align === 'left' ? 'start' : style.align === 'right' ? 'end' : 'middle';
  const stroke = style.outline?.enabled
    ? ` stroke="${normalizeHexColor(style.outline.color, '#000000')}" stroke-width="${Number(style.outline.width)}" paint-order="stroke"`
    : '';
  return `<text x="${Number(x)}" y="${Number(y)}" fill="${normalizeHexColor(style.color, '#ffffff')}" font-family="${xml(style.fontFamily)}" font-size="${Number(style.fontSize)}" font-weight="${style.weight === 'bold' ? 700 : 400}" font-style="${style.italic ? 'italic' : 'normal'}" text-anchor="${anchor}"${stroke}${shadowFilter(style.shadow)}>${xml(value)}</text>`;
}

export interface MenuSource {
  film: Project['composition']['films'][number];
  timeline: CompiledFilmTimeline;
  file: string;
}

const renderMenuPages = Effect.fn('MenuRendererService.render')(function* (
  project: Project,
  titleFiles: ReadonlyMap<string, MenuSource>,
  ctx: AuthoringContext,
) {
  const { work } = ctx;
  const format = project.settings.format === 'NTSC' ? 'ntsc-dvd' : 'pal-dvd';
  const height = format === 'ntsc-dvd' ? 480 : 576;
  const rate = format === 'ntsc-dvd' ? '30000/1001' : '25';
  const transitions = new Map<string, string>();
  const encode = Effect.fn('MenuRendererService.encode')(function* (
    clip: MenuVideoClip,
    base: string,
    includeAudio = true,
  ) {
    const duration = clip.sourceOutUs - clip.sourceInUs;
    if (
      !Number.isSafeInteger(clip.sourceInUs) ||
      !Number.isSafeInteger(duration) ||
      clip.sourceInUs < 0 ||
      duration <= 0 ||
      duration > 60_000_000
    )
      return yield* invalid('Menu clip range is invalid.');
    const file = join(work, `${base}.mpg`);
    const source = yield* menuIo(() => localFile(clip.path));
    const info = yield* inspectMedia(source, ctx.signal);
    if ((Number(info.format.duration) || 0) * 1_000_000 + 1000 < clip.sourceOutUs)
      return yield* invalid('A menu clip ends after its source video.');
    const audio = includeAudio && info.streams.some((stream) => stream.codec_type === 'audio');
    yield* runTool(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-ss',
        seconds(clip.sourceInUs),
        ...fileInput(source),
        ...(audio ? [] : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo']),
        '-map',
        '0:V:0',
        '-map',
        audio ? '0:a:0' : '1:a:0',
        '-vf',
        `scale=720:${height},setsar=1`,
        '-af',
        standardBuild ? 'apad,aresample=48000,asetnsamples=n=480:p=0' : 'apad',
        '-t',
        seconds(duration),
        '-target',
        format,
        ...(standardBuild ? ['-c:a', 'pcm_s16be', '-ac', '2', '-maxrate:v', '8000k'] : []),
        '-aspect',
        project.settings.aspect,
        file,
      ],
      ctx,
    );
    return file;
  });
  const firstPlay = project.menu.firstPlay ? yield* encode(project.menu.firstPlay, 'first-play') : undefined;
  // Cache only files staged for this job. Repeated pages share a frame,
  // while a new proof always reads its own checked sources.
  const frames = new Map<string, string>();
  const filmFrame = Effect.fn('MenuRendererService.frame')(function* (id: string) {
    const cached = frames.get(id);
    if (cached) return cached;
    const source = titleFiles.get(id);
    if (!source) return yield* invalid('Choose a replacement for the missing film background.');
    const { film, timeline } = source;
    const saved = chapterThumbnail(film, 'start');
    if (saved) return saved;
    const point = projectFilmToSource(timeline, microseconds(0));
    const asset = project.composition.mediaAssets.find((a) => a.id === point?.mediaAssetId);
    if (!point || !asset) return yield* invalid('The opening frame of this film is unavailable.');
    const path = yield* menuIo(() => localFile(asset.linkedPath));
    const frame = join(work, `menu-source-${frames.size}.png`);
    yield* runTool(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-ss',
        seconds(point.sourceTimeUs),
        ...fileInput(path),
        '-map',
        '0:V:0',
        '-frames:v',
        '1',
        '-vf',
        'scale=1440:-2',
        '-threads',
        '1',
        frame,
      ],
      ctx,
    );
    frames.set(id, frame);
    return frame;
  });
  const backgrounds = new Map<string, string>();
  const pages: string[] = [];
  for (const [index, page] of project.menu.pages.entries()) {
    const { durationUs } = page;
    if (!Number.isSafeInteger(durationUs) || durationUs < 5_000_000 || durationUs > 60_000_000)
      return yield* invalid('Menu page duration must be between 5 and 60 seconds.');
    const layout = yield* attempt(() => menuLayout(page, height), AuthoringError);
    const stem = `menu-${index}`;
    const artwork = join(work, `${stem}.png`);
    const filters: string[] = [];
    const inputs: string[] = [];
    const background = page.background;
    const sequence = background.sequence;
    if (sequence && !validSequence(sequence))
      return yield* invalid('Check the menu animation keys and timing.');
    const authoredTracks =
      sequence?.tracks?.some((track) => track.target !== ':camera') ||
      (sequence?.chapterMotion && page.kind === 'chapter');
    const firstMovie = authoredTracks ? 1 : 2;
    if (sequence?.montage) {
      const roll = yield* renderMontage(sequence, durationUs, titleFiles, stem, height, rate, ctx);
      inputs.push('-stream_loop', '-1', ...fileInput(roll));
    } else if (background.video) {
      const movie = yield* encode(background.video, `${stem}-backdrop`, false);
      inputs.push('-stream_loop', '-1', ...fileInput(movie));
    } else if (background.imagePath || background.filmId) {
      const source = background.imagePath ?? (yield* filmFrame(background.filmId!));
      const cover = Boolean(background.look || background.filmId);
      const key = JSON.stringify([source, cover]);
      let still = backgrounds.get(key);
      if (!still) {
        const destination = join(work, `${stem}-backdrop.png`);
        yield* menuIo(async () => {
          const image = sharp(await localFile(source));
          if (cover) {
            const width = project.settings.aspect === '16:9' ? 1024 : 768;
            return (await coverArtwork(image, width, height)).png().toFile(destination);
          }
          return image.resize(720, height, { fit: 'cover' }).png().toFile(destination);
        });
        still = destination;
        backgrounds.set(key, still);
      }
      inputs.push('-framerate', rate, ...fileInput(still));
    } else {
      if (!/^#[0-9a-f]{6}$/i.test(background.color))
        return yield* invalid('Choose a valid menu background color.');
      inputs.push('-f', 'lavfi', '-i', `color=c=${background.color}:size=720x${height}:r=${rate}`);
    }
    if (!authoredTracks) inputs.push('-framerate', rate, ...fileInput(artwork));
    const movieElements: string[] = [];
    let underlay = 'backdrop';
    const elements: {
      z: number;
      art: string;
      target?: string;
      movie?: { input: number; x: number; y: number };
      pivot?: { x: number; y: number };
    }[] = [];
    const aspect = project.settings.aspect === '16:9' ? 16 / 9 : 4 / 3;
    const mount = (element: Picture) => {
      const { rotation, rim, tape } = mat(element);
      const { x, y, width: w, height: h } = element;
      const frame = rim
        ? `<rect x="${-rim}" y="${-rim}" width="${w + 2 * rim}" height="${h + 3 * rim}" fill="#fff9eb"/>`
        : '';
      const strip = tape
        ? `<rect x="${w * 0.32}" y="${-rim * 2}" width="${w * 0.36}" height="${rim * 2.6}" fill="#edce91" opacity=".87"/>`
        : '';
      // Match CSS rotation in display pixels, including anamorphic discs.
      const ratio = (aspect * 480) / 720;
      const transform = rotation
        ? `translate(${x + w / 2} ${y + h / 2}) scale(${1 / ratio} 1) rotate(${rotation}) scale(${ratio} 1) translate(${-w / 2} ${-h / 2})`
        : `translate(${x} ${y})`;
      const wrap = (art: string) => (art ? `<g transform="${transform}">${art}</g>` : '');
      return { frame, strip, wrap, rotation };
    };
    const addImage = (element: Picture, data: string, z: number): void => {
      const { x, y, width: w, height: h } = element;
      const { frame, strip, wrap } = mount(element);
      elements.push({
        z,
        target: 'id' in element ? String(element.id) : undefined,
        pivot: { x: x + w / 2, y: y + h / 2 },
        art: wrap(
          `${frame}<image width="${w}" height="${h}" href="${data}" preserveAspectRatio="xMidYMid slice"/>${strip}`,
        ),
      });
    };
    elements.push({ z: -3, art: treatment(background) });
    if (background.look === 'Keepsake') {
      for (const pic of prints(project.composition.films.map((f) => f.id))) {
        const path = yield* filmFrame(pic.filmId);
        addImage(pic, yield* menuIo(() => imageData(path)), -2);
      }
    }
    for (const [elementIndex, element] of page.customElements.entries()) {
      const z = element.zIndex ?? elementIndex;
      if (element.type === 'image') {
        if (element.imagePath) addImage(element, yield* menuIo(() => imageData(element.imagePath!)), z);
        else if (element.mediaSource) {
          const title = titleFiles.get(element.mediaSource.filmId);
          if (!title) return yield* invalid('Menu artwork targets a missing film.');
          const { film, file: movie, timeline } = title;
          const source =
            sequence?.chapterMotion && page.kind === 'chapter' && !trackFor(background, element.id)
              ? movingChapter(element.mediaSource, film, timeline)
              : element.mediaSource;
          if (source.type === 'film_motion') {
            const duration = source.sourceOutUs - source.sourceInUs;
            if (
              source.sourceInUs < 0 ||
              duration <= 0 ||
              duration > 10_000_000 ||
              source.sourceOutUs > timeline.authoredDurationUs
            )
              return yield* invalid('Film motion artwork has an invalid range.');
            const segment = join(work, `${stem}-motion-${elementIndex}.mkv`);
            const before = Math.max(0, source.sourceInUs - 2000000);
            yield* runTool(
              'ffmpeg',
              [
                '-nostdin',
                '-v',
                'error',
                ...(before ? ['-ss', seconds(before)] : []),
                ...fileInput(movie),
                '-ss',
                seconds(source.sourceInUs - before),
                '-t',
                seconds(duration),
                '-an',
                '-c:v',
                'ffv1',
                segment,
              ],
              ctx,
            );
            const input = firstMovie + movieElements.length;
            movieElements.push(segment);
            const width = 2 * Math.max(1, Math.floor(element.width / 2));
            const motionHeight = 2 * Math.max(1, Math.floor((element.height * height) / 960));
            const cropMovie = `scale=${width}:${motionHeight}:force_original_aspect_ratio=increase,crop=${width}:${motionHeight},setsar=1`;
            const x = Math.round(element.x),
              y = Math.round((element.y * height) / 480);
            if (element.mediaSource.type === 'chapter_still') {
              const { frame, strip, wrap, rotation } = mount(element);
              // Put the moving image between the paper and tape. Rotate on a
              // square-pixel canvas large enough to keep all four corners.
              const sar = (aspect * height) / 720;
              const side = 2 * Math.ceil(Math.hypot(width * sar, motionHeight) / 2);
              const rotate = rotation
                ? `,format=rgba,scale=${Math.round(width * sar)}:${motionHeight},rotate=${rotation}*PI/180:ow=${side}:oh=${side}:c=none,scale=${Math.round(side / sar)}:${side},setsar=1`
                : '';
              filters.push(`[${input}:v]${cropMovie}${rotate}[m${input}]`);
              if (frame) elements.push({ z, art: wrap(frame) });
              elements.push({ z, art: '', movie: { input, x: x + width / 2, y: y + motionHeight / 2 } });
              if (strip) elements.push({ z, art: wrap(strip) });
            } else {
              filters.push(`[${input}:v]${cropMovie}[m${input}]`);
              filters.push(`[${underlay}][m${input}]overlay=${x}:${y}[merged${input}]`);
              underlay = 'merged' + input;
            }
          } else {
            const thumbnail =
              source.type === 'chapter_still' &&
              (source.chapterId === 'start'
                ? yield* filmFrame(source.filmId)
                : chapterThumbnail(film, source.chapterId));
            if (thumbnail) {
              addImage(element, yield* menuIo(() => imageData(thumbnail)), z);
              continue;
            }
            const anchor =
              source.type === 'film_poster'
                ? film.posterAnchor
                : film.chapters.find((chapter) => chapter.id === source.chapterId)?.anchor;
            const position =
              anchor && projectSourceToFilm(timeline, anchor.clipId, anchor.sourceTimeUs)?.filmTimeUs;
            if (position == null) return yield* invalid('Menu artwork references a parked or missing frame.');
            const still = join(work, `${stem}-still-${elementIndex}.png`);
            yield* runTool(
              'ffmpeg',
              [
                '-nostdin',
                '-v',
                'error',
                '-ss',
                seconds(position),
                ...fileInput(movie),
                '-frames:v',
                '1',
                '-threads',
                '1',
                still,
              ],
              ctx,
            );
            addImage(element, yield* menuIo(() => imageData(still)), z);
          }
        }
      } else if (element.type === 'shape') {
        elements.push({
          z,
          target: element.id,
          pivot: { x: element.x + element.width / 2, y: element.y + element.height / 2 },
          art: `<rect ${box(element)} fill="${normalizeHexColor(element.styles?.backgroundColor, '#ffffff')}" opacity="${Number(element.styles?.backgroundOpacity ?? 1)}"/>`,
        });
      } else {
        elements.push({
          z,
          target: element.id,
          pivot: { x: element.x + element.width / 2, y: element.y + element.height / 2 },
          art: text(element.x, element.y + (element.styles?.fontSize ?? 22), element.text, {
            fontSize: element.styles?.fontSize ?? 22,
            fontFamily: element.styles?.fontFamily ?? page.fontFamily,
            color: element.styles?.color ?? '#ffffff',
            weight: element.styles?.fontWeight,
            align: 'left',
            shadow: element.styles?.shadow,
          }),
        });
      }
    }
    for (const [buttonIndex, button] of page.buttons.entries()) {
      const s = button.style;
      const shape =
        s.shape === 'circle'
          ? `<ellipse cx="${button.x + button.width / 2}" cy="${button.y + button.height / 2}" rx="${button.width / 2}" ry="${button.height / 2}"`
          : `<rect ${box(button)} rx="${s.shape === 'rounded' ? Number(s.borderRadius ?? 0) : 0}"`;
      let paint = normalizeHexColor(s.backgroundColor, '#000000');
      let pattern = '';
      if (button.thumbnailPath) {
        const id = `button-frame-${buttonIndex}`;
        const image = yield* menuIo(() => imageData(button.thumbnailPath!));
        pattern = `<defs><pattern id="${id}" ${box(button)} patternUnits="userSpaceOnUse" viewBox="0 0 ${button.width} ${button.height}"><image width="${button.width}" height="${button.height}" href="${image}" preserveAspectRatio="xMidYMid slice"/></pattern></defs>`;
        paint = `url(#${id})`;
      }
      const opacity = button.thumbnailPath ? 1 : Number(s.backgroundOpacity);
      const fill = `${shape} fill="${paint}" fill-opacity="${opacity}" stroke="${normalizeHexColor(s.borderColor, '#000000')}" stroke-width="${Number(s.borderWidth ?? 0)}"/>`;
      elements.push({
        z: button.zIndex ?? buttonIndex,
        target: buttonTrack,
        art:
          `${pattern}<g${shadowFilter(s.shadow)}>${fill}</g>` +
          (background.look
            ? `<g transform="translate(${button.x} ${button.y})">${buttonArt(button)}</g>`
            : yield* menuIo(() => buttonLabel(button))),
      });
      if (button.transition)
        transitions.set(button.id, yield* encode(button.transition, `${stem}-transition-${buttonIndex}`));
    }
    const title = page.titleConfig;
    if (title.text.trim() && background.look) {
      const {
        x,
        y,
        paths,
        width,
        height: titleHeight,
      } = yield* attempt(() => headline(title, background), AuthoringError);
      elements.push({
        z: -1,
        target: titleTrack,
        pivot: { x: x + width / 2, y: y + titleHeight / 2 },
        art: `<g transform="translate(${x} ${y})">${paths}</g>`,
      });
    } else if (title.text.trim()) {
      const basic = plainTitleBox(title);
      elements.push({
        z: -1,
        target: titleTrack,
        pivot: { x: basic.x + basic.width / 2, y: basic.y + basic.height / 2 },
        art: text(title.x * 7.2, title.y * 4.8 + title.fontSize, title.text, {
          fontSize: title.fontSize,
          fontFamily: title.fontFamily,
          color: title.color,
          weight: title.weight,
          align: title.align,
          italic: title.style === 'italic',
          shadow: title.shadow,
          outline: title.outline,
        }),
      });
    }
    elements.sort((a, b) => a.z - b.z);
    if (!authoredTracks) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="720" height="${height}" viewBox="0 0 720 480" preserveAspectRatio="none">${elements.map((item) => item.art).join('')}</svg>`;
      yield* menuIo(() => sharp(Buffer.from(svg)).png().toFile(artwork));
    }
    for (const segment of movieElements) inputs.push('-stream_loop', '-1', ...fileInput(segment));
    let audioIndex = firstMovie + movieElements.length;
    const light = lightArt(background.light);
    if (light) {
      const negative = join(work, `${stem}-light.png`);
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="${height}" viewBox="0 0 1440 480" preserveAspectRatio="none">${light}</svg>`;
      yield* menuIo(() => sharp(Buffer.from(svg)).png().toFile(negative));
      inputs.push('-framerate', rate, ...fileInput(negative));
      const half = lightTravel(background.light) / 2;
      filters.unshift(
        `[unlit][${audioIndex}:v]overlay=x='${half}*(cos(2*PI*t/${seconds(durationUs)})-1)'[backdrop]`,
      );
      audioIndex++;
    }
    let composite: string | undefined;
    if (authoredTracks) {
      const layers: Array<Parameters<typeof motionOverlay>[0]['layers'][number]> = [];
      let lastTarget: string | undefined;
      for (const item of elements) {
        const frames = item.target && trackFor(background, item.target)?.frames;
        if (item.target === buttonTrack && lastTarget === buttonTrack) {
          layers[layers.length - 1]!.art += item.art;
        } else {
          layers.push({
            art: item.art,
            movie: item.movie,
            track: frames ? { ...(item.pivot ?? { x: 360, y: 240 }), frames } : undefined,
          });
        }
        lastTarget = item.target;
      }
      const overlay = yield* menuIo(() =>
        motionOverlay({
          work,
          stem,
          height,
          rate,
          durationUs,
          aspect: project.settings.aspect,
          inputIndex: audioIndex,
          base: underlay,
          layers,
          signal: ctx.signal,
        }),
      );
      inputs.push(...overlay.inputs);
      audioIndex += overlay.inputs.filter((arg) => arg === '-i').length;
      filters.push(...overlay.filters);
      composite = overlay.output;
    }
    let plate: number | undefined;
    if (background.entrance === 'burn') {
      const path = join(work, stem + '-burn.png');
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1440" height="${height}" viewBox="0 0 1440 480" preserveAspectRatio="none">${filmBurn}</svg>`;
      yield* menuIo(() => sharp(Buffer.from(svg)).png().toFile(path));
      inputs.push('-framerate', rate, ...fileInput(path));
      plate = audioIndex++;
    }
    const audio = page.audio;
    if (audio) {
      if (
        ![audio.sourceInUs, audio.sourceOutUs, audio.fadeInUs, audio.fadeOutUs].every(Number.isSafeInteger) ||
        !Number.isFinite(audio.gainDb) ||
        audio.sourceInUs < 0 ||
        audio.sourceOutUs <= audio.sourceInUs ||
        audio.gainDb < -60 ||
        audio.gainDb > 12
      )
        return yield* invalid('Menu audio range or gain is invalid.');
      const bed = join(work, `${stem}-audio.wav`);
      yield* runTool(
        'ffmpeg',
        [
          '-nostdin',
          '-v',
          'error',
          '-ss',
          seconds(audio.sourceInUs),
          ...fileInput(yield* menuIo(() => localFile(audio.path))),
          '-t',
          seconds(audio.sourceOutUs - audio.sourceInUs),
          '-vn',
          '-ar',
          '48000',
          '-ac',
          '2',
          bed,
        ],
        ctx,
      );
      inputs.push(...(audio.loopPlayback ? ['-stream_loop', '-1'] : []), ...fileInput(bed));
    } else inputs.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
    const audioFilter = audio
      ? [
          '-af',
          `volume=${audio.gainDb}dB,apad${audio.fadeInUs ? `,afade=t=in:d=${seconds(audio.fadeInUs)}` : ''}${audio.fadeOutUs ? `,afade=t=out:st=${seconds(Math.max(0, durationUs - audio.fadeOutUs))}:d=${seconds(audio.fadeOutUs)}` : ''}`,
        ]
      : [];
    if (standardBuild) {
      const packetize = 'aresample=48000,asetnsamples=n=480:p=0';
      if (audioFilter.length) audioFilter[1] += ',' + packetize;
      else audioFilter.push('-af', packetize);
    }
    const totalFrames = (durationUs / 1_000_000) * (format === 'ntsc-dvd' ? 30_000 / 1001 : 25);
    const motion = cameraFilter(background, totalFrames, height, rate);
    const entrance = entranceFilter(background, height, rate, plate);
    const framing = crop(background);
    const adjust =
      framing.zoom === 1
        ? ''
        : `scale=${Math.round(360 * framing.zoom) * 2}:${Math.round((height * framing.zoom) / 2) * 2},crop=720:${height}:(iw-ow)*${framing.pan}:(ih-oh)/2,`;
    const mono = background.look === 'Silver screen' ? 'hue=s=0,' : '';
    // Decode still images once. Overlay repeats its final artwork frame;
    // animated menus need a continuous input, static ones can repeat the composite.
    const repeat = 'loop=loop=-1:size=1:start=0';
    const animated = Boolean(
      composite || motion || movieElements.length || background.video || sequence?.montage || light,
    );
    const stillInput = !sequence?.montage && !background.video && (background.imagePath || background.filmId);
    const loopInput = stillInput && animated && !motion ? repeat + ',' : '';
    filters.unshift(
      `[0:v]${loopInput}${motion}${adjust}${mono}scale=720:${height},setsar=1[${light ? 'unlit' : 'backdrop'}]`,
    );
    filters.push(
      composite
        ? `[${composite}]null${entrance}[v]`
        : `[${underlay}][1:v]overlay${animated ? '' : ',' + repeat}${entrance}[v]`,
    );
    const graph = filters.join(';');
    const script = join(work, stem + '-filters.txt');
    if (composite) yield* menuIo(() => writeFile(script, graph));
    const base = join(work, `${stem}.mpg`);
    yield* runTool(
      'ffmpeg',
      [
        '-nostdin',
        '-v',
        'error',
        '-filter_complex_threads',
        '2',
        ...inputs,
        ...(composite ? ['-/filter_complex', script] : ['-filter_complex', graph]),
        '-map',
        '[v]',
        '-map',
        `${audioIndex}:a:0`,
        ...audioFilter,
        '-t',
        seconds(durationUs),
        '-target',
        format,
        ...(standardBuild ? ['-c:a', 'pcm_s16be', '-ac', '2', '-maxrate:v', '8000k'] : []),
        '-aspect',
        project.settings.aspect,
        base,
      ],
      ctx,
    );
    if (!layout.length) {
      pages.push(base);
      continue;
    }
    const highlight = join(work, `${stem}-highlight.png`);
    const select = join(work, `${stem}-select.png`);
    const masks = yield* menuIo(() => buttonMasks(layout, height));
    const output = join(work, `${stem}-buttons.mpg`);
    if (standardBuild) {
      yield* menuIo(() => muxButtons(base, output, layout, masks, ctx.signal));
      pages.push(output);
      continue;
    }
    yield* menuIo(() => writeFile(highlight, masks.focus));
    yield* menuIo(() => writeFile(select, masks.select));
    const descriptor = join(work, `${stem}.xml`);
    yield* menuIo(() => writeFile(descriptor, spumuxMenuXml(layout, highlight, select)));
    yield* runTool('spumux', ['-m', 'dvd', descriptor], { ...ctx, input: base, output });
    pages.push(output);
  }
  return { pages, firstPlay, transitions };
});

export const subtitleFont = Effect.fn('MenuRendererService.subtitleFont')(function* () {
  const font = yield* Effect.promise(findSubtitleFont);
  if (font) return font;
  return yield* invalid('Install Liberation Sans or set NVC_SPUMUX_FONT to a TrueType font.');
});

export class MenuRendererService extends Context.Service<
  MenuRendererService,
  {
    readonly render: typeof renderMenuPages;
    readonly subtitleFont: typeof subtitleFont;
  }
>()('DiscComposer/MenuRendererService') {
  static readonly live = Layer.succeed(this, { render: renderMenuPages, subtitleFont });
}
