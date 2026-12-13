import { invoke } from "@tauri-apps/api/core";
import { loadSession } from "./auth.ts";
import { WORKER_URL } from "./auth.ts";
import {
  getAllCollectionEntries,
  getAllWishlistEntries,
  getAllLocations,
} from "./collection-db.ts";
import { mergeThreeWay, renumber, sameData, entryKey, type SyncData } from "./sync-merge.ts";
import type { SyncPayload, SyncMeta, ConflictEntry, CollectionEntry, WishlistEntry } from "./types.ts";

const MAX_CONFLICT_RETRIES = 3;

// ── Sync metadata + base snapshot ─────────────────────────────────────────────
// sync-base.json holds the last state both this device and the cloud agreed on;
// it is the common ancestor for the three-way merge.

async function userdataPath(name: string): Promise<string> {
  const dir = await invoke<string>("get_userdata_dir");
  return `${dir}/${name}`;
}

async function readJson<T>(name: string): Promise<T | null> {
  try {
    const text = await invoke<string | null>("read_text_file", { path: await userdataPath(name) });
    return text ? JSON.parse(text) as T : null;
  } catch {
    return null;
  }
}

async function writeJson(name: string, data: unknown): Promise<void> {
  await invoke<void>("write_text_file", {
    path:    await userdataPath(name),
    content: JSON.stringify(data, null, 2),
  });
}

async function loadSyncMeta(): Promise<SyncMeta> {
  return (await readJson<SyncMeta>("sync-meta.json")) ?? { lastSyncedAt: 0 };
}

async function loadSyncBase(): Promise<SyncData | null> {
  return readJson<SyncData>("sync-base.json");
}

async function markSynced(version: number, data: SyncData): Promise<void> {
  const meta: SyncMeta = { lastSyncedAt: version, remoteVersion: version, lastLocalAt: await getLocalModifiedAt() };
  await writeJson("sync-base.json", data);
  await writeJson("sync-meta.json", meta);
}

export async function clearSyncMeta(): Promise<void> {
  for (const name of ["sync-meta.json", "sync-base.json"]) {
    try {
      await invoke<void>("delete_file", { path: await userdataPath(name) });
    } catch { /* already gone */ }
  }
}

async function getLocalModifiedAt(): Promise<number> {
  const [c, w, l] = await Promise.all(
    ["collection.json", "wishlist.json", "locations.json"].map(async (f) =>
      invoke<number>("get_file_mtime", { path: await userdataPath(f) }).catch(() => 0)
    )
  );
  return Math.max(c, w, l);
}

// ── Remote API helpers ────────────────────────────────────────────────────────

async function fetchRemote(token: string): Promise<{ data: SyncPayload | null; serverTime: number }> {
  const res = await fetch(`${WORKER_URL}/sync`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 401) throw new Error("UNAUTHORIZED");
  if (!res.ok) throw new Error(`GET /sync failed: ${res.status}`);
  return res.json() as Promise<{ data: SyncPayload | null; serverTime: number }>;
}

// expected: remote version this push is based on; 0 = "cloud must still be empty".
async function pushToRemote(token: string, data: SyncData, expected: number): Promise<number> {
  const body = {
    ...data,
    last_modified_at:          Date.now(),
    schema_version:            1,
    expected_last_modified_at: expected,
  };

  const res = await fetch(`${WORKER_URL}/sync`, {
    method:  "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body:    JSON.stringify(body),
  });
  if (res.status === 401) throw new Error("UNAUTHORIZED");
  if (res.status === 409) throw new Error("CONFLICT_RETRY");
  if (!res.ok) throw new Error(`PUT /sync failed: ${res.status}`);
  const json = await res.json() as { version?: number; serverTime: number };
  return json.version ?? json.serverTime;
}

// ── Local data helpers ────────────────────────────────────────────────────────

async function readLocal(): Promise<SyncData> {
  const [collection, wishlist, locations] = await Promise.all([
    getAllCollectionEntries(),
    getAllWishlistEntries(),
    getAllLocations(),
  ]);
  return { collection, wishlist, locations };
}

function remoteData(remote: SyncPayload): SyncData {
  return {
    collection: (remote.collection as CollectionEntry[]).map((e) => ({ ...e, region: e.region ?? "EN" })),
    wishlist:   (remote.wishlist   as WishlistEntry[]).map((e) => ({ ...e, region: e.region ?? "EN" })),
    locations:  remote.locations,
  };
}

async function writeLocal(data: SyncData): Promise<void> {
  await Promise.all([
    writeJson("collection.json", data.collection),
    writeJson("wishlist.json",   data.wishlist),
    writeJson("locations.json",  data.locations),
  ]);
}

// ── Concurrent sync guard ─────────────────────────────────────────────────────

let _syncInProgress = false;
let _pendingSync    = false;
let _authInProgress = false;
// Set true after explicit sign-in so first sync shows the data-choice dialog
let _justLoggedIn   = false;

export function setAuthInProgress(val: boolean): void { _authInProgress = val; }
export function setJustLoggedIn(): void { _justLoggedIn = true; }
export function isAuthInProgress(): boolean { return _authInProgress; }

export type SyncOutcome =
  | { status: "not_logged_in" }
  | { status: "up_to_date" }
  | { status: "pushed" }
  | { status: "pulled" }
  | { status: "merged" }
  | { status: "first_login"; localCount: number; remoteCount: number; localCollection: CollectionEntry[]; remote: SyncPayload; serverTime: number }
  | { status: "conflict"; conflicts: ConflictEntry[]; merged: SyncData; remote: SyncPayload }
  | { status: "unauthorized" }
  | { status: "error"; message: string };

type OutcomeHandler = (result: SyncOutcome) => void | Promise<void>;
let _backgroundHandler: OutcomeHandler | null = null;

// Receives outcomes of syncs the user did not start explicitly (debounced push after edits).
export function setBackgroundSyncHandler(handler: OutcomeHandler): void {
  _backgroundHandler = handler;
}

export async function runSync(): Promise<SyncOutcome> {
  if (_authInProgress) return { status: "not_logged_in" };
  if (_syncInProgress) { _pendingSync = true; return { status: "up_to_date" }; }
  _syncInProgress = true;
  try {
    return await _performSync();
  } finally {
    _syncInProgress = false;
    if (_pendingSync) {
      _pendingSync = false;
      void runSync().then((r) => _backgroundHandler?.(r));
    }
  }
}

async function _performSync(): Promise<SyncOutcome> {
  const session = await loadSession();
  if (!session) return { status: "not_logged_in" };

  try {
    for (let attempt = 0; ; attempt++) {
      try {
        return await _syncOnce(session.token);
      } catch (err) {
        const isConflict = err instanceof Error && err.message === "CONFLICT_RETRY";
        if (!isConflict || attempt >= MAX_CONFLICT_RETRIES) throw err;
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message === "UNAUTHORIZED") {
      return { status: "unauthorized" };
    }
    return { status: "error", message: err instanceof Error ? err.message : String(err) };
  }
}

async function _syncOnce(token: string): Promise<SyncOutcome> {
  const [meta, base, local, localModifiedAt, { data: remote, serverTime }] = await Promise.all([
    loadSyncMeta(),
    loadSyncBase(),
    readLocal(),
    getLocalModifiedAt(),
    fetchRemote(token),
  ]);

  // Never synced from this device (or the user cancelled the first-login choice): let the user decide.
  const neverAgreed = !base && meta.remoteVersion === undefined && meta.lastSyncedAt === 0;
  if (_justLoggedIn || neverAgreed) {
    _justLoggedIn = false;
    if (remote !== null) {
      return {
        status:          "first_login",
        localCount:      local.collection.length,
        remoteCount:     (remote.collection as CollectionEntry[]).length,
        localCollection: local.collection,
        remote,
        serverTime,
      };
    }
  }

  if (remote === null) {
    const version = await pushToRemote(token, local, 0);
    await markSynced(version, local);
    return { status: "pushed" };
  }

  const theirs = remoteData(remote);

  const localDirty = base
    ? !sameData(local, base)
    : localModifiedAt > (meta.lastLocalAt ?? meta.lastSyncedAt);
  const remoteDirty = meta.remoteVersion !== undefined
    ? remote.last_modified_at !== meta.remoteVersion
    : remote.last_modified_at > meta.lastSyncedAt;

  if (!localDirty && !remoteDirty) {
    if (!base) await markSynced(remote.last_modified_at, local);
    return { status: "up_to_date" };
  }

  if (localDirty && !remoteDirty) {
    const version = await pushToRemote(token, local, remote.last_modified_at);
    await markSynced(version, local);
    return { status: "pushed" };
  }

  if (!localDirty && remoteDirty) {
    await writeLocal(theirs);
    await markSynced(remote.last_modified_at, theirs);
    return { status: "pulled" };
  }

  const { merged, conflicts } = mergeThreeWay(base, local, theirs);

  if (conflicts.length > 0) {
    await _savePreConflictBackup(local);
    return { status: "conflict", conflicts, merged, remote };
  }

  const version = await pushToRemote(token, merged, remote.last_modified_at);
  if (!sameData(merged, local)) await writeLocal(merged);
  await markSynced(version, merged);
  return sameData(merged, local) ? { status: "pushed" } : { status: "merged" };
}

async function _savePreConflictBackup(local: SyncData): Promise<void> {
  try {
    await writeJson(`backups/pre-conflict-${Date.now()}.json`, local);
  } catch { /* a failed backup must not block sync */ }
}

// ── First-login resolution ────────────────────────────────────────────────────

function _unionMerge(local: SyncData, remote: SyncData): SyncData {
  const localKeys = new Set(local.collection.map(entryKey));
  const collection = [...local.collection, ...remote.collection.filter((e) => !localKeys.has(entryKey(e)))];
  const wishKeys = new Set(local.wishlist.map((e) => `${e.cardCode}|${e.region}`));
  const wishlist = [...local.wishlist, ...remote.wishlist.filter((e) => !wishKeys.has(`${e.cardCode}|${e.region}`))];
  const locations = [...new Set([...local.locations, ...remote.locations])].sort();
  return { collection: renumber(collection), wishlist, locations };
}

export async function resolveFirstLogin(
  choice:     "merge" | "use_cloud" | "keep_local" | "cancel",
  remote:     SyncPayload,
  token:      string,
  _serverTime: number
): Promise<void> {
  const theirs = remoteData(remote);

  if (choice === "cancel") {
    // Nothing is agreed yet, so the next sync asks again instead of merging on its own.
    await clearSyncMeta();
    return;
  }

  if (choice === "use_cloud") {
    await writeLocal(theirs);
    await markSynced(remote.last_modified_at, theirs);
    return;
  }

  const local = await readLocal();
  const result = choice === "keep_local" ? local : _unionMerge(local, theirs);
  if (choice === "merge") await writeLocal(result);
  const version = await pushToRemote(token, result, remote.last_modified_at);
  await markSynced(version, result);
}

// Called after the user resolved per-entry conflicts.
export async function resolveAndSync(
  token:    string,
  resolved: SyncData,
  remote:   SyncPayload
): Promise<void> {
  const version = await pushToRemote(token, resolved, remote.last_modified_at);
  await writeLocal(resolved);
  await markSynced(version, resolved);
}

// ── Debounced push after edits (maxWait 60s) ──────────────────────────────────

let _debounceTimer: ReturnType<typeof setTimeout> | null = null;
let _maxWaitTimer:  ReturnType<typeof setTimeout> | null = null;

export function scheduleDebounce(): void {
  if (_debounceTimer) clearTimeout(_debounceTimer);
  _debounceTimer = setTimeout(() => { _debounceTimer = null; void _flush(); }, 5_000);

  if (!_maxWaitTimer) {
    _maxWaitTimer = setTimeout(() => {
      _maxWaitTimer = null;
      if (_debounceTimer) { clearTimeout(_debounceTimer); _debounceTimer = null; }
      void _flush();
    }, 60_000);
  }
}

// Goes through the full sync path so a push never overwrites changes another device made meanwhile.
async function _flush(): Promise<void> {
  if (_maxWaitTimer) { clearTimeout(_maxWaitTimer); _maxWaitTimer = null; }
  const result = await runSync();
  await _backgroundHandler?.(result);
}
