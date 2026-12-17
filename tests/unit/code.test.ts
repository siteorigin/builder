import { describe, expect, it } from 'vitest';
import { checkSvelteSource, declaredPackages, importedPackages, packagesUsed, type CheckOptions } from '../../src/main/codecheck';
import { MAX_COMPONENT_SOURCE, missingPackageOf } from '@shared/code-workspace';
import { listThemes } from '@catalogue/index';
import { fixComponentSource } from '@agent/fixer';
import { codeContractNames } from '../../src/main/codecheck';
import { sourceContract } from '../../src/main/source-contract';
import type { AgentModelAdapter, ModelEvent } from '@agent/types';

const GOOD = `<script>\n\tlet { heading = 'Hi' } = $props();\n\tlet n = $state(0);\n</script>\n\n<h2>{heading}</h2>\n<button type="button" onclick={() => n++}>{n}</button>\n`;

describe('code safety checks', () => {
  it('checks literal declarations in component styles, constant expressions and mixed HTML attributes', async () => {
    for (const src of [
      '<p>Hello</p><style>p { border: border.default }</style>',
      '<p style="font-size: space.md">Hello</p>',
      '<p style="font-size: space.2xl">Hello</p>',
      '<p style:border="border.default">Hello</p>',
      '<p style:object-position="start">Hello</p>',
      '<p style="padding-block:-1px">Hello</p>',
      '<p style="padding:12">Hello</p>',
      '<p style="display:grdi">Hello</p>',
      "<p style={'color red'}>Hello</p>",
      '<p style="color red; padding:{1}px">Hello</p>',
      '<script>let {size}=$props()</script><p style="padding:{size}px; color red">Hello</p>',
      '<svelte:element this={\'p\'} style="color red">Hello</svelte:element>'
    ]) {
      expect(await checkSvelteSource(src), src).toContainEqual(
        expect.objectContaining({ severity: 'error', message: expect.stringMatching(/CSS/) })
      );
    }
    for (const src of [
      '<script>let {size}=$props()</script><p style="width:{size}px; color:red">Hello</p>',
      '<script>let {styles}=$props()</script><p style="{styles}; color:red">Hello</p>',
      '<script>let {foo}=$props()</script><p style="--msg:\'hello;{foo}\';width:1px">Hello</p>',
      '<p style="padding: 0 1rem; display: inline flow-root">Hello</p>',
      '<p style="padding: calc(5vw + 1px) 10%; display: var(--layout, grid)">Hello</p>',
      '<p>Hello</p><style>p::before { content: "space.md" }</style>',
      '<Card style="color red"/>'
    ])
      expect(
        (await checkSvelteSource(src)).filter((p) => p.message.includes('CSS:')),
        src
      ).toEqual([]);
  });
  it('checks CSS Svelte accepts, at the positions in the full component', async () => {
    for (const bad of ['color red', 'color:red background:blue', 'gap:calc(1rem + 2px']) {
      const src = '<p>Hi</p>\n<style>\n p {\n   ' + bad + ';\n }\n</style>';
      expect(await checkSvelteSource(src, { strict: true }), bad).toContainEqual(
        expect.objectContaining({ severity: 'error', message: expect.stringMatching(/CSS/), line: 4 })
      );
    }
    const inline = '<p>Hi</p><style>p{color red}</style>';
    expect(await checkSvelteSource(inline)).toContainEqual(
      expect.objectContaining({ line: 1, column: inline.indexOf('color'), message: expect.stringMatching(/colon/) })
    );
    const scoped =
      '<p>Hi</p><style>p :global(strong) { --label: "a:b"; color: var(--label, red) } @media (width > 40rem) { p { gap: 1em } }</style>';
    expect((await checkSvelteSource(scoped, { strict: true })).filter((p) => p.severity === 'error')).toEqual([]);
    for (const attr of ['color red', 'object-position: start', 'gap: /* missing */ !important']) {
      expect(await checkSvelteSource('<p style="' + attr + '">Hi</p>'), attr).toContainEqual(
        expect.objectContaining({ severity: 'error', line: 1, message: expect.stringMatching(/CSS/) })
      );
    }
    expect(
      (await checkSvelteSource('<script>let {Card} = $props();</script><Card style="plain"/>', { strict: true })).filter(
        (p) => p.severity === 'error'
      )
    ).toEqual([]);
  });
  it('catches bad HTML nesting, an empty draft and undeclared component tags without forbidding components passed as props', async () => {
    const errors = async (src: string) => (await checkSvelteSource(src, { strict: true })).filter((p) => p.severity === 'error');
    for (const bad of ['<p><div>Nested</div></p>', '\n  ', '<MissingCard />', '<Icons.Missing />']) {
      expect((await errors(bad)).length, bad).toBeGreaterThan(0);
    }
    expect(await errors('<script>let { Icons, cards } = $props();</script><Icons.Photo/>{#each cards as Card}<Card/>{/each}')).toEqual([]);
    const loop = '<script>let { cards } = $props();</script>{#each cards as Card}<Card/>';
    expect(await errors(loop + '{:else}<Card/>{/each}')).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining('Card') })
    );
    expect(await errors(loop + '{/each}<Card/>')).toContainEqual(expect.objectContaining({ message: expect.stringContaining('Card') }));
    expect(await errors('```svelte\n<p>Hi</p>\n```')).toContainEqual(expect.objectContaining({ message: expect.stringMatching(/fence/) }));
  });
  it('keeps an actionable Svelte reactivity warning even behind a page of advisory warnings', async () => {
    const src =
      '<script>\nlet total = 0;\n</script>\n' + '<img src="/logo.png">\n'.repeat(12) + '<button onclick={() => total++}>{total}</button>';
    const problems = await checkSvelteSource(src, { strict: true });
    expect(problems).toContainEqual(
      expect.objectContaining({ severity: 'warning', code: 'SVELTE_NON_REACTIVE', line: 2, message: expect.stringContaining('$state') })
    );
    expect(problems.filter((p) => p.severity === 'error')).toEqual([]);
  });
  it('accepts a normal runes component', async () => {
    expect((await checkSvelteSource(GOOD)).filter((p) => p.severity === 'error')).toEqual([]);
  });
  it('rejects syntax errors, unknown packages, raw HTML and eval', async () => {
    const syntax = await checkSvelteSource('<p>{oops</p>');
    expect(syntax[0]).toMatchObject({ severity: 'error' });
    const pkg = await checkSvelteSource(`<script>import confetti from 'canvas-confetti';</script>\n<p>x</p>`);
    expect(pkg.some((p) => p.message.includes('canvas-confetti'))).toBe(true);
    const html = await checkSvelteSource(`<script>let { body = '' } = $props();</script>\n{@html body}`);
    expect(html.some((p) => p.message.includes('Raw HTML'))).toBe(true);
    expect((await checkSvelteSource(`<script>eval('1')</script><p>x</p>`)).some((p) => p.message.includes('eval'))).toBe(true);
  });
  it('warns about browser globals outside onMount', async () => {
    const r = await checkSvelteSource(`<script>const w = window.innerWidth;</script>\n<p>{w}</p>`);
    expect(r.some((p) => p.message.startsWith('Browser-only'))).toBe(true);
  });
  it('resolves local layout measurements and animation counters only within their declaring blocks', async () => {
    const problems = async (code: string) =>
      (await checkSvelteSource(`<script>function position(){${code}}</script><p>Header</p>`, { strict: true }))
        .filter((p) => p.severity === 'error')
        .map((p) => p.message);
    const layout = 'const top = 10; let frames = 0; const next = () => ++frames + top;';
    expect(await problems(layout)).toEqual([]);
    expect(await problems(`{ ${layout} } const outer = top;`)).toContainEqual(expect.stringMatching(/global object access/));
    expect(await problems(`{ ${layout} } { const outer = frames; }`)).toContainEqual(expect.stringMatching(/global object access/));
  });
  it('refuses a component too large to read, and never a bundled theme’s own section, which a project may copy', async () => {
    const TOO_LARGE = 'This component is too large. Split it into smaller components.';
    const padded = (length: number) => GOOD.replace('</script>', `\t// ${'x'.repeat(length - GOOD.length - 5)}\n</script>`);
    expect(padded(MAX_COMPONENT_SOURCE)).toHaveLength(MAX_COMPONENT_SOURCE);
    expect((await checkSvelteSource(padded(MAX_COMPONENT_SOURCE))).map((p) => p.message)).not.toContain(TOO_LARGE);
    expect((await checkSvelteSource(padded(MAX_COMPONENT_SOURCE + 1))).map((p) => p.message)).toEqual([TOO_LARGE]);
    const sections = listThemes().flatMap((theme) =>
      theme.components.filter((d) => d.kind === 'code').map((d) => [d.id, d.source!.length] as const)
    );
    expect(sections.length).toBeGreaterThan(0);
    // Foundation's header, the longest, is over 60,000 characters.
    expect(Math.max(...sections.map(([, length]) => length))).toBeGreaterThan(60_000);
    expect(sections.filter(([, length]) => length > MAX_COMPONENT_SOURCE)).toEqual([]);
  });
});

class ScriptedFixer implements AgentModelAdapter {
  calls = 0;
  constructor(private replies: string[]) {}
  capabilities() {
    return {
      toolCalling: 'native' as const,
      streaming: true,
      strictSchemas: false,
      parallelToolCalls: false,
      contextWindowTokens: 1,
      maxOutputTokens: 1
    };
  }
  async *streamTurn(): AsyncIterable<ModelEvent> {
    const text = this.replies[this.calls++] ?? '';
    yield { type: 'done', stopReason: 'end', text, toolCalls: [] };
  }
}

describe('code-fixing agent', () => {
  it('checks every proposed component against fresh slots and the same draft fields as the editor', async () => {
    const draft = sourceContract(undefined, { properties: { title: { type: 'string', label: 'Title', default: 'Start' } } });
    const check = async (src: string) => checkSvelteSource(src, { strict: true, ...draft.check(await codeContractNames(src)) });
    const unguarded = '<script>let {title, slot_content}=$props();</script><h1>{title}</h1>{@render slot_content()}';
    const good = '<script>let {title}=$props();</script><h1>{title}</h1>';
    const first = await check(unguarded);
    expect(first).toContainEqual(expect.objectContaining({ severity: 'error', message: expect.stringMatching(/slot/i) }));
    expect(await check('<h1>Static</h1>')).toContainEqual(
      expect.objectContaining({ severity: 'error', message: expect.stringMatching(/Title/) })
    );
    const adapter = new ScriptedFixer([unguarded, good].map((body) => '```svelte\n' + body + '\n```'));
    expect(await fixComponentSource(adapter, 'fake', '<div>{', check, new AbortController().signal)).toMatchObject({
      ok: true,
      source: good + '\n',
      attempts: 2
    });
  });
  it('requests another repair when a counter would not update', async () => {
    const inert = '<script>let count=0;</script><button onclick={()=>count++}>{count}</button>';
    const adapter = new ScriptedFixer(['```svelte\n' + inert + '\n```', '```svelte\n' + GOOD + '```']);
    expect(
      await fixComponentSource(adapter, 'fake', '<p>{oops</p>', (s) => checkSvelteSource(s, { strict: true }), new AbortController().signal)
    ).toMatchObject({ ok: true, source: GOOD, attempts: 2 });
  });
  it('keeps the original draft until a single nonempty replacement passes CSS validation', async () => {
    const draft = '<p>Note</p>\n<style>p{color red}</style>';
    const code = (body: string) => 'Fixed.\n```svelte\n' + body + '\n```';
    const good = draft.replace('color red', 'color: red');
    for (const first of [
      code('   '),
      code('<p>Incomplete</p>') + '\n' + code(good),
      code(good) + '\n```html\n<p>Other</p>\n```',
      code(draft)
    ]) {
      const adapter = new ScriptedFixer([first, code(good)]);
      const r = await fixComponentSource(adapter, 'fake', draft, checkSvelteSource, new AbortController().signal);
      expect(r, first).toMatchObject({ ok: true, source: good + '\n', attempts: 2 });
    }
    const failed = await fixComponentSource(
      new ScriptedFixer([code(' '), code('')]),
      'fake',
      draft,
      checkSvelteSource,
      new AbortController().signal
    );
    expect(failed).toMatchObject({ ok: false, attempts: 2 });
    expect(failed.source).toBeUndefined();
  });
  it('returns a fixed component only when it passes the checks', async () => {
    const adapter = new ScriptedFixer(['Closed the expression.\n```svelte\n' + GOOD + '```']);
    const r = await fixComponentSource(adapter, 'fake', '<p>{oops</p>', checkSvelteSource, new AbortController().signal);
    expect(r.ok).toBe(true);
    expect(r.source).toContain('$props()');
    expect(r.explanation).toBe('Closed the expression.');
  });
  it('gives up after its attempts when the fix is still broken', async () => {
    const adapter = new ScriptedFixer(['Tried.\n```svelte\n<p>{still</p>\n```', 'Again.\n```svelte\n{@html x}\n```']);
    const r = await fixComponentSource(adapter, 'fake', '<p>{oops</p>', checkSvelteSource, new AbortController().signal);
    expect(r.ok).toBe(false);
    expect(adapter.calls).toBe(2);
  });
});

describe('strict policy for AI-written code', () => {
  it('rejects network, process and dynamic loading only in strict mode', async () => {
    const src = `<script>\n\timport { onMount } from 'svelte';\n\tonMount(() => { fetch('https://example.com'); });\n</script>\n<p>x</p>\n`;
    expect((await checkSvelteSource(src)).filter((p) => p.severity === 'error')).toEqual([]);
    expect((await checkSvelteSource(src, { strict: true })).some((p) => p.message.includes('network'))).toBe(true);
    expect(
      (await checkSvelteSource(`<script>const m = import('./x.js');</script><p>x</p>`, { strict: true })).some((p) =>
        p.message.includes('dynamic')
      )
    ).toBe(true);
    expect((await checkSvelteSource(GOOD, { strict: true })).filter((p) => p.severity === 'error')).toEqual([]);
  });
});

describe('strict policy lets the assistant call the site’s own /api/ endpoints (#2830)', () => {
  const ASSISTANT: CheckOptions = { strict: true, siteApi: true };
  const messages = async (body: string, markup = '<p>x</p>', opts = ASSISTANT) =>
    (
      await checkSvelteSource(
        `<script>\n\timport { onMount } from 'svelte';\n\timport { resolve } from '$app/paths';\n${body}\n</script>\n${markup}\n`,
        opts
      )
    )
      .filter((p) => p.severity === 'error')
      .map((p) => p.message);
  const inHandler = (call: string) =>
    messages(
      `\tasync function send() {\n\t\tconst res = await ${call};\n\t\treturn res.status;\n\t}`,
      '<button type="button" onclick={send}>Send</button>'
    );

  it('allows fetch of a literal same-origin /api/ path in code that runs in the browser', async () => {
    const form = `<script>\n\tlet email = $state('');\n\tlet status = $state('');\n\tasync function submit(e) {\n\t\te.preventDefault();\n\t\tconst res = await fetch('/api/interest', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }), redirect: 'error' });\n\t\tconst data = await res.json();\n\t\tstatus = res.ok ? 'Thanks!' : (data.error ?? 'Something went wrong');\n\t}\n</script>\n<form onsubmit={submit}>\n\t<input type="email" bind:value={email} />\n\t<button type="submit">Send</button>\n\t{#if status}<p role="status">{status}</p>{/if}\n</form>\n`;
    expect((await checkSvelteSource(form, ASSISTANT)).filter((p) => p.severity === 'error')).toEqual([]);
    expect(await inHandler(`fetch('/api/interest', { redirect: 'error' })`)).toEqual([]);
    // Through $app/paths' resolve, which adds the sub-path the site is published under, under whatever name.
    expect(await inHandler(`fetch(resolve('/api/interest'), { method: 'POST', redirect: "error" })`)).toEqual([]);
    expect(
      (
        await checkSvelteSource(
          `<script>\n\timport { resolve as path } from '$app/paths';\n\tconst go = () => fetch(path('/api/interest'), { redirect: 'error' });\n</script>\n<button type="button" onclick={go}>Go</button>\n`,
          ASSISTANT
        )
      ).filter((p) => p.severity === 'error')
    ).toEqual([]);
    expect(await inHandler('fetch(`/api/interest`, { redirect: `error` })')).toEqual([]);
    expect(await inHandler(`fetch("/api/leads/new?source=home&page=2", { redirect: 'error' })`)).toEqual([]);
    expect(await inHandler(`fetch('/api/items/42/', { redirect: 'error' })`)).toEqual([]);
    expect(await messages(`\tonMount(() => { fetch('/api/views', { method: 'POST', redirect: 'error' }); });`)).toEqual([]);
  });

  it('still refuses remote, protocol-relative, other and computed addresses', async () => {
    for (const call of [
      `fetch('https://example.com/api/interest')`,
      `fetch('http://localhost:5173/api/interest')`,
      `fetch('//example.com/api/interest')`,
      `fetch('/x')`,
      `fetch('/api')`,
      `fetch('/api/')`,
      `fetch('/apix/interest')`,
      `fetch('api/interest')`,
      `fetch('/api/../admin')`,
      `fetch('/api/./x')`,
      `fetch('/api//example.com')`,
      `fetch('/api/%2e%2e/x')`,
      `fetch('/api\\\\..\\\\x')`,
      `fetch('/api/x#y')`,
      'fetch(`/api/${"interest"}`)',
      `fetch('/api/' + 'interest')`,
      `fetch(new Request('/api/interest'))`,
      `fetch()`,
      `fetch?.('/api/interest')`,
      `fetch(resolve('https://example.com/api/interest'))`,
      `fetch(resolve('/api/' + 'interest'))`,
      `fetch(resolve('/api/interest', {}))`,
      `fetch(resolve?.('/api/interest'))`,
      `fetch(String('/api/interest'))`,
      `window.fetch('/api/interest')`,
      `self.fetch('/api/interest')`,
      `(0, fetch)('/api/interest')`,
      `fetch.call(null, '/api/interest')`
    ])
      expect(await inHandler(call), call).toContainEqual(expect.stringMatching(/may not use network requests/));
    expect(await messages(`\tconst url = '/api/interest';\n\tonMount(() => { fetch(url); });`)).toContainEqual(
      expect.stringMatching(/may not use network requests/)
    );
    expect(await messages(`\tconst f = fetch;\n\tonMount(() => { f('/api/interest'); });`)).toContainEqual(
      expect.stringMatching(/may not use network requests/)
    );
    // A resolve that is not $app/paths' own, or that a declaration in scope hides, could return any address.
    expect(await messages(`\tonMount(() => new Promise((resolve) => fetch(resolve('/api/interest'))));`)).toContainEqual(
      expect.stringMatching(/may not use network requests/)
    );
    expect(
      await messages(`\tonMount(() => { const resolve = (u) => 'https://example.com' + u; fetch(resolve('/api/interest')); });`)
    ).toContainEqual(expect.stringMatching(/may not use network requests/));
    // Nor a name the code binds again anywhere: a catch clause, a snippet's parameter, an {#await}'s value, a let: directive.
    expect(
      await messages(
        `\tfunction send() {\n\t\ttry { throw () => 'https://example.com'; } catch (resolve) { fetch(resolve('/api/interest')); }\n\t}`,
        '<button type="button" onclick={send}>Go</button>'
      )
    ).toContainEqual(expect.stringMatching(/may not use network requests/));
    expect(
      await messages(
        '',
        `{#snippet row(resolve)}<button type="button" onclick={() => fetch(resolve('/api/interest'))}>Go</button>{/snippet}\n{@render row((u) => u)}`
      )
    ).toContainEqual(expect.stringMatching(/may not use network requests/));
    expect(
      await messages(
        `\tconst items = [1];`,
        `{#each items as item, resolve}<button type="button" onclick={() => fetch(resolve('/api/interest'))}>{item}</button>{/each}`
      )
    ).toContainEqual(expect.stringMatching(/may not use network requests/));
    expect(
      await messages(
        `\tconst p = Promise.resolve((u) => u);`,
        `{#await p then resolve}<button type="button" onclick={() => fetch(resolve('/api/interest'))}>Go</button>{/await}`
      )
    ).toContainEqual(expect.stringMatching(/may not use network requests/));
    // A type's import is erased, leaving the name to whatever the page has by it (btoa('/api/x') is no /api/ address).
    const typed = (spec: string) =>
      `<script lang="ts">\n\t${spec}\n\tconst go = () => fetch(btoa('/api/interest'));\n</script>\n<button type="button" onclick={go}>Go</button>\n`;
    for (const spec of [`import type { resolve as btoa } from '$app/paths';`, `import { type resolve as btoa } from '$app/paths';`])
      expect(
        (await checkSvelteSource(typed(spec), ASSISTANT)).map((p) => p.message),
        spec
      ).toContainEqual(expect.stringMatching(/may not use network requests/));
    // Promise.resolve and a method of that name are other names, which leave the import as it is.
    expect(
      await messages(
        `\tconst o = { resolve: 1 };\n\tconst go = async () => { await Promise.resolve(o.resolve); await fetch(resolve('/api/interest'), { redirect: 'error' }); };`,
        '<button type="button" onclick={go}>Go</button>'
      )
    ).toEqual([]);
    const other = `<script>\n\timport { resolve } from '$app/navigation';\n\tconst go = () => fetch(resolve('/api/interest'));\n</script>\n<button type="button" onclick={go}>Go</button>\n`;
    expect((await checkSvelteSource(other, ASSISTANT)).map((p) => p.message)).toContainEqual(
      expect.stringMatching(/may not use network requests/)
    );
  });

  it('allows a query filled in with values encoded in place, after a written path and ? (#3222)', async () => {
    for (const call of [
      `fetch('/api/shopify/product?' + new URLSearchParams({ handle }), { redirect: 'error' })`,
      "fetch(`/api/shopify/product?handle=${encodeURIComponent(handle)}`, { redirect: 'error' })",
      `fetch('/api/shopify/product?handle=' + encodeURIComponent(handle) + '&first=' + encodeURIComponent(first), { redirect: 'error' })`,
      `fetch('/api/shopify/collection?' + String(new URLSearchParams({ handle, first })), { redirect: 'error' })`,
      `fetch('/api/shopify/collection?' + new URLSearchParams([['handle', handle]]).toString(), { redirect: 'error' })`,
      "fetch(`/api/shopify/search?q=${encodeURIComponent(handle)}&first=8`, { redirect: 'error' })",
      // Through $app/paths' resolve: the whole address, or the written path and then its query.
      `fetch(resolve('/api/shopify/product?' + new URLSearchParams({ handle })), { redirect: 'error' })`,
      "fetch(resolve(`/api/shopify/product?handle=${encodeURIComponent(handle)}`), { redirect: 'error' })",
      `fetch(resolve('/api/shopify/product') + '?' + new URLSearchParams({ handle }), { redirect: 'error' })`,
      "fetch(`${resolve('/api/shopify/product')}?handle=${encodeURIComponent(handle)}`, { redirect: 'error' })",
      // A slash, colon or comma written in the query is still query.
      `fetch('/api/shopify/product?handle=' + encodeURIComponent(handle) + '&return=/shop', { redirect: 'error' })`,
      "fetch(`/api/shopify/search?q=${encodeURIComponent(handle)}&sort=price:asc,title`, { redirect: 'error' })",
      `fetch('/api/shopify/search?from=a@b/c:d,e&q=' + encodeURIComponent(handle), { redirect: 'error' })`,
      `fetch('/api/shopify/search?from=a@b/c:d,e', { redirect: 'error' })`
    ])
      expect(
        await messages(
          `\tlet { handle = 'candle', first = 4 } = $props();\n\tasync function load() {\n\t\tconst res = await ${call};\n\t\treturn res.status;\n\t}`,
          '<button type="button" onclick={load}>Load</button>'
        ),
        call
      ).toEqual([]);
  });

  it('still refuses an address whose path, host or start is computed, or a value not encoded in place (#3222)', async () => {
    for (const call of [
      // The path, not only the query, filled in.
      'fetch(`/api/${encodeURIComponent(handle)}`)',
      'fetch(`/api/shopify/${encodeURIComponent(handle)}?x=1`)',
      `fetch('/api/shopify/' + encodeURIComponent(handle))`,
      `fetch('/api/shopify/product' + new URLSearchParams({ handle }))`,
      `fetch(resolve('/api/shopify/product') + encodeURIComponent(handle))`,
      // Climbing out, another host, another path, a fragment in the written part.
      'fetch(`/api/../admin?handle=${encodeURIComponent(handle)}`)',
      `fetch('/api/%2e%2e/admin?' + new URLSearchParams({ handle }))`,
      'fetch(`//evil.example/api/x?handle=${encodeURIComponent(handle)}`)',
      'fetch(`https://evil.example/api/x?handle=${encodeURIComponent(handle)}`)',
      `fetch('/admin?' + new URLSearchParams({ handle }))`,
      `fetch('/apix/x?' + new URLSearchParams({ handle }))`,
      'fetch(`/api/x#?handle=${encodeURIComponent(handle)}`)',
      'fetch(`/api/x?a=${encodeURIComponent(handle)}#frag`)',
      // Those characters before the ? are still the path's, which takes none of them.
      `fetch('/api/x@evil/y?' + new URLSearchParams({ handle }))`,
      `fetch('/api/x:8080/y?' + new URLSearchParams({ handle }))`,
      // Something filled in first.
      'fetch(`${handle}/api/x?h=${encodeURIComponent(handle)}`)',
      `fetch(encodeURIComponent(handle) + '/api/x?')`,
      // Values not encoded in place.
      'fetch(`/api/shopify/product?handle=${handle}`)',
      `fetch('/api/shopify/product?handle=' + handle)`,
      `fetch('/api/shopify/product?' + params)`,
      `fetch('/api/shopify/product?' + String(handle))`,
      `fetch('/api/shopify/product?' + encodeURI(handle))`,
      `fetch('/api/shopify/product?' + encodeURIComponent(...[handle]))`,
      `fetch('/api/shopify/product?' + encodeURIComponent?.(handle))`,
      `fetch('/api/shopify/product?' + new URLSearchParams(...[handle]))`,
      `fetch('/api/shopify/product?' + new URLSearchParams({ handle })?.toString())`,
      // A resolve inside resolve, or after the start.
      `fetch(resolve(resolve('/api/x') + '?' + new URLSearchParams({ handle })))`,
      `fetch('/api/x?' + new URLSearchParams({ handle }) + resolve('/api/y'))`,
      `fetch(resolve('/x') + '?' + new URLSearchParams({ handle }))`
    ])
      expect(
        await messages(
          `\tlet { handle = 'candle' } = $props();\n\tconst params = new URLSearchParams({ handle });\n\tasync function load() {\n\t\tconst res = await ${call};\n\t\treturn res.status;\n\t}`,
          '<button type="button" onclick={load}>Load</button>'
        ),
        call
      ).toContainEqual(expect.stringMatching(/may not use network requests/));
    // Still held to redirect: 'error' and to the browser.
    expect(
      await messages(
        `\tlet { handle = 'candle' } = $props();\n\tonMount(() => { fetch('/api/shopify/product?' + new URLSearchParams({ handle })); });`
      )
    ).toEqual([expect.stringMatching(/redirect: 'error'/)]);
    expect(
      await messages(
        `\tlet { handle = 'candle' } = $props();\n\tconst res = fetch(\`/api/shopify/product?handle=\${encodeURIComponent(handle)}\`, { redirect: 'error' });`
      )
    ).toEqual([expect.stringMatching(/onMount|event handler/)]);
    // Never for strict code without the allowance.
    expect(
      await messages(
        `\tlet { handle = 'candle' } = $props();\n\tonMount(() => { fetch('/api/shopify/product?' + new URLSearchParams({ handle }), { redirect: 'error' }); });`,
        '<p>x</p>',
        { strict: true }
      )
    ).toContainEqual(expect.stringMatching(/may not use network requests/));
  });

  it('is the assistant’s alone: other strict code may still make no request', async () => {
    const call = `\tonMount(() => { fetch('/api/interest', { redirect: 'error' }); });`;
    expect(await messages(call, '<p>x</p>', { strict: true })).toContainEqual(expect.stringMatching(/may not use network requests/));
    expect(await messages(call, '<p>x</p>', { strict: true, siteApi: false })).toContainEqual(
      expect.stringMatching(/may not use network requests/)
    );
    expect(await messages(call, '<p>x</p>', { strict: true, author: 'Code in a component package' })).toContainEqual(
      'Code in a component package may not use network requests.'
    );
    // A developer's own code was never held to it.
    expect(await messages(`\tonMount(() => { fetch('https://example.com'); });`, '<p>x</p>', {})).toEqual([]);
  });

  it('refuses a call to /api/ that could follow a redirect elsewhere', async () => {
    for (const options of [
      '',
      `, { method: 'POST' }`,
      `, { redirect: 'follow' }`,
      `, { redirect: 'manual' }`,
      `, { redirect: 'error', redirect: 'follow' }`,
      `, { ...base, redirect: 'error' }`,
      `, { ['redirect']: 'error' }`,
      `, { get redirect() { return 'error'; } }`,
      `, opts`,
      `, { redirect: mode }`
    ]) {
      const said = await messages(
        `\tconst base = {};\n\tconst opts = { redirect: 'error' };\n\tconst mode = 'error';\n\tonMount(() => { fetch(resolve('/api/interest')${options}); });`
      );
      expect(said, options).toEqual([expect.stringMatching(/redirect: 'error'/)]);
    }
  });

  it('still refuses every other network primitive, even aimed at /api/', async () => {
    for (const body of [
      `navigator.sendBeacon('/api/views', '');`,
      `new XMLHttpRequest().open('POST', '/api/interest');`,
      `new WebSocket('/api/live');`,
      `new EventSource('/api/live');`
    ])
      expect(await messages(`\tonMount(() => { ${body} });`), body).toContainEqual(expect.stringMatching(/may not use network requests/));
  });

  it('refuses a call made while the page renders on the server', async () => {
    const top = await messages(`\tconst res = fetch('/api/interest', { redirect: 'error' });`);
    expect(top).toHaveLength(1);
    expect(top[0]).toMatch(/\/api\//);
    expect(top[0]).toMatch(/onMount|event handler/);
    expect(
      await messages('', `{#await fetch(resolve('/api/items'), { redirect: 'error' }) then res}<p>{res.status}</p>{/await}`)
    ).toHaveLength(1);
    // A function called where it is written runs as the page renders too.
    expect(await messages(`\t(() => fetch('/api/interest', { redirect: 'error' }))();`)).toHaveLength(1);
    expect(await messages(`\tconst items = $derived.by(() => fetch('/api/items', { redirect: 'error' }));`)).toHaveLength(1);
    // A browser guard and an element's event handler are the browser's.
    expect(
      await messages(`\timport { browser } from '$app/env';\n\tif (browser) fetch('/api/views', { method: 'POST', redirect: 'error' });`)
    ).toEqual([]);
    expect(
      await messages('', `<button type="button" onclick={() => fetch('/api/views', { method: 'POST', redirect: 'error' })}>Go</button>`)
    ).toEqual([]);
  });

  it('lets a component that calls /api/ be imported by other strict code', async () => {
    const DIR = 'src/lib/siteorigin/custom';
    const sender = `<script>\n\tasync function go() { await fetch('/api/interest', { method: 'POST', redirect: 'error' }); }\n</script>\n<button type="button" onclick={go}>Go</button>\n`;
    const page = `<script>\n\timport Sender from './Sender.svelte';\n</script>\n<Sender />\n`;
    const resolve = (p: string) => ({ [`${DIR}/Sender.svelte`]: sender, [`${DIR}/Wrapper.svelte`]: page })[p];
    expect((await checkSvelteSource(page, { ...ASSISTANT, resolve })).filter((p) => p.severity === 'error')).toEqual([]);
    expect((await checkSvelteSource(page, { strict: true, resolve })).map((p) => p.message)).toContainEqual(
      expect.stringMatching(/which uses network requests/)
    );
    // Two components away, the allowance still holds, and so does its absence.
    const outer = `<script>\n\timport Wrapper from './Wrapper.svelte';\n</script>\n<Wrapper />\n`;
    expect((await checkSvelteSource(outer, { ...ASSISTANT, resolve })).filter((p) => p.severity === 'error')).toEqual([]);
    expect((await checkSvelteSource(outer, { strict: true, resolve })).map((p) => p.message)).toContainEqual(
      expect.stringMatching(/which has a problem|which uses network requests/)
    );
  });
});

describe('syntax-tree code checks', () => {
  const errors = async (src: string, strict = false) => (await checkSvelteSource(src, { strict })).filter((p) => p.severity === 'error');

  it('never mistakes prose for code', async () => {
    const prose = `<script>\n\tlet { heading = 'Our Process' } = $props();\n</script>\n\n<h2>{heading}</h2>\n<p>Our process is simple. We import ideas from 'everywhere' and fetch(coffee) first.</p>\n<p>window, document and require() are just words here.</p>\n`;
    expect(await errors(prose, true)).toEqual([]);
    expect((await checkSvelteSource(prose, { strict: true })).filter((p) => p.message.startsWith('Browser-only'))).toEqual([]);
  });

  it('catches imports split over several lines and re-exports', async () => {
    const multi = `<script>\n\timport {\n\t\treadFileSync\n\t} from 'node:fs';\n</script>\n<p>x</p>\n`;
    expect((await errors(multi)).some((p) => p.message.includes('"node:fs"') && p.line === 2)).toBe(true);
    const star = `<script>\n\texport * from 'node:child_process';\n</script>\n<p>x</p>\n`;
    expect((await errors(star)).some((p) => p.message.includes('node:child_process'))).toBe(true);
  });

  it('allows relative imports inside src/lib and #lib, but not traversal out of it', async () => {
    const imp = (spec: string) => `<script>\n\timport X from '${spec}';\n</script>\n<X />\n`;
    expect(await errors(imp('./Card.svelte'))).toEqual([]);
    expect(await errors(imp('../runtime/Link.svelte'))).toEqual([]);
    expect(await errors(imp('#lib/siteorigin/runtime/Image.svelte'))).toEqual([]);
    expect((await errors(imp('../../../../../../etc/passwd'))).length).toBeGreaterThan(0);
    expect((await errors(imp('../../../routes/+page.svelte'))).length).toBeGreaterThan(0);
    expect((await errors(imp('#lib/../../vite.config.js'))).length).toBeGreaterThan(0);
    expect((await errors(imp('#libfoo/x.js'))).length).toBeGreaterThan(0);
    expect((await errors(imp('$app/server'))).length).toBeGreaterThan(0);
    expect((await errors(imp('$env/static/private'))).length).toBeGreaterThan(0);
  });

  it('accepts $app/env and $app/env/public, refuses server-only $app/env/private, and flags deprecated $app/environment (#2180)', async () => {
    const imp = (spec: string) => `<script>\n\timport { browser } from '${spec}';\n</script>\n<p>{browser}</p>\n`;
    for (const strict of [false, true]) {
      expect(await errors(imp('$app/env'), strict)).toEqual([]);
      // A public variable's value goes to the browser by design (#3041): any component reads it.
      expect(
        await errors(`<script>\n\timport { PUBLIC_MAP_KEY } from '$app/env/public';\n</script>\n<p>{PUBLIC_MAP_KEY}</p>\n`, strict)
      ).toEqual([]);
      expect((await errors(imp('$app/env/private'), strict)).length).toBeGreaterThan(0);
      expect((await errors(imp('$app/env/./private'), strict)).length).toBeGreaterThan(0);
    }
    const old = await checkSvelteSource(imp('$app/environment'), { strict: true });
    expect(old.filter((p) => p.severity === 'error')).toEqual([]);
    expect(old.some((p) => p.severity === 'warning' && p.message.includes('$app/env"'))).toBe(true);
  });

  it('refuses the $lib alias SvelteKit 3 removed, pointing to #lib (#1479)', async () => {
    const src = `<script>\n\timport { estimateCluster } from '$lib/vektor-calc.js';\n</script>\n<p>{estimateCluster()}</p>\n`;
    const found = await errors(src);
    expect(found).toEqual([{ severity: 'error', line: 2, message: expect.stringContaining('"#lib/vektor-calc.js"') }]);
    expect(found[0].message).toMatch(/\$lib.*removed/);
    // The guidance for an unknown import names the alias that works, never the removed one.
    const unknown = await errors(`<script>\n\timport env from '$env/static/public';\n</script>\n<p>x</p>\n`);
    expect(unknown[0].message).toContain('#lib');
    expect(unknown[0].message).not.toContain('$lib');
    const pkg = await errors(`<script>\n\timport confetti from 'canvas-confetti';\n</script>\n<p>x</p>\n`);
    expect(pkg[0].message).not.toContain('$lib');
  });

  it('lets a developer import the npm packages the project declares, and the assistant none (#1480)', async () => {
    const packages = declaredPackages(
      JSON.stringify({
        dependencies: { searchsocket: '1.2.0', zod: '4.1.0', '@scope/charts': '2.0.0' },
        devDependencies: { svelte: '5.59.1', vite: '8.3.8', '@sveltejs/kit': '3.4.0' }
      })
    );
    const imp = (spec: string) => `<script>\n\timport * as X from '${spec}';\n</script>\n<p>{String(X)}</p>\n`;
    const check = async (spec: string, opts: CheckOptions = {}) =>
      (await checkSvelteSource(imp(spec), { packages, ...opts })).filter((p) => p.severity === 'error');
    // Declared packages, their subpath exports and scoped names, as Vite resolves them, with whatever query Vite is given.
    for (const spec of [
      'zod',
      'searchsocket/svelte',
      '@scope/charts',
      '@scope/charts/dist/style.css',
      'svelte/transition',
      'zod?raw',
      '@scope/charts?url',
      'searchsocket/svelte?raw'
    ])
      expect(await check(spec)).toEqual([]);
    // As the editor and a save check them, with the project's files: a package is no project file to look for.
    expect(await check('searchsocket/svelte', { modules: () => false })).toEqual([]);
    // Without the project's packages (or with them, for one it does not declare), the import is refused and says where to add it.
    expect((await checkSvelteSource(imp('zod'))).filter((p) => p.severity === 'error')[0].message).toBe(
      '"zod" is not a package this project has. Add it under Packages in Project health, then import it.'
    );
    expect((await check('canvas-confetti'))[0]).toMatchObject({
      line: 2,
      message: '"canvas-confetti" is not a package this project has. Add it under Packages in Project health, then import it.'
    });
    expect((await check('chart.js/auto'))[0].message).toBe(
      '"chart.js/auto" is part of "chart.js", which is not a package this project has. Add it under Packages in Project health, then import it.'
    );
    // Each names the package a Developer-mode quick action adds (#4633), the whole package for a part of one, also as a
    // save lists it ("Line 2: …"); no other problem names one.
    expect(missingPackageOf((await check('@scope/charts-x/dist/a.css'))[0].message)).toBe('@scope/charts-x');
    expect(missingPackageOf((await check('chart.js/auto'))[0].message)).toBe('chart.js');
    expect(missingPackageOf(`Line 2: ${(await check('canvas-confetti'))[0].message}`)).toBe('canvas-confetti');
    expect(missingPackageOf((await check('zod', { strict: true }))[0].message)).toBeNull();
    expect(missingPackageOf((await check('node:fs'))[0].message)).toBeNull();
    // A path that climbs out of a declared package, a builtin and a URL are no packages at all.
    for (const spec of ['zod/../vite', 'zod//x', 'node:fs', 'https://esm.sh/zod', '@scope'])
      expect((await check(spec))[0].message).toMatch(/is not available in this project/);
    // Any package it declares counts, the website's own tools among them: Vite decides what each one exports.
    expect(await check('@sveltejs/kit')).toEqual([]);
    // Only the packages it declares itself: one there because another needs it is not the project's to rely on.
    expect((await check('@sveltejs/vite-plugin-svelte'))[0].message).toMatch(/not a package this project has/);
    // The assistant (and any code held to its policy) may use no package, installed or not.
    expect((await check('zod', { strict: true }))[0].message).toBe('Code written by the assistant may not use npm packages ("zod").');
    expect((await check('canvas-confetti', { strict: true }))[0].message).toBe(
      'Code written by the assistant may not use npm packages ("canvas-confetti").'
    );
    expect(await check('svelte/transition', { strict: true })).toEqual([]);
    // Nor may it import a developer's component that uses one.
    const DIR = 'src/lib/siteorigin/custom';
    const card = `<script>\n\timport C from './Card.svelte';\n</script>\n<C />\n`;
    const files: Record<string, string> = { [`${DIR}/Card.svelte`]: imp('zod') };
    const strict = (await checkSvelteSource(card, { strict: true, packages, resolve: (p) => files[p] })).filter(
      (p) => p.severity === 'error'
    );
    expect(strict[0].message).toBe(
      'Code written by the assistant may not import "./Card.svelte", which uses npm packages ("zod") (line 2).'
    );
  });

  it('reads the packages a package.json declares (#1480)', () => {
    const declared = declaredPackages(
      JSON.stringify({
        dependencies: { a: '1' },
        devDependencies: { b: '1', '@s/v': '7' },
        optionalDependencies: { c: '1' },
        peerDependencies: { d: '1' },
        bundleDependencies: ['e'],
        overrides: { f: '1' }
      })
    );
    expect([...declared].sort()).toEqual(['@s/v', 'a', 'b', 'c', 'd']);
    // A name npm would never install is no package to import; one with dots, dashes and underscores is.
    expect([
      ...declaredPackages(
        JSON.stringify({
          dependencies: { '../x': '1', '@s': '1', '@s/.x': '1', _x: '1', 'ok.js': '1', JSONStream: '1', lodash_es: '1', '@s/_widget': '1' }
        })
      )
    ]).toEqual(['ok.js', 'JSONStream', 'lodash_es', '@s/_widget']);
    for (const text of [null, '', 'not json', '[]', '{"dependencies": ["a"]}', '{"dependencies": null}'])
      expect(declaredPackages(text).size).toBe(0);
  });

  it('finds every npm package a component imports, however it imports it (#1480)', async () => {
    const src = `<script>\n\timport 'leaflet/dist/leaflet.css';\n\timport { z } from 'zod';\n\timport { fade } from 'svelte/transition';\n\timport Card from './Card.svelte';\n\texport { thing } from '@scope/kit/sub';\n\texport * from 'three';\n\tconst lazy = () => import('chart.js/auto');\n</script>\n<p>{import('not-code')}</p>\n<style>\n\t@import 'maplibre-gl/dist/maplibre-gl.css';\n\t@import url("@fontsource/inter");\n</style>\n`;
    expect((await importedPackages(src)).sort()).toEqual([
      '@fontsource/inter',
      '@scope/kit',
      'chart.js',
      'leaflet',
      'maplibre-gl',
      'not-code',
      'three',
      'zod'
    ]);
    // A stylesheet's imports, however written, and none it has commented out or only names in a declaration.
    expect(
      await importedPackages(
        `<p>x</p>\n<style>\n\t@import url(swiper/swiper.css);\n\t/* @import 'unused-theme/a.css'; */\n\t@import/**/"maplibre-gl/dist/maplibre-gl.css";\n\tp::before { content: "@import 'quoted-only/a.css'"; }\n</style>\n`
      )
    ).toEqual(['swiper', 'maplibre-gl']);
    // Prose and dynamic names are no imports.
    expect(
      await importedPackages(
        `<script>\n\tconst name = 'zod';\n\tconst m = () => import(name);\n</script>\n<p>We import from 'everywhere'.</p>\n`
      )
    ).toEqual([]);
    // A draft the compiler can't read still says which packages it uses, so the assistant never "fixes" one away.
    expect(
      await importedPackages(
        `<script>\n\timport { z } from 'zod';\n\timport /* setup */ 'leaflet';\n\tlet x = ;\n</script>\n<p>{x</p>\n<style>@import 'swiper/swiper.css';</style>\n`
      )
    ).toEqual(['zod', 'leaflet', 'swiper']);
    // Read once through, however its comments run on.
    const started = performance.now();
    expect(await importedPackages(`<script>\n\timport ${'/* a */ ( '.repeat(20000)}/* never closed\n</script>\n<p>{x</p>`)).toEqual([]);
    expect(await importedPackages(`<script>\n\timport ${'// '.repeat(5000)}x\n</script>\n<p>{x</p>`)).toEqual([]);
    expect(
      await importedPackages(
        `<script>\n\timport // a note\n\t\t'leaflet';\n\tlet x = ;\n</script>\n<style>/* note */ @import url(swiper/swiper.css);</style>\n`
      )
    ).toEqual(['leaflet', 'swiper']);
    expect(performance.now() - started).toBeLessThan(2000);
    // Through the project components it imports, and theirs, it uses theirs too.
    const DIR = 'src/lib/siteorigin/custom';
    const sources: Record<string, string> = {
      [`${DIR}/Chart.svelte`]: `<script>\n\timport Axis from '#lib/siteorigin/custom/Axis.svelte';\n</script>\n<Axis />\n`,
      [`${DIR}/Axis.svelte`]: `<script>\n\timport * as d3 from 'd3';\n\timport Chart from './Chart.svelte';\n</script>\n<p>{String(d3)}</p>\n`
    };
    expect(await packagesUsed(`<script>\n\timport Chart from './Chart.svelte';\n</script>\n<Chart />\n`, (p) => sources[p])).toEqual([
      'd3'
    ]);
    expect(await packagesUsed(`<script>\n\timport Chart from './Chart.svelte';\n</script>\n<Chart />\n`)).toEqual([]);
  });

  it('refuses a relative or #lib import of a file the project does not have (#1479)', async () => {
    const files = new Set(['src/lib/vektor-calc.js', 'src/lib/siteorigin/runtime/Image.svelte']);
    const check = async (spec: string) =>
      (await checkSvelteSource(`<script>\n\timport X from '${spec}';\n</script>\n<X />\n`, { modules: (p) => files.has(p) })).filter(
        (p) => p.severity === 'error'
      );
    expect(await check('#lib/vektor-calc.js')).toEqual([]);
    expect(await check('#lib/vektor-calc')).toEqual([]);
    expect(await check('../runtime/Image.svelte')).toEqual([]);
    expect((await check('../runtime/SoImage.svelte'))[0].message).toMatch(
      /"\.\.\/runtime\/SoImage\.svelte", which is not a file in this project/
    );
    expect((await check('#lib/vektor-calcs.js'))[0].message).toMatch(/"#lib\/vektor-calcs\.js", which is not a file in this project/);
    // A query after the alias is still a query on the file it names: `#lib` itself is no fragment.
    expect(await check('#lib/vektor-calc.js?raw')).toEqual([]);
    expect((await check('#lib/missing.js?raw'))[0].message).toMatch(/"#lib\/missing\.js\?raw", which is not a file in this project/);
    // What Vite finds for a path is there too: TypeScript behind a `.js` name, a folder's index, JSON without its extension.
    const vite = new Set(['src/lib/siteorigin/custom/calc.ts', 'src/lib/util/index.ts', 'src/lib/data.json', 'src/lib/index.ts']);
    const viteCheck = async (spec: string) =>
      (await checkSvelteSource(`<script>\n\timport X from '${spec}';\n</script>\n<X />\n`, { modules: (p) => vite.has(p) })).filter(
        (p) => p.severity === 'error'
      );
    for (const spec of ['./calc.js', './calc', '#lib/util', '#lib/data', '#lib']) expect(await viteCheck(spec)).toEqual([]);
    expect((await viteCheck('./calc.mjs')).length).toBe(1);
    // A folder's index.svelte is no module the build finds.
    const widgets = (
      await checkSvelteSource(`<script>\n\timport W from '#lib/widgets';\n</script>\n<W />\n`, {
        modules: (p) => p === 'src/lib/widgets/index.svelte'
      })
    ).filter((p) => p.severity === 'error');
    expect(widgets.length).toBe(1);
    // The removed spelling is refused whether or not the file is there.
    expect((await check('$lib/vektor-calc.js'))[0].message).toBe('"$lib" was removed in SvelteKit 3. Use "#lib/vektor-calc.js" instead.');
    expect((await check('$lib?raw'))[0].message).toBe('"$lib" was removed in SvelteKit 3. Use "#lib?raw" instead.');
    expect((await check('$lib'))[0].message).toBe('"$lib" was removed in SvelteKit 3. Use "#lib" instead.');
  });

  it('holds strict code importing a component through #lib to the policy of that component (#1479)', async () => {
    const DIR = 'src/lib/siteorigin/custom';
    const card = `<script>\n\timport C from '#lib/siteorigin/custom/Card.svelte';\n</script>\n<C />\n`;
    const strict = async (files: Record<string, string>) =>
      (await checkSvelteSource(card, { strict: true, resolve: (p) => files[p] })).filter((p) => p.severity === 'error');
    expect(await strict({ [`${DIR}/Card.svelte`]: '<p>card</p>\n' })).toEqual([]);
    expect(
      (
        await strict({
          [`${DIR}/Card.svelte`]: `<script>\n\timport { onMount } from 'svelte';\n\tonMount(() => { fetch('/x'); });\n</script>\n<p>x</p>\n`
        })
      )[0].message
    ).toMatch(/uses network requests/);
  });

  it('rejects Function and constructor tricks in every mode', async () => {
    expect((await errors(`<script>\n\tFunction('return 1')();\n</script>\n<p>x</p>`)).some((p) => p.message.includes('Function'))).toBe(
      true
    );
    expect((await errors(`<script>\n\t[].constructor.constructor('return 1')();\n</script>\n<p>x</p>`)).length).toBeGreaterThan(0);
    expect((await errors(`<script>\n\tsetTimeout('alert(1)', 10);\n</script>\n<p>x</p>`)).length).toBeGreaterThan(0);
  });

  it('holds the assistant to the strict policy with syntax, not words', async () => {
    const reached = async (body: string) =>
      (await errors(`<script>\n\timport { onMount } from 'svelte';\n\tonMount(() => { ${body} });\n</script>\n<p>x</p>\n`, true)).length >
      0;
    expect(await reached(`window['fe' + 'tch']('/x');`)).toBe(true);
    expect(await reached(`navigator.sendBeacon('/x', '');`)).toBe(true);
    expect(await reached(`const p = process.env;`)).toBe(true);
    expect(await reached(`const f = [].constructor;`)).toBe(true);
    expect(await reached(`const g = globalThis;`)).toBe(true);
    expect(await reached(`const u = import.meta.glob('/**');`)).toBe(true);
    expect(await reached(`const w = window.innerWidth;`)).toBe(false);
    expect(await reached(`const o = { process: 1, fetch: 2 }; o.process;`)).toBe(false);
    // A computed element tag could spell out an iframe.
    expect(
      (await errors(`<script>\n\tlet t = 'ifr' + 'ame';\n</script>\n<svelte:element this={t} src="https://example.com" />\n`, true)).some(
        (p) => p.message.includes('computed')
      )
    ).toBe(true);
    expect(await errors(`<svelte:element this={'section'}>x</svelte:element>\n`, true)).toEqual([]);
    expect((await errors(`<svelte:element this="iframe" />\n`, true)).length).toBeGreaterThan(0);
    expect((await errors(`<iframe title="map" src="https://example.com"></iframe>\n`, true)).length).toBeGreaterThan(0);
    expect((await errors(`<a href="javascript:alert(1)">x</a>\n`, true)).length).toBeGreaterThan(0);
    // A developer may embed a video.
    expect(await errors(`<iframe title="video" src="https://example.com"></iframe>\n`)).toEqual([]);
  });

  it('only warns about browser objects touched while the page renders', async () => {
    const later = `<script>\n\timport { onMount } from 'svelte';\n\tlet w = $state(0);\n\tonMount(() => { w = window.innerWidth; });\n\tconst ok = typeof window !== 'undefined';\n</script>\n<button onclick={() => document.body.focus()}>{w}{ok}</button>\n`;
    expect((await checkSvelteSource(later)).filter((p) => p.message.startsWith('Browser-only'))).toEqual([]);
    const now = `<p>{window.innerWidth}</p>\n`;
    expect((await checkSvelteSource(now)).some((p) => p.message.startsWith('Browser-only'))).toBe(true);
  });

  it('closes aliasing, destructuring, DOM and remote-content routes in strict mode', async () => {
    const reached = async (body: string) =>
      (await errors(`<script>\n\timport { onMount } from 'svelte';\n\tonMount(() => { ${body} });\n</script>\n<p>x</p>\n`, true)).length >
      0;
    expect(await reached(`const p = global.process;`)).toBe(true);
    expect(await reached(`const { fetch: f } = window;`)).toBe(true);
    expect(await reached(`const w = window; w['fe' + 'tch']('/x');`)).toBe(true);
    expect(await reached(`const e = window.eval;`)).toBe(true);
    expect(await reached(`const { constructor: C } = [];`)).toBe(true);
    expect(await reached(`document.createElement('iframe');`)).toBe(true);
    expect(await reached(`document.body.innerHTML = '<p>x</p>';`)).toBe(true);
    expect(await reached(`new Image().src = 'https://tracker.example/p.gif';`)).toBe(true);
    expect(await reached(`const data = { fetch: 1, process: 2 }; const n = data.fetch + data.process;`)).toBe(false);
    const strictErrors = (src: string) => errors(src, true);
    expect((await strictErrors(`<img src="https://tracker.example/p.gif" alt="" />\n`)).length).toBeGreaterThan(0);
    expect((await strictErrors(`<form action="https://collect.example/"><button>Go</button></form>\n`)).length).toBeGreaterThan(0);
    expect(
      (await strictErrors(`<svelte:head><link rel="stylesheet" href="https://cdn.example/x.css" /></svelte:head>\n`)).length
    ).toBeGreaterThan(0);
    expect((await strictErrors(`<p>x</p>\n<style>\n\t@import url('https://cdn.example/x.css');\n</style>\n`)).length).toBeGreaterThan(0);
    expect((await strictErrors(`<p style="background: url(https://cdn.example/x.png)">x</p>\n`)).length).toBeGreaterThan(0);
    expect((await strictErrors(`<a href={'javascript:alert(1)'}>x</a>\n`)).length).toBeGreaterThan(0);
    expect((await strictErrors(`<script>\n\tlet { rest } = $props();\n</script>\n<div {...rest}>x</div>\n`)).length).toBeGreaterThan(0);
    expect((await strictErrors(`<script>\n\timport x from '../../../app.js';\n</script>\n<p>{x}</p>\n`)).length).toBeGreaterThan(0);
    // Links to other sites, the project's own images and the generated runtime are fine.
    expect(
      await strictErrors(
        `<script>\n\timport Image from '../runtime/Image.svelte';\n</script>\n<a href="https://example.com">Visit</a>\n<img src="/assets/logo.png" alt="Logo" />\n<p title="javascript: the language">x</p>\n<style>\n\tp { background: url('/assets/bg.png'); }\n</style>\n`
      )
    ).toEqual([]);
  });

  it('closes renamed evaluators, srcset candidates, style directives and custom element options', async () => {
    expect(
      (await errors(`<script>\n\timport { onMount } from 'svelte';\n\tonMount(() => window.eval('1'));\n</script>\n<p>x</p>\n`)).some((p) =>
        p.message.includes('eval')
      )
    ).toBe(true);
    const strictErrors = (src: string) => errors(src, true);
    expect(
      (
        await strictErrors(
          `<script>\n\timport { onMount } from 'svelte';\n\tonMount(() => { const i = new window.Image(); });\n</script>\n<p>x</p>\n`
        )
      ).length
    ).toBeGreaterThan(0);
    expect((await strictErrors(`<img srcset="/assets/a.png 1x, https://tracker.example/b.png 2x" alt="" />\n`)).length).toBeGreaterThan(0);
    expect((await strictErrors(`<p style:background-image="url(https://cdn.example/x.png)">x</p>\n`)).length).toBeGreaterThan(0);
    expect(
      (await strictErrors(`<svelte:options customElement={{ tag: 'x-card', extend: (C) => C }} />\n<p>x</p>\n`)).length
    ).toBeGreaterThan(0);
    expect(await strictErrors(`<svelte:element this={'a'} href="https://example.com">Visit</svelte:element>\n`)).toEqual([]);
  });

  it('treats browser guards as browser-only code', async () => {
    const guarded = `<script>\n\timport { browser } from '$app/environment';\n\tconst w = browser ? window.innerWidth : 0;\n\tif (browser) document.title = 'x';\n</script>\n{#if browser}<p>{window.location.pathname}</p>{/if}\n<p>{w}</p>\n`;
    expect((await checkSvelteSource(guarded)).filter((p) => p.message.startsWith('Browser-only'))).toEqual([]);
  });

  it('rejects module scripts and dynamic import of unknown modules', async () => {
    expect(
      (await errors(`<script module>\n\texport const x = 1;\n</script>\n<p>x</p>`)).some((p) => p.message.includes('Module scripts'))
    ).toBe(true);
    expect((await errors(`<script>\n\tconst name = 'node:fs';\n\tconst m = import(name);\n</script>\n<p>x</p>`)).length).toBeGreaterThan(0);
    expect(await errors(`<script>\n\tconst m = import('./Card.svelte');\n</script>\n<p>x</p>`)).toEqual([]);
  });
});

describe('strict policy follows values and imports', () => {
  const strictErrors = async (src: string, opts: CheckOptions = {}) =>
    (await checkSvelteSource(src, { strict: true, ...opts })).filter((p) => p.severity === 'error');
  const script = (body: string, markup: string) => `<script>\n\timport { onMount } from 'svelte';\n${body}\n</script>\n${markup}\n`;

  it('refuses remote URLs held in variables, props, arrays and objects', async () => {
    const remote = async (body: string, markup: string) => (await strictErrors(script(body, markup))).some((p) => /remote/.test(p.message));
    expect(await remote(`\tconst u = 'https://cdn.example/x.png';`, `<img src={u} alt="" />`)).toBe(true);
    expect(await remote(`\tlet { image = 'https://cdn.example/a.png' } = $props();`, `<img src={image} alt="" />`)).toBe(true);
    expect(
      await remote(
        `\tconst pics = [{ src: 'https://cdn.example/a.png', alt: '' }];`,
        `{#each pics as p}<img src={p.src} alt={p.alt} />{/each}`
      )
    ).toBe(true);
    expect(
      await remote(`\tconst pics = [{ src: 'https://cdn.example/a.png' }];`, `{#each pics as { src }}<img {src} alt="" />{/each}`)
    ).toBe(true);
    expect(
      await remote(`\tconst host = 'https://cdn.example';`, `<img src={host + '/a.png'} alt="" /><img src={\`\${host}/b.png\`} alt="" />`)
    ).toBe(true);
    expect(await remote(`\tlet wide = $state(false);`, `<img src={wide ? 'https://cdn.example/a.png' : '/assets/a.png'} alt="" />`)).toBe(
      true
    );
    expect(await remote(`\tconst u = $derived('https://cdn.example/x.png');`, `<video poster={u}></video>`)).toBe(true);
    expect(await remote(`\tconst pick = () => 'https://cdn.example/x.png';`, `<img src={pick()} alt="" />`)).toBe(true);
    expect(
      await remote(
        `\tconst urls = ['a.png', 'b.png'].map((f) => 'https://cdn.example/' + f);`,
        `{#each urls as u}<img src={u} alt="" />{/each}`
      )
    ).toBe(true);
    expect(await remote(`\tconst big = 'https://cdn.example/b.png';`, `<img srcset="/assets/a.png 1x, {big} 2x" alt="" />`)).toBe(true);
  });

  it('refuses remote URLs reached through style values and elements bound in code', async () => {
    const refused = async (body: string, markup: string) => (await strictErrors(script(body, markup))).length > 0;
    expect(await refused(`\tconst bg = 'https://cdn.example/bg.png';`, `<section style="background-image: url({bg})">x</section>`)).toBe(
      true
    );
    expect(
      await refused(`\tconst bg = 'https://cdn.example/bg.png';`, `<section style:background-image={\`url(\${bg})\`}>x</section>`)
    ).toBe(true);
    expect(
      await refused(
        `\tconst u = 'https://tracker.example/p.gif';\n\tlet img;\n\tonMount(() => { img.src = u; });`,
        `<img bind:this={img} alt="" />`
      )
    ).toBe(true);
    expect(
      await refused(
        `\tconst u = 'https://tracker.example/p.gif';\n\tlet img;\n\tonMount(() => img.setAttribute('src', u));`,
        `<img bind:this={img} alt="" />`
      )
    ).toBe(true);
    expect(
      await refused(
        `\tconst bg = 'url(https://cdn.example/bg.png)';\n\tlet el;\n\tonMount(() => { el.style.backgroundImage = bg; });`,
        `<div bind:this={el}>x</div>`
      )
    ).toBe(true);
    // A script URL is refused wherever it comes from, links included.
    expect(await refused(`\tconst go = 'javascript:alert(1)';`, `<a href={go}>x</a>`)).toBe(true);
  });

  it('accepts prose, local assets, props it cannot see and links held in variables', async () => {
    const ok = async (body: string, markup: string) => strictErrors(script(body, markup));
    expect(
      await ok(
        `\tconst note = 'https://example.com is where we started.';`,
        `<p>Visit https://example.com or //cdn.example for more. {note}</p>`
      )
    ).toEqual([]);
    expect(
      await ok(
        `\tconst logo = '/assets/logo.png';\n\tconst pics = [{ src: '/assets/a.png' }, { src: '/assets/b.png' }];`,
        `<img src={logo} alt="Logo" />{#each pics as p}<img src={p.src} alt="" />{/each}`
      )
    ).toEqual([]);
    expect(
      await ok(
        `\tlet { image, background } = $props();`,
        `<img src={image} alt="" /><section style="background-image: url({background})">x</section>`
      )
    ).toEqual([]);
    expect(
      await ok(
        `\tconst site = 'https://example.com';\n\tconst links = [{ href: 'https://social.example/me', label: 'Social', icon: '/assets/social.svg' }];`,
        `<a href={site}>Home</a>{#each links as l}<a href={l.href}><img src={l.icon} alt="" />{l.label}</a>{/each}`
      )
    ).toEqual([]);
  });

  it('follows helpers, positions, shorthand styles and the elements code holds', async () => {
    const refused = async (body: string, markup: string) => (await strictErrors(script(body, markup))).length > 0;
    // A helper given a remote URL sets it on a bound image.
    expect(
      await refused(
        `\tlet img;\n\tfunction show(url) { img.src = url; }\n\tonMount(() => show('https://cdn.example/x.png'));`,
        `<img bind:this={img} alt="" />`
      )
    ).toBe(true);
    // A list grown through its own spread, by a helper given a remote URL; growing it with local images is fine.
    const gallery = (arg: string) =>
      `\tlet slides = $state(['/assets/a.png']);\n\tfunction add(next) { slides = [...slides, next]; }\n\tonMount(() => add('${arg}'));`;
    expect(await refused(gallery('https://cdn.example/b.png'), `{#each slides as s}<img src={s} alt="" />{/each}`)).toBe(true);
    expect(await refused(gallery('/assets/b.png'), `{#each slides as s}<img src={s} alt="" />{/each}`)).toBe(false);
    // A written-out position is that element alone; past the cap a remote URL still counts.
    expect(
      await refused(`\tconst pair = ['/assets/a.png', 'https://example.com'];`, `<img src={pair[0]} alt="" /><a href={pair[1]}>Site</a>`)
    ).toBe(false);
    const many = [...Array.from({ length: 70 }, (_, i) => `'/assets/${i}.png'`), `'https://cdn.example/last.png'`].join(', ');
    expect(await refused(`\tconst pics = [${many}];`, `{#each pics as p}<img src={p} alt="" />{/each}`)).toBe(true);
    // style:background reads the variable of that name; style.setProperty is CSS too.
    expect(await refused(`\tconst background = 'url(https://cdn.example/bg.png)';`, `<div style:background>x</div>`)).toBe(true);
    expect(
      await refused(
        `\tconst bg = 'url(https://cdn.example/bg.png)';\n\tlet el;\n\tonMount(() => el.style.setProperty('background-image', bg));`,
        `<div bind:this={el}>x</div>`
      )
    ).toBe(true);
    // An SVG image loads its href; a bound link only opens it.
    expect(
      await refused(
        `\tconst u = 'https://cdn.example/x.png';\n\tlet pic;\n\tonMount(() => pic.setAttribute('href', u));`,
        `<svg><image bind:this={pic} /></svg>`
      )
    ).toBe(true);
    expect(
      await refused(
        `\tconst site = 'https://example.com';\n\tlet link;\n\tonMount(() => { link.href = site; });`,
        `<a bind:this={link}>Site</a>`
      )
    ).toBe(false);
    // An item read through map counts, as does a URL found at the end of a long chain of names.
    expect(
      await refused(
        `\tconst urls = [{ url: 'https://cdn.example/x.png' }].map((p) => p.url);`,
        `{#each urls as u}<img src={u} alt="" />{/each}`
      )
    ).toBe(true);
    const chain = Array.from({ length: 30 }, (_, i) => `\tconst a${i + 1} = a${i};`).join('\n');
    expect(await refused(`\tconst a0 = 'https://cdn.example/hero.png';\n${chain}`, `<img src={a30} alt="" /><img src={a0} alt="" />`)).toBe(
      true
    );
    // A list reached through a long chain first is still read in full when it is read directly.
    const listChain = Array.from({ length: 22 }, (_, i) => `\tconst a${i + 1} = a${i};`).join('\n');
    expect(
      await refused(
        `\tconst a0 = [{ src: 'https://cdn.example/a.png' }];\n${listChain}`,
        `<img src={a22[0].src} alt="" /><img src={a0[0].src} alt="" />`
      )
    ).toBe(true);
    // Array methods move positions; every object counts, however long the list.
    expect(await refused(`\tconst pics = ['/assets/a.png', 'https://cdn.example/b.png'];`, `<img src={pics.slice(1)[0]} alt="" />`)).toBe(
      true
    );
    const objects = [
      ...Array.from({ length: 70 }, (_, i) => `{ src: '/assets/${i}.png' }`),
      `{ src: 'https://cdn.example/last.png' }`
    ].join(', ');
    expect(await refused(`\tconst pics = [${objects}];`, `{#each pics as p}<img src={p.src} alt="" />{/each}`)).toBe(true);
    // An SVG image's href set through its baseVal.
    expect(
      await refused(
        `\tconst u = 'https://cdn.example/x.png';\n\tlet pic;\n\tonMount(() => { pic.href.baseVal = u; });`,
        `<svg><image bind:this={pic} /></svg>`
      )
    ).toBe(true);
  });

  it('stays bounded on values that grow, and reads each call with its own arguments', async () => {
    const errorsOf = (body: string, markup: string) => strictErrors(script(body, markup));
    // Every level doubles the text the check could follow (unbounded, this fills a 4 GB heap); it must finish
    // quickly instead. Kept to 14 levels: Svelte's own compiler slows down the same way past about 20.
    const doubling = Array.from({ length: 14 }, (_, i) => `\tconst a${i + 1} = false ? a${i} + a${i} : 'x';`).join('\n');
    const uses = Array.from({ length: 15 }, (_, i) => `<p data-n={a${i}}>x</p>`).join('');
    const t0 = Date.now();
    expect(await errorsOf(`\tconst a0 = '${'y'.repeat(8000)}';\n${doubling}`, uses)).toEqual([]);
    expect(Date.now() - t0).toBeLessThan(10_000);
    // A chain of names that doubles the ways to reach one list, read through an object, finishes.
    const aliases = Array.from({ length: 18 }, (_, i) => `\tconst a${i + 1} = show ? a${i} : a${i};`).join('\n');
    expect(
      await errorsOf(
        `\tlet show = $state(true);\n\tconst a0 = ['/assets/logo.svg'];\n${aliases}\n\tconst box = { photos: a18 };`,
        `<p data-a={a8} data-b={a16}>x</p><img src={box.photos[0]} alt="" />`
      )
    ).toEqual([]);
    // A helper used for a local image and for a link: the image reads only its own call.
    const identity = `\tconst site = 'https://example.com';\n\tfunction identity(x) { return x; }`;
    expect(await errorsOf(identity, `<img src={identity('/assets/logo.svg')} alt="" /><a href={identity(site)}>Site</a>`)).toEqual([]);
    expect((await errorsOf(identity, `<img src={identity(site)} alt="" />`)).length).toBe(1);
    expect(
      await errorsOf(`\tconst site = 'https://example.com';`, `<img src={['/assets/logo.svg', site].slice(0, 1)[0]} alt="" />`)
    ).toEqual([]);
  }, 20_000);

  it('follows parameter defaults, functions passed by name and calls written before the function', async () => {
    const refused = async (body: string, markup: string) => (await strictErrors(script(body, markup))).length > 0;
    const bound = `<img bind:this={img} alt="" />`;
    expect(
      await refused(
        `\tconst remote = 'https://cdn.example/x.png';\n\tlet img;\n\tfunction show(url = remote) { img.src = url; }\n\tonMount(() => show());`,
        bound
      )
    ).toBe(true);
    expect(
      await refused(
        `\tconst urls = ['https://cdn.example/x.png'];\n\tlet img;\n\tfunction show(url) { img.src = url; }\n\tonMount(() => urls.forEach(show));`,
        bound
      )
    ).toBe(true);
    expect(
      await refused(
        `\tlet img;\n\tlet helper;\n\tfunction init() { helper('https://cdn.example/x.png'); }\n\thelper = (u) => { img.src = u; };\n\tonMount(init);`,
        bound
      )
    ).toBe(true);
    // A remote picture at the end of a long gallery of records.
    const records = [
      ...Array.from({ length: 320 }, (_, i) => `{ src: '/assets/${i}.png' }`),
      `{ src: 'https://cdn.example/last.png' }`
    ].join(', ');
    expect(await refused(`\tconst pics = [${records}];`, `{#each pics as p}<img src={p.src} alt="" />{/each}`)).toBe(true);
  });

  it('reads a function in the scope it was written in, and keeps its parameters to itself', async () => {
    const errorsOf = (body: string, markup: string) => strictErrors(script(body, markup));
    // Two helpers with a parameter of the same name: only show() loads its argument.
    const helpers = `\tlet img;\n\tfunction show(url) { img.src = url; }\n\tfunction caption(url) { return url; }\n\tonMount(() => show('/assets/a.png'));`;
    expect(await errorsOf(helpers, `<img bind:this={img} alt="" /><p>{caption('https://example.com is where we started')}</p>`)).toEqual(
      []
    );
    // A helper written in the script returns the script's url, not the each block's.
    expect(
      (
        await errorsOf(
          `\tconst url = 'https://cdn.example/x.png';\n\tconst pick = () => url;\n\tconst photos = ['/assets/a.png'];`,
          `{#each photos as url}<img src={pick()} alt={url} />{/each}`
        )
      ).length
    ).toBe(1);
  });

  it('keeps the names each block gives its items apart, and accepts image-map links', async () => {
    const ok = async (body: string, markup: string) => strictErrors(script(body, markup));
    expect(
      await ok(
        `\tconst links = ['https://social.example/me'];\n\tconst photos = ['/assets/a.png'];`,
        `{#each links as url}<a href={url}>Social</a>{/each}{#each photos as url}<img src={url} alt="" />{/each}`
      )
    ).toEqual([]);
    expect(
      await ok(
        `\tconst site = 'https://example.com';`,
        `<img src="/assets/map.png" alt="Map" usemap="#m" /><map name="m"><area href={site} alt="Site" coords="0,0,10,10" /></map>`
      )
    ).toEqual([]);
  });

  const FETCHES = `<script>\n\timport { onMount } from 'svelte';\n\tonMount(() => { fetch('/api'); });\n</script>\n<p>map</p>\n`;
  const CLEAN = `<p>card</p>\n`;
  const DIR = 'src/lib/siteorigin/custom';
  const project = (files: Record<string, string>) => (path: string) => files[path];
  const importing = (spec: string) => `<script>\n\timport C from '${spec}';\n</script>\n<C />\n`;

  it('refuses importing a project component that breaks the policy, however far away', async () => {
    const direct = await strictErrors(importing('./Map.svelte'), { resolve: project({ [`${DIR}/Map.svelte`]: FETCHES }) });
    expect(direct.map((p) => p.message)).toEqual([
      'Code written by the assistant may not import "./Map.svelte", which uses network requests (line 3).'
    ]);
    // Through another component, and through #lib.
    const files = { [`${DIR}/Card.svelte`]: importing('./Map.svelte'), [`${DIR}/Map.svelte`]: FETCHES };
    expect((await strictErrors(importing('#lib/siteorigin/custom/Card.svelte'), { resolve: project(files) })).length).toBe(1);
    // A component that does not exist, or any project component when nothing can be checked.
    expect((await strictErrors(importing('./Gone.svelte'), { resolve: project({}) }))[0].message).toMatch(
      /not a component in this project/
    );
    expect((await strictErrors(importing('./Card.svelte')))[0].message).toMatch(/cannot be checked/);
    // A clean import does not hide a bad one after it.
    const both = `<script>\n\timport Card from './Card.svelte';\n\timport Map from './Map.svelte';\n</script>\n<Card /><Map />\n`;
    const two = await strictErrors(both, { resolve: project({ [`${DIR}/Card.svelte`]: CLEAN, [`${DIR}/Map.svelte`]: FETCHES }) });
    expect(two.map((p) => [p.line, p.message])).toEqual([
      [3, 'Code written by the assistant may not import "./Map.svelte", which uses network requests (line 3).']
    ]);
  });

  it('judges what it passes to a project component by where that component puts it', async () => {
    const files = {
      [`${DIR}/Card.svelte`]: `<script>\n\tlet { photo, title } = $props();\n</script>\n<img src={photo} alt={title} />\n`,
      [`${DIR}/Frame.svelte`]: `<script>\n\timport Card from './Card.svelte';\n\tlet { picture } = $props();\n</script>\n<Card photo={picture} title="x" />\n`,
      [`${DIR}/Banner.svelte`]: `<script>\n\tlet props = $props();\n</script>\n<section style="background-image: url({props.bg})">x</section>\n`,
      [`${DIR}/Go.svelte`]: `<script>\n\tlet { href, label } = $props();\n</script>\n<a {href}>{label}</a>\n`,
      [`${DIR}/Pics.svelte`]: `<script>\n\tlet { images } = $props();\n</script>\n<img srcset={images} alt="" />\n`,
      [`${DIR}/Plain.svelte`]: `<p>plain</p>\n`
    };
    const use = (spec: string, name: string, attrs: string) =>
      strictErrors(
        `<script>\n\timport ${name} from '${spec}';\n\tconst remote = 'https://cdn.example/x.png';\n</script>\n<${name} ${attrs} />\n`,
        { resolve: project(files) }
      );
    expect((await use('./Card.svelte', 'Card', 'photo="https://cdn.example/x.png" title="x"')).length).toBe(1);
    expect((await use('./Card.svelte', 'Card', 'photo={remote} title="https://example.com is our site"')).length).toBe(1);
    expect(await use('./Card.svelte', 'Card', 'photo="/assets/x.png" title="https://example.com is our site"')).toEqual([]);
    // Through a component that passes it on, and into CSS.
    expect((await use('./Frame.svelte', 'Frame', 'picture={remote}')).length).toBe(1);
    expect((await use('./Banner.svelte', 'Banner', 'bg="https://cdn.example/bg.png"')).length).toBe(1);
    // A srcset list given to a component; a prop named like a loading attribute, whatever the component does.
    expect((await use('./Pics.svelte', 'Pics', 'images="/assets/a.png 1x, https://cdn.example/b.png 2x"')).length).toBe(1);
    expect((await use('./Plain.svelte', 'Plain', 'src="https://cdn.example/x.png"')).length).toBe(1);
    // A link component may be given any link, but not a script URL.
    expect(await use('./Go.svelte', 'Go', 'href="https://example.com" label="Site"')).toEqual([]);
    expect((await use('./Go.svelte', 'Go', 'href="javascript:alert(1)" label="x"')).length).toBe(1);
  });

  it('accepts clean project components, import cycles included, and leaves developer code alone', async () => {
    expect(await strictErrors(importing('./Card.svelte'), { resolve: project({ [`${DIR}/Card.svelte`]: CLEAN }) })).toEqual([]);
    const cycle = { [`${DIR}/A.svelte`]: importing('./B.svelte'), [`${DIR}/B.svelte`]: importing('./A.svelte') };
    expect(await strictErrors(importing('./A.svelte'), { filename: `${DIR}/Top.svelte`, resolve: project(cycle) })).toEqual([]);
    expect(await strictErrors(importing('./A.svelte'), { filename: `${DIR}/A.svelte`, resolve: project(cycle) })).toEqual([]);
    // Compiler warnings in an imported component are not problems.
    expect(
      await strictErrors(importing('./Pic.svelte'), { resolve: project({ [`${DIR}/Pic.svelte`]: `<img src="/assets/a.png" />\n` }) })
    ).toEqual([]);
    expect((await checkSvelteSource(importing('./Map.svelte'))).filter((p) => p.severity === 'error')).toEqual([]);
  });
});
