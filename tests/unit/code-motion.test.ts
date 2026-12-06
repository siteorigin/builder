/**
 * The code check's warnings about the assistant's motion (#3512): code that animates with no reduced-motion path, and
 * code that hides content until a script shows it. Both are warnings, only under the strict policy the assistant's
 * code is held to, and code that uses the motion helpers (runtime/motion.js) as they are meant raises neither.
 */
import { describe, expect, it } from 'vitest';
import { checkSvelteSource } from '../../src/main/codecheck';

const motion = async (source: string, strict = true) => (await checkSvelteSource(source, { strict })).filter((p) => p.code);
const codes = async (source: string, strict = true) => (await motion(source, strict)).map((p) => p.code);

/** A hero whose parts come in one after another with the helpers: the way the guidance teaches it. */
const SEQUENCED_HERO = `<script>
\timport { reveal, revealWords } from '../runtime/motion.js';
\tlet { heading = 'Quiet rooms by the sea', intro = 'Six cabins, one long shore.' } = $props();
</script>

<section class="hero">
\t<h1 use:revealWords>{heading}</h1>
\t<p use:reveal={{ effect: 'fade', delay: 1 }}>{intro}</p>
\t<a href="/book/" use:reveal={{ delay: 2 }}>Book a stay</a>
</section>

<style>
\t.hero { display: grid; gap: 1rem; }
\ta { transition: color 0.2s ease; }
\ta:hover { color: var(--so-color-brand, teal); }
</style>
`;

describe('motion warnings for the assistant’s code (#3512)', () => {
  it('raises none for a hero sequenced with the motion helpers, or a hover that only changes colour', async () => {
    expect(await motion(SEQUENCED_HERO)).toEqual([]);
  });

  it('warns about a Svelte transition with no reduced-motion path, at its line, and only under the strict policy', async () => {
    const source = `<script>\n\timport { fly } from 'svelte/transition';\n\tlet { open = false } = $props();\n</script>\n\n{#if open}\n\t<p transition:fly={{ y: 12 }}>Hello</p>\n{/if}\n`;
    const found = await motion(source);
    expect(found).toEqual([expect.objectContaining({ severity: 'warning', code: 'MOTION_UNGUARDED', line: 7 })]);
    expect(found[0].message).toContain("from '../runtime/motion.js'");
    expect(found[0].message).toContain('prefers-reduced-motion: reduce');
    // A developer's own code is theirs: the Source editor's check says nothing of it.
    expect(await motion(source, false)).toEqual([]);
    // Importing a transition without using it moves nothing.
    expect(await motion(`<script>\n\timport { fly } from 'svelte/transition';\n</script>\n<p>Hi</p>\n`)).toEqual([]);
  });

  it('takes prefersReducedMotion read where the motion is, a matchMedia query or an instant transition as its path', async () => {
    const read = `<script>\n\timport { fly } from 'svelte/transition';\n\timport { prefersReducedMotion } from 'svelte/motion';\n\tlet { open = false } = $props();\n</script>\n\n{#if open}\n\t<p transition:fly={{ y: prefersReducedMotion.current ? 0 : 12 }}>Hello</p>\n{/if}\n`;
    expect(await codes(read)).toEqual([]);
    // Imported but never read, it stops nothing.
    const unread = read.replace('prefersReducedMotion.current ? 0 : 12', '12');
    expect(await codes(unread)).toEqual(['MOTION_UNGUARDED']);
    const media = `<script>\n\tlet el = $state();\n\t$effect(() => {\n\t\tif (matchMedia('(prefers-reduced-motion: reduce)').matches) return;\n\t\tel.animate([{ opacity: 0 }, { opacity: 1 }], 400);\n\t});\n</script>\n<p bind:this={el}>Hi</p>\n`;
    expect(await codes(media)).toEqual([]);
    expect(await codes(media.replace("\t\tif (matchMedia('(prefers-reduced-motion: reduce)').matches) return;\n", ''))).toEqual([
      'MOTION_UNGUARDED'
    ]);
    expect(
      await codes(
        `<script>\n\timport { fade } from 'svelte/transition';\n\tlet { open = false } = $props();\n</script>\n{#if open}<p transition:fade={{ duration: 0 }}>Hi</p>{/if}\n`
      )
    ).toEqual([]);
    // A query about the screen's width is no reduced-motion path.
    expect(await codes(media.replace('(prefers-reduced-motion: reduce)', '(min-width: 600px)'))).toEqual(['MOTION_UNGUARDED']);
  });

  it('warns about a tween or a spring from svelte/motion that nothing stops', async () => {
    const source = `<script>\n\timport { Tween } from 'svelte/motion';\n\tconst size = new Tween(0, { duration: 400 });\n</script>\n<p style:scale={size.current}>Hi</p>\n`;
    expect(await codes(source)).toEqual(['MOTION_UNGUARDED']);
    for (const [name, made] of [
      ['Spring', 'new Spring(0)'],
      ['spring', 'spring(0)'],
      ['tweened', 'tweened(0)'],
      ['Tween as Eased', 'new Eased(0)']
    ])
      expect(
        await codes(`<script>\n\timport { ${name} } from 'svelte/motion';\n\tconst size = ${made};\n</script>\n<p>Hi</p>\n`),
        name
      ).toEqual(['MOTION_UNGUARDED']);
    // So does a list's own animation as its items move.
    expect(
      await codes(
        `<script>\n\timport { flip } from 'svelte/animate';\n\tlet { items = [] } = $props();\n</script>\n<ul>{#each items as item (item)}<li animate:flip>{item}</li>{/each}</ul>\n`
      )
    ).toEqual(['MOTION_UNGUARDED']);
  });

  it('warns about a CSS animation or a moving transition outside a reduced-motion query, and not inside one', async () => {
    const rule = (css: string) =>
      `<p class="card">Hi</p>\n<style>\n${css}\n@keyframes rise { from { transform: translateY(12px); } }\n</style>\n`;
    expect(await codes(rule('.card { animation: rise 0.6s ease both; }'))).toEqual(['MOTION_UNGUARDED']);
    expect(await codes(rule('.card { transition: transform 0.3s; }\n.card:hover { transform: scale(1.02); }'))).toEqual([
      'MOTION_UNGUARDED'
    ]);
    // Inside a query for those who welcome motion, or stopped again for those who do not.
    expect(await codes(rule('@media (prefers-reduced-motion: no-preference) { .card { animation: rise 0.6s ease both; } }'))).toEqual([]);
    expect(
      await codes(rule('.card { animation: rise 0.6s ease both; }\n@media (prefers-reduced-motion: reduce) { .card { animation: none; } }'))
    ).toEqual([]);
    expect(
      await codes(
        rule(
          '.card { transition: transform 0.3s; }\n.card:hover { transform: scale(1.02); }\n@media (prefers-reduced-motion: reduce) { * { transition: none !important; } }'
        )
      )
    ).toEqual([]);
    // A stop for some other element covers nothing here.
    expect(
      await codes(
        rule('.card { animation: rise 0.6s ease both; }\n@media (prefers-reduced-motion: reduce) { .other { animation: none; } }')
      )
    ).toEqual(['MOTION_UNGUARDED']);
    // Stopped by its own longhand too.
    expect(
      await codes(
        rule('.card { animation: rise 0.6s ease both; }\n@media (prefers-reduced-motion: reduce) { .card { animation-name: none; } }')
      )
    ).toEqual([]);
    // Undoing a transform stops no animation, and an animation written for reduced motion is no path at all.
    expect(
      await codes(rule('.card { animation: rise 0.6s ease both; }\n@media (prefers-reduced-motion: reduce) { .card { transform: none; } }'))
    ).toEqual(['MOTION_UNGUARDED']);
    expect(await codes(rule('@media (prefers-reduced-motion: reduce) { .card { animation: rise 0.6s ease both; } }'))).toEqual([
      'MOTION_UNGUARDED'
    ]);
    // A stop only on paper, or for only one of its animations, leaves the screen moving.
    expect(
      await codes(
        rule('.card { animation: rise 0.6s ease both; }\n@media print and (prefers-reduced-motion: reduce) { .card { animation: none; } }')
      )
    ).toEqual(['MOTION_UNGUARDED']);
    expect(
      await codes(
        rule('.card { animation: rise 0.6s ease both; }\n@media (prefers-reduced-motion: reduce) { .card { animation-name: none, rise; } }')
      )
    ).toEqual(['MOTION_UNGUARDED']);
    // A reduced-motion rule that only recolours it stops nothing, nor does a query any wide screen also meets.
    expect(
      await codes(rule('.card { animation: rise 0.6s ease both; }\n@media (prefers-reduced-motion: reduce) { .card { color: gray; } }'))
    ).toEqual(['MOTION_UNGUARDED']);
    expect(
      await codes(rule('@media (prefers-reduced-motion: no-preference), (min-width: 600px) { .card { animation: rise 0.6s ease both; } }'))
    ).toEqual(['MOTION_UNGUARDED']);
    // The script's guard is not the stylesheet's: prefersReducedMotion read for a label leaves the animation running.
    const guarded = (markup: string) =>
      `<script>\n\timport { prefersReducedMotion } from 'svelte/motion';\n\tconst still = $derived(prefersReducedMotion.current);\n</script>\n${markup}\n<style>\n.card { animation: rise 0.6s ease both; }\n.still { animation: none; }\n@keyframes rise { from { transform: translateY(12px); } }\n</style>\n`;
    expect(await codes(guarded('<p class="card">{still ? "Still" : "Moving"}</p>'))).toEqual(['MOTION_UNGUARDED']);
    expect(await codes(guarded('<p class="card">{prefersReducedMotion.current ? "Still" : "Moving"}</p>'))).toEqual(['MOTION_UNGUARDED']);
    // Markup that switches a class or a block on it, or on a value made from it, is the stylesheet's path.
    expect(await codes(guarded('<p class="card" class:still={prefersReducedMotion.current}>Hi</p>'))).toEqual([]);
    expect(await codes(guarded('<p class="card" class:still>Hi</p>'))).toEqual([]);
    expect(await codes(guarded('{#if !still}<p class="card">Hi</p>{:else}<p>Hi</p>{/if}'))).toEqual([]);
    // So is a class set from a matchMedia query once the page mounts.
    const queried = guarded('<p class="card" class:still>Hi</p>').replace(
      "import { prefersReducedMotion } from 'svelte/motion';\n\tconst still = $derived(prefersReducedMotion.current);",
      "import { onMount } from 'svelte';\n\tlet still = $state(false);\n\tonMount(() => {\n\t\tstill = matchMedia('(prefers-reduced-motion: reduce)').matches;\n\t});"
    );
    expect(queried).toContain('matchMedia');
    expect(await codes(queried)).toEqual([]);
    expect(await codes(queried.replace('class:still', ''))).toEqual(['MOTION_UNGUARDED']);
    // A fade of colour or opacity on hover moves nothing; nor does `all` where nothing moves.
    expect(await codes(rule('.card { transition: opacity 0.2s, color 0.2s; }\n.card:hover { opacity: 0.8; }'))).toEqual([]);
    expect(
      await codes(`<p class="card">Hi</p>\n<style>\n.card { transition: all 0.2s; }\n.card:hover { color: red; }\n</style>\n`)
    ).toEqual([]);
  });

  it('warns about content that only a mounted script brings in, through a block or a class', async () => {
    const mounted = `<script>\n\timport { onMount } from 'svelte';\n\timport { fly } from 'svelte/transition';\n\tlet shown = $state(false);\n\tonMount(() => {\n\t\tshown = true;\n\t});\n</script>\n\n{#if shown}\n\t<h1 in:fly={{ y: 12 }}>Welcome</h1>\n{/if}\n`;
    const found = await motion(mounted);
    expect(found.map((p) => p.code).sort()).toEqual(['MOTION_HIDDEN', 'MOTION_UNGUARDED']);
    expect(await motion(mounted, false)).toEqual([]);
    // A mount handed its function by name, or an observer's answer, gates it all the same.
    expect(
      await codes(
        mounted.replace('onMount(() => {\n\t\tshown = true;\n\t});', 'function show() {\n\t\tshown = true;\n\t}\n\tonMount(show);')
      )
    ).toContain('MOTION_HIDDEN');
    expect(
      await codes(
        mounted.replace('onMount(() => {\n\t\tshown = true;\n\t});', 'const show = () => {\n\t\tshown = true;\n\t};\n\tonMount(show);')
      )
    ).toContain('MOTION_HIDDEN');
    const seen = `<script>\n\timport { fade } from 'svelte/transition';\n\tlet seen = $state(false);\n\tlet box = $state();\n\t$effect(() => {\n\t\tconst io = new IntersectionObserver(([e]) => {\n\t\t\tif (e.isIntersecting) seen = true;\n\t\t});\n\t\tio.observe(box);\n\t});\n</script>\n<div bind:this={box}>\n\t{#if seen}<h2 in:fade>Our work</h2>{/if}\n</div>\n`;
    expect(await codes(seen)).toContain('MOTION_HIDDEN');
    expect(found.find((p) => p.code === 'MOTION_HIDDEN')).toMatchObject({ line: 10 });
    expect(found.find((p) => p.code === 'MOTION_HIDDEN')!.message).toContain('use:reveal');
    // A block an author opens shows nothing hidden from the first paint.
    const toggled = `<script>\n\timport { slide } from 'svelte/transition';\n\timport { prefersReducedMotion } from 'svelte/motion';\n\tlet open = $state(false);\n</script>\n<button onclick={() => (open = !open)}>More</button>\n{#if open}\n\t<p transition:slide={{ duration: prefersReducedMotion.current ? 0 : 200 }}>Details</p>\n{/if}\n`;
    expect(await codes(toggled)).toEqual([]);
    const classed = `<script>\n\tlet ready = $state(false);\n\t$effect(() => {\n\t\tready = true;\n\t});\n</script>\n<div class="intro" class:ready>Hello</div>\n<style>\n.intro { opacity: 0; }\n.intro.ready { opacity: 1; }\n</style>\n`;
    expect(await codes(classed)).toEqual(['MOTION_HIDDEN']);
    // Hidden only for those who ask for reduced motion, or only for those who welcome it, is still hidden without JavaScript.
    expect(
      await codes(classed.replace('.intro { opacity: 0; }', '@media (prefers-reduced-motion: reduce) { .intro { opacity: 0; } }'))
    ).toEqual(['MOTION_HIDDEN']);
    expect(
      await codes(classed.replace('.intro { opacity: 0; }', '@media (prefers-reduced-motion: no-preference) { .intro { opacity: 0; } }'))
    ).toEqual(['MOTION_HIDDEN']);
    // Hidden only once the script has added its class: without JavaScript it shows.
    const armed = classed
      .replace('let ready = $state(false);', 'let ready = $state(false);\n\tlet armed = $state(false);')
      .replace('\t\tready = true;', '\t\tarmed = true;\n\t\trequestAnimationFrame(() => (ready = true));')
      .replace('class:ready>', 'class:armed class:ready>')
      .replace('.intro { opacity: 0; }', '.armed.intro { opacity: 0; }');
    expect(await codes(armed)).toEqual([]);
    // A bare state class an observer adds shows whatever it lands on.
    const bare = `<script>\n\tlet box = $state();\n\t$effect(() => {\n\t\tconst io = new IntersectionObserver(([e]) => e.target.classList.add('visible'));\n\t\tio.observe(box);\n\t});\n</script>\n<div class="reveal" bind:this={box}>Hello</div>\n<style>\n.reveal { opacity: 0; }\n.visible { opacity: 1; }\n</style>\n`;
    expect(await codes(bare)).toEqual(['MOTION_HIDDEN']);
    expect(await codes(bare.replace("classList.add('visible')", "classList.toggle('visible', e.isIntersecting)"))).toEqual([
      'MOTION_HIDDEN'
    ]);
  });

  it('warns about a hand-rolled observer that reveals what the stylesheet hides, but not a hover preview', async () => {
    const observer = `<script>\n\tlet { items = [] } = $props();\n\tlet list = $state();\n\t$effect(() => {\n\t\tconst io = new IntersectionObserver((entries) => {\n\t\t\tfor (const e of entries) if (e.isIntersecting) e.target.classList.add('in');\n\t\t});\n\t\tfor (const li of list.children) io.observe(li);\n\t\treturn () => io.disconnect();\n\t});\n</script>\n<ul bind:this={list}>\n\t{#each items as item}<li>{item}</li>{/each}\n</ul>\n<style>\n\tli { opacity: 0; transform: translateY(12px); transition: opacity 0.5s, transform 0.5s; }\n\tli:global(.in) { opacity: 1; transform: none; }\n</style>\n`;
    const found = await codes(observer);
    expect(found.sort()).toEqual(['MOTION_HIDDEN', 'MOTION_UNGUARDED']);
    // Hidden only until it is pointed at: the visitor's own action shows it, not a script.
    const hover = `<script>\n\tlet { projects = [] } = $props();\n</script>\n<ul>\n\t{#each projects as p}<li class="row"><a href={p.url}>{p.title}</a><img class="preview" src={p.image} alt="" /></li>{/each}\n</ul>\n<style>\n\t.preview { opacity: 0; transition: opacity 0.2s; }\n\t.row:hover .preview, .row:focus-within .preview { opacity: 1; }\n</style>\n`;
    expect(await codes(hover)).toEqual([]);
    // A class a mount adds to something else shows the preview no sooner.
    const beside = hover
      .replace(
        '</script>',
        '\tlet ready = $state(false);\n\t$effect(() => {\n\t\tready = true;\n\t});\n</script>\n<p class="lead" class:ready>Projects</p>'
      )
      .replace('</style>', '\t.lead.ready { opacity: 1; }\n</style>');
    expect(await codes(beside)).toEqual([]);
  });
});
