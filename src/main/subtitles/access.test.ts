import { describe, expect, it } from 'vitest';
import { Schema } from 'effect';
import { Request, type Job } from '$lib/subtitles/contracts';
import { StudioAccess } from './access';

describe('Subtitle Studio file grants', () => {
  it('distinguishes an input from a save location, including failed jobs', () => {
    const files = new Set<string>();
    const access = new StudioAccess(files);
    const input = access.pick('file', '/sample.srt');
    const outputPath = access.pick('save', '/saved.vtt');
    const request = { kind: 'convert', format: 'vtt', input, outputPath } as const;
    expect(() => access.request(request, '')).not.toThrow();
    expect(() => access.request({ ...request, outputPath: input }, '')).toThrow('Choose an output file');
    expect(() => access.request({ ...request, input: outputPath }, '')).toThrow('Choose this file');
    const job: Job = { id: 'test', kind: 'convert', status: 'failed', input, output: outputPath,
      progress: 0, phase: '', createdAt: '', attempt: 1, resumable: false };
    access.job(job);
    expect(files.has(outputPath)).toBe(false);
    access.job({ ...job, status: 'completed', result: { kind: 'convert', durationMs: 200, sourceFormat: 'srt',
      artifact: { source: input, path: outputPath, format: 'vtt' } } });
    expect(files.has(outputPath)).toBe(true);
    expect(Schema.is(Request)({ ...request, conflict: 'overwrite' })).toBe(false);
  });

  it('checks every track, reference video and folder, even when a default directory was saved', () => {
    const access = new StudioAccess(new Set(['/movie.mkv', '/chosen.srt']));
    const track = { path: '/chosen.srt', forced: false, default: false };
    expect(() => access.request({ kind: 'embed', input: '/movie.mkv', subtitles: [track,
      { ...track, path: '/other.srt' }] }, '')).toThrow('Choose this file');
    expect(() => access.request({ kind: 'sync', input: track.path, video: '/other.mkv',
      adjustment: { mode: 'manual', offsetMs: 0, speedFactor: 1 } }, '')).toThrow('Choose this file');
    const batch = { kind: 'extract_batch', input: '/private', outputDir: '/exports', format: 'srt',
      recursive: false, maxConcurrent: 1, languages: [], codecs: [], forcedOnly: false } as const;
    expect(() => access.request(batch, '/private')).toThrow('Choose a folder');
    access.pick('directory', '/private');
    expect(() => access.request(batch, '')).toThrow('Choose a folder');
    expect(() => access.request(batch, '/exports')).not.toThrow();
    expect(() => access.pick('file', '/document.txt')).toThrow('supported file type');
  });
});
