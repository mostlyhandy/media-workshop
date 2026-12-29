import { layerLabel, restyle, sameKind } from '$lib/menuLayers';
import type { MenuElement, MenuPageState } from '$lib/types/menu.types';
import { Icon } from './Icon';
import { useEffect, useRef, useState } from 'react';
import type { Project } from '$lib/project';
import { MenuCanvas, titleId } from './MenuCanvas';

// Avoid decoding frames for off-screen pages and the collapsed navigator.
export function PageThumbnail({ page, project }: { page: MenuPageState; project: Project }) {
  const node = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(!!entry?.isIntersecting));
    observer.observe(node.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      className="page-thumb"
      aria-hidden="true"
      ref={node}
      style={{ aspectRatio: project.settings.aspect.replace(':', '/') }}
    >
      {visible && <MenuCanvas mini page={page} project={project} aspect={project.settings.aspect} />}
    </div>
  );
}

interface LayersProps {
  page: MenuPageState;
  selected: string;
  pinned: ReadonlySet<string>;
  select: (id: string) => void;
  pin: (id: string) => void;
}

export function MenuLayers({ page, selected, pinned, select, pin }: LayersProps) {
  const rows = page.elements.toReversed().map(
    (item) =>
      ({
        id: item.id,
        label: layerLabel(item),
        icon:
          item.slot === 'button'
            ? 'button'
            : item.type === 'text'
              ? 'type'
              : item.type === 'image'
                ? 'picture'
                : 'guide',
      }) as const,
  );
  rows.push({ id: titleId, label: page.titleConfig.text || 'Menu title', icon: 'type' });
  return (
    <div className="layer-stack">
      {rows.map(({ id, label, icon }) => (
        <div key={id}>
          <button aria-pressed={selected === id} onClick={() => select(id)} title={label}>
            <Icon name={icon} />
            <span className="truncate">{label}</span>
          </button>
          <button
            title={pinned.has(id) ? 'Unpin on canvas' : 'Pin on canvas'}
            aria-label={'Pin ' + label}
            aria-pressed={pinned.has(id)}
            onClick={() => pin(id)}
          >
            <Icon name="pin" />
          </button>
        </div>
      ))}
    </div>
  );
}

// Existing layers on every page form the project's style library.
export function LayerStyles({
  pages,
  selected,
  apply,
}: {
  pages: MenuPageState[];
  selected: MenuElement;
  apply: (transform: (item: MenuElement) => MenuElement) => void;
}) {
  const choices = pages.flatMap((page) =>
    page.elements
      .filter((item) => item !== selected && sameKind(item, selected))
      .map((item) => ({ item, label: page.name + ' / ' + layerLabel(item) })),
  );
  if (!choices.length) return null;
  return (
    <label>
      Match style
      <select
        value=""
        onChange={(event) => {
          const choice = choices[Number(event.target.value)];
          if (choice) apply((item) => restyle(item, choice.item));
        }}
      >
        <option value="" disabled>
          Choose a layer
        </option>
        {choices.map(({ label }, i) => (
          <option value={i} key={i}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}
