import { useId, useRef, useState, useEffect } from 'react';
import type { FontCategory, ProjectState } from '@shared/types';
import {
  FAMILY_KEYWORDS,
  fontStackEntries,
  stackEntryKey,
  importedFontStack,
  isFontCategory,
  projectFontFamilies,
  projectFontStack,
  stackFallback,
  withFallback
} from '@shared/fonts';
import { fontFamilies, installedFonts } from '@catalogue/fonts';
import { Library, Upload } from 'lucide-react';
import { FONT_LIBRARY, type LibraryFontRef } from '@catalogue/font-library';
import { api, getState, toast } from '../store';
import { FontLibraryDialog } from './FontLibraryDialog';
import { Tooltip } from '../components/Tooltip';

/** The entry shown while a font follows another; choosing a font gives it its own. */
const FOLLOWING = '__following';
/** The value of a font library family not yet in the project: choosing it adds it, then uses it (#1916). */
const LIBRARY = '__library:';
/** Fonts that need no download; the project's installed web fonts are listed above them. */
const SYSTEM_FONT_CHOICES = [
  { label: 'System sans-serif', value: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" },
  { label: 'Georgia (serif)', value: "Georgia, 'Times New Roman', serif" },
  { label: 'Helvetica / Arial', value: "'Helvetica Neue', Helvetica, Arial, sans-serif" },
  { label: 'Monospace', value: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace" }
];

/** The fallbacks an imported font whose files do not say what kind of face it is can end in. */
const FALLBACK_CHOICES: ReadonlyArray<{ label: string; value: FontCategory }> = [
  { label: 'Sans-serif', value: 'sans-serif' },
  { label: 'Serif', value: 'serif' },
  { label: 'Monospace', value: 'monospace' }
];

/** The first family in a font stack, as a person would name it ("Fraunces", not "'Fraunces Variable'"). */
export const familyName = (stack: string) =>
  (stack.split(',')[0] ?? '')
    .replace(/['"]/g, '')
    .replace(/\s+Variable$/i, '')
    .trim() || stack;

/**
 * The stacks FontSelect offers for a project (its imported fonts, the theme's and the system's), each as it is chosen,
 * with the fallback of every kind for an imported font whose kind is unknown: the stacks a font came with, whose
 * fallbacks are its own rather than the author's (#4528).
 */
export function fontChoiceStacks(state: ProjectState): string[] {
  const imported = projectFontFamilies(state).flatMap((f) =>
    f.category ? [importedFontStack(f.family, f.category)] : FALLBACK_CHOICES.map((c) => importedFontStack(f.family, c.value))
  );
  return [...imported, ...installedFonts(state).map((f) => f.stack), ...SYSTEM_FONT_CHOICES.map((f) => f.value)];
}

/**
 * The stack the font a stack leads with came with: the theme's value for the style, or the stack it is offered with,
 * by its first family. Its fallbacks are the font's own, so only the ones beyond them are the author's (#4528).
 */
export function fontPreset(state: ProjectState, stack: string, themeValue?: string): string | undefined {
  const lead = fontStackEntries(stack)[0];
  if (!lead) return undefined;
  const key = stackEntryKey(lead);
  const tail = fontStackEntries(stack).slice(1).map(stackEntryKey);
  const inTail = new Set(tail);
  // An imported font of unknown kind is offered with each kind's fallback. The one it was chosen with is the one its
  // stack still starts with (the author's own are added after it), else the one sharing the most fallbacks.
  let best: { stack: string; lead: number; shared: number } | undefined;
  for (const p of [...(themeValue ? [themeValue] : []), ...fontChoiceStacks(state)]) {
    const [first, ...rest] = fontStackEntries(p).map(stackEntryKey);
    if (!first || first !== key) continue;
    let lead = 0;
    while (lead < rest.length && rest[lead] === tail[lead]) lead++;
    const shared = rest.filter((e) => inTail.has(e)).length;
    if (!best || lead > best.lead || (lead === best.lead && shared > best.shared)) best = { stack: p, lead, shared };
  }
  return best?.stack;
}

/**
 * A font chosen by name: the project's imported fonts, the installed web fonts and system fonts. A stack that
 * matches none (typed by hand, or written by the assistant) shows as itself, and a font that follows another
 * shows what it follows until a font is chosen. With `importable`, a button beside it adds a font file and
 * chooses it: adding one is an action of its own, never an entry in the list.
 */
export function FontSelect({
  id,
  state,
  stack,
  follows,
  label,
  exclude,
  importable,
  autoFocus,
  describedBy,
  fallbackChoice = true,
  onChoose
}: {
  id?: string;
  state: ProjectState;
  /** The stack in effect, a followed font already resolved. */
  stack: string;
  /** The label of the font this one follows, when it follows one. */
  follows?: string | null;
  /** An accessible name, when no <label> points at `id`. */
  label?: string;
  /** An imported family to leave out (one being removed). */
  exclude?: string;
  /** Offer "Add a font file" beside the list, choosing the added font here; the button is named for this (as "Add a font file for {importable}"). */
  importable?: string;
  /** Focus the list as it appears. */
  autoFocus?: boolean;
  /** The id of text that describes the list. */
  describedBy?: string;
  /** Ask which kind of fallback an imported font of unknown kind ends in; off where its fallbacks are edited in full (#4528). */
  fallbackChoice?: boolean;
  onChoose: (stack: string) => unknown;
}) {
  const imported = projectFontFamilies(state)
    .filter((f) => f.family.toLowerCase() !== exclude?.toLowerCase())
    .map((f) => ({ label: f.family, value: importedFontStack(f.family, f.category), unknownKind: !f.category }));
  // A family being removed is left out wherever it leads a stack, built-in choices included ("Georgia (serif)" for an imported Georgia).
  const leads = (value: string) => fontFamilies(value)[0]?.toLowerCase() === exclude?.toLowerCase();
  const builtIn = [
    ...installedFonts(state).map((f) => ({ label: `${f.name} (${f.category})`, value: f.stack })),
    ...SYSTEM_FONT_CHOICES
  ].filter((f) => !exclude || !leads(f.value));
  const all = [...imported, ...builtIn];
  // An equivalent stack (same first family) shows as that font; the stored value stays until a new choice.
  const primary = fontFamilies(stack)[0]?.toLowerCase();
  const selected = all.find((f) => f.value === stack) ?? all.find((f) => fontFamilies(f.value)[0]?.toLowerCase() === primary);
  const fallbackId = `${useId()}-fallback`;
  const [browsing, setBrowsing] = useState(false);
  const [adding, setAdding] = useState<string | null>(null);
  const mounted = useRef(true);
  // The stack in effect now: a font added or imported for an earlier one never replaces a choice made since.
  const latest = useRef(stack);
  latest.current = stack;
  useEffect(
    () => () => {
      mounted.current = false;
    },
    []
  );
  // The font library's families the project doesn't have yet, offered where a font can be added (#1916).
  const have = new Set(projectFontFamilies(state).map((f) => f.family.toLowerCase()));
  const library = importable
    ? FONT_LIBRARY.filter((f) => !have.has(f.name.toLowerCase()) && f.name.toLowerCase() !== exclude?.toLowerCase())
    : [];
  /** Add a family from the font library and use it here, once the project has it. */
  const addFromLibrary = async (ref: LibraryFontRef, name: string) => {
    const key = getState().snapshot?.workspaceKey;
    if (!key || adding) return;
    setAdding(name);
    const was = latest.current;
    const r = await api.project
      .addLibraryFont(ref, key)
      .catch((e: Error) => ({ ok: false, message: e.message }) as Awaited<ReturnType<typeof api.project.addLibraryFont>>);
    if (mounted.current) setAdding(null);
    // An answer for a project since closed, or for a picker since gone, chooses nothing.
    if (!mounted.current || getState().snapshot?.workspaceKey !== key) return;
    if (!r.ok || !r.stack) return toast(r.message ?? `${name} could not be added.`, 'error');
    if (r.note) toast(r.note, 'info');
    if (latest.current === was) onChoose(r.stack);
  };
  // An imported font whose files do not say what kind of face it is: the author says which fallback it ends in (#1490).
  // A bare keyword ("serif") is no font, even beside an imported family of that name.
  const askFallback =
    fallbackChoice &&
    !follows &&
    !!selected &&
    'unknownKind' in selected &&
    selected.unknownKind === true &&
    !FAMILY_KEYWORDS.has(stack.split(',')[0].trim().toLowerCase());
  const fallback = askFallback ? stackFallback(stack) : undefined;
  /** Bring in a web font and use it straight away. */
  const importFont = async () => {
    const key = getState().snapshot?.workspaceKey;
    const was = latest.current;
    const r: { ok: boolean; assetIds: string[]; message?: string; note?: string } = await api.project
      .importAssets(undefined, 'font')
      .catch((e: Error) => ({ ok: false, assetIds: [] as string[], message: `The font couldn’t be added: ${e.message}` }));
    // A project since closed hears nothing of it.
    if (getState().snapshot?.workspaceKey !== key) return;
    const said = [r.note, r.message].filter(Boolean).join(' ');
    if (said) toast(said, r.message && !r.assetIds.length ? 'error' : 'info');
    // A picker since gone, or a font chosen meanwhile, chooses nothing.
    if (!mounted.current || latest.current !== was) return;
    const doc = getState().snapshot?.state.assets.assets ?? {};
    const font = r.assetIds.map((a) => doc[a]).find((a) => a?.kind === 'font' && a.font);
    // The family being removed is never its own replacement.
    if (font?.font && font.font.family.toLowerCase() === exclude?.toLowerCase())
      return toast(`${font.font.family} is the font being removed. Choose another font.`, 'error');
    // Its family as the project has it now, with any files it joined, so its fallback is the family's kind.
    const now = getState().snapshot?.state;
    if (font?.font) onChoose(now ? projectFontStack(now, font.font.family) : importedFontStack(font.font.family, font.font.category));
    else if (r.assetIds.length) toast('That file is not a font. Choose a WOFF2, WOFF, TTF or OTF file.', 'error');
  };
  const select = (
    <select
      id={id}
      className="select sm"
      aria-label={label}
      aria-describedby={describedBy}
      autoFocus={autoFocus}
      value={follows ? FOLLOWING : (selected?.value ?? '')}
      disabled={!!adding}
      aria-busy={adding ? true : undefined}
      onChange={(e) => {
        const v = e.target.value;
        if (v.startsWith(LIBRARY)) {
          const f = FONT_LIBRARY.find((x) => x.id === v.slice(LIBRARY.length));
          if (f) void addFromLibrary({ source: 'bundled', id: f.id }, f.name);
        } else if (v && v !== FOLLOWING) onChoose(v);
      }}
    >
      {follows ? (
        <option value={FOLLOWING}>Same as {follows}</option>
      ) : (
        !selected && <option value="">{stack ? `Custom: ${familyName(stack)}` : 'Choose a font…'}</option>
      )}
      {imported.length > 0 && (
        <optgroup label="Imported fonts">
          {imported.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label}
            </option>
          ))}
        </optgroup>
      )}
      <optgroup label="Built-in fonts">
        {builtIn.map((f) => (
          <option key={f.label} value={f.value}>
            {f.label}
          </option>
        ))}
      </optgroup>
      {library.length > 0 && (
        <optgroup label="Font library (added when chosen)">
          {library.map((f) => (
            <option key={f.id} value={`${LIBRARY}${f.id}`}>
              {f.name} ({f.category})
            </option>
          ))}
        </optgroup>
      )}
    </select>
  );
  const control = importable ? (
    <div className="font-select">
      {select}
      <Tooltip label="Browse fonts" state="Use a font from the library here">
        <button
          type="button"
          className="icon-btn md"
          aria-label={`Browse the font library for ${importable}`}
          disabled={!!adding}
          onClick={() => setBrowsing(true)}
        >
          <Library />
        </button>
      </Tooltip>
      <Tooltip label="Add a font file" state="Use it here">
        <button
          type="button"
          className="icon-btn md"
          aria-label={`Add a font file for ${importable}`}
          disabled={!!adding}
          onClick={() => void importFont()}
        >
          <Upload />
        </button>
      </Tooltip>
      {browsing && (
        <FontLibraryDialog
          purpose={`Use for ${importable}`}
          exclude={exclude}
          onClose={() => setBrowsing(false)}
          onAdded={(f) => onChoose(f.stack)}
        />
      )}
    </div>
  ) : (
    select
  );
  // The same wrapper either way, so the font select keeps focus when the fallback row comes or goes.
  return (
    <div className="font-select-group">
      {control}
      {adding && (
        <p className="font-select-status muted" role="status">
          Adding {adding}…
        </p>
      )}
      {askFallback && (
        <div className="font-select-fallback">
          <label htmlFor={fallbackId}>Fallback</label>
          <Tooltip state="Shown while the font loads, and for any character its file lacks">
            <select
              id={fallbackId}
              className="select sm"
              disabled={!!adding}
              value={fallback ?? ''}
              onChange={(e) => {
                const v = e.target.value;
                if (isFontCategory(v)) onChoose(withFallback(stack, v));
              }}
            >
              {!fallback && <option value="">{fallback === null ? 'Custom fallback' : 'None'}</option>}
              {FALLBACK_CHOICES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </Tooltip>
        </div>
      )}
    </div>
  );
}
