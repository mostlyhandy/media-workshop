import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { createProject } from '$lib/project';
import { asset, clip, composition, film } from '$lib/test/compositionFixture';
import type { FilmComposition } from '$lib/types/workspaceComposition.types';
import { Content } from './Content';

vi.mock('./browser', () => ({ api: { desktop: true } }));

function show(composition: FilmComposition, position = 0) {
  return renderToStaticMarkup(createElement(Content, {
    project: { ...createProject(), composition },
    film: composition.films[position],
    edit: vi.fn(), update: vi.fn(), selectFilm: vi.fn(), attempt: vi.fn(), report: vi.fn(),
    reviewChapter: vi.fn(), useMedia: vi.fn(),
  }));
}

it('orders real film buttons and exposes only the selected film’s clips and audio', () => {
  const movies = composition([asset('a'), asset('b', { audioStreamCount: 0 })], [
    film('One', [clip('one', 'a')]),
    film('Two', [{ ...clip('two', 'b'), selectedAudioStreamIndex: null }]),
  ]);
  const markup = show(movies, 1);
  expect(markup.match(/aria-pressed="(true|false)"/g)).toEqual(['aria-pressed="false"', 'aria-pressed="true"']);
  expect(markup).toContain('aria-label="Film name" value="Two"');
  expect(markup).toContain('aria-label="Scrub film"');
  expect(markup).toContain('aria-label="Estimated DVD space used"');
  expect(markup).not.toContain('Audio track for clip');
  expect(markup).not.toContain('Separate clips into films');
  expect(show(movies)).toContain('Audio track for clip 1');
});

it('keeps unused originals accessible when the last film is removed', () => {
  const markup = show(composition([asset('a')], []));
  expect(markup).toContain('class="organizer-sources" open=""');
  expect(markup).toContain('Use as film');
  expect(markup).toContain('Use in workshop');
  expect(markup).not.toContain('class="film-strip"');
});

it('shows the split action and source warnings on a multi-clip film', () => {
  const markup = show(composition([asset('a'), asset('b', { availability: 'missing' })],
    [film('Together', [clip('one', 'a'), clip('two', 'b')])]));
  expect(markup).toContain('Separate clips into films');
  expect(markup).toContain('class="film-detail" open=""');
  expect(markup).toContain('Relink folder');
  expect(markup).not.toContain('Combine films');
});
