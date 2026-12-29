import type { Job } from '$lib/bridge';
import type { Project } from '$lib/project';
import { filmAuthoredDurationUs } from '$lib/services/filmTimeline';

// Authoring reports milestones, not elapsed work. Only FFmpeg's live media
// clock and speed can support a time estimate, and only for the current film.
export function encodingProgress(job: Job, project: Project) {
  if (job.state !== 'running' || !['author', 'proof', 'burn'].includes(job.kind)) return;
  const progress = job.kind === 'burn' ? job.progress / 0.75 : job.progress;
  const films = [...project.composition.films].sort((a, b) => a.discOrder - b.discOrder);
  const index = Math.round((progress - 0.05) * films.length / 0.65);
  const film = films[index];
  if (!film || Math.abs(progress - (0.05 + 0.65 * index / films.length)) > 0.00001) return;
  const title = 'Encoding ' + film.name;
  const samples = job.logs.slice(-3).map((line) => {
    const match = /\btime=(\d+):(\d+):([\d.]+).*\bspeed=\s*([\d.]+)x/.exec(line);
    if (!match) return;
    return { seconds: Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]), speed: Number(match[4]) };
  });
  const [first, middle, last] = samples;
  const duration = filmAuthoredDurationUs(film) / 1e6;
  if (!last || !(last.seconds > 0 && last.seconds < duration)) return { title };
  const fraction = last.seconds / duration;
  if (project.settings.twoPass || !first || !middle ||
      !(first.seconds < middle.seconds && middle.seconds < last.seconds) ||
      !(last.speed > 0 && last.seconds / last.speed >= 6) ||
      !samples.every((sample) => sample && Math.abs(sample.speed / last.speed - 1) <= 0.15))
    return { title, fraction };
  const remaining = (duration - last.seconds) / last.speed;
  const eta = remaining < 60 ? 'Under a minute' : 'About ' + Math.round(remaining / 60) + ' min';
  return { title, fraction, eta: eta + ' left for this film' };
}

export function authoringPhase(job: Job) {
  const progress = job.kind === 'burn' ? job.progress / 0.75 : job.progress;
  if (progress >= 1) return 'Finishing DVD files';
  if (progress >= 0.95) return 'Creating the ISO image';
  if (progress >= 0.9) return 'Decoding the DVD menu';
  if (progress >= 0.85) return 'Building DVD files';
  if (progress >= 0.75) return 'Rendering the menu';
  return 'Checking the project';
}
