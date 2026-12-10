/**
 * What a theme component's update changes, as Project health says it beside the update before it is taken (#5358):
 * one sentence for each thing it adds, by the labels the Inspector shows, every one named, or, when it adds nothing,
 * whether its code or design changes how it looks. Main works out what changes with the offer itself (themeUpdates),
 * from the release each component came from, so this only words it.
 *
 * Wording follows docs/ui-copy.md: how things relate is said in words, never with a character standing between them.
 * No React and no store, so a test drives it.
 */
import type { ThemeUpdateAddition, ThemeUpdatePreview } from '@engine/theme-update-changes';
import { listOf } from './list-of';

const either = new Intl.ListFormat('en-GB', { type: 'disjunction' });

const quoted = (s: string) => `“${s}”`;

/** "a choice of Filled button or Outlined button", or for a single one "Filled button as its only choice". */
const choices = (options: string[]) =>
  options.length === 1 ? `${options[0]} as its only choice` : `a choice of ${either.format(options)}`;

function sentence(a: ThemeUpdateAddition): string {
  switch (a.kind) {
    case 'setting':
      return a.options?.length
        ? `Adds the ${quoted(a.label)} setting, with ${choices(a.options)}.`
        : `Adds the ${quoted(a.label)} setting.`;
    case 'options': {
      const of = a.field ? `${quoted(a.field)} in ${quoted(a.setting)}` : quoted(a.setting);
      return `Adds ${listOf(a.options)} as ${a.options.length === 1 ? 'a choice' : 'choices'} for ${of}.`;
    }
    case 'field': {
      const to = a.each ? `each item in ${quoted(a.setting)}` : quoted(a.setting);
      return a.options?.length
        ? `Adds the ${quoted(a.label)} setting to ${to}, with ${choices(a.options)}.`
        : `Adds the ${quoted(a.label)} setting to ${to}.`;
    }
    case 'parts':
      return `Adds ${listOf(a.labels.map(quoted))} as ${a.labels.length === 1 ? 'a part' : 'parts'} you can style.`;
    case 'styles':
      return `Adds ${listOf(a.controls)} to the styles for ${quoted(a.part)}.`;
    case 'variants':
      return a.added
        ? `Adds ${quoted(a.axis)} to its variants, with ${choices(a.options)}.`
        : `Adds ${listOf(a.options)} to its ${quoted(a.axis)} variants.`;
    case 'slots':
      return `Adds the ${listOf(a.labels.map(quoted))} ${a.labels.length === 1 ? 'slot' : 'slots'} for placed content.`;
  }
}

/**
 * The update as sentences: what it adds, in the order the Inspector shows it, or when it adds nothing, that it changes
 * how it looks (its code or design changed), or only that it brings the component up to date, which is always true.
 */
export function themeUpdateLines(changes: ThemeUpdatePreview): string[] {
  if (changes.adds.length) return changes.adds.map(sentence);
  return [
    changes.redesigned
      ? 'Changes how it looks, with nothing new to set.'
      : 'Updates it to its theme’s current release, with nothing new to set.'
  ];
}
