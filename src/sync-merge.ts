import type { CollectionEntry, WishlistEntry, ConflictEntry } from "./types.ts";

export interface SyncData {
  collection: CollectionEntry[];
  wishlist:   WishlistEntry[];
  locations:  string[];
}

export function entryKey(e: CollectionEntry): string {
  return `${e.cardCode}|${e.location}|${e.region}`;
}

export function conflictKey(c: ConflictEntry): string {
  return `${c.cardCode}|${c.local?.location ?? c.remote?.location ?? ""}|${c.region}`;
}

function wishKey(e: WishlistEntry): string {
  return `${e.cardCode}|${e.region}`;
}

function qtyMap(entries: CollectionEntry[]): Map<string, CollectionEntry> {
  const map = new Map<string, CollectionEntry>();
  for (const e of entries) {
    const k = entryKey(e);
    const prev = map.get(k);
    map.set(k, prev ? { ...prev, quantity: prev.quantity + e.quantity } : e);
  }
  return map;
}

function canonical(data: SyncData): string {
  const coll = [...qtyMap(data.collection)].map(([k, e]) => `${k}=${e.quantity}`).sort();
  const wish = [...new Set(data.wishlist.map(wishKey))].sort();
  const locs = [...new Set(data.locations)].sort();
  return JSON.stringify([coll, wish, locs]);
}

export function sameData(a: SyncData, b: SyncData): boolean {
  return canonical(a) === canonical(b);
}

// ids are per-device autoincrement values; after mixing entries from two devices they can collide.
export function renumber(entries: CollectionEntry[]): CollectionEntry[] {
  return entries.map((e, i) => ({ ...e, id: i + 1 }));
}

// Present in result if: (in base) kept by both sides, or (not in base) added by either side.
function mergeSet<T>(base: T[], local: T[], remote: T[], key: (x: T) => string): T[] {
  const b = new Set(base.map(key));
  const l = new Map(local.map((x) => [key(x), x]));
  const r = new Map(remote.map((x) => [key(x), x]));
  const out: T[] = [];
  for (const k of new Set([...l.keys(), ...r.keys()])) {
    const keep = b.has(k) ? l.has(k) && r.has(k) : true;
    if (keep) out.push((l.get(k) ?? r.get(k))!);
  }
  return out;
}

export interface MergeResult {
  merged:    SyncData;
  conflicts: ConflictEntry[];
}

// Three-way merge against the last state both sides agreed on (base).
// Without a base (first sync after upgrade) nothing can be treated as deleted, so it degrades to a union.
// Conflicting entries keep the local value in `merged`; the dialog may swap in the remote one.
export function mergeThreeWay(base: SyncData | null, local: SyncData, remote: SyncData): MergeResult {
  const b = qtyMap(base?.collection ?? []);
  const l = qtyMap(local.collection);
  const r = qtyMap(remote.collection);
  const collection: CollectionEntry[] = [];
  const conflicts:  ConflictEntry[]   = [];

  for (const k of new Set([...b.keys(), ...l.keys(), ...r.keys()])) {
    const bq = b.get(k)?.quantity;
    const le = l.get(k);
    const re = r.get(k);
    const lq = le?.quantity;
    const rq = re?.quantity;

    if (lq === rq)      { if (le) collection.push(le); continue; }
    if (lq === bq)      { if (re) collection.push(re); continue; }
    if (rq === bq)      { if (le) collection.push(le); continue; }
    // Deleted on one side but edited on the other: keep the copies rather than lose them silently.
    if (!le || !re)     { collection.push((le ?? re)!); continue; }

    collection.push(le);
    conflicts.push({ cardCode: le.cardCode, region: le.region, local: le, remote: re });
  }

  const wishlist  = mergeSet(base?.wishlist ?? [], local.wishlist, remote.wishlist, wishKey);
  const locations = mergeSet(base?.locations ?? [], local.locations, remote.locations, (x) => x);
  for (const e of collection) {
    if (e.location && !locations.includes(e.location)) locations.push(e.location);
  }

  return {
    merged: { collection: renumber(collection), wishlist, locations: locations.sort() },
    conflicts,
  };
}

export function applyConflictChoices(
  merged:    SyncData,
  conflicts: ConflictEntry[],
  choices:   Map<string, "local" | "remote">
): SyncData {
  const useRemote = new Map<string, number>();
  for (const c of conflicts) {
    if (choices.get(conflictKey(c)) === "remote" && c.remote) useRemote.set(entryKey(c.remote), c.remote.quantity);
  }
  return {
    ...merged,
    collection: merged.collection.map((e) => {
      const q = useRemote.get(entryKey(e));
      return q === undefined ? e : { ...e, quantity: q };
    }),
  };
}
