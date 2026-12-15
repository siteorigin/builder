/**
 * Saved styles (#5312, #5947): the personal style library, in Site styles' Basics. The author saves this site's styles
 * under a name, kept on this computer for every project, and applies saved styles to the site open now after reviewing
 * what they change here: the styles that take new values, their own styles added (and under which name, when the site
 * already has one by it), the site-wide choices, and what this site can't take and why. Applying is one change, so one
 * Undo puts the site's styles back. The author's own color schemes (#5601) are in the same library, listed here to rename
 * or remove, and chosen among the Style variations of a site on their theme.
 *
 * The library is browsed by sight: each design is pictured in its own background, ink and accent, with its headings'
 * font, so two designs that share their colors still differ by their type. Choosing one shows it beside the list, with
 * what applying it changes; the footer's Apply names it. Saving the site's design sits above, and renaming and removing
 * are in each design's menu.
 */
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { Check, CircleAlert, Ellipsis, Library, MousePointerClick } from 'lucide-react';
import type { ProjectState } from '@shared/types';
import { isColorScheme, savedStyleName, type SavedSiteStyle, type SavedStyle } from '@shared/style-preset';
import type { PresetPlan } from '@engine/style-preset';
import { effectiveTokens } from '@engine/effective-tokens';
import { reviewStylePreset } from '../lib/project-worker/queries/style-preset';
import { sameProject, useProjectAnswer, useShownProject } from '../lib/project-worker/use-answer';
import { projectDisplayName } from '@shared/project-name';
import { parseColor } from '@shared/color';
import { contrastBetween } from '@shared/contrast';
import { findTheme, siteTheme } from '@catalogue/index';
import { variationColors, variationFonts, type StyleColors, type StyleFont } from '@catalogue/site-look';
import { api, commitOps, toast, undoAction, useStore } from '../store';
import { libraryChanged } from '../lib/saved-components';
import { isRemoteShell } from '../lib/remote-session';
import { Facts, Modal, useMenu } from '../components/ui';
import { PlanReview, planHeadline } from './PresetReview';
import { TokenImport } from './TokenImport';
import './PersonalStyles.css';

/** How a design is pictured: its colors by role (any it does not set left out, never filled from another) and its fonts. */
interface Look {
  colors: StyleColors;
  type: StyleFont[];
}

const noLook: Look = { colors: {}, type: [] };

/**
 * A saved entry's look: its theme's styles with its own laid over them, the way applying it lays them over a site on
 * that theme. A theme this computer no longer has pictures only what the entry sets itself.
 */
function lookOf(s: SavedStyle): Look {
  const theme = findTheme(s.theme.id);
  if (isColorScheme(s)) return { colors: variationColors(theme?.tokens ?? [], { tokens: s.colors }), type: [] };
  const tokens = [...(theme?.tokens ?? []), ...s.styles.custom];
  const variation = { tokens: s.styles.overrides };
  return { colors: variationColors(tokens, variation), type: variationFonts(tokens, theme?.fonts ?? [], variation) };
}

const fontFor = (look: Look, role: 'display' | 'body') => look.type.find((f) => f.role === role || f.role === 'both');

/** Text that reads on `color`: white or near-black, whichever contrasts more. For a design that sets no text-on-brand color. */
function readableOn(color: string | undefined): string | undefined {
  const c = color ? parseColor(color) : null;
  if (!c) return undefined;
  const white = { r: 255, g: 255, b: 255 };
  const ink = { r: 17, g: 17, b: 17 };
  return contrastBetween(c, white) >= contrastBetween(c, ink) ? '#ffffff' : '#111111';
}

/**
 * A design's colors as its pictures paint them, each in its own role. One it does not set is left to the editor's own
 * surface, text or border (PersonalStyles.css), so a missing ground never shows another role's color in its place.
 */
function sheetVars({ colors: c }: Look): CSSProperties {
  const vars = {
    '--sheet-bg': c.background,
    '--sheet-ink': c.text ?? readableOn(c.background),
    '--sheet-brand': c.brand,
    '--sheet-accent': c.accent,
    '--sheet-on-brand': c.onBrand ?? readableOn(c.brand)
  };
  return Object.fromEntries(Object.entries(vars).filter(([, v]) => v)) as CSSProperties;
}

/** The small picture of a design on its card: "Aa" in its headings' font and ink on its ground, with its brand and accent. */
function Thumb({ look, chosen, scheme }: { look: Look; chosen?: boolean; scheme?: boolean }) {
  const display = fontFor(look, 'display');
  return (
    <span className={scheme ? 'psl-thumb is-scheme' : 'psl-thumb'} style={sheetVars(look)} aria-hidden="true">
      {/* A color scheme has no type of its own: its picture is its colors alone, its ink a chip beside its brand and accent. */}
      {!scheme && (
        <span className="psl-thumb-aa" style={{ fontFamily: display?.stack }}>
          Aa
        </span>
      )}
      <span className="psl-thumb-chips">
        {scheme && look.colors.text && <i className="psl-chip-ink" />}
        {look.colors.brand && <i className="psl-chip-brand" />}
        {look.colors.accent && <i className="psl-chip-accent" />}
      </span>
      {chosen && (
        <span className="psl-mark">
          <Check />
        </span>
      )}
    </span>
  );
}

/** A date a design was saved on, as its card says it: the day, and the time too when another was saved that day. */
const savedDay = (iso: string, withTime: boolean) =>
  new Date(iso).toLocaleString(undefined, withTime ? { dateStyle: 'medium', timeStyle: 'short' } : { dateStyle: 'medium' });

/** What the fonts of a design are, in words: "Headings in Fraunces, text in Inter". */
function fontsLine(type: StyleFont[]): string | null {
  if (!type.length) return null;
  const both = type.find((f) => f.role === 'both');
  if (both) return `Headings and text in ${both.name}`;
  const display = type.find((f) => f.role === 'display');
  const body = type.find((f) => f.role === 'body');
  return [display && `Headings in ${display.name}`, body && `text in ${body.name}`].filter(Boolean).join(', ');
}

type CardMode = 'show' | 'rename' | 'remove';

/**
 * Focus back on `el` when the control that had it was disabled while it worked and focus fell to the page: a press of
 * Save, Rename, Remove or Apply leaves the person where they were, whatever came of it.
 */
const keepFocus = (el: HTMLElement | null | undefined) =>
  requestAnimationFrame(() => {
    if (el?.isConnected && (!document.activeElement || document.activeElement === document.body)) el.focus();
  });

/** One saved design in the library: chosen to review it, renamed in place, or removed after asking. */
function LibraryCard({
  style,
  look,
  chosen,
  onChoose,
  disabled,
  facts,
  onRemoved,
  onRenamed,
  menu,
  current,
  mode,
  onMode,
  keysId
}: {
  style: SavedStyle;
  look: Look;
  chosen: boolean;
  onChoose: () => void;
  disabled: boolean;
  facts: string[];
  /** After it is removed: where focus goes, since its card is gone. */
  onRemoved: () => void;
  /** Renamed: the list says the new name at once, before the library is read again. */
  onRenamed: (name: string) => void;
  menu: ReturnType<typeof useMenu>;
  /** The card the list's one Tab stop is on: its pick and its menu take Tab, the others are reached with the arrows. */
  current: boolean;
  mode: CardMode;
  onMode: (mode: CardMode) => void;
  /** The instruction that the arrow keys move between designs, said on the card that holds the list's Tab stop. */
  keysId: string;
}) {
  const [name, setName] = useState(style.name);
  // Renaming or asking before a removal, one card at a time: the dialog holds which card and which.
  const setMode = (m: CardMode) => {
    if (m === 'rename') setName(style.name);
    onMode(m);
  };
  const [busy, setBusy] = useState(false);
  const pick = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLLIElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  // Back from renaming or asking, focus returns to the card it was on. Not once Rename or Remove is pressed: Keep,
  // Cancel and Escape can't take back what is already on its way.
  const back = () => {
    if (busy) return;
    setMode('show');
    setName(style.name);
    requestAnimationFrame(() => pick.current?.focus());
  };
  const rename = async () => {
    setBusy(true);
    const r = await api.project.renameSavedStyle(style.id, name).catch((e: Error) => ({ ok: false, message: e.message, name: undefined }));
    setBusy(false);
    if (!r.ok) {
      keepFocus(field.current);
      return toast(r.message ?? `${style.name} couldn’t be renamed.`, 'error');
    }
    onRenamed(r.name ?? savedStyleName(name) ?? style.name);
    libraryChanged();
    setMode('show');
    requestAnimationFrame(() => pick.current?.focus());
  };
  const remove = async () => {
    setBusy(true);
    const r = await api.project.removeSavedStyle(style.id).catch((e: Error) => e);
    setBusy(false);
    if (r instanceof Error) {
      keepFocus(keepRef.current);
      return toast(`${style.name} couldn’t be removed from your library: ${r.message}`, 'error');
    }
    onRemoved();
    libraryChanged();
    toast(r === 'removed' ? `Removed ${style.name} from your library.` : `${style.name} was no longer in your library.`, 'info');
  };
  const scheme = isColorScheme(style);
  // The fonts by name: two serif headings that fall back to the same system font still differ here.
  const fonts = look.type.length ? look.type.map((f) => f.name).join(' and ') : null;
  return (
    <li ref={card} className={chosen ? 'psl-card is-chosen' : 'psl-card'} data-saved-style={style.name} data-saved-style-id={style.id}>
      {mode === 'rename' ? (
        <form
          className="psl-rename"
          onSubmit={(e) => {
            e.preventDefault();
            void rename();
          }}
          // Escape leaves the name as it was and stays in the dialog.
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.stopPropagation();
            back();
          }}
        >
          <Thumb look={look} chosen={chosen} scheme={isColorScheme(style)} />
          <span className="psl-rename-field">
            <input
              className="input"
              aria-label={`New name for ${style.name}`}
              value={name}
              maxLength={60}
              ref={field}
              autoFocus
              data-card-focus
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => setName(e.target.value)}
            />
            <span className="psl-rename-actions">
              <button type="submit" className="btn btn-sm" disabled={busy || !name.trim()}>
                Rename
              </button>
              <button type="button" className="btn btn-sm" onClick={back}>
                Cancel
              </button>
            </span>
          </span>
        </form>
      ) : (
        <>
          <button
            ref={pick}
            type="button"
            className="psl-pick"
            aria-pressed={chosen}
            tabIndex={current ? 0 : -1}
            aria-describedby={current ? keysId : undefined}
            onClick={onChoose}
            data-saved-style-pick
          >
            <Thumb look={look} chosen={chosen} scheme={scheme} />
            <span className="psl-text">
              <span className="psl-name">{style.name}</span>
              <span className="sr-only">, </span>
              {scheme ? (
                <span className="psl-fonts">
                  <span className="badge psl-kind">Color scheme</span>
                </span>
              ) : (
                fonts && <span className="psl-fonts">{fonts}</span>
              )}
              <span className="sr-only">, </span>
              <Facts className="psl-facts">{facts}</Facts>
            </span>
          </button>
          {mode === 'remove' ? (
            <div
              className="psl-confirm"
              role="group"
              aria-label={`Remove ${style.name} from your library?`}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                e.stopPropagation();
                back();
              }}
            >
              <span className="psl-confirm-q">Remove from your library?</span>
              <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => void remove()} data-saved-style-remove>
                Remove
              </button>
              {/* Focused as it appears, as the rename field is: the safe answer is the one Enter gives. */}
              <button ref={keepRef} type="button" className="btn btn-sm" autoFocus onClick={back} data-card-focus data-autofocus>
                Keep
              </button>
            </div>
          ) : (
            <button
              type="button"
              className="icon-btn sm psl-menu"
              aria-label={`Manage ${style.name}`}
              disabled={disabled}
              tabIndex={current ? 0 : -1}
              {...menu.triggerProps(style.id)}
              onClick={(e) =>
                menu.openAt(
                  e.currentTarget,
                  [
                    { label: 'Rename…', onSelect: () => setMode('rename') },
                    { label: 'Remove…', danger: true, onSelect: () => setMode('remove') }
                  ],
                  `${style.name} ${scheme ? 'color scheme' : 'saved styles'}`,
                  // The button is gone once Rename or Remove is chosen: focus goes to what took its place on the card.
                  {
                    returnTo: () =>
                      card.current?.querySelector<HTMLElement>('[data-card-focus]') ??
                      card.current?.querySelector<HTMLElement>('.psl-menu') ??
                      pick.current
                  }
                )
              }
            >
              <Ellipsis aria-hidden="true" />
            </button>
          )}
        </>
      )}
    </li>
  );
}

/** The chosen design, beside the list: pictured large in its own colors and type, where it came from, then the review. */
function Detail({ entry, look, children, headingId }: { entry: SavedStyle; look: Look; children: ReactNode; headingId: string }) {
  const display = fontFor(look, 'display');
  const body = fontFor(look, 'body');
  const fonts = fontsLine(look.type);
  const scheme = isColorScheme(entry);
  return (
    <div className="psd" data-saved-style-detail={entry.name}>
      <div className="psd-sheet" style={sheetVars(look)}>
        <h3 id={headingId} className="psd-heading" style={{ fontFamily: display?.stack }}>
          {entry.name}
        </h3>
        <p className="psd-text" aria-hidden="true" style={{ fontFamily: body?.stack }}>
          {scheme
            ? 'A sample of its ink on its background, with its brand and accent.'
            : 'A sample of this design’s text, in its colors and fonts.'}
        </p>
        {(look.colors.brand || look.colors.accent) && (
          <span className="psd-sample" aria-hidden="true">
            {look.colors.brand && <span className="psd-button">Button</span>}
            {look.colors.accent && <span className="psd-accent" />}
          </span>
        )}
      </div>
      <div className="psd-meta">
        <Facts className="psd-facts">
          {entry.from ? `Saved from ${entry.from}, a site on ${entry.theme.name}` : `Saved from a site on ${entry.theme.name}`}
          {savedDay(entry.savedAt, true)}
        </Facts>
        {fonts && <p className="psd-fonts">{fonts}</p>}
      </div>
      {children}
    </div>
  );
}

/** What applying `style` to the site does, as the review lists it. */
function Review({ style, plan, theme }: { style: SavedSiteStyle; plan: PresetPlan; theme: { id: string; name: string } }) {
  return (
    <PlanReview plan={plan} testId="saved-style-review" source="the saved style">
      {style.theme.id !== theme.id && (
        <p className="ps-note">
          Saved from a site on {style.theme.name}. Where {theme.name} has the same styles they take the saved values, and the rest are left
          out.
        </p>
      )}
    </PlanReview>
  );
}

function SavedStylesDialog({ state, onClose, say }: { state: ProjectState; onClose: () => void; say: (text: string) => void }) {
  const snap = useStore((s) => s.snapshot);
  const libraryVersion = useStore((s) => s.libraryVersion);
  const [list, setList] = useState<SavedStyle[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  // Asked again from the failure note's Try again, as a change to the library asks again.
  const [reads, setReads] = useState(0);
  const [editing, setEditing] = useState<{ id: string; mode: CardMode } | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [name, setName] = useState(() => projectDisplayName(state));
  const [saving, setSaving] = useState(false);
  const [applying, setApplying] = useState(false);
  const busy = saving || applying;
  const menu = useMenu();
  const uid = useId();
  const listRef = useRef<HTMLDivElement>(null);
  // The card the list's Tab stop is on: the last one focused, else the chosen one, else the first.
  const [tabCard, setTabCard] = useState<string | null>(null);
  // Where focus goes once a removal's refreshed list has rendered: a card's ID, or '' for the library's heading.
  const focusAfter = useRef<string | null>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  // Each design chosen is read from the top of its picture, not from where the last one's review was scrolled to.
  const detailRef = useRef<HTMLElement>(null);
  const saveRef = useRef<HTMLButtonElement>(null);
  const applyRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (detailRef.current) detailRef.current.scrollTop = 0;
  }, [chosen]);
  useEffect(() => {
    let live = true;
    api.project.savedStyles().then(
      (l) => {
        if (!live) return;
        setList(l);
        setFailed(null);
      },
      (e: Error) => {
        if (!live) return;
        // A library that couldn't be read is not shown as it last was: nothing is saved over or applied from it.
        setList(null);
        setChosen(null);
        setFailed(e.message);
      }
    );
    return () => {
      live = false;
    };
  }, [libraryVersion, reads]);
  const looks = useMemo(() => new Map((list ?? []).map((s) => [s.id, lookOf(s)])), [list]);
  const theme = siteTheme(state);
  const tokensNow = useMemo(() => effectiveTokens(state), [state]);
  const lookNow = useMemo<Look>(
    () => ({ colors: variationColors(tokensNow), type: variationFonts(tokensNow, theme.fonts ?? []) }),
    [tokensNow, theme]
  );
  // Days on which more than one design was saved: their cards say the time as well, so six saved in one sitting differ.
  const busyDays = useMemo(() => {
    const seen = new Map<string, number>();
    for (const s of list ?? []) {
      const day = new Date(s.savedAt).toDateString();
      seen.set(day, (seen.get(day) ?? 0) + 1);
    }
    return seen;
  }, [list]);
  const entry = list?.find((s) => s.id === chosen) ?? null;
  // A color scheme is chosen among the Style variations, as the theme's looks are: here it is only named.
  const scheme = entry && isColorScheme(entry) ? entry : null;
  const style = entry && !isColorScheme(entry) ? entry : null;
  // Worked out by the project worker again whenever the site changes, so what the review says is what Apply does to the
  // site as it is: Apply waits for the answer for the project shown, and commits at the revision it was worked out for.
  const shown = useShownProject();
  // Saving over a saved style keeps its ID: the time it was saved says which contents the review is of.
  const asked = style ? `${style.id}@${style.savedAt}` : '';
  const [answer, retry] = useProjectAnswer(reviewStylePreset, style ? { styles: style.styles } : null, asked, shown);
  const current = !!style && !!answer && answer.key === asked && sameProject(answer.of, shown);
  const plan = current && answer.value ? answer.value : null;
  const failure = current && answer.failed ? answer.failed : null;
  const revision = current ? answer.of.revision : undefined;
  const readOnly = !!snap?.readOnly;
  const aiBusy = !!snap?.aiBusy;
  const site = projectDisplayName(state);
  // Saving under a name the library has replaces that design: the button says so before it is pressed.
  const replacing = useMemo(() => {
    const key = savedStyleName(name)?.toLowerCase();
    return key ? (list?.find((s) => !isColorScheme(s) && s.name.toLowerCase() === key) ?? null) : null;
  }, [list, name]);
  const save = async () => {
    const opening = snap?.workspaceKey;
    // Not until the library is read: until then a name it has would be replaced without the button saying so.
    if (!opening || !list || busy || readOnly) return;
    setSaving(true);
    const r = await api.project.saveStyleToLibrary(name, opening).catch((e: Error) => ({ ok: false, message: e.message }) as const);
    setSaving(false);
    keepFocus(saveRef.current);
    if (!r.ok) return toast(r.message ?? 'The styles were not saved to your library.', 'error');
    // Saved over one in the list: its old copy is gone until the list comes back, so nothing applies it from there.
    if (r.replaced) {
      setList((l) => l && l.filter((s) => s.id !== r.id));
      setChosen((c) => (c === r.id ? null : c));
    }
    libraryChanged();
    const text = `${r.replaced ? 'Updated' : 'Saved'} ${r.name} in your library. Any project can apply it from Site styles.`;
    say(text);
    toast(text, 'info');
  };
  const apply = async () => {
    if (!style || !plan?.changed || revision === undefined) return;
    setApplying(true);
    const r = await commitOps([{ type: 'token.applyPreset', styles: style.styles }], `Apply the ${style.name} styles`, undefined, revision);
    setApplying(false);
    if (!r?.ok) keepFocus(applyRef.current);
    if (r?.ok) {
      say(`${style.name} applied. You can undo this.`);
      toast(`${style.name} applied.`, 'info', undoAction(r));
      onClose();
    }
  };
  /**
   * Focus after a card is removed: the next card's, else the one before, else the library's heading. Which one is
   * decided now and found once the list without it has rendered, since the last removal swaps the library for its
   * empty state, heading and all.
   */
  const afterRemove = (id: string) => {
    setChosen((c) => (c === id ? null : c));
    const cards = [...(listRef.current?.querySelectorAll<HTMLElement>('.psl-card') ?? [])];
    const at = cards.findIndex((c) => c.dataset.savedStyleId === id);
    const next = (cards[at + 1] ?? cards[at - 1])?.dataset.savedStyleId ?? null;
    focusAfter.current = next ?? '';
    setTabCard(next);
  };
  useEffect(() => {
    const to = focusAfter.current;
    if (to === null) return;
    // The library couldn't be read after a removal: focus goes to its Try again, and on to the library once it is read.
    if (!list) {
      if (failed) retryRef.current?.focus();
      return;
    }
    focusAfter.current = null;
    const card = to ? listRef.current?.querySelector<HTMLElement>(`[data-saved-style-id="${CSS.escape(to)}"] .psl-pick`) : null;
    (card ?? document.getElementById(`${uid}-library`))?.focus();
  }, [list, failed, uid]);
  // The list is one Tab stop, as a list of choices is: Up, Down, Home and End move between the cards, and Tab goes from
  // a card to its menu and on to the chosen design's review, however long the library is.
  const onListKeys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const picks = [...e.currentTarget.querySelectorAll<HTMLElement>('.psl-pick')];
    const at = picks.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    e.preventDefault();
    const to = e.key === 'Home' ? 0 : e.key === 'End' ? picks.length - 1 : at + (e.key === 'ArrowDown' ? 1 : -1);
    picks[Math.min(picks.length - 1, Math.max(0, to))]?.focus();
  };
  // Where each design came from is said once, over its project's group, not on every card.
  const factsOf = (s: SavedStyle) =>
    [
      s.theme.id !== theme.id ? `On ${s.theme.name}` : '',
      savedDay(s.savedAt, (busyDays.get(new Date(s.savedAt).toDateString()) ?? 0) > 1)
    ].filter(Boolean);
  // The library by the project each design was saved from: this site's own first, then the rest as they come.
  const groups = useMemo(() => {
    const by = new Map<string, SavedStyle[]>();
    for (const s of list ?? []) {
      const key = s.from ?? '';
      by.set(key, [...(by.get(key) ?? []), s]);
    }
    return [...by].sort(([a], [b]) => Number(b === site) - Number(a === site));
  }, [list, site]);
  // What saving does is said before the first save and whenever it would replace a design; a library already in use
  // has its designs to show it, and the band stays a line shorter.
  const hint = replacing
    ? `Replaces ${replacing.name} in your library with this site’s styles as they are now.`
    : list && !list.length
      ? 'Keeps every style you changed on this site, from its colors and fonts to its spacing, motion and dark palette.'
      : null;
  const has = (id: string | null) => !!id && !!list?.some((s) => s.id === id);
  const tabStop = has(tabCard) ? tabCard : has(chosen) ? chosen : (groups[0]?.[1][0]?.id ?? null);
  const empty = !!list && !list.length;
  const footer = (
    <>
      <button type="button" className="btn" onClick={onClose}>
        Close
      </button>
      {/* Nothing to apply until the library has a design in it. */}
      {!!list?.length && (
        <button
          type="button"
          className="btn btn-primary"
          ref={applyRef}
          disabled={!style || !plan?.changed || busy || readOnly || aiBusy}
          onClick={() => void apply()}
          data-saved-style-apply
        >
          <span className="label">{applying ? 'Applying…' : style ? `Apply ${style.name}` : 'Apply'}</span>
        </button>
      )}
    </>
  );
  return (
    <Modal title="Saved styles" icon={<Library />} onClose={onClose} busy={busy} wide footer={footer}>
      <div className="ps" data-testid="saved-styles">
        <form
          className="ps-save"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <Thumb look={lookNow} />
          <div className="ps-save-main">
            <label htmlFor={`${uid}-name`}>Save this site’s design to your library</label>
            <div className="ps-save-row">
              <input
                id={`${uid}-name`}
                className="input"
                value={name}
                maxLength={60}
                aria-describedby={hint ? `${uid}-save-hint` : undefined}
                onChange={(e) => setName(e.target.value)}
                data-saved-style-name
              />
              <button
                ref={saveRef}
                type="submit"
                className="btn"
                disabled={busy || readOnly || !list || !name.trim()}
                data-saved-style-save
              >
                {replacing ? 'Replace' : 'Save'}
              </button>
            </div>
            {hint && (
              <p className="ps-hint" id={`${uid}-save-hint`}>
                {hint}
              </p>
            )}
          </div>
        </form>
        {failed ? (
          <p className="ps-note" role="alert">
            <CircleAlert aria-hidden="true" /> Your library couldn’t be read: {failed}{' '}
            <button
              ref={retryRef}
              type="button"
              className="btn btn-sm"
              onClick={() => {
                // Read again, the library's heading takes focus as this button goes; read wrong again, focus stays here.
                focusAfter.current = '';
                setReads((n) => n + 1);
              }}
            >
              Try again
            </button>
          </p>
        ) : !list ? null : empty ? (
          <section className="ps-empty" aria-labelledby={`${uid}-library`}>
            <h3 id={`${uid}-library`} tabIndex={-1}>
              Your library is empty
            </h3>
            <p>Designs you save here are kept on this computer, so any of your projects can take them on from Site styles.</p>
          </section>
        ) : (
          <div className="ps-split">
            <section className="ps-library" aria-labelledby={`${uid}-library`}>
              <div className="ps-library-head">
                <h3 id={`${uid}-library`} tabIndex={-1}>
                  Your library <span className="ps-count">{list.length}</span>
                </h3>
                {/* Shown while the keyboard is in the list, where the cards are one Tab stop and the arrows move. */}
                <span className="ps-keys" id={`${uid}-keys`}>
                  Up and Down arrows to browse
                </span>
              </div>
              <div
                className="psl-groups"
                ref={listRef}
                onKeyDown={onListKeys}
                onFocus={(e) => {
                  const id = (e.target as HTMLElement).closest<HTMLElement>('.psl-card')?.dataset.savedStyleId;
                  if (id) setTabCard(id);
                }}
              >
                {groups.map(([from, items], g) => (
                  <div key={from} className="psl-group" role="group" aria-labelledby={`${uid}-from-${g}`}>
                    <h4 id={`${uid}-from-${g}`} className="psl-from">
                      {from ? `From ${from}` : 'From an unnamed site'}
                    </h4>
                    <ul className="psl-list">
                      {items.map((s) => (
                        <LibraryCard
                          key={s.id}
                          style={s}
                          look={looks.get(s.id) ?? noLook}
                          chosen={s.id === chosen}
                          onChoose={() => {
                            setChosen(s.id);
                            // Choosing another design leaves an unfinished rename or question where it was asked.
                            setEditing((e) => (e && e.id !== s.id ? null : e));
                          }}
                          disabled={busy}
                          facts={factsOf(s)}
                          onRemoved={() => afterRemove(s.id)}
                          onRenamed={(n) => setList((l) => l && l.map((x) => (x.id === s.id ? { ...x, name: n } : x)))}
                          menu={menu}
                          keysId={`${uid}-keys`}
                          current={s.id === tabStop}
                          mode={editing?.id === s.id ? editing.mode : 'show'}
                          onMode={(m) => setEditing(m === 'show' ? null : { id: s.id, mode: m })}
                        />
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            </section>
            <section
              className="ps-detail"
              aria-label={entry ? undefined : 'Chosen design'}
              aria-labelledby={entry ? `${uid}-chosen` : undefined}
              // A pane that scrolls on its own: Tab reaches it, so the arrow keys can read down a long review.
              tabIndex={entry ? 0 : undefined}
              ref={detailRef}
              data-saved-style-pane
            >
              {!entry ? (
                <div className="psd-none">
                  <MousePointerClick aria-hidden="true" />
                  <p>Choose a design to see it here, with what it would change on {site}.</p>
                  <p className="psd-none-sub">Nothing changes until you apply it.</p>
                </div>
              ) : (
                <Detail entry={entry} look={looks.get(entry.id) ?? noLook} headingId={`${uid}-chosen`}>
                  {scheme && (
                    <p className="ps-note" role="status" data-saved-scheme-note>
                      {scheme.theme.id === theme.id
                        ? `${scheme.name} is a color scheme of your own. Choose it from Style variations, above Saved styles in Basics.`
                        : `${scheme.name} is a color scheme of your own for sites on ${scheme.theme.name}, chosen from their Style variations.`}
                    </p>
                  )}
                  {style && plan?.changed && (
                    <p className="psd-target">Applying it changes {site} as listed here, in one step you can undo.</p>
                  )}
                  {style && plan && <Review style={style} plan={plan} theme={theme} />}
                  {style && !plan && !failure && (
                    <p className="ps-note" role="status">
                      Working out what {style.name} changes here…
                    </p>
                  )}
                  {style && failure && (
                    <p className="ps-note" role="alert">
                      What {style.name} changes here couldn’t be worked out: {failure}{' '}
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          retry();
                          // The button goes once the review is worked out: focus waits in the pane it shows in.
                          detailRef.current?.focus();
                        }}
                      >
                        Try again
                      </button>
                    </p>
                  )}
                </Detail>
              )}
              {/* The review, said once it settles for the style chosen: a status, so it is announced without moving focus. */}
              <p className="sr-only" role="status" aria-atomic="true">
                {style && plan ? `${style.name}: ${planHeadline(plan)}` : ''}
              </p>
            </section>
          </div>
        )}
        {menu.node}
      </div>
    </Modal>
  );
}

/** The Basics line that opens the library. */
export function PersonalStyles({ state, say, disabled }: { state: ProjectState; say: (text: string) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  // The library is this computer's: a guest in a live session edits the host's project, whose styles it never takes.
  const guest = useStore(isRemoteShell);
  if (guest) return null;
  return (
    <div className="ps-entry">
      <button type="button" className="btn btn-sm" disabled={disabled} onClick={() => setOpen(true)} data-saved-styles-open>
        <Library aria-hidden="true" />
        Saved styles…
      </button>
      <TokenImport state={state} say={say} disabled={disabled} />
      {open && <SavedStylesDialog state={state} say={say} onClose={() => setOpen(false)} />}
    </div>
  );
}
