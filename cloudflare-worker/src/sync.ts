import type { SyncPayload } from "./types.ts";

export async function upsertUser(
  db: D1Database,
  sub: string,
  email: string
): Promise<void> {
  await db.prepare(
    `INSERT INTO users (id, email, created_at)
     VALUES (?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET email = excluded.email`
  ).bind(sub, email, Date.now()).run();
}

export async function getSyncData(
  db: D1Database,
  userId: string
): Promise<SyncPayload | null> {
  const row = await db
    .prepare("SELECT * FROM sync_data WHERE user_id = ?")
    .bind(userId)
    .first<{
      collection_json:  string;
      wishlist_json:    string;
      locations_json:   string;
      last_modified_at: number;
      app_version:      string | null;
    }>();

  if (!row) return null;

  return {
    collection:      JSON.parse(row.collection_json),
    wishlist:        JSON.parse(row.wishlist_json),
    locations:       JSON.parse(row.locations_json),
    last_modified_at: row.last_modified_at,
    app_version:     row.app_version ?? undefined,
  };
}

async function getVersion(db: D1Database, userId: string): Promise<number | null> {
  const row = await db
    .prepare("SELECT last_modified_at FROM sync_data WHERE user_id = ?")
    .bind(userId)
    .first<{ last_modified_at: number }>();
  return row?.last_modified_at ?? null;
}

export type PutResult = { ok: true; version: number } | { ok: false };

// The server owns the version: clients compare it by equality, so device clocks never matter.
// expected === 0 means "only if no row exists yet"; undefined = unconditional (pre-0.5 clients).
export async function putSyncData(
  db: D1Database,
  userId: string,
  payload: SyncPayload,
  expected: number | undefined
): Promise<PutResult> {
  const current = await getVersion(db, userId);
  const version = Math.max(Date.now(), (current ?? 0) + 1);
  const collection = JSON.stringify(payload.collection);
  const wishlist   = JSON.stringify(payload.wishlist);
  const locations  = JSON.stringify(payload.locations);
  const appVersion = payload.app_version ?? null;

  if (expected === undefined || (expected === 0 && current === null)) {
    const insertOnly = expected === 0;
    const res = await db.prepare(
      `INSERT INTO sync_data (user_id, collection_json, wishlist_json, locations_json, last_modified_at, app_version)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO ${insertOnly ? "NOTHING" : `UPDATE SET
         collection_json  = excluded.collection_json,
         wishlist_json    = excluded.wishlist_json,
         locations_json   = excluded.locations_json,
         last_modified_at = excluded.last_modified_at,
         app_version      = excluded.app_version`}`
    ).bind(userId, collection, wishlist, locations, version, appVersion).run();
    return res.meta.changes > 0 ? { ok: true, version } : { ok: false };
  }

  // Compare-and-swap in a single statement so two concurrent PUTs cannot both win.
  const res = await db.prepare(
    `UPDATE sync_data SET
       collection_json = ?, wishlist_json = ?, locations_json = ?,
       last_modified_at = ?, app_version = ?
     WHERE user_id = ? AND last_modified_at = ?`
  ).bind(collection, wishlist, locations, version, appVersion, userId, expected).run();
  return res.meta.changes > 0 ? { ok: true, version } : { ok: false };
}

export async function deleteUserData(
  db: D1Database,
  userId: string
): Promise<void> {
  // Explicit child delete: older deployments created sync_data without ON DELETE CASCADE.
  await db.batch([
    db.prepare("DELETE FROM sync_data WHERE user_id = ?").bind(userId),
    db.prepare("DELETE FROM users WHERE id = ?").bind(userId),
  ]);
}
