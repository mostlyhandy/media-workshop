import { useState, type CSSProperties, type ReactNode } from 'react';
import { Icon } from './Icon';
import { Artwork, DiscFace, JewelCase, useCasePreview } from './JewelCase';
import { ProjectName } from './ProjectName';
import type { Job } from '$lib/bridge';
import type { dvdPreflight } from '$lib/dvd';
import { filmAuthoredDurationUs } from '$lib/services/filmTimeline';
import { discStatus, opticalJob } from './disc-status';
import { DiscProgress } from './DiscProgress';
import type { StageProps } from './workspace';

type DiscProps = Pick<StageProps, 'project' | 'film' | 'update'> & {
  children: ReactNode;
  plan?: ReturnType<typeof dvdPreflight>;
  job?: Job;
  ownPlan: boolean;
  automatic: boolean;
  completion?: ReactNode;
  dismiss: () => void;
};

function runtime(us: number): string {
  const seconds = Math.round(us / 1_000_000);
  const hours = Math.floor(seconds / 3600);
  const two = (n: number) => String(n).padStart(2, '0');
  return (hours ? hours + ':' : '') + two(Math.floor(seconds / 60) % 60) + ':' + two(seconds % 60);
}

function estimate(bytes: number): string {
  return bytes < 100_000_000
    ? Math.ceil(bytes / 1_000_000) + ' MB'
    : Number((bytes / 1e9).toFixed(2)) + ' GB';
}

export function DiscPreview({
  project, film, update, children, plan, job, ownPlan, automatic, completion, dismiss,
}: DiscProps) {
  const [flipped, setFlipped] = useState(false);
  const films = [...project.composition.films].sort((a, b) => a.discOrder - b.discOrder);
  const count = films.length + (films.length === 1 ? ' film' : ' films');
  const running = job?.state === 'running';
  const status = job && discStatus(job);
  // A picked ISO or an operation on the drive can have nothing to do with this project.
  const projectDisc = !job || ownPlan;
  const reverse = job ? running || job.state !== 'done' : flipped;
  const fill = plan && projectDisc ? plan.estimatedBytes / plan.discBytes : 0;
  const edge = Math.sqrt(0.35 ** 2 + (0.945 ** 2 - 0.35 ** 2) * fill);
  const checking = job?.kind === 'verify' || job?.kind === 'verifyIso';
  const flip = () => setFlipped((value) => !value);
  const flipLabel = reverse ? 'Show cover' : 'Flip disc';
  const { color, cover, chooseCover, palette } = useCasePreview(project);
  const artwork = projectDisc ? (films.find((item) => item.id === cover) ?? film) : undefined;
  const [title, caption] = projectDisc
    ? [project.name, job?.kind === 'burn' ? 'Physical DVD' : 'Project files']
    : opticalJob(job.kind)
      ? ['Optical disc', 'Optical drive']
      : job.kind === 'verifyIso'
        ? ['ISO file', 'Selected ISO']
        : job.kind === 'convert' || job.kind === 'extract'
          ? ['MKV file', 'Video export']
          : ['mp4', 'collection'].includes(job.kind)
            ? ['Digital export', 'Project files']
            : ['DVD files', 'DVD files'];
  const activity = running ? (job.kind === 'eject' ? 'eject' : checking ? 'check' : 'work') : 'idle';

  return (
    <div className="disc-workspace">
      <div
        className="disc-table"
        data-activity={activity}
        data-side={reverse ? 'back' : 'front'}
        style={{ '--disc-edge': 100 * edge + '%' } as CSSProperties}
      >
        <JewelCase color={color}>
          <button
            className="disc-object"
            onClick={flip}
            disabled={!!job}
            aria-label={job ? status?.title : 'Reflective side'}
            aria-pressed={reverse}
            onPointerMove={(e) => {
              if (e.pointerType === 'touch' || job) return;
              const rect = e.currentTarget.getBoundingClientRect();
              const ratio = (e.clientX - rect.left) / rect.width - 0.5;
              e.currentTarget.style.setProperty('--glint', ratio * 100 + '%');
              e.currentTarget.style.setProperty('--shine', ratio * 40 + 'deg');
            }}
            onPointerLeave={(e) => {
              e.currentTarget.style.removeProperty('--glint');
              e.currentTarget.style.removeProperty('--shine');
            }}
          >
            <DiscFace project={project} title={title} artwork={artwork} />
            <span className="disc-face disc-reverse" aria-hidden="true">
              <span className="disc-foil" />
              <span className="disc-tracks" />
              {fill > 0 && <span className="disc-band" />}
              <span className="disc-light" />
              <span className="disc-ring" />
              <span className="disc-lacquer" />
              <span className="disc-hub" />
            </span>
          </button>
        </JewelCase>
        <div className="disc-options">
          {job ? (
            <span className="disc-side-label">{caption}</span>
          ) : (
            <button className="disc-flip" onClick={flip}>
              <Icon name="flip" />
              {flipLabel}
            </button>
          )}
          {!job && palette}
        </div>
      </div>
      <div className="disc-info">
        {job && status ? (
          <div className="disc-job" data-job={job.kind} data-state={job.state}>
            <div role="status">
              <h3>{status.title}</h3>
              <p>{status.message}</p>
            </div>
            {running && <DiscProgress job={job} project={ownPlan ? project : undefined} />}
            {job.error && !status.message.includes(job.error) && <p className="disc-path warn">{job.error}</p>}
            {job.output && <p className="disc-path">{job.output}</p>}
            {job.state === 'done' && completion}
            {!running && <button onClick={dismiss}>Back to disc plan</button>}
          </div>
        ) : (
          <>
            <ProjectName project={project} update={update} />
            <p className="disc-description">
              {count}
              {plan && ' · ' + runtime(plan.duration * 1e6)} · {project.menu.enabled ? 'Menu on' : 'Menu off'}
            </p>
            <div
              className="disc-films"
              role="group"
              aria-label="Films in playback order. Select a film to preview it on the cover."
            >
              {films.map((item, index) => (
                <button
                  key={item.id}
                  aria-pressed={artwork?.id === item.id}
                  title={'Preview ' + item.name + ' on the disc'}
                  onClick={() => {
                    chooseCover(item.id);
                    setFlipped(false);
                  }}
                >
                  <span className="disc-index">{index + 1}</span>
                  <Artwork project={project} film={item} />
                  <span className="disc-name">
                    <span>{item.name}</span>
                    {artwork?.id === item.id && (
                      <small>
                        <Icon name="picture" />
                        Cover
                      </small>
                    )}
                  </span>
                  <time>{runtime(filmAuthoredDurationUs(item))}</time>
                </button>
              ))}
            </div>
            {plan && (
              <div className="disc-capacity">
                <div className="panel-bar">
                  <strong>
                    {plan.estimatedBytes <= plan.discBytes ? (
                      <>
                        <Icon name="check" />
                        Estimated fit
                      </>
                    ) : (
                      'Over capacity'
                    )}
                  </strong>
                  <span>
                    {estimate(plan.estimatedBytes)} of {estimate(plan.discBytes)}
                  </span>
                </div>
                <meter
                  min="0"
                  max={plan.discBytes}
                  value={plan.estimatedBytes}
                  aria-label="Estimated DVD space used"
                />
                {plan.bitrate < (automatic ? 9000 : project.settings.videoKbps) * 1000 && (
                  <p className="warn">
                    Video bitrate reduced to fit DVD limits. The picture may look softer.
                  </p>
                )}
              </div>
            )}
          </>
        )}
        {children}
      </div>
    </div>
  );
}
