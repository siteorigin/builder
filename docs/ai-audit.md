# Assistant audit and model integration

Builder chooses a recipient, builds the tools that recipient may use in this editor view, and measures the request including those tools. Each change goes through the same validated edit pipeline as a manual edit. The installed theme supplies the catalogue, properties, slots, variants, tokens and examples.

## What reaches the model

| Model | First request | Additional capabilities |
| --- | --- | --- |
| OpenAI and Anthropic | Task-specific instructions and progressive tools. Clear requests can open relevant groups immediately. | Each group adds tools or extends the arguments of a tool already present. |
| Hosted Qwen4-35B-A3B | Short instructions, progressive tools and the full context budget. Page edits include menu and metadata fields. | Can open the editor domains available to the frontier model in the same scope. Existing source is separate from component design. |
| On-device Qwen3.5 0.8B and 2B | Short instructions and a compact set. A selected heading gets text, style, wider-scope and tool requests. Page creation starts with slug, title and sections. | Ask for selection fields, advanced styles, page options, section details or another applicable group. Both sizes learn the same basic calls. |

The model can use `request_tools` in any language. A request opens its groups for subsequent steps in that run. The next user request starts with its own menu. Calling a hidden tool or guessing a hidden operation does not open it. Asking for tools cannot widen a user's scope, override a lock, grant Developer mode or turn an Ask conversation into an edit.

| Area | What the assistant can do | Boundary |
| --- | --- | --- |
| Welcome and Personalize | Recommend a design from the catalogue. Draft the home page lead from a quick brief. | Welcome verifies its catalogue entries. Personalize uses the loaded model and applies an accepted draft as one undoable edit. |
| Ask | Read the project, locate a field and look up 17 Builder help topics on demand, including themes, navigation, previews, versions and model choices. | The offered tools are read-only. |
| Selection | Set one editable field or style directly. More tools handle variants, links, tables, lists, parts and placement styles. | The original target is pinned. Repeating a completed assignment at the same revision adds no edit. |
| Page and site | Find pages, compose sections and nested blocks, edit navigation, search details, brand, structure and site settings. | Page-level and selection-level checks still apply. Large page indexes can be searched and paged. |
| Components and data | Work on reusable designs, source, collections, posts, layouts, external data, endpoints and shop bindings. | The workspace, Developer mode, available integrations and author permissions determine the offer. |
| Project and review | Navigate the editor, work with the brief and tasks, use the library, inspect layouts, preview and work with versions. | Sensitive actions retain their existing confirmation and role checks. Publishing and control of credentials stay with the author. |

There are 39 tool groups. With Developer mode on, the site disclosure test opens every applicable group and compares all 80 operations in the general edit schema with the unfiltered offer. It repeats the comparison with Developer mode off. Dedicated tools handle work such as patching a source file against its current hash. This is a reachability check. It does not measure any model's success rate.

For example, `brand` opens `update_site_brand`. It accepts an exact Fontsource name without putting the font catalogue in the prompt. A compact component task starts with creation and inspection. The model can request `component_details` for slots and other optional fields, `checks` to read the surrounding project or `component_source` for code when permitted. A component request keeps the page and site editing tools out of the way.

## Attach Builder's local runtime

Attach the loaded weights in the main process. The loader owns weight selection, allocation, the chat template, decoding and resource release. Builder connects the runtime to Welcome, Personalize, the chat model menu and automatic routing.

Choose **On this computer only** under the loaded model in the chat menu to pin the conversation. Builder pauses it if the loader stops or replaces that model. The draft survives, and the author can wait or choose another model. Automatic can select a hosted model or hand a failed edit to one. A separate compatible server with the same model ID cannot take a pinned request.

```ts
import { onDeviceModels } from './on-device';

const detach = onDeviceModels.attach({
  target: 'local-2b',
  windowTokens: runtime.allocatedContextTokens,
  countInputTokens: (prompt, signal) => runtime.countInputTokens(prompt, signal),
  generate: (input, signal) => runtime.generate(input, signal)
});

// Before releasing these weights
detach();
```

Use the `LoadedStudent` and `DeviceInput` types in [on-device.ts](../src/agent/on-device.ts). The input carries ordered messages, native function definitions and a request-specific output allowance. Return an async iterable of [ModelEvent](../src/agent/types.ts). A finished tool step has `type: 'done'`, `stopReason: 'tool_use'` and the complete list of calls. Each has an ID, name and raw JSON argument string. A final answer uses `stopReason: 'end'` and an empty list. Honor the abort signal. Replacing weights cancels old requests. An earlier detach cannot remove a later installation.

Set `canDescribeImages` only if the runtime supports the separate single-image description task. That request supplies `input.image` and no tools. Ordinary student chats and teacher examples remain text-only. The manually configured compatible-server provider is independent of this runtime.

The same message and tool encoding feeds native inference and training export through [student-wire.ts](../src/agent/student-wire.ts). In both, the template receives `tool_calls[].function.arguments` as an object. The hosted HTTP transport carries JSON text and the service decodes it before applying the template. The runtime supplies its actual window. Builder caps it at the model profile, budgets for history and tools, and reduces the reply allowance when space runs short. A smaller allocation can therefore receive a shorter history than the native-window training profile.

The optional `countInputTokens` hook measures the final prompt with the runtime's tokenizer and chat template, including tool definitions, generation prefix and any image. Builder checks that count before decoding. It can lower the reply allowance or retry with less context. If tokenization happens inside `generate`, enforce both the supplied allowance and the remaining capacity there. Return an `invalid_request` error with `context: { windowTokens, promptTokens }` if the prompt cannot fit.

| Target | Native context | Planned reply allowance |
| --- | ---: | ---: |
| [Qwen3.5 0.8B](https://huggingface.co/Qwen/Qwen3.5-0.8B) | 262,144 | 32,768 |
| [Qwen3.5 2B](https://huggingface.co/Qwen/Qwen3.5-2B) | 262,144 | 32,768 |
| [Qwen4 35B-A3B](https://huggingface.co/Qwen/Qwen4-35B-A3B) | 1,048,576 | 131,072 |

The published recommendations inform these allowances. The proposed hosted contract budgets reasoning separately. The loader or serving environment determines the actual limits.

## First-request measurements

Measured on the small fixture in [the prompt benchmark](../scripts/perf/README.md#prompts). Each cell gives **tool count and serialized request length**. Length is the number of UTF-16 code units in compact JSON, including schemas and context. These measurements describe payload size. Tokenizers, inference latency and costs vary. The benchmark captures actual adapter input using scripted responses.

| Scenario | OpenAI before | OpenAI now | Hosted now | Both native sizes |
| --- | ---: | ---: | ---: | ---: |
| Make a selected heading warmer | 18 tools, 146,929 | 5 tools, 14,053 | 5 tools, 8,288 | 4 tools, 3,666 |
| Edit a heading and search description | 18 tools, 134,966 | 12 tools, 39,107 | 10 tools, 16,654 | 7 tools, 7,930 |
| Edit a heading and brand, add a page and build a component | 27 tools, 342,329 | 12 tools, 109,381 | 10 tools, 20,169 | 7 tools, 7,929 |
| Ask about the home page | 14 tools, 42,616 | 6 tools, 17,110 | 6 tools, 10,604 | 4 tools, 5,486 |

The OpenAI system message for the selected heading fell from 23,697 to 1,520 characters. The three student profiles received 624 characters. The site scenario deliberately triggers component creation. Expanding the catalogue and opening more groups on later turns also costs context.

For token counts, the audit used Transformers 5.24.0 with the tokenizer files from [0.8B at 2fc0636](https://huggingface.co/Qwen/Qwen3.5-0.8B/tree/2fc06364715b967f1860aea9cf38778875588b17), [2B at 15852e8](https://huggingface.co/Qwen/Qwen3.5-2B/tree/15852e8c16360a2fea060d615a32b45270f8a8fc) and [35B at c93e56b](https://huggingface.co/Qwen/Qwen4-35B-A3B/tree/c93e56b88723044caa5fb44d752795e41f7a0cc8). Qwen4's reference tokenizer counted 2,391 input tokens for its small-fixture heading edit. Pin the tokenizer and template with each checkpoint so changes to them can be evaluated separately.

On a larger fixture with 50 pages, 500 posts, 300 images and 30 project components, the selected heading request fell from 19 tools and 159,448 characters to 6 tools and 22,706 characters on OpenAI. The two local profiles still started with four tools.

On the small fixture, Builder estimated 802 input tokens for a heading edit. Both published Qwen3.5 tokenizers counted 1,099 with their chat templates, tools and generation prefix, with thinking off. In windows of 12,288 and 16,384 tokens, that leaves room for 11,189 and 15,285 output tokens respectively. This difference is why the loader can supply the final count.

## Fitting a smaller allocation

The first replay with the published Qwen3.5 tokenizers at those smaller allocations passed 34 of 46 tasks. Both profiles struggled with the same six tasks, including a long post and several reusable components. On the 2B profile, creating a workshop notice initially required 21,158 prompt tokens. With the shorter component schema, tool definitions fell from 58,952 to 18,330 characters and the first prompt took about 7,170 tokens. Results vary slightly with IDs.

After the changes all 46 passed, as did an Ask conversation and creation of a component with a slot on each profile. The two sets of 25 tasks took 204 calls to the scripted generator. All fitted their measured budgets. The 58,894-character post was the only task to need shorter context. Both profiles read it in parts, revisited the opening and set the excerpt without changing the body.

In a separate Electron run, **Build with AI** created a studio notice with an editable heading, a slot for notes and the theme's typography, colors and spacing. The 0.8B profile requested the extra fields before creating the component and placing it on Home. In a 12,288-token allocation, more than 1,300 tokens remained for the final answer. No hosted request was made. One undo removed both changes.

## Evidence and limits

- Live GPT-6.2 Sol and GPT-6 Luna runs in the built editor changed only the originally selected heading while the selection moved, and created a Services page with three cards, a header link and a closing contact action. On a saved Sol project, the menu link was clickable and the page fit the viewport on four pages at both 390 and 1,280 pixels.
- In a separate live Ask test, choosing Luna in the chat menu left Sol as the default. Luna looked up the export instructions and named the correct **Published content only** option. After reopening, the chat still used Luna and the project was unchanged.
- Scripted Electron runs exercise the actual native loader and hosted transport, including changing weights, undo, read-only questions and a shared menu edit. After the navigation fix the hosted run verified every page at both sizes. Larger sites retain the four-extra-page sampling budget and report incomplete coverage.
- Separate exploratory runs with stock, quantized Qwen3.5 models used the optional compatible-server path. Both sizes handled a selected heading, color, follow-up text and undo after the fixes. In a page creation task the stock 2B model invented business details. The future fine-tunes still need evaluation on unseen sites.
- A live OpenAI teacher turn targeting the 2B student exported two examples, one trajectory and one router example during development. The final format was tested with 25 scripted runs per target. All 289 exported steps matched the recorded student inputs and menus. The three deliberately invalid requests were excluded. Six later steps were marked as repairs. The exporter produced 72 clean trajectories and 72 router examples. All 281 steps in those trajectories could be reconstructed with their original tools and messages.
- With thinking off, the prompt tokens were a strict prefix of the completed example in all 289 cases, using the two Qwen3.5 tokenizers and [Qwen4's reference tokenizer](https://huggingface.co/Qwen/Qwen4-35B-A3B/blob/main/README-tokenizer.md). Each complete example fit its native training window. On the long post, 14 examples exceeded the 12,288-token allocation and 11 exceeded 16,384. Use the [training window check](learning-mode.md#exporting-teacher-recordings) before choosing batches.
- In a separate scripted Ask test, all three student paths streamed 6,000-word replies. Each matched the complete saved text after reloading and left the project unchanged.
- Scripted replay ran 23 graded tasks under four profiles. All 92 runs passed their state checks, validated and compiled with zero scope violations. The FAQ case deliberately sends one malformed edit per profile and checks recovery. These results cover Builder’s behavior with known calls. They cannot predict how reliably a student will choose them.

## Before training or rollout

1. Follow [learning mode](learning-mode.md) and keep targets separate. Use project copies cleared for recording. Inspect rejected and repaired examples before sampling training data.
2. For tool selection use the original menu, the groups actually required and the matching tool schemas at each step. Reserve complete projects and conversations for evaluation so follow-up edits stay with the original task.
3. Run the same held-out tasks at the intended device allocations and the full target window. Check exact resulting state, undo, scope mistakes, unnecessary group requests, repeated writes, compilation and visible layout. Record latency and token usage on the real runtime.
4. Check the deployed service against [the hosted contract](hosted-ai.md), including the model ID and its allowance for final answers. Reasoning, if enabled, is budgeted by the service.

The following checks require no paid calls. Run them from the repository root.

```sh
npm run build
node tests/e2e/ai-on-device.mjs
node tests/e2e/ai-device-component.mjs
node tests/e2e/ai-hosted.mjs
npm run eval:agent -- --out .tmp/assistant-eval.json
for profile in frontier siteorigin local-0.8b local-2b
do
  npm run eval:agent -- --scripted-profile "$profile" --out ".tmp/assistant-$profile.json"
done
npm run perf:prompt -- --fixture small --iterations 1 --dump .tmp/assistant-wire --out .tmp/assistant-prompt.json
```

## Evaluate a checkpoint directly

Create a trusted local TypeScript or JavaScript module that exports `loadStudent()`. It can return the same `LoadedStudent` passed to the editor, or a promise of one, with an optional asynchronous `dispose()` method. The [evaluation runner](../scripts/eval/device.ts) executes that module in the CLI process, loads it once and releases it at the end. The reported model and context come from the loader. Keep module paths and weights under your control.

```sh
npm run eval:agent -- --live --device-loader ./my-loader.ts --cases copy-edit-hero-heading --out .tmp/checkpoint.json
```

Omit `--cases` to grade all tasks. Add `--trace .tmp/checkpoint.jsonl` to inspect prompts and actions. The live provider test in `tests/e2e/ai.mjs` is a separate paid check.

## Test a listed frontier model

With the provider key already in the environment and the app built, `PROVIDER=openai AI_TEST_MODEL=gpt-6-luna npm run test:ai` runs the two paid editor cases above. Use `ONLY=targeted` or `ONLY=multi` for just one. The script checks the chosen model in settings, in the composer and on the saved reply. Omitting `AI_TEST_MODEL` uses the normal provider default.

[OpenAI lists GPT-6 Luna](https://developers.openai.com/api/docs/models/gpt-6-luna) with a 1,050,000-token context and 128,000 maximum output tokens. Builder uses a 272,000-token working window and a 16,000-token reply budget for Luna. This keeps ordinary requests below the higher pricing band for long inputs. The adapter uses the Responses API for function calling.
