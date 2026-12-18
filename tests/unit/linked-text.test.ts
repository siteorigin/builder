/** Sentences with some of their words as buttons (components/LinkedText.tsx): which words each link takes. */
import { beforeAll, describe, expect, it } from 'vitest';
import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const COMPONENT_PATH = '../../src/renderer/src/components/LinkedText';
interface TextLink {
  words: string;
  run?: () => void;
}
let LinkedText: FunctionComponent<{ text: string; links: TextLink[] }>;

beforeAll(async () => {
  LinkedText = (await import(COMPONENT_PATH)).LinkedText;
});

const render = (text: string, links: TextLink[]) =>
  renderToStaticMarkup(createElement(LinkedText, { text, links })).replace(/<button[^>]*>([^<]*)<\/button>/g, '[$1]');
const run = () => {};

describe('LinkedText', () => {
  const TWICE = 'A is still in “Contact”. B is still in “Contact”.';

  it('makes a button of the first time a link’s words occur', () => {
    expect(render('See Site details, then Site details again.', [{ words: 'Site details', run }])).toBe(
      'See [Site details], then Site details again.'
    );
    expect(render('Nothing here.', [{ words: 'Site details', run }])).toBe('Nothing here.');
  });

  it('gives links with the same words one occurrence each, in order (#6841)', () => {
    expect(
      render(TWICE, [
        { words: '“Contact”', run },
        { words: '“Contact”', run }
      ])
    ).toBe('A is still in [“Contact”]. B is still in [“Contact”].');
  });

  it('leaves the words of a link that can’t be followed as text, and the next link its own (#6841)', () => {
    expect(render(TWICE, [{ words: '“Contact”' }, { words: '“Contact”', run }])).toBe(
      'A is still in “Contact”. B is still in [“Contact”].'
    );
    expect(render(TWICE, [{ words: '“Contact”', run }, { words: '“Contact”' }])).toBe(
      'A is still in [“Contact”]. B is still in “Contact”.'
    );
  });
});
