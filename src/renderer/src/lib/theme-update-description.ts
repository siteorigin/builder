/**
 * What a theme component's update changes, as Project health says it beside the update before it is taken (#5358):
 * one sentence for each thing it adds, by the labels the Inspector shows, or, when it adds nothing, whether it changes
 * how its sections look. Main works out what changes with the offer itself (themeUpdates), from the release each
 * component came from, so this only words it.
 *
 * Wording follows docs/ui-copy.md: how things relate is said in words, never with a character standing between them.
 * No React and no store, so a test drives it.
 */
import type { ThemeUpdateAddition, ThemeUpdatePreview } from '@engine/theme-update-changes';
import { listOf } from './list-of';

const either = new Intl.ListFormat('en-GB', { type: 'disjunction' });
/** Choices, styles or options named in full up to this many; a longer run is counted, naming its first few. */
const NAMED = 4;
const FIRST = 3;

const quoted = (s: string) => `“${s}”`;

/** "a choice of Filled button or Outlined button", or "6 choices, among them Left, Right and Centre". */
const choices = (options: string[]) =>
  options.length > NAMED
    ? `${options.length} choices, among them ${listOf(options.slice(0, FIRST))}`
    : `a choice of ${either.format(options)}`;

function sentence(a: ThemeUpdateAddition): string {
  switch (a.kind) {
    case 'setting':
      return a.options?.length
        ? `Adds the ${quoted(a.label)} setting, with ${choices(a.options)}.`
        : `Adds the ${quoted(a.label)} setting.`;
    case 'options': {
      const of = a.field ? `${quoted(a.field)} in ${quoted(a.setting)}` : quoted(a.setting);
      if (a.options.length > NAMED) return `Adds ${a.options.length} choices to ${of}, among them ${listOf(a.options.slice(0, FIRST))}.`;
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
      return a.controls.length > NAMED
        ? `Adds ${a.controls.length} styles to ${quoted(a.part)}, among them ${listOf(a.controls.slice(0, FIRST))}.`
        : `Adds ${listOf(a.controls)} to the styles for ${quoted(a.part)}.`;
    case 'variants':
      if (a.added) return `Adds ${quoted(a.axis)} to its variants, with ${choices(a.options)}.`;
      return a.options.length > NAMED
        ? `Adds ${a.options.length} options to its ${quoted(a.axis)} variants, among them ${listOf(a.options.slice(0, FIRST))}.`
        : `Adds ${listOf(a.options)} to its ${quoted(a.axis)} variants.`;
    case 'slots':
      return `Adds the ${listOf(a.labels.map(quoted))} ${a.labels.length === 1 ? 'slot' : 'slots'} for placed content.`;
  }
}

/** The update as sentences: what it adds, in the order the Inspector shows it, or what it changes when it adds nothing. */
export function themeUpdateLines(changes: ThemeUpdatePreview): string[] {
  if (changes.adds.length) return changes.adds.map(sentence);
  return [
    changes.redesigned
      ? 'Changes how its sections look, with nothing new to set.'
      : 'Changes only the theme’s details about it, not how its sections look.'
  ];
}
