import { Effect } from 'effect'
import { failure, SubtitleParseError } from './errors'
import protocol from '../../../worker_protocol.v1.json'

interface Rect { x: number; y: number; width: number; height: number }
interface Placement { id: number; x: number; y: number; crop?: Rect }
interface Bitmap { width: number; height: number; parts: Uint8Array[]; size: number; received: number; complete: boolean }
export interface Pixels { width: number; height: number; rgba: Uint8Array }
export interface BitmapCue { index: number; startMs: number; endMs: number; pixels(): Pixels }
type Color = readonly [number, number, number, number]

function requireBytes(data: Uint8Array, length: number, context: string) {
  if (data.length < length) throw new Error('Truncated ' + context)
}
const u16 = (data: Uint8Array, at: number) => data[at]! * 256 + data[at + 1]!
const u24 = (data: Uint8Array, at: number) => data[at]! * 65536 + u16(data, at + 1)
const u32 = (data: Uint8Array, at: number) => data[at]! * 16777216 + u24(data, at + 1)
const byte = (n: number) => Math.min(255, Math.max(0, Math.round(n)))

function palette(segment: Uint8Array, previous: Map<number, Color> | undefined): Map<number, Color> {
  requireBytes(segment, 2, 'PGS palette')
  if ((segment.length - 2) % 5) throw new Error('PGS palette has an incomplete entry')
  const entries = new Map(previous)
  for (let i = 2; i < segment.length; i += 5) {
    const y = 1.164 * (segment[i + 1]! - 16)
    const cr = segment[i + 2]! - 128
    const cb = segment[i + 3]! - 128
    entries.set(segment[i]!, [byte(y + 1.793 * cr), byte(y - 0.534 * cr - 0.213 * cb),
      byte(y + 2.112 * cb), segment[i + 4]!])
  }
  return entries
}

function addObject(segment: Uint8Array, objects: Map<number, Bitmap>) {
  requireBytes(segment, 4, 'PGS object')
  const id = u16(segment, 0)
  const flags = segment[3]!
  const first = !!(flags & 0x80)
  let position = 4
  if (first) {
    requireBytes(segment, 11, 'PGS object header')
    const size = u24(segment, 4) - 4
    const width = u16(segment, 7)
    const height = u16(segment, 9)
    if (size < 0 || !width || !height || width * height > protocol.limits.max_frame_pixels) {
      throw new Error('Invalid PGS bitmap dimensions or size')
    }
    objects.set(id, { width, height, size, received: 0, parts: [], complete: false })
    position = 11
  }
  const object = objects.get(id)
  if (!object || object.complete) throw new Error('PGS object continuation has no opening segment')
  object.parts.push(segment.subarray(position))
  object.received += segment.length - position
  object.complete = !!(flags & 0x40)
  if (object.received > object.size || (object.complete && object.received !== object.size)) {
    throw new Error('PGS bitmap length differs from its object header')
  }
}

function composition(segment: Uint8Array) {
  requireBytes(segment, 11, 'PGS presentation')
  const placements: Placement[] = []
  let i = 11
  for (let n = 0; n < segment[10]!; n++) {
    requireBytes(segment, i + 8, 'PGS placement')
    const placement: Placement = { id: u16(segment, i), x: u16(segment, i + 4), y: u16(segment, i + 6) }
    const cropped = segment[i + 3]! & 0x80
    i += 8
    if (cropped) {
      requireBytes(segment, i + 8, 'PGS crop')
      placement.crop = { x: u16(segment, i), y: u16(segment, i + 2),
        width: u16(segment, i + 4), height: u16(segment, i + 6) }
      i += 8
    }
    placements.push(placement)
  }
  return { placements, width: u16(segment, 0), height: u16(segment, 2),
    epoch: (segment[7]! & 0x80) !== 0, paletteId: segment[9]! }
}

function decodeBitmap(object: Bitmap): Uint8Array {
  const data = new Uint8Array(object.size)
  let cursor = 0
  for (const part of object.parts) { data.set(part, cursor); cursor += part.length }
  const pixels = new Uint8Array(object.width * object.height)
  let x = 0
  let y = 0
  for (let i = 0; i < data.length;) {
    let color = data[i++]!
    let run = 1
    if (color === 0) {
      requireBytes(data, i + 1, 'PGS run')
      const command = data[i++]!
      if (command === 0) { y++; x = 0; continue }
      run = command & 0x3f
      if (command & 0x40) { requireBytes(data, i + 1, 'PGS run length'); run = run * 256 + data[i++]! }
      if (command & 0x80) { requireBytes(data, i + 1, 'PGS run color'); color = data[i++]! }
    }
    if (y >= object.height || run < 1 || x + run > object.width) throw new Error('PGS run exceeds bitmap bounds')
    const at = y * object.width + x
    pixels.fill(color, at, at + run)
    x += run
  }
  if (y !== object.height && !(y === object.height - 1 && x === object.width)) {
    throw new Error('PGS bitmap is missing rows')
  }
  return pixels
}

function draw(placed: (Placement & { object: Bitmap; region: Rect })[], entries: Map<number, Color>): Pixels {
  const left = Math.min(...placed.map(({ x }) => x))
  const top = Math.min(...placed.map(({ y }) => y))
  const width = Math.max(...placed.map(({ x, region }) => x + region.width)) - left
  const height = Math.max(...placed.map(({ y, region }) => y + region.height)) - top
  if (width * height > protocol.limits.max_frame_pixels) throw new Error('PGS frame exceeds the pixel limit')
  const rgba = new Uint8Array(width * height * 4)
  const paletteTable = Array<Color | undefined>(256)
  for (const [id, color] of entries) paletteTable[id] = color
  const decoded = new Map<Bitmap, Uint8Array>()
  for (const { object, region, x, y } of placed) {
    let bitmap = decoded.get(object)
    if (!bitmap) {
      bitmap = decodeBitmap(object)
      decoded.set(object, bitmap)
    }
    for (let row = 0; row < region.height; row++) {
      const srcRow = (row + region.y) * object.width + region.x
      const dstRow = (row + y - top) * width + x - left
      for (let column = 0; column < region.width; column++) {
        const color = paletteTable[bitmap[srcRow + column]!]
        if (!color) continue
        const srcAlpha = color[3]
        if (!srcAlpha) continue
        const at = (dstRow + column) * 4
        if (srcAlpha === 255) {
          rgba[at] = color[0]
          rgba[at + 1] = color[1]
          rgba[at + 2] = color[2]
          rgba[at + 3] = 255
          continue
        }
        const under = rgba[at + 3]! * (255 - srcAlpha) / 255
        const alpha = srcAlpha + under
        rgba[at] = byte((color[0] * srcAlpha + rgba[at]! * under) / alpha)
        rgba[at + 1] = byte((color[1] * srcAlpha + rgba[at + 1]! * under) / alpha)
        rgba[at + 2] = byte((color[2] * srcAlpha + rgba[at + 2]! * under) / alpha)
        rgba[at + 3] = byte(alpha)
      }
    }
  }
  return { width, height, rgba }
}

function decodePgs(bytes: Uint8Array): BitmapCue[] {
  const frames: BitmapCue[] = []
  const palettes = new Map<number, Map<number, Color>>()
  const objects = new Map<number, Bitmap>()
  let presentation: ReturnType<typeof composition> | undefined
  let start: number | undefined
  let previous = -1
  let display = 0
  let active: Omit<BitmapCue, 'endMs'> | undefined
  for (let cursor = 0; cursor < bytes.length;) {
    requireBytes(bytes, cursor + 13, 'PGS segment header')
    if (bytes[cursor] !== 0x50 || bytes[cursor + 1] !== 0x47) throw new Error('Invalid PGS magic at byte ' + cursor)
    start ??= u32(bytes, cursor + 2)
    const type = bytes[cursor + 10]!
    const size = u16(bytes, cursor + 11)
    const next = cursor + 13 + size
    requireBytes(bytes, next, 'PGS segment payload')
    const segment = bytes.subarray(cursor + 13, next)
    cursor = next
    if (type === 0x16) {
      presentation = composition(segment)
      if (presentation.epoch) { objects.clear(); palettes.clear() }
    }
    if (type === 0x14) {
      requireBytes(segment, 2, 'PGS palette')
      const id = segment[0]!
      palettes.set(id, palette(segment, palettes.get(id)))
    }
    if (type === 0x15) addObject(segment, objects)
    if (type !== 0x80) continue
    if (start <= previous) throw new Error('PGS display timestamps must be strictly increasing')
    previous = start
    const ms = Math.floor(start / 90)
    if (active) {
      if (ms <= active.startMs) throw new Error('PGS cue has no representable duration')
      frames.push({ ...active, endMs: ms })
      active = undefined
    }
    if (!presentation) throw new Error('PGS display set has no presentation')
    const { placements, width, height, paletteId } = presentation
    if (placements.length) {
      const entries = palettes.get(paletteId)
      if (!entries) throw new Error('PGS display references a missing palette')
      const placed = placements.map((placement) => {
        const object = objects.get(placement.id)
        if (!object?.complete) throw new Error('PGS display references a missing or incomplete bitmap')
        const region = placement.crop ?? { x: 0, y: 0, width: object.width, height: object.height }
        if (!region.width || !region.height || region.x + region.width > object.width
          || region.y + region.height > object.height || placement.x + region.width > width
          || placement.y + region.height > height) throw new Error('PGS object exceeds the composition bounds')
        return { ...placement, object, region }
      })
      active = { index: display, startMs: ms, pixels: () => draw(placed, entries) }
    }
    start = undefined
    presentation = undefined
    display++
  }
  if (start !== undefined) throw new Error('PGS ended in an incomplete display set')
  if (active) throw new Error('PGS final cue has no closing display timestamp')
  return frames
}

export const pgsCues = (bytes: Uint8Array) => Effect.try({
  try: () => decodePgs(bytes),
  catch: (cause) => new SubtitleParseError(failure(cause)),
})

export function vobSubStandard(idx: string): 'NTSC' | 'PAL' {
  const size = /^\s*size:\s*(\d+)x(480|576)\s*$/mi.exec(idx)
  if (!size || Number(size[1]) <= 0) throw new Error('VobSub IDX must declare a valid 480-line or 576-line size')
  return size[2] === '480' ? 'NTSC' : 'PAL'
}

export function dvdFrameTime(value: string): number {
  const match = /^(\d+):([0-5]?\d):([0-5]?\d)(?:\.(\d{1,3}))?$/.exec(value)
  if (!match) throw new Error('Invalid DVD cue timestamp: ' + value)
  // spuunmux writes decimal wall-clock time to its XML.
  const ms = (Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])) * 1000 + Number((match[4] ?? '').padEnd(3, '0'))
  if (!Number.isSafeInteger(ms)) throw new Error('Invalid DVD timestamp range')
  return ms
}
