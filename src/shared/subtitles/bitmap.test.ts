import { readFile } from 'node:fs/promises'
import { Effect } from 'effect'
import { expect, it } from 'vitest'
import { dvdFrameTime, pgsCues, vobSubStandard } from '$lib/subtitles/bitmap-subtitles'

it('decodes two PGS display sets with the next-display end time and real RGBA data', async () => {
  const bytes = Buffer.from((await readFile('src/main/subtitles/fixtures/pgs_two_cues.sup.hex', 'utf8')).trim(), 'hex')
  const frames = Effect.runSync(pgsCues(bytes))
  expect(frames.map(({ startMs, endMs }) => [startMs, endMs])).toEqual([[1000, 3000], [3000, 5000]])
  const [first, second] = frames.map((frame) => frame.pixels())
  if (!first || !second) throw new Error('Expected two decoded frames')
  expect(first).toMatchObject({ width: 2, height: 2 })
  expect([...first.rgba.filter((_, index) => index % 4 === 3)]).toEqual([255, 255, 255, 255])
  expect(first.rgba).not.toEqual(second.rgba)
  expect(() => Effect.runSync(pgsCues(bytes.subarray(0, bytes.length - 1)))).toThrow(/Truncated/)
  const missingEnd = bytes.subarray(0, bytes.lastIndexOf(Buffer.from('5047', 'hex'), bytes.length - 30))
  expect(() => Effect.runSync(pgsCues(missingEnd))).toThrow()
})

it('uses IDX metadata to select the DVD standard and interprets the decoder times as decimals', async () => {
  const idx = await readFile('src/main/subtitles/fixtures/vobsub_one_cue.idx', 'utf8')
  expect(vobSubStandard(idx)).toBe('NTSC')
  expect(vobSubStandard(idx.replace('480', '576'))).toBe('PAL')
  expect(() => vobSubStandard('size: 720x720')).toThrow(/480-line/)
  expect(dvdFrameTime('01:00:01.2')).toBe(3_601_200)
  expect(dvdFrameTime('0:0:0.500')).toBe(500)
  expect(() => dvdFrameTime('00:00:60.0')).toThrow()
})
