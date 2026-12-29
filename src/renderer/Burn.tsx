import { useEffect, useMemo, useRef, useState } from 'react';
import { dvdCapacity } from '$lib/dvd';
import { dvdMedia } from '$lib/dvd-media';
import type { BurnMethod, Job } from '$lib/bridge';
import { applySourceChecks, type DiscSettings, type Project } from '$lib/project';
import { api } from './browser';
import type { StageProps } from './workspace';
import { Icon } from './Icon';
import { DiscPreview } from './DiscPreview';
import { displayJob, opticalJob } from './disc-status';
import { discReadiness, missingDvdTools } from './disc-readiness';

type Started = { id: string; project?: Project; bytes?: number };
type Sources = Project['composition']['mediaAssets'];

export function Burn({ project, film, update, attempt, report }: StageProps) {
  const [jobs, setJobs] = useState<Job[]>([]);
  const [started, setStarted] = useState<Started>();
  const [choosing, setChoosing] = useState(false);
  const [tools, setTools] = useState<Record<string, boolean>>();
  const [method, setMethod] = useState<BurnMethod>('auto');
  const [drive, setDrive] = useState<string>();
  const [direct, setDirect] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [checks, setChecks] = useState<{ originals: Sources; results?: Sources; error?: string }>();
  const [toolError, setToolError] = useState<string>();
  const settings = useRef<HTMLDetailsElement>(null);
  const running = choosing || jobs.some((job) => job.state === 'running');
  const activity = displayJob(jobs[0], started?.id);
  const ownPlan = !!activity && started?.id === activity.id && project === started.project;
  useEffect(() => {
    let active = true;
    let polling = false;
    const poll = async (): Promise<void> => {
      if (polling) return;
      polling = true;
      try {
        const next = await api.jobs();
        if (!active) return;
        setJobs(next);
      } catch (error) {
        if (active) report('Could not load job history. ' + String(error));
      } finally {
        polling = false;
      }
    };
    void poll();
    const timer = setInterval(poll, 700);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [report, started]);
  useEffect(() => {
    if (!api.desktop) return;
    let active = true;
    setToolError(undefined);
    void api
      .tools()
      .then((tools) => {
        if (active) setTools(tools);
      })
      .catch((error) => {
        if (active) setToolError(String(error));
      });
    return () => {
      active = false;
    };
  }, [refresh]);
  const originals = project.composition.mediaAssets;
  useEffect(() => {
    if (!api.desktop || !originals.length) return;
    let active = true;
    void api.checkSources(project).then(
      (results) => { if (active) setChecks({ originals, results }); },
      (error) => { if (active) setChecks({ originals, error: String(error) }); },
    );
    return () => { active = false; };
  }, [originals, refresh]);
  useEffect(() => {
    if (!direct || !tools?.drutil || running || activity) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const detect = async () => {
      const status = await api.driveStatus().catch(() => '');
      if (!active) return;
      setDrive(status);
      timer = setTimeout(detect, 4000);
    };
    void detect();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [direct, tools?.drutil, running, refresh, activity]);
  const media = drive === undefined ? undefined : dvdMedia(drive);
  const target = media?.ready ? media.target : undefined;
  const available = direct ? (ownPlan ? started?.bytes : target?.bytes) : undefined;
  const checked = checks?.originals === originals ? checks : undefined;
  const prepared = useMemo(
    () => checked?.results ? applySourceChecks(project, originals, checked.results) : project,
    [project, originals, checked],
  );
  const { plan, problems } = useMemo(
    () => discReadiness(prepared, direct, available, api.standardBuild), [prepared, direct, available],
  );
  const videoTarget = direct && plan ? plan.recommendedKbps : project.settings.videoKbps;
  const missing = tools && missingDvdTools(project, tools, direct);
  const checking = !tools || (originals.length > 0 && !checked);
  const ready = api.desktop && !checking && !toolError && !checked?.error && !missing?.length &&
    !problems.length && (!direct || !!target);
  const start = (work: () => Promise<Job | null>, source?: Project): void => {
    if (running) return;
    setChoosing(true);
    attempt(async () => {
      try {
        const job = await work();
        if (!job) return;
        setStarted({ id: job.id, project: source, bytes: available });
        setJobs((previous) => [job, ...previous.filter((item) => item.id !== job.id)]);
        if (opticalJob(job.kind)) setDrive(undefined);
      } finally {
        setChoosing(false);
      }
    });
  };
  const setting = <K extends keyof DiscSettings>(key: K, value: DiscSettings[K]): void =>
    update((current) => ({
      ...current,
      settings: { ...current.settings, [key]: value },
    }));
  const recheck = () => {
    setDrive(undefined);
    setChecks(undefined);
    setTools(undefined);
    setRefresh((value) => value + 1);
  };
  const another = () => {
    setStarted(undefined);
    setDirect(true);
    recheck();
  };
  const isoBurn = activity?.kind === 'burn' && !started?.project;
  const savedIso = activity?.kind === 'author' && started?.project?.settings.output === 'iso';
  const reveal = (job: Job) => (
    <button onClick={() => attempt(() => api.revealOutput(job.id))}>
      <Icon name="inspect" /> {api.macTitleBar ? 'Show in Finder' : 'Show in folder'}
    </button>
  );
  return (
    <div className="stage-stack burn-workspace">
      <section className="disc-plan">
        <h2 className="sr-only">Disc plan</h2>
        <DiscPreview
          project={project}
          film={film}
          update={update}
          plan={direct && !available ? undefined : plan}
          job={activity}
          ownPlan={ownPlan}
          automatic={direct}
          dismiss={() => setStarted(undefined)}
          completion={activity && (
            <>
              {activity.kind === 'author' && activity.output && reveal(activity)}
              {tools?.drutil && (
                <>
                  {activity.kind === 'burn' && ownPlan && (
                    <>
                      <p>Insert a fresh blank DVD to make another copy of this project.</p>
                      <button className="primary" onClick={another}>Burn another copy</button>
                    </>
                  )}
                  {(isoBurn || savedIso) && (
                    <>
                      <p>Choose the same ISO to burn a blank DVD or compare a written disc with the file.</p>
                      <div className="actions">
                        <button disabled={running} onClick={() => start(() => api.optical('burn', method))}>
                          {isoBurn ? 'Burn another copy' : 'Burn saved ISO'}
                        </button>
                        <button disabled={running} onClick={() => start(() => api.optical('verify'))}>
                          Verify disc
                        </button>
                      </div>
                    </>
                  )}
                </>
              )}
            </>
          )}
        >
          {!running && !(direct && activity) && (
            <>
              <div className="output-choice">
                <label>
                  Output{' '}
                  <select
                    aria-label="Output"
                    value={direct ? 'disc' : project.settings.output}
                    onChange={(event) => {
                      const value = event.target.value;
                      setDrive(undefined);
                      if (value === 'disc') setStarted(undefined);
                      setDirect(value === 'disc');
                      if (value === 'folder' || value === 'iso') setting('output', value);
                    }}
                  >
                    {(tools?.drutil || direct) && <option value="disc">Physical DVD</option>}
                    <optgroup label="Save on this computer">
                      <option value="iso">ISO image</option>
                      <option value="folder">DVD folder</option>
                    </optgroup>
                  </select>
                </label>
                <span className="muted">
                  {direct
                    ? 'Write and check a blank DVD.'
                    : project.settings.output === 'iso'
                      ? 'Save one file to burn later.'
                      : 'Save DVD files on this computer.'}
                </span>
              </div>
              {direct && tools?.drutil && (
                <div className="disc-drive" role="status">
                  {target ? (
                    <>
                      <strong><Icon name="check" /> Blank {target.media} · {(target.bytes / 1e9).toFixed(2)} GB</strong>
                      <span>{target.drive}</span>
                      {plan && (
                        <span>Best fit · {(plan.recommendedKbps / 1000).toFixed(2)} Mb/s</span>
                      )}
                    </>
                  ) : !media ? 'Checking for a DVD writer…' : !media.ready && media.message}
                </div>
              )}
              <div className="disc-readiness" role="status">
                {!api.desktop ? (
                  <p>Open the desktop app to make a DVD.</p>
                ) : toolError || checked?.error ? (
                  <p className="warn">Could not check {toolError ? 'installed tools' : 'originals'}. {toolError || checked?.error}</p>
                ) : checking ? (
                  <p>Checking originals and DVD tools…</p>
                ) : (
                  <>
                    {!!missing?.length && <p className="warn">{api.externalBuild && missing.some(tool =>
                      ['ffmpeg', 'ffprobe', 'dvdauthor'].includes(tool))
                      ? 'Open Advanced media tools (⌘ K) and choose FFmpeg + DVD, then restart.'
                      : 'Install ' + missing.join(', ') + ' to continue.'}</p>}
                    {problems.map(({ message, fix }, index) => (
                      <div key={index} className="actions">
                        <span className="warn">{message}</span>
                        {'stage' in fix ? (
                          <button onClick={() => update((value) => ({ ...value, stage: fix.stage }), false)}>
                            Open {fix.stage}
                          </button>
                        ) : 'capacity' in fix ? (
                          <button onClick={() => setting('capacity', fix.capacity)}>Use a dual-layer DVD</button>
                        ) : (
                          <button onClick={() => {
                            if (!settings.current) return;
                            settings.current.open = true;
                            settings.current.scrollIntoView({ block: 'center' });
                          }}>Open DVD settings</button>
                        )}
                      </div>
                    ))}
                    {ready && (
                      <strong><Icon name="check" /> {direct ? 'Ready to burn' : 'Ready to save'} · {project.settings.format} · {project.settings.aspect === '16:9' ? 'Widescreen' : 'Standard 4:3'}</strong>
                    )}
                  </>
                )}
                {api.desktop && (toolError || checked?.error || !!missing?.length || !!problems.length) &&
                  <button onClick={recheck}>Check again</button>}
              </div>
              <div className="disc-actions">
                <button onClick={() => update((value) => ({ ...value, stage: 'Preview' }), false)}>
                  <Icon name="play" />
                  Preview
                </button>
                <button
                  className="primary"
                  disabled={!ready}
                  onClick={() => start(() => direct ? api.burnProject(prepared) : api.author(prepared), project)}
                >
                  <Icon name={direct ? 'disc' : 'save'} />
                  {direct ? 'Burn to disc' : project.settings.output === 'iso' ? 'Create DVD ISO' : 'Save DVD folder'}
                </button>
              </div>
            </>
          )}
        </DiscPreview>
        {project.importedEncoding &&
          (project.importedEncoding.hardware_acceleration ||
            project.importedEncoding.audio_sample_rate !== 48_000 ||
            project.importedEncoding.quality_preset !== 'Balanced') && (
            <p className="feedback muted">
              This export uses software encoding, 48 kHz audio and the bitrates shown below. Your portable
              package keeps the imported encoding preferences.
            </p>
          )}
        <details className="inspector-row disc-settings" ref={settings}>
          <summary>
            DVD settings{' '}
            <span className="muted">
              {project.settings.format} · {project.settings.aspect} · {project.settings.audio} ·{' '}
              {direct ? 'Automatic capacity' : project.settings.capacity}
            </span>
          </summary>
          <p className="feedback muted">
            DVD video is standard definition. Choose NTSC for most North American players or PAL for
            most European players. Use 16:9 for widescreen TVs or 4:3 for older standard TVs.
          </p>
          <div className="actions">
            <label>
              Format{' '}
              <select
                value={project.settings.format}
                onChange={(event) => setting('format', event.target.value as DiscSettings['format'])}
              >
                <option>NTSC</option>
                <option>PAL</option>
              </select>
            </label>
            <label>
              Aspect{' '}
              <select
                value={project.settings.aspect}
                onChange={(event) => setting('aspect', event.target.value as DiscSettings['aspect'])}
              >
                <option>16:9</option>
                <option>4:3</option>
              </select>
            </label>
            <label>
              Audio{' '}
              <select
                value={project.settings.audio}
                onChange={(event) => setting('audio', event.target.value as DiscSettings['audio'])}
              >
                <option disabled={api.standardBuild}>AC3</option>
                <option disabled={api.standardBuild}>MP2</option>
                <option>PCM</option>
              </select>
            </label>
            <label>
              Capacity{' '}
              <select
                disabled={!!direct}
                value={available ? dvdCapacity(available) : project.settings.capacity}
                onChange={(event) => setting('capacity', event.target.value as DiscSettings['capacity'])}
              >
                <option value="DVD-5">DVD-5 · Single layer</option>
                <option value="DVD-9">DVD-9 · Dual layer</option>
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                checked={project.settings.twoPass}
                onChange={(event) => setting('twoPass', event.target.checked)}
              />{' '}
              Two-pass video
            </label>
          </div>
          <h3>Encoding settings</h3>
          <p className="feedback muted">
            Higher video rates keep more detail and use more space. Two passes can improve quality
            but take longer. {api.standardBuild ? 'This edition uses uncompressed stereo PCM. Allow more disc space for audio.'
              : 'AC3 works with most DVD players. PCM uses more space.'}
            {project.settings.audio === 'MP2' && ' Some players cannot play MP2 audio.'}
          </p>
          {plan && (
            <p className="feedback muted">
              Planned video bitrate · {(plan.bitrate / 1_000_000).toFixed(2)} Mb/s
            </p>
          )}
          <div className="actions">
            <label>
              Video target (kb/s){' '}
              <input
                type="number"
                min="1000"
                max="9000"
                step="100"
                disabled={!!direct}
                key={videoTarget}
                defaultValue={videoTarget}
                onBlur={(event) =>
                  setting(
                    'videoKbps',
                    Math.max(1000, Math.min(9000, Math.round(Number(event.target.value)) || 8000)),
                  )
                }
              />
            </label>
            {!direct && plan && project.settings.videoKbps !== plan.recommendedKbps && (
              <button onClick={() => setting('videoKbps', plan.recommendedKbps)}>
                Use best fit · {plan.recommendedKbps} kb/s
              </button>
            )}
            {project.settings.audio !== 'PCM' && (
              <label>
                Audio (kb/s){' '}
                <select
                  value={project.settings.audioKbps}
                  onChange={(event) => setting('audioKbps', Number(event.target.value))}
                >
                  {[128, 160, 192, 224, 256, 320, 384].map((rate) => (
                    <option key={rate}>{rate}</option>
                  ))}
                </select>
              </label>
            )}
          </div>
        </details>
      </section>
      <details className="inspector-row drive-tools">
        <summary>{tools?.drutil ? 'Burn or check an existing ISO' : 'Disc and image tools'}</summary>
        <div className="inline">
          {api.desktop && (
            <button
              disabled={running || !(tools?.['7zz'] || tools?.['7z'] || tools?.tar)}
              onClick={() => start(() => api.verifyIso())}
            >
              Verify existing ISO
            </button>
          )}
          {tools?.drutil && (
            <label>
              Burn method{' '}
              <select value={method} onChange={(event) => setMethod(event.target.value as BurnMethod)}>
                <option value="auto">Automatic</option>
                <option value="drutil">drutil</option>
                {tools.cdrecord && <option value="cdrecord">cdrecord</option>}
              </select>
            </label>
          )}
          {tools?.drutil && (
            <button
              disabled={running}
              onClick={() => {
                setStarted(undefined);
                setDrive(undefined);
                if (direct) setRefresh((value) => value + 1);
                else attempt(async () => setDrive(await api.driveStatus()));
              }}
            >
              Check drive
            </button>
          )}
        </div>
        {api.desktop && tools && !(tools['7zz'] || tools['7z'] || tools.tar) && (
          <p className="feedback">Install 7-Zip to verify an existing ISO.</p>
        )}
        {!tools?.drutil ? (
          <p className="feedback">
            {tools ? 'Optical disc operations require macOS and drutil.' : 'Checking optical tools…'}
          </p>
        ) : (
          <>
            <p className="feedback muted">
              To burn this project, choose Physical DVD above. These tools ask you to choose an existing ISO
              before burning or comparing a disc.
            </p>
            <div className="inline">
              {(['burn', 'verify', 'erase', 'eject'] as const).map((operation) => (
                <button
                  key={operation}
                  disabled={running}
                  onClick={() =>
                    start(() => api.optical(operation, operation === 'burn' ? method : undefined))
                  }
                >
                  {operation === 'burn'
                    ? 'Burn and verify ISO'
                    : operation === 'verify'
                      ? 'Verify disc against ISO'
                      : operation === 'erase'
                        ? 'Erase rewritable disc'
                        : 'Eject disc'}
                </button>
              ))}
            </div>
          </>
        )}
        {drive && <pre>{drive}</pre>}
      </details>
      {!!jobs.length && (
        <section className="panel job-history">
          <div className="panel-bar">
            <h2>
              Job history <span>{jobs.length}</span>
            </h2>
          </div>
          {jobs.map((job) => (
            <details className="inspector-row" key={job.id} open={job.state === 'running' ? true : undefined}>
              <summary>
                <span>
                  {job.kind === 'author'
                    ? 'Author DVD'
                    : job.kind === 'verifyIso'
                      ? 'Verify ISO image'
                      : job.kind === 'proof'
                        ? 'Compile DVD proof'
                        : job.kind.charAt(0).toUpperCase() + job.kind.slice(1)}
                </span>
                <span className={job.error ? 'warn' : 'muted'}>
                  {' '}
                  · {job.state} ·{' '}
                  {opticalJob(job.kind) && job.state !== 'done'
                    ? 'Optical drive'
                    : Math.floor(job.progress * 100) + '%'}
                </span>
              </summary>
              {job.state === 'running' && (
                <div className="inline">
                  <progress
                    max="1"
                    value={opticalJob(job.kind) ? undefined : job.progress}
                    aria-label="Disc job progress"
                  />
                  <button onClick={() => attempt(async () => api.cancel(job.id))}>Cancel job</button>
                </div>
              )}
              {job.error && <p className="feedback warn">{job.error}</p>}
              {job.output && <p className="feedback data">{job.output}</p>}
              {job.state === 'done' && job.output && ['author', 'convert', 'extract', 'mp4', 'collection'].includes(job.kind)
                && activity?.id !== job.id && reveal(job)}
              {!!job.logs.length && <pre>{job.logs.join('\n')}</pre>}
            </details>
          ))}
        </section>
      )}
    </div>
  );
}
