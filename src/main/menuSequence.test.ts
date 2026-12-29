import { Effect, Schema } from 'effect';
import { expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addOriginal, createProject, reconcileProject } from '$lib/project';
import { menuTargets } from '$lib/menuTargets';
import { generateChapterPages, chapterStillGeometry } from '$lib/services/menuChapterPageGeneration';
import { composeLook } from '$lib/menuStudio';
import { dvdRate } from '$lib/dvd';
import { compileFilmSafely } from '$lib/services/filmCompositionReadModel';
import {
  createDefaultDocument,
  documentToConfig,
  documentFromConfig,
} from '$lib/services/menuExperienceDocument';
import { anchorShot, directPage, directions, resolveShot } from '$lib/menuSequence';
import { WorkspaceMenuConfigViewSchema } from '$lib/schemas';
import { MenuRendererService } from './menu';
import { probeMedia } from './media';
import { runTool } from './tools';
import { AuthoringLive } from './runtime';

it.each(['NTSC', 'PAL'] as const)(
  'renders a looping %s montage, preserving edit anchors and timing',
  async (format) => {
    const work = await mkdtemp(join(tmpdir(), 'menu-roll-'));
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const path = join(work, 'two-scenes.mkv');
          yield* runTool('ffmpeg', [
            '-nostdin',
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            "color=red:s=320x240:r=25:d=7,drawbox=color=blue:t=fill:enable='gte(t,3.5)'",
            '-c:v',
            'ffv1',
            path,
          ]);
          const project = addOriginal(createProject(), yield* probeMedia(path), true);
          project.settings.format = format;
          project.settings.aspect = format === 'PAL' ? '4:3' : '16:9';
          const film = project.composition.films[0]!;
          const timeline = compileFilmSafely(film, project.composition.mediaAssets, dvdRate(format))!;
          const doc = createDefaultDocument();
          const shots = [anchorShot(timeline, 0)!, anchorShot(timeline, 3_600_000)!];
          const page = directPage(doc.pages[0]!, directions[0], shots);
          page.durationUs = 5_000_000;
          page.background.light = undefined;
          page.background.entrance = undefined;
          doc.pages = [page];
          doc.enabled = true;
          project.menu = Schema.decodeUnknownSync(WorkspaceMenuConfigViewSchema)(documentToConfig(doc));
          expect(documentFromConfig(project.menu).pages[0]?.background.sequence).toEqual(
            page.background.sequence,
          );
          const copy = reconcileProject(project);
          const copyFilm = copy.composition.films[0]!;
          const other = compileFilmSafely(copyFilm, copy.composition.mediaAssets, dvdRate(format))!;
          const anchors = copy.menu.pages[0]!.background.sequence!.shots!;
          expect(anchors.map((a) => resolveShot(other, a))).toEqual([0, 3600000]);
          expect(resolveShot(other, shots[0]!)).toBeUndefined();
          const renderer = yield* MenuRendererService;
          const { pages } = yield* renderer.render(
            project,
            new Map([[film.id, { film, timeline, file: path }]]),
            { work, onLog() {} },
          );
          const raw = join(work, 'proof.rgb');
          yield* runTool('ffmpeg', [
            '-nostdin',
            '-v',
            'error',
            '-i',
            pages[0]!,
            '-an',
            '-vf',
            'fps=10,scale=48:32',
            '-pix_fmt',
            'rgb24',
            '-f',
            'rawvideo',
            raw,
          ]);
          const bytes = yield* Effect.promise(() => readFile(raw));
          const pixel = (frame: number) => [...bytes.subarray(frame * 48 * 32 * 3, frame * 48 * 32 * 3 + 3)];
          expect(bytes.length).toBeGreaterThanOrEqual(49 * 48 * 32 * 3);
          expect(pixel(2)[0]).toBeGreaterThan(200);
          expect(pixel(31)[2]).toBeGreaterThan(200);
          expect(pixel(48)[0]).toBeGreaterThan(130);
        }).pipe(Effect.provide(AuthoringLive)),
      );
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  },
  30000,
);

it.each(['PAL', 'NTSC'] as const)(
  'keeps a rotated, taped %s chapter tile over the treatment through a film burn and loop',
  async (format) => {
    const height = format === 'PAL' ? 576 : 480;
    const work = await mkdtemp(join(tmpdir(), 'chapter-loop-'));
    try {
      await Effect.runPromise(
        Effect.gen(function* () {
          const path = join(work, 'title.mpg');
          yield* runTool('ffmpeg', [
            '-nostdin',
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            "color=red:s=720x576:r=25:d=6,drawbox=color=blue:t=fill:enable='gte(t,2)'",
            '-target',
            format === 'PAL' ? 'pal-dvd' : 'ntsc-dvd',
            path,
          ]);
          const project = addOriginal(createProject(), yield* probeMedia(path), true);
          project.settings.format = format;
          project.settings.aspect = format === 'PAL' ? '16:9' : '4:3';
          const film = project.composition.films[0]!;
          const timeline = compileFilmSafely(film, project.composition.mediaAssets, dvdRate(format))!;
          const targets = menuTargets(project);
          const { state } = generateChapterPages(
            createDefaultDocument(),
            targets.films[0]!,
            targets.chapters,
            () => crypto.randomUUID(),
            1,
          );
          const page = composeLook(
            state.pages.find((p) => p.kind === 'chapter')!,
            'Afterglow',
          );
          page.durationUs = 5000000;
          page.background = {
            ...page.background,
            shade: 0.92,
            entrance: 'burn',
            entranceMs: 900,
            sequence: { chapterMotion: true },
          };
          const tile = page.elements.find((item) => item.slot === 'decor' && item.type === 'image')!;
          if (tile.slot !== 'decor' || tile.type !== 'image') throw new Error('Missing chapter tile');
          tile.frame = 'tape';
          tile.rotation = 20;
          project.menu = documentToConfig({ ...state, enabled: true, pages: [page], mainPageId: page.id });
          const renderer = yield* MenuRendererService;
          const { pages } = yield* renderer.render(
            project,
            new Map([[film.id, { film, timeline, file: path }]]),
            { work, onLog() {} },
          );
          const box = chapterStillGeometry(0);
          const raw = join(work, 'tile.rgb');
          const x = Math.floor(box.x + box.width / 2),
            y = Math.floor(((box.y + box.height / 2) * height) / 480);
          yield* runTool('ffmpeg', [
            '-nostdin',
            '-v',
            'error',
            '-i',
            pages[0]!,
            '-an',
            '-vf',
            `fps=10,crop=10:10:${x}:${y},scale=1:1`,
            '-pix_fmt',
            'rgb24',
            '-f',
            'rawvideo',
            raw,
          ]);
          const pixels = yield* Effect.promise(() => readFile(raw));
          expect(pixels[0]).toBeLessThan(80);
          expect(pixels[3 * 12]).toBeGreaterThan(200);
          expect(pixels[3 * 30 + 2]).toBeGreaterThan(200);
          expect(pixels[3 * 47]).toBeGreaterThan(200);
          // The upper rim and tape rotate around the center in display space.
          const proof = join(work, 'print.rgb');
          yield* runTool('ffmpeg', [
            '-nostdin',
            '-v',
            'error',
            '-i',
            pages[0]!,
            '-ss',
            '1.4',
            '-frames:v',
            '1',
            '-pix_fmt',
            'rgb24',
            '-f',
            'rawvideo',
            proof,
          ]);
          const data = yield* Effect.promise(() => readFile(proof));
          const sar = ((project.settings.aspect === '16:9' ? 16 / 9 : 4 / 3) * height) / 720;
          const angle = (20 * Math.PI) / 180;
          const sample = (u: number, v: number) => {
            const px = x + Math.round(u * Math.cos(angle) - (((v * height) / 480) * Math.sin(angle)) / sar);
            const py = y + Math.round(u * sar * Math.sin(angle) + ((v * height) / 480) * Math.cos(angle));
            const start = (py * 720 + px) * 3;
            return [...data.subarray(start, start + 3)];
          };
          const rim = sample(-56, -53);
          expect(Math.min(...rim)).toBeGreaterThan(175);
          const tape = sample(0, -56);
          expect(tape[0]).toBeGreaterThan(155);
          expect(tape[1]).toBeGreaterThan(125);
          expect(tape[2]).toBeLessThan(180);
          expect(sample(-56, -46)[0]).toBeGreaterThan(190);
          expect(sample(-56, -46)[1]).toBeLessThan(80);
        }).pipe(Effect.provide(AuthoringLive)),
      );
    } finally {
      await rm(work, { recursive: true, force: true });
    }
  },
  30000,
);
