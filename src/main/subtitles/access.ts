import { isAbsolute, extname } from 'node:path';
import { open } from 'node:fs/promises';
import { imageExtensions, subtitleExtensions, videoExtensions, type Artifact, type Job, type Picker, type Request } from '$lib/subtitles/contracts';
import { resultArtifacts } from './database';

const files = [...videoExtensions, ...subtitleExtensions, ...imageExtensions];
const outputs = [...subtitleExtensions, 'mkv', 'json'];

// Input, folder and save grants are intentionally distinct. A Save dialog
// cannot authorize reading an existing file, even after a failed job.
export class StudioAccess {
  private directories = new Set<string>();
  private destinations = new Set<string>();
  constructor(private allowed: Set<string>) {}

  pick(kind: Picker['kind'], path: string) {
    if (!isAbsolute(path) || /[\u0000-\u001f]/.test(path)) throw new Error('Choose a local path.');
    if (kind === 'directory') this.directories.add(path);
    else {
      const extensions = kind === 'save' ? outputs : files;
      if (!extensions.includes(extname(path).slice(1).toLowerCase())) throw new Error('Choose a supported file type.');
      (kind === 'save' ? this.destinations : this.allowed).add(path);
    }
    return path;
  }

  output(path: string) {
    if (!this.destinations.has(path)) throw new Error('Choose an output file through Subtitle Studio.');
  }

  folder(path: string, previous: string) {
    if (path && path !== previous && !this.directories.has(path)) throw new Error('Choose a folder through Subtitle Studio.');
  }

  request(request: Request, previous: string) {
    const file = (path: string) => {
      if (!isAbsolute(path) || !this.allowed.has(path)) throw new Error('Choose this file through Media Workshop first.');
    };
    if (request.kind === 'extract_batch') this.folder(request.input, '');
    else file(request.input);
    if (request.kind === 'embed') request.subtitles.forEach(track => file(track.path));
    if (request.kind === 'sync' && request.video) file(request.video);
    if ('outputPath' in request && request.outputPath) this.output(request.outputPath);
    if ('outputDir' in request && request.outputDir) this.folder(request.outputDir, previous);
  }

  artifact(item: Artifact) {
    this.allowed.add(item.path);
    if (item.companion) this.allowed.add(item.companion);
  }

  job(job: Job) {
    if (job.status !== 'completed') return;
    if (job.result?.kind === 'embed') this.allowed.add(job.result.output);
    for (const artifact of resultArtifacts(job)) this.artifact(artifact);
  }
}

export async function readQuickEdit(path: string) {
  if (!/\.(srt|vtt)$/i.test(path)) throw new Error('Quick edit opens SRT or WebVTT files.');
  const file = await open(path, 'r');
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size > 8_388_608) throw new Error('Choose a subtitle file under 8 MiB.');
    const data = Buffer.alloc(info.size + 1);
    const { bytesRead } = await file.read(data);
    if (bytesRead !== info.size) throw new Error('The subtitle file changed. Open it again.');
    return new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, bytesRead));
  } finally {
    await file.close();
  }
}
