import { dvdTimestamp, seconds, xml } from './dvd';
import type { Cue } from './subtitles';
import type { VideoChapter } from './video-export';

export interface MovieTrack {
  name: string;
  language: string;
  isDefault: boolean;
  cues: Cue[];
}

export interface Movie {
  title: string;
  chapters: VideoChapter[];
  tracks: MovieTrack[];
  durationUs: number;
}

export const movieFile = (index: number) => 'film-' + String(index + 1).padStart(2, '0');
const clock = (us: number) => dvdTimestamp(us).split('.')[0]!.replace(/^00:/, '');

export function collectionPage(name: string, movies: Movie[]): string {
  const cards = movies.map(({ title, durationUs }, index) => {
    const file = movieFile(index);
    return `<a href="#${file}"><img src="${file}.jpg" alt=""><b>${xml(title)}</b><small>${clock(durationUs)}</small></a>`;
  });
  const screenings = movies.map(({ title, chapters, tracks }, index) => {
    const file = movieFile(index);
    const links = chapters.map(({ label, timeUs }) =>
      `<a href="${file}.mp4#t=${seconds(timeUs)}" data-time="${seconds(timeUs)}"><time>${clock(timeUs)}</time>${xml(label)}</a>`,
    );
    return `<section id="${file}">
      <header><h2>${xml(title)}</h2><a href="#films">All films ↑</a></header>
      <video controls playsinline preload="none" poster="${file}.jpg" src="${file}.mp4"
        aria-label="${xml(title)}" data-subtitles="${xml(JSON.stringify(tracks))}"></video>
      <h3>Chapters</h3><div>${links.join('\n')}</div>
    </section>`;
  });
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${xml(name)}</title>
<style>
:root{color-scheme:dark;font:16px/1.45 system-ui;background:#101214;color:#faf8f4}
body{max-width:66rem;margin:0 auto;padding:clamp(1rem,5vw,4rem);overflow-wrap:anywhere}
h1,h2{font:normal clamp(2rem,5vw,4rem)/1.1 Georgia,serif;margin:0 0 1.5rem}
h2{font-size:clamp(1.75rem,4vw,2.75rem);margin:0}h3,small,time,header a{color:#efc78e}
h3{font-size:.8rem;text-transform:uppercase;letter-spacing:.16em;margin-top:1.5rem}
nav,section div{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,16rem),1fr));gap:1rem}
a{color:inherit;text-decoration:none}a:hover,a:focus-visible{color:#ffdb9c;text-decoration:underline}
nav a{display:grid;grid-template-columns:1fr auto;gap:.65rem;align-items:baseline}
img,video{display:block;width:100%;background:#000;border-radius:.55rem}
img{aspect-ratio:16/9;object-fit:cover;grid-column:1/-1}video{max-height:70vh;aspect-ratio:16/9}
section{margin-top:3rem;border-top:1px solid #393b3c;padding:2rem 0}
header{display:flex;justify-content:space-between;gap:1rem;align-items:center;margin-bottom:1.25rem}
header a{white-space:nowrap}time,small{font-variant-numeric:tabular-nums}time{margin-right:.8rem}
section div a{padding:.65rem 1rem;background:#202326;border-radius:.45rem}
</style></head>
<body id="films"><h1>${xml(name)}</h1><nav aria-label="Films">${cards.join('\n')}</nav>
<main>${screenings.join('\n')}</main>
<script>
const players = document.querySelectorAll('video');
for (const player of players) {
  player.addEventListener('play', () => {
    for (const other of players) if (other !== player) other.pause();
  });
  // Local files may have distinct origins. Build text tracks directly without fetching sidecars.
  player.addEventListener('loadedmetadata', () => {
    if (!window.VTTCue || Array.from(player.textTracks).some(t => t.kind === 'subtitles')) return;
    for (const item of JSON.parse(player.dataset.subtitles)) {
      const track = player.addTextTrack('subtitles', item.name, item.language);
      track.mode = 'hidden';
      for (const cue of item.cues)
        track.addCue(new VTTCue(cue.startUs / 1e6, cue.endUs / 1e6, cue.text));
      track.mode = item.isDefault ? 'showing' : 'disabled';
    }
  }, { once: true });
  for (const link of player.closest('section').querySelectorAll('[data-time]')) {
    link.addEventListener('click', event => {
      event.preventDefault();
      player.currentTime = Number(link.dataset.time);
      player.scrollIntoView({ block: 'nearest' });
      player.play().catch(() => player.focus());
    });
  }
}
</script></body></html>\n`;
}
