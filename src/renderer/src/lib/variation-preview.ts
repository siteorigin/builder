/**
 * Site styles' theme style variations shown on the canvas as the author points at them or moves to them with the keys,
 * before one is chosen (#4594): every site style the look sets shows across the page at once (lib/token-preview), and
 * nothing is saved, so the project, its files and History are untouched. Leaving the tile, or Escape, takes the look off
 * in one step on the page. The look chosen is kept on the page from the moment it is chosen until the page shows its
 * save, so nothing flashes back to the old look in between.
 *
 * The pointer goes before the keys: a tile the pointer is on shows, else the one the keys moved to. A tile focused by
 * a press shows nothing of its own (the pointer is on it already), so the look goes as the pointer leaves.
 */
import type { ProjectState } from '@shared/types';
import type { ThemePack } from '@catalogue/pack';
import type { ColorSchemeLook } from '@engine/own-color-scheme';
import { chooseTokens, pointTokens, variationPreviewRules, type TokenRule } from './token-preview';

/** What the tiles read of the editor now: the project, its theme, and whether to show nothing early. */
export interface VariationContext {
  state: ProjectState | null;
  pack: ThemePack;
  /** The author's own color schemes shown beside the theme's variations (#5601), by ID: a new map when any changes. */
  schemes?: ReadonlyMap<string, ColorSchemeLook>;
  /** Show nothing before its save (the AI is changing the project, or it is open read-only). */
  quiet: boolean;
}

/** A tile's look: a variation's ID, one of the author's own color schemes' (ss_…), or '' for the theme's own. */
export type LookId = string;

/** What the engine is given for a tile's look: a scheme's colors, a variation's ID, or null for the theme's own. */
const lookOf = (c: VariationContext, look: LookId): string | null | ColorSchemeLook => c.schemes?.get(look) ?? (look || null);

/** The tiles of one theme's variations, as Site styles shows them. */
export class VariationPointer {
  private pointer: LookId | null = null;
  private focus: LookId | null = null;
  /** Escape (or a choice) took what was shown off: nothing shows until the pointer or the keys move to a tile again. */
  private held = false;
  /** The tile worked out for now (null: none), and whether its look is on the page. */
  private shown: LookId | null = null;
  private visible = false;
  private kept = new Map<LookId, TokenRule[] | null>();
  private keptFor: { state: ProjectState | null; pack: ThemePack; schemes?: ReadonlyMap<string, ColorSchemeLook> } | null = null;

  constructor(private readonly context: () => VariationContext) {}

  /** What the page is told for a look pointed at, worked out once for this project: null when it is the look the site has. */
  plan(look: LookId): TokenRule[] | null {
    const c = this.context();
    if (!c.state) return null;
    // A scheme saved over under the same ID comes with a new map, so its look is worked out again.
    if (this.keptFor?.state !== c.state || this.keptFor.pack !== c.pack || this.keptFor.schemes !== c.schemes) {
      this.kept.clear();
      this.keptFor = { state: c.state, pack: c.pack, schemes: c.schemes };
    }
    if (!this.kept.has(look)) this.kept.set(look, variationPreviewRules(c.state, c.pack, lookOf(c, look), { unchanged: false }));
    return this.kept.get(look)!;
  }

  /** The pointer moved onto a tile (true) or off it. Only moving onto one shows a look again after Escape. */
  pointerOn(look: LookId, on: boolean): void {
    if (on) [this.pointer, this.held] = [look, false];
    else if (this.pointer === look) this.pointer = null;
    this.update();
  }

  /** The keys moved focus to a tile (true), or focus left it. Only moving onto one shows a look again after Escape. */
  focusOn(look: LookId, on: boolean): void {
    if (on) [this.focus, this.held] = [look, false];
    else if (this.focus === look) this.focus = null;
    this.update();
  }

  /** Escape: the look shown comes off, while the pointer or focus stays. True when one was on the page. */
  escape(): boolean {
    const had = this.visible;
    this.held = true;
    this.update();
    return had;
  }

  /** The project went quiet, or came back: the look pointed at comes off, or shows again. */
  refresh(): void {
    this.shown = null;
    this.visible = false;
    this.update(true);
  }

  /** Choose a look: kept on the page until its save shows (see chooseTokens). Returns what `save` returns. */
  choose<R>(look: LookId, save: () => R): R {
    const c = this.context();
    const rules = c.state && !c.quiet ? variationPreviewRules(c.state, c.pack, lookOf(c, look)) : null;
    // The tile stays under the pointer, and shows the look it now has: nothing more until it moves.
    this.held = true;
    this.shown = null;
    this.visible = false;
    return chooseTokens(rules, save);
  }

  /** The tiles went (the panel closed, another theme): what was pointed at comes off; a look chosen stays for its save. */
  close(): void {
    this.pointer = this.focus = null;
    this.update();
  }

  private update(again = false): void {
    const look = this.held ? null : (this.pointer ?? this.focus);
    if (look === this.shown && !again) return;
    this.shown = look;
    this.visible = pointTokens(look === null || this.context().quiet ? null : this.plan(look));
  }
}
