import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { composeLook } from '$lib/menuStudio';
import { createProject } from '$lib/project';
import { createPage } from '$lib/services/menuExperienceDocument';
import { cinemaLooks, designCollections, originalLooks } from '$lib/types/menuContract';
import { MenuDesigns } from './MenuDesigns';

vi.mock('./browser', () => ({ api: { desktop: false } }));

test('the gallery opens the saved collection and previews only its designs on the current page', () => {
  const project = createProject();
  const page = createPage({ id: 'page', name: 'Summer Stories' });
  const apply = vi.fn();
  const blank = vi.fn();
  for (const looks of [originalLooks, cinemaLooks, ...Object.values(designCollections)]) {
    const markup = renderToStaticMarkup(createElement(MenuDesigns, {
      page: composeLook(page, looks[1]), project, film: undefined, apply, blank, pause: vi.fn(), commit: vi.fn(),
    }, 'Legacy theme'));
    expect(markup).toContain('aria-label="Original designs"');
    expect(markup).toContain('aria-label="Cinema designs"');
    expect(markup).toContain('aria-label="Design collection"');
    expect(markup).toContain('Audition');
    expect(markup).toContain('Surprise me');
    expect(markup).toContain('aria-label="My designs"');
    expect(markup).not.toContain('<dialog');
    expect(markup).toContain('Blank');
    expect(markup).toContain('Legacy theme');
    expect(markup.match(/class="artboard miniature"/g)).toHaveLength(looks.length);
    for (const look of looks) expect(markup).toContain(`aria-label="${look}"`);
  }
  expect(apply).not.toHaveBeenCalled();
  expect(blank).not.toHaveBeenCalled();
});
