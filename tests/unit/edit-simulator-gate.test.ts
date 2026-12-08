/**
 * The simulator gate (#4575): a fast fixed batch of seeded runs (24 seeds of 400 steps) that fails unless between them
 * they reached every required outcome class, so a pass cannot come from runs that never hit a lock contention, an
 * external conflict, a write failure, a save that is not durable or a rejected undo. SITEORIGIN_SIMULATOR_SEEDS scales
 * the batch for an endurance run (`SITEORIGIN_SIMULATOR_SEEDS=2000 npx vitest run tests/unit/edit-simulator-gate.test.ts`);
 * a failure prints its seed and the command that replays it.
 */
import { describe, expect, it } from 'vitest';
import { GATE_SEEDS, GATE_STEPS, gateConfig, gateTimeout, GATE_FILE, reproCommand, runGate } from '../sim/gate';
import { InvariantViolation, REQUIRED_OUTCOMES, type SimulationResult } from '../sim/run';

const fake = (counts: SimulationResult['counts']): SimulationResult => ({ seed: 0, steps: 0, digest: '', trace: [], counts });
const everything = Object.fromEntries(REQUIRED_OUTCOMES.map((o) => [o, 1]));

describe('the gate configuration', () => {
  it('defaults to 24 seeds of 400 steps, and scales or narrows through the environment', () => {
    expect(gateConfig({})).toEqual({ from: 1, seeds: GATE_SEEDS, steps: GATE_STEPS, only: false });
    expect(gateConfig({ SITEORIGIN_SIMULATOR_SEEDS: '500', SITEORIGIN_SIMULATOR_FROM: '1000', SITEORIGIN_SIMULATOR_STEPS: '50' })).toEqual({
      from: 1000,
      seeds: 500,
      steps: 50,
      only: false
    });
    expect(gateConfig({ SITEORIGIN_SIMULATOR_SEED: '17', SITEORIGIN_SIMULATOR_SEEDS: '500' })).toEqual({
      from: 17,
      seeds: 1,
      steps: GATE_STEPS,
      only: true
    });
    expect(() => gateConfig({ SITEORIGIN_SIMULATOR_SEEDS: 'many' })).toThrow(/SITEORIGIN_SIMULATOR_SEEDS must be a whole number/);
    expect(() => gateConfig({ SITEORIGIN_SIMULATOR_SEEDS: '0' })).toThrow(/at least 1/);
    expect(() => gateConfig({ SITEORIGIN_SIMULATOR_SEEDS: '0.99999999999999999' })).toThrow(/whole number/);
    expect(() => gateConfig({ SITEORIGIN_SIMULATOR_FROM: '4294967295', SITEORIGIN_SIMULATOR_SEEDS: '2' })).toThrow(/past the largest seed/);
    expect(() => gateConfig({ SITEORIGIN_SIMULATOR_SEED: '4294967296' })).toThrow(/past the largest seed/);
    expect(gateTimeout(gateConfig({}))).toBe(600_000);
    expect(gateTimeout(gateConfig({ SITEORIGIN_SIMULATOR_SEEDS: '2000' }))).toBe(120_000_000);
  });
});

describe('the gate runner', () => {
  it('totals the outcomes across seeds and names the required classes none reached', async () => {
    const seen: number[] = [];
    const result = await runGate({ from: 5, seeds: 3, steps: 9, only: false }, async (seed) => {
      seen.push(seed);
      return fake({ applied: 2, ...(seed === 6 ? { conflict: 1 } : {}) });
    });
    expect(seen).toEqual([5, 6, 7]);
    expect(result.totals).toEqual({ applied: 6, conflict: 1 });
    expect(result.missing).toEqual(['lock-contended', 'write-failed', 'not-durable', 'undo-applied', 'undo-rejected']);
    expect((await runGate({ from: 1, seeds: 1, steps: 1, only: false }, async () => fake(everything))).missing).toEqual([]);
  });

  it('fails with the seed and the command that replays it when an invariant breaks', async () => {
    const broken = runGate({ from: 1, seeds: 5, steps: 400, only: false }, async (seed, steps) => {
      if (seed === 3) throw new InvariantViolation(seed, 12, 'a document was lost', ['t']);
      return fake({});
    });
    await expect(broken).rejects.toThrow(/failed at seed 3 \(400 steps\)/);
    await expect(broken).rejects.toThrow(reproCommand(3, 400));
    await expect(broken).rejects.toThrow(/step 12: a document was lost/);
    expect(reproCommand(3, 400)).toBe(`SITEORIGIN_SIMULATOR_SEED=3 SITEORIGIN_SIMULATOR_STEPS=400 npx vitest run ${GATE_FILE}`);
  });
});

describe('the simulator gate', () => {
  const config = gateConfig();
  it('keeps every invariant over the gate seeds and reaches every required outcome class', { timeout: gateTimeout(config) }, async () => {
    const result = await runGate(config);
    if (!config.only) {
      const counts = REQUIRED_OUTCOMES.map((o) => `${o} ${result.totals[o] ?? 0}`).join(', ');
      expect(
        result.missing,
        `No seed of ${config.from}..${config.from + config.seeds - 1} (${config.steps} steps) reached: ${result.missing.join(', ')}. Reached: ${counts}`
      ).toEqual([]);
    }
  });
});
