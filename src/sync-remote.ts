import { WORKER_URL } from "./auth.ts";
import type { SyncPayload, SyncSnapshot } from "./types.ts";
import { normalizeSnapshot } from "./sync-merge.ts";

export class ConflictRetryError extends Error {
  constructor() { super("CONFLICT_RETRY"); }
}

export class UnauthorizedError extends Error {
  constructor() { super("UNAUTHORIZED"); }
}

export interface RemoteState {
  snapshot: SyncSnapshot | null;
  // Version token for optimistic locking; 0 = no row in the cloud yet.
  version:  number;
}

export async function fetchRemote(token: string): Promise<RemoteState> {
  const res = await fetch(`${WORKER_URL}/sync`, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401) throw new UnauthorizedError();
  if (!res.ok) throw new Error(`GET /sync failed: ${res.status}`);
  const { data } = await res.json() as { data: SyncPayload | null };
  return data
    ? { snapshot: normalizeSnapshot(data), version: data.last_modified_at }
    : { snapshot: null, version: 0 };
}

/** Pushes only if the cloud is still at `expectedVersion`; otherwise throws ConflictRetryError. */
export async function pushToRemote(token: string, snapshot: SyncSnapshot, expectedVersion: number): Promise<void> {
  const payload: SyncPayload & { expected_last_modified_at: number } = {
    ...snapshot,
    last_modified_at:          Date.now(),
    schema_version:            1,
    expected_last_modified_at: expectedVersion,
  };
  const res = await fetch(`${WORKER_URL}/sync`, {
    method:  "PUT",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body:    JSON.stringify(payload),
  });
  if (res.status === 401) throw new UnauthorizedError();
  if (res.status === 409) throw new ConflictRetryError();
  if (!res.ok) throw new Error(`PUT /sync failed: ${res.status}`);
}
