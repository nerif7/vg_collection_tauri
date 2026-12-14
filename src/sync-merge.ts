import type { CollectionEntry, ConflictEntry, SyncSnapshot, WishlistEntry } from "./types.ts";

export const EMPTY_SNAPSHOT: SyncSnapshot = { collection: [], wishlist: [], locations: [] };

export type ConflictChoice = "local" | "remote";

export interface MergeResult {
  merged:    SyncSnapshot;
  conflicts: ConflictEntry[];
}

export function entryKey(e: { cardCode: string; location: string; region: string }): string {
  return `${e.cardCode}|${e.location}|${e.region}`;
}

function wishlistKey(e: WishlistEntry): string {
  return `${e.cardCode}|${e.region}`;
}

// Duplicate keys within one snapshot are summed so every key maps to one quantity.
function collectionMap(entries: CollectionEntry[]): Map<string, CollectionEntry> {
  const map = new Map<string, CollectionEntry>();
  for (const e of entries) {
    const key = entryKey(e);
    const existing = map.get(key);
    if (existing) map.set(key, { ...existing, quantity: existing.quantity + e.quantity });
    else map.set(key, { ...e });
  }
  return map;
}

// Three-way pick: a side that differs from base wins; both differing (and unequal) is a conflict.
function pick<T>(base: T | null, local: T | null, remote: T | null): { value: T | null; conflict: boolean } {
  if (local === remote) return { value: local, conflict: false };
  if (local === base)   return { value: remote, conflict: false };
  if (remote === base)  return { value: local, conflict: false };
  return { value: local, conflict: true };
}

function mergeSet<T>(base: T[], local: T[], remote: T[], keyOf: (item: T) => string): T[] {
  const baseKeys   = new Set(base.map(keyOf));
  const localMap   = new Map(local.map((i) => [keyOf(i), i]));
  const remoteMap  = new Map(remote.map((i) => [keyOf(i), i]));
  const orderedKeys = [...new Set([...localMap.keys(), ...remoteMap.keys()])];

  const result: T[] = [];
  for (const key of orderedKeys) {
    const inBase = baseKeys.has(key);
    const { value } = pick(inBase, localMap.has(key), remoteMap.has(key));
    if (value) result.push((localMap.get(key) ?? remoteMap.get(key))!);
  }
  return result;
}

export function hasDuplicateIds(entries: CollectionEntry[]): boolean {
  const seen = new Set<number>();
  for (const e of entries) {
    if (e.id === undefined) continue;
    if (seen.has(e.id)) return true;
    seen.add(e.id);
  }
  return false;
}

// ids are per-device counters, so entries arriving from another device can collide.
export function assignIds(entries: CollectionEntry[]): CollectionEntry[] {
  let next = entries.reduce((max, e) => Math.max(max, e.id ?? 0), 0) + 1;
  const seen = new Set<number>();
  return entries.map((e) => {
    if (e.id === undefined || seen.has(e.id)) {
      const id = next++;
      seen.add(id);
      return { ...e, id };
    }
    seen.add(e.id);
    return e;
  });
}

export function threeWayMerge(base: SyncSnapshot, local: SyncSnapshot, remote: SyncSnapshot): MergeResult {
  const baseMap   = collectionMap(base.collection);
  const localMap  = collectionMap(local.collection);
  const remoteMap = collectionMap(remote.collection);
  const orderedKeys = [...new Set([...localMap.keys(), ...remoteMap.keys(), ...baseMap.keys()])];

  const collection: CollectionEntry[] = [];
  const conflicts: ConflictEntry[] = [];

  for (const key of orderedKeys) {
    const b = baseMap.get(key)?.quantity ?? null;
    const l = localMap.get(key)?.quantity ?? null;
    const r = remoteMap.get(key)?.quantity ?? null;
    const { value, conflict } = pick(b, l, r);

    const source = (localMap.get(key) ?? remoteMap.get(key) ?? baseMap.get(key))!;
    if (conflict) {
      conflicts.push({
        key,
        cardCode: source.cardCode,
        location: source.location,
        region:   source.region,
        base: b, local: l, remote: r,
      });
    }
    if (value === null) continue;

    const localEntry = localMap.get(key);
    collection.push(localEntry
      ? { ...localEntry, quantity: value }
      : { cardCode: source.cardCode, location: source.location, region: source.region, quantity: value });
  }

  return {
    merged: {
      collection: assignIds(collection),
      wishlist:   mergeSet(base.wishlist, local.wishlist, remote.wishlist, wishlistKey),
      locations:  mergeSet(base.locations, local.locations, remote.locations, (l) => l),
    },
    conflicts,
  };
}

// merged already holds the local value for every conflict, so only "remote" choices change it.
export function applyConflictChoices(
  merged:    SyncSnapshot,
  conflicts: ConflictEntry[],
  choices:   Map<string, ConflictChoice>,
): SyncSnapshot {
  let collection = [...merged.collection];
  for (const c of conflicts) {
    if (choices.get(c.key) !== "remote") continue;
    const idx = collection.findIndex((e) => entryKey(e) === c.key);
    if (c.remote === null) {
      if (idx !== -1) collection.splice(idx, 1);
    } else if (idx !== -1) {
      collection[idx] = { ...collection[idx], quantity: c.remote };
    } else {
      collection.push({ cardCode: c.cardCode, location: c.location, region: c.region, quantity: c.remote });
    }
  }
  collection = assignIds(collection);
  return { ...merged, collection };
}

function canonical(s: SyncSnapshot): string {
  const coll = [...collectionMap(s.collection)].map(([k, e]) => `${k}=${e.quantity}`).sort();
  const wish = s.wishlist.map(wishlistKey).sort();
  const locs = [...new Set(s.locations)].sort();
  return JSON.stringify([coll, wish, locs]);
}

/** Content equality — ignores ids and ordering. */
export function snapshotsEqual(a: SyncSnapshot, b: SyncSnapshot): boolean {
  return canonical(a) === canonical(b);
}

/** True if merging drops collection entries the remote still has (a deletion propagates). */
export function dropsRemoteEntries(remote: SyncSnapshot, merged: SyncSnapshot): boolean {
  const mergedKeys = new Set(merged.collection.map(entryKey));
  return remote.collection.some((e) => !mergedKeys.has(entryKey(e)));
}

export function normalizeSnapshot(raw: Partial<SyncSnapshot>): SyncSnapshot {
  return {
    collection: (raw.collection ?? []).map((e) => ({
      ...e,
      location: e.location ?? "",
      region:   e.region ?? "EN",
      quantity: Number(e.quantity) || 1,
    })),
    wishlist:  (raw.wishlist ?? []).map((e) => ({ ...e, region: e.region ?? "EN" })),
    locations: raw.locations ?? [],
  };
}
