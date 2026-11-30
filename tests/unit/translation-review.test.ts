import { describe, expect, it } from 'vitest';
import type { EditOperation, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@engine/apply';
import { copyEditorBatchProblem } from '@engine/copy-editor';
import { contentModeRefusal } from '@engine/content-mode';
import { validateState } from '@engine/validate';
import { TRANSLATION_REVIEW_CODE, translationReview, translationsToReview } from '@shared/translation-review';
import { destinationForDiagnostic, destinationLabel } from '../../src/renderer/src/lib/destinations';

const fresh = () => createStarterState('business', 'Test Studio', false);
const byTitle = (s: ProjectState, title: string) => Object.values(s.pages).find((p) => p.title === title)!;
const apply = (s: ProjectState, ...ops: EditOperation[]) => applyOperations(s, ops).state;
const create = (s: ProjectState, title: string) => {
  const res = applyOperations(s, [{ type: 'page.create', title }]);
  return { s: res.state, id: (res.results[0] as { pageId: string }).pageId };
};

/** About in English, French and German, linked as translations of each other. */
function trilingual() {
  let s = fresh();
  const en = byTitle(s, 'About').id;
  const dup = applyOperations(s, [{ type: 'page.duplicate', pageId: en, title: 'À propos' }]);
  const fr = (dup.results[0] as { pageId: string }).pageId;
  s = apply(dup.state, { type: 'page.update', pageId: fr, route: '/fr/a-propos/', language: 'fr', linkTranslationTo: en });
  const dup2 = applyOperations(s, [{ type: 'page.duplicate', pageId: en, title: 'Über uns' }]);
  const de = (dup2.results[0] as { pageId: string }).pageId;
  s = apply(dup2.state, { type: 'page.update', pageId: de, route: '/de/ueber-uns/', language: 'de', linkTranslationTo: en });
  return { s, en, fr, de };
}

/** The first section on a page with a heading. */
const section = (s: ProjectState, pageId: string) => Object.values(s.pages[pageId].nodes).find((n) => n.kind === 'instance' && typeof n.props.heading === 'string')!;

/** An edit of the heading of the first section on a page. */
function editText(s: ProjectState, pageId: string, text: string): EditOperation {
  return { type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId: section(s, pageId).id, prop: 'heading', value: text };
}

const review = (s: ProjectState, id: string) => Object.fromEntries(translationReview(s, s.pages[id]).map((e) => [e.page.id, e.state]));
const toReview = (s: ProjectState, id: string) => translationsToReview(s, s.pages[id]).map((p) => p.id);

describe('translation review (#2127)', () => {
  it('starts with nothing to review when pages are linked', () => {
    const { s, en, fr, de } = trilingual();
    for (const id of [en, fr, de]) expect(s.pages[id].translationReview).toBeUndefined();
  });

  it('marks every other version for review when one changes what it says', () => {
    const { s, en, fr, de } = trilingual();
    const after = apply(s, editText(s, en, 'Prices from €110'));
    expect(toReview(after, fr)).toEqual([en]);
    expect(toReview(after, de)).toEqual([en]);
    expect(after.pages[en].translationReview).toBeUndefined();
  });

  it('counts the title and search words as content, but not the address, language, draft or styles', () => {
    const { s, en, fr } = trilingual();
    expect(toReview(apply(s, { type: 'page.update', pageId: en, title: 'About us' }), fr)).toEqual([en]);
    expect(toReview(apply(s, { type: 'page.update', pageId: en, description: 'Who we are and what we charge.' }), fr)).toEqual([en]);
    const quiet = apply(s, { type: 'page.update', pageId: en, route: '/about-us/', noindex: true, showFooter: false, updatedAt: '2026-11-30' });
    expect(quiet.pages[fr].translationReview).toBeUndefined();
    const styled = apply(s, { type: 'node.setStyle', owner: { kind: 'page', id: en }, nodeId: section(s, en).id, scope: 'base', property: 'paddingBlock', value: '2rem' } as EditOperation);
    expect(styled.pages[fr].translationReview).toBeUndefined();
  });

  it('lets a version catch up over several edits without flagging the page it follows', () => {
    const { s, en, fr, de } = trilingual();
    let t = apply(s, editText(s, en, 'Prices from €110'));
    t = apply(t, editText(t, de, 'Preise ab 110 €'));
    expect(review(t, de)).toEqual({ [en]: 'updated' });
    expect(toReview(t, de)).toEqual([]);
    // German's own edits are news to French, which is not catching up with German.
    expect(toReview(t, fr)).toEqual([en, de]);
    t = apply(t, editText(t, de, 'Preise ab 110 € pro Stunde'));
    expect(t.pages[en].translationReview).toBeUndefined();
    expect(review(t, de)).toEqual({ [en]: 'updated' });
  });

  it('reopens the review when the page followed changes again', () => {
    const { s, en, de } = trilingual();
    let t = apply(s, editText(s, en, 'Prices from €110'));
    t = apply(t, editText(t, de, 'Preise ab 110 €'));
    t = apply(t, editText(t, en, 'Prices from €120'));
    expect(toReview(t, de)).toEqual([en]);
  });

  it('clears the review when the page is marked up to date, and its later edits then flag the others', () => {
    const { s, en, fr, de } = trilingual();
    let t = apply(s, editText(s, en, 'Prices from €110'));
    t = apply(t, editText(t, de, 'Preise ab 110 €'));
    t = apply(t, { type: 'page.update', pageId: de, translationUpToDate: true });
    expect(t.pages[de].translationReview).toBeUndefined();
    t = apply(t, { type: 'page.update', pageId: fr, translationUpToDate: true });
    t = apply(t, editText(t, de, 'Neue Öffnungszeiten'));
    expect(toReview(t, en)).toEqual([de]);
    expect(toReview(t, fr)).toEqual([de]);
  });

  it('keeps a fresh change pending when the batch also marks the page up to date, in either order', () => {
    const { s, en, fr } = trilingual();
    const mark: EditOperation = { type: 'page.update', pageId: fr, translationUpToDate: true };
    for (const ops of [
      [editText(s, en, 'Prices from €120'), mark],
      [mark, editText(s, en, 'Prices from €120')]
    ]) {
      expect(toReview(applyOperations(s, ops).state, fr)).toEqual([en]);
    }
  });

  it('flags nothing for an edit taken back in the same batch', () => {
    const { s, en, fr } = trilingual();
    const node = section(s, en);
    const t = apply(s, editText(s, en, 'Something else'), editText(s, en, node.kind === 'instance' ? (node.props.heading as string) : ''));
    expect(t.pages[fr].translationReview).toBeUndefined();
  });

  it('drops the records of a page that leaves the set or is removed, and a copy starts without any', () => {
    const { s, en, fr, de } = trilingual();
    const t = apply(s, editText(s, en, 'Prices from €110'));
    const unlinked = apply(t, { type: 'page.update', pageId: en, linkTranslationTo: null });
    expect(unlinked.pages[fr].translationReview).toBeUndefined();
    expect(unlinked.pages[de].translationReview).toBeUndefined();
    const left = apply(t, { type: 'page.update', pageId: fr, linkTranslationTo: null });
    expect(left.pages[fr].translationReview).toBeUndefined();
    const copy = applyOperations(t, [{ type: 'page.duplicate', pageId: fr }]);
    const copyId = (copy.results[0] as { pageId: string }).pageId;
    expect(copy.state.pages[copyId].translationReview).toBeUndefined();
    expect(toReview(copy.state, fr)).toEqual([en]);
  });

  it('starts afresh when a page leaves its set and joins it again in one batch', () => {
    const { s, en, fr } = trilingual();
    const t = apply(s, editText(s, en, 'Prices from €110'));
    const relinked = apply(t, { type: 'page.update', pageId: fr, linkTranslationTo: null }, { type: 'page.update', pageId: fr, linkTranslationTo: en });
    expect(relinked.pages[fr].translationReview).toBeUndefined();
  });

  it('gives a page that joins a set nothing to review, and flags nothing on joining', () => {
    const { s, en, fr } = trilingual();
    const es = create(s, 'Sobre nosotros');
    const t = apply(es.s, { type: 'page.update', pageId: es.id, language: 'es', linkTranslationTo: en, title: 'Sobre nosotros y precios' });
    for (const id of [en, fr, es.id]) expect(t.pages[id].translationReview).toBeUndefined();
  });

  it('ignores hand-written records that name no other version or hold no state', () => {
    const { s, en, fr } = trilingual();
    const hand = structuredClone(s);
    hand.pages[fr].translationReview = { [en]: 'pending', nowhere: 'pending', [fr]: 'pending', other: 'maybe' as 'pending' };
    expect(review(hand, fr)).toEqual({ [en]: 'pending' });
  });

  it('lets Content mode mark a page up to date', () => {
    const { s, fr } = trilingual();
    expect(contentModeRefusal(s, [{ type: 'page.update', pageId: fr, translationUpToDate: true }])).toBeNull();
  });

  it('lets a copy editor change the words of a page that has translations', () => {
    const { s, en, fr } = trilingual();
    const ops = [editText(s, en, 'Prices from €110')];
    const after = applyOperations(s, ops).state;
    expect(toReview(after, fr)).toEqual([en]);
    expect(copyEditorBatchProblem(s, after, ops)).toBeNull();
  });

  it('lists each page needing review in Project health, leading to its Translation review', () => {
    const { s, en, fr, de } = trilingual();
    let t = apply(s, editText(s, en, 'Prices from €110'));
    t = apply(t, editText(t, de, 'Preise ab 110 €'));
    const found = validateState(t).filter((d) => d.code === TRANSLATION_REVIEW_CODE);
    // German has been edited since, so only French is still behind.
    expect(found.map((d) => d.owner)).toEqual([{ kind: 'page', id: fr }]);
    expect(found[0].severity).toBe('warning');
    expect(found[0].message).toContain(t.pages[en].title);
    const dest = destinationForDiagnostic(t, found[0]);
    expect(dest).toEqual({ kind: 'pageSeo', pageId: fr, field: 'translationReview' });
    expect(destinationLabel(dest!)).toBe('Go to Translation review');
    // Advice only: it never stops a save.
    expect(validateState(t, { sectionLinks: false }).some((d) => d.code === TRANSLATION_REVIEW_CODE)).toBe(false);
    const cleared = apply(t, { type: 'page.update', pageId: fr, translationUpToDate: true });
    expect(validateState(cleared).some((d) => d.code === TRANSLATION_REVIEW_CODE)).toBe(false);
  });
});
