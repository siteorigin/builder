/** The text properties a marked part shows, read from source so the Inspector can offer them once the part is gone (#2145). */
import { describe, expect, it } from "vitest";
import {
  codePartLinkProps,
  codePartTextProps,
} from "../../src/shared/code-text";

describe("codePartTextProps", () => {
  const src = `{#if has(eyebrow)}<p data-so-text={so_text?.('eyebrow')} class={['hero__eyebrow', so_o?.eyebrow]}>{eyebrow}</p>{/if}
{#if has(heading)}
  <svelte:element data-so-text={so_text?.('heading')} this={headingLevel} class={['hero__heading', so_o?.heading]} onclick={() => a > b}>{heading}</svelte:element>
{/if}
<h2 data-so-part="plain" data-so-text={so_text?.("title")}>x</h2>
<h3 class={so_o?.card} data-so-text={so_text?.('cards.title', c.id)}>y</h3>`;
  it("finds the property a part shows, by class or written part", () => {
    expect(codePartTextProps(src, "heading")).toEqual(["heading"]);
    expect(codePartTextProps(src, "eyebrow")).toEqual(["eyebrow"]);
    expect(codePartTextProps(src, "plain")).toEqual(["title"]);
  });
  it("ignores list fields and unmarked parts", () => {
    expect(codePartTextProps(src, "card")).toEqual([]);
    expect(codePartTextProps(src, "nothing")).toEqual([]);
  });
});

/** The link a marked part goes to, read from source so a button's part offers it beside its label (#3761). */
describe("codePartLinkProps", () => {
  const src = `<div class={['hero__actions', so_o?.actions]}>
  <SoLink data-so-text={so_text?.('primaryLabel')} link={primaryLink} appearance="primary" class={['hero__primary', so_o?.action]}>{primaryLabel}</SoLink>
  <SoLink data-so-text={so_text?.('secondaryLabel')} link={ secondaryLink } appearance="secondary" class={['hero__secondary', so_o?.secondaryAction]}>{secondaryLabel}</SoLink>
</div>
<SoLink {link} data-so-part="more" class={so_o?.action}>More</SoLink>
<a href={plainLink} class={so_o?.plain}>x</a>
<!-- <SoLink link={oldLink} class={so_o?.old}>old</SoLink> -->
{#each cards as card}<SoLink link={card.link} class={so_o?.card}>{card.title}</SoLink>{/each}
{#each items as { itemLink }}<SoLink link={itemLink} class={so_o?.item}>x</SoLink>{/each}
{@const shown = pick(cards)}<SoLink link={shown} class={so_o?.shown}>x</SoLink>`;
  it("finds the property each button part links to, by class or written part", () => {
    expect(codePartLinkProps(src, "action")).toEqual(["primaryLink"]);
    expect(codePartLinkProps(src, "secondaryAction")).toEqual([
      "secondaryLink",
    ]);
    // A written marker names its own part, whatever class it also takes; `{link}` passes the property named link.
    expect(codePartLinkProps(src, "more")).toEqual(["link"]);
  });
  it("ignores wrappers, plain anchors, comments, item fields and names the markup gives a value of its own", () => {
    for (const part of [
      "actions",
      "plain",
      "old",
      "card",
      "item",
      "shown",
      "nothing",
    ])
      expect(codePartLinkProps(src, part)).toEqual([]);
  });
});
