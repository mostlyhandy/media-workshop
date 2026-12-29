import type { Job, JobKind } from '$lib/bridge';

const labels: Record<JobKind, [active: string, done: string, stopped: string]> = {
  mp4: ['Exporting MP4', 'MP4 saved', 'MP4 export'],
  collection: ['Creating movie collection', 'Movie collection saved', 'Movie collection export'],
  scenes: ['Finding scene changes', 'Chapter suggestions ready', 'Scene scan'],
  convert: ['Converting video', 'MKV saved', 'Video conversion'],
  extract: ['Extracting DVD title', 'MKV saved', 'DVD extraction'],
  author: ['Preparing DVD files', 'DVD files created', 'DVD authoring'],
  proof: ['Preparing menu preview', 'Menu preview prepared', 'Menu preview'],
  verifyIso: ['Checking ISO file', 'ISO file checked', 'ISO file check'],
  burn: ['Writing and checking DVD', 'DVD written and checked', 'DVD burn'],
  verify: ['Checking disc against ISO', 'Disc matches the ISO', 'Disc check'],
  erase: ['Erasing rewritable disc', 'Disc erased', 'Disc erase'],
  eject: ['Ejecting disc', 'Eject command completed', 'Disc eject'],
};

// The drive tools can write and verify in one call and don't expose a reliable percent.
export function opticalJob(kind: JobKind): boolean {
  return kind === 'burn' || kind === 'verify' || kind === 'erase' || kind === 'eject';
}

export function discStatus(job: Job) {
  const [active, done, stopped] = labels[job.kind];
  const checked = job.kind === 'burn' || job.kind === 'verify';
  const preparing = job.kind === 'burn' && job.progress < 0.8;
  if (job.state === 'running') {
    return {
      title: preparing ? 'Preparing your DVD' : job.kind === 'burn' && job.progress >= 0.9 ? 'Checking the DVD' : active,
      message: opticalJob(job.kind)
        ? job.kind === 'eject'
          ? 'Wait for the drive to release the disc.'
          : 'Keep the drive connected and leave the disc in place.'
        : 'You can follow this task in Job history.',
    };
  }
  if (job.state !== 'done') {
    if (job.kind === 'burn') {
      const reason = job.error ?? '';
      const advice = /drive or disc changed|may contain data|blank DVD|free space|image is too large/i.test(reason)
        ? reason
        : preparing
          ? 'Check your originals and free space, then try again. See Job history for details.'
          : 'Check the disc before using it. To try again, insert a fresh blank DVD.';
      return { title: stopped + ' ' + job.state, message: 'This copy is unconfirmed. ' + advice };
    }
    return {
      title: stopped + ' ' + job.state,
      message: checked
        ? 'This copy is unconfirmed. Check the disc before using it.'
        : 'See Job history for details.',
    };
  }
  if (job.kind === 'collection') return { title: done, message: 'Open index.html in the saved folder to watch your films.' };
  if (job.kind === 'mp4') return { title: done, message: 'Your films are saved together in disc order.' };
  return {
    title: done,
    message: checked
      ? 'If the disc is still in the drive, you can eject it now.'
      : job.kind === 'author'
        ? 'Saved to your computer. Making a physical disc is a separate step.'
        : job.kind === 'verifyIso'
          ? 'This check covers the image file only.'
          : job.kind === 'eject'
            ? 'Wait for the disc to come out before removing it.'
            : 'See Job history for details.',
  };
}

// Jobs are global. Show current work, but never revive an old result on another project.
export function displayJob(latest: Job | undefined, startedId: string | undefined): Job | undefined {
  return latest && (latest.state === 'running' || latest.id === startedId) ? latest : undefined;
}
