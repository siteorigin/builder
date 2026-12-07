import { DurableObject } from 'cloudflare:workers';
import type { Env } from './config';

/**
 * What the Worker keeps about its traffic: how many requests ended in each outcome, per UTC day. One object holds
 * every count. An outcome is a fixed label (`exchange:ok`, `callback:replayed`); nothing from a request (no address,
 * provider response, code, state or token) is ever part of one, and OUTCOME_RE refuses anything that could carry it.
 */

export const OUTCOME_RE = /^(start|callback|exchange|request):[a-z_]{1,32}$/;

/** Days of counts kept. */
const KEEP_DAYS = 400;

export interface OutcomeCount {
  day: string;
  outcome: string;
  count: number;
}

export class OutcomeCounts extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS counts (day TEXT NOT NULL, outcome TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (day, outcome))'
    );
  }

  add(outcome: string): void {
    if (!OUTCOME_RE.test(outcome)) return;
    const day = new Date().toISOString().slice(0, 10);
    const sql = this.ctx.storage.sql;
    sql.exec(
      'INSERT INTO counts (day, outcome, count) VALUES (?, ?, 1) ON CONFLICT (day, outcome) DO UPDATE SET count = count + 1',
      day,
      outcome
    );
    sql.exec('DELETE FROM counts WHERE day < ?', new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10));
  }

  list(): OutcomeCount[] {
    return this.ctx.storage.sql
      .exec<{ day: string; outcome: string; count: number }>('SELECT day, outcome, count FROM counts ORDER BY day, outcome')
      .toArray();
  }
}

/** The one object that holds the counts. */
export const outcomeCounts = (env: Env) => env.OUTCOMES.get(env.OUTCOMES.idFromName('counts'));
