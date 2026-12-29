import sharp from 'sharp';
import type { ArtworkPreview } from '$lib/artwork';

// Compare every frame at the same spatial frequency. Ignore the outer
// letterbox area and measure local sharpness independently of global contrast.
export async function measureArtwork(jpeg: Buffer) {
  const pixels = await sharp(jpeg).resize(96, 64, { fit: 'fill' }).removeAlpha().raw().toBuffer();
  const luma = new Float32Array(96 * 64);
  const signature = new Float32Array(12 * 8 * 3);
  let sum = 0, squared = 0, clipped = 0, edges = 0;
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 96; x++) {
      const i = y * 96 + x;
      const tile = (Math.floor(y / 8) * 12 + Math.floor(x / 8)) * 3;
      for (let c = 0; c < 3; c++)
        signature[tile + c] = signature[tile + c]! + pixels[i * 3 + c]! / 64;
      const value = pixels[i * 3]! * .299 + pixels[i * 3 + 1]! * .587 + pixels[i * 3 + 2]! * .114;
      luma[i] = value;
      if (x < 4 || x >= 92 || y < 8 || y >= 56) continue;
      sum += value;
      squared += value * value;
      if (value < 14 || value > 246) clipped++;
      edges += Math.abs(value - 2 * luma[i - 1]! + luma[i - 2]!)
        + Math.abs(value - 2 * luma[i - 96]! + luma[i - 192]!);
    }
  }
  const area = 88 * 48;
  const brightness = sum / area;
  const contrast = Math.sqrt(Math.max(0, squared / area - brightness ** 2));
  if (brightness < 11 || brightness > 248 || clipped / area > .94) return null;
  const quality = 0.5 * Math.min(1, edges / area / 30)
    + 0.3 * Math.min(1, contrast / 56) + 0.2 * (1 - clipped / area);
  return { signature, quality };
}

export type Candidate = NonNullable<Awaited<ReturnType<typeof measureArtwork>>> & {
  preview: ArtworkPreview;
  timeUs: number;
};

function distance(a: Float32Array, b: Float32Array) {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!);
  return sum / a.length;
}

// Greedily reward new views and different parts of the film. Repeated
// footage still competes on quality, even across clip boundaries.
export function artworkPicks(candidates: Candidate[], durationUs: number) {
  const picks: Candidate[] = [];
  while (picks.length < 12) {
    let best: Candidate | undefined;
    let high = -1;
    for (const candidate of candidates) {
      let novelty = 1, spacing = 1;
      for (const pick of picks) {
        novelty = Math.min(novelty, distance(pick.signature, candidate.signature) / 40);
        if (novelty < .25) break;
        spacing = Math.min(spacing, Math.abs(pick.timeUs - candidate.timeUs) / (durationUs / 12));
      }
      if (novelty < .25) continue;
      const score = candidate.quality + .38 * novelty + .25 * spacing;
      if (score > high) {
        high = score;
        best = candidate;
      }
    }
    if (!best) break;
    picks.push(best);
  }
  return picks.map(({ preview }) => preview);
}
