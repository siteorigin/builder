/**
 * The composer names what an edit is limited to as the agent limits it (#2739): a selected part of a placed component
 * by that part, in the component; a selection that is the whole placement by the placement.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { EditOperation } from '@shared/ops';
import type { ElementRef, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { applyOperations } from '@pipeline/apply';
import { authorityFor } from '@agent/scope';
import { codeContractNames } from '../../src/main/codecheck';

/** Renderer code, outside the Node type-check project: loaded by path at run time. */
const CHAT_PATH = '../../src/renderer/src/panels/Chat';
type Named = (state: ProjectState | undefined, selection: ElementRef | null | undefined) => string | null;
let boundaryOf: Named;
let selectsPart: (state: ProjectState | undefined, selection: ElementRef | null | undefined) => boolean;
beforeAll(async () => {
  ({ boundaryOf, selectsPart } = (await import(/* @vite-ignore */ CHAT_PATH)) as { boundaryOf: Named; selectsPart: typeof selectsPart });
});

const SOURCE = `<script>
\tlet { heading = 'Rooms', so_o = undefined, class: className = '' } = $props();
</script>
<section class={[so_o?.root, className]}>
\t<div class={so_o?.container}>
\t\t<h2 class={so_o?.heading}>{heading}</h2>
\t\t<img class={so_o?.media} src="/a.jpg" alt="" />
\t</div>
</section>
`;

async function placed() {
  let state: ProjectState = createStarterState('business', 'Part Scope', false);
  const owner = { kind: 'page' as const, id: state.site.homePageId };
  const names = (await codeContractNames(SOURCE))!;
  const made = applyOperations(
    state,
    [
      {
        type: 'component.createCode',
        name: 'Split hero',
        source: SOURCE,
        properties: { heading: { type: 'string', label: 'Heading', default: 'Rooms' } }
      } as EditOperation
    ],
    { codeNames: () => names }
  );
  state = made.state;
  const ins = applyOperations(state, [
    { type: 'node.insert', owner, parentId: null, index: 0, definitionId: made.results[0].definitionId as string } as EditOperation
  ]);
  return { state: ins.state, owner, nodeId: ins.results[0].nodeId as string };
}

describe('the composer’s scope for a selection inside a placed component', () => {
  it('names a selected part as the agent limits the run to it, and the whole placement by the placement', async () => {
    const { state, owner, nodeId } = await placed();
    const container: ElementRef = { owner, instancePath: [nodeId], nodeId: 'container', partId: 'container' };
    const authority = authorityFor(container, 'Container', null, state);
    expect(authority).toMatchObject({ kind: 'selection', nodeId, part: { partId: 'container' } });
    expect(selectsPart(state, container)).toBe(true);
    expect(boundaryOf(state, container)).toBe('Container in Split hero');

    // The root part is the placement itself: the run may change all of it, and the chip says so.
    const root: ElementRef = { owner, instancePath: [nodeId], nodeId: 'root', partId: 'root' };
    expect(authorityFor(root, 'Split hero', null, state)).not.toHaveProperty('part');
    expect(selectsPart(state, root)).toBe(false);
    expect(boundaryOf(state, root)).toBe('Split hero');
  });

  it('names nothing for an element outside any placement, or a placement that has gone', async () => {
    const { state, owner, nodeId } = await placed();
    const page = state.pages[owner.id];
    const plain = page.rootIds.find((id) => page.nodes[id].kind !== 'instance') ?? nodeId;
    expect(boundaryOf(state, { owner, instancePath: [], nodeId: plain })).toBeNull();
    expect(selectsPart(state, { owner, instancePath: [], nodeId: plain })).toBe(false);
    const gone: ElementRef = { owner, instancePath: ['n_gone'], nodeId: 'container', partId: 'container' };
    expect(selectsPart(state, gone)).toBe(false);
  });
});
