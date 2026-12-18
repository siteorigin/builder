# The free SiteOrigin AI tier: service contract

SiteOrigin Studio targets **SiteOrigin Studio Two**, a hosted fine-tune of [Qwen4-35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B), for its free tier. Requests still identify it as `siteorigin-qwen4-35b-a3b`. The author needs no API key. This is the proposed contract between SiteOrigin Studio (`src/agent/siteorigin.ts`, `src/main/siteorigin-session.ts`) and the service. Before enabling the service, check its model ID, output budget and tool protocol against this document. The app's unit tests and `tests/e2e/ai-hosted.mjs` exercise the contract with a simulated service.

See the [assistant audit](ai-audit.md) for the local runtime, routing and tool profiles.

## Origin

- Production: `https://ai.siteorigin.com`.
- A development build reads `SITEORIGIN_HOSTED_AI_URL`: an `https` origin, or `http` on a loopback address for a fake server, with no path, query, credentials or fragment. A packaged build ignores it.
- Both endpoints are requested with redirects refused. Credentials are kept per origin, so a test server never receives the production installation secret.

## Model

| Field                | Value                                                                                                                                   |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Provider ID          | `siteorigin`                                                                                                                            |
| Model ID             | `siteorigin-qwen4-35b-a3b` (the only one; the app refuses any other before sending)                                                     |
| Context window       | 1,048,576 tokens                                                                                                                        |
| Maximum final output | 131,072 tokens, bounded by the space left in the context                                                                                |
| Input                | Text only (`vision: false`): pictures from tools are left out                                                                           |
| Tool calls           | Native, streamed, parallel                                                                                                              |
| Prompt profile       | `minimal` (the `prompt` capability): the short system message and tool descriptions, for a model fine-tuned on SiteOrigin Studio's work |
| Tool selection       | `progressive` with the authorized editor operations available by group                                                                  |

The [Qwen4-35B-A3B model card](https://huggingface.co/Qwen/Qwen4-35B-A3B) gives the native context size and recommends a separate final response budget for agentic tasks. The service contract uses that budget for the text and tool calls returned to SiteOrigin Studio. The server manages any internal reasoning. SiteOrigin Studio can ask for less when a long input leaves less room. The base model supports vision, while this service accepts text only.

## Sessions

The first request the app makes creates a random installation secret (`sid_` and 32 random bytes, base64url), saved in `siteorigin-ai-session.json` in the app's user data folder, mode 0600, encrypted while credential protection is on:

```json
{ "installations": { "https://ai.siteorigin.com": "sid_…" } }
```

The secret is the service's handle on this installation's free allowance. The app never replaces it on its own: a refused secret is reported, not swapped for a new identity.

```
POST /v1/sessions
Authorization: Device <installation secret>
Content-Type: application/json

{}
```

The service enrolls an unknown secret on first use and recognizes it after that. It answers:

```
200 OK
Cache-Control: no-store

{ "access_token": "…", "token_type": "Bearer", "expires_in": 900 }
```

- `access_token`: 16 to 4,096 printable ASCII characters with no spaces.
- `expires_in`: seconds. The app trusts a token for at most 24 hours, whatever this says.
- A new token keeps the same allowance.

The app keeps the token in memory only. It asks for a new one when less than 60 seconds remain, and requests made at the same time share one. Nothing renews it in the background. Turning AI features off stops a session being issued and forgets the token.

## Chat

```
POST /v1/chat/completions
Authorization: Bearer <access_token>
Content-Type: application/json
Accept: text/event-stream
```

Hosted Welcome requests include `X-SiteOrigin-Task: theme-finder` on every turn, including
the last answer with no tools. The editor and Ask omit it. The proposed service can route this
request to a Welcome LoRA over the same base model. Its two jobs are choosing designs
and returning to recent projects. It needs `search_designs`, `read_design`, `recommend_designs`
and `find_projects`. A lookup can disclose project names, descriptions, dates, pin and
availability. Local paths stay in the app. Keep the routing hint outside the
model input. The service must check access, limits, allowed tools and the scope of the request
itself. No client header or model refusal grants or enforces an entitlement.

SiteOrigin Studio uses the Chat Completions JSON format. In both directions, `function.arguments` carries JSON text.
Before applying the [Qwen4 template](https://huggingface.co/Qwen/Qwen4-35B-A3B/blob/main/tokenizer-compat/chat_template.jinja),
the service must decode this outer layer to an object, including `{}` for a call without fields. Keep
string-valued fields exactly as supplied, including numeric text and embedded JSON. Tool results remain text.
The [teacher export](learning-mode.md) already supplies the object to the template.

```json
{
  "model": "siteorigin-qwen4-35b-a3b",
  "messages": [
    { "role": "system", "content": "…" },
    { "role": "user", "content": "…" },
    { "role": "assistant", "content": "", "tool_calls": [{ "id": "call_1", "type": "function", "function": { "name": "…", "arguments": "{…}" } }] },
    { "role": "tool", "tool_call_id": "call_1", "content": "…" }
  ],
  "tools": [{ "type": "function", "function": { "name": "…", "description": "…", "parameters": { } } }],
  "stream": true,
  "stream_options": { "include_usage": true },
  "max_tokens": 131072
}
```

`tools` is left out when there are none. Each tool's `parameters` is a JSON Schema whose repeated subtrees are written once under `$defs` and referred to as `#/$defs/<name>` (`src/agent/wire-schema.ts`); the server's chat template and any guided decoding must follow those references. From a run's second request on, every tool the request before it sent keeps its place, byte for byte unless the project changed it, and the tools a step adds come after them, so the server's prefix cache reads back everything up to the first change (#5497).

The connection test in Settings sends one user message, `Reply with the word OK.`, with no tools and nothing from a project.

The answer is a server-sent event stream of `data:` frames in UTF-8, one choice each:

- `choices[0].delta.content`: text, streamed as it comes.
- `choices[0].delta.tool_calls`: calls by `index`. A call's first fragment carries its unique `id` and its whole `function.name`. Later fragments carry only more `function.arguments` text, and fragments of different calls may interleave. A call's arguments, once joined, are always a JSON object, `{}` for a call with none. The service's IDs are kept, and the results come back under them in the next request.
- `choices[0].finish_reason`: `stop`, `tool_calls`, `length` or `content_filter`, which the app reads as the end, tool use, the output limit and a refusal.
- A final frame may carry only `usage` (`prompt_tokens`, `completion_tokens`, optionally `prompt_tokens_details.cached_tokens`), then `data: [DONE]`. After the first `finish_reason` only `usage` is read, and nothing after `[DONE]`.

The app runs a turn's calls only once its stream has finished in order. It runs none of them when any call has no ID or name, changes its ID or name, shares an ID with another, or has arguments that are missing or aren't a JSON object, or when the reply hit `length` inside a call. A stream that ends with no `finish_reason` is a cut-off reply. The service must send its first text or tool call within 60 seconds, and after that never go 30 seconds without a complete frame: comments and role-only frames don't count.

## Failures

Both endpoints use one envelope, as an HTTP response body and as an SSE `event: error` (or a frame with an `error` field) after a `200`:

```json
{ "error": { "code": "quota_exhausted", "message": "…", "reset_at": "2026-12-07T00:00:00Z", "retry_after_ms": 2500 } }
```

`message` is a diagnostic for the service's own logs. The app never shows or records it, for any code, since it could echo the request's credentials: every message the app shows is its own. A rate limit sends `Retry-After` (seconds or an HTTP date) on an HTTP refusal; inside a stream it uses `retry_after_ms`.

| HTTP          | `error.code`                         | The app                                                                                                                                                                                                                                      |
| ------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 401           | `unauthenticated`                    | Before anything streamed: forgets that token, gets a new one, and sends once more. A second refusal, a refused session request, or a refusal inside a stream ends the request as `auth`, repaired in Settings (never "update your API key"). |
| 429           | `rate_limited`                       | `rate_limit` with the wait. A run waits the whole of it before asking again, since asking sooner only meets another refusal, and ends when the run's time limit would come first.                                                            |
| 429           | `quota_exhausted`                    | `quota_exhausted`, with `reset_at` when given. Never retried, never a billing page: the run says when the allowance resets and points to Settings for another provider.                                                                      |
| 503           | `overloaded`                         | `overloaded`, retried like a rate limit.                                                                                                                                                                                                     |
| 400, 413, 422 | `context_length_exceeded` or another | `invalid_request`.                                                                                                                                                                                                                           |
| none          | (no answer)                          | `unreachable` when nothing answered at the address, `network` when the connection dropped or stalled.                                                                                                                                        |

Without a known code (none, or one this table doesn't list), the HTTP status decides, keeping its `Retry-After`: 401 and 403 are `auth`, 429 a rate limit, 5xx overloaded. No error the app shows or records carries a token or the installation secret.

## Privacy

What the tier receives is said wherever it can be chosen: in Settings › AI assistant, and in the confirm step that **Set up free SiteOrigin AI** opens in the empty chat, under a conversation with no provider left to continue it (from **Connect to send…** too, #6837) and in Welcome's Ask AI column, before **Use free SiteOrigin AI** turns it on for that chat (#6137): "SiteOrigin receives your messages, the project content the assistant reads, and its tool results, to answer this chat. The free tier has usage limits." The service uses what it receives to answer the request. The installation secret and any token in memory are among the secrets a publication is searched for before it goes out, and the session file is kept out of projects, previews and exports like the app's other credential files.
