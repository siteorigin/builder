/**
 * A Shopify Storefront API, offline, for the tests of what the editor and the website build on the Storefront client
 * (#3218): each request is answered by its operation's name, and checked against Shopify's 2026-10 schema (its document,
 * and its variables against the types the document declares), as tests/unit/shopify-client.test.ts checks the client's.
 */
import { buildSchema, getVariableValues, Kind, parse, validate, type OperationDefinitionNode } from 'graphql';
import { operationName } from '@shared/shopify/operations';
import STOREFRONT_SCHEMA from './fixtures/shopify/storefront-2026-10.graphql?raw';

/** Shopify's schema, taken as valid (see shopify-client.test.ts): what is checked is the requests against it. */
const schema = buildSchema(STOREFRONT_SCHEMA, { assumeValid: true });

/** What Shopify would refuse in a request. */
export function requestProblems(query: string, variables: Record<string, unknown>): string[] {
  let doc;
  try {
    doc = parse(query);
  } catch (e) {
    return [(e as Error).message];
  }
  const errors = validate(schema, doc).map((e) => e.message);
  if (errors.length) return errors;
  const op = doc.definitions.find((d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION)!;
  return getVariableValues(schema, op.variableDefinitions ?? [], variables).errors?.map((e) => e.message) ?? [];
}

export interface ShopifySent {
  url: string;
  op: string;
  headers: Record<string, string>;
  variables: Record<string, unknown>;
}

/** How one operation is answered: a body (sent as JSON with 200), a Response, an Error thrown, or a function of the request. */
export type ShopifyAnswer =
  unknown | Response | Error | ((sent: ShopifySent, signal: AbortSignal | undefined) => Response | Promise<Response>);

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

/**
 * A fetch that answers each operation from `answers` by its name (`*` for any other), keeps what it was sent, and notes
 * in `problems` a request Shopify would refuse or one with no answer.
 */
export function shopifyFetch(answers: Record<string, ShopifyAnswer>) {
  const sent: ShopifySent[] = [];
  const problems: string[] = [];
  const fetch = (async (url: string | URL | Request, init: RequestInit = {}) => {
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>));
    const body = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
    const op = operationName(body.query);
    const one: ShopifySent = { url: String(url), op, headers, variables: body.variables };
    sent.push(one);
    for (const p of requestProblems(body.query, body.variables ?? {})) problems.push(`${op}: ${p}`);
    const answer = Object.hasOwn(answers, op) ? answers[op] : answers['*'];
    if (answer === undefined) {
      problems.push(`${op} has no answer`);
      return json({ errors: [{ message: 'no answer' }] }, 500);
    }
    if (answer instanceof Error) throw answer;
    if (answer instanceof Response) return answer.clone();
    if (typeof answer === 'function')
      return (answer as (s: ShopifySent, signal: AbortSignal | undefined) => Response | Promise<Response>)(one, init.signal ?? undefined);
    return json(answer);
  }) as typeof globalThis.fetch;
  return { fetch, sent, problems, ops: () => sent.map((s) => s.op) };
}

/** A request that waits until its signal ends it. */
export const hang = (_sent: ShopifySent, signal: AbortSignal | undefined) =>
  new Promise<Response>((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
