import { describe, expect, it } from "vitest";
import { rowFieldSchemas } from "@shared/collection-rows";

const collection = (pages?: { detail?: boolean }) =>
  ({
    settings: {
      id: "team",
      name: "Team",
      fields: {},
      ...(pages ? { pages } : {}),
    },
  }) as never;

describe("rowFieldSchemas entryLink", () => {
  it("offers the link to the entry page when entries have pages", () => {
    expect(rowFieldSchemas(collection())).toHaveProperty("entryLink");
    expect(rowFieldSchemas(collection({ detail: true }))).toHaveProperty(
      "entryLink",
    );
  });
  it("omits it for a record-only collection", () => {
    const fields = rowFieldSchemas(collection({ detail: false }));
    expect(fields).not.toHaveProperty("entryLink");
    expect(fields).toHaveProperty("id");
  });
});
