/**
 * The structured data of a collection's pages (#1913): the FAQ and contact sections its layouts show, and the
 * Schema.org entity each entry's page is about.
 */
import { describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';
import { archiveGraphScript, documentGraph } from '@generator/structured-data';
import { publishedState } from '@generator/index';
import type { GraphNode, SeoGraph } from '@generator/seo-graph';
import { run, seoSite } from './fixtures/seo-site';

const ROOT = 'https://example.com/studio/';
const SPRING = `${ROOT}blog/spring-pottery-classes/`;

const graphOf = (s: ProjectState, collectionId = 'posts', entryId = 'en_spring') => documentGraph(publishedState(s), { kind: 'entry', collectionId, entryId })!;
const node = (g: SeoGraph, id: string) => g['@graph'].find((n) => n['@id'] === id) as GraphNode | undefined;
const types = (n: GraphNode | undefined) => [n?.['@type']].flat();
const archiveGraph = (s: ProjectState, route = '/blog/'): SeoGraph => {
  const script = archiveGraphScript(publishedState(s), 'posts', route)!;
  return JSON.parse(script.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, ''));
};

describe('FAQ and contact sections in a collection’s layouts', () => {
  const faq: EditOperation = { type: 'node.insert', owner: { kind: 'template', id: 'posts' }, parentId: null, componentId: 'faq.list' } as EditOperation;
  const contact: EditOperation = { type: 'node.insert', owner: { kind: 'template', id: 'posts' }, parentId: null, componentId: 'contact.details' } as EditOperation;

  it('makes an entry’s page an FAQ page with the questions its layout shows', () => {
    const before = graphOf(seoSite().state);
    expect(types(node(before, `${SPRING}#webpage`))).not.toContain('FAQPage');

    const g = graphOf(run(seoSite().state, faq));
    const page = node(g, `${SPRING}#webpage`)!;
    expect(types(page)).toContain('FAQPage');
    const asked = page.mainEntity as Array<{ '@type': string; name: string; acceptedAnswer: { text: string } }>;
    expect(asked.length).toBeGreaterThan(0);
    for (const q of asked) {
      expect(q['@type']).toBe('Question');
      expect(q.name).toBeTruthy();
      expect(q.acceptedAnswer.text).toBeTruthy();
    }
    // The entry is still what its page is about.
    expect(types(node(g, `${SPRING}#blogposting`))).toEqual(['BlogPosting']);
  });

  it('names the contact details an entry’s layout shows as a part of its page', () => {
    const g = graphOf(run(seoSite().state, contact));
    const part = node(g, `${SPRING}#contact`);
    expect(part?.['@type']).toBe('WebPageElement');
    expect(part?.isPartOf).toEqual({ '@id': `${SPRING}#webpage` });
  });

  it('makes a collection’s index an FAQ page too, when its archive layout shows one', () => {
    let s = run(seoSite().state, { type: 'collection.update', collectionId: 'posts', archiveTemplate: 'start' } as EditOperation);
    expect(types(node(archiveGraph(s), `${ROOT}blog/#webpage`))).not.toContain('FAQPage');
    s = run(s, { type: 'node.insert', owner: { kind: 'archive', id: 'posts' }, parentId: null, componentId: 'faq.list' } as EditOperation);
    const page = node(archiveGraph(s), `${ROOT}blog/#webpage`)!;
    expect(types(page)).toEqual(expect.arrayContaining(['CollectionPage', 'FAQPage']));
    expect((page.mainEntity as unknown[]).length).toBeGreaterThan(0);
  });
});
