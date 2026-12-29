import { useState } from 'react';
import { captureDesign, decodeDesigns, type MenuDesign } from '$lib/creativeMenu';
import type { MenuPageState } from '$lib/types/menu.types';
import { Icon } from './Icon';

const storageKey = 'disc-composer-menu-designs-v1';
function readDesigns() {
  try {
    return decodeDesigns(JSON.parse(localStorage.getItem(storageKey) ?? '[]'));
  } catch {
    return null;
  }
}

export function PersonalDesigns({ page, choose }: { page: MenuPageState; choose: (design: MenuDesign) => void }) {
  const [designs, setDesigns] = useState(readDesigns);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [removing, remove] = useState<string>();
  if (!designs) return <p role="alert">Your saved designs couldn’t be read. They haven’t been changed.</p>;
  const store = (next: readonly MenuDesign[]) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
      setDesigns(next);
      setError('');
      remove(undefined);
      setName('');
    } catch {
      setError('Couldn’t save your library. Check available storage and try again.');
    }
  };
  return (
    <div className="personal-designs">
      <form onSubmit={(event) => {
        event.preventDefault();
        if (!name.trim()) return;
        if (designs.some((item) => item.name.toLowerCase() === name.trim().toLowerCase()))
          return setError('Choose a different name. This design already exists.');
        store([captureDesign(page, name), ...designs]);
      }}>
        <label>Design name
          <input value={name} maxLength={48} placeholder="e.g. Sunday matinee"
            onChange={(e) => setName(e.target.value)} />
        </label>
        <button disabled={!name.trim()}><Icon name="save" />Save design</button>
        <p>Reuse this style on this device. Text, artwork and footage stay with the project.</p>
      </form>
      {error && <p role="alert">{error}</p>}
      {designs.map((item) => (
        <div key={item.name} className="personal-design">
          {removing === item.name ? (
            <>
              <strong className="truncate">Delete {item.name}?</strong>
              <button className="subtle" onClick={() => remove(undefined)}>Keep</button>
              <button className="danger" onClick={() => store(designs.filter((d) => d !== item))}>Delete</button>
            </>
          ) : (
            <>
              <button className="personal-choice" aria-label={'Audition ' + item.name} onClick={() => choose(item)}>
                <span className="design-swatches" aria-hidden="true">
                  <i style={{ backgroundColor: item.background.color }} />
                  <i style={{ backgroundColor: item.background.accent ?? item.buttons[0]?.style.backgroundColor }} />
                  <i style={{ backgroundColor: item.title.color }} />
                </span>
                <strong className="truncate">{item.name}</strong>
                <small>{item.background.look ?? 'Custom'}{item.montage && ' · Montage'}</small>
              </button>
              <button className="icon-key" aria-label={'Delete ' + item.name} onClick={() => remove(item.name)}>
                <Icon name="trash" />
              </button>
            </>
          )}
        </div>
      ))}
    </div>
  );
}
