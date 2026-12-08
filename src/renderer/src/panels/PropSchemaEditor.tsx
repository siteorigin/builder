import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import {
  ArrowDown,
  AudioLines,
  ArrowUp,
  Braces,
  Check,
  ChevronDown,
  CircleAlert,
  Copy,
  CircleDot,
  Clapperboard,
  GripVertical,
  Hash,
  Image,
  Info,
  Link2,
  List,
  ListChecks,
  Pilcrow,
  Plus,
  Shapes,
  SlidersHorizontal,
  SwatchBook,
  Table,
  ToggleRight,
  Trash2,
  TriangleAlert,
  Type,
  Undo2,
  X
} from 'lucide-react';
import { checkPropName } from '@engine/schema';
import { declaredTokens } from '@engine/tokens';
import { tokenVar } from '@shared/styles';
import type { ComponentDefinition, PropSchema, TokenDef } from '@shared/types';
import { useStore } from '../store';
import { richTextToMarkdown, toRichText } from '@shared/richtext';
import { CutTip } from '../components/CutTip';
import { Tooltip } from '../components/Tooltip';
import { DisclosureMark, DraftInput, Field, SwitchRow, useMenu } from '../components/ui';
import { tableSnippet } from '../lib/default-table';
import { useListDrag } from '../lib/list-drag';
import { movedList } from '../lib/reorder';
import './PropSchemaEditor.css';
import { PropRulesEditor, type RefusedDefaults } from './PropRulesEditor';
import {
  MAX_ITEM_FIELDS,
  OPTION_LIMITS,
  RANGE_PROBLEM,
  addItemField,
  groupedRuleProblems,
  ruleDefinition,
  ruleKey,
  itemFieldNote,
  newOption,
  optionProblem,
  optionRows,
  optionText,
  optionValueFrom,
  propertiesFromRows,
  removeItemField,
  renameNote,
  retype,
  rowKey,
  schemaProblems,
  setItemField,
  settingProblems,
  toCodeName,
  typeChoice,
  typeOptions,
  withOptions,
  withRowRemoved,
  withRowRenamed,
  type OptionRow,
  type PropType,
  type TypeChoice,
  type SchemaRow
} from '../lib/prop-schema';
import { isGroupValue } from '@shared/site-grid';

export { hiddenEdits, propertiesFromRows, renamesFromRows, rowsFromProperties, schemaProblems, type SchemaRow } from '../lib/prop-schema';

/**
 * The editable property schema (manifest) of a code component, in the visual language of a collection's fields
 * (CollectionSchemaDialog): each property is a card closed to one line (its label, its type and what its settings
 * hold, its code name, then its move buttons) that opens to everything about it, with Remove at the foot. A list's
 * item fields are hairline rows of the same kind inside it, and a choice's options are rows of a label and a value.
 * All three are reordered by dragging a row's grip or with Up and Down on it. The engine validates the whole schema
 * when it is saved.
 */

/** Told whether a text setting holds typed text it has not committed yet, so Save is ready before the field is left. */
const TypingContext = createContext<(typing: boolean) => void>(() => {});

/** The editor's open rows and its Undo, for a list's item fields: they open, close and undo like the properties. */
interface RowsApi {
  isOpen: (key: string) => boolean;
  toggle: (key: string) => void;
  open: (key: string) => void;
  /** Rows added in this editor whose code name still follows their label. */
  autoNamed: Set<string>;
  /** The row whose code name changed last: of rows that end up sharing a name, it is the one asked to change. */
  lastNamed: { current: string | null };
  /** Move focus to `selector` (inside the editor) once the next change has rendered. */
  focus: (selector: string) => void;
  /**
   * Replace a property, offering Undo with `undo` as what it says when the change threw something away. Undo
   * brings focus back to the row keyed `focusKey` (an item field), else to the property.
   */
  change: (next: SchemaRow, undo?: string, focusKey?: string) => void;
  /** Say where a moved row now stands. */
  moved: (title: string, to: number, count: number) => void;
}
const RowsContext = createContext<RowsApi | null>(null);
/**
 * The component as its rules read it while it is edited (#4531): the properties as the rows hold them now, its variant
 * axes, and what is wrong with each property's rules, by property name.
 */
const RulesContext = createContext<{
  def: Pick<ComponentDefinition, 'properties' | 'variantAxes'>;
  problems: Map<string, string[]>;
} | null>(null);
/** Each type's glyph, from the icons Layers already uses for the same kinds of content where there is one. */
const TYPE_ICONS: Record<string, ReactNode> = {
  string: <Type />,
  richtext: <Pilcrow />,
  number: <Hash />,
  boolean: <ToggleRight />,
  enum: <CircleDot />,
  choices: <ListChecks />,
  link: <Link2 />,
  image: <Image />,
  video: <Clapperboard />,
  audio: <AudioLines />,
  icon: <Shapes />,
  list: <List />,
  table: <Table />,
  token: <SwatchBook />
};
const typeLabel = (schema: Record<string, unknown>) => {
  const type = typeChoice(schema);
  // A property's own types first: an item field's list names one it does not offer by its bare type.
  return [...typeOptions(type, false), ...typeOptions(type, true)].find(([v]) => v === type)?.[1] ?? 'a new type';
};
const NO_TOKENS: TokenDef[] = [];
/** The token a token schema starts on. */
const tokenId = (s: Record<string, unknown>) => String((s.default as { token?: unknown } | undefined)?.token ?? '');

/** A code name that may break between its camelCase words where its column is narrow, never inside one. */
const codeWords = (name: string) => name.split(/(?=[A-Z])/).flatMap((w, i) => (i ? [<wbr key={i} />, w] : [w]));

/** The nearest valid code name to what was typed, when it differs from it. */
function camelSuggestion(name: string): string | null {
  const candidate = toCodeName(name);
  return candidate && candidate !== name ? candidate : null;
}

/**
 * The code name a row added in this editor takes from its label, until the author edits the code name. Only rows
 * added here follow their label: a saved row's placements are keyed by its code name, and a new component's
 * starter rows are read by name in the starter source.
 */
function derivedName(row: SchemaRow, label: string, siblings: string[]): string | null {
  const name = row.name.trim();
  const base = toCodeName(label);
  if (!base || base === name) return null;
  let next = base;
  for (let n = 2; siblings.includes(next); n++) next = `${base}${n}`;
  return next;
}

/** What is wrong with a code name, and the name that would fix it when there is an obvious one. */
interface NameProblem {
  message: string;
  fix?: string;
  /** Shared with another row: one problem, marked on both. */
  duplicate?: boolean;
  /** The half of a shared name to change (the one just edited), where the problems button goes. */
  primary?: boolean;
  /** On the row asked to keep its name: the row to change instead, and what it is called. */
  goTo?: { key: string; title: string };
}

function nameProblem(name: string, taken: Set<string>, label: string): NameProblem | null {
  if (!name) {
    const fromLabel = toCodeName(label);
    return fromLabel && !taken.has(fromLabel)
      ? { message: 'Enter a code name.', fix: fromLabel }
      : { message: 'Enter a code name, such as heroTitle.' };
  }
  try {
    checkPropName(name);
    return null;
  } catch (e) {
    // A suggestion another row already uses would only trade one problem for another.
    const fix = camelSuggestion(name);
    if (fix && !taken.has(fix)) return { message: 'Code names are camelCase, with no spaces or symbols.', fix };
    return { message: fix ? 'Code names are camelCase, with no spaces or symbols.' : (e as Error).message };
  }
}

const rowTitle = (r: SchemaRow) => String(r.schema.label ?? '').trim() || r.name.trim() || 'Untitled';

/**
 * What is wrong with each row's code name, by row key, worded for the field. Every row sharing a name is marked, and
 * all but one of them are asked to change (as many as saving counts): the one kept is the one that has not been
 * renamed since it was saved, else the one not renamed last, so content already placed under the name stays.
 */
function nameProblems(rows: SchemaRow[], lastNamed?: string | null): Map<string, NameProblem> {
  const out = new Map<string, NameProblem>();
  const taken = new Set(rows.map((r) => r.name.trim()));
  const groups = new Map<string, SchemaRow[]>();
  for (const r of rows) {
    const n = r.name.trim();
    const own = nameProblem(n, taken, String(r.schema.label ?? ''));
    if (own) out.set(r.key, { ...own, primary: true });
    else groups.set(n, [...(groups.get(n) ?? []), r]);
  }
  const edited = (x: SchemaRow) => x.orig === undefined || x.orig !== x.name.trim();
  for (const [n, group] of groups) {
    if (group.length < 2) continue;
    const keeper = group.find((x) => !edited(x)) ?? group.find((x) => x.key !== lastNamed) ?? group[0];
    const changers = group.filter((x) => x !== keeper);
    for (const r of group) {
      const others = group.filter((x) => x !== r);
      const by = others.map((x) => `“${rowTitle(x)}”`).join(' and ');
      if (r === keeper) {
        // The kept half is told to leave its name be, as a note rather than an error, and offered the way to the row
        // to change.
        out.set(r.key, {
          message: edited(r)
            ? `${by} uses this code name too. Change it there.`
            : `${by} was just given this code name. Change it there, so content already placed under it is kept.`,
          duplicate: true,
          primary: false,
          goTo: { key: changers[0].key, title: rowTitle(changers[0]) }
        });
        continue;
      }
      // The fix for a clash: the name this row had before it was changed, else one made from its label.
      const fromLabel = toCodeName(String(r.schema.label ?? ''));
      const fix =
        r.orig && r.orig !== n && !taken.has(r.orig)
          ? r.orig
          : fromLabel && fromLabel !== n && !taken.has(fromLabel)
            ? fromLabel
            : undefined;
      out.set(r.key, { message: `Also used by ${by}. Choose a different code name.`, duplicate: true, primary: true, fix });
    }
  }
  return out;
}

/**
 * Problems inside a list beyond its own settings: its item fields' names and settings, and the fields its page
 * list still needs. Counted exactly as saving checks them (schemaProblems), so the two never disagree.
 */
function listProblemCount(row: SchemaRow): number {
  if (row.schema.type !== 'list') return 0;
  return schemaProblems([{ ...row, name: 'probe' }]).length - settingProblems(row).length;
}

/**
 * What a list itself still needs, as opposed to one of its fields: a first field, fewer fields, or a field its page
 * list reads. These have no field of their own to sit on, so they are shown above the item fields.
 */
function listOwnProblems(row: SchemaRow): string[] {
  if (row.schema.type !== 'list') return [];
  return schemaProblems([{ ...row, name: 'probe', drafts: undefined, fields: row.fields?.map((f) => ({ ...f, drafts: undefined })) }])
    .filter((m) => /^probe: (add at least one item field|a list can have up to|its items show pages)/.test(m))
    .map((m) => m.slice('probe: '.length).replace(/^./, (c) => c.toUpperCase()));
}

const KEPT_ON_RETYPE = new Set(['type', 'label', 'description', 'group']);
/** Whether changing this property's type would throw away something the author set. */
const holdsSettings = (s: Record<string, unknown>) =>
  Object.entries(s).some(([k, v]) => !KEPT_ON_RETYPE.has(k) && v !== undefined && v !== '' && v !== false);

const numOrUndef = (s: string) => (s.trim() === '' || !Number.isFinite(Number(s)) ? undefined : Number(s));
const richDefault = (s: Record<string, unknown>) =>
  typeof s.default === 'string' ? s.default : richTextToMarkdown(toRichText(s.default as never), {});
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** One part of a row's summary: a value, with what it is ("Default") when that is not obvious from the value. */
interface SummaryPart {
  key?: string;
  value: string;
  /** A free-text value (a default) that gives way first when the column is narrow, so short settings stay. */
  long?: boolean;
  /** Nothing set: said quietly, so set values stand out down the column. */
  quiet?: boolean;
  /** Words the author typed, in quotes that stay when the words are cut short. */
  quoted?: boolean;
  error?: boolean;
}
const summaryText = (parts: SummaryPart[]) =>
  parts.map((p) => `${p.key ? `${p.key} ` : ''}${p.quoted ? `“${p.value}”` : p.value}`).join(', ');

/** What a row's closed settings hold, so a property can be read without opening it. */
function settingsSummary(s: Record<string, unknown>, tokens: TokenDef[], fieldCount?: number): SummaryPart[] {
  const defaultPart = (text: string): SummaryPart => {
    const line = text.trim().split('\n')[0];
    // Text it starts with, in quotes, so it reads as the words themselves rather than a description.
    return line ? { value: line, long: true, quoted: true } : { value: 'No default', quiet: true };
  };
  switch (s.type) {
    // Short facts first, whole; a default's words last, in what room is left, giving way to an ellipsis.
    case 'string':
      return [...(s.multiline ? [{ value: 'Several lines' }] : []), defaultPart(String(s.default ?? ''))];
    case 'richtext':
      return [...(s.codeForm === 'blocks' ? [{ value: 'As blocks' }] : []), defaultPart(richDefault(s))];
    case 'number': {
      const parts: SummaryPart[] = [
        s.default === undefined ? { value: 'No default', quiet: true } : { key: 'Default', value: String(s.default) }
      ];
      // A range reads as one, as a collection's number field shows it.
      if (s.min !== undefined && s.max !== undefined) parts.push({ value: `${s.min}–${s.max}` });
      else if (s.min !== undefined) parts.push({ key: 'From', value: String(s.min) });
      else if (s.max !== undefined) parts.push({ key: 'Up to', value: String(s.max) });
      if (s.step !== undefined) parts.push({ key: 'Step', value: String(s.step) });
      return parts;
    }
    case 'boolean':
      return [{ value: s.default ? 'On by default' : 'Off by default' }];
    case 'enum': {
      const options = Array.isArray(s.options) ? (s.options as Array<{ value: string; label: string }>) : [];
      // With no default chosen, saving makes it the first option, so that is what the summary says.
      const chosen = options.find((o) => o.value === s.default) ?? options[0];
      return [{ value: plural(options.length, 'option') }, ...(chosen ? [{ key: 'Default', value: chosen.label, long: true }] : [])];
    }
    case 'choices':
      return [{ value: plural(Array.isArray(s.default) ? s.default.length : 0, 'option') }];
    case 'icon':
      return [s.default ? { key: 'Default', value: String(s.default) } : { value: 'No default', quiet: true }];
    case 'token': {
      const id = tokenId(s);
      const named = tokens.find((t) => t.id === id && t.group === s.tokenGroup)?.label ?? (id ? `Missing style: ${id}` : '');
      return [named ? { key: 'Default', value: named, long: true } : { value: 'No default', quiet: true }];
    }
    case 'shopify':
      return [{ value: s.bindingKind === 'collection' ? 'A collection' : 'A product' }, { value: 'Set on each placement', quiet: true }];
    case 'list':
      // Its fields first, as a collection's list says it, and what an item is called last.
      return [
        { value: plural(fieldCount ?? Object.keys((s.fields as object) ?? {}).length, 'field') },
        ...(s.max !== undefined ? [{ key: 'Up to', value: String(s.max) }] : []),
        ...(Array.isArray(s.default) && s.default.length ? [{ value: plural(s.default.length, 'starting item') }] : []),
        { key: 'Each', value: String(s.itemLabel || 'Item'), long: true }
      ];
    case 'table': {
      const t = s.default as { columns?: unknown[]; rows?: unknown[] } | undefined;
      if (t && Array.isArray(t.columns) && t.columns.length)
        return [
          { key: 'Default', value: `${plural(t.columns.length, 'column')}, ${plural(Array.isArray(t.rows) ? t.rows.length : 0, 'row')}` }
        ];
      return [{ value: 'Set on each placement', quiet: true }];
    }
    default:
      return [{ value: 'Set on each placement', quiet: true }];
  }
}

function Summary({ lead, parts }: { lead: ReactNode; parts: SummaryPart[] }) {
  return (
    // The type's badge, then what the settings hold, on one line as a collection's field has it: short facts whole,
    // and a default's words last, in the room left. What is left to fix can take a second line, which runs the
    // column's whole width under the badge; each part's separator, drawn before it, falls outside the line when the
    // part starts one.
    <span className="schema-summary">
      <span className="schema-sum-parts">
        <span className="schema-sum-lead">{lead}</span>
        {parts.map((p, i) => (
          <span
            key={i}
            className={`schema-sum-part${p.long || parts.length === 1 ? ' long' : ''}${p.error ? ' error' : p.quiet ? ' quiet' : ''}`}
          >
            {/* Told apart by the gap alone (docs/ui-copy.md); a screen reader hears a comma. */}
            {i > 0 && <span className="sr-only">, </span>}
            {p.key && <span className="schema-sum-key">{p.key}</span>}
            {p.quoted && <span className="schema-sum-quote">“</span>}
            <span className="schema-sum-value">{p.value}</span>
            {p.quoted && <span className="schema-sum-quote">”</span>}
          </span>
        ))}
      </span>
    </span>
  );
}

interface RowProps {
  row: SchemaRow;
  open: boolean;
  problem?: NameProblem;
  readOnly?: boolean;
  onToggle: () => void;
  onChange: (r: SchemaRow) => void;
  onRetype: (r: SchemaRow, lostSettings: boolean) => void;
  /** Left out where the row cannot be removed (a list's only item field). */
  onRemove?: (byKeyboard: boolean) => void;
  /** The list this row is an item field of, by code name, and by what it is called. */
  list?: string;
  listTitle?: string;
  /** The other rows' code names, so a name taken from the label never clashes with one. */
  siblings: string[];
  /** Where the row stands among its siblings, for its move buttons. */
  index: number;
  count: number;
  /** Move the row one place up (-1) or down (1). */
  onMove: (step: -1 | 1) => void;
  /** The same, from its grip, which keeps focus. */
  onGripMove: (step: -1 | 1) => void;
  /** Dragging by the grip (lib/list-drag.ts), and the classes the row takes while one is under way. */
  drag: ReturnType<typeof useListDrag>;
  /** A change that threw something away, offered back by the editor's Undo with these words. */
  onDiscard: (r: SchemaRow, message: string) => void;
}

function RowEditor({
  row,
  open,
  problem,
  readOnly,
  onToggle,
  onChange,
  onRetype,
  onRemove,
  list,
  listTitle,
  siblings,
  index,
  count,
  onMove,
  onGripMove,
  drag,
  onDiscard
}: RowProps) {
  const s = row.schema;
  const type = String(s.type) as PropType;
  const uid = useId();
  const typing = useContext(TypingContext);
  const rows = useContext(RowsContext);
  const ruled = useContext(RulesContext);
  const state = useStore((x) => x.snapshot?.state);
  const tokens = state ? declaredTokens(state) : NO_TOKENS;
  const groupTokens = type === 'token' ? tokens.filter((t) => isGroupValue(t, String(s.tokenGroup))) : NO_TOKENS;
  /** onLive for a text setting showing `value`: typing counts until the text matches it again. */
  const live = (value: string) => (text: string) => typing(text !== value);
  const options = Array.isArray(s.options) ? (s.options as Array<{ value: string; label: string }>) : [];
  const drafts = row.drafts ?? {};
  const withSchema = (patch: Record<string, unknown>) => {
    const next = { ...s, ...patch };
    for (const k of Object.keys(patch)) if (patch[k] === undefined) delete next[k];
    return next;
  };
  const set = (patch: Record<string, unknown>) => onChange({ ...row, schema: withSchema(patch) });
  const withoutDraft = (key: string) => {
    const { [key]: _fixed, ...rest } = drafts;
    return Object.keys(rest).length ? rest : undefined;
  };
  /** Text a setting cannot take stays in the field with its reason, so it can be corrected rather than retyped. */
  const refuse = (key: string, text: string, message: string) => onChange({ ...row, drafts: { ...drafts, [key]: { text, message } } });
  const accept = (key: string, patch: Record<string, unknown>) =>
    onChange({ ...row, schema: withSchema(patch), drafts: withoutDraft(key) });
  const shown = (key: string, value: string) => drafts[key]?.text ?? value;
  const commitNumber = (key: string, label: string) => (v: string) => {
    if (v.trim() !== '' && !Number.isFinite(Number(v))) return refuse(key, v, `${label} must be a number.`);
    accept(key, { [key]: numOrUndef(v) });
  };
  const commitStep = (v: string) => {
    const n = Number(v.trim());
    if (v.trim() !== '' && (!Number.isFinite(n) || n <= 0)) return refuse('step', v, 'Step must be a number greater than 0.');
    accept('step', { step: numOrUndef(v) });
  };
  const commitCount = (key: string, label: string) => (v: string) => {
    const n = Number(v.trim());
    if (v.trim() !== '' && (!Number.isInteger(n) || n < 0 || n > 1000))
      return refuse(key, v, `${label} must be a whole number from 0 to 1000.`);
    accept(key, { [key]: numOrUndef(v) });
  };
  const rangeError = settingProblems(row).includes(RANGE_PROBLEM) ? RANGE_PROBLEM : null;
  // A list's item fields can hold problems of their own; the list's line says so, since they may be out of sight.
  const fieldProblemCount = listProblemCount(row);
  const settingCount = settingProblems(row).length;
  // Of rows sharing a code name, the one asked to change has the problem; the one kept has a note leading to it.
  const nameError = problem?.primary ? problem : undefined;
  const shared = problem && !problem.primary ? problem : undefined;
  const firstProblem = nameError?.message ?? settingProblems(row)[0] ?? (fieldProblemCount ? 'item fields' : undefined);
  const expanded = open;
  const own = row.name || (list ? 'New field' : 'New property');
  const label = String(s.label ?? '').trim();
  const title = label || (list ? 'Untitled field' : 'Untitled property');
  const typeWord = typeLabel(s);
  // Controls are named by their row's label as well as its code name and column ("Introduction, intro name"), so
  // two rows sharing a code name are still told apart.
  const byLabel = label && label.toLowerCase() !== own.toLowerCase() ? `${label}, ` : '';
  const named = (what: string) => `${byLabel}${list ? `${list} ` : ''}${own} ${what}`;
  // A row with a problem says on its line what needs fixing, in place of its summary, which would otherwise describe
  // the last valid values. Each problem itself is said on its field, inside the row.
  const listOwn = listOwnProblems(row);
  // Each kind of problem in a few words, on one or two lines in place of the summary: what to fix and where.
  const fixParts: SummaryPart[] = [
    ...(nameError ? [nameError.duplicate ? 'Code name in use' : 'Code name to fix'] : []),
    ...(settingCount ? [`${plural(settingCount, 'setting')} to fix`] : []),
    ...listOwn.map((m) => m.replace(/\.$/, '')),
    ...(fieldProblemCount > listOwn.length ? [`${plural(fieldProblemCount - listOwn.length, 'problem')} in item fields`] : [])
  ].map((value) => ({ value, error: true, long: value.length > 24 }));
  const summary: SummaryPart[] = firstProblem && fixParts.length ? fixParts : settingsSummary(s, tokens, row.fields?.length);
  const note = list ? itemFieldNote(row) : renameNote(row);
  const thing = list ? 'field' : 'property';
  const placementNote =
    type === 'link' || type === 'image' ? (
      'Set on each placement in the inspector.'
    ) : type === 'video' ? (
      <>
        Set on each placement in the inspector. Your code receives the address to pass to <code>{'<VideoPlayer url={…} />'}</code>.
      </>
    ) : type === 'audio' ? (
      <>
        Set on each placement in the inspector. Your code receives <code>{'{ src, download }'}</code>, or <code>null</code> for no
        recording.
      </>
    ) : type === 'shopify' ? (
      <>
        Set on each placement in the inspector. Your code receives <code>{'{ kind, connectionId, id, handle }'}</code>, or <code>null</code>{' '}
        for none.
      </>
    ) : type === 'token' ? (
      tokenId(s) ? (
        <>
          Set on each placement in the inspector. Your code receives <code>{`var(${tokenVar(tokenId(s))})`}</code>.
        </>
      ) : (
        'Set on each placement in the inspector. Your code receives the chosen style as a CSS variable.'
      )
    ) : null;
  const bodyId = `${uid}-settings`;
  const summaryWords = summaryText(summary);
  const headRef = useRef<HTMLDivElement>(null);
  // An open property's line sticks under the editor's head, and an open item field's line under that: its height is
  // kept where the styles can read it.
  useEffect(() => {
    const head = headRef.current;
    const card = head?.parentElement;
    if (list || !expanded || !head || !card) return;
    const measure = () => card.style.setProperty('--schema-line-h', `${head.offsetHeight}px`);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(head);
    return () => watch.disconnect();
  }, [list, expanded]);
  const goTo = problem?.goTo;
  const fix = readOnly ? null : problem?.fix ? (
    <button
      type="button"
      className="btn btn-sm schema-fix"
      onClick={() => {
        // The button goes with the problem it fixes, so focus moves to the field it corrected.
        rows?.focus(`${ownPart(row.key)} > .schema-ident .schema-name`);
        rows?.autoNamed.delete(row.key);
        if (rows) rows.lastNamed.current = row.key;
        onChange({ ...row, name: problem.fix! });
      }}
    >
      Use <code>{problem.fix}</code>
    </button>
  ) : goTo ? (
    // The row asked to keep its name leads to the one to change, opening it there.
    <button
      type="button"
      className="btn btn-sm schema-fix"
      onClick={() => {
        rows?.open(goTo.key);
        rows?.focus(`${ownPart(goTo.key)} > .schema-ident .schema-name`);
      }}
    >
      Go to “{goTo.title}”
    </button>
  ) : null;
  return (
    <fieldset
      className={`schema-row${list ? ' schema-field' : ''}${expanded ? ' open' : ''}${firstProblem ? ' invalid' : ''}${drag.rowClass(index)}`}
      data-row-key={row.key}
      data-reorder
    >
      {/* The label people know it by, then its code name: rows are told apart even when two share a code name. */}
      <legend className="sr-only">{`${list ? `${listTitle ?? list} field ` : ''}${label && label !== own ? `${label} (${own})` : own}`}</legend>
      {/* Closed, a row is one line, as a collection's field is: what it is called, its type and what its settings
          hold, and the code name the source reads, then its move buttons. */}
      <div className="schema-row-head" ref={headRef}>
        {!readOnly && (
          <Grip id={row.key} name={title} index={index} count={count} drag={drag.grip(row.key, '.schema-row-head')} onStep={onGripMove} />
        )}
        <CutTip text={summaryWords} within=".schema-summary">
          <button
            type="button"
            className="schema-row-toggle"
            aria-expanded={expanded}
            aria-controls={bodyId}
            aria-label={`${title}, ${typeWord}: ${summaryWords}, code name ${row.name || 'not set'}`}
            onClick={onToggle}
          >
            <DisclosureMark />
            <span className="schema-row-title">{title}</span>
            <span className="schema-row-kind">
              <Summary
                lead={
                  <>
                    <span className="badge schema-badge">
                      {TYPE_ICONS[type] ?? <Braces />}
                      {typeWord}
                    </span>
                    {firstProblem && <CircleAlert className="schema-toggle-alert" aria-hidden="true" />}
                  </>
                }
                parts={summary}
              />
            </span>
            <span className="schema-row-key">
              <code>{row.name ? codeWords(row.name) : '—'}</code>
            </span>
          </button>
        </CutTip>
        <span className="schema-row-tools" hidden={readOnly}>
          <Tooltip label="Move up" state={index === 0 ? `It is the first ${thing}` : undefined}>
            <button
              type="button"
              className="icon-btn sm"
              aria-label={`Move ${title} up`}
              disabled={index === 0}
              data-move={`${row.key}:up`}
              onClick={() => onMove(-1)}
            >
              <ArrowUp />
            </button>
          </Tooltip>
          <Tooltip label="Move down" state={index === count - 1 ? `It is the last ${thing}` : undefined}>
            <button
              type="button"
              className="icon-btn sm"
              aria-label={`Move ${title} down`}
              disabled={index === count - 1}
              data-move={`${row.key}:down`}
              onClick={() => onMove(1)}
            >
              <ArrowDown />
            </button>
          </Tooltip>
        </span>
        {/* The divider under a stuck line: always under an open card's, under an item field's only while it is stuck. */}
        <span className="schema-line-rule" aria-hidden="true" />
      </div>
      <div className="schema-row-body" id={bodyId} hidden={!expanded}>
        {/* Open, everything about it, in the order it is read: what it is called, the name the code reads, its type,
            then what that type takes, all on one grid of twelve columns so their edges line up down the card. A code
            name's problem sits under the code name, with its fix. */}
        {/* Read-only, a row still opens to be read; its own fields are what is locked. */}
        <fieldset className="schema-body-grid" disabled={readOnly}>
          <div className="schema-ident">
            <Field label="Label">
              <DraftInput
                className="input schema-label"
                value={String(s.label ?? '')}
                onLive={live(String(s.label ?? ''))}
                onCommit={(label) => {
                  // A new row's made-up code name follows its label, so the author names a property once.
                  const name = rows?.autoNamed.has(row.key) ? derivedName(row, label, siblings) : null;
                  if (name && rows) rows.lastNamed.current = row.key;
                  onChange({ ...row, ...(name ? { name } : {}), schema: withSchema({ label }) });
                }}
                ariaLabel={named('label')}
              />
            </Field>
            {/* Its problem is its error; the fix follows it, outside the words the field is described by. A name another
                row was just given, or a rename, is a note under it; an item field's rename (which loses what placed
                items hold in it) reads as a warning. */}
            <div className="schema-name-field">
              <Field
                label="Code name"
                error={nameError?.message}
                hint={
                  shared ? (
                    <span className="schema-row-note">
                      <Info aria-hidden="true" />
                      <span>{shared.message}</span>
                    </span>
                  ) : (
                    note && (
                      <span className={`schema-row-note${list ? ' warn' : ''}`}>
                        {list ? <TriangleAlert aria-hidden="true" /> : <Info aria-hidden="true" />}
                        <span>{note}</span>
                      </span>
                    )
                  )
                }
              >
                <DraftInput
                  className="input mono schema-name"
                  value={row.name}
                  onLive={live(row.name)}
                  onCommit={(name) => {
                    // Typing a code name takes it over from the label for good.
                    if (name.trim() !== row.name) {
                      rows?.autoNamed.delete(row.key);
                      if (rows) rows.lastNamed.current = row.key;
                    }
                    onChange({ ...row, name: name.trim() });
                  }}
                  ariaLabel={named('code name')}
                />
              </Field>
              {fix}
            </div>
            <Field label="Type" controlId={`${uid}-type`}>
              <span className="schema-type">
                {TYPE_ICONS[type] ?? <Braces />}
                <select
                  id={`${uid}-type`}
                  className="select"
                  value={typeChoice(s)}
                  aria-label={named('type')}
                  onChange={(e) =>
                    onRetype(retype(row, e.target.value as TypeChoice, tokens), holdsSettings(s) || !!row.fields || !!row.drafts)
                  }
                >
                  {/* A type this editor does not offer (several choices, set in code) is still shown as what it is. */}
                  {typeOptions(typeChoice(s), !!list, new Set(tokens.filter((t) => isGroupValue(t, t.group)).map((t) => t.group))).map(
                    ([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    )
                  )}
                </select>
              </span>
            </Field>
          </div>
          <div className={`schema-settings t-${type}`}>
            {type === 'string' && (
              <>
                <Field label="Default">
                  <DraftInput
                    className={s.multiline ? 'textarea' : 'input'}
                    multiline={!!s.multiline}
                    rows={2}
                    value={String(s.default ?? '')}
                    onLive={live(String(s.default ?? ''))}
                    onCommit={(v) => set({ default: v })}
                    ariaLabel={named('default')}
                  />
                </Field>
                <label className="schema-check">
                  <input type="checkbox" checked={!!s.multiline} onChange={(e) => set({ multiline: e.target.checked || undefined })} />{' '}
                  Several lines
                </label>
              </>
            )}
            {type === 'richtext' && (
              <>
                <Field label="Default" hint="One paragraph per line; end a line with \ to break it inside the paragraph.">
                  <DraftInput
                    multiline
                    rows={2}
                    value={richDefault(s)}
                    onLive={live(richDefault(s))}
                    onCommit={(v) => set({ default: v as never })}
                    ariaLabel={named('default')}
                  />
                </Field>
                <Field
                  label="Your code receives"
                  controlId={`${uid}-form`}
                  hint="Blocks keep links, lists and headings: render them with RichText.svelte. Paragraph text is one string per paragraph, with **bold** and *italic*."
                >
                  <select
                    id={`${uid}-form`}
                    className="select"
                    value={s.codeForm === 'blocks' ? 'blocks' : 'paragraphs'}
                    onChange={(e) => set({ codeForm: e.target.value === 'blocks' ? 'blocks' : undefined })}
                  >
                    <option value="paragraphs">Paragraph text</option>
                    <option value="blocks">Blocks</option>
                  </select>
                </Field>
              </>
            )}
            {type === 'number' && (
              <>
                <Field label="Default" error={drafts.default?.message}>
                  <DraftInput
                    className="input"
                    value={shown('default', s.default === undefined ? '' : String(s.default))}
                    onLive={live(shown('default', s.default === undefined ? '' : String(s.default)))}
                    onCommit={commitNumber('default', 'Default')}
                    id={settingId(row.key, 'default')}
                    ariaLabel={named('default')}
                  />
                </Field>
                <Field label="Minimum" error={drafts.min?.message}>
                  <DraftInput
                    className="input"
                    value={shown('min', s.min === undefined ? '' : String(s.min))}
                    onLive={live(shown('min', s.min === undefined ? '' : String(s.min)))}
                    onCommit={commitNumber('min', 'Minimum')}
                    placeholder="Any"
                    id={settingId(row.key, 'min')}
                    ariaLabel={named('minimum')}
                  />
                </Field>
                <Field label="Maximum" error={drafts.max?.message ?? rangeError}>
                  <DraftInput
                    className="input"
                    value={shown('max', s.max === undefined ? '' : String(s.max))}
                    onLive={live(shown('max', s.max === undefined ? '' : String(s.max)))}
                    onCommit={commitNumber('max', 'Maximum')}
                    placeholder="Any"
                    id={settingId(row.key, 'max')}
                    ariaLabel={named('maximum')}
                  />
                </Field>
                <Field label="Step" error={drafts.step?.message}>
                  <DraftInput
                    className="input"
                    value={shown('step', s.step === undefined ? '' : String(s.step))}
                    onLive={live(shown('step', s.step === undefined ? '' : String(s.step)))}
                    onCommit={commitStep}
                    id={settingId(row.key, 'step')}
                    ariaLabel={named('step')}
                    placeholder="Any"
                  />
                </Field>
              </>
            )}
            {type === 'boolean' && (
              <label className="schema-check">
                <input type="checkbox" checked={!!s.default} onChange={(e) => set({ default: e.target.checked })} /> On by default
              </label>
            )}
            {type === 'icon' && (
              <Field label="Default icon">
                <DraftInput
                  className="input mono"
                  value={String(s.default ?? '')}
                  onLive={live(String(s.default ?? ''))}
                  onCommit={(v) => set({ default: v.trim() || undefined })}
                  ariaLabel={named('default icon')}
                />
              </Field>
            )}
            {type === 'token' && (
              <Field label="Default">
                <select
                  className="select"
                  value={tokenId(s)}
                  onChange={(e) => set({ default: { token: e.target.value } })}
                  aria-label={named('default')}
                >
                  {/* One a theme switch took away stays shown until changed, as the inspector shows it. */}
                  {!groupTokens.some((t) => t.id === tokenId(s)) && (
                    <option value={tokenId(s)}>{tokenId(s) ? `Missing style: ${tokenId(s)}` : 'No default'}</option>
                  )}
                  {groupTokens.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {(type === 'enum' || type === 'choices') && (
              <>
                <OptionsEditor
                  row={row}
                  type={type}
                  named={named}
                  title={title}
                  readOnly={readOnly}
                  onChange={onChange}
                  onDiscard={onDiscard}
                />
                {type === 'enum' && (
                  <Field label="Default">
                    <select
                      className="select"
                      value={String(options.some((o) => o.value === s.default) ? s.default : (options[0]?.value ?? ''))}
                      onChange={(e) => set({ default: e.target.value })}
                      aria-label={named('default')}
                    >
                      {options.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
              </>
            )}
            {type === 'table' && (
              <>
                {/* The same switch, in the same words, as a design's default table in Component Studio. */}
                <SwitchRow
                  label="Sample content"
                  hint="On: placeholder rows for each placement to replace. Off: ready to publish as it is."
                  checked={s.sampleDefault === true}
                  onChange={(on) => set({ sampleDefault: on })}
                />
                <SwitchRow
                  label="Counts as page content"
                  hint="On when your code shows every column and row to visitors."
                  checked={s.published === true}
                  onChange={(on) => set({ published: on ? true : undefined })}
                />
                {/* Where its starting table is changed, before the code that reads it. */}
                <p className="field-hint schema-table-note">
                  Each placement starts from this table, which you change under Default table in Edit everywhere. A placement can change its
                  own in the inspector.
                </p>
                <TableCodeNote name={row.name} />
              </>
            )}
            {type === 'list' && (
              <>
                <Field label="Item name">
                  <DraftInput
                    className="input"
                    value={String(s.itemLabel ?? '')}
                    onLive={live(String(s.itemLabel ?? ''))}
                    onCommit={(v) => set({ itemLabel: v })}
                    placeholder="Item"
                    ariaLabel={named('item name')}
                  />
                </Field>
                <Field label="Most items" error={drafts.max?.message}>
                  <DraftInput
                    className="input"
                    value={shown('max', s.max === undefined ? '' : String(s.max))}
                    onLive={live(shown('max', s.max === undefined ? '' : String(s.max)))}
                    onCommit={commitCount('max', 'Most items')}
                    placeholder="Any"
                    id={settingId(row.key, 'max')}
                    ariaLabel={named('most items')}
                  />
                </Field>
              </>
            )}
          </div>
        </fieldset>
        {type === 'list' && <ItemFields row={row} onChange={onChange} readOnly={readOnly} />}
        {!list && ruled && (
          <div className="schema-rules">
            <PropRulesEditor
              def={ruled.def}
              prop={ruleKey(row)}
              schema={s as unknown as PropSchema}
              readOnly={readOnly}
              problems={ruled.problems.get(ruleKey(row))}
              refused={ruleDraftsOf(drafts)}
              onTyping={typing}
              onChange={({ refused, ...patch }) =>
                onChange({
                  ...row,
                  schema: withSchema(
                    Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, Array.isArray(v) && v.length ? v : undefined])) as Record<
                      string,
                      unknown
                    >
                  ),
                  ...(refused ? { drafts: withRuleDrafts(drafts, refused) } : {})
                })
              }
            />
          </div>
        )}
        <div className="schema-row-foot">
          <span className="field-hint grow">{placementNote}</span>
          {!readOnly && (
            // A list's only field stays: the button says so rather than going missing.
            <Tooltip label={list ? 'Remove field' : 'Remove property'} state={onRemove ? undefined : 'A list needs at least one field'}>
              <button
                type="button"
                className="btn btn-sm btn-ghost btn-danger schema-remove"
                aria-disabled={!onRemove || undefined}
                onClick={(e) => onRemove?.(e.detail === 0)}
                aria-label={list ? `Remove field ${title} from ${listTitle ?? list}` : `Remove property ${title}`}
              >
                <Trash2 aria-hidden="true" /> {list ? 'Remove field' : 'Remove property'}
              </button>
            </Tooltip>
          )}
        </div>
      </div>
    </fieldset>
  );
}

/** A row's handle: dragged to move it, or moved a place at a time with Up and Down while it is focused. */
function Grip({
  id,
  name,
  index,
  count,
  drag,
  onStep
}: {
  id: string;
  name: string;
  index: number;
  count: number;
  drag: ReturnType<ReturnType<typeof useListDrag>['grip']>;
  onStep: (step: -1 | 1) => void;
}) {
  return (
    <Tooltip label="Drag to reorder" state="Or press Up and Down">
      <button
        type="button"
        className="icon-btn sm schema-grip"
        aria-label={`Reorder ${name}, ${index + 1} of ${count}`}
        data-grip={id}
        {...drag}
        onKeyDown={(e) => {
          if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
          e.preventDefault();
          onStep(e.key === 'ArrowUp' ? -1 : 1);
        }}
      >
        <GripVertical aria-hidden="true" />
      </button>
    </Tooltip>
  );
}

/** The options of a choice, or the choices several-choice fields start with: one row each, a label and a value. */
function OptionsEditor({
  row,
  type,
  named,
  title,
  readOnly,
  onChange,
  onDiscard
}: {
  row: SchemaRow;
  type: 'enum' | 'choices';
  named: (what: string) => string;
  title: string;
  readOnly?: boolean;
  onChange: (r: SchemaRow) => void;
  onDiscard: (r: SchemaRow, message: string) => void;
}) {
  const rows = useContext(RowsContext)!;
  const typing = useContext(TypingContext);
  const uid = useId();
  const list = optionRows(row);
  const word = type === 'choices' ? 'choice' : 'option';
  const error = row.drafts?.options?.message;
  const problem = error ? optionProblem(type, list) : null;
  const called = (o: OptionRow) => o.label || o.value || `Untitled ${word}`;
  const at = (key: string) => `[data-option="${key}"]`;
  const commit = (next: OptionRow[]) => onChange(withOptions(row, next));
  const replace = (i: number, patch: Partial<OptionRow>) => commit(list.map((o, j) => (j === i ? { ...o, ...patch } : o)));
  const move = (from: number, to: number, focus: string) => {
    if (to < 0 || to >= list.length || from === to) return;
    rows.focus(focus);
    rows.moved(called(list[from]), to, list.length);
    commit(movedList(list, from, to));
  };
  const drag = useListDrag(
    list.map((o) => o.key),
    (from, to) => move(from, to, `[data-grip="${list[from].key}"]`)
  );
  const add = () => {
    const option = newOption(type, list);
    rows.autoNamed.add(option.key);
    rows.focus(`${at(option.key)} .schema-option-label`);
    commit([...list, option]);
  };
  // As for a property: removed by keyboard, focus goes to Undo; by pointer, to the neighbouring option.
  const remove = (i: number, byKeyboard: boolean) => {
    const after = list.filter((_, j) => j !== i);
    const neighbour = after[i] ?? after[i - 1];
    rows.focus(
      byKeyboard ? '.schema-undo .btn' : neighbour ? `${at(neighbour.key)} .schema-option-label` : `[data-add-option="${row.key}"]`
    );
    onDiscard(withOptions(row, after), `Removed the ${word} “${called(list[i])}” from “${title}”.`);
  };
  /** The field the options' problem is in, which the problems button goes to. */
  const field = (i: number, which: 'label' | 'value') =>
    problem && problem.index === i && problem.field === which
      ? { id: settingId(row.key, 'options'), 'aria-invalid': true, 'aria-describedby': `${uid}-error` }
      : {};
  // A choice keeps at least one option; several choices may start empty.
  const fixed = type === 'enum' && list.length < 2;
  return (
    <div className="schema-options" role="group" aria-label={named('options')}>
      <span className="field-label">{type === 'choices' ? 'Starting choices' : 'Options'}</span>
      {list.length > 0 && (
        <div className={`schema-option-cols${readOnly ? ' fixed' : ''}`} aria-hidden="true">
          <span>Label</span>
          <span>Value</span>
        </div>
      )}
      <div className="schema-option-list" {...drag.list}>
        {list.map((o, i) => (
          <div key={o.key} className={`schema-option${readOnly ? ' fixed' : ''}${drag.rowClass(i)}`} data-option={o.key} data-reorder>
            {!readOnly && (
              <Grip
                id={o.key}
                name={called(o)}
                index={i}
                count={list.length}
                drag={drag.grip(o.key, '.schema-option')}
                onStep={(step) => move(i, i + step, `[data-grip="${o.key}"]`)}
              />
            )}
            <DraftInput
              className="input schema-option-label"
              value={o.label}
              onLive={(text) => typing(text !== o.label)}
              onCommit={(text) => {
                const label = optionText(type, text);
                // A new option's value follows its label until it is typed; any other keeps the value it has.
                const value = rows.autoNamed.has(o.key)
                  ? optionValueFrom(
                      type,
                      label,
                      list.filter((x) => x !== o).map((x) => x.value)
                    )
                  : null;
                replace(i, { label, ...(value ? { value } : {}) });
              }}
              ariaLabel={named(`${word} ${i + 1} label`)}
              {...field(i, 'label')}
            />
            <DraftInput
              className="input mono schema-option-value"
              value={o.value}
              onLive={(text) => typing(text !== o.value)}
              onCommit={(text) => {
                const value = optionText(type, text);
                if (value !== o.value) rows.autoNamed.delete(o.key);
                replace(i, { value });
              }}
              ariaLabel={named(`${word} ${i + 1} value`)}
              {...field(i, 'value')}
            />
            {!readOnly && (
              <span className="schema-option-tools">
                <Tooltip label="Move up" state={i === 0 ? `It is the first ${word}` : undefined}>
                  <button
                    type="button"
                    className="icon-btn sm"
                    aria-label={`Move ${called(o)} up`}
                    disabled={i === 0}
                    data-move={`${o.key}:up`}
                    onClick={() => move(i, i - 1, moveFocus(o.key, i - 1, list.length, -1))}
                  >
                    <ArrowUp />
                  </button>
                </Tooltip>
                <Tooltip label="Move down" state={i === list.length - 1 ? `It is the last ${word}` : undefined}>
                  <button
                    type="button"
                    className="icon-btn sm"
                    aria-label={`Move ${called(o)} down`}
                    disabled={i === list.length - 1}
                    data-move={`${o.key}:down`}
                    onClick={() => move(i, i + 1, moveFocus(o.key, i + 1, list.length, 1))}
                  >
                    <ArrowDown />
                  </button>
                </Tooltip>
                <Tooltip label={`Remove ${word}`} state={fixed ? 'A choice needs at least one option' : undefined}>
                  <button
                    type="button"
                    className="icon-btn sm"
                    aria-label={`Remove ${word} ${called(o)}`}
                    aria-disabled={fixed || undefined}
                    onClick={(e) => !fixed && remove(i, e.detail === 0)}
                  >
                    <X />
                  </button>
                </Tooltip>
              </span>
            )}
          </div>
        ))}
      </div>
      {error && (
        <div className="field-error" id={`${uid}-error`}>
          {error}
        </div>
      )}
      {!readOnly && list.length < OPTION_LIMITS[type].count && (
        <button type="button" className="btn btn-sm btn-ghost schema-add-option" data-add-option={row.key} onClick={add}>
          <Plus aria-hidden="true" /> Add {word}
        </button>
      )}
    </div>
  );
}

/**
 * What a code component receives for a table property, and a start to copy: the site runtime's Table shows it in
 * full, with its links already resolved.
 */
function TableCodeNote({ name }: { name: string }) {
  const [copied, setCopied] = useState<'copied' | 'failed' | null>(null);
  const snippet = tableSnippet(name.trim());
  const copy = () =>
    void (navigator.clipboard?.writeText(snippet) ?? Promise.reject(new Error('No clipboard'))).then(
      () => setCopied('copied'),
      () => setCopied('failed')
    );
  return (
    // What it is and its Copy button first, so Copy is in view as soon as the snippet starts.
    <div className="schema-code-note" data-table-code-note>
      <div className="schema-copy">
        <span className="field-hint grow">
          Your code receives the table with its columns and rows, each cell’s links already resolved. Pass it to the site’s Table to show
          it:
        </span>
        <button type="button" className="btn btn-sm" onClick={copy}>
          {copied === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
          {copied === 'copied' ? 'Copied' : 'Copy snippet'}
        </button>
        <span className="sr-only" role="status">
          {copied === 'copied' ? 'Copied.' : copied === 'failed' ? 'Couldn’t copy. Select the snippet instead.' : ''}
        </span>
      </div>
      {copied === 'failed' && <span className="field-hint">Couldn’t copy. Select the snippet instead.</span>}
      <pre className="schema-snippet mono">{snippet}</pre>
    </div>
  );
}

/**
 * A list's item fields, edited as rows of their own inside the list's card: hairline rows under one column head, as a
 * collection's list field holds its fields, each opening to the same settings a property has.
 */
function ItemFields({ row, onChange, readOnly }: { row: SchemaRow; onChange: (r: SchemaRow) => void; readOnly?: boolean }) {
  const rows = useContext(RowsContext)!;
  const fields = row.fields ?? [];
  const own = row.name || 'New property';
  // Its controls are named by what the list is called, as its fields' Remove buttons are.
  const listTitle = String(row.schema.label ?? '').trim() || own;
  const problems = nameProblems(fields, rows.lastNamed.current);
  const named = (f: SchemaRow) => String(f.schema.label || f.name);
  const at = (key: string) => `[data-row-key="${key}"]`;
  const add = () => {
    const next = addItemField(row);
    const added = next.fields!.at(-1)!.key;
    rows.autoNamed.add(added);
    rows.open(added);
    rows.focus(`${at(added)} .schema-label`);
    onChange(next);
  };
  // Removed by keyboard, focus goes to Undo, one key away; by pointer, to the neighbouring field.
  const removeField = (i: number, byKeyboard: boolean) => {
    const after = fields.filter((_, j) => j !== i);
    const neighbour = after[i] ?? after[i - 1];
    rows.focus(byKeyboard ? '.schema-undo .btn' : `${at(neighbour ? neighbour.key : row.key)} .schema-row-toggle`);
    rows.change(
      removeItemField(row, i),
      `Removed the field “${named(fields[i])}” from “${String(row.schema.label || own)}”.`,
      fields[i].key
    );
  };
  const move = (from: number, to: number, focus: string) => {
    if (to < 0 || to >= fields.length || from === to) return;
    rows.focus(focus);
    rows.moved(named(fields[from]), to, fields.length);
    onChange({ ...row, fields: movedList(fields, from, to) });
  };
  const drag = useListDrag(
    fields.map((f) => f.key),
    (from, to) => move(from, to, `[data-grip="${fields[from].key}"]`)
  );
  const listProblems = listOwnProblems(row);
  return (
    <div className="schema-fields" role="group" aria-label={`${listTitle} item fields`} {...drag.list}>
      <div className="schema-fields-head">
        <span className="schema-fields-title">Item fields</span>
        <span className="badge" aria-label={plural(fields.length, 'field')}>
          {fields.length}
        </span>
      </div>
      {listProblems.map((m, i) => (
        <div key={m} className="field-error schema-list-problem" tabIndex={-1} data-list-problem={i}>
          {m}
        </div>
      ))}
      {fields.length > 0 && (
        <div className="schema-cols schema-field-cols" aria-hidden="true">
          <span />
          <span>Label</span>
          <span>Type</span>
          <span>Code name</span>
        </div>
      )}
      {fields.map((f, i) => (
        <RowEditor
          key={f.key}
          row={f}
          list={own}
          listTitle={listTitle}
          open={rows.isOpen(f.key)}
          problem={problems.get(f.key)}
          siblings={fields.filter((x) => x !== f).map((x) => x.name.trim())}
          readOnly={readOnly}
          index={i}
          count={fields.length}
          onMove={(step) => move(i, i + step, moveFocus(f.key, i + step, fields.length, step))}
          onGripMove={(step) => move(i, i + step, `[data-grip="${f.key}"]`)}
          drag={drag}
          onDiscard={(next, message) => rows.change(setItemField(row, i, next), message, f.key)}
          onToggle={() => rows.toggle(f.key)}
          onChange={(next) => onChange(setItemField(row, i, next))}
          onRetype={(next, lost) =>
            rows.change(
              setItemField(row, i, next),
              lost
                ? `Changed the field “${named(next)}” of “${String(row.schema.label || own)}” to ${typeLabel(next.schema)}. Its earlier settings were cleared.`
                : undefined,
              f.key
            )
          }
          onRemove={fields.length > 1 ? (byKeyboard) => removeField(i, byKeyboard) : undefined}
        />
      ))}
      {/* Under the fields, where a new one goes, as a collection's list adds its fields. */}
      {!readOnly && fields.length < MAX_ITEM_FIELDS && (
        <button type="button" className="btn btn-sm btn-ghost schema-add-field" onClick={add}>
          <Plus aria-hidden="true" /> Add field to {listTitle}
        </button>
      )}
    </div>
  );
}

/**
 * Where focus goes after a row moves: to the button that moved it, or to the other one when the row has reached an
 * end and that button is off.
 */
function moveFocus(key: string, to: number, count: number, step: -1 | 1): string {
  const end = step < 0 ? to === 0 : to === count - 1;
  const way = step < 0 ? (end ? 'down' : 'up') : end ? 'up' : 'down';
  return `[data-move="${key}:${way}"]`;
}

/** The ID of a setting's field, so the problems button can go to that one setting. */
const settingId = (key: string, setting: string) => `schema-${key}-${setting}`;
/** The settings that can hold a problem, in the order the card shows them. */
const PROBLEM_SETTINGS = ['default', 'min', 'max', 'step', 'options'];

/** A row's drafts key for text its conditional default at `i` refused (#4531). */
const RULE_DRAFT = 'conditionalDefault:';

/** The text a row's conditional defaults refused, by the default's place in the list. */
function ruleDraftsOf(drafts: NonNullable<SchemaRow['drafts']>): RefusedDefaults {
  return Object.fromEntries(
    Object.entries(drafts).flatMap(([k, d]) => (k.startsWith(RULE_DRAFT) ? [[Number(k.slice(RULE_DRAFT.length)), d]] : []))
  );
}

/** A row's drafts with those of its conditional defaults replaced by `refused`; undefined when none is left. */
function withRuleDrafts(drafts: NonNullable<SchemaRow['drafts']>, refused: RefusedDefaults): SchemaRow['drafts'] {
  const out = {
    ...Object.fromEntries(Object.entries(drafts).filter(([k]) => !k.startsWith(RULE_DRAFT))),
    ...Object.fromEntries(Object.entries(refused).map(([i, d]) => [`${RULE_DRAFT}${i}`, d]))
  };
  return Object.keys(out).length ? out : undefined;
}

/** A row's own fields (not its item fields'), as a selector. */
const ownPart = (key: string) => `[data-row-key="${key}"] > .schema-row-body > .schema-body-grid`;

/** One problem in the problems list: where it is and what it is, the rows to open on the way, and the field to focus. */
interface ProblemStop {
  id: string;
  where: string;
  message: string;
  open: string[];
  selector: string;
}
/** Each setting that can hold a problem, as its field is labelled. */
const SETTING_NAMES: Record<string, string> = { default: 'Default', min: 'Minimum', max: 'Maximum', step: 'Step', options: 'Options' };

/**
 * Every problem saving would refuse, in the order they are shown, as places to go: a code name, a row's settings, a
 * list's own need, then its item fields'. Of two rows sharing a code name, only the one to change is a stop.
 */
function problemStops(rows: SchemaRow[], lastNamed: string | null, ruleProblems: Map<string, string[]>): ProblemStop[] {
  const out: ProblemStop[] = [];
  const body = ownPart;
  const visit = (r: SchemaRow, names: Map<string, NameProblem>, parents: string[], path: string[]) => {
    const open = [...parents, r.key];
    const at = [...path, rowTitle(r)].join(' › ');
    // A property's rules (#4531): its problems are listed under them.
    if (!parents.length)
      (ruleProblems.get(ruleKey(r)) ?? []).forEach((message, i) =>
        out.push({
          id: `${r.key}:rules:${i}`,
          where: `${at} › Rules`,
          message,
          open,
          selector: `[data-row-key="${r.key}"] > .schema-row-body .schema-rules .prop-rule-problems`
        })
      );
    const name = names.get(r.key);
    if (name?.primary)
      out.push({
        id: `${r.key}:name`,
        where: `${at} › Code name`,
        message: name.message,
        open,
        selector: `${body(r.key)} > .schema-ident .schema-name`
      });
    // One stop per setting with a problem: text a setting refused, and a range that cannot hold a value (on Maximum).
    const drafts = r.drafts ?? {};
    const ranged = settingProblems(r).includes(RANGE_PROBLEM);
    const list = r.schema.type === 'list';
    for (const k of PROBLEM_SETTINGS.filter((k) => drafts[k] || (k === 'max' && ranged)))
      out.push({
        id: `${r.key}:${k}`,
        where: `${at} › ${k === 'max' && list ? 'Most items' : SETTING_NAMES[k]}`,
        message: drafts[k]?.message ?? RANGE_PROBLEM,
        open,
        selector: `#${settingId(r.key, k)}`
      });
    const ruled = Object.entries(drafts).find(([k]) => k.startsWith(RULE_DRAFT));
    if (ruled)
      out.push({
        id: `${r.key}:rule-drafts`,
        where: `${at} › Rules`,
        message: ruled[1].message,
        open,
        selector: `[data-row-key="${r.key}"] > .schema-row-body .schema-rules [aria-invalid="true"]`
      });
    const other = Object.entries(drafts).find(([k]) => !PROBLEM_SETTINGS.includes(k) && !k.startsWith(RULE_DRAFT));
    if (other)
      out.push({
        id: `${r.key}:settings`,
        where: `${at} › Settings`,
        message: other[1].message,
        open,
        selector: `${body(r.key)} > .schema-settings [aria-invalid="true"]`
      });
    if (!list) return;
    listOwnProblems(r).forEach((message, i) =>
      out.push({
        id: `${r.key}:list:${i}`,
        where: `${at} › Item fields`,
        message,
        open,
        selector: `[data-row-key="${r.key}"] > .schema-row-body > .schema-fields > [data-list-problem="${i}"]`
      })
    );
    const fields = r.fields ?? [];
    const fieldNames = nameProblems(fields, lastNamed);
    for (const f of fields) visit(f, fieldNames, open, [...path, rowTitle(r)]);
  };
  const names = nameProblems(rows, lastNamed);
  for (const r of rows) visit(r, names, [], []);
  return out;
}

const ignore = () => {};

/**
 * `onTyping` hears whether a text setting holds typed text that is not committed yet: the text commits when the
 * field is left, which pressing Save does first, so Save can be enabled while the author is still typing.
 */
export function PropSchemaEditor({
  rows,
  onChange,
  readOnly,
  onTyping,
  variantAxes
}: {
  rows: SchemaRow[];
  onChange: (rows: SchemaRow[]) => void;
  readOnly?: boolean;
  onTyping?: (typing: boolean) => void;
  /** The component's variant axes, which its properties' rules can test (#4531). */
  variantAxes?: ComponentDefinition['variantAxes'];
}) {
  const typing = onTyping ?? ignore;
  // Leaving the tab or closing the editor ends any typing it reported.
  useEffect(() => () => onTyping?.(false), [onTyping]);
  const root = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  // The last change that threw something away. It can be undone until the next edit, so undoing never loses work.
  const [undo, setUndo] = useState<{ message: string; before: SchemaRow[]; after: SchemaRow[]; key: string; parent?: string } | null>(null);
  // Not while the rows are locked (a save under way holds the ones it is writing).
  const undoable = !readOnly && undo && undo.after === rows ? undo : null;
  const pendingFocus = useRef<string | null>(null);
  const autoNamed = useRef(new Set<string>()).current;
  /** Where focus goes when `pendingFocus` finds nothing: the row the problem is in. */
  const fallbackFocus = useRef<string | null>(null);
  const lastNamed = useRef<string | null>(null);
  const problemsMenu = useMenu();
  /**
   * Keep a focused control clear of the sticky head, however tall the head currently is, and of its open card's line,
   * which sticks under the head while the card's fields scroll past.
   */
  const clearOfHead = (el: HTMLElement) => {
    const head = root.current?.querySelector('.schema-head');
    let scroller = root.current?.parentElement ?? null;
    while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    // The head's own controls (Undo) never go under it.
    if (!head || !scroller || head.contains(el)) return;
    // The stuck lines above it: its card's, and its item field's. Not a line the element holds (a whole row brought
    // into view) or sits in (a row's own toggle).
    const lines = ['.schema-rows > .schema-row.open', '.schema-field.open']
      .map((card) => el.closest(card)?.querySelector<HTMLElement>(':scope > .schema-row-head'))
      .filter((line): line is HTMLElement => !!line && !line.contains(el) && !el.contains(line));
    const bottom = Math.max(head.getBoundingClientRect().bottom, ...lines.map((line) => line.getBoundingClientRect().bottom));
    // A setting's label sits above its control, so it is kept clear too.
    const top = Math.min(el.getBoundingClientRect().top, el.closest<HTMLElement>('.field')?.getBoundingClientRect().top ?? Infinity);
    const covered = bottom + 4 - top;
    if (covered > 0) scroller.scrollTop -= covered;
  };
  // An open card's line sticks just under the head, so the head's height is kept where the styles can read it.
  useEffect(() => {
    const el = root.current;
    const head = el?.querySelector<HTMLElement>('.schema-head');
    if (!el || !head) return;
    const measure = () => el.style.setProperty('--schema-head-h', `${head.offsetHeight}px`);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(head);
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    const selector = pendingFocus.current;
    if (!selector) return;
    const fallback = fallbackFocus.current;
    pendingFocus.current = fallbackFocus.current = null;
    const el = root.current?.querySelector<HTMLElement>(selector) ?? (fallback ? root.current?.querySelector<HTMLElement>(fallback) : null);
    if (!el) return;
    // A problem is brought into view itself, since an open row can be taller than the list.
    // A setting comes into view with its label and its message; an option, as its own line.
    const target =
      el.closest<HTMLElement>('.schema-option') ??
      (el.matches('[aria-invalid="true"], .schema-list-problem')
        ? (el.closest<HTMLElement>('.schema-name-field') ?? el.closest<HTMLElement>('.field') ?? el)
        : (el.closest<HTMLElement>('.schema-row') ?? el));
    target.scrollIntoView({ block: 'nearest' });
    el.focus({ preventScroll: true });
    clearOfHead(target);
    if (el instanceof HTMLInputElement) el.select();
  }, [rows, open]);
  const problems = nameProblems(rows, lastNamed.current);
  // What the properties' rules can test, and what is wrong with them, as the rows stand (#4531).
  const ruleDef = ruleDefinition(rows, variantAxes);
  const rulesOf = { def: ruleDef, problems: groupedRuleProblems(ruleDef) };
  // Counted exactly as saving checks them: a name three rows share is two problems, the names to change.
  const problemCount = schemaProblems(rows, { variantAxes }).length;
  // Rules are checked once every property has a name of its own, as saving checks them.
  const ruleStops = schemaProblems(rows).length ? new Map<string, string[]>() : rulesOf.problems;
  /**
   * Go to a problem, opening the rows it is inside: a closed list and its closed item field both open on the way to
   * a field's code name.
   */
  const goToProblem = (stop: ProblemStop) => {
    pendingFocus.current = stop.selector;
    fallbackFocus.current = `[data-row-key="${stop.open.at(-1)}"] .schema-row-toggle`;
    setOpen((o) => new Set([...o, ...stop.open]));
  };
  /** Every problem by where it is and what it says, as each says it on its field; choosing one goes there. */
  const showProblems = (button: HTMLElement) =>
    problemsMenu.openAt(
      button,
      () =>
        problemStops(rows, lastNamed.current, ruleStops).map((stop) => ({
          id: stop.id,
          label: stop.where,
          description: stop.message,
          wrap: true,
          onSelect: () => goToProblem(stop)
        })),
      'Problems to fix'
    );
  /** Where the last moved row stands, said aloud. */
  const [said, setSaid] = useState('');
  const moved = (title: string, to: number, count: number) => setSaid(`${title} moved to ${to + 1} of ${count}.`);
  const move = (from: number, to: number, focus: string) => {
    if (to < 0 || to >= rows.length || from === to) return;
    pendingFocus.current = focus;
    moved(rowTitle(rows[from]), to, rows.length);
    onChange(movedList(rows, from, to));
  };
  const drag = useListDrag(
    rows.map((r) => r.key),
    (from, to) => move(from, to, `[data-grip="${rows[from].key}"]`)
  );
  const discard = (i: number, next: SchemaRow, message: string) => {
    const after = withRowRenamed(rows, i, next);
    setUndo({ message, before: rows, after, key: next.key });
    onChange(after);
  };
  const add = () => {
    // Nor a name another property's rules still call it by while its rename waits (ruleKey).
    const used = new Set(rows.flatMap((r) => [r.name, ruleKey(r)]));
    let n = 1;
    while (used.has(`prop${n}`)) n++;
    const row: SchemaRow = { key: rowKey(), name: `prop${n}`, schema: { type: 'string', label: `Property ${n}`, default: '' } };
    autoNamed.add(row.key);
    setOpen((o) => new Set(o).add(row.key));
    pendingFocus.current = `[data-row-key="${row.key}"] .schema-label`;
    onChange([...rows, row]);
  };
  const toggle = (key: string) =>
    setOpen((o) => {
      const next = new Set(o);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  // Removed by keyboard, focus goes to Undo, one key away; by pointer, to the neighbouring property.
  const remove = (i: number, byKeyboard: boolean) => {
    const row = rows[i];
    const after = withRowRemoved(rows, i);
    const neighbour = after[i] ?? after[i - 1];
    pendingFocus.current = byKeyboard
      ? '.schema-undo .btn'
      : neighbour
        ? `[data-row-key="${neighbour.key}"] .schema-row-toggle`
        : '.schema-add';
    setUndo({ message: `Removed “${String(row.schema.label || row.name)}”.`, before: rows, after, key: row.key });
    onChange(after);
  };
  const retyped = (i: number, next: SchemaRow, lost: boolean) => {
    const after = rows.map((x, j) => (j === i ? next : x));
    if (lost)
      setUndo({
        message: `Changed “${String(next.schema.label || next.name)}” to ${typeLabel(next.schema)}. Its earlier settings were cleared.`,
        before: rows,
        after,
        key: next.key
      });
    onChange(after);
  };
  const rowsApi: RowsApi = {
    isOpen: (key) => open.has(key),
    autoNamed,
    lastNamed,
    toggle,
    moved,
    open: (key) => setOpen((o) => new Set(o).add(key)),
    focus: (selector) => {
      pendingFocus.current = selector;
    },
    change: (next, message, focusKey) => {
      const after = rows.map((x) => (x.key === next.key ? next : x));
      if (message) setUndo({ message, before: rows, after, key: focusKey ?? next.key, parent: focusKey ? next.key : undefined });
      onChange(after);
    }
  };
  const restore = () => {
    if (!undoable) return;
    pendingFocus.current = `[data-row-key="${undoable.key}"] .schema-row-toggle`;
    // An item field comes back inside its list, which opens if it was closed meanwhile.
    const parent = undoable.parent;
    if (parent) setOpen((o) => new Set(o).add(parent));
    onChange(undoable.before);
    setUndo(null);
  };
  const addButton = !readOnly && (
    <button type="button" className="btn btn-sm schema-add" onClick={add}>
      <Plus aria-hidden="true" /> Add property
    </button>
  );
  return (
    <TypingContext.Provider value={typing}>
      <RowsContext.Provider value={rowsApi}>
        <RulesContext.Provider value={rulesOf}>
          {/* Leaving a field commits it (or, after Escape, abandons it), so its typing is over either way. */}
          <div
            className={`schema-editor${readOnly ? '' : ' reorderable'}`}
            ref={root}
            onFocus={(e) => (e.target as HTMLElement).closest('.schema-row') && clearOfHead(e.target as HTMLElement)}
            onBlur={() => typing(false)}
          >
            <div className="schema-head">
              {rows.length > 0 && (
                <div className="schema-bar">
                  <p className="schema-intro">The inspector lists them in this order.</p>
                  {/* The two buttons stay together at the end, whatever the intro takes. */}
                  <span className="schema-bar-actions">
                    {problemCount > 0 && (
                      <Tooltip label="See where they are" state="Saving waits until these are fixed">
                        <button
                          type="button"
                          className="btn btn-sm schema-problems"
                          {...problemsMenu.triggerProps('problems')}
                          onClick={(e) => showProblems(e.currentTarget)}
                        >
                          <CircleAlert aria-hidden="true" /> {plural(problemCount, 'problem')} to fix
                          <ChevronDown className="schema-problems-more" aria-hidden="true" />
                        </button>
                      </Tooltip>
                    )}
                    {addButton}
                  </span>
                </div>
              )}
              {/* The count is said aloud as it changes; the button itself is not a live region, so it is not read twice. */}
              <span className="sr-only" role="status">
                {problemCount > 0 ? `${plural(problemCount, 'problem')} to fix before saving.` : ''}
              </span>
              <span className="sr-only" role="status">
                {said}
              </span>
              {/* What was undone is said aloud on its own; the bar shows it beside its button, which names it too. */}
              <span className="sr-only" role="status">
                {undoable?.message ?? ''}
              </span>
              {undoable && (
                <div className="schema-undo">
                  <span className="grow" aria-hidden="true">
                    {undoable.message}
                  </span>
                  <button type="button" className="btn btn-sm" onClick={restore} aria-label={`Undo: ${undoable.message}`}>
                    <Undo2 aria-hidden="true" /> Undo
                  </button>
                </div>
              )}
              {rows.length > 0 && (
                // One head over the rows' columns, as a collection's fields have, instead of the same words on every row.
                <div className="schema-cols" aria-hidden="true">
                  <span />
                  <span>Label</span>
                  <span>Type</span>
                  <span>Code name</span>
                </div>
              )}
              {/* Drawn only while the head is stuck over scrolled rows. */}
              <span className="schema-head-rule" aria-hidden="true" />
            </div>
            {rows.length > 0 && (
              <div className="schema-rows" {...drag.list}>
                {rows.map((r, i) => (
                  <RowEditor
                    key={r.key}
                    row={r}
                    open={open.has(r.key)}
                    problem={problems.get(r.key)}
                    siblings={rows.filter((x) => x !== r).map((x) => x.name.trim())}
                    readOnly={readOnly}
                    index={i}
                    count={rows.length}
                    onMove={(step) => move(i, i + step, moveFocus(r.key, i + step, rows.length, step))}
                    onGripMove={(step) => move(i, i + step, `[data-grip="${r.key}"]`)}
                    drag={drag}
                    onDiscard={(next, message) => discard(i, next, message)}
                    onToggle={() => toggle(r.key)}
                    onChange={(next) => onChange(withRowRenamed(rows, i, next))}
                    onRetype={(next, lost) => retyped(i, next, lost)}
                    onRemove={(byKeyboard) => remove(i, byKeyboard)}
                  />
                ))}
              </div>
            )}
            {!rows.length && (
              <div className="schema-empty">
                <span className="schema-empty-icon" aria-hidden="true">
                  <SlidersHorizontal />
                </span>
                <p className="schema-empty-title">No properties yet</p>
                <p className="schema-empty-text">
                  Each property gives this component a control in the inspector, such as a heading to type or an image to choose. Your code
                  reads it by its code name: <code className="schema-code">{'let { name } = $props()'}</code>
                </p>
                {addButton}
              </div>
            )}
          </div>
          {problemsMenu.node}
        </RulesContext.Provider>
      </RowsContext.Provider>
    </TypingContext.Provider>
  );
}
