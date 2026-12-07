import { useEffect, useState, useRef } from 'react';
import type { ElementRef, ComponentDefinition, ListItem } from '@shared/types';
import { focusInspector } from '../../lib/inspector-focus';
import { findField, revealField } from '../../lib/field-reveal';
import { usePanelHidden } from '../../lib/hideable';
import { setState, type InspectorFocus, useStore, getState, toast, claimRefusals } from '../../store';
import { isRequiredRefusal } from '@shared/required';
import { quietFocus } from '../../components/Tooltip';
import { openSection } from '../../components/ui';
import { cardToReturnTo } from '../../lib/component-open';
import { leaveStudioToEdit, placementToReturnTo } from '../../lib/actions';

/**
 * Select a list's component, open its Content and land in that list: on one row (expanded when `expand`), or
 * on its Add button when the list is empty.
 */
export function openList(parent: ElementRef, listProp: string, rowId: string | undefined, expand: boolean) {
  setState({ selection: parent });
  setTimeout(() => {
    openSection('content');
    setTimeout(() => {
      const list = document.querySelector<HTMLElement>(`#dock-panel-inspect [data-list="${CSS.escape(listProp)}"]`);
      const head = rowId ? list?.querySelector<HTMLElement>(`#list-head-${CSS.escape(rowId)}`) : null;
      if (head && expand && head.getAttribute('aria-expanded') !== 'true') head.click();
      (head ?? list?.querySelector<HTMLElement>('.insp-add'))?.focus({ preventScroll: false });
    }, 250);
  }, 50);
}

/** How long an "Open in inspector" request waits for its component's Inspector, and then for the field to show. */
const REVEAL_MS = 5000;

const REVEAL_FIELD_MS = 1000;

/**
 * Take an "Open in inspector" request meant for this component: open Content (the list item opens through
 * `reveal`), then reveal the field once it shows. The request is used once, found or not.
 */
export function useFieldReveal(selection: ElementRef, section = 'content'): InspectorFocus | null {
  const req = useStore((s) => {
    const f = s.inspectorFocus;
    const here = f && f.owner.kind === selection.owner.kind && f.owner.id === selection.owner.id && f.nodeId === selection.nodeId;
    return here && !selection.instancePath.length && !selection.partId && f.opening === s.snapshot?.workspaceKey ? f : null;
  });
  useEffect(() => {
    if (!req) return;
    const done = () => {
      if (getState().inspectorFocus?.seq === req.seq) setState({ inspectorFocus: null });
    };
    // Too late: the author has moved on since asking for it.
    if (Date.now() - req.at > REVEAL_MS) return done();
    openSection(section, { scroll: false });
    const until = Date.now() + REVEAL_FIELD_MS;
    let frame = 0;
    const step = () => {
      const el = findField(document.getElementById('dock-panel-inspect'), req);
      if (el) {
        revealField(el, req.control);
        done();
      } else if (Date.now() < until) frame = requestAnimationFrame(step);
      else {
        // It was there when the button was pressed, and has gone since (or is not shown here): say so, with focus in
        // the Inspector rather than nowhere.
        done();
        toast(`${req.label} is no longer in the Inspector.`, 'info');
        if (!document.activeElement || document.activeElement === document.body) focusInspector(0);
      }
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [req?.seq]); // eslint-disable-line react-hooks/exhaustive-deps
  return req;
}

export const focusName = () =>
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const name = document.querySelector<HTMLElement>('#dock-panel-inspect .insp-name h3');
      if (name) quietFocus(name);
    })
  );

/** Change the selection from inside the Inspector, then put focus on the new selection's name. */
export function selectAndFocus(ref: ElementRef) {
  setState({ selection: ref });
  focusName();
}

/** The page switcher, where the page now being edited is named: where focus goes when nothing nearer can take it. */
const pageSwitcher = () => document.querySelector<HTMLElement>('.toolbar button.toolbar-page');

/**
 * Leave the component authoring modes (Edit everywhere, Component Studio) for the page they were entered from: the
 * one way out, the band's Done editing, and Escape once nothing is selected. The placement it was entered from is
 * selected again (#4158). Focus lands on that placement's name in the Inspector while the Inspector is on screen, on
 * the Components tab's card it was opened from (#3470), else on the page switcher, so it is never left on the page.
 */
export const doneEditing = () => {
  const dm = getState().definitionMode;
  if (!dm) return;
  const card = dm.studio ? cardToReturnTo(dm.definitionId) : null;
  if (dm.studio) leaveStudioToEdit();
  else setState({ definitionMode: null, pageId: dm.returnPageId, selection: placementToReturnTo(dm) });
  if (!card && getState().selection)
    return void requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        // The Inspector stays mounted while another view or a closed dock hides it: only a name on screen takes focus.
        const name = document.querySelector<HTMLElement>('#dock-panel-inspect .insp-name h3');
        if (name?.checkVisibility()) quietFocus(name);
        if (!name || document.activeElement !== name) pageSwitcher()?.focus();
      })
    );
  requestAnimationFrame(() => ((card?.isConnected && card.checkVisibility() ? card : null) ?? pageSwitcher())?.focus());
};

/** A list item by its title (“Planning & layout”), else by its place ("card 2"), for a problem row. */
export function itemTitle(def: ComponentDefinition, value: unknown, prop: string, itemId: string): string {
  const schema = def.properties[prop];
  if (schema?.type !== 'list') return '';
  const items = (Array.isArray(value) ? value : schema.default) as ListItem[] | undefined;
  const i = Array.isArray(items) ? items.findIndex((it) => it?.id === itemId) : -1;
  if (i < 0) return '';
  const t = schema.titleField ? (items![i] as Record<string, unknown>)[schema.titleField] : undefined;
  return typeof t === 'string' && t.trim() ? `“${t.trim()}”` : `${schema.itemLabel.toLowerCase()} ${i + 1}`;
}

/**
 * The Inspector's status line, outside every selection's panel. Emptied first, so the same words said for the next
 * selection are heard again.
 */
export function announce(text: string) {
  const el = document.getElementById('insp-announce');
  if (!el) return;
  el.textContent = '';
  if (text) requestAnimationFrame(() => (el.textContent = text));
}

/**
 * Open a section if it is closed, then bring one of its own fields (not a list item's) into view and focus it: for
 * an object, the one field of it named.
 */
export function revealContentField(section: string, prop: string, field?: string) {
  openSection(section, { scroll: false });
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      const slots = document.querySelectorAll<HTMLElement>(`#dock-panel-inspect [data-field="${CSS.escape(prop)}"]`);
      const slot = [...slots].find((el) => !el.parentElement?.closest('.list-editor-body'));
      const inner = slot && field !== undefined ? slot.querySelector<HTMLElement>(`[data-object-field="${CSS.escape(field)}"]`) : null;
      if (slot) revealField(inner ?? slot);
    })
  );
}

/** Open Content, open one list item's row, then bring one of its fields into view and focus it. */
export function revealListField(prop: string, itemId: string, field: string) {
  openSection('content', { scroll: false });
  setTimeout(() => {
    const list = document.querySelector<HTMLElement>(`#dock-panel-inspect [data-list="${CSS.escape(prop)}"]`);
    const head = list?.querySelector<HTMLElement>(`#list-head-${CSS.escape(itemId)}`);
    if (head && head.getAttribute('aria-expanded') !== 'true') head.click();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const slot = document.querySelector<HTMLElement>(`#list-item-${CSS.escape(itemId)} [data-field="${CSS.escape(field)}"]`);
        if (slot) revealField(slot);
        else head?.focus();
      })
    );
  }, 60);
}

/** Where a refused edit of a placement's content was made: a property, one field of an object, or one field of a list item. */
type RefusedAt = { field?: string; itemId?: string };

/**
 * Refused edits of the selected placement's content, said at the field they were made in rather than in a toast: one
 * that would empty a value the component requires (see claimRefusals). Each stays until that field is edited again or
 * another element is selected. A refusal that arrives once its field has gone, or while the Inspector is hidden, is a
 * toast, as any other.
 */
export function useFieldRefusals(scope: string) {
  const [refusals, setRefusals] = useState<Record<string, string>>({});
  const live = useRef(scope);
  live.current = scope;
  // Hidden, the Inspector is held as it was (lib/hideable): its field is out of sight, and may no longer be the one
  // the selection would show.
  const hidden = usePanelHidden();
  const out = useRef(hidden);
  out.current = hidden;
  useEffect(() => {
    setRefusals({});
    attempts.current.clear();
    return () => {
      live.current = '';
    };
  }, [scope]);
  const keyOf = (prop: string, at: RefusedAt) => `${prop}|${at.itemId ?? ''}|${at.field ?? ''}`;
  // The latest edit of each field: a reply to an older one, which a newer edit has replaced, says nothing.
  const attempts = useRef(new Map<string, number>());
  /** Commit an edit of one field, whose refusal (if it would empty a required value) is said at that field. */
  const claim = <T>(prop: string, at: RefusedAt, commit: () => T): T => {
    const key = keyOf(prop, at);
    const attempt = (attempts.current.get(key) ?? 0) + 1;
    attempts.current.set(key, attempt);
    setRefusals((r) => {
      if (!Object.hasOwn(r, key)) return r;
      const { [key]: _gone, ...rest } = r;
      return rest;
    });
    return claimRefusals((e) => {
      if (!isRequiredRefusal(e.details) || live.current !== scope || out.current) return false;
      if (attempts.current.get(key) === attempt) setRefusals((r) => ({ ...r, [key]: e.message }));
      return true;
    }, commit);
  };
  const refused = (prop: string) => (at: RefusedAt) => refusals[keyOf(prop, at)];
  return { claim, refused };
}
