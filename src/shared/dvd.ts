import {
  compileFilmTimeline,
  NTSC_OUTPUT_FRAME_RATE,
  PAL_OUTPUT_FRAME_RATE,
  projectChapter,
} from './services/filmTimeline';
import type { OutputFrameRate, CompiledFilmTimeline } from './types/filmComposition.types';
import type { WorkspaceFilm, WorkspaceMediaAsset } from './types/workspaceComposition.types';
import type { DiscSettings, Project } from './project';
import type { MenuButtonAction, MenuConfig } from './types/menu.types';

export const dvdRate = (format: DiscSettings['format']): OutputFrameRate =>
  format === 'NTSC' ? NTSC_OUTPUT_FRAME_RATE : PAL_OUTPUT_FRAME_RATE;

function roundedRatio(value: number, numerator: number, denominator: number): number {
  const divisor = BigInt(denominator);
  return Number((BigInt(value) * BigInt(numerator) + divisor / 2n) / divisor);
}

export const frameAt = (timeUs: number, rate: OutputFrameRate): number =>
  roundedRatio(timeUs, rate.numerator, rate.denominator * 1_000_000);
export const timeAt = (frame: number, rate: OutputFrameRate): number =>
  roundedRatio(frame, rate.denominator * 1_000_000, rate.numerator);

export const seconds = (us: number): string => (us / 1_000_000).toFixed(6);
export function dvdTimestamp(us: number): string {
  const ms = Math.round(us / 1000);
  return `${String(Math.floor(ms / 3_600_000)).padStart(2, '0')}:${String(Math.floor(ms / 60_000) % 60).padStart(2, '0')}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
}

export interface DvdChapter {
  id: string;
  label: string;
  frame: number;
  timeUs: number;
}

export function chapterSchedule(
  film: WorkspaceFilm,
  timeline: CompiledFilmTimeline,
  rate: OutputFrameRate,
): DvdChapter[] {
  const lastFrame = frameAt(timeline.authoredDurationUs, rate) - 1;
  const chapters: DvdChapter[] = film.chapters
    .flatMap((chapter) => {
      const projection = projectChapter(timeline, chapter);
      if (projection.status !== 'active') return [];
      const frame = Math.min(lastFrame, frameAt(projection.filmTimeUs, rate));
      return [{ id: chapter.id, label: chapter.label, frame, timeUs: timeAt(frame, rate) }];
    })
    .sort((left, right) => left.frame - right.frame);
  if (lastFrame < 0) throw new Error('Film has no complete DVD frame.');
  if (chapters[0]?.frame !== 0) {
    chapters.unshift({
      id: 'start',
      label: film.startChapterLabelOverride ?? 'Start',
      frame: 0,
      timeUs: 0,
    });
  }
  if (chapters.length > 99) throw new Error(`Film "${film.name}" has more than 99 authored chapters.`);
  // The FFmpeg DVD muxer requires at least 36,000 MPEG clock ticks between VOBU starts.
  const minimum = Math.ceil((2 * rate.numerator) / (5 * rate.denominator));
  let before: DvdChapter | undefined;
  for (const after of chapters) {
    if (before && after.frame - before.frame < minimum) {
      throw new Error(
        `Film "${film.name}": chapter "${before.label}" at ${dvdTimestamp(before.timeUs)} is too close to "${after.label}" at ${dvdTimestamp(after.timeUs)}. Minimum chapter spacing is ${((minimum * rate.denominator) / rate.numerator).toFixed(4)} s (${minimum} frames).`,
      );
    }
    before = after;
  }
  return chapters;
}

export function keyframeSchedule(
  chapters: readonly DvdChapter[],
  editFrames: readonly number[],
  gop: number,
): number[] {
  const chapterFrames = chapters.map((chapter) => chapter.frame).filter((frame) => frame > 0);
  const candidates = new Set([
    ...editFrames,
    ...chapterFrames,
    ...chapterFrames.map((frame) => frame - gop),
  ]);
  return [...candidates]
    .filter((frame) => {
      if (frame <= 0) return false;
      const next = chapterFrames.find((chapter) => chapter >= frame);
      return next === undefined || next === frame || next - frame >= gop;
    })
    .sort((left, right) => left - right);
}

export interface FilmEncode {
  timeline: CompiledFilmTimeline;
  chapters: DvdChapter[];
  inputs: string[];
  graph: string;
  frameCount: number;
  keyframes: number[];
}

export function compileFilmEncode(
  film: WorkspaceFilm,
  assets: readonly WorkspaceMediaAsset[],
  settings: DiscSettings,
): FilmEncode {
  const rate = dvdRate(settings.format);
  const timeline = compileFilmTimeline(film, assets, rate);
  const chapters = chapterSchedule(film, timeline, rate);
  const inputs: string[] = [];
  const filters: string[] = [];
  const branches = new Map<string, string[]>();
  const sourceStarts = new Map<string, number>();
  const edits: number[] = [];
  const height = settings.format === 'NTSC' ? 480 : 576;
  const sar =
    height === 480
      ? settings.aspect === '16:9'
        ? '32/27'
        : '8/9'
      : settings.aspect === '16:9'
        ? '64/45'
        : '16/15';
  let previous: { id: string; end: number; index: number } | undefined;
  const branch = (
    input: number,
    stream: number,
    prefix: 'v' | 'a',
    start: number,
    index: number,
  ): string => {
    if (!Number.isSafeInteger(stream) || stream < 0) throw new Error('Invalid source stream index');
    const key = `${prefix}:${input}:${stream}`;
    const label = `[${prefix}src${index}]`;
    branches.set(key, [...(branches.get(key) ?? []), label]);
    sourceStarts.set(key, start);
    return label;
  };
  for (const [index, span] of timeline.spans.entries()) {
    const asset = assets.find((asset) => asset.id === span.mediaAssetId);
    const clip = film.clips.find((clip) => clip.id === span.clipId);
    const video = asset?.videoTracks[0];
    if (!asset || !clip || !video)
      throw new Error(`Film "${film.name}" has an unavailable video track.`);
    if (asset.availability !== 'available')
      throw new Error(`Relink "${asset.displayName}" before authoring.`);
    const input =
      previous?.id === asset.id && span.sourceStartUs >= previous.end
        ? previous.index
        : inputs.push(asset.linkedPath) - 1;
    previous = { id: asset.id, end: span.sourceEndUs, index: input };
    const startFrame = frameAt(span.filmStartUs, rate);
    const endFrame = frameAt(span.filmEndUs, rate);
    const frames = endFrame - startFrame;
    if (frames <= 0) throw new Error('A retained span quantized to zero output frames.');
    const samples =
      roundedRatio(endFrame, rate.denominator * 48_000, rate.numerator) -
      roundedRatio(startFrame, rate.denominator * 48_000, rate.numerator);
    const start = seconds(span.sourceStartUs);
    const end = seconds(span.sourceEndUs);
    edits.push(startFrame);
    const v = branch(input, video.index, 'v', asset.containerStartUs, index);
    const scale = `scale=w='max(2,trunc(min(720,${height}*dar/(${sar}))/2)*2)':h='max(2,trunc(min(${height},720*(${sar})/dar)/2)*2)'`;
    filters.push(
      `${v}trim=start=${start}:end=${end},setpts=PTS-STARTPTS,${scale},pad=720:${height}:(ow-iw)/2:(oh-ih)/2,setsar=${sar},fps=${rate.numerator}/${rate.denominator},tpad=stop_mode=clone:stop=1,trim=end_frame=${frames},setpts=PTS-STARTPTS,format=yuv420p[v${index}]`,
    );
    const audio = clip.selectedAudioStreamIndex;
    if (audio !== null && !asset.audioStreams.some((track) => track.index === audio))
      throw new Error('Selected audio track is unavailable.');
    const a =
      audio === null
        ? 'anullsrc=r=48000:cl=stereo'
        : `${branch(input, audio, 'a', asset.containerStartUs, index)}atrim=start=${start}:end=${end},asetpts=PTS-STARTPTS,aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad`;
    filters.push(`${a},atrim=end_sample=${samples},asetpts=N/SR/TB[a${index}]`);
  }
  const sources = [...branches].map(([key, labels]) => {
    const [prefix, input, stream] = key.split(':');
    const split =
      labels.length > 1
        ? `${prefix === 'a' ? 'asplit' : 'split'}=${labels.length}`
        : prefix === 'a'
          ? 'anull'
          : 'null';
    return `[${input}:${stream}]${prefix === 'a' ? 'asetpts' : 'setpts'}=PTS-(${seconds(sourceStarts.get(key) ?? 0)})/TB,${split}${labels.join('')}`;
  });
  filters.push(
    `${timeline.spans.map((_, index) => `[v${index}][a${index}]`).join('')}concat=n=${timeline.spans.length}:v=1:a=1[vout][aout]`,
  );
  return {
    timeline,
    chapters,
    inputs,
    graph: [...sources, ...filters].join(';'),
    frameCount: frameAt(timeline.authoredDurationUs, rate),
    keyframes: keyframeSchedule(chapters, edits, height === 480 ? 18 : 15),
  };
}

export const dvdAudioCodec = { AC3: 'ac3', MP2: 'mp2', PCM: 'pcm_s16be' } as const;

const audioBitrate = (settings: DiscSettings): number =>
  settings.audio === 'PCM' ? 1_536_000 : settings.audioKbps * 1000;

export function filmEncodeArgs(
  plan: FilmEncode,
  settings: DiscSettings,
  output: string,
  bitrate: number,
  pass?: { number: 1 | 2; log: string },
): string[] {
  const rate = dvdRate(settings.format);
  return [
    '-filter_complex_threads',
    '2',
    '-copyts',
    ...plan.inputs.flatMap((path) => ['-protocol_whitelist', 'file', '-i', path]),
    '-filter_complex',
    // Ten milliseconds of stereo LPCM fit in a DVD sector without overflowing
    // the audio buffer. Keep the concat timeline intact up to the last sample.
    settings.audio === 'PCM' ? plan.graph + ';[aout]asetnsamples=n=480:p=0[pcm]' : plan.graph,
    '-map',
    '[vout]',
    '-map',
    settings.audio === 'PCM' ? '[pcm]' : '[aout]',
    '-target',
    settings.format === 'NTSC' ? 'ntsc-dvd' : 'pal-dvd',
    '-c:a',
    dvdAudioCodec[settings.audio],
    '-b:v',
    String(bitrate),
    '-maxrate:v',
    String(Math.min(9_000_000, 9_600_000 - audioBitrate(settings))),
    ...(settings.audio === 'PCM' ? [] : ['-b:a', `${settings.audioKbps}k`]),
    '-aspect',
    settings.aspect,
    '-sc_threshold',
    '1000000000',
    ...(!plan.keyframes.length
      ? []
      : [
          '-force_key_frames',
          plan.keyframes
            .map((frame) => ((frame * rate.denominator) / rate.numerator).toFixed(9))
            .join(','),
        ]),
    ...(pass ? ['-pass', String(pass.number), '-passlogfile', pass.log] : []),
    ...(pass?.number === 1 ? ['-f', 'null'] : []),
    output,
  ];
}

export const xml = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&apos;',
      })[char] ?? char,
  );

export interface AuthoredTitle {
  id: string;
  file: string;
  chapters: readonly DvdChapter[];
  audioLanguage: string | null;
  subtitles: readonly { language: string; isDefault: boolean }[];
}

export interface MenuVobs {
  pages: readonly string[];
  firstPlay?: string;
  transitions: ReadonlyMap<string, string>;
}

export function languageCode(raw: string | null): string | null {
  const value = raw?.trim().toLowerCase() ?? '';
  const codes: Record<string, string> = {
    eng: 'en',
    spa: 'es',
    fra: 'fr',
    fre: 'fr',
    deu: 'de',
    ger: 'de',
    ita: 'it',
    por: 'pt',
    rus: 'ru',
    jpn: 'ja',
    zho: 'zh',
    chi: 'zh',
    kor: 'ko',
    ara: 'ar',
    hin: 'hi',
  };
  return /^[a-z]{2}$/.test(value) ? value : (codes[value] ?? null);
}

export function authorXml(
  settings: DiscSettings,
  titles: readonly AuthoredTitle[],
  menu: MenuConfig,
  vobs?: MenuVobs,
): string {
  const format = settings.format.toLowerCase();
  const video = `<video format="${format}" aspect="${settings.aspect}"/>`;
  const groups: [AuthoredTitle, ...AuthoredTitle[]][] = [];
  const signature = (title: AuthoredTitle): string =>
    JSON.stringify([
      languageCode(title.audioLanguage),
      title.subtitles.map((track) => languageCode(track.language)),
    ]);
  for (const title of titles) {
    const last = groups.at(-1);
    if (last && last.length < 99 && signature(last[0]) === signature(title)) last.push(title);
    else groups.push([title]);
  }
  if (!titles.length || groups.length > 99)
    throw new Error('Disc requires between 1 and 99 title sets.');
  const pageNumber = (id: string): number => {
    const index = menu.pages.findIndex((page) => page.id === id);
    if (index < 0) throw new Error(`Menu page "${id}" is unavailable.`);
    return index + 1;
  };
  const main = menu.enabled ? pageNumber(menu.mainPageId) : 0;
  const command = (action: MenuButtonAction): string => {
    switch (action.type) {
      case 'play_all':
        return 'g0 = 1; jump title 1;';
      case 'back':
        return `jump menu ${main};`;
      case 'navigate_page':
        return `jump menu ${pageNumber(action.pageId)};`;
      case 'unassigned_film':
        throw new Error(action.reason);
      default: {
        const index = titles.findIndex((title) => title.id === action.filmId);
        const title = titles[index];
        if (!title) throw new Error('A menu button targets a missing film.');
        if (action.type === 'play_film') return `g0 = 0; jump title ${index + 1};`;
        const chapter =
          action.chapterId === 'start'
            ? 0
            : title.chapters.findIndex((chapter) => chapter.id === action.chapterId);
        if (chapter < 0) throw new Error('A menu button targets a parked or missing chapter.');
        return `g0 = 0; jump title ${index + 1} chapter ${chapter + 1};`;
      }
    }
  };
  const extras: string[] = [];
  if (vobs?.firstPlay)
    extras.push(`<pgc><vob file="${xml(vobs.firstPlay)}"/><post>jump menu ${main};</post></pgc>`);
  const pages = menu.enabled
    ? menu.pages.map((page, pageIndex) => {
        const file = vobs?.pages[pageIndex];
        if (!file) throw new Error(`Menu page "${page.name}" has no rendered VOB.`);
        const defaultButton = page.buttons.findIndex(
          (button) => button.id === page.defaultFocusButtonId,
        );
        const buttons = page.buttons.map((button, index) => {
          let action = command(button.action);
          const transition = vobs?.transitions.get(button.id);
          if (transition) {
            extras.push(`<pgc><vob file="${xml(transition)}"/><post>${xml(action)}</post></pgc>`);
            action = `jump menu ${menu.pages.length + extras.length};`;
          }
          return `<button name="button${index + 1}">${xml(action)}</button>`;
        });
        return `<pgc${pageIndex + 1 === main ? ' entry="title"' : ''}>${defaultButton < 0 ? '' : `<pre>button = ${(defaultButton + 1) * 1024};</pre>`}<vob file="${xml(file)}"${page.loopPlayback ? '' : ' pause="inf"'}/>${buttons.join('')}${page.loopPlayback ? '<post>jump cell 1;</post>' : ''}</pgc>`;
      })
    : [];
  const routerBase = pages.length + extras.length + 1;
  const routers = titles.map((_, index) => {
    const nextTitle = index + 1 < titles.length ? `jump title ${index + 2};` : null;
    const finish = main ? `g0 = 0; jump menu ${main};` : 'exit;';
    let route = finish;
    if (nextTitle) route = main ? `if (g0 eq 1) { ${nextTitle} } ${finish}` : nextTitle;
    return `<pgc><pre>${route}</pre></pgc>`;
  });
  if (routerBase + routers.length - 1 > 99)
    throw new Error('Menu pages, transitions, and title routers exceed the 99-program limit.');
  const first = main
    ? `g0 = 0; jump menu ${vobs?.firstPlay ? pages.length + 1 : main};`
    : 'jump title 1;';
  const declarations = (tag: string, language: string | null): string => {
    const code = languageCode(language);
    return `<${tag}${code ? ` lang="${code}"` : ''}/>`;
  };
  let order = 0;
  const titleSets = groups.map(
    (group) =>
      `<titleset><titles>${video}${declarations('audio', group[0].audioLanguage)}${group[0].subtitles.map((track) => declarations('subpicture', track.language)).join('')}${group
        .map((title) => {
          const defaultIndex = title.subtitles.findIndex((track) => track.isDefault);
          const chapterList = title.chapters.map((chapter) => dvdTimestamp(chapter.timeUs)).join(',');
          return `<pgc>${title.subtitles.length ? `<pre>subtitle = ${defaultIndex < 0 ? 0 : 64 + defaultIndex};</pre>` : ''}<vob file="${xml(title.file)}" chapters="${chapterList}"/><post>call vmgm menu ${routerBase + order++};</post></pgc>`;
        })
        .join('\n')}</titles></titleset>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<dvdauthor jumppad="yes"><vmgm><fpc>${first}</fpc><menus>${video}${[...pages, ...extras, ...routers].join('\n')}</menus></vmgm>\n${titleSets.join('\n')}\n</dvdauthor>\n`;
}

export function dvdPreflight(project: Project, availableBytes?: number) {
  const films = [...project.composition.films].sort((a, b) => a.discOrder - b.discOrder);
  if (!films.length) throw new Error('Add a film before authoring.');
  if (films.length > 99) throw new Error('A DVD supports up to 99 films.');
  const plans = films.map((film) => ({
    film,
    plan: compileFilmEncode(film, project.composition.mediaAssets, project.settings),
  }));
  const duration = plans.reduce(
    (total, { plan }) => total + plan.timeline.authoredDurationUs / 1_000_000,
    0,
  );
  const capacity = project.settings.capacity === 'DVD-5' ? 4_700_000_000 : 8_540_000_000;
  const discBytes = Math.min(availableBytes ?? capacity, capacity);
  if (!Number.isSafeInteger(discBytes) || discBytes <= 0)
    throw new Error('Check the DVD capacity or insert another blank disc.');
  const menuTime = project.menu.enabled
    ? project.menu.pages.reduce(
        (total, page) =>
          total +
          page.durationUs +
          page.buttons.reduce(
            (sum, button) =>
              sum +
              (button.transition ? button.transition.sourceOutUs - button.transition.sourceInUs : 0),
            0,
          ),
        project.menu.firstPlay
          ? project.menu.firstPlay.sourceOutUs - project.menu.firstPlay.sourceInUs
          : 0,
      ) / 1_000_000
    : 0;
  const audioBits = audioBitrate(project.settings);
  const menuBytes = (menuTime * 8_192_000) / 8;
  if (menuBytes > 1_000_000_000) throw new Error('Shorten the menu videos or transitions to fit the DVD menu limit.');
  if (
    !Number.isSafeInteger(project.settings.videoKbps) ||
    project.settings.videoKbps < 1000 ||
    project.settings.videoKbps > 9000 ||
    (project.settings.audio !== 'PCM' &&
      ![128, 160, 192, 224, 256, 320, 384].includes(project.settings.audioKbps))
  ) {
    throw new Error('Choose a DVD-compatible video and audio bitrate.');
  }
  const bestBitrate = Math.min(
    9_000_000,
    9_600_000 - audioBits,
    Math.floor(((discBytes * 0.94 - menuBytes) * 8) / duration - audioBits),
  );
  const recommendedKbps = Math.floor(bestBitrate / 1000);
  const bitrate = Math.min(project.settings.videoKbps * 1000, availableBytes === undefined ? bestBitrate : recommendedKbps * 1000);
  if (bitrate < 1_000_000)
    throw new Error('The films are too long for this DVD. Trim the films, split the project across discs or use a larger blank DVD.');
  // Estimate the streams planned above. The author checks the actual muxed size before publication.
  const estimatedBytes = Math.ceil(menuBytes + duration * (bitrate + audioBits) / 8);
  return { plans, bitrate, duration, discBytes, estimatedBytes, recommendedKbps };
}

export const dvdCapacity = (bytes: number): DiscSettings['capacity'] =>
  bytes > 4_800_000_000 ? 'DVD-9' : 'DVD-5';

// Prepare a temporary ISO plan. Keep the workspace's manual export preferences intact.
export function projectDvd(project: Project, bytes: number) {
  const settings: DiscSettings = {
    ...project.settings,
    capacity: dvdCapacity(bytes),
    output: 'iso',
    videoKbps: 9000,
  };
  const plan = dvdPreflight({ ...project, settings }, bytes);
  settings.videoKbps = plan.recommendedKbps;
  return { project: { ...project, settings }, plan };
}

export const dvdauthorArgs = (out: string, source: string): string[] => ['-o', out, '-x', source];
