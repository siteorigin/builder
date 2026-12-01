import { describe, expect, it } from "vitest";
import { createStarterState } from "@catalogue/starters";
import { applyOperations, assetUsages } from "@engine/apply";
import { assetPlaceLabel, assetPlaces } from "@engine/asset-places";

const photo = {
  id: "a_photo0001",
  name: "p01-archive",
  file: "static/assets/p01-archive-1a2b.png",
  mime: "image/png",
  bytes: 1000,
  width: 1200,
  height: 800,
  hash: "h",
  kind: "image" as const,
  createdAt: "2026-01-01T00:00:00Z",
};

describe("assetPlaces (#2838)", () => {
  it("names each place an image is used, as many as the engine counts", () => {
    const s0 = createStarterState("business", "Test", false);
    const home = s0.pages[s0.site.homePageId];
    const s = applyOperations(s0, [
      { type: "asset.add", asset: photo },
      {
        type: "instance.setProp",
        owner: { kind: "page", id: home.id },
        nodeId: home.rootIds[0],
        prop: "image",
        value: { assetId: photo.id, alt: "Archive" },
      },
      { type: "page.update", pageId: home.id, socialImage: photo.id },
      { type: "site.update", favicon: photo.id },
    ]).state;
    const places = assetPlaces(s, photo.id);
    expect(places.reduce((n, p) => n + p.count, 0)).toBe(
      assetUsages(s)[photo.id],
    );
    expect(places.map(assetPlaceLabel)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(
          new RegExp(`^the "${home.title}" page \\(/\\): `),
        ),
        `the "${home.title}" page (/): its sharing image`,
        "the site: its browser tab icon",
      ]),
    );
    // The same places give the same keys in another revision.
    expect(assetPlaces(structuredClone(s), photo.id).map((p) => p.key)).toEqual(
      places.map((p) => p.key),
    );
    expect(assetPlaces(s, "a_missing")).toEqual([]);
  });
});
