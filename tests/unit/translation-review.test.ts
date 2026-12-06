import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectSession } from '../../src/main/project/session';
import { findRemoval } from '@engine/restore';
import { reviewOnlyChange } from '@engine/translation-review';
import type { EditOperation } from '@shared/ops';
import type { InstanceNode, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { copyEditorBatchProblem } from '@engine/copy-editor';
import { contentModeRefusal } from '@pipeline/content-mode';
import { validateState } from '@pipeline/validate';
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
const section = (s: ProjectState, pageId: string) =>
  Object.values(s.pages[pageId].nodes).find((n) => n.kind === 'instance' && typeof n.props.heading === 'string')!;

/** An edit of the heading of the first section on a page. */
function editText(s: ProjectState, pageId: string, text: string): EditOperation {
  return { type: 'instance.setProp', owner: { kind: 'page', id: pageId }, nodeId: section(s, pageId).id, prop: 'heading', value: text };
}

/** A placement on the page with a design choice it can make: another option on its first axis. */
function choice(st: ProjectState, pageId: string): { op: EditOperation; nodeId: string; axis: string; variant: string } {
  for (const n of Object.values(st.pages[pageId].nodes)) {
    if (n.kind !== 'instance') continue;
    const axes = Object.entries(st.components[n.definitionId]?.variantAxes ?? {});
    for (const [axis, def] of axes) {
      const current = typeof n.variants?.[axis] === 'string' ? n.variants[axis] : def.default;
      const other = Object.keys(def.options).find((o) => o !== current);
      if (other)
        return {
          op: { type: 'instance.setVariant', owner: { kind: 'page', id: pageId }, nodeId: n.id, axis, variant: other },
          nodeId: n.id,
          axis,
          variant: other
        };
    }
  }
  throw new Error('No placement with a design choice on the page.');
}

const headingOf = (s: ProjectState, pageId: string) => (section(s, pageId) as InstanceNode).props.heading as string;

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

  it('does not flag linked versions that are edited together in one batch (#2839)', () => {
    const { s, en, fr, de } = trilingual();
    const all = apply(
      s,
      editText(s, en, 'Prices from €110'),
      editText(s, fr, 'Prix à partir de 110 €'),
      editText(s, de, 'Preise ab 110 €')
    );
    for (const id of [en, fr, de]) expect(all.pages[id].translationReview).toBeUndefined();
    expect(validateState(all).some((d) => d.code === TRANSLATION_REVIEW_CODE)).toBe(false);

    // A follow-up synchronized batch lands its edits and leaves no stale "updated" records either.
    const again = apply(
      all,
      editText(all, en, 'Prices from €120'),
      editText(all, fr, 'Prix à partir de 120 €'),
      editText(all, de, 'Preise ab 120 €')
    );
    expect([headingOf(again, en), headingOf(again, fr), headingOf(again, de)]).toEqual([
      'Prices from €120',
      'Prix à partir de 120 €',
      'Preise ab 120 €'
    ]);
    for (const id of [en, fr, de]) expect(again.pages[id].translationReview).toBeUndefined();
    expect(validateState(again).some((d) => d.code === TRANSLATION_REVIEW_CODE)).toBe(false);

    // Editing a subset in a 4-language group marks every untouched sibling against every edited sibling.
    const dupEs = applyOperations(s, [{ type: 'page.duplicate', pageId: en, title: 'Sobre nosotros' }]);
    const es = (dupEs.results[0] as { pageId: string }).pageId;
    const quad = apply(dupEs.state, {
      type: 'page.update',
      pageId: es,
      route: '/es/sobre-nosotros/',
      language: 'es',
      linkTranslationTo: en
    });
    const subset = apply(quad, editText(quad, fr, 'Prix à partir de 110 €'), editText(quad, de, 'Preise ab 110 €'));
    expect(subset.pages[fr].translationReview).toBeUndefined();
    expect(subset.pages[de].translationReview).toBeUndefined();
    expect(review(subset, en)).toEqual({ [fr]: 'pending', [de]: 'pending' });
    expect(review(subset, es)).toEqual({ [fr]: 'pending', [de]: 'pending' });
    expect(
      new Set(
        validateState(subset)
          .filter((d) => d.code === TRANSLATION_REVIEW_CODE)
          .map((d) => d.owner?.id)
      )
    ).toEqual(new Set([en, es]));
  });

  it('still flags siblings whose only batch changes were reverted, metadata-only, style-only, or lock-only (#2839)', () => {
    const { s, en, fr, de } = trilingual();
    const originalFrHeading = headingOf(s, fr);
    expect(originalFrHeading).not.toBe('Prix temporaires');
    const reverted = apply(s, editText(s, en, 'Prices from €110'), editText(s, fr, 'Prix temporaires'), editText(s, fr, originalFrHeading));
    expect(headingOf(reverted, fr)).toBe(originalFrHeading);
    expect(reverted.pages[en].translationReview).toBeUndefined();
    expect(review(reverted, fr)).toEqual({ [en]: 'pending' });

    const meta = apply(s, editText(s, en, 'Prices from €110'), { type: 'page.update', pageId: de, noindex: true });
    expect(meta.pages[de].seo.noindex).toBe(true);
    expect(review(meta, de)).toEqual({ [en]: 'pending' });

    const deNodeId = section(s, de).id;
    const styled = apply(s, editText(s, en, 'Prices from €110'), {
      type: 'node.setStyle',
      owner: { kind: 'page', id: de },
      nodeId: deNodeId,
      scope: 'base',
      property: 'paddingBlock',
      value: '2rem'
    } as EditOperation);
    expect((styled.pages[de].nodes[deNodeId] as InstanceNode).overrides?.root?.base?.paddingBlock).toBe('2rem');
    expect(review(styled, de)).toEqual({ [en]: 'pending' });

    const locked = apply(s, editText(s, en, 'Prices from €110'), {
      type: 'node.setLocked',
      owner: { kind: 'page', id: de },
      nodeId: deNodeId,
      locked: true
    });
    expect(locked.pages[de].nodes[deNodeId].locked).toBe(true);
    expect(locked.pages[en].translationReview).toBeUndefined();
    expect(review(locked, de)).toEqual({ [en]: 'pending' });
    expect(review(locked, fr)).toEqual({ [en]: 'pending' });
  });

  it('handles pre-existing review records and translationUpToDate across co-edited versions (#2839)', () => {
    const { s, en, fr, de } = trilingual();
    // English changes first, putting French and German behind it.
    const behind = apply(s, editText(s, en, 'Prices from €110'));
    expect(review(behind, fr)).toEqual({ [en]: 'pending' });
    expect(review(behind, de)).toEqual({ [en]: 'pending' });

    // Co-editing English and French advances French to updated without reopening it, while German gets both.
    const joint = apply(behind, editText(behind, en, 'Prices from €120'), editText(behind, fr, 'Prix à partir de 120 €'));
    expect(joint.pages[en].translationReview).toBeUndefined();
    expect(review(joint, fr)).toEqual({ [en]: 'updated' });
    expect(toReview(joint, fr)).toEqual([]);
    expect(review(joint, de)).toEqual({ [en]: 'pending', [fr]: 'pending' });

    // A later English-only edit still reopens French from updated to pending.
    const reopened = apply(joint, editText(joint, en, 'Prices from €130'));
    expect(review(reopened, fr)).toEqual({ [en]: 'pending' });

    // Marking French up to date while co-editing English and French leaves French clear, in either order.
    const markFr: EditOperation = { type: 'page.update', pageId: fr, translationUpToDate: true };
    for (const ops of [
      [markFr, editText(behind, en, 'Prices from €120'), editText(behind, fr, 'Prix à partir de 120 €')],
      [editText(behind, en, 'Prices from €120'), editText(behind, fr, 'Prix à partir de 120 €'), markFr]
    ]) {
      const res = applyOperations(behind, ops).state;
      expect(res.pages[fr].translationReview).toBeUndefined();
      expect(res.pages[en].translationReview).toBeUndefined();
      expect(review(res, de)).toEqual({ [en]: 'pending', [fr]: 'pending' });
    }
  });

  it('handles variant-only and mixed co-edits consistently (#2839)', () => {
    const { s, en, fr, de } = trilingual();

    // Two pages changing only a design choice in one batch do not flag each other, while German gets both.
    const enChoice = choice(s, en);
    const frChoice = choice(s, fr);
    const bothVariants = apply(s, enChoice.op, frChoice.op);
    expect((bothVariants.pages[en].nodes[enChoice.nodeId] as InstanceNode).variants?.[enChoice.axis]).toBe(enChoice.variant);
    expect((bothVariants.pages[fr].nodes[frChoice.nodeId] as InstanceNode).variants?.[frChoice.axis]).toBe(frChoice.variant);
    expect(bothVariants.pages[en].translationReview).toBeUndefined();
    expect(bothVariants.pages[fr].translationReview).toBeUndefined();
    expect(review(bothVariants, de)).toEqual({ [en]: 'pending', [fr]: 'pending' });

    // A variant-only edit does not match a sibling's rewrite: English flags French, French does not flag English.
    const mixed = apply(s, editText(s, en, 'Prices from €110'), frChoice.op);
    expect((mixed.pages[fr].nodes[frChoice.nodeId] as InstanceNode).variants?.[frChoice.axis]).toBe(frChoice.variant);
    expect(mixed.pages[en].translationReview).toBeUndefined();
    expect(review(mixed, fr)).toEqual({ [en]: 'pending' });
    expect(review(mixed, de)).toEqual({ [en]: 'pending', [fr]: 'pending' });

    // An existing pending record stays pending and an updated record reopens to pending when paired with a sibling rewrite.
    const pendingFr = apply(s, editText(s, en, 'Prices from €110'));
    const frPendingChoice = choice(pendingFr, fr);
    const variantWhilePending = apply(pendingFr, editText(pendingFr, en, 'Prices from €120'), frPendingChoice.op);
    expect((variantWhilePending.pages[fr].nodes[frPendingChoice.nodeId] as InstanceNode).variants?.[frPendingChoice.axis]).toBe(
      frPendingChoice.variant
    );
    expect(review(variantWhilePending, fr)).toEqual({ [en]: 'pending' });

    const updatedFr = apply(pendingFr, editText(pendingFr, fr, 'Prix à partir de 110 €'));
    expect(review(updatedFr, fr)).toEqual({ [en]: 'updated' });
    const frUpdatedChoice = choice(updatedFr, fr);
    const variantWhileUpdated = apply(updatedFr, editText(updatedFr, en, 'Prices from €120'), frUpdatedChoice.op);
    expect((variantWhileUpdated.pages[fr].nodes[frUpdatedChoice.nodeId] as InstanceNode).variants?.[frUpdatedChoice.axis]).toBe(
      frUpdatedChoice.variant
    );
    expect(review(variantWhileUpdated, fr)).toEqual({ [en]: 'pending' });
  });

  it('counts the title and search words as content, but not the address, language, draft or styles', () => {
    const { s, en, fr } = trilingual();
    expect(toReview(apply(s, { type: 'page.update', pageId: en, title: 'About us' }), fr)).toEqual([en]);
    expect(toReview(apply(s, { type: 'page.update', pageId: en, description: 'Who we are and what we charge.' }), fr)).toEqual([en]);
    const quiet = apply(s, {
      type: 'page.update',
      pageId: en,
      route: '/about-us/',
      language: 'en-GB',
      noindex: true,
      showFooter: false,
      updatedAt: '2026-11-30'
    });
    expect(quiet.pages[fr].translationReview).toBeUndefined();
    const styled = apply(s, {
      type: 'node.setStyle',
      owner: { kind: 'page', id: en },
      nodeId: section(s, en).id,
      scope: 'base',
      property: 'paddingBlock',
      value: '2rem'
    } as EditOperation);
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
    // French is behind both English and German: marking it up to date clears both.
    expect(toReview(t, fr)).toEqual([en, de]);
    t = apply(t, { type: 'page.update', pageId: fr, translationUpToDate: true });
    expect(t.pages[fr].translationReview).toBeUndefined();
    t = apply(t, editText(t, de, 'Neue Öffnungszeiten'));
    expect(toReview(t, en)).toEqual([de]);
    expect(toReview(t, fr)).toEqual([de]);
  });

  it('keeps a fresh change pending when the batch also marks the page up to date, in either order', () => {
    const { s, en, fr, de } = trilingual();
    const t = apply(s, editText(s, en, 'Prices from €110'));
    const mark: EditOperation = { type: 'page.update', pageId: fr, translationUpToDate: true };
    for (const ops of [
      [editText(t, de, 'Preise ab 120 €'), mark],
      [mark, editText(t, de, 'Preise ab 120 €')]
    ]) {
      // English's change is cleared by the mark; German's, made in the same batch, is not.
      expect(review(applyOperations(t, ops).state, fr)).toEqual({ [de]: 'pending' });
    }
  });

  it('tells the others of a design choice, but does not count one as catching up', () => {
    const { s, en, fr, de } = trilingual();
    expect(toReview(apply(s, choice(s, en).op), fr)).toEqual([en]);
    const t = apply(s, editText(s, en, 'Prices from €110'));
    const restyled = apply(t, choice(t, fr).op);
    expect(toReview(restyled, fr)).toEqual([en]);
    // Still news to German.
    expect(toReview(restyled, de)).toEqual([en, fr]);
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

  it('drops the records naming a page that is removed', () => {
    const { s, en, fr, de } = trilingual();
    const t = apply(s, editText(s, fr, 'Nos prix'));
    expect(toReview(t, en)).toEqual([fr]);
    const removed = apply(t, { type: 'page.remove', pageId: fr });
    expect(removed.pages[en].translationReview).toBeUndefined();
    expect(removed.pages[de].translationReview).toBeUndefined();
  });

  it('gives a page joining a set nothing to review, whatever records it carried', () => {
    const { s, en } = trilingual();
    const es = create(s, 'Sobre nosotros');
    const hand = structuredClone(es.s);
    hand.pages[es.id].translationReview = { [en]: 'pending' };
    const t = apply(hand, { type: 'page.update', pageId: es.id, language: 'es', linkTranslationTo: en });
    expect(t.pages[es.id].translationReview).toBeUndefined();
  });

  it('gives a page joining a set nothing to review from the pages already in it, whatever they carried', () => {
    const { s, en, fr } = trilingual();
    const es = create(s, 'Sobre nosotros');
    const hand = structuredClone(es.s);
    hand.pages[fr].translationReview = { [es.id]: 'pending' };
    const t = apply(hand, { type: 'page.update', pageId: es.id, language: 'es', linkTranslationTo: en });
    expect(t.pages[fr].translationReview).toBeUndefined();
  });

  it('unlinks a page whose other version holds a record written by hand as something else', () => {
    const { s, en, fr } = trilingual();
    const hand = structuredClone(s);
    hand.pages[en].translationReview = 'pending' as unknown as Record<string, 'pending'>;
    expect(() => apply(hand, { type: 'page.update', pageId: fr, linkTranslationTo: null })).not.toThrow();
  });

  it('starts afresh when a page leaves its set and joins it again in one batch', () => {
    const { s, en, fr } = trilingual();
    const t = apply(s, editText(s, en, 'Prices from €110'));
    const relinked = apply(
      t,
      { type: 'page.update', pageId: fr, linkTranslationTo: null },
      { type: 'page.update', pageId: fr, linkTranslationTo: en }
    );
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
    // A page behind two versions names both.
    const both = apply(t, { type: 'page.update', pageId: de, translationUpToDate: true }, editText(t, de, 'Neue Preise'));
    const two = validateState(both).find((d) => d.code === TRANSLATION_REVIEW_CODE && d.owner?.id === fr)!;
    expect(two.message).toContain(both.pages[en].title);
    expect(two.message).toContain(both.pages[de].title);
    const cleared = apply(t, { type: 'page.update', pageId: fr, translationUpToDate: true });
    expect(validateState(cleared).some((d) => d.code === TRANSLATION_REVIEW_CODE)).toBe(false);
  });

  it('tells a removal apart from the review records it moved, as History undoes it on its own', () => {
    const { s, en, fr, de } = trilingual();
    const op: EditOperation = { type: 'node.remove', owner: { kind: 'page', id: en }, nodeId: section(s, en).id };
    // English was behind French, so the removal moves its own record too.
    const t = apply(s, editText(s, fr, 'Nos prix'));
    const after = apply(t, op);
    expect(review(after, en)).toEqual({ [fr]: 'updated' });
    expect(findRemoval(t.pages[en], after.pages[en])?.rootId).toBe(section(s, en).id);
    // German is told of the removal; French, which English was catching up with, is not.
    expect(reviewOnlyChange(t.pages[de], after.pages[de])).toBe(true);
    expect(after.pages[fr]).toBe(t.pages[fr]);
    expect(reviewOnlyChange(t.pages[en], after.pages[en])).toBe(false);
  });
});

describe('translation review in History (#2127)', () => {
  const dirs: string[] = [];
  const sessions: ProjectSession[] = [];
  afterEach(async () => {
    for (const s of sessions.splice(0)) await s.close();
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  async function open() {
    const { s, en, fr, de } = trilingual();
    const dir = mkdtempSync(join(tmpdir(), 'so-tr-review-'));
    dirs.push(dir);
    const session = await ProjectSession.create(dir, s);
    sessions.push(session);
    return { session, en, fr, de };
  }

  it('undoes an older section deletion on its own, leaving the versions that still say it as they are', async () => {
    const { session, en, fr } = await open();
    const nodeId = section(session.state, en).id;
    const rootIds = [...session.state.pages[en].rootIds];
    const removed = await session.apply(
      { operations: [{ type: 'node.remove', owner: { kind: 'page', id: en }, nodeId }] },
      { label: 'Delete section', source: 'user' }
    );
    expect(removed.ok).toBe(true);
    expect(toReview(session.state, fr)).toEqual([en]);
    await session.apply(
      { operations: [{ type: 'page.update', pageId: fr, translationUpToDate: true }] },
      { label: 'Mark up to date', source: 'user' }
    );
    expect(
      (await session.apply({ operations: [{ type: 'page.update', pageId: en, noindex: true }] }, { label: 'Hide', source: 'user' })).ok
    ).toBe(true);
    const undone = await session.undoEntry(removed.entryId!);
    expect(undone.ok, JSON.stringify(undone)).toBe(true);
    expect(session.state.pages[en].rootIds).toEqual(rootIds);
    expect(session.state.pages[en].seo.noindex).toBe(true);
    // French never lost the section, and was marked up to date since: the deletion's flag is not put back.
    expect(toReview(session.state, fr)).toEqual([]);
  });

  it('takes an AI turn back on its own after a later change to a version it only flagged', async () => {
    const { session, en, fr } = await open();
    const heading = (section(session.state, en) as InstanceNode).props.heading;
    await session.beginRun('run_tr');
    expect(
      (
        await session.apply(
          { operations: [editText(session.state, en, 'Prices from €110')] },
          { label: 'AI', source: 'ai', runId: 'run_tr', history: false }
        )
      ).ok
    ).toBe(true);
    expect(await session.completeRun('AI: Update prices')).toBe(true);
    expect(toReview(session.state, fr)).toEqual([en]);
    const turn = (session as unknown as { history: { entries: Array<{ id: string; runId?: string }> } }).history.entries.findLast(
      (e) => e.runId === 'run_tr'
    )!;
    expect(
      (
        await session.apply(
          { operations: [{ type: 'page.update', pageId: fr, route: '/fr/qui-sommes-nous/', translationUpToDate: true }] },
          { label: 'Move', source: 'user' }
        )
      ).ok
    ).toBe(true);
    expect(session.state.pages[fr].translationReview).toBeUndefined();
    const review = await session.reviewAiEntry(turn.id);
    expect(review.review?.revert, JSON.stringify(review.review?.later)).toEqual({ ok: true });
    expect((await session.revertAiEntry(turn.id)).ok).toBe(true);
    expect((section(session.state, en) as InstanceNode).props.heading).toBe(heading);
    expect(session.state.pages[fr].route).toBe('/fr/qui-sommes-nous/');
    // French never changed, so it says what English, put back, says: nothing to review.
    expect(toReview(session.state, fr)).toEqual([]);
  });

  it('puts back the review a section deletion moved when it is undone on its own', async () => {
    const { session, en, fr } = await open();
    await session.apply({ operations: [editText(session.state, fr, 'Nos prix')] }, { label: 'Edit', source: 'user' });
    expect(toReview(session.state, en)).toEqual([fr]);
    const nodeId = section(session.state, en).id;
    const removed = await session.apply(
      { operations: [{ type: 'node.remove', owner: { kind: 'page', id: en }, nodeId }] },
      { label: 'Delete section', source: 'user' }
    );
    expect(review(session.state, en)).toEqual({ [fr]: 'updated' });
    await session.apply({ operations: [{ type: 'page.update', pageId: en, noindex: true }] }, { label: 'Hide', source: 'user' });
    expect((await session.undoEntry(removed.entryId!)).ok).toBe(true);
    expect(toReview(session.state, en)).toEqual([fr]);
  });

  it('keeps the flag a later edit gave when a section deletion is undone on its own', async () => {
    const { session, en, fr } = await open();
    const nodeId = section(session.state, en).id;
    const removed = await session.apply(
      { operations: [{ type: 'node.remove', owner: { kind: 'page', id: en }, nodeId }] },
      { label: 'Delete section', source: 'user' }
    );
    const other = Object.values(session.state.pages[en].nodes).find(
      (n) => n.kind === 'instance' && n.id !== nodeId && typeof n.props.heading === 'string'
    )!;
    await session.apply(
      {
        operations: [
          { type: 'instance.setProp', owner: { kind: 'page', id: en }, nodeId: other.id, prop: 'heading', value: 'Prices from €110' }
        ]
      },
      { label: 'Edit', source: 'user' }
    );
    expect((await session.undoEntry(removed.entryId!)).ok).toBe(true);
    expect(toReview(session.state, fr)).toEqual([en]);
  });

  it('refuses to take back on its own an AI turn with nothing of it left', async () => {
    const { session, en, fr, de } = await open();
    const heading = (section(session.state, en) as InstanceNode).props.heading as string;
    await session.beginRun('run_gone');
    await session.apply(
      { operations: [editText(session.state, en, 'Prices from €110')] },
      { label: 'AI', source: 'ai', runId: 'run_gone', history: false }
    );
    await session.apply(
      { operations: [editText(session.state, en, heading)] },
      { label: 'AI', source: 'ai', runId: 'run_gone', history: false }
    );
    expect(await session.completeRun('AI: Try a price')).toBe(true);
    for (const id of [fr, de])
      await session.apply(
        { operations: [{ type: 'page.update', pageId: id, translationUpToDate: true }] },
        { label: 'Mark', source: 'user' }
      );
    const turn = (session as unknown as { history: { entries: Array<{ id: string; runId?: string }> } }).history.entries.findLast(
      (e) => e.runId === 'run_gone'
    )!;
    const revision = session.revision;
    expect((await session.revertAiEntry(turn.id)).ok).toBe(false);
    expect(session.revision).toBe(revision);
  });

  it('takes back an AI turn that unlinked a version still waiting on a change', async () => {
    const { session, en, fr, de } = await open();
    await session.apply(
      { operations: [{ type: 'page.update', pageId: de, linkTranslationTo: null }] },
      { label: 'Unlink', source: 'user' }
    );
    await session.apply({ operations: [editText(session.state, en, 'Prices from €110')] }, { label: 'Edit', source: 'user' });
    expect(toReview(session.state, fr)).toEqual([en]);
    await session.beginRun('run_unlink');
    expect(
      (
        await session.apply(
          { operations: [{ type: 'page.update', pageId: fr, linkTranslationTo: null }] },
          { label: 'AI', source: 'ai', runId: 'run_unlink', history: false }
        )
      ).ok
    ).toBe(true);
    expect(await session.completeRun('AI: Unlink')).toBe(true);
    const turn = (session as unknown as { history: { entries: Array<{ id: string; runId?: string }> } }).history.entries.findLast(
      (e) => e.runId === 'run_unlink'
    )!;
    expect((await session.revertAiEntry(turn.id)).ok).toBe(true);
    expect(toReview(session.state, fr)).toEqual([en]);
  });

  it('takes back an AI turn that updated two versions together without flagging either', async () => {
    const { session, en, fr } = await open();
    await session.beginRun('run_both');
    expect(
      (
        await session.apply(
          { operations: [editText(session.state, en, 'Prices from €110')] },
          { label: 'AI', source: 'ai', runId: 'run_both', history: false }
        )
      ).ok
    ).toBe(true);
    expect(
      (
        await session.apply(
          { operations: [editText(session.state, fr, 'Prix à partir de 110 €')] },
          { label: 'AI', source: 'ai', runId: 'run_both', history: false }
        )
      ).ok
    ).toBe(true);
    expect(await session.completeRun('AI: Prices')).toBe(true);
    const turn = (session as unknown as { history: { entries: Array<{ id: string; runId?: string }> } }).history.entries.findLast(
      (e) => e.runId === 'run_both'
    )!;
    const r = await session.revertAiEntry(turn.id);
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(session.state.pages[fr].translationReview).toBeUndefined();
    expect(session.state.pages[en].translationReview).toBeUndefined();
  });

  it('takes back an AI turn that edited two versions in one batch and clears only the turn flag (#2839)', async () => {
    const { session, en, fr, de } = await open();
    // Seed a pre-existing pending record on German (while French is up to date) so undo must preserve it.
    expect(
      (await session.apply({ operations: [editText(session.state, en, 'Prices from €100')] }, { label: 'Edit', source: 'user' })).ok
    ).toBe(true);
    expect(
      (
        await session.apply(
          { operations: [{ type: 'page.update', pageId: fr, translationUpToDate: true }] },
          { label: 'Mark', source: 'user' }
        )
      ).ok
    ).toBe(true);
    const beforeEn = headingOf(session.state, en);
    const beforeFr = headingOf(session.state, fr);
    expect(review(session.state, de)).toEqual({ [en]: 'pending' });

    await session.beginRun('run_batch');
    expect(
      (
        await session.apply(
          { operations: [editText(session.state, en, 'Prices from €110'), editText(session.state, fr, 'Prix à partir de 110 €')] },
          { label: 'AI', source: 'ai', runId: 'run_batch', history: false }
        )
      ).ok
    ).toBe(true);
    expect(await session.completeRun('AI: Sync prices')).toBe(true);
    expect(session.state.pages[en].translationReview).toBeUndefined();
    expect(session.state.pages[fr].translationReview).toBeUndefined();
    expect(review(session.state, de)).toEqual({ [en]: 'pending', [fr]: 'pending' });

    const turn = session.historyInfo().entries.findLast((e) => e.runId === 'run_batch')!;
    const r = await session.revertAiEntry(turn.id);
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(headingOf(session.state, en)).toBe(beforeEn);
    expect(headingOf(session.state, fr)).toBe(beforeFr);
    expect(session.state.pages[en].translationReview).toBeUndefined();
    expect(session.state.pages[fr].translationReview).toBeUndefined();
    expect(review(session.state, de)).toEqual({ [en]: 'pending' });
  });

  it('takes an AI turn back on its own after another version flagged its page', async () => {
    const { session, en, fr } = await open();
    await session.beginRun('run_hide');
    expect(
      (
        await session.apply(
          { operations: [{ type: 'page.update', pageId: en, noindex: true }] },
          { label: 'AI', source: 'ai', runId: 'run_hide', history: false }
        )
      ).ok
    ).toBe(true);
    expect(await session.completeRun('AI: Hide')).toBe(true);
    const turn = (session as unknown as { history: { entries: Array<{ id: string; runId?: string }> } }).history.entries.findLast(
      (e) => e.runId === 'run_hide'
    )!;
    await session.apply({ operations: [editText(session.state, fr, 'Nos prix')] }, { label: 'Edit', source: 'user' });
    expect(toReview(session.state, en)).toEqual([fr]);
    const r = await session.revertAiEntry(turn.id);
    expect(r.ok, JSON.stringify(r)).toBe(true);
    expect(session.state.pages[en].seo.noindex).toBeFalsy();
    expect(toReview(session.state, en)).toEqual([fr]);
  });

  it('takes back an AI turn that brought a version up to date, leaving it behind again', async () => {
    const { session, en, fr } = await open();
    expect(
      (await session.apply({ operations: [editText(session.state, en, 'Prices from €150')] }, { label: 'Edit', source: 'user' })).ok
    ).toBe(true);
    await session.beginRun('run_fr');
    expect(
      (
        await session.apply(
          { operations: [editText(session.state, fr, 'Prix à partir de 150 €')] },
          { label: 'AI', source: 'ai', runId: 'run_fr', history: false }
        )
      ).ok
    ).toBe(true);
    expect(await session.completeRun('AI: Update French prices')).toBe(true);
    expect(toReview(session.state, fr)).toEqual([]);
    const turn = (session as unknown as { history: { entries: Array<{ id: string; runId?: string }> } }).history.entries.findLast(
      (e) => e.runId === 'run_fr'
    )!;
    expect(
      (await session.apply({ operations: [{ type: 'page.update', pageId: en, noindex: true }] }, { label: 'Hide', source: 'user' })).ok
    ).toBe(true);
    expect((await session.revertAiEntry(turn.id)).ok).toBe(true);
    expect(toReview(session.state, fr)).toEqual([en]);
  });

  it('takes back whole an AI turn that only flagged other versions', async () => {
    const { session, en, fr } = await open();
    const heading = (section(session.state, en) as InstanceNode).props.heading as string;
    await session.beginRun('run_back');
    expect(
      (
        await session.apply(
          { operations: [editText(session.state, en, 'Prices from €110')] },
          { label: 'AI', source: 'ai', runId: 'run_back', history: false }
        )
      ).ok
    ).toBe(true);
    expect(
      (
        await session.apply(
          { operations: [editText(session.state, en, heading)] },
          { label: 'AI', source: 'ai', runId: 'run_back', history: false }
        )
      ).ok
    ).toBe(true);
    expect(await session.completeRun('AI: Try a price')).toBe(true);
    expect(toReview(session.state, fr)).toEqual([en]);
    const turn = (session as unknown as { history: { entries: Array<{ id: string; runId?: string }> } }).history.entries.findLast(
      (e) => e.runId === 'run_back'
    )!;
    const before = session.revision;
    expect((await session.revertAiEntry(turn.id)).ok).toBe(true);
    expect(session.revision).toBeGreaterThan(before);
    expect(session.state.pages[fr].translationReview).toBeUndefined();
  });
});
