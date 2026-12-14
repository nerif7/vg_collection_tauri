import type { Card, CollectionEntry } from "./types.ts";
import type { DiffEntry, DiffSummary } from "./sync-dialog.ts";
import { exportBackup } from "./export-import.ts";
import { resolveConflicts, resolveFirstLogin, type SyncOutcome } from "./sync.ts";
import { updateSyncTimestamp, flashSyncResult } from "./sync-menu.ts";
import { showToast } from "./toast.ts";

export interface SyncDeps {
  getAllCards:       () => Card[];
  activeRegion:     () => "EN" | "JP";
  regionPreference: () => "EN" | "JP" | "BOTH";
  reloadTabs:       () => Promise<void>;
}

function computeDiff(
  local:   CollectionEntry[],
  remote:  CollectionEntry[],
  nameMap: Map<string, string>
): DiffSummary {
  const localMap  = new Map<string, number>();
  const remoteMap = new Map<string, number>();

  for (const e of local) {
    const k = `${e.cardCode}|${e.region}`;
    localMap.set(k, (localMap.get(k) ?? 0) + e.quantity);
  }
  for (const e of remote) {
    const k = `${e.cardCode}|${e.region}`;
    remoteMap.set(k, (remoteMap.get(k) ?? 0) + (e.quantity || 1));
  }

  const onlyLocal: DiffEntry[] = [];
  const onlyCloud: DiffEntry[] = [];
  const diffQty:   DiffEntry[] = [];

  for (const [k, lQty] of localMap) {
    const cardCode    = k.split("|")[0];
    const rQty        = remoteMap.get(k) ?? 0;
    const displayName = nameMap.get(cardCode) ?? cardCode;
    if (rQty === 0)         onlyLocal.push({ cardCode, displayName, localQty: lQty, cloudQty: 0 });
    else if (lQty !== rQty) diffQty.push({ cardCode, displayName, localQty: lQty, cloudQty: rQty });
  }
  for (const [k, rQty] of remoteMap) {
    const cardCode = k.split("|")[0];
    if (!localMap.has(k))
      onlyCloud.push({ cardCode, displayName: nameMap.get(cardCode) ?? cardCode, localQty: 0, cloudQty: rQty });
  }

  return { onlyLocal, onlyCloud, diffQty };
}

export async function handleSyncResult(result: SyncOutcome, deps: SyncDeps): Promise<void> {
  switch (result.status) {
    case "pulled":
    case "merged":
      showToast(result.status === "pulled" ? "Collection updated from cloud ✓" : "Synced — changes from both devices merged ✓", "success");
      updateSyncTimestamp();
      flashSyncResult("✓");
      await deps.reloadTabs();
      break;
    case "pushed":
      showToast("Synced to cloud ✓", "success");
      updateSyncTimestamp();
      flashSyncResult("✓");
      break;
    case "unauthorized":
      showToast("Sync session expired — please sign in again", "error");
      flashSyncResult("⚠");
      break;
    case "error":
      showToast(`Sync failed: ${result.message}`, "error");
      flashSyncResult("⚠");
      break;
    case "first_login":
      await handleFirstLoginSync(result, deps);
      break;
    case "conflict": {
      const { showConflictDialog } = await import("./sync-dialog.ts");
      const nameMap = new Map(deps.getAllCards().map((c) => [c.cardNo, { displayName: c.displayName }]));
      showConflictDialog(
        result.conflicts,
        nameMap,
        async (choices) => {
          try {
            const next = await resolveConflicts(result, choices);
            if (next.status === "merged") {
              showToast("Conflicts resolved ✓", "success");
              flashSyncResult("✓");
              await deps.reloadTabs();
            } else {
              await handleSyncResult(next, deps);
            }
          } catch (err) {
            showToast(`Sync failed: ${err instanceof Error ? err.message : String(err)}`, "error");
          }
        },
        () => showToast("Sync cancelled — kept local data", "error")
      );
      break;
    }
    // "up_to_date", "not_logged_in" → silent
  }
}

/** For syncs started by edits: stay quiet unless the user needs to see or decide something. */
export function handleBackgroundSyncResult(result: SyncOutcome, deps: SyncDeps): void {
  if (result.status === "pushed") { updateSyncTimestamp(); return; }
  if (result.status === "pulled" || result.status === "merged" ||
      result.status === "conflict" || result.status === "first_login") {
    void handleSyncResult(result, deps);
  }
}

async function handleFirstLoginSync(
  result: Extract<SyncOutcome, { status: "first_login" }>,
  deps:   SyncDeps
): Promise<void> {
  const { showFirstLoginSyncDialog } = await import("./sync-dialog.ts");
  const local  = result.local.collection;
  const remote = result.remote.snapshot.collection;

  const nameMap = new Map(deps.getAllCards().map((c) => [c.cardNo, c.displayName]));
  const diff    = computeDiff(local, remote, nameMap);

  showFirstLoginSyncDialog(local.length, remote.length, diff,
    async (choice) => {
      try {
        if (choice === "export_first") {
          await exportBackup();
          await resolveFirstLogin("use_cloud", result);
          showToast("Backup disimpan, koleksi diganti dengan data cloud", "success");
        } else if (choice === "use_cloud") {
          await resolveFirstLogin("use_cloud", result);
          showToast("Koleksi diperbarui dari cloud", "success");
        } else if (choice === "merge") {
          await resolveFirstLogin("merge", result);
          showToast("Data lokal dan cloud digabungkan", "success");
        } else if (choice === "keep_local") {
          await resolveFirstLogin("keep_local", result);
          showToast("Data lokal dikirim ke cloud", "success");
        } else {
          await resolveFirstLogin("cancel", result);
        }
        await deps.reloadTabs();
      } catch (err) {
        showToast(`Sync failed: ${err instanceof Error ? err.message : String(err)}`, "error");
      }
    }
  );
}
