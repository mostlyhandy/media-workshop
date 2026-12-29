import { xml } from './dvd';
import { resolveMenuNavigationGraph } from './services/menuDirectionalNavigation';
import { DVD_MENU_LIMITS, normalizeHexColor, type MenuPageConfig } from './types/menu.types';

export function menuLayout(page: MenuPageConfig, height: number) {
  if (page.buttons.length > DVD_MENU_LIMITS.maxButtonsPerPage)
    throw new Error('A DVD menu page supports up to 36 buttons.');
  const graph = resolveMenuNavigationGraph(
    page.buttons.map((button) => ({ ...button, slot: 'button', zIndex: button.zIndex ?? 0 })),
  );
  const buttons = page.buttons.map((button, index) => {
    const x0 = Math.floor(button.x / 2) * 2;
    const x1 = Math.ceil((button.x + button.width) / 2) * 2;
    const y0 = Math.floor((button.y * height) / 960) * 2;
    const y1 = Math.ceil(((button.y + button.height) * height) / 960) * 2;
    if (
      ![x0, x1, y0, y1].every(Number.isSafeInteger) ||
      x0 < 0 ||
      y0 < 0 ||
      x1 > 720 ||
      y1 > height ||
      x1 <= x0 ||
      y1 <= y0
    ) {
      throw new Error(`Button "${button.label}" is outside the DVD menu raster.`);
    }
    const focus = normalizeHexColor(button.style.dvdStates.focusedColor, '#ffcc66');
    const select = normalizeHexColor(button.style.dvdStates.activatedColor, '#ff8a3d');
    if (focus === select)
      throw new Error(`Button "${button.label}" needs distinct focus and activation colors.`);
    return {
      id: button.id,
      name: `button${index + 1}`,
      x0,
      x1,
      y0,
      y1,
      focus,
      select,
      shape: button.style.shape,
      radius: button.style.borderRadius,
      navigation: graph[index],
    };
  });
  for (const [index, button] of buttons.entries()) {
    for (const other of buttons.slice(index + 1)) {
      if (
        button.x0 < other.x1 &&
        other.x0 < button.x1 &&
        button.y0 < other.y1 &&
        other.y0 < button.y1
      )
        throw new Error(`Buttons overlap on "${page.name}".`);
    }
  }
  if (
    new Set(buttons.map((button) => `${button.focus}/${button.select}`)).size >
    DVD_MENU_LIMITS.maxStatePalettes
  ) {
    throw new Error(`"${page.name}" exceeds the two DVD state palettes.`);
  }
  return buttons;
}

export function spumuxMenuXml(
  buttons: ReturnType<typeof menuLayout>,
  highlight: string,
  select: string,
): string {
  const name = (id: string | null): string => buttons.find((button) => button.id === id)?.name ?? '';
  return `<subpictures><stream><spu start="00:00:00.00" highlight="${xml(highlight)}" select="${xml(select)}" force="yes">${buttons
    .map((button) => {
      const links = (['up', 'down', 'left', 'right'] as const)
        .map((direction) => `${direction}="${name(button.navigation?.[direction] ?? null)}"`)
        .join(' ');
      return `<button name="${button.name}" x0="${button.x0}" x1="${button.x1}" y0="${button.y0}" y1="${button.y1}" ${links}/>`;
    })
    .join('')}</spu></stream></subpictures>`;
}
