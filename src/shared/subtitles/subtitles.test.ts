import { describe, expect, it } from 'vitest'
import { cleanSdh, parse, render, retime, scan } from '$lib/subtitles/subtitles'
import type { Format } from '$lib/subtitles/contracts'

const srt = '\uFEFF1\r\n00:00:01,000 --> 00:00:03,500\r\nHello, world!\r\nSecond line\r\n\r\n2\r\n00:00:04,000 --> 00:00:05,000\r\nFin.\r\n'
const vtt = 'WEBVTT - captions\r\nKind: captions\r\n\r\nNOTE ignore --> this\r\nmore commentary\r\n\r\ncue-1\r\n00:01.000 --> 00:03.500 position:80% align:end\r\nHello, world!\r\nSecond line\r\n\r\ncue-2\r\n00:04.000 --> 00:05.000\r\nFin.\r\n'
const ass = '[Script Info]\r\nTitle: Styled\r\n\r\n[V4+ Styles]\r\nStyle: Keep me\r\n\r\n[Events]\r\n' +
  'Format: Style, End, Start, Text\r\nComment: Default,0:00:07.00,0:00:06.00,Retain\r\n' +
  'Dialogue: Default, 0:00:03.50, 0:00:01.00, {\\i1}Hello, world!\\NSecond line\r\n' +
  'Dialogue: Default, 0:00:05.00, 0:00:04.00, Fin.\r\n'
const cases = [['srt', srt], ['ass', ass], ['vtt', vtt]] as const
const read = parse
const cueData = (text: string, format: Format) => read(text, format).cues.map(({ startMs, endMs, text }) => ({ startMs, endMs, text }))

describe('subtitle formats', () => {
  for (const [format, sample] of cases) {
    it('round trips ' + format.toUpperCase() + ' and converts to the other formats', () => {
      const cues = cueData(sample, format)
      expect(cues).toEqual([{ startMs: 1000, endMs: 3500, text: 'Hello, world!\nSecond line' },
        { startMs: 4000, endMs: 5000, text: 'Fin.' }])
      for (const [target] of cases) expect(cueData(render(cues, target), target)).toEqual(cues)
    })
  }

  it('keeps ASS styles, comments, field order and dialogue bytes while syncing', () => {
    const result = retime(read(ass, 'ass'), { mode: 'manual', offsetMs: 500, speedFactor: 2 })
    expect(result.output).toBe(ass.replace('0:00:03.50, 0:00:01.00', '0:00:08.00, 0:00:03.00')
      .replace('0:00:05.00, 0:00:04.00', '0:00:11.00, 0:00:09.00'))
    const fine = retime(read(ass, 'ass'), { mode: 'manual', offsetMs: 16, speedFactor: 1 })
    const written = cueData(fine.output, 'ass')
    expect([fine.startMs, fine.endMs]).toEqual([written[0]?.startMs, written.at(-1)?.endMs])
  })

  it('keeps VTT identifiers, comments and cue settings while solving target times', () => {
    const result = retime(read(vtt, 'vtt'), { mode: 'target', firstMs: 2000, lastMs: 10_000 })
    expect(result.offsetMs).toBe(0)
    expect(result.speedFactor).toBe(2)
    expect(result.output).toBe(vtt.replace('00:01.000 --> 00:03.500', '00:02.000 --> 00:07.000')
      .replace('00:04.000 --> 00:05.000', '00:08.000 --> 00:10.000'))
  })

  it('applies source-to-target FPS and clips a negative shift at zero', () => {
    const source = read(srt, 'srt')
    expect(retime(source, { mode: 'fps', sourceFps: 24, targetFps: 25 }).endMs).toBe(4800)
    const negative = retime(source, { mode: 'manual', offsetMs: -2000, speedFactor: 1 })
    expect(cueData(negative.output, 'srt')[0]).toMatchObject({ startMs: 0, endMs: 1500 })
    expect(() => retime(source, { mode: 'target', firstMs: 5000, lastMs: 2000 })).toThrow()
    expect(retime(source, { mode: 'manual', offsetMs: 0, speedFactor: 1 }).output).toBe(srt)
  })

  it('rejects malformed timestamps and invalid WebVTT headers', () => {
    expect(cueData('1\n0:1 --> 0:02.5\nShort clock\n', 'srt')[0]).toMatchObject({ startMs: 1000, endMs: 2500 })
    expect(() => read('00:77:01,000 --> 00:00:02,000\nWrong', 'srt')).toThrow(/timestamp/)
    expect(() => read('VTT\n\n', 'vtt')).toThrow(/WEBVTT/)
  })

  it('refuses to reinterpret spoken text as ASS overrides or line breaks', () => {
    for (const text of ['Type {name} here.', 'Open C:\\New.']) {
      expect(() => render([{ startMs: 0, endMs: 1000, text }], 'ass')).toThrow(/literal ASS syntax/)
    }
  })

  it('keeps SRT, VTT and ASS output parseable when cues have blank lines or bare carriage returns', () => {
    const assWithBlanks = '[Events]\r\nFormat: Start, End, Text\r\n' +
      'Dialogue: 0:00:01.00, 0:00:03.00, \\NLine 1\\N\\N   \\NLine 2\\N\r\n' +
      'Dialogue: 0:00:04.00, 0:00:05.00, Next\r\n'
    const parsed = read(assWithBlanks, 'ass')
    for (const target of ['srt', 'vtt'] as const) {
      expect(cueData(render(parsed.cues, target), target)).toEqual([
        { startMs: 1000, endMs: 3000, text: 'Line 1\nLine 2' },
        { startMs: 4000, endMs: 5000, text: 'Next' },
      ])
    }
    expect(cueData(render([{ startMs: 1000, endMs: 2000, text: 'First\rSecond' }], 'ass'), 'ass')).toEqual([
      { startMs: 1000, endMs: 2000, text: 'First\nSecond' },
    ])
    expect(() => render([{ startMs: -10, endMs: 1000, text: 'Negative' }], 'srt')).toThrow()
    expect(() => render([{ startMs: 2000, endMs: 1000, text: 'Inverted' }], 'srt')).toThrow()
  })

  it('skips WebVTT STYLE and REGION blocks with trailing whitespace without dropping cues named STYLE or REGION', () => {
    const styled = 'WEBVTT\r\n\r\nSTYLE   \r\n::cue { color: yellow; }\r\n\r\nREGION\t\r\nid:top\r\n\r\n' +
      'STYLE \r\n00:01.000 --> 00:02.000\r\nFirst\r\n\r\n' +
      'REGION\t\r\n00:03.000 --> 00:04.000\r\nSecond\r\n'
    expect(cueData(styled, 'vtt')).toEqual([
      { startMs: 1000, endMs: 2000, text: 'First' },
      { startMs: 3000, endMs: 4000, text: 'Second' },
    ])
  })

  it('computes timing spans and target retiming across overlapping and out-of-order cues', () => {
    const overlapping = '1\n00:00:01,000 --> 00:00:10,000\nSign\n\n2\n00:00:02,000 --> 00:00:04,000\nLine\n'
    const retimed = retime(read(overlapping, 'srt'), { mode: 'target', firstMs: 1000, lastMs: 10_000 })
    expect(retimed.speedFactor).toBe(1)
    expect(retimed.endMs).toBe(10_000)
    expect(cueData(retimed.output, 'srt')).toEqual([
      { startMs: 1000, endMs: 10_000, text: 'Sign' },
      { startMs: 2000, endMs: 4000, text: 'Line' },
    ])

    const outOfOrderAss = '[Events]\nFormat: Start, End, Text\n' +
      'Dialogue: 0:00:10.00, 0:00:20.00, Late\nDialogue: 0:00:02.00, 0:00:05.00, Early\n'
    const synced = retime(read(outOfOrderAss, 'ass'), { mode: 'target', firstMs: 0, lastMs: 36_000 })
    expect(synced.speedFactor).toBe(2)
    expect([synced.startMs, synced.endMs]).toEqual([0, 36_000])
    expect(cueData(synced.output, 'ass')).toEqual([
      { startMs: 16_000, endMs: 36_000, text: 'Late' },
      { startMs: 0, endMs: 6000, text: 'Early' },
    ])
  })
})

describe('quality and SDH', () => {
  it('keeps spoken asides and literal notation when stripping sound directions', () => {
    const lines = ['(I left my phone inside)', '[YOU PROMISED]', 'Meet me (in the lobby).',
      'AT 10:30 we leave.', 'REMEMBER: press ♪ to continue.', '♪ {x}', 'JOHN: (door closes) I heard it.']
    const sample = render(lines.map((text, i) => ({ startMs: i * 1000, endMs: (i + 1) * 1000, text })), 'srt')
    const cleaned = cleanSdh(read(sample, 'srt'))
    expect(cueData(cleaned.output, 'srt').map((cue) => cue.text)).toEqual([
      ...lines.slice(0, 5), '{x}', 'JOHN: I heard it.',
    ])
  })

  it('reports timing, duration, line length, encoding, overlap and empty cue issues', () => {
    const body = '1\n00:00:01,000 --> 00:00:01,500\n' + 'x'.repeat(43) + '\nSecond\nThird\uFFFD\n\n' +
      '2\n00:00:01,400 --> 00:00:01,400\nAgain\n\n3\n00:00:03,000 --> 00:00:04,000\n\n'
    const report = scan(read(body, 'srt'), 'sample.srt')
    expect(report.cueCount).toBe(3)
    expect(new Set(report.issues.map(({ type }) => type))).toEqual(new Set([
      'short_duration', 'long_line', 'encoding_issue', 'overlap', 'invalid_timing', 'empty_text',
    ]))
    expect(report.score).toBeGreaterThan(0)
    expect(report.score).toBeLessThan(100)
  })

  it('removes marked sounds and speakers while retaining ordinary dialogue, indentation and VTT settings', () => {
    const sample = 'WEBVTT\r\n\r\nintro\r\n00:01.000 --> 00:02.000 align:start\r\nJOHN: [door slams] Hello (again).\r\n' +
      '   Keep  these spaces.\r\n\r\n00:02.000 --> 00:03.000\r\n[APPLAUSE]\r\n'
    const cleaned = cleanSdh(read(sample, 'vtt'), ['John'])
    expect(cleaned).toMatchObject({ original: 2, removed: 1, changed: 2, markers: 3 })
    expect(cleaned.output).toContain('intro\r\n00:01.000 --> 00:02.000 align:start\r\nHello (again).\r\n   Keep  these spaces.')
    expect(cleaned.output).not.toContain('APPLAUSE')
    expect(cleanSdh(read(ass, 'ass')).output).toBe(ass)
  })

  it('detects overlaps in chronological order without false positives on out-of-order cues', () => {
    const nonOverlapping = '[Events]\nFormat: Start, End, Text\n' +
      'Dialogue: 0:00:10.00, 0:00:12.00, Later\nDialogue: 0:00:01.00, 0:00:03.00, Earlier\n'
    expect(scan(read(nonOverlapping, 'ass'), 'clean.ass').issues).toEqual([])

    const outOfOrderOverlap = '[Events]\nFormat: Start, End, Text\n' +
      'Dialogue: 0:00:01.00, 0:00:03.00, First\n' +
      'Dialogue: 0:00:10.00, 0:00:12.00, Later\n' +
      'Dialogue: 0:00:02.00, 0:00:04.00, Overlapping\n'
    expect(scan(read(outOfOrderOverlap, 'ass'), 'overlap.ass').issues).toEqual([
      expect.objectContaining({ index: 0, type: 'overlap', description: 'Overlaps next cue by 1000 ms' }),
    ])
  })

  it('trims speaker names and preserves UTF-8 BOM when removing the first SRT cue', () => {
    const withBom = '\uFEFF1\r\n00:00:01,000 --> 00:00:02,000\r\n[APPLAUSE]\r\n\r\n2\r\n00:00:03,000 --> 00:00:04,000\r\nJOHN: Hello.\r\n'
    const cleaned = cleanSdh(read(withBom, 'srt'), [' John '])
    expect(cleaned.output.startsWith('\uFEFF')).toBe(true)
    expect(cueData(cleaned.output, 'srt')).toEqual([{ startMs: 3000, endMs: 4000, text: 'Hello.' }])
  })
})
