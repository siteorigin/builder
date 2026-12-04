import { describe, expect, it } from 'vitest';
import { testOpenAI } from '@agent/openai';
import { testAnthropic } from '@agent/anthropic';
import { classifyHttpError } from '@agent/types';

/** The error the Anthropic SDK throws for an account with no prepaid credit (#3388). */
const body = { type: 'error', error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' }, request_id: 'req_1' };
const anthropic = Object.assign(new Error(`400 ${JSON.stringify(body)}`), { status: 400, error: body });

describe('an account with no credit', () => {
  it('reads Anthropic’s refusal in plain words', () => {
    const r = classifyHttpError(anthropic);
    expect(r).toMatchObject({ code: 'invalid_request', billing: true });
    expect(r.message).toMatch(/no remaining credit/);
    expect(r.message).not.toMatch(/\{|API key/);
  });

  it('reads it the same inside a stream, which carries no status', () => {
    expect(classifyHttpError(Object.assign(new Error(JSON.stringify(body)), { error: body }))).toMatchObject({ billing: true });
  });

  it('reads OpenAI’s refusal by its code, whatever the status', () => {
    for (const status of [429, 400, 403]) expect(classifyHttpError({ status, message: 'x', code: 'insufficient_quota' })).toMatchObject({ billing: true });
    expect(classifyHttpError({ status: 402, message: 'Payment required' })).toMatchObject({ billing: true });
  });

  it('knows an exhausted balance and a spending limit by their codes or words', () => {
    expect(classifyHttpError({ status: 429, message: 'x', code: 'credit_balance_exhausted' })).toMatchObject({ billing: true });
    expect(classifyHttpError({ status: 429, message: 'x', code: 'project_spend_limit_exceeded' })).toMatchObject({ billing: true });
    expect(classifyHttpError({ status: 429, message: '429 {"error":{"details":{"error_code":"enforced_spend_limit_reached"}}}' })).toMatchObject({ billing: true });
    expect(classifyHttpError({ status: 400, message: 'You have reached your specified API usage limits.' })).toMatchObject({ billing: true });
  });

  it('leaves other refusals alone', () => {
    expect(classifyHttpError({ status: 401, message: 'bad key' })).toMatchObject({ code: 'auth' });
    expect(classifyHttpError({ status: 401, message: 'bad key' })).not.toHaveProperty('billing');
    expect(classifyHttpError({ status: 429, message: 'slow down', code: 'rate_limit_exceeded' })).toMatchObject({ code: 'rate_limit' });
    expect(classifyHttpError({ status: 429, message: 'slow down' })).not.toHaveProperty('billing');
    expect(classifyHttpError({ status: 400, message: 'bad request' })).not.toHaveProperty('billing');
  });
});

describe('what a connection test claims', () => {
  const answer = (status: number, data: unknown) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const replies = (...list: Response[]) => ({ fetch: (async () => list.shift()!) as typeof globalThis.fetch });

  it('says a looked-up model was only looked up', async () => {
    expect(await testAnthropic('sk-ant-test', 'claude-sonnet-5-5', replies(answer(200, { id: 'claude-sonnet-5-5' })))).toMatchObject({ ok: true, checked: 'model' });
    expect(await testOpenAI('sk-test', 'gpt-6.2-sol', replies(answer(200, { id: 'gpt-6.2-sol' })))).toMatchObject({ ok: true, checked: 'model' });
  });

  it('says so when the model answered', async () => {
    const r = await testOpenAI('sk-proj-test', 'gpt-6.2-sol', replies(answer(403, { error: { message: 'no' } }), answer(200, { id: 'r', status: 'completed', output: [] })));
    expect(r).toMatchObject({ ok: true, checked: 'chat' });
  });

  it('reads the quota a failed test request names only in its type', async () => {
    const r = await testOpenAI('sk-proj-test', 'gpt-6.2-sol', replies(answer(403, { error: { message: 'no' } }), answer(200, { id: 'r', status: 'failed', output: [], error: { code: null, type: 'insufficient_quota', message: 'x' } })));
    expect(r).toMatchObject({ ok: false, billing: true });
  });

  it('reports no credit from a test request that failed inside a 200', async () => {
    const r = await testOpenAI('sk-proj-test', 'gpt-6.2-sol', replies(answer(403, { error: { message: 'no' } }), answer(200, { id: 'r', status: 'failed', output: [], error: { code: 'insufficient_quota', message: 'You exceeded your current quota' } })));
    expect(r).toMatchObject({ ok: false, billing: true, message: expect.stringMatching(/no remaining credit/) });
  });
});
