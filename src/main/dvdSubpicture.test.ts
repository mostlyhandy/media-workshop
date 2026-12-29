import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Effect } from 'effect';
import { PNG } from 'pngjs';
import { expect, it } from 'vitest';
import { createProject } from '$lib/project';
import type { menuLayout } from '$lib/menuLayout';
import { buttonMasks } from './buttonMasks';
import { muxButtons, muxText } from './dvdSubpicture';
import { multiplex } from './dvdSubpictureMux';
import { Processes, inPath } from './subtitles/process';
import { resolveTool, runTool, ToolRunner, type Tool } from './tools';

const run = (tool: Tool, args: string[], cwd: string) =>
  Effect.runPromise(Effect.provide(runTool(tool, args, { cwd }), ToolRunner.live));
const author = await resolveTool('dvdauthor');
const extract = await inPath(process.env.NVC_SPUUNMUX_BIN ?? 'spuunmux').catch(() => undefined);

it('refuses to overflow the selected subtitle decoder with densely spaced pictures', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'workshop-spu-buffer-'));
  try {
    const input = join(cwd, 'input.mpg');
    const output = join(cwd, 'output.mpg');
    const base = Buffer.alloc(4096);
    base.write('000001ba4400040004010189c3f8000001bb', 0, 'hex');
    // PES declares both timestamps. Leave a valid decode deadline before testing the SPU buffer.
    base.write('000001ba4400040494010189c3f8000001e007ec80c10e31000377071100035f91', 2048, 'hex');
    await writeFile(input, base);
    const pictures = [0, 3600].map(start => ({
      stream: 0, start, end: start + 3600, attributes: Buffer.alloc(0),
      render: async () => Buffer.alloc(30_000),
    }));
    await expect(multiplex(input, output, pictures)).rejects.toThrow(/decoder buffer/);
    expect(await readFile(input)).toEqual(base);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

const layout: ReturnType<typeof menuLayout> = [
  {
    id: 'a', name: 'button1', x0: 20, y0: 20, x1: 100, y1: 60, shape: 'rounded', radius: 7,
    focus: '#ffff00', select: '#0000ff',
    navigation: { buttonId: 'a', up: 'a', down: 'b', left: 'a', right: 'b' },
  },
  {
    id: 'b', name: 'button2', x0: 20, y0: 80, x1: 100, y1: 120, shape: 'circle', radius: 0,
    focus: '#ff0000', select: '#ffffff',
    navigation: { buttonId: 'b', up: 'a', down: 'b', left: 'b', right: 'a' },
  },
];

function palette(ifo: Buffer, menu: boolean) {
  let table = ifo.readUInt32BE(menu ? 0xc8 : 0xcc) * 2048;
  if (menu) table += ifo.readUInt32BE(table + 12); // first language unit
  const pgc = table + ifo.readUInt32BE(table + 12);
  return (map: number, pixel: number) => {
    const index = (map >> (4 * pixel)) & 15;
    return ifo.readUIntBE(pgc + 164 + index * 4 + 1, 3);
  };
}

it.skipIf(!author).each(['NTSC', 'PAL'] as const)(
  'authors %s text and highlights with working palettes, timing and button links', async format => {
    const cwd = await mkdtemp(join(tmpdir(), 'workshop-spu-'));
    try {
      const ntsc = format === 'NTSC';
      const height = ntsc ? 480 : 576;
      const settings = createProject().settings;
      settings.format = format;
      settings.aspect = ntsc ? '16:9' : '4:3';
      await run('ffmpeg', [
        '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
        `${ntsc ? 'testsrc2' : 'color'}=s=720x${height}:r=${ntsc ? '30000/1001' : '25'}:d=4`,
        '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '4', '-threads', '1',
        '-target', ntsc ? 'ntsc-dvd' : 'pal-dvd', '-c:a', ntsc ? 'ac3' : 'pcm_s16be',
        '-aspect', settings.aspect, 'base.mpg',
      ], cwd);
      const base = join(cwd, 'base.mpg');
      const cues = [
        { startUs: 0, endUs: 1_000_000, text: 'Chapter & credits' },
        { startUs: 1_100_000, endUs: 1_800_000, text: 'A fairly long line of white subtitle text,\nshowing the second line on screen.' },
        { startUs: 2_000_000, endUs: 3_000_000, text: 'Voilà! Hello world.' },
        { startUs: 3_600_000, endUs: 4_000_000, text: 'Yes' },
      ];
      await muxText(base, join(cwd, 'sub.mpg'), [cues, [
        { startUs: 250_000, endUs: 3_600_000, text: 'Track two' },
      ]], settings);
      await muxButtons(base, join(cwd, 'menu.mpg'), layout, await buttonMasks(layout, height));
      const video = `<video format="${format.toLowerCase()}" aspect="${settings.aspect}"/>`;
      await writeFile(join(cwd, 'disc.xml'), `<dvdauthor jumppad="yes">
        <vmgm><menus>${video}<pgc entry="title"><vob file="menu.mpg" pause="inf"/>
          <button name="button1">jump title 1;</button><button name="button2">jump title 1;</button>
        </pgc></menus></vmgm>
        <titleset><titles>${video}<subpicture lang="en"/><subpicture lang="fr"/>
          <pgc><vob file="sub.mpg" chapters="0,1.8"/></pgc>
        </titles></titleset></dvdauthor>`);
      await run('dvdauthor', ['-o', 'disc', '-x', 'disc.xml'], cwd);
      const files = join(cwd, 'disc', 'VIDEO_TS');
      const title = join(files, 'VTS_01_1.VOB');
      const { stdout } = await run('ffprobe', [
        '-v', 'error', '-show_entries', 'packet=pts,size,stream_index,pos:stream=id,index,start_pts',
        '-of', 'json', title,
      ], cwd);
      const { streams, packets } = JSON.parse(stdout) as {
        streams: { index: number; id: string; start_pts: number }[];
        packets: { stream_index: number; pts: number; size: string; pos: string }[];
      };
      const origin = streams.find(s => s.id === '0x1e0')!.start_pts;
      const track = (id: string) => packets.filter(p => p.stream_index === streams.find(s => s.id === id)!.index);
      const text = track('0x20');
      expect(text.map(p => p.pts - origin)).toEqual(cues.map(c => Math.round(c.startUs * .09)));
      expect(Number(text[1]!.size)).toBeGreaterThan(2048);
      expect(track('0x21').map(p => p.pts - origin)).toEqual([22500]);

      const { stdout: decoded } = await run('ffprobe', [
        '-v', 'error', '-select_streams', 's:0', '-show_frames', '-of', 'json', title,
      ], cwd);
      const frames = JSON.parse(decoded).frames as { num_rects: number; end_display_time: number }[];
      expect(frames).toHaveLength(cues.length);
      for (const [i, cue] of cues.entries()) {
        expect(frames[i]!.num_rects).toBe(1);
        // Display control delays are multiples of 1024/90000 s.
        const duration = (cue.endUs - cue.startUs) / 1000;
        expect(Math.abs(frames[i]!.end_display_time - duration)).toBeLessThan(13);
      }

      // Resolve the actual SET_COLOR command through the authored IFO.
      const vob = await readFile(title);
      expect(vob.includes('dvdauthor-data')).toBe(false);
      const pes = Number(text[0]!.pos);
      const start = pes + 10 + vob[pes + 8]!;
      const control = start + vob.readUInt16BE(start + 2);
      const map = vob.readUInt16BE(control + 6);
      const titleColor = palette(await readFile(join(files, 'VTS_01_0.IFO')), false);
      expect([1, 2, 3].map(i => titleColor(map, i))).toEqual([0x108080, 0xeb8080, 0x7e8080]);

      const menu = await readFile(join(files, 'VIDEO_TS.VOB'));
      const menuColor = palette(await readFile(join(files, 'VIDEO_TS.IFO')), true);
      // PCI highlight information in the first authored navigation pack.
      expect(menu[0x9e]).toBe(2);
      expect([...menu.subarray(0xc1, 0xc5)]).toEqual([1, 2, 1, 2]);
      expect([...menu.subarray(0xd3, 0xd7)]).toEqual([1, 2, 2, 1]);
      expect(menu.readUInt16BE(0xa5)).toBe(0x0ff0);
      expect(menu.readUInt16BE(0xa9)).toBe(0x0ff0);
      expect([1, 2].map(i => menuColor(menu.readUInt16BE(0xa3), i))).toEqual([0xd29210, 0x52f05a]);
      expect([1, 2].map(i => menuColor(menu.readUInt16BE(0xa7), i))).toEqual([0x296ef0, 0xeb8080]);

      if (extract) {
        await Effect.runPromise(new Processes().run(extract, ['-F', format, '-o', 'cue', '-v', '0', title], { cwd }));
        const xml = await readFile(join(cwd, 'cue.xml'), 'utf8');
        expect(xml.match(/<spu /g)).toHaveLength(cues.length);
        const frame = PNG.sync.read(await readFile(join(cwd, 'cue00001.png')));
        expect(frame.width).toBe(640);
        expect(frame.data.some((n, i) => i % 4 === 3 && n > 0)).toBe(true);
        expect(frame.data.some((n, i) => i % 4 === 3 && n === 0)).toBe(true);
      }
      for (const [i, value] of ['<i>italics</i>', '❄︎', 'W'.repeat(100)].entries())
        await expect(muxText(base, join(cwd, `invalid-${i}.mpg`), [[{ ...cues[0]!, text: value }]], settings))
          .rejects.toThrow(/Extended/);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
);
