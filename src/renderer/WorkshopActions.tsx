import { memo, useEffect, useRef, useState, type ComponentProps } from 'react';
import { dvdPreflight } from '$lib/dvd';
import { menuIssues } from '$lib/menuTargets';
import { compositionAuthoredDurationUs } from '$lib/services/filmCompositionEditing';
import type { Project } from '$lib/project';
import { Icon } from './Icon';
import { Modal } from './MediaDesk';

export type Action = {
  label: string;
  hint?: string;
  icon: ComponentProps<typeof Icon>['name'];
  run: () => void;
  disabled?: boolean;
};

export function Actions({ title, items, close, search = false }: {
  title: string; items: Action[]; close: () => void; search?: boolean;
}) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const matches = items.filter(item =>
    (item.label + ' ' + (item.hint ?? '')).toLowerCase().includes(query.trim().toLowerCase()));
  const active = Math.min(index, matches.length - 1);
  useEffect(() => { input.current?.focus(); }, []);
  useEffect(() => {
    if (search) results.current?.children[active]?.scrollIntoView({ block: 'nearest' });
  }, [active, search]);
  const run = (item?: Action) => {
    if (!item || item.disabled) return;
    close();
    item.run();
  };
  return <Modal title={title} close={close}>
    {search && <div className="command-input">
      <Icon name="search" />
      <input ref={input} aria-label="Search commands" placeholder="Search tools, actions and projects"
        role="combobox" aria-controls="command-results" aria-expanded="true"
        aria-activedescendant={active >= 0 ? 'command-' + active : undefined} value={query}
        onChange={e => { setQuery(e.target.value); setIndex(0); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || !matches.length) return;
          if (event.key === 'Enter') { event.preventDefault(); run(matches[active]); }
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setIndex((active + (event.key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length);
          }
        }} />
    </div>}
    <div className="command-list" id="command-results" ref={results} role={search ? 'listbox' : undefined}>
      {matches.map((item, i) => <button key={i} id={'command-' + i} role={search ? 'option' : undefined}
        aria-selected={search ? active === i : undefined} disabled={item.disabled}
        aria-label={item.label} onClick={() => run(item)}>
        <Icon name={item.icon} />
        <span><strong>{item.label}</strong>{item.hint && <small>{item.hint}</small>}</span>
        <Icon name="right" />
      </button>)}
      {!matches.length && <p role="status">No matches. Try a tool or project name.</p>}
    </div>
  </Modal>;
}

function readiness(project: Project) {
  if (!project.composition.films.length) return 'Add videos';
  if (project.composition.mediaAssets.some(a => a.availability !== 'available')) return 'Check originals';
  try {
    dvdPreflight(project);
    return menuIssues(project).length ? 'Check menu' : 'Ready to preview';
  } catch { return 'Review disc plan'; }
}

export const ProjectDetails = memo(function ProjectDetails({ project }: { project: Project }) {
  const seconds = Math.floor(compositionAuthoredDurationUs(project.composition) / 1_000_000);
  const count = project.composition.films.length;
  return <span className="project-history">
    <span>{count} {count === 1 ? 'film' : 'films'} · {Math.floor(seconds / 60)}m {seconds % 60}s · {project.stage}</span>
    <small>{readiness(project)}</small>
  </span>;
});
