import { frameAt, seconds } from './dvd';
import { compileFilmTimeline, projectChapter } from './services/filmTimeline';
import type { WorkspaceFilm, WorkspaceMediaAsset } from './types/workspaceComposition.types';
import type { OutputFrameRate } from './types/filmComposition.types';

export interface VideoSource {
  path: string;
  video: number;
  audio: number[];
  width: number;
  height: number;
  rate: OutputFrameRate;
}

export interface VideoChapter { timeUs: number; label: string }

export function compileVideo(
  films: readonly WorkspaceFilm[], assets: readonly WorkspaceMediaAsset[], sources: ReadonlyMap<string, VideoSource>,
) {
  const inputs: { path: string; start: string; duration: string }[] = [];
  const chapters: VideoChapter[] = [];
  const filters: string[] = [];
  let durationUs = 0;
  let width = 0;
  let height = 0;
  let rate: OutputFrameRate = { numerator: 0, denominator: 1 };
  for (const film of films) {
    for (const clip of film.clips) {
      const source = sources.get(clip.mediaAssetId);
      if (!source) throw new Error(`Relink the originals in “${film.name}” before exporting.`);
      if (source.width * source.height > width * height) ({ width, height } = source);
      if (source.rate.numerator / source.rate.denominator > rate.numerator / rate.denominator)
        rate = source.rate;
    }
  }
  if (!width) throw new Error('Add a film before exporting.');
  const fps = rate.numerator + '/' + rate.denominator;
  const scale = `scale=w='max(2,round(min(${width},${height}*dar)/2)*2)':h='max(2,round(min(${height},${width}/dar)/2)*2)'`;
  const timelines = films.map((film) => {
    const timeline = compileFilmTimeline(film, assets, rate);
    const offset = durationUs;
    durationUs += timeline.authoredDurationUs;
    if (!Number.isSafeInteger(durationUs)) throw new Error('This composition is too long to export.');
    const markers = film.chapters.flatMap((chapter) => {
      const anchor = projectChapter(timeline, chapter);
      return anchor.status === 'active' ? [{ label: chapter.label, timeUs: offset + anchor.filmTimeUs }] : [];
    }).sort((a, b) => a.timeUs - b.timeUs);
    if (markers[0]?.timeUs !== offset)
      markers.unshift({ label: film.startChapterLabelOverride ?? '', timeUs: offset });
    for (const marker of markers) {
      const label = marker.label.trim() || (marker.timeUs === offset ? 'Start' : 'Chapter');
      const title = films.length === 1 ? label : marker.timeUs === offset && label === 'Start'
        ? film.name : film.name + ' — ' + label;
      chapters.push({ timeUs: marker.timeUs, label: title.replace(/[\x00-\x1f]/g, ' ').trim() || 'Chapter' });
    }
    for (const span of timeline.spans) {
      const source = sources.get(span.mediaAssetId)!;
      const audio = film.clips.find((clip) => clip.id === span.clipId)!.selectedAudioStreamIndex;
      if (!Number.isSafeInteger(source.video) || source.video < 0 ||
          (audio !== null && !source.audio.includes(audio)))
        throw new Error(`Check the selected video and audio tracks in “${film.name}”.`);
      // Seek independently, including when a later clip reuses earlier footage.
      // Round boundaries cumulatively so hundreds of edits cannot accumulate drift.
      const i = inputs.length;
      const start = offset + span.filmStartUs;
      const end = offset + span.filmEndUs;
      const frames = frameAt(end, rate) - frameAt(start, rate);
      const samples = Math.round(end * 0.048) - Math.round(start * 0.048);
      inputs.push({ path: source.path, start: seconds(span.sourceStartUs), duration: seconds(end - start) });
      // Keep a late first picture aligned with sound. Hold the final frame
      // through any audio tail, bounded by this edit's exact frame count.
      filters.push(
        `[${i}:${source.video}]fps=${fps}:start_time=0,tpad=stop_mode=clone:stop=-1,trim=end_frame=${frames},` +
        `${scale},pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,format=yuv420p[v${i}]`,
      );
      const sound = audio === null ? 'anullsrc=r=48000:cl=stereo'
        : `[${i}:${audio}]aresample=48000:async=1:first_pts=0,aformat=channel_layouts=stereo,apad`;
      filters.push(`${sound},atrim=end_sample=${samples},asetpts=N/SR/TB[a${i}]`);
    }
    const anchor = film.posterAnchor;
    const poster = anchor && timeline.spans.find((span) => span.clipId === anchor.clipId &&
      anchor.sourceTimeUs >= span.sourceStartUs && anchor.sourceTimeUs < span.sourceEndUs);
    const posterUs = poster ? poster.filmStartUs + anchor.sourceTimeUs - poster.sourceStartUs : film.thumbnailTimeUs ?? 0;
    return { film, timeline, offset, posterUs };
  });
  // Join the picture and sound separately. Combined concat pads short audio
  // at every edit and can progressively move it out of sync.
  filters.push(
    inputs.map((_, i) => `[v${i}]`).join('') + `concat=n=${inputs.length}:v=1:a=0,setpts=N/(${fps}*TB)[picture]`,
    inputs.map((_, i) => `[a${i}]`).join('') + `concat=n=${inputs.length}:v=0:a=1,asetpts=N/SR/TB[sound]`,
  );
  return { width, height, fps, rate, frames: frameAt(durationUs, rate), durationUs, inputs, graph: filters.join(';'), chapters, timelines };
}

export type VideoPlan = ReturnType<typeof compileVideo>;

export function chapterMetadata({ chapters, durationUs }: VideoPlan): string {
  const lines = [';FFMETADATA1'];
  for (const [index, chapter] of chapters.entries()) {
    const end = chapters[index + 1]?.timeUs ?? durationUs;
    if (Math.round(chapter.timeUs / 1000) >= Math.round(end / 1000))
      throw new Error('MP4 chapter markers must be at least one millisecond apart.');
    const title = chapter.label.replace(/[\\=;#]/g, '\\$&');
    lines.push('[CHAPTER]', 'TIMEBASE=1/1000000', 'START=' + chapter.timeUs, 'END=' + end, 'title=' + title);
  }
  return lines.join('\n') + '\n';
}
