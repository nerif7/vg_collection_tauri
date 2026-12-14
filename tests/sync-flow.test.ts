import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CollectionEntry } from "../src/types.ts";

// ── Fake device file systems ──────────────────────────────────────────────────

type Fs = Map<string, { content: string; mtime: number }>;
const devices: Record<"A" | "B", Fs> = { A: new Map(), B: new Map() };
let current: Fs = devices.A;
let clock = 1;

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: { path?: string; content?: string } = {}) => {
    switch (cmd) {
      case "get_userdata_dir": return "/u";
      case "read_text_file":   return current.get(args.path!)?.content ?? null;
      case "write_text_file":  current.set(args.path!, { content: args.content!, mtime: clock++ }); return;
      case "get_file_mtime": {
        const f = current.get(args.path!);
        if (!f) throw new Error("missing");
        return f.mtime;
      }
      case "delete_file":      current.delete(args.path!); return;
      case "list_dir_files":
        return [...current.keys()].filter((p) => p.startsWith(`${args.path}/`)).map((p) => p.slice(args.path!.length + 1));
      default: throw new Error(`unexpected invoke ${cmd}`);
    }
  },
}));

vi.mock("../src/auth.ts", () => ({
  WORKER_URL: "https://worker",
  loadSession: async () => ({ token: "t", email: "me@example.com", expiresAt: Date.now() + 1e9 }),
}));

// ── Fake Worker with the same conditional-write rule as cloudflare-worker/src/sync.ts ──

let cloud: { data: Record<string, unknown>; version: number } | null = null;
let beforePut: (() => void) | null = null;

function fakeFetch(_url: string, init?: RequestInit): Promise<Response> {
  if (!init || init.method === undefined) {
    const data = cloud ? { ...cloud.data, last_modified_at: cloud.version } : null;
    return Promise.resolve(new Response(JSON.stringify({ data, serverTime: clock })));
  }
  const hook = beforePut;
  beforePut = null;
  hook?.();
  const body = JSON.parse(init.body as string);
  const expected = body.expected_last_modified_at;
  const current = cloud?.version ?? 0;
  if (expected !== undefined && expected !== current) {
    return Promise.resolve(new Response("{}", { status: 409 }));
  }
  const version = clock++;
  cloud = { data: { collection: body.collection, wishlist: body.wishlist, locations: body.locations }, version };
  return Promise.resolve(new Response(JSON.stringify({ ok: true, serverTime: version })));
}
vi.stubGlobal("fetch", fakeFetch);

const { runSync, resolveConflicts } = await import("../src/sync.ts");

// ── Helpers ───────────────────────────────────────────────────────────────────

function on(device: "A" | "B"): void { current = devices[device]; }

function writeCollection(entries: Array<[string, number]>): void {
  const collection: CollectionEntry[] = entries.map(([cardCode, quantity], i) => ({
    id: i + 1, cardCode, quantity, location: "Binder", region: "EN",
  }));
  current.set("/u/collection.json", { content: JSON.stringify(collection), mtime: clock++ });
  if (!current.has("/u/wishlist.json"))  current.set("/u/wishlist.json",  { content: "[]", mtime: clock++ });
  if (!current.has("/u/locations.json")) current.set("/u/locations.json", { content: '["Binder"]', mtime: clock++ });
}

function readCollection(): Record<string, number> {
  const entries = JSON.parse(current.get("/u/collection.json")!.content) as CollectionEntry[];
  return Object.fromEntries(entries.map((e) => [e.cardCode, e.quantity]));
}

function cloudCollection(): Record<string, number> {
  const entries = (cloud?.data.collection ?? []) as CollectionEntry[];
  return Object.fromEntries(entries.map((e) => [e.cardCode, e.quantity]));
}

async function bothSyncedWith(entries: Array<[string, number]>): Promise<void> {
  on("A"); writeCollection(entries);
  expect((await runSync()).status).toBe("pushed");
  on("B");
  expect((await runSync()).status).toBe("pulled");
}

beforeEach(() => {
  devices.A = new Map();
  devices.B = new Map();
  current = devices.A;
  cloud = null;
  beforePut = null;
});

// ── Scenarios ─────────────────────────────────────────────────────────────────

describe("sync between two devices", () => {
  it("keeps cards added offline on both devices (the v0.4.0 data-loss case)", async () => {
    await bothSyncedWith([["A", 1]]);
    on("A"); writeCollection([["A", 1], ["X", 1]]);
    on("B"); writeCollection([["A", 1], ["Y", 2]]);

    on("A"); expect((await runSync()).status).toBe("pushed");
    on("B"); expect((await runSync()).status).toBe("merged");
    on("A"); expect((await runSync()).status).toBe("pulled");

    expect(cloudCollection()).toEqual({ A: 1, X: 1, Y: 2 });
    on("A"); expect(readCollection()).toEqual({ A: 1, X: 1, Y: 2 });
    on("B"); expect(readCollection()).toEqual({ A: 1, X: 1, Y: 2 });
  });

  it("propagates a deletion and keeps a backup", async () => {
    await bothSyncedWith([["A", 1], ["B", 3]]);
    on("A"); writeCollection([["A", 1]]);
    expect((await runSync()).status).toBe("pushed");
    expect([...current.keys()].some((p) => p.startsWith("/u/backups/pre-sync-"))).toBe(true);

    on("B"); expect((await runSync()).status).toBe("pulled");
    expect(readCollection()).toEqual({ A: 1 });
  });

  it("asks only when both devices changed the same card, and applies the choice", async () => {
    await bothSyncedWith([["A", 1], ["B", 1]]);
    on("A"); writeCollection([["A", 2], ["B", 1]]);
    expect((await runSync()).status).toBe("pushed");

    on("B"); writeCollection([["A", 5], ["B", 4]]);
    const outcome = await runSync();
    if (outcome.status !== "conflict") throw new Error(`expected conflict, got ${outcome.status}`);
    expect(outcome.conflicts.map((c) => c.cardCode)).toEqual(["A"]);

    const result = await resolveConflicts(outcome, new Map([[outcome.conflicts[0].key, "remote"]]));
    expect(result.status).toBe("merged");
    expect(readCollection()).toEqual({ A: 2, B: 4 });
    expect(cloudCollection()).toEqual({ A: 2, B: 4 });
  });

  it("retries when another device pushes in between, without losing either change", async () => {
    await bothSyncedWith([["A", 1]]);
    on("A"); writeCollection([["A", 1], ["X", 1]]);

    beforePut = () => {
      cloud = {
        data: { collection: [{ id: 1, cardCode: "A", quantity: 1, location: "Binder", region: "EN" },
                             { id: 2, cardCode: "Y", quantity: 1, location: "Binder", region: "EN" }],
                wishlist: [], locations: ["Binder"] },
        version: clock++,
      };
    };
    expect((await runSync()).status).toBe("merged");
    expect(cloudCollection()).toEqual({ A: 1, X: 1, Y: 1 });
  });

  it("gives up after repeated 409s instead of looping forever", async () => {
    await bothSyncedWith([["A", 1]]);
    on("A"); writeCollection([["A", 2]]);
    const realFetch = fakeFetch;
    vi.stubGlobal("fetch", (url: string, init?: RequestInit) =>
      init?.method === "PUT" ? Promise.resolve(new Response("{}", { status: 409 })) : realFetch(url, init));
    try {
      const outcome = await runSync();
      expect(outcome.status).toBe("error");
    } finally {
      vi.stubGlobal("fetch", realFetch);
    }
  }, 10_000);

  it("refuses to sync a corrupted local file instead of wiping the cloud", async () => {
    await bothSyncedWith([["A", 1]]);
    on("A"); current.set("/u/collection.json", { content: "{not json", mtime: clock++ });
    const outcome = await runSync();
    expect(outcome.status).toBe("error");
    expect(cloudCollection()).toEqual({ A: 1 });
  });

  it("shows the first-login choice when a device with its own data meets existing cloud data", async () => {
    on("A"); writeCollection([["A", 1]]);
    await runSync();
    on("B"); writeCollection([["Z", 1]]);
    expect((await runSync()).status).toBe("first_login");
  });

  it("silently pulls onto an empty new device", async () => {
    on("A"); writeCollection([["A", 1]]);
    await runSync();
    on("B");
    expect((await runSync()).status).toBe("pulled");
    expect(readCollection()).toEqual({ A: 1 });
  });

  it("seeds the base from v0.4.0 sync-meta so deletions are not undone after updating", async () => {
    await bothSyncedWith([["A", 1], ["B", 1]]);
    on("B");
    current.delete("/u/sync-base.json");
    const mtime = Math.max(...["collection", "wishlist", "locations"].map((f) => current.get(`/u/${f}.json`)!.mtime));
    current.set("/u/sync-meta.json", { content: JSON.stringify({ lastSyncedAt: cloud!.version, lastLocalAt: mtime }), mtime: clock++ });

    on("A"); writeCollection([["A", 1]]);
    await runSync();
    on("B");
    expect((await runSync()).status).toBe("pulled");
    expect(readCollection()).toEqual({ A: 1 });
  });
});
