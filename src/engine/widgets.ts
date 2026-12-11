/**
 * The third-party widgets a site's embeds hold (#5511): a booking calendar's, a review badge's or a newsletter form's
 * markup, with the HTTPS scripts that mount it (shared/embed.ts parseWidget). A widget's scripts run in every visitor's
 * browser on the published website, so only a snippet the author placed runs: each one written as an embed's own
 * address, in a placement on a page, layout or design, or as an embed design's default. The site's copy of the embed
 * reader (generator/embed.ts) knows these snippets and no others, so a snippet that reaches an embed any other way (a
 * collection's field, a design's code) runs nowhere.
 *
 * Adding one, or changing one to another, is also something the assistant never does without the author's say, and a
 * live session's guest never does at all: checked at commit with the form changes (engine/form-routing.ts,
 * main/project/session.ts) and the guest's other limits (engine/guest-edits.ts). Removing one is no change to ask
 * about, and nor is placing a snippet the site already has again: its scripts already run there.
 */
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { isBinding } from '@shared/types';
import { checkEmbedUrl, isEmbedContract, isWidgetPaste, type EmbedSource } from '@shared/embed';
import { allTrees } from './tree';

/** Whether a design is an embed: the theme's, or a copy of it (its provenance names the embed). */
const isEmbedDesign = (def: ComponentDefinition | undefined): def is ComponentDefinition =>
  !!def && (isEmbedContract(def.componentId) || isEmbedContract(def.provenance?.componentId));

/**
 * Every widget snippet the site's embeds hold, by its text as the site's reader looks it up (trimmed), in a fixed
 * order: placements' own addresses and the embed designs' defaults, each that parses as a widget. A bound address is
 * none: its value is known only where the page renders.
 */
export function siteWidgets(state: ProjectState): Map<string, EmbedSource> {
  const found = new Map<string, EmbedSource>();
  const add = (value: unknown) => {
    if (!isWidgetPaste(value)) return;
    const key = value.trim();
    if (found.has(key)) return;
    const check = checkEmbedUrl(value);
    if (check.status === 'ok' && check.source.widget) found.set(key, check.source);
  };
  const components = state.components ?? {};
  for (const def of Object.values(components)) if (isEmbedDesign(def)) add(def.properties?.url?.default);
  for (const { tree } of allTrees(state))
    for (const n of Object.values(tree.nodes ?? {})) {
      if (n.kind !== 'instance' || !n.props || !Object.hasOwn(n.props, 'url')) continue;
      const def = Object.hasOwn(components, n.definitionId) ? components[n.definitionId] : undefined;
      if (isEmbedDesign(def) && !isBinding(n.props.url)) add(n.props.url);
    }
  return new Map([...found].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** A batch's new widget snippets: what each loads, and the change itself, as a grant names it. */
export interface WidgetChange {
  /** Each new snippet's script addresses, in order, so the author reads exactly what will run. */
  added: Array<{ hosts: string[]; scripts: string[] }>;
  /** The same snippets added again (new IDs and all) have the same key. */
  key: string;
}

/**
 * The widget snippets `after` holds that `before` did not, or null when there are none: a widget added, or one changed
 * to another (whether its scripts' sites or only its settings), anywhere an embed holds one.
 */
export function widgetChange(before: ProjectState, after: ProjectState): WidgetChange | null {
  const was = siteWidgets(before);
  const added = [...siteWidgets(after)].filter(([key]) => !was.has(key));
  if (!added.length) return null;
  return {
    added: added.map(([, s]) => ({ hosts: [...s.widget!.hosts], scripts: s.widget!.scripts.map((x) => x.src) })),
    key: `widgets\u0000${JSON.stringify(added.map(([key]) => key))}`
  };
}

/**
 * What a review says of new widgets, in the app's words and never the model's: every script address whole, since a
 * typed yes allows what the question says without the dialog that lists them.
 */
export function widgetText(change: Pick<WidgetChange, 'added'>): string {
  const scripts = [...new Set(change.added.flatMap((w) => w.scripts))];
  const many = change.added.length > 1;
  const plural = scripts.length > 1;
  return `${many ? 'Embedded widgets are' : 'An embedded widget is'} added. ${many ? 'Their' : 'Its'} ${plural ? 'scripts' : 'script'} (${scripts.join(', ')}) ${plural ? 'run' : 'runs'} in every visitor’s browser on the published website.`;
}

/** Why a live session's guest may not make a batch that leaves new widget snippets (widgetChange). */
export const GUEST_WIDGET = 'Only the host can add an embedded widget or change one’s code. Ask them to add it.';
