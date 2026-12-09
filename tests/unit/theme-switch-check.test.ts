/**
 * Asking the session whether a theme switch would land, without making it (#4992): Site styles' theme picker offers
 * Switch theme only for a theme the session's own check takes, which reads the code the editor's copy of the engine
 * can't, and saves nothing either way.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ComponentDefinition, ProjectState } from '@shared/types';
import { createStarterState } from '@catalogue/starters';
import { getTheme } from '@catalogue/index';
import { applyOperations } from '@pipeline/apply';
import { ProjectSession } from '../../src/main/project/session';

const SPLIT = 'layout.split';
const alt = getTheme('foundation-alt');
const at = alt.components.findIndex((c) => c.componentId === SPLIT);
const shipped = alt.components[at];

const dirs: string[] = [];
const open: ProjectSession[] = [];
afterEach(async () => {
  alt.components[at] = shipped;
  for (const s of open.splice(0)) await s.close().catch(() => undefined);
  dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true }));
});

/** Foundation Alt's Split layout as code that takes both slots and renders only Primary. */
function primaryOnly(base: ComponentDefinition): ComponentDefinition {
  const { tree: _tree, ...rest } = structuredClone(base);
  return {
    ...rest,
    kind: 'code',
    source: `<script>
  let { slot_primary = undefined, slot_secondary = undefined, so_o } = $props();
</script>

<section class={so_o?.root}><div class={so_o?.primary}>{@render slot_primary?.()}</div>{#if slot_secondary}<hr />{/if}</section>
`,
    sourcePath: `src/lib/components/theme/SplitLayout-${base.id.split('.')[0]}.svelte`
  } as ComponentDefinition;
}

/** A blank site with a Split layout on Home holding a paragraph in each of its slots. */
function filledSplit(): ProjectState {
  let s = createStarterState('blank', 'Split', false);
  const owner = { kind: 'page' as const, id: s.site.homePageId };
  const ins = applyOperations(s, [{ type: 'node.insert', owner, componentId: SPLIT }]);
  const id = ins.results[0].nodeId as string;
  s = applyOperations(ins.state, [
    { type: 'node.insert', owner, parentId: id, slot: 'primary', primitive: 'paragraph', text: 'Left words' },
    { type: 'node.insert', owner, parentId: id, slot: 'secondary', primitive: 'paragraph', text: 'Right words' }
  ]).state;
  return s;
}

const session = async (s: ProjectState) => {
  const dir = mkdtempSync(join(tmpdir(), 'so-switch-check-'));
  dirs.push(dir);
  const ps = await ProjectSession.create(dir, s);
  open.push(ps);
  return ps;
};
const check = (ps: ProjectSession, themeId: string, expectedRevision = ps.revision) =>
  ps.apply(
    { operations: [{ type: 'theme.apply', themeId }], expectedRevision },
    { label: 'Check theme switch', source: 'user', checkOnly: true }
  );
/** What a check must leave as it was: the project, its History and its Saved versions. */
const unchanged = (ps: ProjectSession) => ({
  revision: ps.revision,
  themeId: ps.state.site.themeId,
  components: Object.keys(ps.state.components).sort(),
  history: ps.historyInfo().entries.length,
  versions: ps.versionsInfo().list.length
});

describe('checking a theme switch without making it (#4992)', () => {
  it('says a switch would land, and changes nothing: no switch, no History step, no Saved version', async () => {
    const ps = await session(filledSplit());
    const before = unchanged(ps);
    const r = await check(ps, 'foundation-alt');
    expect(r).toEqual({ ok: true, revision: before.revision });
    expect(unchanged(ps)).toEqual(before);
    // The switch itself still lands as it did, with its Saved version.
    const made = await ps.apply({ operations: [{ type: 'theme.apply', themeId: 'foundation-alt' }] }, { label: 'Switch', source: 'user' });
    expect(made.ok).toBe(true);
    expect(ps.state.site.themeId).toBe('foundation-alt');
    expect(ps.versionsInfo().list.length).toBe(before.versions + 1);
  });

  it('refuses a switch the editor’s own copy of the engine would allow, reading the new code as the switch does', async () => {
    const s = filledSplit();
    alt.components[at] = primaryOnly(shipped);
    // Without the code check's reading, the switch looks fine to the editor.
    expect(applyOperations(s, [{ type: 'theme.apply', themeId: 'foundation-alt' }]).state.site.themeId).toBe('foundation-alt');
    const ps = await session(s);
    const before = unchanged(ps);
    const r = await check(ps, 'foundation-alt');
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('CONFLICT');
    expect(r.error?.message).toMatch(/would no longer show the content in its "secondary" slot/);
    expect(unchanged(ps)).toEqual(before);
  });

  it('holds a switch back, as not the theme’s doing, while Saved versions can’t take the site first', async () => {
    const ps = await session(filledSplit());
    (ps as unknown as { versions: { problem: string | null } }).versions.problem = 'Saved versions can’t be read.';
    const r = await check(ps, 'foundation-alt');
    expect(r.ok).toBe(false);
    expect(r.error).toMatchObject({ code: 'VALIDATION_FAILED', recoverable: false });
    expect(r.error?.message).toMatch(/Saved versions can’t be read\.$/);
    // The switch itself refuses the same way, so the check never promises one that can't land.
    const made = await ps.apply({ operations: [{ type: 'theme.apply', themeId: 'foundation-alt' }] }, { label: 'Switch', source: 'user' });
    expect(made.ok).toBe(false);
    expect(ps.state.site.themeId).not.toBe('foundation-alt');
  });

  it('refuses a theme of another design, and a check asked of a project that has moved on', async () => {
    const ps = await session(filledSplit());
    const other = await check(ps, 'no-such-theme');
    expect(other.ok).toBe(false);
    const stale = await check(ps, 'foundation-alt', ps.revision - 1);
    expect(stale.error?.code).toBe('STALE_REVISION');
  });
});
