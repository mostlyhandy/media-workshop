import { microseconds as us, type Microseconds } from '$lib/types/filmComposition.types';
import { blockAtFilmTime, type TrimFilmView } from './trimReadModel';
import { frameStepUs } from './trimTimelineGeometry';
import { snapFilmTimeToSourceFrame } from './trimEdgeDrag';

export function sampleAt(view: TrimFilmView, requested: number) {
	const time = us(Math.round(Math.max(0, Math.min(view.authoredDurationUs - 1, requested))));
	const span = view.timeline?.spans.find((s) => s.filmStartUs <= time && time < s.filmEndUs);
	const block = blockAtFilmTime(view, time);
	if (!span || !block) return null;
	return { block, span, time, source: us(span.sourceStartUs + time - span.filmStartUs) };
}

/** Never snap across a removed interval or onto a different piece at a join. */
export function snapPlayhead(view: TrimFilmView, requested: number): Microseconds {
	const sample = sampleAt(view, requested);
	if (!sample) return us(0);
	const { time, span, source, block } = sample;
	if (time === span.filmStartUs) return time;
	return snapFilmTimeToSourceFrame(time, source, block.frameRate, view.authoredDurationUs,
		{ startUs: span.filmStartUs, endUs: span.filmEndUs });
}

export function stepPlayhead(view: TrimFilmView, position: number, direction: -1 | 1): Microseconds {
	const sample = sampleAt(view, position);
	if (!sample) return us(0);
	const { span, block, source, time } = sample;
	if (direction < 0 && time === span.filmStartUs) {
		const previous = sampleAt(view, time - 1);
		if (!previous || !time) return us(0);
		return stepPlayhead(view, previous.time, -1);
	}
	const frame = block.frameRate && block.frameRate > 0 ? 1_000_000 / block.frameRate : frameStepUs(null);
	const index = direction > 0 ? Math.floor((source + 0.5) / frame) + 1 : Math.ceil((source - 0.5) / frame) - 1;
	const target = Math.round(index * frame);
	if (target < span.sourceStartUs) return span.filmStartUs;
	if (target >= span.sourceEndUs) return us(Math.min(view.authoredDurationUs - 1, span.filmEndUs));
	return us(time + target - source);
}
