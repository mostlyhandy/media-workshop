import { useEffect, useState } from 'react';
import type { Job } from '$lib/bridge';
import type { Project } from '$lib/project';
import { api } from './browser';

type Request = { project: Project; job?: Job; error?: string };
type Playback = { project: Project; page: string; url?: string; error?: string };

// Changing stages unmounts Preview. Rejoin only a test started for this composition.
const pending = new WeakMap<Project['composition'], Request>();

export function useMenuProof(project: Project, page?: string) {
  const [request, setRequest] = useState<Request | undefined>(() => pending.get(project.composition));
  const [playback, setPlayback] = useState<Playback>();
  const source = request?.project;
  const current = source?.composition === project.composition && source.menu === project.menu &&
    source.settings === project.settings ? request : undefined;
  const job = request?.job;
  const running = job?.state === 'running' ? job.id : undefined;
  const busy = !!running || (!!request && !job && !request.error);

  const compile = async () => {
    setPlayback(undefined);
    setRequest({ project });
    try {
      const next = { project, job: await api.proof(project) };
      if (next.job.state === 'running') pending.set(project.composition, next);
      setRequest(next);
    } catch (error) {
      setRequest({ project, error: String(error) });
    }
  };

  // Keep tracking the requested job while the remote moves between menus and films.
  useEffect(() => {
    if (!running || !source) return;
    let active = true;
    let timer: number;
    const poll = async () => {
      try {
        const next = (await api.jobs()).find((item) => item.id === running);
        if (!active) return;
        if (next?.state !== 'running' && pending.get(source.composition)?.job?.id === running)
          pending.delete(source.composition);
        if (!next) {
          setRequest({ project: source, error: 'The menu test is missing from job history.' });
          return;
        }
        setRequest({ project: source, job: next });
        if (next.state !== 'running') return;
      } catch (error) {
        if (!active) return;
        setRequest((value) => value && { ...value, error: String(error) });
      }
      timer = window.setTimeout(poll, 700);
    };
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [running, source]);

  useEffect(() => {
    if (!api.desktop || !page || !project.menu.enabled || busy || (current && current.job?.state !== 'done'))
      return;
    let active = true;
    void api.proofMedia(project, page).then(
      (url) => {
        if (!active) return;
        setPlayback({
          project, page, url: url ?? undefined,
          error: !url && current ? 'The encoded menu is unavailable. Compile the proof again.' : undefined,
        });
      },
      (error) => { if (active) setPlayback({ project, page, error: String(error) }); },
    );
    return () => { active = false; };
  }, [project, page, busy, current]);

  const media = playback?.project === project && playback.page === page ? playback : undefined;
  const error = (busy ? request?.error : current?.error) ?? (current?.job && !busy && current.job.state !== 'done'
    ? current.job.error ?? 'Menu test ' + current.job.state + '.'
    : media?.error);
  return {
    busy, compile, error, job: busy ? job : undefined, source: current ? project : source,
    url: busy || error ? undefined : media?.url,
    playbackFailed: () => {
      if (media) setPlayback({ project, page: media.page, error: 'Cannot play the encoded menu. Compile the proof again.' });
    },
  };
}
