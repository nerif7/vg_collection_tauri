import { describe, expect, it } from "vitest";
import {
  EMPTY_SNAPSHOT,
  applyConflictChoices,
  assignIds,
  dropsRemoteEntries,
  entryKey,
  hasDuplicateIds,
  snapshotsEqual,
  threeWayMerge,
} from "../src/sync-merge.ts";
import type { CollectionEntry, SyncSnapshot } from "../src/types.ts";

function entry(cardCode: string, quantity: number, location = "Binder", id?: number): CollectionEntry {
  return { id, cardCode, location, quantity, region: "EN" };
}

function snap(collection: CollectionEntry[], wishlist: string[] = [], locations: string[] = ["Binder"]): SyncSnapshot {
  return {
    collection,
    wishlist: wishlist.map((cardCode) => ({ cardCode, region: "EN" as const })),
    locations,
  };
}

function qtyOf(s: SyncSnapshot, cardCode: string, location = "Binder"): number | undefined {
  return s.collection.find((e) => e.cardCode === cardCode && e.location === location)?.quantity;
}

describe("threeWayMerge — collection", () => {
  it("keeps additions from both devices", () => {
    const base   = snap([entry("A", 1, "Binder", 1)]);
    const local  = snap([entry("A", 1, "Binder", 1), entry("B", 2, "Binder", 2)]);
    const remote = snap([entry("A", 1, "Binder", 1), entry("C", 3, "Binder", 2)]);
    const { merged, conflicts } = threeWayMerge(base, local, remote);
    expect(conflicts).toEqual([]);
    expect(qtyOf(merged, "B")).toBe(2);
    expect(qtyOf(merged, "C")).toBe(3);
    expect(hasDuplicateIds(merged.collection)).toBe(false);
  });

  it("propagates a deletion made on one device", () => {
    const base   = snap([entry("A", 1), entry("B", 1)]);
    const local  = snap([entry("A", 1)]);
    const remote = snap([entry("A", 1), entry("B", 1)]);
    const { merged, conflicts } = threeWayMerge(base, local, remote);
    expect(conflicts).toEqual([]);
    expect(qtyOf(merged, "B")).toBeUndefined();
    expect(dropsRemoteEntries(remote, merged)).toBe(true);
  });

  it("propagates a deletion made on the other device", () => {
    const base   = snap([entry("A", 1), entry("B", 1)]);
    const local  = snap([entry("A", 1), entry("B", 1)]);
    const remote = snap([entry("A", 1)]);
    const { merged } = threeWayMerge(base, local, remote);
    expect(qtyOf(merged, "B")).toBeUndefined();
  });

  it("takes a quantity change made on only one side without asking", () => {
    const base   = snap([entry("A", 1)]);
    const local  = snap([entry("A", 1)]);
    const remote = snap([entry("A", 4)]);
    const { merged, conflicts } = threeWayMerge(base, local, remote);
    expect(conflicts).toEqual([]);
    expect(qtyOf(merged, "A")).toBe(4);
  });

  it("reports a conflict when both sides change the same quantity differently", () => {
    const base   = snap([entry("A", 1)]);
    const local  = snap([entry("A", 2)]);
    const remote = snap([entry("A", 5)]);
    const { merged, conflicts } = threeWayMerge(base, local, remote);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ cardCode: "A", location: "Binder", base: 1, local: 2, remote: 5 });
    expect(qtyOf(merged, "A")).toBe(2);
  });

  it("does not conflict when both sides made the same change", () => {
    const { conflicts, merged } = threeWayMerge(snap([entry("A", 1)]), snap([entry("A", 3)]), snap([entry("A", 3)]));
    expect(conflicts).toEqual([]);
    expect(qtyOf(merged, "A")).toBe(3);
  });

  it("reports delete-vs-edit as a conflict", () => {
    const { conflicts } = threeWayMerge(snap([entry("A", 1)]), snap([]), snap([entry("A", 2)]));
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0]).toMatchObject({ local: null, remote: 2 });
  });

  it("keeps conflicts for the same card in different locations separate", () => {
    const base   = snap([entry("A", 1, "Binder"), entry("A", 1, "Box")]);
    const local  = snap([entry("A", 2, "Binder"), entry("A", 2, "Box")]);
    const remote = snap([entry("A", 3, "Binder"), entry("A", 3, "Box")]);
    const { conflicts } = threeWayMerge(base, local, remote);
    expect(conflicts.map((c) => c.key).sort()).toEqual([
      entryKey({ cardCode: "A", location: "Binder", region: "EN" }),
      entryKey({ cardCode: "A", location: "Box", region: "EN" }),
    ].sort());
  });

  it("handles a location rename on one device as delete + add", () => {
    const base   = snap([entry("A", 2, "Old")], [], ["Old"]);
    const local  = snap([entry("A", 2, "New")], [], ["New"]);
    const remote = snap([entry("A", 2, "Old"), entry("B", 1, "Old")], [], ["Old"]);
    const { merged, conflicts } = threeWayMerge(base, local, remote);
    expect(conflicts).toEqual([]);
    expect(qtyOf(merged, "A", "New")).toBe(2);
    expect(qtyOf(merged, "A", "Old")).toBeUndefined();
    expect(qtyOf(merged, "B", "Old")).toBe(1);
    expect(merged.locations).toEqual(["New"]);
  });

  it("first sync without a base unions both sides and only conflicts on differing quantities", () => {
    const local  = snap([entry("A", 1), entry("B", 2)]);
    const remote = snap([entry("A", 1), entry("B", 3), entry("C", 1)]);
    const { merged, conflicts } = threeWayMerge(EMPTY_SNAPSHOT, local, remote);
    expect(qtyOf(merged, "C")).toBe(1);
    expect(conflicts.map((c) => c.cardCode)).toEqual(["B"]);
  });
});

describe("threeWayMerge — wishlist & locations", () => {
  it("merges wishlist additions and deletions from both sides", () => {
    const base   = snap([], ["A", "B"]);
    const local  = snap([], ["A", "B", "C"]);
    const remote = snap([], ["A"]);
    const { merged } = threeWayMerge(base, local, remote);
    expect(merged.wishlist.map((w) => w.cardCode).sort()).toEqual(["A", "C"]);
  });

  it("merges locations added on each device", () => {
    const base   = snap([], [], ["Binder"]);
    const local  = snap([], [], ["Binder", "Box A"]);
    const remote = snap([], [], ["Binder", "Box B"]);
    const { merged } = threeWayMerge(base, local, remote);
    expect(merged.locations.sort()).toEqual(["Binder", "Box A", "Box B"]);
  });
});

describe("ids", () => {
  it("assigns unique ids to entries arriving from another device", () => {
    const base   = snap([]);
    const local  = snap([entry("A", 1, "Binder", 1)]);
    const remote = snap([entry("B", 1, "Binder", 1)]);
    const { merged } = threeWayMerge(base, local, remote);
    const ids = merged.collection.map((e) => e.id);
    expect(new Set(ids).size).toBe(2);
    expect(merged.collection.find((e) => e.cardCode === "A")?.id).toBe(1);
  });

  it("fixes duplicate ids", () => {
    const fixed = assignIds([entry("A", 1, "Binder", 3), entry("B", 1, "Binder", 3)]);
    expect(hasDuplicateIds(fixed)).toBe(false);
    expect(fixed[0].id).toBe(3);
  });
});

describe("applyConflictChoices", () => {
  const base   = snap([entry("A", 1, "Binder"), entry("A", 1, "Box")]);
  const local  = snap([entry("A", 2, "Binder"), entry("A", 2, "Box")]);
  const remote = snap([entry("A", 5, "Binder"), entry("A", 7, "Box")]);

  it("applies a per-location choice", () => {
    const { merged, conflicts } = threeWayMerge(base, local, remote);
    const choices = new Map([[entryKey({ cardCode: "A", location: "Box", region: "EN" }), "remote" as const]]);
    const resolved = applyConflictChoices(merged, conflicts, choices);
    expect(qtyOf(resolved, "A", "Binder")).toBe(2);
    expect(qtyOf(resolved, "A", "Box")).toBe(7);
  });

  it("restores an entry deleted locally when the remote version is chosen", () => {
    const { merged, conflicts } = threeWayMerge(snap([entry("A", 1)]), snap([]), snap([entry("A", 2)]));
    const resolved = applyConflictChoices(merged, conflicts, new Map([[conflicts[0].key, "remote" as const]]));
    expect(qtyOf(resolved, "A")).toBe(2);
  });
});

describe("snapshotsEqual", () => {
  it("ignores ids and order", () => {
    const a = snap([entry("A", 1, "Binder", 1), entry("B", 2, "Binder", 2)], ["X", "Y"]);
    const b = snap([entry("B", 2, "Binder", 9), entry("A", 1, "Binder", 4)], ["Y", "X"]);
    expect(snapshotsEqual(a, b)).toBe(true);
  });

  it("detects a quantity difference", () => {
    expect(snapshotsEqual(snap([entry("A", 1)]), snap([entry("A", 2)]))).toBe(false);
  });
});
