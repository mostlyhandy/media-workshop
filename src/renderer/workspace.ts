import type { Project } from '$lib/project';
import type { CompositionEditOutcome, WorkspaceFilm } from '$lib/types/workspaceComposition.types';

export type Update = (change: (project: Project) => Project, undoable?: boolean) => void;
export type Edit = (change: (composition: Project['composition']) => CompositionEditOutcome) => void;
export type Attempt = (work: () => Promise<void>) => void;

export interface StageProps {
  selectFilm?: (id: string) => void;
  onExport?: () => void;
  useMedia?: (media: import('$lib/types/workspaceComposition.types').WorkspaceMediaAsset) => void;
  chapterToReview?: string;
  reviewChapter: (id: string) => void;
  project: Project;
  film: WorkspaceFilm | undefined;
  update: Update;
  edit: Edit;
  attempt: Attempt;
  report: (message: string) => void;
}

export const displayTime = (us: number): string => {
  const seconds = us / 1_000_000;
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${(seconds % 60).toFixed(3).padStart(6, '0')}`;
};
