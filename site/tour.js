const play = document.querySelector('#play');
const steps = document.querySelectorAll('[data-step]');
const slides = document.querySelectorAll('[data-slide]');
const caption = document.querySelector('#caption');
const descriptions = [
  'Start with separate films or join them into one movie with chapters.',
  'Use your own footage for the artwork and preview the menu before exporting.',
  caption.textContent,
];
let current = 2;
let timer;
function show(index) {
  current = index;
  for (const slide of slides) slide.hidden = Number(slide.dataset.slide) !== current;
  for (const step of steps) step.setAttribute('aria-pressed', String(Number(step.dataset.step) === current));
  caption.textContent = descriptions[current];
}
function stop() {
  clearInterval(timer);
  timer = undefined;
  play.textContent = '▶';
  play.setAttribute('aria-label', 'Play tour');
}
for (const step of steps) step.onclick = () => { stop(); show(Number(step.dataset.step)); };
play.onclick = () => {
  if (timer) return stop();
  play.textContent = 'Ⅱ';
  play.setAttribute('aria-label', 'Pause tour');
  show(0);
  timer = setInterval(() => {
    show(current + 1);
    if (current === 2) stop();
  }, 4500);
};
document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
