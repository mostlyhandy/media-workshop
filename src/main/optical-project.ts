import { Effect } from 'effect';
import { join } from 'node:path';
import type { BurnMethod } from '$lib/bridge';
import type { BlankDvd } from '$lib/dvd-media';
import type { Project } from '$lib/project';
import { buildDisc, BurnService } from './author';
import { BurnError, io } from './errors';
import { burnImage } from './optical';
import { staging } from './resources';
import { localFile } from './tools';

type Report = (progress: number, line: string) => void;

export const writeDvd = Effect.fn('BurnService.writeDvd')(function* (
  image: string, target: BlankDvd, report: Report, method: BurnMethod = 'auto',
) {
  const drive = yield* BurnService;
  const path = yield* io(() => localFile(image), BurnError);
  if (!/\.iso$/i.test(path)) return yield* new BurnError({ message: 'Choose an authored ISO image.' });
  report(0.8, 'Checking the blank DVD before writing.');
  yield* burnImage(path, target.device, undefined, (line) => report(0.8, line),
    (iso, device, signal, log) => Effect.gen(function* () {
      report(0.9, 'Comparing the written DVD with the image.');
      const status = yield* drive.status();
      const devices = status.match(/\/dev\/disk\d+\b/g);
      if (devices?.length !== 1 || devices[0] !== device)
        return yield* new BurnError({ message: 'The drive changed. Check the disc before using it.' });
      yield* drive.run('verify', signal, log, iso);
    }), method, target,
  );
  report(1, 'DVD written and verified.');
});

export const burnProject = Effect.fn('BurnService.burnProject')(function* (
  root: string, project: Project, target: BlankDvd, report: Report,
) {
  yield* Effect.scoped(Effect.gen(function* () {
    const work = yield* staging(join(root, 'dvd-burn-'), BurnError);
    report(0.01, 'Preparing the project for DVD.');
    const image = yield* buildDisc(project, join(work, 'project.iso'), undefined,
      (progress, line) => report(0.75 * progress, line));
    yield* writeDvd(image, target, report);
  }));
});
