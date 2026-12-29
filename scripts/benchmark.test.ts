import { afterAll, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect, type Layer } from 'effect';
import { buttonMasks } from '../src/main/buttonMasks';
import { AuthoringLive } from '../src/main/runtime';
import { runTool } from '../src/main/tools';
import { buildDisc } from '../src/main/author';
import { probeMedia } from '../src/main/media';
import { addOriginal, createProject } from '$lib/project';
import { createButtonElement, createPage, documentFromConfig, documentToConfig } from '$lib/services/menuExperienceDocument';
import { parseCaptions, renderCaptions, previewCaptions } from '$lib/subtitleStudio';
import { microseconds } from '$lib/types/filmComposition.types';
import type { Clip, Film, FilmChapter, MediaAsset, RetainedSegment, SubtitleAsset } from '$lib/types/filmComposition.types';
import { NTSC_OUTPUT_FRAME_RATE, chapterId, clipId, compileFilmTimeline, filmId, mediaAssetId, projectChapter,
  projectFilmToSource, segmentId } from '$lib/services/filmTimeline';

const results: Record<string, { medianMs: number; samples: number[]; digest: string }> = {};
const root = await mkdtemp(join(tmpdir(), 'workshop-benchmark-'));
const run = <A, E>(program: Effect.Effect<A, E, Layer.Success<typeof AuthoringLive>>) =>
  Effect.runPromise(Effect.provide(program, AuthoringLive));

async function measure<T>(name: string, work: (i: number) => T | Promise<T>, count = 9, warm = 3) {
  const samples: number[] = [];
  let digest = '';
  for (let i = 0; i < warm + count; i++) {
    const start = performance.now();
    const value = await work(i);
    const elapsed = performance.now() - start;
    const hash = createHash('sha256').update(JSON.stringify(value)).digest('hex');
    if (digest) expect(hash).toBe(digest);
    digest = hash;
    if (i >= warm) samples.push(elapsed);
  }
  const medianMs = [...samples].sort((a,b) => a-b)[Math.floor(count/2)]!;
  results[name] = { medianMs, samples, digest };
  console.log(name, medianMs.toFixed(3), 'ms', digest.slice(0,12));
}

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
  const record = { platform: process.platform, arch: process.arch, runtime: process.version, results };
  const output = process.env.WORKSHOP_BENCH_OUT;
  if (output) await writeFile(output, JSON.stringify(record, null, 2) + '\n', { flag: 'wx' });
  const baseline = process.env.WORKSHOP_BENCH_BASE;
  if (!baseline) return;
  const previous = JSON.parse(await readFile(baseline, 'utf8')) as typeof record;
  expect([previous.platform, previous.arch, previous.runtime]).toEqual([record.platform, record.arch, record.runtime]);
  expect(Object.keys(results).sort()).toEqual(Object.keys(previous.results).sort());
  for (const [key, before] of Object.entries(previous.results)) {
    const now = results[key]!;
    expect(now.digest, key + ' output changed').toBe(before.digest);
    expect(now.medianMs, key + ' slowed down').toBeLessThanOrEqual(before.medianMs * 1.35 + 0.15);
  }
});

const fixture = (height: number) =>
  Array.from({ length: 36 }, (_, i) => ({
    id: String(i),
    name: 'button' + i,
    navigation: undefined,
    x0: 120 * (i % 6),
    x1: 120 * (i % 6) + 114,
    y0: (Math.floor(i / 6) * height) / 6,
    y1: ((Math.floor(i / 6) + 1) * height) / 6 - 4,
    focus: i % 2 ? '#ffaaff' : '#ff8800',
    select: i % 2 ? '#112233' : '#008800',
    shape: (['circle', 'rounded', 'rectangle'] as const)[i % 3]!,
    radius: i === 1 ? 120 : 15,
  }));


const us = microseconds;

function segment(id: string, start: number, end: number): RetainedSegment {
	return { id: segmentId(id), sourceStartUs: us(start), sourceEndUs: us(end) };
}

function clip(
	id: string,
	assetId: string,
	segments: readonly RetainedSegment[]
): Clip {
	return {
		id: clipId(id),
		mediaAssetId: mediaAssetId(assetId),
		selectedAudioStreamIndex: 0,
		segments
	};
}


function asset(
	id: string,
	duration: number,
	subtitleAssets: readonly SubtitleAsset[] = []
): MediaAsset {
	return {
		id: mediaAssetId(id),
		linkedPath: `/${id}.mov`,
		fingerprint: `fingerprint-${id}`,
		sourceDurationUs: us(duration),
		containerStartUs: us(0),
		availability: 'available',
		subtitleAssets
	};
}

function chapter(id: string, clipName: string, sourceTime: number): FilmChapter {
	return {
		id: chapterId(id),
		label: id,
		kind: 'manual',
		anchor: { clipId: clipId(clipName), sourceTimeUs: us(sourceTime) }
	};
}

function film(overrides: Partial<Film> = {}): Film {
	return {
		id: filmId('film-1'),
		name: 'Family film',
		discOrder: 0,
		clips: [clip('clip-a', 'asset-a', [segment('segment-a', 0, 10_000_000)])],
		chapters: [],
		subtitleStreams: [],
		posterAnchor: null,
		startChapterLabelOverride: null,
		...overrides
	};
}


it('measures editing and rendering with stable output', async () => {
const spans=Array.from({length:256},(_,i)=>segment('s'+i,i*1000000,i*1000000+500000));
const cuts=Array.from({length:90},(_,i)=>chapter('c'+i,'clip-a',i*2000000+730000));
const timeline=compileFilmTimeline(film({clips:[clip('clip-a','asset-a',spans)],chapters:cuts}),[asset('asset-a',256000000)],NTSC_OUTPUT_FRAME_RATE);
const subs=parseCaptions(Array.from({length:10000},(_,i)=>i+'\n00:01:00,012 --> 00:01:05,618\nLine '+i+' & notes').join('\n\n'));

  await measure('parked-chapters-90', () => cuts.map(c => projectChapter(timeline,c)));
  await measure('seek-10000', () => Array.from({length:10000}, (_,i) => projectFilmToSource(timeline,us((i*34201)%128000000))));
  await measure('subtitle-page', () => previewCaptions(subs,'srt',124,0));
  await measure('subtitle-export-10000', () => renderCaptions(subs,'vtt',124));
  await measure('pal-mask-pair-36', () => buttonMasks(fixture(576), 576));
});

async function synthesize(
  path: string,
  rate = '30000/1001',
  height = 480,
  scene = false,
): Promise<void> {
  await run(runTool('ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=s=720x${height}:r=${rate}:d=4${scene ? ",drawbox=color=blue:t=fill:enable='lt(t,1.3)'" : ''}`,
    '-f',
    'lavfi',
    '-i',
    'sine=sample_rate=48000:duration=4',
    '-c:v',
    'mpeg4',
    '-q:v',
    '3',
    '-threads',
    '2',
    '-c:a',
    'aac',
    '-shortest',
    path,
  ]));
}
const options=new AbortController().signal;const report=()=>{};
it.each(['NTSC','PAL'] as const)('measures %s', async (format) => {
  const source = join(root, format+'-two.mov');
  await synthesize(source);
  const project = addOriginal(createProject(), await run(probeMedia(source)), true);
  project.settings.format=format;
  const filmId=project.composition.films[0]!.id;
  const document = documentFromConfig(project.menu);
  const main = document.pages[0]!;
  const other = createPage({ id: 'second', name: 'Second', kind: 'index' });
  const next = createButtonElement(main, { label: 'Next', action: { type: 'navigate_page', pageId: other.id } });
  const play = createButtonElement(other, { label: 'Play', action: { type: 'play_all' } });
  const back = createButtonElement({ ...other, elements: [play] }, { label: 'Back', action: { type: 'back' } });
  project.menu = documentToConfig({
    ...document, enabled: true, isConfigured: true,
    pages: [
      { ...main, background:{color:'#cccccc',motion:'still',filmId,look:'First edition'}, durationUs: 5_000_000, elements: [next], defaultFocusButtonId: next.id },
      { ...other, durationUs: 5_000_000, elements: [play, back], defaultFocusButtonId: play.id,
        background: {color:'#ffffff', motion: 'zoom_in',filmId,look:'Alpine'} },
    ],
  });

  await measure(format + '-proof', async (i) => {
    const destination = join(root, format + '-pages-' + i);
    await run(buildDisc(project, destination, options, report, true));
    return format;
  }, 3, 0);
  const destination = join(root, format + '-pages-2');
  const frame = async (index: number) => (await run(runTool('ffmpeg', [
    '-v', 'error', '-i', join(destination, 'preview', `menu-${index}.webm`),
    '-an', '-f', 'framemd5', '-',
  ]))).stdout.trim().split('\n').filter(l=>l.startsWith('0,')).map(l=>l.split(',').at(-1)!.trim());
  const first = await frame(0);
  const second = await frame(1);

  for (const frames of [first,second]) expect(frames.length).toBeGreaterThan(90);
  expect(new Set(second).size).toBeGreaterThan(1);
  results[format + '-proof']!.digest = createHash('sha256').update(JSON.stringify([first, second])).digest('hex');
}, 180000);
