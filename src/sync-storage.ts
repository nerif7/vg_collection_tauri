import { invoke } from "@tauri-apps/api/core";
import type { SyncMeta, SyncSnapshot } from "./types.ts";
import { normalizeSnapshot } from "./sync-merge.ts";

const BACKUP_KEEP = 10;

async function userdataDir(): Promise<string> {
  return invoke<string>("get_userdata_dir");
}

// Throws on corrupted JSON: collection-db falls back to [] there, and syncing an
// empty list would delete everything in the cloud.
async function readJsonStrict<T>(path: string): Promise<T | null> {
  const text = await invoke<string | null>("read_text_file", { path });
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`File rusak, sync dihentikan: ${path}`);
  }
}

async function writeJson(path: string, data: unknown): Promise<void> {
  await invoke("write_text_file", { path, content: JSON.stringify(data, null, 2) });
}

export async function readLocalSnapshot(): Promise<SyncSnapshot> {
  const dir = await userdataDir();
  const [collection, wishlist, locations] = await Promise.all([
    readJsonStrict<SyncSnapshot["collection"]>(`${dir}/collection.json`),
    readJsonStrict<SyncSnapshot["wishlist"]>(`${dir}/wishlist.json`),
    readJsonStrict<string[]>(`${dir}/locations.json`),
  ]);
  return normalizeSnapshot({
    collection: collection ?? [],
    wishlist:   wishlist ?? [],
    locations:  locations ?? [],
  });
}

export async function writeLocalSnapshot(s: SyncSnapshot): Promise<void> {
  const dir = await userdataDir();
  await Promise.all([
    writeJson(`${dir}/collection.json`, s.collection),
    writeJson(`${dir}/wishlist.json`,   s.wishlist),
    writeJson(`${dir}/locations.json`,  s.locations),
  ]);
}

export async function getLocalModifiedAt(): Promise<number> {
  const dir = await userdataDir();
  const mtimes = await Promise.all(
    ["collection.json", "wishlist.json", "locations.json"].map((f) =>
      invoke<number>("get_file_mtime", { path: `${dir}/${f}` }).catch(() => 0),
    ),
  );
  return Math.max(...mtimes);
}

// ── Three-way merge base: the last snapshot both sides agreed on ──────────────

interface StoredBase {
  email:    string;
  snapshot: SyncSnapshot;
}

export async function loadBase(email: string): Promise<SyncSnapshot | null> {
  const dir = await userdataDir();
  try {
    const stored = await readJsonStrict<StoredBase>(`${dir}/sync-base.json`);
    // A base from another account would turn that account's data into "deletions".
    if (!stored || stored.email !== email) return null;
    return normalizeSnapshot(stored.snapshot);
  } catch {
    return null;
  }
}

export async function saveBase(email: string, snapshot: SyncSnapshot): Promise<void> {
  const dir = await userdataDir();
  await writeJson(`${dir}/sync-base.json`, { email, snapshot } satisfies StoredBase);
}

export async function loadLegacyMeta(): Promise<SyncMeta | null> {
  const dir = await userdataDir();
  try {
    return await readJsonStrict<SyncMeta>(`${dir}/sync-meta.json`);
  } catch {
    return null;
  }
}

export async function clearSyncState(): Promise<void> {
  const dir = await userdataDir();
  await Promise.all(
    ["sync-meta.json", "sync-base.json"].map((f) =>
      invoke("delete_file", { path: `${dir}/${f}` }).catch(() => {}),
    ),
  );
}

// ── Backups ───────────────────────────────────────────────────────────────────

export async function saveBackup(prefix: string, data: unknown): Promise<void> {
  try {
    const dir = `${await userdataDir()}/backups`;
    await writeJson(`${dir}/${prefix}-${Date.now()}.json`, data);

    const files = (await invoke<string[]>("list_dir_files", { path: dir }))
      .filter((f) => f.startsWith(`${prefix}-`))
      .sort();
    const stale = files.slice(0, Math.max(0, files.length - BACKUP_KEEP));
    await Promise.all(stale.map((f) => invoke("delete_file", { path: `${dir}/${f}` }).catch(() => {})));
  } catch { /* a failed backup must not block sync */ }
}
