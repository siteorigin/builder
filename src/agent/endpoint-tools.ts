/**
 * The site's own API endpoints, for the assistant (#1974): its `+server.ts` and `+server.js` files under
 * src/routes/api/, listed, read, made and changed, the names of the environment variables they read declared, and test
 * requests sent to them in the preview, with Developer mode on and never for a live-session guest. Every save and
 * every test request is the author's to allow, in the app's words: a save names the outside addresses the code writes
 * and the variables it reads, since endpoint code runs on this computer with its .env values whenever a request reaches
 * it; a test request may reach the services an endpoint calls. A variable's value is never read, and no answer's text
 * reaches the model: the main process checks it against what the model expects and says only what it found. The files a
 * run writes are its History step's, with its documents (main/project/run-files.ts).
 */
import { z } from "zod";
import { TYPED_YES } from "@shared/api";
import {
  ENDPOINT_METHODS,
  endpointLanguage,
  endpointOrigins,
  endpointStarter,
  MAX_ENDPOINT_BYTES,
  newEndpointProblem,
  newEndpointRoute,
  type EndpointFile,
  type EndpointLanguage,
  type EndpointMethod,
} from "@shared/endpoints";
import { envNameProblem, type EndpointEnvironment } from "@shared/endpoint-env";
import { runsOnNode } from "@shared/deploy-target";
import type { EndpointReads } from "@shared/endpoint-reads";
import type { ToolHost, ToolOutcome } from "./tools";
import { toolError } from "./result";

/** A JSON value's kind, as a test request's expectations name it. */
export const JSON_KINDS = [
  "string",
  "number",
  "boolean",
  "object",
  "array",
  "null",
] as const;
export type JsonKind = (typeof JSON_KINDS)[number];

/** A test request as the assistant sends it: never headers of its own, a body in one of three plain kinds. */
export interface EndpointTestRequest {
  method: EndpointMethod;
  path: string;
  contentType?: "json" | "form" | "text";
  body?: string;
  expect?: {
    status?: number;
    json?: Array<{ path: string; type: JsonKind }>;
    includes?: string[];
  };
}

/** One expectation of a test request, and whether the answer met it. */
export interface EndpointTestCheck {
  check: string;
  passed: boolean;
  found?: string;
}

/** What kind of answer came back, from a fixed list: never the endpoint's own words for it. */
export type EndpointMediaType =
  | "json"
  | "html"
  | "text"
  | "xml"
  | "form"
  | "event-stream"
  | "binary"
  | "other";

/**
 * What a test request's answer says, as the model may have it: never its text, headers, status words or a JSON key's
 * name, which the endpoint's code (or a service it called) chose and could hold a secret or someone's details. `root`
 * and `size`: a JSON answer's kind, and how many keys or items it has. `retry`: the preview is starting, and the same
 * request can be sent again shortly.
 */
export type EndpointTestResult =
  | {
      ok: true;
      status: number;
      ms: number;
      contentType: EndpointMediaType | null;
      bytes: number;
      truncated: boolean;
      json: boolean;
      root?: JsonKind;
      size?: number;
      checks: EndpointTestCheck[];
    }
  | { ok: false; message: string; retry?: boolean };

/** Whether an endpoint's text parses, and where it does not; one that does, with the variables its code reads. */
export type EndpointSyntax =
  | { ok: true; reads: EndpointReads }
  | { ok: false; message: string; line?: number; column?: number };

export type EndpointWriteResult =
  | { ok: true; endpoint: EndpointFile; hash: string }
  | { ok: false; message: string; conflict?: boolean };

/** The main process's side of the endpoint tools, for the project the run started in, ended with the run. */
export interface EndpointToolHost {
  /** The site's API endpoints under src/routes/api/, and its variables (names and whether each has a local value). */
  list(): Promise<
    | { ok: true; endpoints: EndpointFile[]; environment: EndpointEnvironment }
    | { ok: false; message: string }
  >;
  /** One endpoint's text, with the hash a save of it names. */
  read(
    file: string,
  ): Promise<
    { ok: true; text: string; hash: string } | { ok: false; message: string }
  >;
  /** Whether `text` parses as a JavaScript or TypeScript module, running nothing. */
  check(language: EndpointLanguage, text: string): EndpointSyntax;
  /** Make a new endpoint at `route` holding `text`, in the run's History step. */
  create(
    route: string,
    language: EndpointLanguage,
    text: string,
  ): Promise<EndpointWriteResult>;
  /** Replace an endpoint's text while it still holds the text whose hash is `expectedHash`, in the run's History step. */
  save(
    file: string,
    text: string,
    expectedHash: string,
  ): Promise<EndpointWriteResult>;
  /**
   * Delete an endpoint while it still holds the text whose hash is `expectedHash`, in the run's History step (Undo puts
   * it back); the folders under src/routes/api it leaves empty go with it.
   */
  remove(
    file: string,
    expectedHash: string,
  ): Promise<
    | { ok: true; file: string; route: string }
    | { ok: false; message: string; conflict?: boolean }
  >;
  /** Declare these variables' names (never a value), in the run's History step; the preview then starts again. */
  declare(
    names: string[],
  ): Promise<
    | { ok: true; declared: string[]; environment: EndpointEnvironment }
    | { ok: false; message: string }
  >;
  /** Send one test request to the preview, checked in the main process against what it expects. */
  test(request: EndpointTestRequest): Promise<EndpointTestResult>;
  /** What the run has done to the site's endpoints and variables, as its card lists it. */
  changes(): string[];
}

const file = z
  .string()
  .min(1)
  .max(400)
  .describe(
    "Its path, as list_endpoints gives it: src/routes/api/…/+server.ts or .js.",
  );
const SOURCE_NOTE =
  'Read each variable by a named import of its own name, as `import { CRM_KEY } from "$app/env/private"`, then CRM_KEY (there is no env object there); declare their names first with declare_endpoint_variables; never write a secret into the code.';

export const LIST_ENDPOINTS_ARGS = z.object({}).strict();
export const READ_ENDPOINT_ARGS = z
  .object({
    file,
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "Where to go on reading a long file: the nextOffset a read gave.",
      ),
  })
  .strict();
export const CREATE_ENDPOINT_ARGS = z
  .object({
    route: z
      .string()
      .min(1)
      .max(200)
      .describe(
        "Its address under /api/, as /api/solar-lead: lower-case letters, numbers, hyphens and underscores.",
      ),
    language: z
      .enum(["ts", "js"])
      .describe("ts for +server.ts, js for +server.js."),
    text: z
      .string()
      .min(1)
      .max(MAX_ENDPOINT_BYTES)
      .optional()
      .describe(
        `The whole file. Leave out for a starter GET and POST. ${SOURCE_NOTE}`,
      ),
  })
  .strict();
export const UPDATE_ENDPOINT_ARGS = z
  .object({
    file,
    expectedHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/, "the hash read_endpoint returned")
      .describe(
        "The hash read_endpoint returned. Changed since: read it again.",
      ),
    edits: z
      .array(
        z.object({ find: z.string().min(1), replace: z.string() }).strict(),
      )
      .min(1)
      .max(40)
      .optional()
      .describe(
        "Exact text replacements, in order; each find must match exactly once.",
      ),
    text: z
      .string()
      .min(1)
      .max(MAX_ENDPOINT_BYTES)
      .optional()
      .describe(`The whole new file, instead of edits. ${SOURCE_NOTE}`),
  })
  .strict();
export const DELETE_ENDPOINT_ARGS = z
  .object({
    file,
    expectedHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/, "the hash read_endpoint returned")
      .describe(
        "The hash read_endpoint returned. Changed since: read it again.",
      ),
  })
  .strict();
export const DECLARE_ENDPOINT_VARIABLES_ARGS = z
  .object({
    names: z
      .array(z.string().min(1).max(128))
      .min(1)
      .max(10)
      .describe(
        "Variable names, as CRM_API_KEY: private ones, never PUBLIC_ or VITE_.",
      ),
  })
  .strict();
export const TEST_ENDPOINT_ARGS = z
  .object({
    method: z.enum(ENDPOINT_METHODS),
    path: z
      .string()
      .min(1)
      .max(2000)
      .describe(
        "The address with any query, under /api/: /api/search?q=chairs.",
      ),
    contentType: z
      .enum(["json", "form", "text"])
      .optional()
      .describe("What body is: JSON, form fields (a=1&b=2) or plain text."),
    body: z
      .string()
      .max(64 * 1024)
      .optional()
      .describe("Never for GET or HEAD."),
    expect: z
      .object({
        status: z.number().int().min(100).max(599).optional(),
        json: z
          .array(
            z
              .object({
                path: z
                  .string()
                  .min(1)
                  .max(200)
                  .describe(
                    'A key, or a path such as "lead.id" or "items[0].name".',
                  ),
                type: z.enum(JSON_KINDS),
              })
              .strict(),
          )
          .max(20)
          .optional()
          .describe("Keys the JSON answer should have, each of a kind."),
        includes: z
          .array(z.string().min(1).max(200))
          .max(10)
          .optional()
          .describe("Text the answer should contain."),
      })
      .strict()
      .optional()
      .describe(
        "What a right answer is: checked for you, since the answer itself is never shown.",
      ),
  })
  .strict();

const NODE_NOTE =
  "An endpoint answers on a site with a server: Publish to web publishes a site whose endpoints need one to Vercel, Netlify or Cloudflare with a server by itself, and exporting it as a Node.js server needs Site with server (Site settings, Deployment); a Static site prerenders it once, or the export stops.";

export const LIST_ENDPOINTS_DESCRIPTION = `List the site's own API endpoints (its +server.ts and +server.js files under src/routes/api/, by route, with the request methods each appears to handle), how the site is deployed, and its environment variables: each name, and whether it has a local value on this computer (never the value). ${NODE_NOTE}`;
export const LIST_ENDPOINTS_BRIEF =
  "The API endpoints under /api/, the deployment, and the variables (names, and whether each has a local value).";
export const READ_ENDPOINT_DESCRIPTION =
  "Read one API endpoint's code, with the hash update_endpoint names. A long file comes a part at a time: read on from nextOffset.";
export const READ_ENDPOINT_BRIEF =
  "Read an endpoint's code and its hash; long files a part at a time from nextOffset.";
const SAVE_NOTE =
  "The author is asked to allow each save first, in the app's words: it names the outside addresses the code writes and the variables it reads. When they keep it as it is, nothing is saved; do not ask again unless they say so.";
export const CREATE_ENDPOINT_DESCRIPTION = `Make a new API endpoint at an address under /api/ (src/routes/api/<route>/+server.ts or .js), with its whole code, or a starter GET and POST. ${SOURCE_NOTE} ${SAVE_NOTE} It is part of this request's change: Undo takes it back. ${NODE_NOTE}`;
export const CREATE_ENDPOINT_BRIEF = `A new endpoint under /api/ with its whole code (or a starter). ${SOURCE_NOTE} The author allows each save.`;
export const UPDATE_ENDPOINT_DESCRIPTION = `Change an API endpoint's code: exact edits, or its whole new text, from the hash read_endpoint returned (changed since: read it again). ${SAVE_NOTE} It is part of this request's change: Undo takes it back.`;
export const UPDATE_ENDPOINT_BRIEF =
  "Change an endpoint: edits (each find once) or its whole text, from read_endpoint's hash. The author allows each save.";
export const DELETE_ENDPOINT_DESCRIPTION =
  "Delete an API endpoint the author asked to remove (an obsolete or mistyped one), from the hash read_endpoint returned (changed since: read it again). The author is asked first, shown its route, its file and its code; when they keep it, nothing is deleted: do not ask again unless they say so. Folders under src/routes/api it leaves empty go with it. It is part of this request's change: Undo puts it back.";
export const DELETE_ENDPOINT_BRIEF =
  "Delete an endpoint the author asked to remove, from read_endpoint's hash. The author allows it first.";
export const DECLARE_ENDPOINT_VARIABLES_DESCRIPTION =
  "Declare the names of environment variables the endpoints read from $app/env/private (private: never sent to the browser). It never sets or reads a value: a value is the author's to type in Site settings > Deployment and API endpoints > API endpoints, on this computer, and the host's to set where the site runs. Tell the author which names still need a local value there. The preview starts again to read them.";
export const DECLARE_ENDPOINT_VARIABLES_BRIEF =
  "Declare variable names the endpoints read (never values; the author types those in Site settings > Deployment and API endpoints > API endpoints).";
export const TEST_ENDPOINT_DESCRIPTION =
  "Send one test request to an API endpoint in the site's preview on this computer, after the author allows that exact request: it runs with this computer's variable values and can reach the services the endpoint calls (a real email or record). The answer's text is never shown to you: you get its status, time, size and kind, a JSON answer's kind and how many keys or items it has, and whether it met expect (its status, JSON keys of each kind, text it contains). Allowed once is one request: send another only when a change needs checking.";
export const TEST_ENDPOINT_BRIEF =
  "One test request to an /api/ endpoint in the preview, once the author allows it; you get status and whether expect held, never the text.";

/** The most of an endpoint one read gives, in characters: the rest of a result's room is its envelope. */
export const ENDPOINT_READ_CHARS = 16000;

const cannot = () =>
  toolError(
    "SCOPE_MISMATCH",
    "The site's API endpoints cannot be reached from this request: they need Developer mode, and are never a live-session guest's. Tell the author.",
    { recoverable: false },
  );

/** Whether `text` calls fetch with an address it does not spell out (a variable, a value built at run time). */
export const fetchesElsewhere = (text: string) =>
  /\bfetch\s*\(\s*(?!['"`](?:https?:\/\/|\/))/.test(text);

const lines = (text: string) =>
  text === "" ? 0 : text.split("\n").length - (text.endsWith("\n") ? 1 : 0);

/** How many lines `after` adds and removes against `before`, by a plain line comparison (common start and end kept). */
function lineChange(
  before: string,
  after: string,
): { added: number; removed: number } {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  return { added: b.length - start - end, removed: a.length - start - end };
}

const ALLOW_SAVE = "Save it";
const KEEP = "Don’t save";
const ALLOW_DELETE = "Delete it";
const KEEP_ENDPOINT = "Keep it";
const ALLOW_TEST = "Send it";
const SKIP_TEST = "Don’t send";

/**
 * The most of a change or request the author can be shown whole under one question, in characters: what is allowed is
 * always shown whole, so one larger is never asked about (it is sent as smaller changes).
 */
export const MAX_REVIEW_CHARS = 60_000;

const whole = (lines: string[]) => lines.join("\n");
const TOO_LARGE = (what: string) =>
  toolError(
    "INVALID_ARGUMENT",
    `${what} is too large for the author to read whole before allowing it (over ${MAX_REVIEW_CHARS.toLocaleString("en")} characters). Nothing was ${what.startsWith("This test") ? "sent" : "saved"}: send it as smaller changes.`,
  );

/**
 * What the author is shown of a save, under its question: a new endpoint's code, or the lines a change takes out
 * (`- `) and puts in (`+ `), with three lines either side.
 */
export function saveDetail(before: string | null, after: string): string {
  if (before === null) return whole(after.replace(/\n$/, "").split("\n"));
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  )
    end++;
  const from = Math.max(0, start - 3);
  const lines = [
    ...(from > 0 ? [`… line ${from + 1}`] : []),
    ...a.slice(from, start).map((l) => `  ${l}`),
    ...a.slice(start, a.length - end).map((l) => `- ${l}`),
    ...b.slice(start, b.length - end).map((l) => `+ ${l}`),
    ...b
      .slice(b.length - end, Math.min(b.length, b.length - end + 3))
      .map((l) => `  ${l}`),
  ];
  return whole(lines);
}

/** What the author is shown of a test request, under its question: the request as it will be sent. */
export function testDetail(req: EndpointTestRequest): string {
  return whole([
    `${req.method} ${req.path}`,
    ...(req.body
      ? [
          `Content-Type: ${CONTENT_TYPE_NAMES[req.contentType ?? "json"]}`,
          "",
          ...req.body.split("\n"),
        ]
      : []),
  ]);
}
const CONTENT_TYPE_NAMES = {
  json: "application/json",
  form: "application/x-www-form-urlencoded",
  text: "text/plain; charset=utf-8",
} as const;

/** The app's question before an endpoint is saved: what it is, where it sends requests, what it reads. */
export function saveQuestion(
  path: string,
  route: string,
  before: string | null,
  after: string,
  { names, unnamed }: EndpointReads,
): string {
  const change =
    before === null
      ? `new endpoint ${path} (${route}, ${lines(after)} lines)`
      : (() => {
          const { added, removed } = lineChange(before, after);
          return `change to ${path} (${route}: ${added} line${added === 1 ? "" : "s"} in, ${removed} out)`;
        })();
  const had = new Set(before === null ? [] : endpointOrigins(before));
  const origins = endpointOrigins(after);
  const fresh = origins.filter((o) => !had.has(o));
  const sends = origins.length
    ? `It names ${origins.map((o) => (fresh.includes(o) ? `${o} (new)` : o)).join(", ")}.`
    : "It names no outside address.";
  const elsewhere = fetchesElsewhere(after)
    ? " It also calls fetch with an address this file does not spell out (one from a variable, say)."
    : "";
  const reads = names.length
    ? ` It reads ${names.join(", ")} from this computer's variables.`
    : "";
  const others = unnamed
    ? ` It may ${names.length ? "also " : ""}read variables on this computer that its code does not name.`
    : "";
  return `Save the AI's ${change}? ${sends}${elsewhere}${reads}${others} Endpoint code runs on this computer, with its variable values, whenever a request reaches it: read the code below before you allow it.`;
}

/** The app's question before an endpoint is deleted: its route and its file, and what deleting it does. */
export function deleteQuestion(path: string, route: string): string {
  return `Delete the endpoint ${route} (${path}), as the AI asks? It stops answering in the preview and is left out of the next export; folders under src/routes/api it leaves empty are deleted with it. Undo puts it back. Its code is below.`;
}

/** The most of one line of an endpoint about to be deleted shown under its question, in characters. */
const DELETE_LINE_CHARS = 2000;

/** What the author is shown of an endpoint about to be deleted, under its question: its file, and as much of its code as one question holds. */
export function deleteDetail(path: string, text: string): string {
  const all = text.replace(/\n$/, "").split("\n");
  const head = `${path}, ${lines(text)} line${lines(text) === 1 ? "" : "s"}:`;
  let shown = whole([head, ...all.map((l) => `- ${l}`)]);
  if (shown.length <= MAX_REVIEW_CHARS) return shown;
  // Too long to show whole: a very long line (minified code) is cut, so the lines around it still show.
  const code = all.map(
    (l) =>
      `- ${l.length > DELETE_LINE_CHARS ? `${l.slice(0, DELETE_LINE_CHARS)}…` : l}`,
  );
  shown = whole([head, ...code]);
  if (shown.length <= MAX_REVIEW_CHARS) return shown;
  let kept = code.length;
  while (
    kept > 0 &&
    (shown = whole([
      head,
      ...code.slice(0, kept),
      `… ${code.length - kept} more lines`,
    ])).length > MAX_REVIEW_CHARS
  )
    kept = Math.floor(kept * 0.9);
  return shown.length <= MAX_REVIEW_CHARS ? shown : head;
}

/** The app's question before a test request is sent. */
export function testQuestion(req: EndpointTestRequest): string {
  const body = req.body
    ? ` with a ${req.contentType === "form" ? "form" : req.contentType === "text" ? "text" : "JSON"} body (${req.body.length} characters)`
    : "";
  return `Send the AI's test request ${req.method} ${req.path}${body}, shown below, to the preview? The endpoint runs with this computer's variable values and can reach the services it calls, so a real email, payment or record may result.`;
}

/** Whether the author's answer to one of these questions allows it. */
const allows = (answer: string, allow: string) =>
  answer === allow || TYPED_YES.test(answer);

export async function runListEndpoints(host: ToolHost): Promise<ToolOutcome> {
  const ep = host.endpoints;
  if (!ep) return cannot();
  const r = await ep.list();
  if (!r.ok) return toolError("CONFLICT", r.message, { recoverable: false });
  const node = runsOnNode(host.state().site);
  const missing = r.environment.variables
    .filter((v) => v.declared && !v.local)
    .map((v) => v.name);
  return {
    ok: true,
    content: {
      endpoints: r.endpoints.map((e) => ({
        file: e.file,
        route: e.route,
        language: e.language,
        methods: e.methods,
      })),
      deployTarget: node ? "node" : "static",
      ...(node
        ? {}
        : {
            deployNote:
              'The site is set to Static site: Publish to web publishes a site whose endpoint answers each request differently with a server by itself, but exporting it as a Node.js server needs Site with server (site.update deployTarget "node"), or the export stops.',
          }),
      variables: r.environment.variables.map((v) => ({
        name: v.name,
        declared: v.declared,
        hasLocalValue: v.local,
      })),
      ...(missing.length
        ? {
            missingLocalValues: missing,
            note: `Ask the author to type a local value for ${missing.join(", ")} in Site settings > Deployment and API endpoints > API endpoints (open_in_editor view api_endpoints takes them there when they ask). You never see values.`,
          }
        : {}),
      ...(r.environment.declarations === "own"
        ? {
            declarations:
              "The developer keeps their own src/env.js: a name declared here must also be declared there.",
          }
        : {}),
    },
  };
}

export async function runReadEndpoint(
  a: z.infer<typeof READ_ENDPOINT_ARGS>,
  host: ToolHost,
): Promise<ToolOutcome> {
  const ep = host.endpoints;
  if (!ep) return cannot();
  const r = await ep.read(a.file);
  if (!r.ok) return toolError("INVALID_ARGUMENT", r.message);
  const from = Math.min(a.offset ?? 0, r.text.length);
  const part = r.text.slice(from, from + ENDPOINT_READ_CHARS);
  const next = from + part.length;
  return {
    ok: true,
    content: {
      file: a.file,
      hash: r.hash,
      length: r.text.length,
      ...(from ? { offset: from } : {}),
      text: part,
      ...(next < r.text.length ? { nextOffset: next } : {}),
    },
  };
}

/** The app's own question, with what it would do shown beneath it (ToolHost.confirm). */
const confirm = (
  host: ToolHost,
  question: string,
  choices: string[],
  detail: string,
) =>
  host.confirm
    ? host.confirm(question, choices, detail)
    : host.ask(question, choices);

/** Ask the author to allow a save, as the app words it, with the code shown. Null when allowed; otherwise the outcome that says not. */
async function allowSave(
  host: ToolHost,
  question: string,
  detail: string,
): Promise<ToolOutcome | null> {
  const answer = await confirm(host, question, [ALLOW_SAVE, KEEP], detail);
  if (host.signal?.aborted)
    return toolError("CANCELLED", "Canceled", { recoverable: false });
  return allows(answer, ALLOW_SAVE)
    ? null
    : toolError(
        "SCOPE_MISMATCH",
        "The author kept the endpoint as it was: nothing was saved. Do not save it again unless they ask.",
        { recoverable: false },
      );
}

/** The variables `text` reads, when it can be saved; or why it cannot (too large, or code that does not parse), before the author is asked. */
function fitToSave(
  ep: EndpointToolHost,
  language: EndpointLanguage,
  text: string,
): { reads: EndpointReads } | { refused: ToolOutcome } {
  if (Buffer.byteLength(text) > MAX_ENDPOINT_BYTES)
    return {
      refused: toolError(
        "INVALID_ARGUMENT",
        `An endpoint can be at most ${MAX_ENDPOINT_BYTES / 1024} KB. Nothing was saved.`,
      ),
    };
  const syntax = ep.check(language, text);
  if (syntax.ok) return { reads: syntax.reads };
  return {
    refused: toolError(
      "VALIDATION_FAILED",
      `The code does not parse, so nothing was saved and the author was not asked. ${syntax.message} Fix it and send it again.`,
      {
        details: {
          ...(syntax.line ? { line: syntax.line } : {}),
          ...(syntax.column ? { column: syntax.column } : {}),
        },
      },
    ),
  };
}

const written = (
  r: Extract<EndpointWriteResult, { ok: true }>,
  extra: Record<string, unknown> = {},
): ToolOutcome => ({
  ok: true,
  mutated: true,
  ops: [],
  content: {
    saved: r.endpoint.file,
    route: r.endpoint.route,
    methods: r.endpoint.methods,
    hash: r.hash,
    ...extra,
    note: "Saved as part of this request: Undo takes it back. Check it with test_endpoint.",
  },
});

export async function runCreateEndpoint(
  a: z.infer<typeof CREATE_ENDPOINT_ARGS>,
  host: ToolHost,
): Promise<ToolOutcome> {
  const ep = host.endpoints;
  if (!ep) return cannot();
  const route = newEndpointRoute(a.route);
  if (!route)
    return toolError(
      "INVALID_ARGUMENT",
      newEndpointProblem(a.route.trim().replace(/\/+$/, "")) ??
        "Give the endpoint an address under /api/, such as /api/search.",
    );
  const text = a.text ?? endpointStarter(route, a.language);
  const path = `src/routes${route}/+server.${a.language}`;
  const fit = fitToSave(ep, a.language, text);
  if ("refused" in fit) return fit.refused;
  const detail = saveDetail(null, text);
  if (detail.length > MAX_REVIEW_CHARS) return TOO_LARGE("This endpoint");
  const refused = await allowSave(
    host,
    saveQuestion(path, route, null, text, fit.reads),
    detail,
  );
  if (refused) return refused;
  const r = await ep.create(route, a.language, text);
  if (!r.ok)
    return toolError(r.conflict ? "CONFLICT" : "INVALID_ARGUMENT", r.message);
  return written(r);
}

export async function runUpdateEndpoint(
  a: z.infer<typeof UPDATE_ENDPOINT_ARGS>,
  host: ToolHost,
): Promise<ToolOutcome> {
  const ep = host.endpoints;
  if (!ep) return cannot();
  if ((a.edits === undefined) === (a.text === undefined))
    return toolError("INVALID_ARGUMENT", "Send edits or text, one of them.");
  const r = await ep.read(a.file);
  if (!r.ok) return toolError("INVALID_ARGUMENT", r.message);
  if (r.hash !== a.expectedHash)
    return toolError(
      "STALE_REVISION",
      `${a.file} changed since you read it. Read it again with read_endpoint, then send the change against its new hash.`,
    );
  let next = a.text ?? r.text;
  for (const [i, e] of (a.edits ?? []).entries()) {
    const at = next.indexOf(e.find);
    if (at < 0)
      return toolError(
        "INVALID_ARGUMENT",
        `edits[${i}].find is not in the file. Nothing was saved.`,
      );
    if (next.indexOf(e.find, at + 1) >= 0)
      return toolError(
        "INVALID_ARGUMENT",
        `edits[${i}].find matches more than once: add the text around it. Nothing was saved.`,
      );
    next = next.slice(0, at) + e.replace + next.slice(at + e.find.length);
  }
  if (next === r.text)
    return {
      ok: true,
      content: {
        file: a.file,
        hash: r.hash,
        changed: false,
        note: "The file already holds this: nothing was saved.",
      },
    };
  const fit = fitToSave(ep, endpointLanguage(a.file), next);
  if ("refused" in fit) return fit.refused;
  const detail = saveDetail(r.text, next);
  if (detail.length > MAX_REVIEW_CHARS) return TOO_LARGE("This change");
  const route =
    (await ep
      .list()
      .then((l) =>
        l.ok ? l.endpoints.find((e) => e.file === a.file)?.route : undefined,
      )) ?? a.file;
  const refused = await allowSave(
    host,
    saveQuestion(a.file, route, r.text, next, fit.reads),
    detail,
  );
  if (refused) return refused;
  const saved = await ep.save(a.file, next, a.expectedHash);
  if (!saved.ok)
    return toolError(
      saved.conflict ? "STALE_REVISION" : "INVALID_ARGUMENT",
      saved.message,
    );
  return written(saved, { changed: true });
}

export async function runDeleteEndpoint(
  a: z.infer<typeof DELETE_ENDPOINT_ARGS>,
  host: ToolHost,
): Promise<ToolOutcome> {
  const ep = host.endpoints;
  if (!ep) return cannot();
  const r = await ep.read(a.file);
  if (!r.ok) return toolError("INVALID_ARGUMENT", r.message);
  if (r.hash !== a.expectedHash)
    return toolError(
      "STALE_REVISION",
      `${a.file} changed since you read it. Read it again with read_endpoint before deleting it.`,
    );
  const listed = await ep.list();
  const route = listed.ok
    ? listed.endpoints.find((e) => e.file === a.file)?.route
    : undefined;
  if (!route)
    return toolError(
      "INVALID_ARGUMENT",
      listed.ok
        ? `${a.file} is not one of the site's endpoints: name it as list_endpoints gives it.`
        : listed.message,
    );
  const answer = await confirm(
    host,
    deleteQuestion(a.file, route),
    [ALLOW_DELETE, KEEP_ENDPOINT],
    deleteDetail(a.file, r.text),
  );
  if (host.signal?.aborted)
    return toolError("CANCELLED", "Canceled", { recoverable: false });
  if (!allows(answer, ALLOW_DELETE))
    return toolError(
      "SCOPE_MISMATCH",
      "The author kept the endpoint: nothing was deleted. Do not delete it again unless they ask.",
      { recoverable: false },
    );
  const removed = await ep.remove(a.file, a.expectedHash);
  if (!removed.ok)
    return toolError(
      removed.conflict ? "STALE_REVISION" : "INVALID_ARGUMENT",
      removed.message,
    );
  return {
    ok: true,
    mutated: true,
    ops: [],
    content: {
      deleted: removed.file,
      route: removed.route,
      note: "Deleted as part of this request: Undo puts it back.",
    },
  };
}

export async function runDeclareEndpointVariables(
  a: z.infer<typeof DECLARE_ENDPOINT_VARIABLES_ARGS>,
  host: ToolHost,
): Promise<ToolOutcome> {
  const ep = host.endpoints;
  if (!ep) return cannot();
  const names = [...new Set(a.names)];
  for (const n of names) {
    const problem = envNameProblem(n);
    if (problem) return toolError("INVALID_ARGUMENT", `${n}: ${problem}`);
  }
  const r = await ep.declare(names);
  if (!r.ok) return toolError("CONFLICT", r.message, { recoverable: false });
  const vars = r.environment.variables.filter((v) => names.includes(v.name));
  const missing = vars.filter((v) => !v.local).map((v) => v.name);
  return {
    ok: true,
    mutated: r.declared.length > 0,
    ops: [],
    content: {
      declared: r.declared,
      ...(names.length > r.declared.length
        ? { alreadyDeclared: names.filter((n) => !r.declared.includes(n)) }
        : {}),
      variables: vars.map((v) => ({ name: v.name, hasLocalValue: v.local })),
      ...(missing.length
        ? {
            missingLocalValues: missing,
            note: `Tell the author to type a local value for ${missing.join(", ")} in Site settings > Deployment and API endpoints > API endpoints (and set ${missing.length === 1 ? "it" : "them"} with their host where the site runs); open_in_editor view api_endpoints takes them there when they ask. You never see or set values.`,
          }
        : {}),
      ...(r.environment.declarations === "own"
        ? {
            declarations:
              "The developer keeps their own src/env.js, which is left as it is: tell the author to declare these names there too.",
          }
        : {}),
    },
  };
}

export async function runTestEndpoint(
  a: z.infer<typeof TEST_ENDPOINT_ARGS>,
  host: ToolHost,
): Promise<ToolOutcome> {
  const ep = host.endpoints;
  if (!ep) return cannot();
  if (a.body && (a.method === "GET" || a.method === "HEAD"))
    return toolError(
      "INVALID_ARGUMENT",
      `A ${a.method} request has no body: send it with POST, PUT or PATCH.`,
    );
  const req: EndpointTestRequest = {
    method: a.method,
    path: a.path,
    ...(a.body ? { contentType: a.contentType ?? "json", body: a.body } : {}),
    ...(a.expect ? { expect: a.expect } : {}),
  };
  const detail = testDetail(req);
  if (detail.length > MAX_REVIEW_CHARS) return TOO_LARGE("This test request");
  const answer = await confirm(
    host,
    testQuestion(req),
    [ALLOW_TEST, SKIP_TEST],
    detail,
  );
  if (host.signal?.aborted)
    return toolError("CANCELLED", "Canceled", { recoverable: false });
  if (!allows(answer, ALLOW_TEST))
    return toolError(
      "SCOPE_MISMATCH",
      "The author did not send this test request. Do not send it again unless they ask.",
      { recoverable: false },
    );
  const r = await ep.test(req);
  if (!r.ok)
    return toolError(r.retry ? "BUSY" : "VALIDATION_FAILED", r.message, {
      recoverable: !!r.retry,
    });
  const { ok: _ok, ...answerFound } = r;
  const failed = r.checks.filter((c) => !c.passed).length;
  return {
    ok: true,
    content: {
      ...answerFound,
      ...(r.checks.length ? { met: failed === 0 } : {}),
      note: "The answer's text is never shown to you: check it with expect. Send the same request again only when a change needs checking.",
    },
  };
}
