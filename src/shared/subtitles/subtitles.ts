import type { Adjustment, Format, QualityIssue, QualityReport } from './contracts'

export interface Cue { startMs: number; endMs: number; text: string }
type Span = { from: number; to: number }
type ParsedCue = Cue & { start: Span; end: Span; body: Span; block: Span; raw: string }
export interface Document { source: string; format: Format; cues: ParsedCue[] }

const defaultFields = 'layer,start,end,style,name,marginl,marginr,marginv,effect,text'.split(',')

function timestamp(value: string): number {
  const match = /^(?:(\d+):)?(\d+):(\d+)(?:[.,](\d{1,3}))?$/.exec(value.trim())
  if (!match || Number(match[2]) > 59 || Number(match[3]) > 59) {
    throw new Error('Invalid subtitle timestamp: ' + value)
  }
  const ms = (((Number(match[1] ?? 0) * 60 + Number(match[2])) * 60 + Number(match[3])) * 1000)
    + Number((match[4] ?? '').padEnd(3, '0'))
  if (!Number.isSafeInteger(ms)) throw new Error('Subtitle timestamp exceeds the supported range')
  return ms
}

const writableTime = (ms: number, format: Format) => format === 'ass' ? ms - ms % 10 : ms

function printTime(ms: number, format: Format): string {
  if (!Number.isSafeInteger(ms) || ms < 0) throw new Error('Invalid subtitle timestamp value: ' + ms)
  const pad = (value: number, width = 2) => String(value).padStart(width, '0')
  const hours = Math.floor(ms / 3_600_000)
  const minutes = pad(Math.floor(ms / 60_000) % 60)
  const seconds = pad(Math.floor(ms / 1000) % 60)
  if (format === 'ass') return hours + ':' + minutes + ':' + seconds + '.' + pad(Math.floor(ms / 10) % 100)
  return pad(hours) + ':' + minutes + ':' + seconds + (format === 'srt' ? ',' : '.') + pad(ms % 1000, 3)
}

function span(value: string, from: number): Span {
  const start = from + value.length - value.trimStart().length
  return { from: start, to: start + value.trim().length }
}

function makeCue(source: string, format: Format, start: Span, end: Span, body: Span, block: Span): ParsedCue {
  const startMs = timestamp(source.slice(start.from, start.to))
  const endMs = timestamp(source.slice(end.from, end.to))
  const raw = source.slice(body.from, body.to)
  const text = format === 'ass' ? raw.replace(/\{[^}]*\}/g, '').replace(/\\[Nn]/g, '\n').replace(/\\h/g, ' ')
    : raw.replace(/\r\n?|\n/g, '\n')
  return { startMs, endMs, start, end, body, block, text, raw }
}

function sourceLines(source: string) {
  return Array.from(source.matchAll(/([^\r\n]*)(\r\n|\r|\n|$)/g), (match) => ({
    text: match[1] ?? '', from: match.index, to: match.index + match[0].length,
  })).filter((line) => line.to > line.from)
}

function parseAss(source: string): ParsedCue[] {
  let inEvents = false
  let fields = defaultFields
  const cues: ParsedCue[] = []
  for (const line of sourceLines(source)) {
    const normalized = line.text.trim().toLowerCase()
    if (/^\[.*\]$/.test(normalized)) inEvents = normalized === '[events]'
    if (!inEvents) continue
    if (normalized.startsWith('format:')) fields = normalized.slice(7).split(',').map((part) => part.trim())
    const prefix = /^\s*dialogue:\s*/i.exec(line.text)?.[0]
    if (!prefix) continue
    const spans: Span[] = []
    let cursor = prefix.length
    for (let i = 0; i < fields.length; i++) {
      const comma = i === fields.length - 1 ? line.text.length : line.text.indexOf(',', cursor)
      if (comma < 0) throw new Error('Malformed ASS dialogue fields')
      spans.push(span(line.text.slice(cursor, comma), line.from + cursor))
      cursor = comma + 1
    }
    const [start, end, body] = ['start', 'end', 'text'].map((name) => spans[fields.indexOf(name)])
    if (!start || !end || !body) throw new Error('ASS event format must declare Start, End and Text')
    cues.push(makeCue(source, 'ass', start, end, body, line))
  }
  return cues
}

const timingLine = /^(\s*)(\S+)(\s*-->\s*)(\S+)(?:[ \t].*)?$/

function isTimingLine(text: string): boolean {
  const match = timingLine.exec(text)
  if (!match) return false
  try {
    timestamp(match[2]!)
    timestamp(match[4]!)
    return true
  } catch {
    return false
  }
}

function parseBlocks(source: string, format: 'srt' | 'vtt'): ParsedCue[] {
  const lines = sourceLines(source)
  let index = 0
  if (format === 'vtt') {
    if (!/^\uFEFF?WEBVTT(?:[ \t].*)?$/.test(lines[0]?.text ?? '')) throw new Error('Missing WEBVTT header')
    index = 1
    for (const line of lines.slice(1)) {
      if (!line.text.trim() || line.text.includes('-->')) break
      index++
    }
  }
  const cues: ParsedCue[] = []
  for (; index < lines.length;) {
    const firstLine = lines[index]
    if (!firstLine?.text.trim()) { index++; continue }
    const first = index
    let endLine = firstLine
    for (let line = lines[++index]; line?.text.trim(); line = lines[++index]) endLine = line
    const nextLine = first + 1 < index ? lines[first + 1] : undefined
    if (format === 'vtt' && (
      /^NOTE(?:[ \t]|$)/.test(firstLine.text) ||
      (/^(?:STYLE|REGION)[ \t]*$/.test(firstLine.text) && !(nextLine && isTimingLine(nextLine.text)))
    )) continue
    const timingIndex = firstLine.text.includes('-->') ? first : first + 1
    const timing = lines[timingIndex]
    if (!timing || timingIndex >= index) throw new Error('Subtitle cue has no timing line near line ' + (first + 1))
    const match = timingLine.exec(timing.text)
    if (!match) throw new Error('Invalid subtitle timing on line ' + (timingIndex + 1))
    const [, indent = '', firstTime = '', arrow = '', lastTime = ''] = match
    const start = timing.from + indent.length
    const end = start + firstTime.length + arrow.length
    const bodyFrom = timing.to
    const bodyTo = Math.max(bodyFrom, endLine.from + endLine.text.length)
    const cue = makeCue(source, format, { from: start, to: start + firstTime.length },
      { from: end, to: end + lastTime.length }, { from: bodyFrom, to: bodyTo },
      { from: firstLine.from, to: endLine.to })
    cues.push(cue)
  }
  return cues
}

export const parse = (source: string, format: Format): Document => ({
  source, format, cues: format === 'ass' ? parseAss(source) : parseBlocks(source, format),
})

const assHeader = [
  '[Script Info]', 'ScriptType: v4.00+', 'Collisions: Normal', 'PlayDepth: 0', '',
  '[V4+ Styles]',
  'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
  'Style: Default,Arial,48,&H00FFFFFF,&H000000FF,&H00000000,&H64000000,0,0,0,0,100,100,0,0,1,2,1,2,40,40,40,1',
  '', '[Events]', 'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text', '',
].join('\n')

function assText(text: string) {
  if (/\{[^}]*\}|\\[Nnh]/.test(text)) throw new Error('Dialogue contains literal ASS syntax that would change the displayed text')
  return text.replace(/\r\n?|\n/g, '\\N')
}
function blockText(text: string) {
  return text.split(/\r\n?|\n/).filter((line) => line.trim().length > 0).join('\n')
}
export function render(cues: readonly Cue[], format: Format): string {
  const header = format === 'ass' ? assHeader : format === 'vtt' ? 'WEBVTT\n\n' : ''
  return header + cues.map((cue, index) => {
    if (cue.endMs < cue.startMs) throw new Error('Subtitle cue ends before it starts')
    const first = printTime(cue.startMs, format)
    const last = printTime(cue.endMs, format)
    if (format === 'ass') return ['Dialogue: 0', first, last, 'Default,,0,0,0,', assText(cue.text)].join(',') + '\n'
    const body = blockText(cue.text)
    return (format === 'srt' ? String(index + 1) + '\n' : '') + first + ' --> ' + last + (body ? '\n' + body : '') + '\n\n'
  }).join('')
}

function replaceSpans(source: string, edits: (Span & { value: string })[]): string {
  let cursor = 0
  const chunks: string[] = []
  for (const { from, to, value } of edits.sort((a, b) => a.from - b.from)) {
    chunks.push(source.slice(cursor, from), value)
    cursor = to
  }
  return chunks.join('') + source.slice(cursor)
}

export function timing(cues: readonly Cue[], format: Format = 'srt') {
  if (!cues.length) return { startMs: 0, endMs: 0, durationMs: 0 }
  let minStart = cues[0]!.startMs
  let maxEnd = cues[0]!.endMs
  for (let i = 1; i < cues.length; i++) {
    const cue = cues[i]!
    if (cue.startMs < minStart) minStart = cue.startMs
    if (cue.endMs > maxEnd) maxEnd = cue.endMs
  }
  const startMs = writableTime(minStart, format)
  const endMs = writableTime(maxEnd, format)
  return { startMs, endMs, durationMs: Math.max(0, endMs - startMs) }
}

export function retime(document: Document, adjustment: Adjustment) {
  const { startMs, durationMs } = timing(document.cues)
  let offsetMs = 0
  let speedFactor = 1
  if (adjustment.mode === 'manual') ({ offsetMs, speedFactor } = adjustment)
  if (adjustment.mode === 'fps') speedFactor = adjustment.sourceFps / adjustment.targetFps
  if (adjustment.mode === 'target') {
    if (durationMs <= 0) throw new Error('Source subtitle span must be positive')
    speedFactor = (adjustment.lastMs - adjustment.firstMs) / durationMs
    offsetMs = adjustment.firstMs / speedFactor - startMs
  }
  if (!Number.isFinite(offsetMs) || !Number.isFinite(speedFactor) || speedFactor <= 0) {
    throw new Error('Timing adjustment must have a finite offset and positive speed factor')
  }
  const transform = (ms: number) => {
    const adjusted = Math.round((ms + offsetMs) * speedFactor)
    if (!Number.isSafeInteger(adjusted)) throw new Error('Adjusted timestamp exceeds the supported range')
    return Math.max(0, adjusted)
  }
  const edits: (Span & { value: string })[] = []
  const adjustedTime = (value: number, source: Span) => {
    const formatted = printTime(value, document.format)
    return document.format === 'vtt' && value < 3_600_000 &&
      document.source.slice(source.from, source.to).split(':').length === 2 ? formatted.slice(3) : formatted
  }
  const cues = document.cues.map((cue) => {
    if (cue.endMs < cue.startMs) throw new Error('Subtitle cue ends before it starts')
    const startMs = transform(cue.startMs)
    const endMs = transform(cue.endMs)
    if (startMs !== cue.startMs) edits.push({ ...cue.start, value: adjustedTime(startMs, cue.start) })
    if (endMs !== cue.endMs) edits.push({ ...cue.end, value: adjustedTime(endMs, cue.end) })
    return { ...cue,
      startMs: startMs === cue.startMs ? startMs : writableTime(startMs, document.format),
      endMs: endMs === cue.endMs ? endMs : writableTime(endMs, document.format) }
  })
  return { output: replaceSpans(document.source, edits), offsetMs, speedFactor, ...timing(cues) }
}

// Match whole stage directions. Capitalization and individual words also occur in dialogue.
const descriptions = new Set([
  'applause', 'beep', 'beeping', 'bell rings', 'breathing', 'cheering', 'chatter', 'clapping',
  'coughing', 'coughs', 'crying', 'door closes', 'door opens', 'door slams', 'engine starts',
  'footsteps', 'gasps', 'groans', 'gunshot', 'gunshots', 'inaudible', 'indistinct chatter',
  'laughing', 'laughs', 'laughter', 'music', 'music continues', 'music playing', 'phone ringing',
  'phone rings', 'ringing', 'screaming', 'screams', 'sighs', 'siren', 'sobbing', 'thunder', 'whispering',
])
const speaker = /^\s*(?:[-–—]\s*)?(>>\s*)?([^:]{1,40}):[ \t]*(?=\S)/

export function cleanSdh(document: Document, speakers: readonly string[] = []) {
  const names = new Set(speakers.map((name) => name.trim().toLowerCase()).filter(Boolean))
  const edits: (Span & { value: string })[] = []
  let markers = 0
  let changed = 0
  let removed = 0
  const newline = document.source.match(/\r\n|\n|\r/)?.[0] ?? '\n'
  for (const cue of document.cues) {
    let hits = 0
    const mark = () => { hits++; return '' }
    const lines = document.format === 'ass' ? cue.raw.split(/\\[Nn]/) : cue.raw.split(/\r\n|\r|\n/)
    const cleaned = lines.map((line) => {
      const before = hits
      const value = line.replace(speaker, (full, explicit, name: string) =>
        explicit || names.has(name.trim().toLowerCase()) ? mark() : full)
        .replace(/^[ \t]*[♪♫]+[ \t]*|[ \t]*[♪♫]+[ \t]*$/g, mark)
        .replace(/\[([^\]]{1,96})\]|\(([^)]{1,96})\)/g, (full, square, paren) => {
          return descriptions.has((square ?? paren).trim().toLowerCase()) ? mark() : full
        })
      return hits === before ? line : value.trim().replace(/[ \t]{2,}/g, ' ')
    })
    if (!hits) continue
    markers += hits
    changed++
    const text = cleaned.filter((line) => line.trim()).join(document.format === 'ass' ? '\\N' : newline)
    const visible = document.format === 'ass' ? text.replace(/\{[^}]*\}/g, '')
      : text.replace(/<\/?(?:b|i|u|font|c|v|lang|ruby|rt)(?:[ .][^>]*)?>/gi, '')
    if (!visible.trim()) {
      removed++
      const from = cue.block.from === 0 && document.source.startsWith('\uFEFF') ? 1 : cue.block.from
      edits.push({ from, to: cue.block.to, value: '' })
    } else {
      edits.push({ ...cue.body, value: text })
    }
  }
  return { output: replaceSpans(document.source, edits), original: document.cues.length, changed, removed, markers }
}

const issueWeights = {
  empty_text: 5, invalid_timing: 5, short_duration: 1, long_line: 0.5, encoding_issue: 2, overlap: 3,
} satisfies Record<QualityIssue['type'], number>

export function scan(document: Document, input: string): QualityReport {
  const issues: QualityIssue[] = []
  const nextStartByIndex = new Map<number, number>()
  const ordered = document.cues.map((cue, index) => ({ startMs: cue.startMs, index }))
    .sort((a, b) => a.startMs - b.startMs || a.index - b.index)
  for (let i = 0; i + 1 < ordered.length; i++) {
    nextStartByIndex.set(ordered[i]!.index, ordered[i + 1]!.startMs)
  }
  document.cues.forEach(({ startMs, endMs, text }, index) => {
    const characters = [...text]
    const preview = characters.length > 100 ? characters.slice(0, 97).join('') + '...' : text
    const add = (type: QualityIssue['type'], description: string) => {
      issues.push({ type, description, index, startMs, endMs, preview })
    }
    if (!text.trim()) { add('empty_text', 'No subtitle text'); return }
    if (startMs >= endMs) add('invalid_timing', 'End time must follow start time')
    if (endMs - startMs < 800) add('short_duration', 'Duration is below 800 ms')
    const lines = text.split('\n')
    if (lines.length > 2) add('long_line', 'Cue has more than two lines')
    lines.forEach((line, i) => {
      if ([...line].length > 42) add('long_line', 'Line ' + (i + 1) + ' exceeds 42 characters')
    })
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFD]/.test(text)) add('encoding_issue', 'Invalid or control character')
    const nextStart = nextStartByIndex.get(index)
    if (nextStart !== undefined && endMs > nextStart) add('overlap', 'Overlaps next cue by ' + (endMs - nextStart) + ' ms')
  })
  const cueCount = document.cues.length
  const penalty = issues.reduce((sum, { type }) => sum + issueWeights[type], 0)
  return { input, format: document.format, cueCount, durationMs: timing(document.cues).durationMs,
    score: cueCount ? Math.max(0, 100 - penalty * 100 / (cueCount * 15)) : 0, issues }
}
