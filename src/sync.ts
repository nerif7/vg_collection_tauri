import { loadSession, type AuthSession } from "./auth.ts";
import type { ConflictEntry, SyncSnapshot } from "./types.ts";
import {
  EMPTY_SNAPSHOT, applyConflictChoices, dropsRemoteEntries, hasDuplicateIds,
  snapshotsEqual, threeWayMerge, type ConflictChoice,
} from "./sync-merge.ts";
import {
  clearSyncState, getLocalModifiedAt, loadBase, loadLegacyMeta,
  readLocalSnapshot, saveBackup, saveBase, writeLocalSnapshot,
} from "./sync-storage.ts";
import { ConflictRetryError, UnauthorizedError, fetchRemote, pushToRemote, type RemoteState } from "./sync-remote.ts";

export { clearSyncState };

const MAX_ATTEMPTS = 3;

export type SyncOutcome =
  | { status: "not_logged_in" }
  | { status: "up_to_date" }
  | { status: "pushed" }
  | { status: "pulled" }
  | { status: "merged" }
  | { status: "first_login"; local: SyncSnapshot; remote: RemoteState & { snapshot: SyncSnapshot } }
  | { status: "conflict"; conflicts: ConflictEntry[]; merged: SyncSnapshot; remote: RemoteState; localMtime: number }
  | { status: "unauthorized" }
  | { status: "error"; message: string };

type Attempt = SyncOutcome | "retry";

// ── Concurrency guard ─────────────────────────────────────────────────────────

let _syncInProgress = false;
let _pendingSync    = false;
let _authInProgress = false;
let _backgroundHandler: ((r: SyncOutcome) => void) | null = null;

export function setAuthInProgress(val: boolean): void { _authInProgress = val; }
/** Receives results of syncs nobody is awaiting: debounced syncs and queued re-runs. */
export function setBackgroundSyncHandler(fn: (r: SyncOutcome) => void): void { _backgroundHandler = fn; }
export function isAuthInProgress(): boolean { return _authInProgress; }

export async function runSync(): Promise<SyncOutcome> {
  if (_authInProgress) return { status: "not_logged_in" };
  if (_syncInProgress) { _pendingSync = true; return { status: "up_to_date" }; }
  _syncInProgress = true;
  try {
    return await _syncWithRetry();
  } finally {
    _syncInProgress = false;
    if (_pendingSync) {
      _pendingSync = false;
      void runSync().then((r) => _backgroundHandler?.(r));
    }
  }
}

async function _syncWithRetry(): Promise<SyncOutcome> {
  const session = await loadSession();
  if (!session) return { status: "not_logged_in" };
  try {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      const result = await _syncOnce(session);
      if (result !== "retry") return result;
      await new Promise((r) => setTimeout(r, attempt * 500));
    }
    return { status: "error", message: "Data berubah terus selama sync — coba lagi nanti" };
  } catch (err) {
    if (err instanceof UnauthorizedError) return { status: "unauthorized" };
    return { status: "error", message: err instanceof Error ? err.message : String(err) };
  }
}

async function _syncOnce(session: AuthSession): Promise<Attempt> {
  const localMtime = await getLocalModifiedAt();
  const [local, remote, storedBase] = await Promise.all([
    readLocalSnapshot(),
    fetchRemote(session.token),
    loadBase(session.email),
  ]);
  const base = storedBase ?? await _legacyBase(local, remote, localMtime);

  if (base === null && remote.snapshot !== null) {
    const localEmpty = local.collection.length === 0 && local.wishlist.length === 0;
    if (!localEmpty && !snapshotsEqual(local, remote.snapshot)) {
      return { status: "first_login", local, remote: { ...remote, snapshot: remote.snapshot } };
    }
  }

  const { merged, conflicts } = threeWayMerge(base ?? EMPTY_SNAPSHOT, local, remote.snapshot ?? EMPTY_SNAPSHOT);
  if (conflicts.length > 0) {
    await saveBackup("pre-conflict", { local, remote: remote.snapshot });
    return { status: "conflict", conflicts, merged, remote, localMtime };
  }
  return _commit(session, local, localMtime, remote, merged);
}

// v0.4.0 kept only timestamps. If one side is unchanged since that sync, it equals the old base.
async function _legacyBase(local: SyncSnapshot, remote: RemoteState, localMtime: number): Promise<SyncSnapshot | null> {
  const meta = await loadLegacyMeta();
  if (!meta) return null;
  if (localMtime <= (meta.lastLocalAt ?? meta.lastSyncedAt)) return local;
  if (remote.snapshot && remote.version <= meta.lastSyncedAt) return remote.snapshot;
  return null;
}

async function _commit(
  session:    AuthSession,
  local:      SyncSnapshot,
  localMtime: number,
  remote:     RemoteState,
  merged:     SyncSnapshot,
): Promise<Attempt> {
  const localChanged  = !snapshotsEqual(merged, local) || hasDuplicateIds(local.collection);
  const remoteChanged = remote.snapshot === null || !snapshotsEqual(merged, remote.snapshot);

  if (remote.snapshot && dropsRemoteEntries(remote.snapshot, merged)) {
    await saveBackup("pre-sync", { local, remote: remote.snapshot });
  }

  if (localChanged) {
    // The user edited while we were fetching — start over instead of overwriting the edit.
    if (await getLocalModifiedAt() !== localMtime) return "retry";
    await writeLocalSnapshot(merged);
  }
  if (remoteChanged) {
    try {
      await pushToRemote(session.token, merged, remote.version);
    } catch (err) {
      if (err instanceof ConflictRetryError) return "retry";
      throw err;
    }
  }
  await saveBase(session.email, merged);

  if (localChanged && remoteChanged) return { status: "merged" };
  if (localChanged)  return { status: "pulled" };
  if (remoteChanged) return { status: "pushed" };
  return { status: "up_to_date" };
}

// ── Resolution after dialogs ──────────────────────────────────────────────────

export async function resolveConflicts(
  outcome: Extract<SyncOutcome, { status: "conflict" }>,
  choices: Map<string, ConflictChoice>,
): Promise<SyncOutcome> {
  const session = await loadSession();
  if (!session) return { status: "not_logged_in" };
  // Edited while the dialog was open — merge again so the dialog reflects current data.
  if (await getLocalModifiedAt() !== outcome.localMtime) return runSync();

  const resolved = applyConflictChoices(outcome.merged, outcome.conflicts, choices);
  await writeLocalSnapshot(resolved);
  try {
    await pushToRemote(session.token, resolved, outcome.remote.version);
  } catch (err) {
    if (err instanceof ConflictRetryError) return runSync();
    throw err;
  }
  await saveBase(session.email, resolved);
  return { status: "merged" };
}

export type FirstLoginChoice = "merge" | "use_cloud" | "keep_local" | "cancel";

export async function resolveFirstLogin(
  choice:  FirstLoginChoice,
  outcome: Extract<SyncOutcome, { status: "first_login" }>,
): Promise<void> {
  // Cancel stores no base, so the dialog appears again on the next sync.
  if (choice === "cancel") return;
  const session = await loadSession();
  if (!session) return;
  const remote = outcome.remote.snapshot;

  let result: SyncSnapshot;
  if (choice === "use_cloud") {
    result = remote;
  } else if (choice === "keep_local") {
    result = outcome.local;
  } else {
    result = threeWayMerge(EMPTY_SNAPSHOT, outcome.local, remote).merged; // local wins on qty differences
  }

  if (!snapshotsEqual(result, outcome.local)) {
    await saveBackup("pre-first-login", { local: outcome.local, remote });
    await writeLocalSnapshot(result);
  }
  if (!snapshotsEqual(result, remote)) {
    try {
      await pushToRemote(session.token, result, outcome.remote.version);
    } catch (err) {
      if (err instanceof ConflictRetryError) throw new Error("Data cloud baru saja berubah — coba sync lagi");
      throw err;
    }
  }
  await saveBase(session.email, result);
}

// ── Debounced background sync (maxWait 60s) ───────────────────────────────────

let _debounceTimer: ReturnType<typeof setTimeout> | null = null;
let _maxWaitTimer:  ReturnType<typeof setTimeout> | null = null;

export function scheduleDebounce(): void {
  if (_debounceTimer) clearTimeout(_debounceTimer);
  _debounceTimer = setTimeout(() => { _debounceTimer = null; void _backgroundSync(); }, 5_000);

  if (!_maxWaitTimer) {
    _maxWaitTimer = setTimeout(() => {
      _maxWaitTimer = null;
      if (_debounceTimer) { clearTimeout(_debounceTimer); _debounceTimer = null; }
      void _backgroundSync();
    }, 60_000);
  }
}

async function _backgroundSync(): Promise<void> {
  if (_maxWaitTimer) { clearTimeout(_maxWaitTimer); _maxWaitTimer = null; }
  if (!(await loadSession())) return;
  const result = await runSync();
  _backgroundHandler?.(result);
}
