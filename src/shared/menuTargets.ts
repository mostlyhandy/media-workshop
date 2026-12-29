import { resolveShot, validSequence } from './menuSequence';
import {
  documentFromConfig,
  collectMenuInvariantViolations
} from './services/menuExperienceDocument';
import { menuLayout } from './menuLayout';
import { dvdRate } from './dvd';
import type { Project } from './project';
import type { MenuTargetContext } from './types/menu.types';
import { compileFilmSafely } from './services/filmCompositionReadModel';
import { filmHasActivePoster, projectChapter } from './services/filmTimeline';

export function menuTargets(project: Project): MenuTargetContext {
  const rate = dvdRate(project.settings.format);
  const films: MenuTargetContext['films'][number][] = [];
  const chapters: MenuTargetContext['chapters'][number][] = [];
  for (const film of project.composition.films) {
    const timeline = compileFilmSafely(film, project.composition.mediaAssets, rate);
    films.push({
      id: film.id,
      name: film.name,
      ordinal: film.discOrder,
      authoredDurationUs: timeline?.authoredDurationUs ?? 0,
      hasPosterFrame: filmHasActivePoster(film),
    });
    if (!timeline) continue;
    chapters.push({
      id: 'start',
      title: film.startChapterLabelOverride ?? 'Start',
      filmId: film.id,
      filmTimeUs: 0,
    });
    for (const chapter of film.chapters) {
      const projection = projectChapter(timeline, chapter);
      if (projection.status === 'active')
        chapters.push({
          id: chapter.id,
          title: chapter.label,
          filmId: film.id,
          filmTimeUs: projection.filmTimeUs,
        });
    }
  }
  return {
    films,
    chapters,
    pages: project.menu.pages.map((page) => ({ id: page.id, name: page.name })),
  };
}

export function menuIssues(project: Project, document = documentFromConfig(project.menu), targets = menuTargets(project)): string[] {
  const issues = collectMenuInvariantViolations(document, targets).map(
    (issue) => issue.message,
  );
  if (document.enabled)
    for (const page of project.menu.pages) {
      const sequence = page.background.sequence;
      if (sequence && !validSequence(sequence)) issues.push(`Check the motion settings on “${page.name}”.`);
      if (sequence?.montage) {
        for (const [index, shot] of (sequence.shots ?? []).entries()) {
          const film = project.composition.films.find(f => f.id === shot.filmId);
          const timeline = film && compileFilmSafely(film, project.composition.mediaAssets, dvdRate(project.settings.format));
          if (!timeline || resolveShot(timeline, shot) == null) {
            issues.push(`Choose a new start for shot ${index + 1} in Motion on “${page.name}”.`);
          }
        }
      }
      if (!sequence?.montage && page.background.filmId && !project.composition.films.some(film => film.id === page.background.filmId))
        issues.push(`Choose a replacement for the missing film background on “${page.name}”.`);
      try {
        menuLayout(page, project.settings.format === 'NTSC' ? 480 : 576);
      } catch (error) {
        issues.push(error instanceof Error ? error.message : String(error));
      }
    }
  return issues;
}
