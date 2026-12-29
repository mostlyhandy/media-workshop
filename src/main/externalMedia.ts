import { createHash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { access, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import type { MediaToolsPair } from '$lib/bridge';

type Tool = 'ffmpeg' | 'ffprobe';
type DvdTool = 'dvdauthor' | 'spuunmux';
export type Paths = Pick<MediaToolsPair, Tool | 'dvd'>;
export type PinnedPair = MediaToolsPair & { hashes: Record<Tool, string> & Partial<Record<DvdTool, string>> };
export type Probe = (command: string, args: readonly string[], signal?: AbortSignal) => Promise<{ stdout: string }>;

const changed = 'The selected media tools changed or are unavailable. Choose them again in Advanced media tools.';
const names = ['ffmpeg', 'ffprobe'] as const;

const dvdNames = ['dvdauthor', 'spuunmux'] as const;

function validatePaths<T extends string>(paths: Record<T, string>, tools: readonly [T, T]) {
  if (dirname(paths[tools[0]]) !== dirname(paths[tools[1]]) || tools.some(name =>
    !isAbsolute(paths[name]) || basename(paths[name]) !== name || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(paths[name])))
    throw new Error('Choose ' + tools.join(' and ') + ' from the same installation.');
}

// Hash the binaries at approval and launch. Before each use check both canonical
// paths and their inode and nanosecond change times against that snapshot.
async function stamp(path: string) {
  if (await realpath(path) !== path) throw new Error(changed);
  const info = await stat(path, { bigint: true });
  if (!info.isFile()) throw new Error('Choose executable files.');
  await access(path, constants.X_OK).catch(() => {
    throw new Error(`${basename(path)} cannot run. Choose an installation with two executable files.`);
  });
  return [info.dev, info.ino, info.size, info.ctimeNs, info.mtimeNs].join('/');
}

async function inspect(paths: Paths, signal?: AbortSignal) {
  validatePaths(paths, names);
  const files = [paths.ffmpeg, paths.ffprobe];
  if (paths.dvd) {
    validatePaths(paths.dvd, dvdNames);
    files.push(paths.dvd.dvdauthor, paths.dvd.spuunmux);
  }
  const before = await Promise.all(files.map(stamp));
  const verify = async () => {
    const now = await Promise.all(files.map(stamp));
    if (now.some((value, i) => before[i] !== value)) throw new Error(changed);
  };
  const hash = async (path: string) => {
    const digest = createHash('sha256');
    let first = true;
    for await (const chunk of createReadStream(path, { signal })) {
      // Mach-O 64-bit, universal and universal 64-bit. Reject scripts and wrappers.
      if (first && (chunk.length < 4 || ![0xcffaedfe, 0xcafebabe, 0xcafebabf].includes(chunk.readUInt32BE(0))))
        throw new Error('Choose native macOS executables.');
      first = false;
      digest.update(chunk);
    }
    if (first) throw new Error('The selected executable is empty.');
    return digest.digest('hex');
  };
  const [ffmpeg, ffprobe] = await Promise.all([hash(paths.ffmpeg), hash(paths.ffprobe)]);
  const hashes: PinnedPair['hashes'] = { ffmpeg, ffprobe };
  if (paths.dvd) [hashes.dvdauthor, hashes.spuunmux] = await Promise.all(dvdNames.map(name => hash(paths.dvd![name])));
  await verify();
  return { verify, hashes };
}

let active: PinnedPair | null = null;
let verifyActive: (() => Promise<void>) | undefined;
let blocked: string | undefined;

// Called once per app launch, before any job or renderer can request a tool.
export async function startExternalMedia(saved: PinnedPair | null | 'invalid') {
  active = saved === 'invalid' ? null : saved;
  verifyActive = undefined;
  blocked = undefined;
  if (saved === 'invalid') blocked = 'The saved media tool selection is unreadable. Choose your tools again.';
  else if (saved) {
    try {
      const { hashes, verify } = await inspect(saved);
      if ([...names, ...dvdNames].some(name => hashes[name] !== saved.hashes[name])) throw new Error(changed);
      verifyActive = verify;
    } catch {
      blocked = changed;
    }
  }
}

export function externalMediaActive() {
  return !!verifyActive && !blocked;
}

export async function selectedMediaTool(tool: Tool | DvdTool): Promise<string | undefined> {
  if (blocked) throw new Error(blocked);
  if (!active) return undefined;
  try {
    if (!verifyActive) throw new Error(changed);
    await verifyActive();
  } catch {
    blocked = changed;
    throw new Error(changed);
  }
  return tool === 'dvdauthor' || tool === 'spuunmux' ? active.dvd?.[tool] : active[tool];
}

export function currentMediaTools() {
  return { current: active, blocked };
}

function requireListed(tool: Tool, kind: string, listed: string[], required: string[]) {
  const missing = required.filter(name => !listed.includes(name));
  if (missing.length) throw new Error(`${tool} is missing ${kind} support for ${missing.join(', ')}. Choose a different installation.`);
}

// Only look for candidate files. All execution follows explicit native consent.
export async function discoverMedia(folders = ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin']) {
  const find = async (pair: readonly string[]) => {
    for (const folder of folders) {
      const files = pair.map(name => join(folder, name));
      if (await Promise.all(files.map(file => access(file, constants.X_OK))).then(() => true, () => false))
        return files[0];
    }
  };
  const file = await find(names);
  if (!file) throw new Error('No FFmpeg pair found in the Homebrew or MacPorts bin folders. Choose ffmpeg manually.');
  return { file, dvd: await find(dvdNames) };
}

export async function checkExternalMedia(
  file: string, consent: (paths: Paths) => Promise<boolean>, probe: Probe, signal: AbortSignal,
  external?: { dvd?: string },
): Promise<PinnedPair | null> {
  if (!isAbsolute(file) || basename(file) !== 'ffmpeg') throw new Error('Choose the executable named ffmpeg.');
  const ffmpeg = await realpath(file);
  const ffprobe = await realpath(join(dirname(ffmpeg), 'ffprobe')).catch(() => {
    throw new Error('Could not find ffprobe next to ffmpeg. Choose an installation with both tools.');
  });
  const paths: Paths = { ffmpeg, ffprobe };
  if (external?.dvd) {
    if (!isAbsolute(external.dvd) || basename(external.dvd) !== 'dvdauthor')
      throw new Error('Choose the executable named dvdauthor.');
    const dvdauthor = await realpath(external.dvd);
    const spuunmux = await realpath(join(dirname(dvdauthor), 'spuunmux')).catch(() => {
      throw new Error('Could not find spuunmux next to dvdauthor. Choose an installation with both tools.');
    });
    paths.dvd = { dvdauthor, spuunmux };
  }
  const { hashes, verify } = await inspect(paths, signal);
  signal.throwIfAborted();
  if (!await consent(paths)) return null;

  const run = async (name: Tool, option: string) => {
    await verify();
    signal.throwIfAborted();
    const { stdout } = await probe(paths[name], ['-hide_banner', option], signal);
    return stdout;
  };
  let version = '';
  let dvdReader = true;
  for (const name of names) {
    const header = (await run(name, '-version')).split('\n')[0]!;
    const match = /^(ffmpeg|ffprobe) version (n?(\d+)\.\d+[\w.+-]{0,64})(?:\s|$)/.exec(header);
    if (!match || match[1] !== name || Number(match[3]) < 8)
      throw new Error(`Choose FFmpeg 8 or later with matching ffprobe. Could not verify a compatible ${name} version.`);
    if (version && version !== match[2]) throw new Error('FFmpeg and ffprobe must have matching versions.');
    version = match[2]!;
    const demuxers = await run(name, '-demuxers');
    const formats = [...demuxers.matchAll(/^[ \t]*D[ \t]+(?:d[ \t]+)?(\S+)/gm)].flatMap(row => row[1]!.split(','));
    if (!formats.includes('dvdvideo')) dvdReader = false;
    requireListed(name, 'input', formats, [...(external ? [] : ['dvdvideo']), ...(name === 'ffmpeg' ? ['lavfi'] : [])]);
    const protocols = await run(name, '-protocols');
    const [input, output] = protocols.split(/^Output:\s*$/m);
    requireListed(name, 'input protocol', input!.split(/\s+/), ['file', 'pipe']);
    if (name === 'ffmpeg') requireListed(name, 'output protocol', (output ?? '').split(/\s+/), ['file', 'pipe']);
  }
  const codecs = async (option: string) => [...(await run('ffmpeg', option)).matchAll(/^\s*[VAS][A-Z.]{5}\s+([\w-]+)(?=\s|$)/gm)]
    .map(row => row[1]!);
  const encoders = await codecs('-encoders');
  if (!encoders.includes('aac_at') && !encoders.includes('aac'))
    throw new Error('FFmpeg needs an AAC encoder (aac_at or aac). Choose a different installation.');
  requireListed('ffmpeg', 'encoding', encoders, [
    'libx264', 'h264_videotoolbox', 'hevc_videotoolbox', 'libopus', 'libvpx', 'ffv1',
    'mpeg2video', 'ac3', 'pcm_s16be', 'pcm_s16le', 'rawvideo',
  ]);
  requireListed('ffmpeg', 'decoding', await codecs('-decoders'), [
    'h264', 'hevc', 'aac', 'mpeg2video', 'ac3', 'ffv1', 'rawvideo', 'pcm_s16le',
  ]);
  await verify();
  signal.throwIfAborted();
  if (paths.dvd) {
    let dvdVersion: string | undefined;
    for (const name of dvdNames) {
      const { stdout } = await probe(paths.dvd[name], ['-h'], signal);
      const banner = /^DVDAuthor::(dvdauthor|spuunmux), version (0\.7\.\d+)\.$/m.exec(stdout);
      if (!banner || banner[1] !== name || (dvdVersion && banner[2] !== dvdVersion))
        throw new Error('Choose matching dvdauthor and spuunmux 0.7.x tools.');
      dvdVersion = banner[2];
      await verify();
      signal.throwIfAborted();
    }
  }
  return { ...paths, hashes, version, ...(external && { dvdReader }) };
}
