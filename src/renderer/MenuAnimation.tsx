import { entrances, motionNames, pageEntrance } from '$lib/menuMotion';
import { menuEntrances, menuLights, stillMotions } from '$lib/types/menuContract';
import type { MenuBackground } from '$lib/types/menu.types';
import { Icon } from './Icon';

const lightNames = { leak: 'Light leak', dust: 'Dust', prism: 'Prism' };
const moves = {
  still: 'M4 5h18v12H4z',
  zoom_in: 'M4 11h18M16 5l6 6-6 6M4 6v10',
  zoom_out: 'M4 11h18M10 5l-6 6 6 6M22 6v10',
  drift_left: 'M4 11h18M10 5l-6 6 6 6',
  drift_right: 'M4 11h18M16 5l6 6-6 6',
  breathe: 'M5 11a8 8 0 1 1 3 6M5 5v6h6',
  pan_return: 'M3 11h20M8 6l-5 5 5 5m10-10 5 5-5 5',
};

export function MenuAnimation({
  bg,
  change,
  loop,
}: {
  bg: MenuBackground;
  change: (patch: Partial<MenuBackground>) => void;
  loop: boolean;
}) {
  const entry = pageEntrance(bg);
  const still = !bg.sequence?.montage && !bg.video && (bg.imagePath || bg.filmId);
  return (
    <>
      {still && (
        <section>
          <h3>Camera move</h3>
          {bg.sequence?.tracks?.some((t) => t.target === ':camera') && (
            <p>Choosing a move replaces the custom camera path.</p>
          )}
          <div className="camera-moves">
            {stillMotions.map((key) => (
              <button key={key} aria-pressed={bg.motion === key} onClick={() => change({ motion: key })}>
                <svg
                  className="glyph"
                  viewBox="0 0 26 22"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d={moves[key]} />
                </svg>
                {motionNames[key]}
              </button>
            ))}
          </div>
        </section>
      )}
      <section>
        <h3>Moving light</h3>
        <div className="light-effects">
          <button aria-pressed={!bg.light} onClick={() => change({ light: undefined })}>
            <span>
              <Icon name="close" />
            </span>
            Off
          </button>
          {menuLights.map((key) => (
            <button key={key} aria-pressed={bg.light === key} onClick={() => change({ light: key })}>
              <span data-light={key} />
              {lightNames[key]}
            </button>
          ))}
        </div>
      </section>
      <section>
        <h3>Page entrance</h3>
        <div className="actions">
          <label>
            Transition
            <select
              value={bg.entrance ?? ''}
              onChange={(event) =>
                change({ entrance: menuEntrances.find((key) => key === event.target.value) })
              }
            >
              <option value="">Cut</option>
              {menuEntrances.map((key) => (
                <option value={key} key={key}>
                  {entrances[key].name}
                </option>
              ))}
            </select>
          </label>
          {entry && (
            <label>
              Length
              <input
                type="range"
                min="200"
                max="2500"
                step="100"
                value={entry.ms}
                onChange={(event) => change({ entranceMs: Number(event.target.value) })}
              />
              <span>{(entry.ms / 1000).toFixed(1)} s</span>
            </label>
          )}
        </div>
        {loop && entry && <p>The entrance repeats when this page loops.</p>}
      </section>
    </>
  );
}
