import { describe, expect, it } from 'vitest';
import { testOpenAI } from '@agent/openai';
import { testAnthropic } from '@agent/anthropic';
import { classifyHttpError } from '@agent/types';

/** The error the Anthropic SDK throws for an account with no prepaid credit (#3388). */
const body = {
  type: 'error',
  error: {
    type: 'invalid_request_error',
    message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.'
  },
  request_id: 'req_1'
};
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
    for (const status of [429, 400, 403])
      expect(classifyHttpError({ status, message: 'x', code: 'insufficient_quota' })).toMatchObject({ billing: true });
    expect(classifyHttpError({ status: 402, message: 'Payment required' })).toMatchObject({ billing: true });
  });

  it('knows an exhausted balance and a spending limit by their codes or words', () => {
    expect(classifyHttpError({ status: 429, message: 'x', code: 'credit_balance_exhausted' })).toMatchObject({ billing: true });
    expect(classifyHttpError({ status: 429, message: 'x', code: 'project_spend_limit_exceeded' })).toMatchObject({ billing: true });
    expect(
      classifyHttpError({ status: 429, message: '429 {"error":{"details":{"error_code":"enforced_spend_limit_reached"}}}' })
    ).toMatchObject({ billing: true });
    expect(classifyHttpError({ status: 400, message: 'You have reached your specified API usage limits.' })).toMatchObject({
      billing: true
    });
  });

  it('leaves other refusals alone', () => {
    expect(classifyHttpError({ status: 401, message: 'bad key' })).toMatchObject({ code: 'auth' });
    expect(classifyHttpError({ status: 401, message: 'bad key' })).not.toHaveProperty('billing');
    expect(classifyHttpError({ status: 429, message: 'slow down', code: 'rate_limit_exceeded' })).toMatchObject({ code: 'rate_limit' });
    expect(classifyHttpError({ status: 429, message: 'slow down' })).not.toHaveProperty('billing');
    expect(classifyHttpError({ status: 400, message: 'bad request' })).not.toHaveProperty('billing');
  });
});

describe('what a connection test claims (#3387)', () => {
  const answer = (status: number, data: unknown) =>
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  /** Answers each request in turn, keeping what was asked, so a test can show the check sent one message and no more. */
  const replies = (...list: Response[]) => {
    const asked: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetch = (async (input: Parameters<typeof globalThis.fetch>[0], init?: RequestInit) => {
      asked.push({ url: String(input instanceof Request ? input.url : input), body: JSON.parse(String(init?.body ?? '{}')) });
      return list.shift()!;
    }) as typeof globalThis.fetch;
    return { fetch, asked };
  };
  const anthropicReply = answer(200, {
    id: 'msg_1',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    content: [{ type: 'text', text: 'OK' }],
    stop_reason: 'max_tokens',
    stop_sequence: null,
    usage: { input_tokens: 5, output_tokens: 1 }
  });

  it('passes only once the model has answered one short message, which an account with no credit is refused', async () => {
    const anthropic = replies(anthropicReply);
    expect(await testAnthropic('sk-ant-test', 'claude-sonnet-5-5', anthropic)).toMatchObject({
      ok: true,
      message: expect.stringMatching(/replied/)
    });
    expect(anthropic.asked).toHaveLength(1);
    expect(anthropic.asked[0].url).toMatch(/\/v1\/messages$/);
    expect(anthropic.asked[0].body).toMatchObject({ model: 'claude-sonnet-5-5', max_tokens: 1 });
    const openai = replies(answer(200, { id: 'r', status: 'incomplete', output: [] }));
    expect(await testOpenAI('sk-test', 'gpt-6.2-sol', openai)).toMatchObject({ ok: true, message: expect.stringMatching(/replied/) });
    expect(openai.asked).toHaveLength(1);
    expect(openai.asked[0].url).toMatch(/\/responses$/);
  });

  it('sends an account with no credit to billing', async () => {
    const r = await testAnthropic('sk-ant-test', 'claude-sonnet-5-5', replies(answer(400, body)));
    expect(r).toMatchObject({ ok: false, billing: true });
  });

  it('reads the quota a failed test request names only in its type', async () => {
    const r = await testOpenAI(
      'sk-proj-test',
      'gpt-6.2-sol',
      replies(answer(200, { id: 'r', status: 'failed', output: [], error: { code: null, type: 'insufficient_quota', message: 'x' } }))
    );
    expect(r).toMatchObject({ ok: false, billing: true });
  });

  it('reports no credit from a test request that failed inside a 200', async () => {
    const r = await testOpenAI(
      'sk-proj-test',
      'gpt-6.2-sol',
      replies(
        answer(200, {
          id: 'r',
          status: 'failed',
          output: [],
          error: { code: 'insufficient_quota', message: 'You exceeded your current quota' }
        })
      )
    );
    expect(r).toMatchObject({ ok: false, billing: true, message: expect.stringMatching(/no remaining credit/) });
  });

  it('names the cause a person can act on: a refused key, a key without access, a missing model, a busy or unreachable provider', async () => {
    const error = (type: string, message: string) => ({ type: 'error', error: { type, message } });
    expect(
      await testAnthropic('sk-ant-test', 'claude-sonnet-5-5', replies(answer(401, error('authentication_error', 'invalid x-api-key'))))
    ).toMatchObject({ ok: false, reason: 'key' });
    expect(
      await testAnthropic('sk-ant-test', 'claude-sonnet-5-5', replies(answer(403, error('permission_error', 'not allowed'))))
    ).toMatchObject({ ok: false, reason: 'access' });
    expect(
      await testAnthropic('sk-ant-test', 'claude-nope', replies(answer(404, error('not_found_error', 'model: claude-nope'))))
    ).toMatchObject({ ok: false, reason: 'model', message: expect.stringMatching(/claude-nope isn’t available/) });
    expect(
      await testAnthropic('sk-ant-test', 'claude-sonnet-5-5', replies(answer(529, error('overloaded_error', 'Overloaded'))))
    ).toMatchObject({ ok: false, reason: 'busy' });
    const offline = {
      fetch: (async () =>
        Promise.reject(
          new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND api.anthropic.com') })
        )) as typeof globalThis.fetch
    };
    expect(await testAnthropic('sk-ant-test', 'claude-sonnet-5-5', offline)).toMatchObject({ ok: false, reason: 'offline' });
  });
});
