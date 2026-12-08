/**
 * The simulator's CI gate (#4575): a fixed batch of seeded runs that must, between them, reach every outcome class in
 * REQUIRED_OUTCOMES, so a green run means the hard failure paths (lock contention, an external conflict, a failed
 * write, a save that is not durable, a rejected undo) were exercised and not just never hit. The batch scales without a
 * code change through the environment:
 *
 *   SITEORIGIN_SIMULATOR_SEEDS  how many seeds to run (default 24; an endurance run sets thousands)
 *   SITEORIGIN_SIMULATOR_STEPS  steps per seed (default 400)
 *   SITEORIGIN_SIMULATOR_FROM   the first seed (default 1), to run a different slice of seeds
 *   SITEORIGIN_SIMULATOR_SEED   one seed alone, to replay a failure (the batch's coverage check is skipped)
 */
import { InvariantViolation, REQUIRED_OUTCOMES, simulate, type Outcome, type SimulationResult } from './run';

export const GATE_SEEDS = 24;
export const GATE_STEPS = 400;
export const GATE_FILE = 'tests/unit/edit-simulator-gate.test.ts';

export interface GateConfig {
  from: number;
  seeds: number;
  steps: number;
  /** Set when one seed is replayed alone. */
  only: boolean;
}

function whole(env: Record<string, string | undefined>, name: string, fallback: number, min: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const n = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(n) || n < min) throw new Error(`${name} must be a whole number of at least ${min}, not "${raw}".`);
  return n;
}

/** The largest seed the simulator's generator takes (tests/sim/random.ts: a 32-bit whole number). */
const MAX_SEED = 0xffffffff;

export function gateConfig(env: Record<string, string | undefined> = process.env): GateConfig {
  const config = readConfig(env);
  if (config.from + config.seeds - 1 > MAX_SEED) {
    throw new Error(`The seeds ${config.from}..${config.from + config.seeds - 1} run past the largest seed, ${MAX_SEED}.`);
  }
  return config;
}

function readConfig(env: Record<string, string | undefined>): GateConfig {
  const steps = whole(env, 'SITEORIGIN_SIMULATOR_STEPS', GATE_STEPS, 1);
  const one = env.SITEORIGIN_SIMULATOR_SEED?.trim();
  if (one) return { from: whole(env, 'SITEORIGIN_SIMULATOR_SEED', 1, 0), seeds: 1, steps, only: true };
  return {
    from: whole(env, 'SITEORIGIN_SIMULATOR_FROM', 1, 0),
    seeds: whole(env, 'SITEORIGIN_SIMULATOR_SEEDS', GATE_SEEDS, 1),
    steps,
    only: false
  };
}

/** The command that replays one seed's run exactly, as it is printed with a failure. */
export function reproCommand(seed: number, steps: number): string {
  return `SITEORIGIN_SIMULATOR_SEED=${seed} SITEORIGIN_SIMULATOR_STEPS=${steps} npx vitest run ${GATE_FILE}`;
}

export interface GateResult {
  runs: number;
  /** Per outcome class, how many times it happened across the batch. */
  totals: Partial<Record<Outcome, number>>;
  /** The required classes no run reached. */
  missing: Outcome[];
}

/** Run the batch. A broken invariant is rethrown with the failing seed and the command that replays it. */
export async function runGate(config: GateConfig, run: typeof simulate = simulate): Promise<GateResult> {
  const totals: Partial<Record<Outcome, number>> = {};
  for (let seed = config.from; seed < config.from + config.seeds; seed++) {
    let result: SimulationResult;
    try {
      result = await run(seed, config.steps);
    } catch (error) {
      const detail =
        error instanceof InvariantViolation ? error.message : error instanceof Error ? (error.stack ?? error.message) : String(error);
      throw new Error(
        `Simulator gate failed at seed ${seed} (${config.steps} steps).\nReplay it: ${reproCommand(seed, config.steps)}\n${detail}`,
        {
          cause: error
        }
      );
    }
    for (const [outcome, n] of Object.entries(result.counts) as Array<[Outcome, number]>) totals[outcome] = (totals[outcome] ?? 0) + n;
  }
  return { runs: config.seeds, totals, missing: REQUIRED_OUTCOMES.filter((o) => !totals[o]) };
}

/** How long a batch may take: the gate's ten minutes, and half a minute a seed beyond it, so an endurance run isn't cut off. */
export function gateTimeout(config: GateConfig): number {
  return Math.max(600_000, config.seeds * 30_000);
}
