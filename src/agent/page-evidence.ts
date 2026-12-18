/** Evidence for page questions. Keep counts from the preview separate from the saved fields.
 * The page is untrusted. No arbitrary text, URLs, HTML or instructions from it become tool output. */
import { z } from 'zod';
import { pagesShowing } from '@shared/page-shell';
import { readablePath } from '@shared/routes';
import { VIEWPORT_PRESETS } from '@shared/styles';
import type { ElementRef, PageDoc, ProjectState } from '@shared/types';
import type { ToolHost } from './tool-host';

const count = z.number().int().min(0).max(4096);
const titleMatches = z.array(z.object({ text: z.string().max(128), tag: z.string().regex(/^h[1-6]$/) })).max(20);
const measured = z.object({
  headingMatches: titleMatches.optional().catch(undefined),
  headings: z.record(z.string().regex(/^h[1-6]$/), count),
  linkedHeadings: count,
  blockquotes: count,
  cites: count,
  links: count,
  images: count,
  firstLink: z.object({ text: z.string().max(129), image: z.boolean(), path: z.string().max(512) }).optional()
});
const target = z.object({
  omittedElements: z.never().optional(),
  elements: z.tuple([z.object({ markup: measured })])
});
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Relate heading levels to the saved heading and list titles without sending any preview text.
 * Counts alone cannot show whether the section title and its cards use different levels. */
function matchedHeadingTags(state: ProjectState, page: PageDoc, id: string, html: z.infer<typeof measured>) {
  const node = page.nodes[id];
  const matches = html.headingMatches;
  if (node?.kind !== 'instance' || !matches?.length) return;
  const total = Object.values(html.headings).reduce((sum, n) => sum + n, 0);
  if (total !== matches.length || Object.entries(html.headings).some(([tag, n]) => matches.filter((m) => m.tag === tag).length !== n))
    return;
  const levels = new Map<string, string | null>();
  for (const { text, tag } of matches) levels.set(text, levels.has(text) ? null : tag);
  const properties = state.components[node.definitionId]?.properties ?? {};
  const tags: Array<[string, string[]]> = [];
  const heading = properties.heading;
  if (heading?.type === 'string' && !heading.format) {
    const title = node.props.heading ?? heading.default;
    const tag = typeof title === 'string' && title.trim() && levels.get(title.trim());
    if (tag) tags.push(['heading', [tag]]);
  }
  for (const [key, schema] of Object.entries(properties)) {
    if (schema.type !== 'list' || !schema.titleField || schema.feed || schema.pageTeaser || Object.hasOwn(node.listSources ?? {}, key))
      continue;
    const rows = node.props[key] ?? schema.default;
    if (!Array.isArray(rows) || !rows.length || rows.length > matches.length) continue;
    const field = schema.titleField;
    const names = rows.map((row: unknown) => (object(row) && typeof row[field] === 'string' ? row[field].trim() : ''));
    if (new Set(names).size !== names.length) continue;
    const values = names.map((s) => s && levels.get(s));
    if (values.every((tag): tag is string => !!tag)) tags.push([key + '.' + field, values]);
  }
  return tags.length ? Object.fromEntries(tags) : undefined;
}

/** Alternative text can be in the project before anyone supplies a file. Ignore dynamic bindings. */
export function imageAssignments(state: ProjectState, page: PageDoc, id: string) {
  const node = page.nodes[id];
  if (node?.kind !== 'instance') return;
  const def = state.components[node.definitionId];
  const slots: unknown[] = [];
  for (const [key, prop] of Object.entries(def?.properties ?? {})) {
    const v = node.props[key] ?? prop.default;
    if (prop.type === 'image') slots.push(v);
    if (prop.type === 'list' && !prop.feed && !prop.pageTeaser && !Object.hasOwn(node.listSources ?? {}, key) && Array.isArray(v)) {
      for (const [sub, f] of Object.entries(prop.fields))
        if (f.type === 'image') for (const row of v) if (object(row)) slots.push(row[sub] ?? f.default);
    }
  }
  if (!slots.length || !slots.every((s) => object(s) && (s.assetId === null || typeof s.assetId === 'string'))) return;
  return { slots: slots.length, assigned: slots.filter((s) => object(s) && s.assetId).length };
}

/** A bounded read of the same page at desktop width. Leave missing measurements unknown. */
export async function pageEvidence(state: ProjectState, page: PageDoc, host: ToolHost, revision: number) {
  const headers = state.site.shell.header.rootIds.filter((id) => pagesShowing(state, 'header', id).some((p) => p.id === page.id));
  const header = headers.length === 1 ? headers[0] : undefined;
  // The inspection accepts twenty targets. Never describe an unmeasured section as empty.
  const nodes = page.rootIds.slice(0, header ? 19 : 20);
  const targets: ElementRef[] = nodes.map((nodeId) => ({ owner: { kind: 'page', id: page.id }, nodeId, instancePath: [] }));
  if (header) targets.push({ owner: { kind: 'shell', id: 'header' }, nodeId: header, instancePath: [] });
  const result: {
    sections: Record<string, unknown>;
    headingTags: Map<string, Record<string, string[]>>;
    siteNameLink?: { label: string; route: string; hasImage: boolean };
  } = {
    sections: {},
    headingTags: new Map()
  };
  if (!targets.length) return result;
  const width = VIEWPORT_PRESETS.desktop;
  const report: unknown = await host.inspectLayout(page.id, width, { targets, markup: true }).catch(() => null);
  if (
    host.revision() !== revision ||
    !object(report) ||
    report.error ||
    report.viewportWidth !== width ||
    report.runtimeErrorCount !== 0 ||
    !Array.isArray(report.targets) ||
    report.targets.length !== targets.length
  )
    return result;
  const readings = report.targets.map((r) => target.safeParse(r).data?.elements[0].markup);
  for (const [i, id] of nodes.entries()) {
    const html = readings[i];
    if (!html) continue;
    const { headings, linkedHeadings, blockquotes, cites, images, links } = html;
    result.sections[id] = { headings, linkedHeadings, blockquotes, cites, images, links };
    const tags = matchedHeadingTags(state, page, id, html);
    if (tags) result.headingTags.set(id, tags);
  }
  const link = header && readings[nodes.length]?.firstLink;
  if (header && link) {
    const n = state.site.shell.header.nodes[header];
    const name = n?.kind === 'instance' && typeof n.props.siteName === 'string' ? n.props.siteName : state.site.name;
    const destination = Object.values(state.pages).find((p) => p.route === readablePath(link.path));
    if (destination && link.path.startsWith('/') && name.trim() && name.trim().length <= 128 && link.text === name.trim())
      result.siteNameLink = { label: name, route: destination.route, hasImage: link.image };
  }
  return result;
}
