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

/**
 * Writes the payload with a version (last_modified_at) owned by the server: it always
 * increases, even for two writes in the same millisecond, so device clocks never matter.
 * With expectedVersion, the write only succeeds if the row is still at that version
 * (0 = row must not exist yet), checked in the same statement so two devices cannot
 * both pass. Returns the new version, or null on a version mismatch.
 */
export async function putSyncData(
  db: D1Database,
  userId: string,
  payload: SyncPayload,
  expectedVersion?: number
): Promise<number | null> {
  const now = Date.now();
  const data = [
    JSON.stringify(payload.collection),
    JSON.stringify(payload.wishlist),
    JSON.stringify(payload.locations),
  ];
  const appVersion = payload.app_version ?? null;

  if (expectedVersion === undefined) {
    const row = await db.prepare(
      `INSERT INTO sync_data (user_id, collection_json, wishlist_json, locations_json, last_modified_at, app_version)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         collection_json  = excluded.collection_json,
         wishlist_json    = excluded.wishlist_json,
         locations_json   = excluded.locations_json,
         last_modified_at = MAX(excluded.last_modified_at, sync_data.last_modified_at + 1),
         app_version      = excluded.app_version
       RETURNING last_modified_at`
    ).bind(userId, ...data, now, appVersion).first<{ last_modified_at: number }>();
    return row?.last_modified_at ?? now;
  }

  if (expectedVersion === 0) {
    const res = await db.prepare(
      `INSERT INTO sync_data (user_id, collection_json, wishlist_json, locations_json, last_modified_at, app_version)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id) DO NOTHING`
    ).bind(userId, ...data, now, appVersion).run();
    return res.meta.changes > 0 ? now : null;
  }

  const version = Math.max(now, expectedVersion + 1);
  const res = await db.prepare(
    `UPDATE sync_data
        SET collection_json = ?, wishlist_json = ?, locations_json = ?, last_modified_at = ?, app_version = ?
      WHERE user_id = ? AND last_modified_at = ?`
  ).bind(...data, version, appVersion, userId, expectedVersion).run();
  return res.meta.changes > 0 ? version : null;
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
