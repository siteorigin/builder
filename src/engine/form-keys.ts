/**
 * Contact form submission keys stay where they are while the form is edited.
 *
 * A field's key comes from its name, else its label, else its position (`formFieldKey`), so translating a label
 * or moving a field would quietly send that answer under another key, and whoever reads the submissions would
 * file it in the wrong place. So every edit to a form's fields settles the keys:
 * - a field whose own name decides its key keeps that name exactly as typed;
 * - any other field that was already there gets the key it was sent under written into its name, before the
 *   edit could move it;
 * - a new field, and one whose name was just cleared, gets a key of its own made from its label (or `field`),
 *   numbered past the keys the form's other fields use;
 * - so does a field whose name the editor made from the placeholder label (`Field` sends `field`, `field-2`) once it
 *   is given a label with words of its own, since that key meant nothing (#4130). The row says so itself
 *   (`PLACEHOLDER_NAME`) until a label or a name of its own takes over, so a name typed as `field-3` stays as typed.
 * Fields that still share a key are reported by `validateState`, not refused, so names can be swapped one at a
 * time and older forms that already clash still open.
 */
import type { ComponentDefinition, ListItem } from '@shared/types';
import { formFieldKey, formKeyFrom, formNameDecides, PLACEHOLDER_NAME, type FormField } from '@shared/form-contract';

/** The name and label a form field without its own gets on export. */
export function formDefaults(def: ComponentDefinition): { name?: unknown; label?: unknown } {
  const schema = def.properties.fields;
  return schema?.type === 'list' ? { name: schema.fields.name?.default, label: schema.fields.label?.default } : {};
}

/**
 * The fields after an edit, with keys settled. `before` is the list as it was, `after` the list the edit made,
 * and `named` the fields whose name the edit itself set: a name typed there stays, and one emptied there gets a fresh
 * key from its label.
 */
export function settleFormKeys(
  before: readonly FormField[],
  after: ListItem[],
  named: ReadonlySet<string> = new Set(),
  defaults: FormDefaults = {}
): ListItem[] {
  // Each field as the export sends it: a missing name or label is its default.
  const sent = (f: FormField): FormField => ({ name: f?.name ?? defaults.name, label: f?.label ?? defaults.label });
  // The key the placeholder label a new field starts with makes, which is no key of the field's own.
  const placeholderKey = labelKey(defaults.label);
  const was = new Map<string, string>();
  // The fields whose name the editor made from the placeholder label: that name, and the key their label made then.
  const placeholder = new Map<string, { name: unknown; label: string }>();
  before.forEach((f, i) => {
    if (!f || typeof f.id !== 'string') return;
    was.set(f.id, formFieldKey(sent(f), i));
    if (f[PLACEHOLDER_NAME] === true) placeholder.set(f.id, { name: f.name, label: labelKey(sent(f).label) });
  });
  // Only this settling says which names are still the placeholder's.
  const out = after.map(({ [PLACEHOLDER_NAME]: _, ...f }) => f as ListItem);
  const fresh: number[] = [];
  out.forEach((f, i) => {
    const made = placeholder.get(f.id);
    // Still the placeholder's name unless this edit typed one, or sent another (an agent rewriting the list).
    if (made && !(formNameDecides(sent(f)) && (named.has(f.id) || f.name !== made.name))) {
      // Its first label with words of its own makes its key (#4130); until then the name stays the placeholder's. A
      // label left as it was (a swap to a form whose new fields start with another label) moves nothing.
      const own = labelKey(sent(f).label);
      if (own && own !== placeholderKey && own !== made.label) {
        f.name = '';
        fresh.push(i);
        return;
      }
      f[PLACEHOLDER_NAME] = true;
    }
    if (formNameDecides(sent(f))) return;
    const kept = was.get(f.id);
    if (kept !== undefined && !named.has(f.id)) f.name = kept;
    else fresh.push(i);
  });
  for (const i of fresh) {
    const taken = new Set(
      out.flatMap((f, j) => (j === i || (fresh.includes(j) && !formNameDecides(sent(f))) ? [] : [formFieldKey(sent(f), j)]))
    );
    const own = labelKey(sent(out[i]).label);
    const base = own || 'field';
    let key = base;
    for (let n = 2; taken.has(key); n++) key = `${base}-${n}`;
    out[i].name = key;
    // A key made from the placeholder label, or a label without words, waits for a label of its own.
    if (own && own !== placeholderKey) delete out[i][PLACEHOLDER_NAME];
    else out[i][PLACEHOLDER_NAME] = true;
  }
  return out;
}

/**
 * `rows` rebuilt from `stored` (a change to a form's own field list normalizes every placement's rows, which keeps
 * only the list's fields), with the placeholder marks of the stored rows the rebuild left as they were: same row, same
 * name, same label. Only a stored mark counts: one sent with a row is never trusted, since settling the keys alone
 * decides them.
 */
export function keepPlaceholderMarks(stored: unknown, rows: unknown): void {
  if (!Array.isArray(stored) || !Array.isArray(rows)) return;
  const marked = new Map<string, ListItem>();
  for (const r of stored) if (r && typeof r.id === 'string' && r[PLACEHOLDER_NAME] === true) marked.set(r.id, r as ListItem);
  for (const r of rows) {
    const was = r && typeof r === 'object' ? marked.get((r as ListItem).id) : undefined;
    if (was && Object.is(r.name, was.name) && Object.is(r.label, was.label)) (r as ListItem)[PLACEHOLDER_NAME] = true;
  }
}

/**
 * The key a label makes on its own, or '' when it has no words. A long label makes it of its first words, short
 * enough to stay a valid name once numbered: cut between characters, composed first so an accent typed as a separate
 * mark stays on its letter.
 */
function labelKey(label: unknown): string {
  let s = '';
  try {
    s = String(label ?? '');
  } catch {
    // A hand-edited label with no text form makes no key.
  }
  return formKeyFrom([...s.normalize('NFC')].slice(0, KEY_LENGTH).join(''));
}

/** The most characters of label text a generated key is made from. */
const KEY_LENGTH = 60;

/** The name and label a field without its own has: the list schema's field defaults. */
export interface FormDefaults {
  name?: unknown;
  label?: unknown;
}
