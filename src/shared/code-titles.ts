/**
 * What a code component's source shows as a page's title, its H1 (#6420), read from the markup alone and never run.
 * A theme writes a heading's level as a property (`<svelte:element this={headingLevel}>`, or a branch per level,
 * `{#if headingLevel === 'h1'}<h1>`), and its words as one property or several (a sentence in three lines, a title with
 * a word marked after it). A heading whose level the source works out some other way is not read as one.
 */
import type { ComponentDefinition } from './types';
import { closeOf, markupTags } from './code-text';

/** One heading of the source that can be an H1. */
export interface CodeTitle {
  /** The property that makes it an H1 while it holds `h1`; none for one that always is. */
  level?: string;
  /** The properties whose words it shows, in order. Empty when the source writes or works out its words itself. */
  props: string[];
  /** The words the source writes in it, when it shows nothing else. */
  text?: string;
  /** The declared part it is, which a placement may hide. */
  part?: string;
  /** It shows the title of an item of a list (`{item.title}`). */
  item: boolean;
}

export interface CodeTitles {
  titles: CodeTitle[];
  /** The items' titles take the section's own level while its heading is empty: the first one then leads. */
  lead?: { level: string; heading: string };
}

type Source = Pick<ComponentDefinition, 'kind' | 'source' | 'properties'>;

/** `{#if headingLevel === 'h1'}` or an `{:else if …}` of its kind: the one last opened says the level a tag is for. */
const LEVEL_BRANCH = /\{(?:#if|:else if)\s+([\w$]+)\s*===\s*['"]h([1-6])['"]\s*\}/g;
/** A level one below a section's own, or the same while it has no heading, as catalogue themes work it out for items. */
const BELOW_HEADING = /\.exec\(([\w$]+)\)\?\.\[1\] \?\? \d\) \+ \(has\(([\w$]+)\) \? 1 : 0\)/;
/** The same, written as a choice: `has(heading) ? … : headingLevel`. */
const OR_OWN_LEVEL = /\$derived\(has\(([\w$]+)\) \? [^;\n]* : ([\w$]+)\);/;

function readTitles(def: Source): CodeTitles {
  const source = (def.source ?? '').replace(/<!--[\s\S]*?-->/g, (c) => ' '.repeat(c.length));
  const own = (name: string, ...types: string[]) =>
    Object.hasOwn(def.properties, name) && types.includes(def.properties[name].type) ? name : undefined;
  const named = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].flatMap((m) => own(m[1], 'string', 'richtext') ?? []);
  const titles: CodeTitle[] = [];
  const tags = markupTags(source, true);
  tags.forEach((tag, i) => {
    let level: string | undefined;
    if (tag.name === 'svelte:element') {
      level = own(/\sthis=\{\s*([\w$]+)\s*\}/.exec(tag.text)?.[1] ?? '', 'enum', 'string');
      if (!level) return;
    } else if (tag.name === 'h1') {
      const branch = [...source.slice(0, tag.at).matchAll(LEVEL_BRANCH)].at(-1);
      level = branch?.[2] === '1' ? own(branch[1], 'enum', 'string') : undefined;
    } else return;
    const close = closeOf(tags, i);
    if (close === undefined) return;
    // The words its elements mark as a property's, and the ones shown between them; an attribute's value is neither.
    const inside = tags.filter((t) => t.at >= tag.at && t.at < close);
    const between = inside.map((t, k) => source.slice(t.end, inside[k + 1]?.at ?? close));
    let props = inside.flatMap((t, k) => [
      ...named(t.text, /\sdata-so-text=\{\s*so_text\?\.\(\s*['"]([\w$]+)['"]\s*\)\s*\}/g),
      ...named(between[k], /\{\s*([\w$]+)\s*\}/g)
    ]);
    const shown = between.join(' ');
    const item = [...shown.matchAll(/\{\s*([\w$]+)\.title\s*\}/g)].some((m) => !Object.hasOwn(def.properties, m[1]));
    const text = /[{}]/.test(shown) || inside.some((t) => /^[A-Z]/.test(t.name)) ? '' : shown.trim();
    // Handed to something that shows it (`{@render words(heading)}`): the property its level is named after.
    const about = (level ?? 'headingLevel').replace(/Level$/, '');
    if (
      !props.length &&
      !item &&
      source
        .slice(tag.end, close)
        .split(/[^\w$]+/)
        .includes(about)
    )
      props = named(`{${about}}`, /\{(.+)\}/g);
    const part = /\bso_o\??\.([\w$]+)/.exec(tag.text)?.[1];
    titles.push({ ...(level ? { level } : {}), props: [...new Set(props)], item, ...(text ? { text } : {}), ...(part ? { part } : {}) });
  });
  for (const line of source.split('\n')) {
    // A level kept from going above h2 never leads.
    if (!/^\s*const [\w$]+ = \$derived\(/.test(line) || line.includes('Math.max(')) continue;
    const below = BELOW_HEADING.exec(line);
    const choice = below ? null : OR_OWN_LEVEL.exec(line);
    const level = own(below?.[1] ?? choice?.[2] ?? '', 'enum', 'string');
    const heading = own(below?.[2] ?? choice?.[1] ?? '', 'string', 'richtext');
    if (level && heading) return { titles, lead: { level, heading } };
  }
  return { titles };
}

const read = new WeakMap<Source, CodeTitles>();

/** The H1s a code component's source can show. Read once per definition. */
export function codeTitles(def: Source): CodeTitles {
  let found = read.get(def);
  if (!found) read.set(def, (found = def.kind === 'code' ? readTitles(def) : { titles: [] }));
  return found;
}
