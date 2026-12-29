import { useEffect, useState } from 'react';
import type { Job } from '$lib/bridge';
import type { Project } from '$lib/project';
import { authoringPhase, encodingProgress } from './disc-progress';
import { opticalJob } from './disc-status';

export function DiscProgress({ job, project }: { job: Job; project?: Project }) {
  const encoding = project && encodingProgress(job, project);
  const [stalled, setStalled] = useState(false);
  const sample = encoding?.fraction;
  useEffect(() => {
    setStalled(false);
    if (!sample) return;
    const timer = window.setTimeout(() => setStalled(true), 7000);
    return () => window.clearTimeout(timer);
  }, [job.id, sample]);
  const authoring = project && (job.kind === 'author' || job.kind === 'proof' ||
    (job.kind === 'burn' && job.progress < 0.8));
  const label = encoding?.title ?? (authoring ? authoringPhase(job) : undefined);
  const fraction = authoring ? sample : opticalJob(job.kind) ? undefined : job.progress;
  return (
    <div className="disc-progress">
      {label && <span>{label}</span>}
      <progress max="1" value={fraction} aria-label={label ?? 'Job progress'} />
      {fraction !== undefined && <span>{Math.floor(fraction * 100)}%</span>}
      {!stalled && encoding?.eta && <span>{encoding.eta}</span>}
    </div>
  );
}
