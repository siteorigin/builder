import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { slug } from '../site.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** A front matter field's value, on a line of its own. */
const field = (text, name) => text.match(new RegExp(`^${name}:\\s*(.+)$`, 'm'))?.[1].trim().replace(/^"(.*)"$/, '$1');

/** Each page's title and parent, by slug, from the pages' front matter: a page's address is its parents' and its own. */
const pages = new Map(
  readdirSync(here)
    .filter((n) => n.endsWith('.md'))
    .map((n) => {
      const text = readFileSync(join(here, n), 'utf8');
      return [field(text, 'slug'), { title: field(text, 'title'), parent: field(text, 'parent'), order: Number(field(text, 'order') ?? 0) }];
    })
);

/** The page with slug `s` and its parents, the top one first. */
const trail = (s) => {
  const out = [];
  for (let at = s; at && out.length < 10; at = pages.get(at)?.parent) out.unshift(at);
  return out;
};

export default {
  layout: 'page.njk',
  eleventyComputed: {
    permalink: (data) => `/${trail(data.slug).map(slug).join('/')}/`,
    // Its own pages, in their order, listed under its text.
    children: (data) =>
      [...pages]
        .filter(([, p]) => p.parent === data.slug)
        .sort(([, a], [, b]) => a.order - b.order)
        .map(([s, p]) => ({ title: p.title, url: `/${trail(s).map(slug).join('/')}/` })),
    trail: (data) =>
      trail(data.slug)
        .slice(0, -1)
        .map((s, i, all) => ({ title: pages.get(s)?.title ?? s, url: `/${all.slice(0, i + 1).map(slug).join('/')}/` }))
  }
};
