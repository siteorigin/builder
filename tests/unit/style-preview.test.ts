import { describe, expect, it } from 'vitest';
import type { ComponentDefinition, InstanceNode, OwnerRef, ProjectState, StyleScope, StyleValue } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { generateSiteCss } from '@generator/index';
import { overrideClass } from '@shared/component-names';
import { MEDIA_QUERIES } from '@shared/styles';
import {
  endPick,
  handOverShown,
  pickRef,
  previewPick,
  setStylePreviewSink,
  stylePreviewDecls,
  type StylePick
} from '../../src/renderer/src/lib/style-preview';

function heroPage() {
  const state = createStarterState('business', 'Preview', false);
  const page = Object.values(state.pages).find((p) =>
    Object.values(p.nodes).some((n) => n.kind === 'instance' && n.definitionId === 'foundation.hero.split')
  )!;
  const hero = Object.values(page.nodes).find((n) => n.kind === 'instance' && n.definitionId === 'foundation.hero.split') as InstanceNode;
  return { state, owner: { kind: 'page', id: page.id } as OwnerRef, hero };
}

const pick = (state: ProjectState, owner: OwnerRef, nodeId: string, more: Partial<StylePick> = {}): StylePick => ({
  state,
  owner,
  nodeId,
  partId: 'heading',
  scope: 'base',
  property: 'color',
  value: { token: 'color.accent' },
  size: 'desktop',
  ...more
});

function setStyle(
  state: ProjectState,
  owner: OwnerRef,
  nodeId: string,
  property: string,
  value: StyleValue | null,
  scope: StyleScope = 'base',
  partId = 'heading',
  extra: object = {}
) {
  return applyOperations(state, [{ type: 'node.setStyle', owner, nodeId, partId, scope, property, value, ...extra }]).state;
}

/** Every declaration the generated stylesheet gives the part's override class at `media` (null: outside any query). */
function savedDecls(state: ProjectState, nodeId: string, partId: string, media: string | null): Array<[string, string]> {
  const css = generateSiteCss(state).replace(/\/\*[\s\S]*?\*\//g, '');
  const cls = overrideClass(nodeId, partId);
  const out: Array<[string, string]> = [];
  // Walk the stylesheet's blocks with their @media around them.
  const stack: string[] = [];
  let at = 0;
  let selector = '';
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '{') {
      selector = css.slice(at, i).trim();
      stack.push(selector);
      at = i + 1;
    } else if (c === '}') {
      const body = css.slice(at, i);
      const inside = stack.pop() ?? '';
      const around = stack.find((s) => s.startsWith('@media'));
      const here = around ? around.replace(/^@media\s*/, '') : null;
      // The part's resting rule exactly: its class three times, nothing else (no state, no other class).
      if (inside === `.${cls}.${cls}.${cls}` && here === media && !stack.some((x) => x.startsWith('@container'))) {
        for (const d of body.split(';')) {
          const k = d.indexOf(':');
          if (k <= 0) continue;
          const value = d.slice(k + 1).trim();
          // The saved rule is important, as the shown one is.
          expect(value.endsWith('!important'), d).toBe(true);
          out.push([d.slice(0, k).trim(), value.replace(/\s*!important$/, '')]);
        }
      }
      at = i + 1;
    } else if (c === ';' && !stack.length) at = i + 1;
  }
  return out;
}

describe('style preview: the declarations a pick shows before its save', () => {
  it('shows exactly what the saved stylesheet gives the part, for colour, a text style and a size', () => {
    const { state, owner, hero } = heroPage();
    const cases: Array<[string, StyleValue, StyleScope]> = [
      ['color', { token: 'color.accent' }, 'base'],
      ['color', 'ff0000', 'base'],
      ['textStyle', { token: 'text.h3' }, 'base'],
      ['fontSize', '2.5rem', 'desktop'],
      ['letterSpacing', '0.1em', 'base']
    ];
    for (const [property, value, scope] of cases) {
      const decls = stylePreviewDecls(pick(state, owner, hero.id, { property, value, scope }));
      expect(decls, `${property} ${JSON.stringify(value)}`).not.toBeNull();
      const saved = setStyle(state, owner, hero.id, property, value, scope);
      const written = savedDecls(saved, hero.id, 'heading', scope === 'base' ? null : MEDIA_QUERIES[scope as 'desktop']);
      expect(written.length, `${property}: the saved stylesheet writes it`).toBeGreaterThan(0);
      expect(decls).toEqual(written);
    }
    // A hex colour is shown as the save stores it, with its #.
    expect(stylePreviewDecls(pick(state, owner, hero.id, { value: 'ff0000' }))).toEqual([['color', '#ff0000']]);
    // A text style writes all six of its outputs.
    expect(stylePreviewDecls(pick(state, owner, hero.id, { property: 'textStyle', value: { token: 'text.h3' } }))?.map(([k]) => k)).toEqual(
      ['font-family', 'font-size', 'line-height', 'font-weight', 'letter-spacing', 'text-transform']
    );
  });

  it('shows nothing early that the save could show differently', () => {
    const { state, owner, hero } = heroPage();
    const base = pick(state, owner, hero.id);
    expect(stylePreviewDecls(base)).not.toBeNull();
    // A state's style, a clear, a property outside colour and type, a missing token, a value the save refuses.
    expect(stylePreviewDecls({ ...base, inState: 'hover' })).toBeNull();
    expect(stylePreviewDecls({ ...base, value: null })).toBeNull();
    expect(stylePreviewDecls({ ...base, property: 'background', value: '#000000' })).toBeNull();
    expect(stylePreviewDecls({ ...base, property: 'fontFamily', value: 'Georgia' })).toBeNull();
    expect(stylePreviewDecls({ ...base, value: { token: 'color.nope' } })).toBeNull();
    expect(stylePreviewDecls({ ...base, property: 'fontSize', value: 'big' })).toBeNull();
    // The root, a part the component does not declare, a node that is no code placement.
    expect(stylePreviewDecls({ ...base, partId: 'root' })).toBeNull();
    expect(stylePreviewDecls({ ...base, partId: 'nope' })).toBeNull();
    expect(stylePreviewDecls({ ...base, nodeId: 'missing' })).toBeNull();
    const managed = Object.values(state.pages[owner.id].nodes).find(
      (n) => n.kind === 'instance' && state.components[n.definitionId]?.kind !== 'code'
    );
    if (managed) expect(stylePreviewDecls({ ...base, nodeId: managed.id })).toBeNull();
    // Another size than the one shown, or a container width.
    expect(stylePreviewDecls({ ...base, scope: 'phone' })).toBeNull();
    expect(stylePreviewDecls({ ...base, scope: 'cq-narrow' })).toBeNull();
  });

  it('shows nothing early where another of the part’s styles would win over it', () => {
    const { state, owner, hero } = heroPage();
    // The shown size's own colour beats All sizes.
    let s = setStyle(state, owner, hero.id, 'color', '#00ff00', 'desktop');
    expect(stylePreviewDecls(pick(s, owner, hero.id))).toBeNull();
    // A phone colour does not show at desktop width.
    s = setStyle(state, owner, hero.id, 'color', '#00ff00', 'phone');
    expect(stylePreviewDecls(pick(s, owner, hero.id))).not.toBeNull();
    // A size beside a text style writes the same font-size.
    s = setStyle(state, owner, hero.id, 'fontSize', '3rem');
    expect(stylePreviewDecls(pick(s, owner, hero.id, { property: 'textStyle', value: { token: 'text.h3' } }))).toBeNull();
    // Custom CSS could write anything.
    s = setStyle(state, owner, hero.id, 'customCss', 'color: red;');
    expect(stylePreviewDecls(pick(s, owner, hero.id))).toBeNull();
    // The part's own value of the same property is the one being replaced.
    s = setStyle(state, owner, hero.id, 'color', '#00ff00');
    expect(stylePreviewDecls(pick(s, owner, hero.id))).toEqual([['color', 'var(--so-color-accent)']]);
    // A state's colour (hover, pressed) is as strong and comes later: shown early, the pick could cover it.
    s = setStyle(state, owner, hero.id, 'color', '#00ff00', 'base', 'heading', { state: 'hover' });
    expect(stylePreviewDecls(pick(s, owner, hero.id))).toBeNull();
    // A state's other property does not stand in the way.
    s = setStyle(state, owner, hero.id, 'opacity', 0.5, 'base', 'heading', { state: 'hover' });
    expect(stylePreviewDecls(pick(s, owner, hero.id))).not.toBeNull();
  });

  it('shows nothing early that the component’s own code marks important, or a design converted to code', () => {
    const { state, owner, hero } = heroPage();
    const withSource = (source: string): ProjectState => ({
      ...state,
      components: { ...state.components, [hero.definitionId]: { ...state.components[hero.definitionId], source } }
    });
    const def = state.components[hero.definitionId];
    expect(stylePreviewDecls(pick(withSource(`${def.source}\n<style>.x{color:red !important}</style>`), owner, hero.id))).toBeNull();
    expect(
      stylePreviewDecls(
        pick(withSource(`${def.source}\n<style>.x{font:12px serif !important}</style>`), owner, hero.id, {
          property: 'fontSize',
          value: '2rem'
        })
      )
    ).toBeNull();
    expect(stylePreviewDecls(pick(withSource(`${def.source}\n<p style:color|important={c}>x</p>`), owner, hero.id))).toBeNull();
    // An important background says nothing of the text's colour.
    expect(
      stylePreviewDecls(pick(withSource(`${def.source}\n<style>.x{background:red !important}</style>`), owner, hero.id))
    ).not.toBeNull();
    // A design's own parts, converted to code, keep the design's rules.
    const design = { ...def, id: 'design.hero', kind: 'managed', tree: { nodes: {}, rootIds: [] } } as unknown as ComponentDefinition;
    const converted: ProjectState = {
      ...state,
      components: { ...state.components, [design.id]: design, [hero.definitionId]: { ...def, generatedFrom: design.id } }
    };
    expect(stylePreviewDecls(pick(converted, owner, hero.id))).toBeNull();
  });

  it('finds the placement’s part on the page', () => {
    const { state, owner, hero } = heroPage();
    const def = state.components[hero.definitionId];
    expect(pickRef(owner, hero.id, 'heading', state)).toEqual({
      owner,
      instancePath: [hero.id],
      nodeId: def.parts.heading.nodeId,
      partId: 'heading'
    });
    expect(pickRef(owner, hero.id, 'nope', state)).toBeNull();
  });
});

describe('style preview: handed to its save', () => {
  function sink() {
    const calls: unknown[][] = [];
    let shows = true;
    setStylePreviewSink({
      show: (...a) => (calls.push(['show', ...a]), shows),
      handoff: (...a) => void calls.push(['handoff', ...a]),
      clear: (...a) => void calls.push(['clear', ...a])
    });
    return { calls, refuse: () => (shows = false) };
  }
  const ref = { owner: { kind: 'page', id: 'p' } as OwnerRef, instancePath: ['h'], nodeId: 'n', partId: 'heading' };
  const decls: Array<[string, string]> = [['color', 'red']];

  it('hands the pick to the revision its save made, and ends it when the save is refused or fails', async () => {
    const { calls } = sink();
    // Four controls, each of a part of its own.
    const of = (p: string) => ({ ...ref, partId: p });
    previewPick('a', of('a'), decls, '(min-width: 1024px)')!({ ok: true, revision: 7 });
    previewPick('b', of('b'), decls, '(min-width: 1024px)')!(null);
    previewPick('c', of('c'), decls, '(min-width: 1024px)')!(Promise.reject(new Error('x')));
    previewPick('d', of('d'), decls, '(min-width: 1024px)')!({ ok: false, revision: 3 });
    await new Promise((r) => setTimeout(r));
    const [a, b, c, d] = calls.filter((x) => x[0] === 'show').map((x) => x[2]);
    expect(calls.filter((x) => x[0] !== 'show').sort((x, y) => String(x[1]).localeCompare(String(y[1])))).toEqual([
      ['handoff', 'a', a, 7],
      ['clear', 'b', b],
      ['clear', 'c', c],
      ['clear', 'd', d]
    ]);
    setStylePreviewSink(null);
  });

  it('takes a control’s pick off the canvas when its save cannot show early, and only the pick it shows', async () => {
    const { calls } = sink();
    previewPick('a', ref, decls, '(min-width: 1024px)');
    const [first] = calls.filter((x) => x[0] === 'show').map((x) => x[2]);
    endPick('a');
    expect(calls.at(-1)).toEqual(['clear', 'a', first]);
    // Nothing shown for it any more: nothing to clear.
    const before = calls.length;
    endPick('a');
    endPick('b');
    expect(calls.length).toBe(before);
    // A pick handed to its save is no longer the control's to clear.
    previewPick('a', ref, decls, '(min-width: 1024px)')!({ ok: true, revision: 3 });
    await new Promise((r) => setTimeout(r));
    const n = calls.length;
    endPick('a');
    expect(calls.length).toBe(n);
    setStylePreviewSink(null);
  });

  it('shows nothing over another control’s pick of the part still on its way that writes the same CSS', async () => {
    const { calls } = sink();
    const media = '(min-width: 1024px)';
    const transform = previewPick('t', ref, [['text-transform', 'uppercase']], media)!;
    // A text style writes text-transform too: which wins is the stylesheet's order, the generator's to say.
    expect(
      previewPick(
        's',
        ref,
        [
          ['font-size', '30px'],
          ['text-transform', 'none']
        ],
        media
      )
    ).toBeNull();
    // A colour writes nothing the transform does.
    expect(previewPick('c', ref, [['color', 'red']], media)).not.toBeNull();
    // Another part is another matter.
    expect(previewPick('s', { ...ref, partId: 'lede' }, [['text-transform', 'none']], media)).not.toBeNull();
    // Once the transform's save is answered, the project has it and eligibility judges the text style.
    transform({ ok: true, revision: 4 });
    await new Promise((r) => setTimeout(r));
    expect(
      previewPick(
        's',
        ref,
        [
          ['font-size', '30px'],
          ['text-transform', 'none']
        ],
        media
      )
    ).not.toBeNull();
    expect(calls.filter((x) => x[0] === 'show').length).toBe(4);
    setStylePreviewSink(null);
  });

  it('hands a colour step shown as it was picked over to that step’s save, sent ahead of another edit', async () => {
    const { calls } = sink();
    // Shown as picked (the picker's preview), its save held for the one before.
    previewPick('c', ref, decls, '(min-width: 1024px)');
    const [n] = calls.filter((x) => x[0] === 'show').map((x) => x[2]);
    handOverShown('c', Promise.resolve({ ok: true, revision: 11 }));
    await new Promise((r) => setTimeout(r));
    expect(calls.at(-1)).toEqual(['handoff', 'c', n, 11]);
    // Refused: taken off.
    previewPick('c', ref, decls, '(min-width: 1024px)');
    const m = calls.at(-1)![2];
    handOverShown('c', Promise.resolve(null));
    await new Promise((r) => setTimeout(r));
    expect(calls.at(-1)).toEqual(['clear', 'c', m]);
    // Nothing shown: nothing handed over.
    const k = calls.length;
    handOverShown('c', Promise.resolve({ ok: true, revision: 12 }));
    await new Promise((r) => setTimeout(r));
    expect(calls.length).toBe(k);
    setStylePreviewSink(null);
  });

  it('shows nothing without a canvas to show it, or one that cannot now', () => {
    setStylePreviewSink(null);
    expect(previewPick('a', ref, decls, '(min-width: 1024px)')).toBeNull();
    const { refuse } = sink();
    refuse();
    expect(previewPick('a', ref, decls, '(min-width: 1024px)')).toBeNull();
    expect(previewPick('a', null, decls, '(min-width: 1024px)')).toBeNull();
    setStylePreviewSink(null);
  });
});
