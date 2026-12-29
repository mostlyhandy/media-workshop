import type { MenuElementGeometry } from './utils/menu-geometry';
import { constrainMenuElement } from './utils/menu-geometry';
import { DVD_MENU_LIMITS, menuElementPlane, type MenuElement, type MenuPageState } from './types/menu.types';
import { pageButtons } from './services/menuExperienceDocument';

export function layerLabel(item: MenuElement) {
  if (item.slot === 'button') return item.label;
  if (item.type === 'text') return item.text;
  if (item.type === 'shape') return 'Shape';
  return item.imagePath?.split(/[/\\]/).at(-1) ?? (
    item.mediaSource?.type === 'film_motion' ? 'Film motion' :
      item.mediaSource?.type === 'film_poster' ? 'Film poster' : 'Chapter still'
  );
}

export function sameKind(a: MenuElement, b: MenuElement) {
  if (a.slot === 'button') return b.slot === 'button';
  return b.slot === 'decor' && a.type === b.type && menuElementPlane(a) === menuElementPlane(b);
}

// Styles are snapshots of another project layer. Never transfer navigation,
// thumbnails, source ranges, wording, IDs or geometry with the paint.
export function restyle(target: MenuElement, source: MenuElement): MenuElement {
  if (target.slot === 'button' && source.slot === 'button')
    return { ...target, style: structuredClone(source.style) };
  if (target.slot !== 'decor' || source.slot !== 'decor') return target;
  if (target.type === 'shape' && source.type === 'shape')
    return { ...target, styles: structuredClone(source.styles) };
  if (target.type === 'text' && source.type === 'text')
    return { ...target, styles: structuredClone(source.styles) };
  if (target.type === 'image' && source.type === 'image' && sameKind(target, source))
    return { ...target, frame: source.frame, rotation: source.rotation };
  return target;
}

export function duplicateLayer(page: MenuPageState, item: MenuElement, id: string) {
  const copy = { ...structuredClone(item), id, zIndex: page.elements.length };
  if (copy.slot === 'decor')
    return constrainMenuElement({ ...copy, x: copy.x + 16, y: copy.y + 16 });
  const buttons = pageButtons(page);
  if (buttons.length >= DVD_MENU_LIMITS.maxButtonsPerPage) return;
  // Leave space for PAL and NTSC to expand to whole scanline pairs.
  for (let y = 24; y + copy.height <= 456; y += 4)
    for (let x = 36; x + copy.width <= 684; x += 4) {
      if (buttons.every(b => x + copy.width + 4 <= b.x || x >= b.x + b.width + 4 ||
        y + copy.height + 4 <= b.y || y >= b.y + b.height + 4))
        return { ...copy, x, y, navigation: {} };
    }
}

function snapAxis(start: number, size: number, extent: number, targets: number[], resize: boolean) {
  let distance = 4;
  let guide: number | undefined;
  let delta = 0;
  for (const anchor of resize ? [size] : [0, size / 2, size]) {
    for (const target of targets) {
      const diff = target - (start + anchor);
      if (Math.abs(diff) >= distance || start + size + diff > extent ||
          (resize ? size + diff < 14 : start + diff < 0)) continue;
      distance = Math.abs(diff);
      guide = target;
      delta = diff;
    }
  }
  return { guide, delta };
}

export function snapBox(box: MenuElementGeometry, peers: MenuElementGeometry[], resize: boolean) {
  const x = snapAxis(box.x, box.width, 720, [36, 360, 684,
    ...peers.flatMap(p => [p.x, p.x + p.width / 2, p.x + p.width])], resize);
  const y = snapAxis(box.y, box.height, 480, [24, 240, 456,
    ...peers.flatMap(p => [p.y, p.y + p.height / 2, p.y + p.height])], resize);
  return {
    x: box.x + (resize ? 0 : x.delta),
    y: box.y + (resize ? 0 : y.delta),
    width: box.width + (resize ? x.delta : 0),
    height: box.height + (resize ? y.delta : 0),
    guides: { x: x.guide, y: y.guide },
  };
}
