/**
 * The page links in a language's own header or footer (shell.localize): each one to a page with a linked version in that
 * language leads to that version, and words that were the page's title take the version's title. Only what the copied
 * placements hold or show is changed: a link written into a component's own design is every placement's.
 */
import {
  isBinding,
  type GraphNode,
  type InstanceNode,
  type LinkValue,
  type NodeTree,
  type OwnerRef,
  type PageDoc,
  type ProjectState,
  type PropSchema,
  type ScalarPropSchema
} from '@shared/types';
import { labelKeyFor } from '@shared/component-props';
import { languageKey, pageLanguage, siteLanguage, translationPeers } from '@shared/languages';
import { shellLanguages, shellMarkFor } from '@shared/shell-languages';
import { isDraftPage } from './published-state';
import { clone, placedDefaultItems } from './install';
import { itemLinkPairs } from './tree';
import { normalizeScalar } from './values';

export interface ShellTranslation {
  state: ProjectState;
  /** The language the copy is for, as its mark names it. */
  language: string;
  /** The element IDs a page renders, for a link to a section of it. */
  idsOf: (pageId: string) => ReadonlySet<string>;
  /** A placement's default list became its own: what is kept by item ID moves to the new IDs. */
  listsPlaced: (node: InstanceNode, before: Record<string, unknown>) => void;
}

type Values = Record<string, unknown>;
/** A page link's new destination, and the title its words follow. */
interface Retarget {
  link: LinkValue;
  from: string;
  to: string;
}

const words = (v: unknown) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const isRecord = (v: unknown): v is Values => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The version of `page` in `language`. Failing that, the one version whose pages show the copy, among the versions of
 * this part (`marks`): "es-ES" for a copy for "es", unless "es-ES" has one of its own. A draft is left alone unless the page linked now is one: the website has no draft.
 */
function versionIn(state: ProjectState, page: PageDoc, language: string, marks: readonly string[]): PageDoc | undefined {
  const key = languageKey(language);
  const codeOf = (p: PageDoc) => pageLanguage(state.site, p);
  if (languageKey(codeOf(page)) === key) return undefined;
  const peers = translationPeers(state, page).filter((p) => !isDraftPage(state, p) || isDraftPage(state, page));
  const exact = peers.find((p) => languageKey(codeOf(p)) === key);
  if (exact) return exact;
  const shows = (p: PageDoc) => shellMarkFor(marks, codeOf(p), siteLanguage(state.site)) === language;
  // A link to a page that shows the copy already stays: another region's version is no better.
  if (shows(page)) return undefined;
  const served = peers.filter(shows);
  return served.length === 1 ? served[0] : undefined;
}

/** Lead the page links of the copied nodes `ids` of `tree` to their versions in the language. */
export function translateShellLinks(tree: NodeTree, owner: OwnerRef, ids: Iterable<string>, ctx: ShellTranslation) {
  const { state } = ctx;
  const marks = shellLanguages(tree);
  const retarget = (v: unknown): Retarget | undefined => {
    if (!isRecord(v) || v.type !== 'page' || typeof v.target !== 'string' || !Object.hasOwn(state.pages, v.target)) return undefined;
    const page = state.pages[v.target];
    const version = versionIn(state, page, ctx.language, marks);
    if (!version) return undefined;
    const link = { ...(v as unknown as LinkValue), target: version.id };
    // A section the version does not have: the link opens the page at its top.
    if (link.anchor && !ctx.idsOf(version.id).has(link.anchor)) delete link.anchor;
    return { link, from: page.title, to: version.title };
  };
  /** The title `label` takes: when it was the title of the page its link led to, and the version's reads otherwise. */
  const renamed = (label: unknown, to: Retarget): string | undefined =>
    words(label) && words(label) === words(to.from) && words(label) !== words(to.to) ? to.to : undefined;
  /** `title` as a field keeps it, or undefined for one that cannot hold it (over its limit): it keeps its words. */
  const kept = (schema: PropSchema | ScalarPropSchema, title: string): unknown => {
    if (schema.type === 'list' || schema.type === 'table' || schema.type === 'object') return undefined;
    try {
      const value = normalizeScalar(schema, title, state, schema.label);
      return words(value) === words(title) ? value : undefined;
    } catch {
      return undefined;
    }
  };

  /** Rich text, or a table's cells: every run of spans, a link's words taken together however they are formatted. */
  const rich = (value: unknown): boolean => {
    if (Array.isArray(value) && value.length && value.every((s) => isRecord(s) && typeof s.text === 'string')) {
      const spans = value as Array<Values & { text: string }>;
      let changed = false;
      for (let i = 0; i < spans.length;) {
        const was = JSON.stringify(spans[i].link);
        let end = i + 1;
        while (was && end < spans.length && JSON.stringify(spans[end].link) === was) end++;
        const to = retarget(spans[i].link);
        if (to) {
          const run = spans
            .slice(i, end)
            .map((s) => s.text)
            .join('');
          const title = renamed(run, to);
          if (title !== undefined) {
            // The space around the words is the sentence's, not the title's.
            const text = run.slice(0, run.length - run.trimStart().length) + title + run.slice(run.trimEnd().length);
            spans.splice(i, end - i, { ...spans[i], text });
            end = i + 1;
          }
          for (let k = i; k < end; k++) spans[k].link = { ...to.link };
          changed = true;
        }
        i = end;
      }
      return changed;
    }
    if (!value || typeof value !== 'object') return false;
    return Object.values(value).reduce<boolean>((changed, v) => rich(v) || changed, false);
  };

  /** One property's or field's value with its links led on, or undefined while nothing in it changes. */
  const scalar = (schema: ScalarPropSchema | PropSchema, value: unknown): unknown => {
    if (schema.type === 'link') return retarget(value)?.link;
    if (schema.type !== 'richtext' && schema.type !== 'table') return undefined;
    const next = clone(value);
    return rich(next) ? next : undefined;
  };

  /**
   * The changes to a set of values read by `schemas`: a placement's properties, an object's fields or a list item's.
   * `titles` names the fields that may word a link.
   */
  const fields = (
    schemas: Record<string, PropSchema | ScalarPropSchema>,
    read: (key: string) => unknown,
    titles: (key: string) => string[]
  ): Values => {
    const out: Values = {};
    for (const [key, schema] of Object.entries(schemas)) {
      const value = read(key);
      if (value === undefined || isBinding(value)) continue;
      const next = scalar(schema, value);
      if (next === undefined) continue;
      out[key] = next;
      if (schema.type !== 'link') continue;
      const to = retarget(value)!;
      for (const label of titles(key)) {
        if (!Object.hasOwn(schemas, label)) continue;
        const title = renamed(read(label), to);
        const next = title === undefined ? undefined : kept(schemas[label], title);
        if (next !== undefined) out[label] = next;
      }
    }
    return out;
  };

  const instance = (node: InstanceNode) => {
    const def = Object.hasOwn(state.components, node.definitionId) ? state.components[node.definitionId] : undefined;
    if (!def) return;
    const shown = (key: string) => (Object.hasOwn(node.props, key) ? node.props[key] : def.properties[key]?.default);
    Object.assign(
      node.props,
      fields(def.properties, shown, (f) => [labelKeyFor(f)])
    );
    for (const [key, schema] of Object.entries(def.properties)) {
      const value = shown(key);
      if (isBinding(value)) continue;
      if (schema.type === 'object') {
        const whole: Values = { ...schema.default, ...(isRecord(value) ? value : {}) };
        const changes = fields(
          schema.fields,
          (f) => whole[f],
          (f) => [Object.hasOwn(schema.fields, labelKeyFor(f)) ? labelKeyFor(f) : 'label']
        );
        if (Object.keys(changes).length) node.props[key] = { ...clone(whole), ...changes };
      }
      if (schema.type !== 'list' || schema.feed || !Array.isArray(value)) continue;
      const teaser = schema.pageTeaser;
      // The words the design itself shows on an item's link and the field named for it, else the item's title. Words
      // the design shows on another link too are that one's as well, and stay.
      const pairs = itemLinkPairs(def, key, true);
      const titled = (f: string) => {
        const shown = pairs.filter((p) => p.link === f).map((p) => p.text);
        const named = [...shown, labelKeyFor(f)].filter((l) => Object.hasOwn(schema.fields, l));
        const title = teaser?.link === f ? teaser.title : (schema.titleField ?? 'label');
        return (named.length ? named : [title]).filter((l) => !pairs.some((p) => p.text === l && p.link !== f));
      };
      const changes = value.map((item) =>
        isRecord(item) ? fields(schema.fields, (f) => (Object.hasOwn(item, f) ? item[f] : schema.fields[f]?.default), titled) : {}
      );
      if (!changes.some((c) => Object.keys(c).length)) continue;
      let items = value as Values[];
      if (!Object.hasOwn(node.props, key)) {
        // The list the definition gives becomes this placement's own, as editing one of its items would make it.
        const before = { ...node.props, [key]: value };
        items = placedDefaultItems(owner, node, value);
        node.props = { ...node.props, [key]: items };
        ctx.listsPlaced(node, before);
        items = node.props[key] as Values[];
      }
      node.props[key] = items.map((item, i) => (Object.keys(changes[i]).length ? { ...item, ...changes[i] } : item));
    }
  };

  /** A container made one link: its accessible name, or the one piece of text it holds, is the link's words. */
  const card = (node: Extract<GraphNode, { kind: 'element' }>) => {
    const to = retarget(node.link);
    if (!to) return;
    node.link = to.link;
    const aria = renamed(node.ariaLabel, to);
    if (aria !== undefined) node.ariaLabel = aria;
    const only = node.children.length === 1 ? tree.nodes[node.children[0]] : undefined;
    if (only?.kind !== 'text') return;
    const text = renamed(only.text, to);
    if (text !== undefined) only.text = text;
  };

  for (const id of ids) {
    const node = tree.nodes[id];
    if (node.kind === 'instance') instance(node);
    else if (node.kind === 'element') card(node);
    else if (node.kind === 'text') {
      rich(node.text);
      // Plain words that lead somewhere as a whole (a linked heading) are that link's words.
      if (!node.rich && node.link !== undefined) {
        const to = retarget(node.link);
        if (!to) continue;
        node.link = to.link;
        const text = renamed(node.text, to);
        if (text !== undefined) node.text = text;
      }
    }
    else if (node.kind === 'link') {
      const to = retarget(node.link);
      if (!to) continue;
      node.link = to.link;
      const label = renamed(node.label, to);
      if (label !== undefined) node.label = label;
      const aria = renamed(node.ariaLabel, to);
      if (aria !== undefined) node.ariaLabel = aria;
    }
  }
}
