/**
 * Project health's per-project rules (#4553): an advisory check turned off or shown at another severity, kept in the
 * tracked manifest through `health.setRule` (undo, redo, History), applied wherever Project health and the status bar
 * read findings, and never able to touch a finding its check reports as an error.
 */
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Diagnostic } from '@shared/api';
import type { EditOperation } from '@shared/ops';
import type { ProjectState } from '@shared/types';

const env = vi.hoisted(() => ({ userData: '' }));
vi.mock('electron', () => ({ app: { getPath: () => env.userData, isPackaged: false } }));

const { validateOperation } = await import('@shared/ops');
const {
  applyHealthRules,
  canTuneFinding,
  healthRulesOf,
  isHealthRule,
  performanceAsRuled,
  turnedOffRules,
  withoutTurnedOff,
  HEALTH_RULES,
  OFF_ONLY_RULES
} = await import('@shared/health-rules');
const { SAMPLE_CODES } = await import('@pipeline/sample-content');
// Loaded untyped, as other node tests load the renderer's store, so its DOM types stay out of this project.
const load = (path: string): Promise<{ websiteReadiness: (s: ProjectState, today: string) => { samples: unknown[] } }> =>
  import(/* @vite-ignore */ path);
const { websiteReadiness } = await load('../../src/renderer/src/lib/publish-readiness');
const { seoReport } = await import('@agent/seo-report');
const { createStarterState } = await import('@catalogue/starters');
const { applyOperations } = await import('@pipeline/apply');
const { contentModeRefusal } = await import('@pipeline/content-mode');
const { canEditOperation } = await import('@shared/live/capabilities');
const { ProjectSession } = await import('../../src/main/project/session');
const { healthDiagnostics, unkeptSamples } = await import('../../src/renderer/src/lib/sample-review');
const { auditForHealth } = await import('../../src/renderer/src/lib/seo-health');

const dirs: string[] = [];
const temp = (name: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), `so-health-rules-${name}-`)));
  dirs.push(d);
  return d;
};
beforeEach(() => {
  env.userData = temp('userdata');
});
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

const fresh = () => createStarterState('business', 'Harbour Pottery', false);
const apply = (s: ProjectState, ops: EditOperation[]) => applyOperations(s, ops).state;
const rule = (code: string, level: 'off' | 'error' | 'warning' | 'info' | null): EditOperation => ({ type: 'health.setRule', code, level });
const TODAY = '2026-06-01';

const finding = (code: string, severity: Diagnostic['severity'], id = 'p1'): Diagnostic => ({
  code,
  severity,
  message: `${code} on ${id}`,
  owner: { kind: 'page', id }
});

describe('applyHealthRules', () => {
  const list = [finding('ALT_MISSING', 'warning', 'a'), finding('BUTTON_UNLINKED', 'warning'), finding('ALT_MISSING', 'warning', 'b')];

  it('is the very same list when no rule changes anything', () => {
    expect(applyHealthRules(list, {})).toBe(list);
    expect(applyHealthRules(list, { SECTION_EMPTY: 'off' })).toBe(list);
    // A rule at the severity the check already reports changes nothing either.
    expect(applyHealthRules(list, { ALT_MISSING: 'warning' })).toBe(list);
  });

  it('leaves out every finding of a rule turned off, and shows a changed one at its level, remembering its own', () => {
    expect(applyHealthRules(list, { ALT_MISSING: 'off' }).map((d) => d.code)).toEqual(['BUTTON_UNLINKED']);
    const raised = applyHealthRules(list, { BUTTON_UNLINKED: 'error' });
    expect(raised.map((d) => d.severity)).toEqual(['warning', 'error', 'warning']);
    expect(raised[1]).toMatchObject({ code: 'BUTTON_UNLINKED', severity: 'error', ruled: 'warning', owner: { kind: 'page', id: 'p1' } });
    // The raised finding keeps its menu: its check reported a warning.
    expect(canTuneFinding(raised[1])).toBe(true);
    // The finding it was made from is left as it was.
    expect(list[1].severity).toBe('warning');
    expect('ruled' in list[1]).toBe(false);
    const lowered = applyHealthRules(list, { ALT_MISSING: 'info' });
    expect(lowered.map((d) => d.severity)).toEqual(['info', 'warning', 'info']);
    expect(lowered[0].ruled).toBe('warning');
  });

  it('offers no menu for a warning whose check is not listed', () => {
    expect(canTuneFinding(finding('ROUTE_DUPLICATE', 'warning'))).toBe(false);
    expect(canTuneFinding(finding('CODE_BROWSER_GLOBAL', 'warning'))).toBe(false);
    expect(canTuneFinding(finding('SECTION_EMPTY', 'warning'))).toBe(true);
    expect(canTuneFinding(finding('SECTION_EMPTY', 'info'))).toBe(true);
  });

  it('turns sample content off or on, never to another severity, as Project health lists it apart', () => {
    expect([...OFF_ONLY_RULES].sort()).toEqual([...SAMPLE_CODES].sort());
    expect(healthRulesOf({ healthRules: { SAMPLE_STARTER_COPY: 'error', SAMPLE_PRICE: 'off' } })).toEqual({ SAMPLE_PRICE: 'off' });
    expect(() => apply(fresh(), [rule('SAMPLE_STARTER_COPY', 'error')])).toThrow(/only be turned off or on/);
    expect(apply(fresh(), [rule('SAMPLE_STARTER_COPY', 'off')]).manifest.healthRules).toEqual({ SAMPLE_STARTER_COPY: 'off' });
  });

  it('tells the AI nothing of a check turned off, and everything else at the severity its check gave it', () => {
    const out = withoutTurnedOff(list, { ALT_MISSING: 'off', BUTTON_UNLINKED: 'error' });
    expect(out).toEqual([list[1]]);
    expect(withoutTurnedOff(list, { BUTTON_UNLINKED: 'error' })).toBe(list);
  });

  it('never touches a finding its check reports as an error, nor a check that cannot be tuned', () => {
    // ASSET_FILE_MISSING is a warning while the file is unused, and an error once a page uses it.
    const mixed = [finding('ASSET_FILE_MISSING', 'warning', 'unused'), finding('ASSET_FILE_MISSING', 'error', 'used')];
    expect(applyHealthRules(mixed, { ASSET_FILE_MISSING: 'off' })).toEqual([mixed[1]]);
    expect(canTuneFinding(mixed[1])).toBe(false);
    const structural = [finding('PAGE_MISSING', 'error'), finding('ROUTE_DUPLICATE', 'warning')];
    expect(applyHealthRules(structural, { PAGE_MISSING: 'off', ROUTE_DUPLICATE: 'off' } as never)).toBe(structural);
    expect(isHealthRule('PAGE_MISSING')).toBe(false);
    expect(isHealthRule('HOME_MISSING')).toBe(false);
  });

  it('reads only usable choices from a hand-edited manifest', () => {
    expect(healthRulesOf({ healthRules: { ALT_MISSING: 'off', PAGE_MISSING: 'off', SECTION_EMPTY: 'loud', x: 1 } })).toEqual({
      ALT_MISSING: 'off'
    });
    expect(healthRulesOf({ healthRules: ['ALT_MISSING'] })).toEqual({});
    expect(healthRulesOf(undefined)).toEqual({});
    // By name: "Empty sections" before "Images with no description", whatever order the file has them in; a rule at
    // another level is not turned off.
    expect(turnedOffRules({ healthRules: { ALT_MISSING: 'off', SECTION_EMPTY: 'off', BUTTON_UNLINKED: 'error' } })).toEqual([
      'SECTION_EMPTY',
      'ALT_MISSING'
    ]);
  });

  it('names every check it lists, the source warnings among them', () => {
    expect(Object.keys(HEALTH_RULES).length).toBeGreaterThan(100);
    for (const code of ['SOURCE_CONVERTER_MISSING', 'SOURCE_MAPPING', 'ALT_MISSING', 'SEO_BASE_URL_MISSING', 'PERF_HERO_NOT_PRELOADED'])
      expect(isHealthRule(code), code).toBe(true);
    // A warning of a build that will fail, and a fact about a measurement, are never turned off.
    expect(isHealthRule('CODE_BROWSER_GLOBAL')).toBe(false);
    expect(isHealthRule('PERF_PAGE_UNMEASURED')).toBe(false);
    for (const [code, label] of Object.entries(HEALTH_RULES)) {
      expect(code).toMatch(/^[A-Z][A-Z0-9_]+$/);
      expect(label.trim().length).toBeGreaterThan(3);
    }
  });
});

describe('the health.setRule operation', () => {
  it('takes a level or null, and refuses anything else', () => {
    for (const level of ['off', 'error', 'warning', 'info', null] as const)
      expect(validateOperation(rule('ALT_MISSING', level)).ok).toBe(true);
    expect(validateOperation({ type: 'health.setRule', code: 'ALT_MISSING', level: 'loud' }).ok).toBe(false);
    expect(validateOperation({ type: 'health.setRule', code: 'ALT_MISSING' }).ok).toBe(false);
  });

  it('keeps each rule in the manifest, and no healthRules at all once none is left', () => {
    let s = apply(fresh(), [rule('ALT_MISSING', 'off'), rule('BUTTON_UNLINKED', 'error')]);
    expect(s.manifest.healthRules).toEqual({ ALT_MISSING: 'off', BUTTON_UNLINKED: 'error' });
    s = apply(s, [rule('ALT_MISSING', null)]);
    expect(s.manifest.healthRules).toEqual({ BUTTON_UNLINKED: 'error' });
    s = apply(s, [rule('BUTTON_UNLINKED', null)]);
    expect('healthRules' in s.manifest).toBe(false);
  });

  it('changes only the rule it names, leaving whatever else a hand-edited file holds', () => {
    const base = fresh();
    const odd = { ...base, manifest: { ...base.manifest, healthRules: { SECTION_EMPTY: 'warn', PAGE_MISSING: 'off' } as never } };
    expect(apply(odd, [rule('ALT_MISSING', 'off')]).manifest.healthRules).toEqual({
      SECTION_EMPTY: 'warn',
      PAGE_MISSING: 'off',
      ALT_MISSING: 'off'
    });
  });

  it('refuses a check whose findings stop the website being made', () => {
    expect(() => apply(fresh(), [rule('PAGE_MISSING', 'off')])).toThrow(/not a Project health check/);
    expect(() => apply(fresh(), [rule('ROUTE_DUPLICATE', 'info')])).toThrow(/not a Project health check/);
  });

  it('is allowed in Content mode, and never to a live session’s collaborator', () => {
    expect(
      contentModeRefusal({ ...fresh(), manifest: { ...fresh().manifest, editingMode: 'content' } }, [rule('ALT_MISSING', 'off')])
    ).toBeNull();
    expect(canEditOperation('collaborator', 'health.setRule')).toBe(false);
  });
});

describe('Project health with the project’s rules', () => {
  it('drops a rule turned off from what the status bar counts, and brings it back when turned on again', () => {
    const raw = [finding('ALT_MISSING', 'warning'), finding('SECTION_EMPTY', 'warning'), finding('PAGE_MISSING', 'error')];
    const none: string[] = [];
    const base = fresh();
    const off = apply(base, [rule('ALT_MISSING', 'off')]);
    const listed = healthDiagnostics(off, raw, none, TODAY);
    expect(listed.map((d) => d.code)).not.toContain('ALT_MISSING');
    expect(listed.map((d) => d.code)).toEqual(expect.arrayContaining(['SECTION_EMPTY', 'PAGE_MISSING']));
    // The same list while nothing changes; a manifest-only change is a new state, so a new list.
    expect(healthDiagnostics(off, raw, none, TODAY)).toBe(listed);
    const on = apply(off, [rule('ALT_MISSING', null)]);
    expect(healthDiagnostics(on, raw, none, TODAY).map((d) => d.code)).toContain('ALT_MISSING');
    const asError = apply(base, [rule('SECTION_EMPTY', 'error')]);
    expect(healthDiagnostics(asError, raw, none, TODAY).find((d) => d.code === 'SECTION_EMPTY')?.severity).toBe('error');
  });

  it('turns off a Search & AI readiness check in the audit Project health, the export dialog and the AI read', () => {
    const base = fresh();
    const audit = auditForHealth(base);
    if (!audit.ok) throw new Error(audit.message);
    // A new starter has no public URL: one warning Project health leads with.
    const code = 'SEO_BASE_URL_MISSING';
    const before = audit.findings.filter((f) => f.code === code);
    expect(before.length).toBeGreaterThan(0);
    expect(before.every((f) => f.severity === 'warning')).toBe(true);
    const count = (level: 'off' | 'error' | 'info') => {
      const r = auditForHealth(apply(base, [rule(code, level)]));
      if (!r.ok) throw new Error(r.message);
      return r.findings.filter((f) => f.code === code);
    };
    expect(count('off')).toEqual([]);
    expect(count('error').map((f) => f.severity)).toEqual(before.map(() => 'error'));
    expect(count('info').map((f) => f.severity)).toEqual(before.map(() => 'info'));
    // audit_seo leaves it out too.
    const aiBefore = JSON.stringify(seoReport(base, 1, {}, 60_000));
    const aiAfter = JSON.stringify(seoReport(apply(base, [rule(code, 'off')]), 1, {}, 60_000));
    expect(aiBefore).toContain(code);
    expect(aiAfter).not.toContain(code);
  });

  it('leaves out the export dialog’s own notes for a check turned off', () => {
    const base = fresh();
    expect(websiteReadiness(base, TODAY).samples.length).toBeGreaterThan(0);
    expect(websiteReadiness(apply(base, [rule('SAMPLE_CONTACT', 'off')]), TODAY).samples).toEqual([]);
  });

  it('lists no sample contact details in an export’s result once their check is turned off', () => {
    const base = fresh();
    expect(unkeptSamples(base, []).map((g) => g.kind)).toEqual(['email', 'phone', 'address']);
    const values = unkeptSamples(base, []).map((g) => g.value);
    expect(values.length).toBeGreaterThan(1);
    // One kept on purpose is left out, the rest listed; with the check off, none is.
    expect(unkeptSamples(base, [values[0]]).map((g) => g.value)).toEqual(values.slice(1));
    expect(unkeptSamples(apply(base, [rule('SAMPLE_CONTACT', 'off')]), [])).toEqual([]);
    // Another check turned off leaves them listed.
    expect(unkeptSamples(apply(base, [rule('SECTION_EMPTY', 'off')]), []).map((g) => g.value)).toEqual(values);
  });

  it('shows the Performance measurement through the rules, and the AI none turned off', () => {
    const f = (code: string, severity: 'warning' | 'info') => ({ code, severity, message: code }) as never;
    const status = {
      stale: false,
      report: {
        findings: [f('PERF_CACHE_SHORT', 'warning')],
        pages: [{ route: '/', findings: [f('PERF_HERO_NOT_PRELOADED', 'warning'), f('PERF_HERO_NOT_PRELOADED', 'info')] }]
      }
    } as never;
    expect(performanceAsRuled(status, {})).toBe(status);
    const ruled = performanceAsRuled(status, { PERF_CACHE_SHORT: 'off', PERF_HERO_NOT_PRELOADED: 'error' })!;
    expect(ruled.report.findings).toEqual([]);
    expect(ruled.report.pages[0].findings.map((x) => x.severity)).toEqual(['error', 'error']);
    const forAi = performanceAsRuled(status, { PERF_CACHE_SHORT: 'off', PERF_HERO_NOT_PRELOADED: 'error' }, true)!;
    expect(forAi.report.findings).toEqual([]);
    expect(forAi.report.pages[0].findings.map((x) => x.severity)).toEqual(['warning', 'info']);
  });
});

describe('the rules in a project session', () => {
  it('saves to siteorigin.project.json, survives reopening, and undoes and redoes', async () => {
    const dir = temp('session');
    const s = await ProjectSession.create(dir, fresh());
    expect((await s.apply({ operations: [rule('ALT_MISSING', 'off')] }, { label: 'Turn off “Images with no description”' })).ok).toBe(true);
    const onDisk = () => JSON.parse(readFileSync(join(dir, 'siteorigin.project.json'), 'utf8')).healthRules;
    expect(onDisk()).toEqual({ ALT_MISSING: 'off' });
    await s.close();

    const again = await ProjectSession.open(dir, 'test');
    expect(again.state.manifest.healthRules).toEqual({ ALT_MISSING: 'off' });
    expect((await again.undo()).ok).toBe(true);
    expect(again.state.manifest.healthRules).toBeUndefined();
    expect(onDisk()).toBeUndefined();
    expect((await again.redo()).ok).toBe(true);
    expect(onDisk()).toEqual({ ALT_MISSING: 'off' });
    await again.close();
  });

  it('is never changed by the AI', async () => {
    const dir = temp('ai');
    const s = await ProjectSession.create(dir, fresh());
    const r = await s.apply({ operations: [rule('ALT_MISSING', 'off')] }, { label: 'AI', source: 'ai' });
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBe('SCOPE_MISMATCH');
    expect(s.state.manifest.healthRules).toBeUndefined();
    await s.close();
  });
});
