// CAT-01 behaviour 5: the class schema is built once per (bundle tag, slug) and falls back to the
// constant option lists when no rate card or guideline is in force.
import { describe, expect, it, vi } from "vitest";
import type { OptionLists, RateCard, RegulatoryGuideline, TariffBundle } from "@calc-v2/calc-core";
import { DEFAULT_OPTION_LISTS, classSchemas, getClassSchema, type PublishedOptions } from "./schema-endpoint.js";

const guideline = {
  guidelineCode: "TEST-GUIDE", validFrom: "2026-01-01", checksum: "guide-checksum", overrideRules: [], disclosureRules: [],
} as unknown as RegulatoryGuideline;

/** The option lists come from `optionLists`, so the test needs no card rows. */
function bundleWith(ncbPercents: string[]): TariffBundle {
  const optionLists: OptionLists = { ...DEFAULT_OPTION_LISTS, ncbPercents };
  return { rateCard: {} as RateCard, guideline, optionLists };
}

function published(tags: (string | undefined)[], bundles: Record<string, TariffBundle>) {
  let reads = 0;
  const tagOn = vi.fn(async (_on?: string) => tags[Math.min(reads++, tags.length - 1)]);
  const bundleOn = vi.fn(async (_on?: string) => {
    const tag = tags[Math.min(reads - 1, tags.length - 1)];
    const bundle = tag === undefined ? undefined : bundles[tag];
    return tag === undefined || bundle === undefined ? undefined : { tag, bundle };
  });
  const port: PublishedOptions = { tagOn, bundleOn };
  return { port, tagOn, bundleOn };
}

describe("classSchemas", () => {
  it("serves the same ETag for an unchanged tag and builds the bundle once", async () => {
    const { port, tagOn, bundleOn } = published(["tag-a"], { "tag-a": bundleWith(["0", "20"]) });
    const schemaOn = classSchemas(port);
    const first = await schemaOn("private-car");
    const second = await schemaOn("private-car");
    const other = await schemaOn("two-wheeler");
    expect(second.etag).toBe(first.etag);
    expect(second).toBe(first);
    expect(other.etag).not.toBe(first.etag);
    expect(tagOn).toHaveBeenCalledTimes(3);
    expect(bundleOn).toHaveBeenCalledTimes(1);
  });

  it("rebuilds when the tag changes", async () => {
    const { port, bundleOn } = published(["tag-a", "tag-b"], {
      "tag-a": bundleWith(["0", "20"]), "tag-b": bundleWith(["0", "20", "25"]),
    });
    const schemaOn = classSchemas(port);
    const before = await schemaOn("private-car");
    const after = await schemaOn("private-car");
    expect(after.etag).not.toBe(before.etag);
    expect(bundleOn).toHaveBeenCalledTimes(2);
  });

  it("passes the date through to the port", async () => {
    const { port, tagOn, bundleOn } = published(["tag-a"], { "tag-a": bundleWith(["0"]) });
    await classSchemas(port)("private-car", "2024-06-01");
    expect(tagOn).toHaveBeenCalledWith("2024-06-01");
    expect(bundleOn).toHaveBeenCalledWith("2024-06-01");
  });

  it("serves the constant option lists when no card or guideline is in force", async () => {
    const { port, bundleOn } = published([undefined], {});
    const entry = await classSchemas(port)("private-car");
    expect(entry).toEqual(getClassSchema("private-car"));
    expect(bundleOn).not.toHaveBeenCalled();
  });

  it("falls back when the card goes out of force between the tag read and the build", async () => {
    const tagOn = vi.fn(async () => "tag-a");
    const bundleOn = vi.fn(async () => undefined);
    const entry = await classSchemas({ tagOn, bundleOn })("private-car");
    expect(entry).toEqual(getClassSchema("private-car"));
  });

  it("serves the constant option lists without a port", async () => {
    expect(await classSchemas(undefined)("private-car")).toEqual(getClassSchema("private-car"));
  });
});
