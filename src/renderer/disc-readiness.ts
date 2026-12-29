import { Result } from 'effect';
import { dvdPreflight, projectDvd } from '$lib/dvd';
import { menuIssues } from '$lib/menuTargets';
import type { Project, Stage } from '$lib/project';

export function missingDvdTools(project: Project, tools: Record<string, boolean>, direct: boolean) {
  const required = ['ffmpeg', 'ffprobe', 'dvdauthor'];
  if (!tools.nativeSubpictures && (project.menu.enabled || project.composition.films.some((film) =>
    film.subtitleStreams.some((stream) => stream.isEnabled),
  ))) required.push('spumux');
  if (direct) required.push('drutil', 'hdiutil');
  const missing = required.filter((tool) => !tools[tool]);
  if ((direct || project.settings.output === 'iso') && !(tools.nativeIso || tools.genisoimage || tools.mkisofs))
    missing.push('mkisofs or genisoimage');
  return missing;
}

type Fix = { stage: Stage } | { capacity: 'DVD-9' } | { settings: true };

function fixFor(project: Project, message: string, direct: boolean): Fix {
  if (message.startsWith('The films are too long')) {
    if (!direct && project.settings.capacity === 'DVD-5' && Result.isSuccess(Result.try({
      try: () => dvdPreflight({ ...project, settings: { ...project.settings, capacity: 'DVD-9' } }),
      catch: String,
    }))) return { capacity: 'DVD-9' };
    return { stage: 'Trim' };
  }
  if (/chapter/i.test(message)) return { stage: 'Chapters' };
  if (/menu/i.test(message)) return { stage: 'Menu' };
  if (/bitrate|capacity/i.test(message)) return { settings: true };
  if (/frame|segment|span/i.test(message)) return { stage: 'Trim' };
  return { stage: 'Content' };
}

export function discReadiness(project: Project, direct: boolean, available?: number, standard = false) {
  const problems: { message: string; fix: Fix }[] = [];
  if (standard && project.settings.audio !== 'PCM')
    problems.push({ message: 'This project uses ' + project.settings.audio + '. Choose PCM in Burn settings to use this edition.', fix: { settings: true } });
  const result = Result.try({
    try: () => direct && available ? projectDvd(project, available).plan : dvdPreflight(project),
    catch: (error) => error instanceof Error ? error.message : String(error),
  });
  if (Result.isFailure(result)) {
    if (result.failure.startsWith('Relink ')) {
      const used = new Set(project.composition.films.flatMap((film) => film.clips.map((clip) => clip.mediaAssetId)));
      const originals = project.composition.mediaAssets.filter((asset) =>
        used.has(asset.id) && asset.availability !== 'available',
      );
      const list = originals.map((asset) => '“' + asset.displayName + '” (' + asset.availability + ')');
      problems.push({ message: 'Relink ' + list.join(', ') + ' in Content.', fix: { stage: 'Content' } });
    } else if (!(direct && !available && result.failure.startsWith('The films are too long'))) {
      problems.push({ message: result.failure, fix: fixFor(project, result.failure, direct) });
    }
  }
  const issues = menuIssues(project);
  if (issues.length) problems.push({ message: issues.join(' '), fix: { stage: 'Menu' } });
  return { problems, plan: Result.isSuccess(result) ? result.success : undefined };
}
