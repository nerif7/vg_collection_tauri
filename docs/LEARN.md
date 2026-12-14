# VG Collection — Technical Learning Journal

A deep-dive into the architecture, decisions, and implementation details of this project.
Written for anyone — from recruiter to fellow junior developer — who wants to understand
not just *what* the code does, but *why* it was built this way.

---

## Table of Contents

1. [Why This Project Exists](#1-why-this-project-exists)
2. [Architecture Overview](#2-architecture-overview)
3. [Decision Log](#3-decision-log)
   - [Why Tauri, not Electron?](#31-why-tauri-not-electron)
   - [Why Vanilla TypeScript, not React or Vue?](#32-why-vanilla-typescript-not-react-or-vue)
   - [Why IndexedDB for everything?](#33-why-indexeddb-for-everything)
   - [Why Virtual Rendering?](#34-why-virtual-rendering)
   - [Why one file, one responsibility?](#35-why-one-file-one-responsibility)
   - [Why TypeScript strict mode?](#36-why-typescript-strict-mode)
   - [Why SHA-based auto-update?](#37-why-sha-based-auto-update-instead-of-just-a-timer)
   - [Why replace IndexedDB with JSON files?](#38-why-replace-indexeddb-with-json-files-pre-phase-4)
   - [Error handling without circular deps](#39-error-handling-without-circular-dependencies)
4. [Deep Dives](#4-deep-dives)
   - [IndexedDB: How It Really Works](#41-indexeddb-how-it-really-works)
   - [VirtualList Algorithm](#42-virtuallist-algorithm)
   - [VirtualGrid Algorithm](#43-virtualgrid-algorithm)
   - [TypeScript Module Architecture](#44-typescript-module-architecture)
   - [Tauri: WebView + Rust Bridge](#45-tauri-webview--rust-bridge)
5. [Performance Analysis](#5-performance-analysis)
6. [What I Would Do Differently](#6-what-i-would-do-differently)

---

## 1. Why This Project Exists

I had an older Electron app — `tcg_library` — that tracked my Cardfight!! Vanguard card
collection. It worked fine on desktop, but it had a fundamental problem: **I couldn't use
it at a card shop.**

When you're browsing cards at a shop, you want to quickly check: "Do I already own this?
How many copies? Which binder?" The Electron app is installed only on my PC at home.
Android support for Electron requires a completely separate codebase (React Native, Ionic,
or similar), which was not worth the effort for a personal tool.

**Tauri 2.x** solves this. The same codebase — same HTML/CSS/JS frontend — can compile
to a Windows `.msi` installer *and* an Android APK. The rewrite also gave me an
opportunity to learn:

- How to build a desktop app without a JS framework
- How IndexedDB works at a lower level than most tutorials show
- How to implement virtual rendering from scratch
- How Tauri differs from Electron architecturally

---

## 2. Architecture Overview

```
┌──────────────────────────────────────────────────────────┐
│                     index.html                           │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────────┐  │
│  │ Collection  │  │  Wishlist   │  │     Browse      │  │
│  │    Tab      │  │    Tab      │  │      Tab        │  │
│  └──────┬──────┘  └──────┬──────┘  └────────┬────────┘  │
│         │                │                   │           │
│  ┌──────▼────────────────▼───────────────────▼────────┐  │
│  │                    main.ts                         │  │
│  │          (orchestration + global state)            │  │
│  └──────┬─────────────────────┬──────────────────────┘  │
│         │                     │                          │
│  ┌──────▼──────┐    ┌─────────▼────────┐                │
│  │collection-  │    │    cache.ts       │                │
│  │   db.ts     │    │ (card DB cache)   │                │
│  │(collection  │    └─────────┬─────────┘                │
│  │ + wishlist) │              │                          │
│  └─────────────┘    ┌─────────▼─────────┐               │
│                     │  JSON files in     │               │
│                     │  {exe}/userdata/   │               │
│                     └────────────────────┘               │
└──────────────────────────────────────────────────────────┘
```

**Data flows:**

1. On startup → `cache.ts` loads card data from `userdata/cache/cards.json` (or fetches from GitHub)
2. Cards are passed down to each tab's init function
3. `collection-db.ts` handles all reads/writes for the user's own data via `userdata/collection.json` and `userdata/wishlist.json`
4. `VirtualList` and `VirtualGrid` handle rendering — only visible items are in the DOM
5. Tauri wraps the entire WebView in a native window (Rust process manages the OS layer)

**Module categories:**

| Category | Files |
|---|---|
| Data / Storage | `cache.ts`, `collection-db.ts` |
| Types | `types.ts` |
| Pure logic | `filters.ts` |
| UI — Tab views | `collection-tab.ts`, `wishlist-tab.ts`, `main.ts` (Browse) |
| UI — Rendering | `virtual-list.ts`, `virtual-grid.ts`, `card-row.ts`, `card-tile.ts`, `collection-row.ts`, `collection-grouped.ts` |
| UI — Shared | `card-preview.ts`, `confirm-dialog.ts`, `location-manager.ts` |
| Wiring | `tab-nav.ts`, `filter-bar.ts` |

---

## 3. Decision Log

### 3.1 Why Tauri, not Electron?

**Electron** bundles an entire Chromium browser + a Node.js runtime into every app. That
is why every Electron app is 80–150 MB and uses 200–400 MB of RAM even at idle — it's
literally shipping a browser.

**Tauri** uses the *operating system's existing WebView* (Edge WebView2 on Windows,
WebKitGTK on Linux, WKWebView on macOS/iOS, Android System WebView on Android). No
bundled browser → the installer is ~5 MB instead of ~85 MB.

The Rust backend also uses far less memory than Node.js. A typical Tauri app idles at
~50–80 MB RAM vs ~250 MB for Electron.

**The deciding factor for this project** was Android support. Tauri 2.x can compile to
Android APK from the same frontend code. Electron cannot. This is architecturally the
correct choice for the use case: checking your collection at a card shop using your phone.

**Trade-off:** Tauri is less mature than Electron. Some plugins don't exist yet, and the
Android target requires more setup. But for a personal tool with a small feature set, this
is an acceptable trade-off.

---

### 3.2 Why Vanilla TypeScript, not React or Vue?

This is the most unusual decision in the project, and probably the first question any
developer will ask.

**React/Vue are not free.** They add:
- 40–100 KB of runtime JavaScript to every page load
- A virtual DOM reconciliation system that adds a layer of indirection between your data
  and the actual DOM
- A mental model (components, hooks, reactivity) that you must learn and maintain
- Build complexity (Babel, webpack/vite config, JSX/SFCs)

For a project with 24,000 cards and performance as a primary concern, every millisecond
matters. Adding a framework runtime that re-renders components on every state change would
work against the goal.

**The key insight:** This app has a *small number of distinct views*. It is not a
dynamic SPA with dozens of reusable components. It's three tabs, each with a list, a
filter bar, and a preview pane. That's maybe 15–20 DOM elements per "component". Vanilla
DOM manipulation is perfectly readable at this scale.

**What we lose without React:**
- No automatic re-rendering when state changes (we call `refresh()` manually)
- No component composition (we use functions that return `HTMLElement`)
- No state management library (we use module-level variables)

**What we gain:**
- Zero framework overhead — the entire app JavaScript bundle is ~44 KB
- Full control over when and what re-renders (crucial for virtual list performance)
- No version upgrades, no breaking changes, no dependency conflicts
- Any junior developer who knows HTML/CSS/JS can read and understand this code

---

### 3.3 Why IndexedDB for Everything?

The card database is ~10 MB of JSON. The user's collection data must survive browser
refreshes and app restarts.

**Why not `localStorage`?**

`localStorage` has a practical limit of ~5 MB. Trying to store 10 MB there will either
silently truncate or throw a `QuotaExceededError`. It's also synchronous — calling
`localStorage.setItem()` with 10 MB of data blocks the main thread for tens of
milliseconds.

```javascript
// This would block the UI for ~50ms with 10MB of data
localStorage.setItem("cards", JSON.stringify(allCards)); // ❌ too slow, too small
```

**Why not `sessionStorage`?**

Same limits as `localStorage`, plus data is lost when the tab/window closes.

**Why not a file on disk (via Tauri)?**

We could use Tauri's `tauri::command` to write a JSON file to the user's filesystem. But
then we'd need to implement our own serialization, file locking, atomic writes, and
migration logic when the data format changes. IndexedDB handles all of this for free.

**Why not SQLite via a Tauri plugin?**

This was the main alternative considered. SQLite would give us proper relational queries,
transactions with rollback, and better performance for complex queries. But the trade-off:

- Requires a Rust plugin (`tauri-plugin-sql`) and compiling Rust bindings
- The schema must be declared in SQL, not TypeScript
- All queries go through an async Tauri IPC bridge (slow for high-frequency reads)
- Our queries are simple: getAll, getByIndex, put, delete. IndexedDB handles these natively.

**IndexedDB wins for this use case** because all our data access patterns are trivially
expressible as key-value or index lookups. We never need joins.

> **Update (Pre-Phase 4):** IndexedDB was later replaced with JSON files in
> `{exe-dir}/userdata/`. The reason is portability — IndexedDB stores data in
> `%AppData%\WebView2\...` which is not removed when you delete the app folder.
> See [section 3.8](#38-why-replace-indexeddb-with-json-files-pre-phase-4) for the full reasoning.

---

### 3.4 Why Virtual Rendering?

Try opening a `<ul>` with 24,000 `<li>` elements. The browser must:
1. Create 24,000 DOM nodes
2. Calculate layout for all of them (width, height, position)
3. Paint them all to the GPU

On a modern machine this takes 500–2000 ms. The resulting page uses 200–400 MB of memory
just for the DOM. Scrolling becomes janky because the GPU must composite thousands of
layers.

**Virtual rendering** solves this by a simple insight: *the user can only see ~10–15 rows
at a time.* Why render 24,000?

Instead of creating 24,000 DOM nodes, we:
1. Create a single "spacer" div whose height equals `24000 × rowHeight` — this makes the
   scrollbar appear correctly sized
2. As the user scrolls, calculate which rows are currently visible
3. Render *only those rows* as absolutely-positioned divs inside the spacer

The DOM always contains at most ~20–30 nodes. Scroll performance is smooth because the
GPU composites only what's visible.

---

### 3.5 Why One File, One Responsibility?

Early in development, it's tempting to put everything in one big file. It's faster. You
don't have to think about module boundaries. But as the project grows, a 1000-line file
becomes impossible to reason about: where does a change need to go? What does changing
this function break?

The rule in this project: **one file = one clear concern**. Examples of how this plays
out:

- `filters.ts` has *zero* DOM imports. It only knows about data. This means you can test
  it without a browser — just call the functions with mock data.
- `virtual-list.ts` knows nothing about cards, collections, or the app. It's a generic
  `VirtualList<T>` that works with any type.
- `types.ts` is the single source of truth for all interfaces. If `Card` changes, there
  is exactly one place to change it, and TypeScript will immediately tell you everywhere
  the change breaks.

**The cost:** More import statements. More files to navigate. But the benefit — knowing
*exactly where to look* when something breaks — outweighs this.

---

### 3.6 Why TypeScript Strict Mode?

TypeScript without `strict: true` is closer to JavaScript with optional type hints. You
can write `function foo(x: any)` and TypeScript won't complain. Strict mode eliminates
this escape hatch.

What strict mode enforces:
- `noImplicitAny` — you cannot have untyped variables; every variable must have an
  inferred or explicit type
- `strictNullChecks` — `null` and `undefined` are not assignable to non-nullable types;
  you must explicitly handle them
- `strictFunctionTypes` — function type variance is checked correctly

In practice this means:

```typescript
// Without strict — TypeScript silently allows this, runtime error at 3am
function getCardName(card) {
  return card.name.toUpperCase(); // crashes if card is null
}

// With strict — TypeScript forces you to handle the null case
function getCardName(card: Card | null): string {
  return card?.name.toUpperCase() ?? "Unknown";
}
```

Every runtime bug prevented by the type checker is a bug that never reaches the user.
For a personal tool this matters less, but for portfolio demonstration it shows discipline.

---

### 3.7 Why SHA-based auto-update instead of just a timer?

The naive update strategy is: re-fetch `cards.json` every 7 days. This works, but has
a problem — if the database is updated on day 2, users wait 5 more days to get the new
cards. If updated on day 6, they wait 1 day. The staleness window averages 3.5 days.

The better strategy: on every startup, ask GitHub *"has cards.json changed since I last
fetched?"* — using the GitHub Commits API. This returns the latest commit SHA in ~50ms
(no big download). If the SHA matches the cached SHA, skip. If different, fetch the new
`cards.json` in the background.

```typescript
async function checkForUpdates(meta: CacheMeta): Promise<void> {
  showUpdateSpinner(true);
  try {
    const latestSha = await fetchLatestCommitSha();   // ~50ms, just metadata
    if (!latestSha || latestSha === meta.lastCommitSha) return; // up to date
    await doFetchAndCache();                           // ~854ms, re-fetch full data
    showToast(`Cards updated — ${allCards.length.toLocaleString("id-ID")} cards loaded.`);
  } finally {
    showUpdateSpinner(false);
  }
}
```

**Why non-blocking?** The `checkForUpdates()` call is fire-and-forget — the UI loads
from cache instantly (~135ms) and the SHA check runs in parallel. The user sees the app
working immediately; if an update arrives, a toast appears without any page reload.

**Rate limit handling:** The GitHub API allows 60 unauthenticated requests per hour. A
`fetchLatestCommitSha()` that returns `null` (due to rate limiting or network error) is
treated as "up to date" — the app falls back to the 7-day staleness threshold. No user-
visible error for a background check failure.

**Trade-off:** This requires a network round-trip on every startup. For offline use, the
SHA check fails silently and cached data is used as-is. Acceptable for a personal tool.

---

### 3.10 Extracting a DOM builder with callbacks instead of module state access

`buildEditSection` in `collection-tab.ts` grew to 122 lines. It built the qty/move/remove
edit UI for the collection preview pane. Extracting it to `collection-edit.ts` required
deciding how it communicates back to its caller.

**The problem:** the function's event handlers needed to:
- Update `allEntries` (module-level state in `collection-tab.ts`)
- Call `applyFilters()`, `renderStats()`, `closePreview()` (private functions)
- Trigger `loadCollectionTab()` after a move

**Three options:**

**Option A — Pass all state by reference:** Pass `allEntries`, `virtualList`, etc. as
arguments. Fragile — JS passes arrays by reference but reassigning (`allEntries = filtered`)
wouldn't be seen by the caller. Only mutations would propagate, not reassignments.

**Option B — Export everything from collection-tab.ts:** Make private functions public and
import them in `collection-edit.ts`. Creates tight coupling and circular dependency risk.

**Option C — Callbacks (chosen):**
```typescript
export interface EditCallbacks {
  onQtyChanged: (updatedEntry: CollectionEntry) => void;
  onRemoved: (id: number) => void;
  onMoved: (entry: CollectionEntry, toLocation: string, qty: number) => Promise<void>;
}
```

`collection-edit.ts` handles: DOM building + DB writes (`updateCollectionEntry`,
`removeCollectionEntry`) + `showConfirm` dialogs.

`collection-tab.ts` supplies callbacks that close over module state:
```typescript
buildEditSection(entry, locations, {
  onQtyChanged: (updated) => { syncEntryInList(updated); renderStats(); onCollectionChanged?.(); },
  onRemoved:    (id)      => { allEntries = allEntries.filter(e => e.id !== id); applyFilters(); ... },
  onMoved:      async (e, loc, qty) => { await movePartial(e, loc, qty); await loadCollectionTab(); ... },
})
```

**Result:** `collection-edit.ts` has zero knowledge of collection-tab internals.
`collection-tab.ts` drops from 493 → ~375 lines. Dependencies flow only one direction.

---

### 3.9 Cross-tab shared state: callback pattern vs. direct import

The `collectionQtyMap` in `main.ts` is derived state — a `Map<cardCode, totalQty>`
built from the collection store and used by Browse tab rows to render the ×N badge.

**The problem:** `collection-tab.ts` mutates the collection store (remove, qty change,
move) but `main.ts` doesn't know when to re-derive the map. Two solutions exist:

**Option A — Direct import (rejected):**
```typescript
// collection-tab.ts
import { refreshCollectionOverlay } from "./main.ts"; // circular dependency!
```
`main.ts` imports `collection-tab.ts`; `collection-tab.ts` importing `main.ts` creates
a circular module graph. TypeScript allows circular imports in some cases, but they are
fragile and make dependency flow hard to reason about.

**Option B — Callback at init time (chosen):**
```typescript
// main.ts
initCollectionTab(allCards, () => { refreshCollectionOverlay().catch(() => {}); });

// collection-tab.ts
let onCollectionChanged: (() => void) | null = null;
export function initCollectionTab(cards: Card[], onChange?: () => void): void {
  onCollectionChanged = onChange ?? null;
  // ...
}
// In every mutation handler:
onCollectionChanged?.();
```

**Why Option B?** The callback is passed *down* from parent (`main.ts`) to child
(`collection-tab.ts`). Dependency only flows one direction: `main.ts → collection-tab.ts`.
`collection-tab.ts` doesn't need to know what `main.ts` does with the notification — it
just fires the callback. This is the same pattern React uses for `onChange` props.

---

### 3.8 Why Rust-side file dialog instead of TypeScript plugin API?

For Export/Import, two approaches were available in Tauri 2.x:

**Option A — TypeScript plugin API:**
```typescript
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
const path = await save({ filters: [{ name: "JSON", extensions: ["json"] }] });
if (path) await writeTextFile(path, content);
```

**Option B — Rust commands (chosen):**
```rust
#[tauri::command]
async fn export_backup(app: tauri::AppHandle, content: String) -> Result<bool, String> {
    let path = app.dialog().file()
        .add_filter("JSON Backup", &["json"])
        .set_file_name("vg_collection_backup.json")
        .blocking_save_file();
    let Some(path) = path else { return Ok(false) };
    let p = path.into_path().map_err(|e| e.to_string())?;
    std::fs::write(p, content).map_err(|e| e.to_string())?;
    Ok(true)
}
```

**Why Option B?**
- Option A requires configuring `tauri-plugin-fs` scope permissions — specifying which
  directories the webview is allowed to write to. For user-chosen save paths (which can
  be anywhere), this requires a broad wildcard scope, which is a security trade-off.
- Option B lets Rust handle both the dialog and file I/O. `std::fs` has no scope
  restrictions — it's the Rust process, not the webview, doing the file write. Only
  `tauri-plugin-dialog` is needed (no `tauri-plugin-fs`).
- Simpler capability config: `"dialog:default"` only, no fs scope declarations.

**Key discovery:** `FilePath` (returned by `blocking_save_file`) is an enum from
`tauri-plugin-fs` that wraps either a `PathBuf` (desktop) or a URL (mobile/Android
content URIs). Use `path.into_path()` to extract the `PathBuf`, which always succeeds
on desktop.

---

### 3.8 Why Replace IndexedDB with JSON Files? (Pre-Phase 4)

The app was originally built with IndexedDB for all local storage — card cache, collection,
wishlist, and locations. For development and browser testing, IndexedDB is the right choice:
it's fast (~119 ms to load 10 MB), reliable, and works without any native dependencies.

**The portability problem:**

IndexedDB on Windows (via WebView2) stores its data at:
```
C:\Users\<Name>\AppData\Roaming\com.nerif.vgcollection\EBWebView\...
```

This is completely separate from the app's install folder. If a user:
1. Copies `VGCollection.exe` to a USB drive → no data comes with it
2. Deletes the app folder → data stays behind in `%AppData%`
3. Moves the exe to a different PC → starts with a fresh empty database

This is the opposite of "portable." A portable app should behave like a folder: copy the
folder, get the data. Delete the folder, clean uninstall.

**Why JSON files in `{exe-dir}/userdata/`?**

```
install-dir/
├── VGCollection.exe
└── userdata/
    ├── collection.json    ← CollectionEntry[]
    ├── wishlist.json      ← WishlistEntry[]
    ├── locations.json     ← string[]
    └── cache/
        ├── cards.json     ← Card[] (10 MB)
        └── cards-meta.json ← CacheMeta
```

- Delete the folder → everything is gone. True uninstall.
- Copy the folder → your collection travels with you.
- Inspect your data at any time — it's plain JSON.
- No migration logic needed for v0.1.0 (no existing users).

**Implementation: custom Rust commands, not `tauri-plugin-fs`**

`tauri-plugin-fs` is a Tauri plugin that lets the webview read/write files with permission
scopes. For our use case, we chose **custom Rust commands** instead:

```rust
#[tauri::command]
fn get_userdata_dir() -> Result<String, String> {
    let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_dir = exe_path.parent().ok_or("exe has no parent directory")?;
    Ok(exe_dir.join("userdata").to_string_lossy().into_owned())
}

#[tauri::command]
fn read_text_file(path: String) -> Result<Option<String>, String> { /* std::fs */ }

#[tauri::command]
fn write_text_file(path: String, content: String) -> Result<(), String> { /* std::fs + create_dir_all */ }
```

**Why custom commands over `tauri-plugin-fs`?**
- No extra dependency in `Cargo.toml`
- No capability scope configuration needed — the Rust process reads/writes freely
- `write_text_file` automatically creates parent directories (`create_dir_all`)
- `read_text_file` returns `Option<String>` — `None` if file doesn't exist, not an error

**`collection-db.ts` design after refactor:**

The IDB transaction model is replaced with a simple read-modify-write pattern:
```typescript
export async function mergeOrAdd(cardCode: string, location: string, qty: number): Promise<void> {
  const entries = await loadCollectionFile();          // read
  const existing = entries.find(...);
  if (existing) { existing.quantity += qty; }          // modify
  else { entries.push({ id: nextId(entries), ... }); }
  await saveCollectionFile(entries);                   // write
}
```

For a single-user desktop app with a small collection (< 500 entries), this is simpler
and more readable than IDB transactions — and fast enough (a few milliseconds per operation).

`deduplicateCollection()` was refactored from N reads+writes (one per duplicate group) to
a single read + single write over the entire collection array.

**Trade-off acknowledged:** If two simultaneous writes happened (e.g., user rapidly clicks +/−),
the second read might see stale data and overwrite the first write. In a single-user desktop
app with sequential UI interactions, this is not a real concern. IDB transactions would handle
this correctly, but the complexity is not worth it here.

### 3.11 Why Tailwind CSS v4 with `@theme inline`, not utility classes in JS

The original `styles.css` was hand-written CSS with custom properties (`--bg`, `--accent`, etc.) for theming. It worked but wasn't mobile-first and had no systematic design scale.

**Why Tailwind v4 specifically?**

Tailwind v4 dropped the `tailwind.config.js` file and moved entirely to CSS: you configure tokens inside CSS itself with `@theme`. This makes it trivially compatible with Vite and any bundler — just add `@tailwindcss/vite` plugin, and it works.

**Why not write utility classes directly in TypeScript DOM builders?**

```typescript
// Tempting approach
div.className = "flex items-center gap-2 bg-white dark:bg-gray-900 px-4 py-2";
```

This breaks the separation between behavior (TypeScript) and appearance (CSS). It also means every DOM builder becomes dependent on Tailwind's class names, making refactoring harder. Instead, we use **semantic class names** in TypeScript (`"card-row"`, `"preview-pane"`) and define those classes using Tailwind utilities inside `@layer components` in CSS:

```css
@layer components {
  .card-row {
    @apply flex items-center gap-2 px-4 py-2; /* or write plain CSS */
  }
}
```

This keeps TypeScript clean and CSS authoritative. All existing TypeScript files required zero changes during the Tailwind migration.

**`@theme inline` — design tokens as CSS variables:**

```css
@theme inline {
  --color-bg:     var(--bg);
  --color-accent: var(--accent);
}
```

The `inline` keyword means Tailwind generates utility classes that reference the CSS variable directly (e.g., `bg-bg` → `background-color: var(--bg)`). When the variable changes (dark mode toggle), all utilities update automatically — no `dark:` variant needed in markup.

**Dark mode implementation:**

```css
:root:not([data-theme="light"]) { /* OS dark, unless manually set to light */ }
[data-theme="dark"] { /* manual override */ }
```

This two-selector pattern allows both OS-preference and manual override without JavaScript fighting CSS. The toggle button sets `document.documentElement.setAttribute("data-theme", ...)` and persists to `localStorage`.

---

### 3.12 Android back button via `popstate` — no plugin needed

Android's hardware/gesture back button is a frequent source of friction in WebView apps. Tauri 2 doesn't yet expose a first-class back-button event on the TypeScript side. But the WebView forwards back presses to the browser's history API — which fires `popstate` when history goes back.

**The trick:**

```typescript
// Push one history entry on app start
window.history.pushState({ tag: "app" }, "");

window.addEventListener("popstate", () => {
  // Back was pressed — this fires after the history pop
  // ... handle it, then re-push to stay interactable
  window.history.pushState({ tag: "app" }, "");
});
```

Every `popstate` fires after the browser has already popped one history entry. By immediately re-pushing, the app always has one history entry, so the next back press also fires `popstate`. When we want the app to exit, we simply do **not** re-push — the history stack empties, and Android's Activity exits naturally.

**Priority order in the handler:**

1. If any preview pane is open → close it (DOM class check: `element.classList.contains("is-open")`)
2. If no preview, first back → show toast + re-push + set `exitPending` flag with 2s timer
3. If `exitPending` true → clear timer, don't re-push → next back exits the app

No Tauri plugin, no Rust changes, no `finish()` Android call. Works entirely in TypeScript.

**Trade-off:** Relies on WebView forwarding back presses via history. If Tauri's Android implementation changes how it handles back-press interception, this could break.

---

### 3.13 Swipe-to-dismiss: why `passive: false` matters

The first implementation of swipe-to-dismiss used `{ passive: true }` on `touchmove`:

```typescript
pane.addEventListener("touchmove", (e) => {
  pane.style.transform = `translateY(${delta}px)`; // visual drag
}, { passive: true });
```

This silently failed. `passive: true` tells the browser: "this listener won't call `preventDefault()`." The browser uses this guarantee to start scrolling the element immediately, without waiting for the handler. The result: the browser scrolled the pane's content and our `transform` competed with it — the pane wouldn't move.

**The fix: `passive: false` + explicit `preventDefault()`:**

```typescript
pane.addEventListener("touchmove", (e) => {
  if (mode === "dismiss") {
    e.preventDefault(); // block browser scroll
    pane.style.transform = `translateY(${Math.max(0, delta)}px)`;
  }
  // if mode === "scroll": don't preventDefault → browser scrolls normally
}, { passive: false });
```

The `mode` variable is set on the first significant movement (> 5px threshold):
- Moving **down** when `scrollTop === 0` → `mode = "dismiss"` → we take over
- Any other direction, or scrolled down → `mode = "scroll"` → browser takes over

This is crucial: with `passive: false` on the entire pane, calling `preventDefault()` unconditionally would break scrolling. We only call it when we've committed to the dismiss gesture. On `touchend`, if `delta > 80px` and mode was dismiss → call `onDismiss()`.

**`overscroll-behavior: none`** on the pane prevents Android's pull-to-refresh from interfering during the gesture.

---

### 3.9 Error Handling Without Circular Dependencies

The app has multiple modules that need to surface errors to the user as toast notifications:
`cache.ts`, `collection-db.ts`, `collection-tab.ts`, `wishlist-tab.ts`, etc. But `showToast`
was originally defined in `main.ts`, which orchestrates everything — creating a circular
dependency if any other module tried to import it.

**Solution: Extract to `toast.ts`**

A minimal module with no dependencies of its own:
```typescript
export function showToast(msg: string, kind?: "error"): void { ... }
```

Any module can import it without creating a dependency cycle. Error toasts use a red style
and show for 6 seconds (vs 3.5s for normal toasts), giving the user time to read file paths.

**Two failure modes, two strategies:**

1. **Read failures (corrupted JSON):** The load functions distinguish "file missing" (`content === null`)
   from "file corrupt" (`JSON.parse` throws). Missing files return empty/null silently — this is
   normal on first run. Corrupt files show a toast with the exact file path so the user knows
   what to delete to reset.

2. **Write failures (disk full, permissions):** Save functions re-throw with the file path prepended
   to the error message. Call sites (click handlers in collection-tab.ts etc.) have no try/catch —
   so the error becomes an unhandled promise rejection. A single global handler in `main.ts` catches
   all of these and shows them as error toasts:
   ```typescript
   window.addEventListener("unhandledrejection", (e) => {
     showToast(`❌ ${e.reason instanceof Error ? e.reason.message : String(e.reason)}`, "error");
     e.preventDefault();
   });
   ```
   This keeps every individual call site clean while still guaranteeing errors reach the user.

---

### 3.14 Why Cloudflare Workers + D1 over a traditional backend?

The cloud sync feature (Phase 10) needed a backend. Evaluated options:

| Option | Cost | Maintenance | Cold start |
|---|---|---|---|
| AWS Lambda + RDS | ~$5–15/month | High (VPC, IAM, certs) | ~500ms |
| Heroku / Render | ~$7/month | Medium | ~1s (free tier) |
| VPS (DigitalOcean) | ~$6/month | High (OS, nginx, updates) | — |
| **Cloudflare Workers + D1** | **Free** (100k req/day) | **Zero** | **<10ms** |

**Cloudflare Workers wins on every dimension for this use case:**
- Free tier: 100k requests/day. 50 users × 10 syncs/day = 500 req/day — limit is 200× headroom.
- D1 is SQLite at the edge — same SQL queries, no connection pooling complexity.
- No server to maintain: no OS patches, no SSL renewal, no nginx config.
- Edge network: requests served from the nearest Cloudflare datacenter, not a single region.
- `wrangler deploy` — one command to deploy. No Docker, no CI pipeline needed.

**The trade-off:** D1 is still a beta product. For a personal tool used by ~5 people, this is acceptable risk. If Cloudflare deprecates it, migrating to any SQL database would require minimal schema changes.

---

### 3.15 Why server-issued JWT, not the Google token directly?

When the user signs in with Google, we receive a Google ID token (valid 1 hour). Two options:

**Option A — Use Google token directly:** Store it, send it with every API request. Worker verifies with Google's public keys.
- Problem: expires in 1 hour → user must re-authenticate every hour. Unacceptable UX.
- "Silent refresh" (offline access + refresh token) is complex for native apps.

**Option B — Exchange for a Worker-issued JWT (chosen):**
1. Client sends Google code + PKCE verifier to Worker.
2. Worker exchanges with Google → receives Google token → verifies identity.
3. Worker issues **its own** JWT (HMAC-SHA256), valid **30 days**.
4. Client stores this JWT; Google is never contacted again.

This is the standard pattern used by every production app with social login. The Google token is a one-time "proof of identity" — the app's own session token governs the session length.

**Why JWT, not a session cookie?**
Native apps (Tauri) don't have browser cookie storage. JWTs in a local file (`userdata/auth.json`) are the standard equivalent.

---

### 3.16 Why loopback redirect URI, not a custom URI scheme?

OAuth requires a redirect URI to return the authorization code after login. Two options for native apps:

**Option A — Custom URI scheme:** `vgcollection://auth/callback`
- Register the scheme in AndroidManifest.xml and tauri.conf.json.
- Problem: Google OAuth explicitly rejects custom URI schemes for desktop app clients since 2019, citing security concerns (any app can register the same scheme).
- Error: `Error 400: redirect_uri_mismatch — "This app is trying to use an incorrect redirect_uri"`

**Option B — Loopback HTTP redirect (chosen):** `http://127.0.0.1:PORT/callback`
- Tauri Rust backend starts a temporary TCP listener on a random port.
- Browser redirects to `http://127.0.0.1:PORT/callback?code=...` → Rust captures the code → emits Tauri event to frontend.
- Google accepts loopback URIs for all native app types (it's in RFC 8252 — OAuth 2.0 for Native Apps).
- Works on both desktop AND Android — Chrome on Android can reach the device's own loopback address.

**Android reliability:** When the app returns from the browser, the WebView may have been killed by Android. A `pending-oauth.txt` file written by the Rust HTTP handler acts as a fallback. On `window.focus`, the JS polls this file and picks up the code even if the Tauri event was missed.

---

### 3.17 The clock skew problem and the `lastLocalAt` solution

**The bug:** After a pull from cloud, the next sync would show a false "conflict" even though no changes were made locally.

**Root cause:** The sync dirty detection worked like this:
```
localDirty = localMtime > lastSyncedAt
```

Where `lastSyncedAt` was the *server timestamp* from the last sync response. On Android, if the device clock was ahead of Cloudflare's clock by even a few seconds:
- Files written at device time `T_device = 1748520000.500`
- Server responded at `T_server = 1748519998.000` (device is 2.5s ahead)
- `lastSyncedAt = T_server + 1 = 1748519999.001`
- Next check: `localMtime (1748520000.500) > lastSyncedAt (1748519999.001)` → **true** → false dirty!

**The fix:** Track two separate values in `sync-meta.json`:
```json
{ "lastSyncedAt": 1748519998000, "lastLocalAt": 1748520000500 }
```

- `lastSyncedAt` = server timestamp → used only to check if *remote* has changed (`remoteDirty`)
- `lastLocalAt` = actual local file mtime at sync time → used to check if *local* has changed (`localDirty`)

After a pull, we read the actual mtime of the written files and save that as `lastLocalAt`. After a push, we snapshot `localMtime` (already computed at sync start) as `lastLocalAt`. Clock skew no longer affects dirty detection because we're comparing local timestamps only against each other.

### 3.29 Phase 11: three-way merge instead of timestamp-based dirty flags

**The problem with v0.4.0:** Sync decided *who changed* from timestamps (`localDirty` / `remoteDirty`) and then sent one side wholesale. Timestamps say *that* something changed, not *what*. When both sides had changed without a quantity clash, local was pushed as-is and everything the other device added was silently overwritten. The background push 5s after every edit was worse: it sent no expected version at all, so the Worker could never refuse it.

**The idea:** Keep a third snapshot, the **base**: the last state both sides agreed on (`userdata/sync-base.json`). Every sync compares base, local and remote entry by entry (`cardCode|location|region` → quantity):

| base | local | remote | result |
|---|---|---|---|
| 1 | 1 | 4 | 4 (only remote changed) |
| 1 | – | 1 | deleted (only local changed) |
| 1 | 2 | 5 | **conflict** (both changed, differently) |
| – | 2 | – | 2 (added locally) |

Wishlist and locations use the same rule on membership (present / absent), where a conflict is impossible.

**Why not tombstones?** Tombstones (`deletedAt` per entry) also distinguish "deleted here" from "added there", but they change the stored format on every device and in D1, need a schema migration and a Worker change, and pile up forever. The base costs one extra local file and no format change. A location rename falls out for free: it reads as "old key deleted, new key added".

**Design details worth remembering:**
- `sync-merge.ts` is pure (no `invoke`, no DOM), so the whole decision table is unit-tested, plus a two-device flow test with a fake Worker.
- "Changed?" is now content equality (`snapshotsEqual`), not mtimes, so clock skew no longer matters for deciding what to send.
- The Worker's version check is a single conditional `UPDATE … WHERE last_modified_at = ?`; a separate SELECT-then-write let two devices both pass.
- `id`s are per-device counters, so merged entries get `id`s reassigned (`assignIds`); otherwise deleting one entry could delete another with the same id.
- Sync reads local files *strictly*: `collection-db` falls back to `[]` on corrupted JSON, which under three-way merge would mean "the user deleted everything".
- Upgrading from v0.4.0: if `sync-meta.json` shows one side unchanged since the last sync, that side *is* the old base, so deletions made before updating are not undone.
- The version is owned by the server and always increases (`MAX(now, previous + 1)`), so two writes in the same millisecond still get different versions.
- Every change that touches user data must schedule a sync. Browse, import and Manage Locations were missed in v0.4.0, so their edits only reached the cloud when something else triggered a sync.

**Related hardening:** the webview can call Rust commands, so those commands are the real security boundary. File commands now reject any path outside `userdata/`, and `download_image` only fetches from the Vanguard CDN. An injected script can no longer read or delete arbitrary files.

---

## 4. Deep Dives

### 4.1 IndexedDB: How It Really Works

IndexedDB is a **transactional key-value store** built into every browser. It is
asynchronous, supports large datasets (gigabytes), and persists across sessions.

**Mental model:** Think of it as a database with:
- Multiple **stores** (like tables, but schema-less)
- **Indexes** on store properties (for fast lookups without full scans)
- **Transactions** that group operations atomically

#### Opening the Database

```typescript
// cache.ts — openDB()
export function openDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    //   DB name ──────┐  version ─┐
    const req = indexedDB.open("vg_collection", 3);

    // onupgradeneeded fires when:
    // 1. The DB doesn't exist yet (first run)
    // 2. The version number increased (schema migration)
    req.onupgradeneeded = () => {
      const db = req.result;

      // createObjectStore = create a "table"
      // Only called if the store doesn't exist yet
      if (!db.objectStoreNames.contains("cards")) {
        db.createObjectStore("cards"); // key-value, manual keys
      }

      if (!db.objectStoreNames.contains("collection")) {
        const col = db.createObjectStore("collection", {
          keyPath: "id",        // which field is the primary key
          autoIncrement: true,  // id is assigned automatically
        });
        // Create indexes for fast lookups
        col.createIndex("cardCode", "cardCode", { unique: false });
        col.createIndex("location", "location", { unique: false });
      }
    };

    req.onsuccess = () => resolve(req.result);
    req.onerror   = () => reject(req.error);
  });
}
```

**Why version 3?** Every time the schema changes (new store added, new index), you
increment the version. IndexedDB calls `onupgradeneeded` to run your migration code.
This project has had 3 schema versions as new stores were added (cards → collection →
wishlist → locations).

#### The Transaction Wrapper

Raw IndexedDB API is verbose and callback-heavy. We wrap it in a helper:

```typescript
// collection-db.ts — tx() helper
function tx<T>(
  storeName: string,       // which store to open
  mode: IDBTransactionMode, // "readonly" or "readwrite"
  op: (store: IDBObjectStore) => IDBRequest<T>, // the actual operation
): Promise<T> {
  return new Promise(async (resolve, reject) => {
    try {
      const db    = await openDB();             // get connection
      const t     = db.transaction(storeName, mode); // open transaction
      const store = t.objectStore(storeName);    // get store reference
      const req   = op(store);                  // run the operation

      // IDB is callback-based; we convert to Promise
      req.onsuccess = () => resolve(req.result);
      req.onerror   = () => reject(req.error);
      t.oncomplete  = () => db.close();         // close connection when done
    } catch (err) {
      reject(err);
    }
  });
}
```

**Usage examples:**

```typescript
// Read all entries
export function getAllCollectionEntries(): Promise<CollectionEntry[]> {
  return tx<CollectionEntry[]>("collection", "readonly", (s) => s.getAll());
}

// Write/update a single entry
export function updateCollectionEntry(entry: CollectionEntry): Promise<IDBValidKey> {
  return tx<IDBValidKey>("collection", "readwrite", (s) => s.put(entry));
  // put() = insert if no id, update if id exists
}

// Delete by primary key
export function removeCollectionEntry(id: number): Promise<undefined> {
  return tx<undefined>("collection", "readwrite", (s) => s.delete(id));
}
```

#### The Merge-or-Add Pattern

The most complex IndexedDB operation in the app — adding a card to collection while
deduplicating same `cardCode + location` pairs:

```typescript
// collection-db.ts — mergeOrAdd()
export function mergeOrAdd(cardCode: string, location: string, qty: number): Promise<void> {
  return new Promise(async (resolve, reject) => {
    const db    = await openDB();
    const t     = db.transaction("collection", "readwrite");
    const store = t.objectStore("collection");

    // Use the cardCode index to find ALL entries for this card
    const req = store.index("cardCode").getAll(cardCode) as IDBRequest<CollectionEntry[]>;

    req.onsuccess = () => {
      // Look for an entry that matches both cardCode AND location
      const existing = req.result.find((e) => e.location === location);

      if (existing) {
        // Merge: add to existing quantity
        store.put({ ...existing, quantity: existing.quantity + qty });
      } else {
        // Create: new entry (id is undefined → autoIncrement assigns one)
        store.add({ cardCode, location, quantity: qty });
      }
    };

    req.onerror  = () => reject(req.error);
    t.oncomplete = () => { db.close(); resolve(); };
    t.onerror    = () => reject(t.error);
  });
}
```

**Why is all this in one transaction?** If we used two separate transactions (one to
check, one to write), another operation could sneak in between them and create a
duplicate. A single transaction guarantees the check and write are atomic.

#### Storing 10 MB as a Single Value

The card database is stored as a single giant record:

```typescript
// cache.ts
const CARDS_KEY = "all"; // literal string key

export async function saveCards(cards: Card[]): Promise<void> {
  await tx("cards", "readwrite", (store) => store.put(cards, CARDS_KEY));
  // Stores all 24,000 cards as one value under the key "all"
}

export async function loadCards(): Promise<Card[] | null> {
  return tx<Card[]>("cards", "readonly", (store) => store.get(CARDS_KEY));
}
```

**Why not store each card individually?** We never query by individual card — we always
load all cards and filter in JavaScript. Storing 24,000 individual records would mean
24,000 IDB read operations vs one. The single-value approach loads the entire dataset in
one fast read (~119 ms from cache, measured).

---

### 4.2 VirtualList Algorithm

**The problem:** 24,000 DOM nodes is too many. The solution: only render what's visible.

**Core insight:** If each row is a fixed height (62px), then:
- Row 0 is at `top: 0px`
- Row 1 is at `top: 62px`
- Row N is at `top: N × 62px`
- Total list height = `24000 × 62 = 1,488,000px`

We can make the scrollbar *look* correct by creating a spacer div with height 1,488,000px.
Then we only render the rows that fall within the visible viewport.

#### Full Implementation Walkthrough

```typescript
// virtual-list.ts
export class VirtualList<T> {
  private container: HTMLElement; // the scrollable outer div
  private spacer: HTMLDivElement; // inner div — actual rows go here
  private items: T[] = [];
  private options: Required<VirtualListOptions<T>>;
  private rafId: number | null = null; // requestAnimationFrame ID

  constructor(container: HTMLElement, options: VirtualListOptions<T>) {
    this.container = container;
    this.options = { buffer: 6, onRowClick: () => {}, emptyMessage: "No results", ...options };

    // Make container scrollable
    this.container.style.overflowY = "auto";
    this.container.style.position  = "relative";

    // Spacer: its height = total rows × rowHeight
    // This makes the scrollbar sized correctly
    this.spacer = document.createElement("div");
    this.spacer.style.position = "relative";
    this.spacer.style.width    = "100%";
    this.container.appendChild(this.spacer);

    // Scroll handler: throttled via requestAnimationFrame
    const scrollHandler = () => {
      if (this.rafId !== null) return; // skip if RAF already pending
      this.rafId = requestAnimationFrame(() => {
        this.renderVisible();
        this.rafId = null;
      });
    };
    this.container.addEventListener("scroll", scrollHandler);
  }

  setItems(items: T[]): void {
    this.items = items;
    // Update spacer height to match total list height
    this.spacer.style.height = `${items.length * this.options.rowHeight}px`;
    this.container.scrollTop = 0; // reset scroll when new data arrives
    this.renderVisible();
  }

  private renderVisible(): void {
    const total = this.items.length;
    if (total === 0) {
      this.spacer.innerHTML = `<div class="virtual-list-empty">...</div>`;
      return;
    }

    const { rowHeight, buffer, renderRow } = this.options;
    const scrollTop = this.container.scrollTop;    // how far user has scrolled
    const viewport  = this.container.clientHeight; // visible height in px

    // Which row index is at the top of the viewport?
    //   scrollTop=0 → firstIdx=0
    //   scrollTop=62 → firstIdx=1 (one row scrolled past)
    //   scrollTop=620 → firstIdx=10 (ten rows scrolled past)
    // We subtract `buffer` to render extra rows above the viewport
    // (so fast scrolling doesn't show blank space)
    const firstIdx = Math.max(0, Math.floor(scrollTop / rowHeight) - buffer);

    // Which row index is at the bottom of the viewport?
    //   scrollTop=0, viewport=620 → (0+620)/62 = 10, so rows 0-10 visible
    // We add `buffer` below too
    const lastIdx = Math.min(
      total - 1,
      Math.ceil((scrollTop + viewport) / rowHeight) + buffer
    );

    // Clear previous render, replace with current visible rows
    this.spacer.innerHTML = "";

    for (let i = firstIdx; i <= lastIdx; i++) {
      const row = renderRow(this.items[i], i); // caller's DOM builder

      // Absolute positioning: each row is placed at exactly the right Y coordinate
      row.style.position = "absolute";
      row.style.top      = `${i * rowHeight}px`; // ← this is the key calculation
      row.style.left     = "0";
      row.style.right    = "0";
      row.style.height   = `${rowHeight}px`;

      row.addEventListener("click", () => this.options.onRowClick(this.items[i], i));
      this.spacer.appendChild(row);
    }
    // For 24,000 items at viewport height 620px:
    // firstIdx ≈ 0, lastIdx ≈ 10 + 6 (buffer) = 16 → 17 DOM nodes total
  }
}
```

**Why `requestAnimationFrame` (RAF)?**

The `scroll` event fires many times per second — potentially 60–120 times/sec as the user
scrolls. If we called `renderVisible()` on every single event, we'd be doing 120 DOM
re-renders per second, which would cause jank.

RAF tells the browser: "run this function once, right before the next screen repaint."
If multiple scroll events fire before the next repaint, we only process the last one:

```typescript
if (this.rafId !== null) return; // already scheduled, skip this event
this.rafId = requestAnimationFrame(() => {
  this.renderVisible(); // runs once per frame, not once per scroll event
  this.rafId = null;
});
```

This gives us at most 60 renders/second — smooth without being wasteful.

---

### 4.3 VirtualGrid Algorithm

VirtualGrid extends the VirtualList concept to two dimensions. Instead of rows, we have
*grid rows* — each grid row contains N *cells* side by side.

**Additional challenge:** The number of columns depends on the container width, which can
change if the user resizes the window or the preview pane opens/closes. We use
`ResizeObserver` to react to width changes.

#### Column Count Calculation

```typescript
// virtual-grid.ts
private _recalcCols(): void {
  const w = this.container.clientWidth || 320; // container width in pixels
  // Each cell is 160px wide, with a gap between cells
  // Formula: how many 160px cells fit in w, accounting for gaps?
  this.cols = Math.max(1, Math.floor((w + this.opts.gap) / (160 + this.opts.gap)));
}
// Example: w=700px, gap=10px
// (700 + 10) / (160 + 10) = 710 / 170 = 4.17 → floor → 4 columns
```

**Why `Math.floor` not `Math.round`?** If a 5th column doesn't fully fit, we don't want
it half-visible. `Math.floor` ensures we only show columns that fit completely.

#### Grid Row Calculation

```typescript
private _rowH(): number { return this.opts.cellHeight + this.opts.gap; }
// e.g. cellHeight=200, gap=10 → rowH=210

private _rowCount(): number { return Math.ceil(this.items.length / this.cols); }
// 24000 items, 4 cols → ceil(24000/4) = 6000 grid rows

private _updateHeight(): void {
  this.spacer.style.height = `${this._rowCount() * this._rowH()}px`;
  // 6000 rows × 210px = 1,260,000px spacer height
}
```

#### Rendering Grid Rows

```typescript
private _render(): void {
  const rowH    = this._rowH();
  const scrollTop = this.container.scrollTop;
  const viewport  = this.container.clientHeight || 600;
  const buf = this.opts.buffer;

  // Same visible-range math as VirtualList, but in grid-row units
  const firstRow = Math.max(0, Math.floor(scrollTop / rowH) - buf);
  const lastRow  = Math.min(this._rowCount() - 1, Math.ceil((scrollTop + viewport) / rowH) + buf);

  this.spacer.innerHTML = "";

  for (let r = firstRow; r <= lastRow; r++) {
    const rowEl = document.createElement("div");
    // CSS Grid makes the cell layout automatic
    rowEl.style.cssText = `
      position: absolute;
      top: ${r * rowH}px;        /* Y position of this grid row */
      left: ${gap}px;
      right: ${gap}px;
      display: grid;
      grid-template-columns: repeat(${this.cols}, 1fr); /* equal-width columns */
      gap: ${gap}px;
    `;

    // Items in this grid row: indices [r*cols, r*cols+1, ..., r*cols+cols-1]
    const start = r * this.cols;
    const end   = Math.min(start + this.cols, this.items.length);
    for (let i = start; i < end; i++) {
      const cell = this.opts.renderCell(this.items[i], i);
      cell.addEventListener("click", () => this.opts.onCellClick(this.items[i]));
      rowEl.appendChild(cell);
    }
    this.spacer.appendChild(rowEl);
  }
}
```

**ResizeObserver — reacting to container width changes:**

```typescript
this.ro = new ResizeObserver(() => {
  this._recalcCols();  // recalculate column count for new width
  this._updateHeight(); // spacer height changes if col count changes
  this._render();       // re-render with new layout
});
this.ro.observe(container); // watch for size changes on the container
```

`ResizeObserver` is the modern replacement for listening to `window.resize`. It fires when
the *element* (not the window) changes size — which happens when the preview pane opens
or closes.

---

### 4.4 TypeScript Module Architecture

#### types.ts — Single Source of Truth

All interfaces live in one file:

```typescript
// types.ts
export interface Card {
  enCardNo:   string;     // "DZ-BT12/001EN"
  setCode:    string;     // "DZ-BT12"
  cardNumber: string;     // "001"
  name:       string;
  unitType:   UnitType | null; // typed union, not just string
  nations:    string[];   // array because some cards have dual nations
  grade:      number | null;
  trigger:    TriggerType;
  rarity:     string | null;
  imageUrlEn: string | null;
}

export interface CollectionEntry {
  id?: number;       // optional: undefined when creating, present after DB assigns it
  cardCode: string;
  quantity: number;
  location: string;
}
```

**Why `grade: number | null` not `grade: number`?**

Some cards (like Order cards) don't have a grade. If we typed it as `number`, TypeScript
would allow `null` to slip in at runtime. With `number | null`, every consumer of `grade`
must explicitly handle the null case:

```typescript
// TypeScript forces you to handle null:
const display = card.grade !== null ? `G${card.grade}` : "—";
```

#### filters.ts — Pure Functions, Zero DOM

```typescript
// filters.ts — no import from DOM, no document.querySelector
export interface FilterState {
  query:      string;
  set:        string;
  nation:     string;
  unitType:   string;
  trigger:    string;
}

// Pure function: same input always produces same output, no side effects
export function applyFilters(cards: Card[], filter: FilterState): Card[] {
  let result = cards;
  if (filter.query) {
    const q = filter.query.toLowerCase();
    result = result.filter((c) =>
      c.name.toLowerCase().includes(q) ||
      c.enCardNo.toLowerCase().includes(q)
    );
  }
  if (filter.nation !== "all") {
    result = result.filter((c) => c.nations.includes(filter.nation));
  }
  return result;
}
```

**Why does this matter?** Because `filters.ts` has no DOM dependencies, you can test it
with a simple Node.js script:

```typescript
import { applyFilters } from "./filters.ts";
const testCards = [{ name: "Blaster Blade", nations: ["United Sanctuary"], ... }];
const result = applyFilters(testCards, { nation: "Dragon Empire", ... });
console.assert(result.length === 0); // no Dragon Empire cards in test data
```

No browser, no mocking, no test framework needed.

#### The Module Graph — No Circular Imports

```
types.ts  (no imports)
    ↑
cache.ts  (imports types.ts)
collection-db.ts (imports cache.ts, types.ts)
filters.ts  (imports types.ts)
    ↑
filter-bar.ts (imports filters.ts)
virtual-list.ts (no app imports)
virtual-grid.ts (no app imports)
card-row.ts (imports types.ts)
card-tile.ts (imports types.ts)
collection-row.ts (imports types.ts)
    ↑
card-preview.ts (imports collection-db.ts, types.ts)
collection-tab.ts (imports collection-db.ts, virtual-list.ts, virtual-grid.ts, ...)
wishlist-tab.ts (imports collection-db.ts, virtual-list.ts, virtual-grid.ts, ...)
    ↑
main.ts (imports everything, coordinates all modules)
```

`main.ts` is the only file that imports from multiple other modules. No circular
dependencies anywhere. This is intentional — circular imports cause subtle initialization
order bugs that are very hard to debug.

---

### 4.5 Tauri: WebView + Rust Bridge

#### How Tauri Works

```
┌─────────────────────────────────────────┐
│              Rust Process               │
│  ┌──────────────────────────────────┐   │
│  │         WebView Window           │   │
│  │  ┌────────────────────────────┐  │   │
│  │  │   Your HTML/CSS/JS app    │  │   │
│  │  │   (runs in the WebView)   │  │   │
│  │  └────────────────────────────┘  │   │
│  │           ↕ IPC bridge           │   │
│  │  (invoke() / emit() / listen())  │   │
│  └──────────────────────────────────┘   │
│  ┌──────────────────────────────────┐   │
│  │       Rust Commands              │   │
│  │  #[tauri::command]               │   │
│  │  fn read_file(...) -> String {}  │   │
│  └──────────────────────────────────┘   │
└─────────────────────────────────────────┘
```

The WebView runs your TypeScript app. When the app needs to do something the browser
cannot do (access the filesystem, show native dialogs), it calls a Rust command via IPC.

#### Invoking Rust from TypeScript (Phase 3.5 pattern)

```typescript
// Frontend TypeScript
import { invoke } from "@tauri-apps/api/core";

// Call the Rust function "export_collection"
const filePath = await invoke<string>("export_collection", {
  data: JSON.stringify(entries),
  format: "csv",
});
```

```rust
// src-tauri/src/lib.rs
#[tauri::command]
async fn export_collection(data: String, format: String) -> Result<String, String> {
    // Show native save dialog
    // Write file to disk
    // Return the chosen file path or an error
    Ok("/path/to/saved/file.csv".to_string())
}

// Register the command in app builder
tauri::Builder::default()
    .invoke_handler(tauri::generate_handler![export_collection])
    .run(...)
```

**Why does this require Rust?** The browser's security model prevents JavaScript from
writing arbitrary files to the filesystem. Tauri's Rust backend runs outside the browser
sandbox and can call operating system APIs. The IPC bridge is the controlled channel
between these two security boundaries.

#### Content Security Policy (CSP)

CSP tells the browser which resources the page is allowed to load. In this project, CSP
is configured in `index.html`:

```html
<meta http-equiv="Content-Security-Policy"
      content="
        default-src 'self';
        img-src 'self' https://en.cf-vanguard.com data:;
        connect-src 'self' https://raw.githubusercontent.com https://api.github.com;
        style-src 'self' 'unsafe-inline';
      ">
```

**Reading this:**
- `default-src 'self'` — by default, only load resources from the same origin
- `img-src ... https://en.cf-vanguard.com` — allow card images from this CDN
- `connect-src ... https://raw.githubusercontent.com` — allow fetch() to GitHub
- `style-src 'self' 'unsafe-inline'` — allow inline styles (needed for virtual list
  absolute positioning)

The Tauri config (`tauri.conf.json`) currently has CSP disabled for development
convenience. This **must** be re-enabled before any public release — without CSP, a
malicious card in the database could inject JavaScript that runs in the app context.

---

## 5. Performance Analysis

Numbers measured on Windows 11 (this machine) with the real app in production mode.
Database: 24,262 cards, 10.09 MB.

**App startup — cache hit (card data already in IndexedDB):**
- Load 24,262 cards from IndexedDB: **119 ms** *(measured via in-app stats)*
- Parse JSON: **17 ms** *(measured)*
- **Total: ~135 ms from click to usable app** *(measured)*

**App startup — cache miss (first launch or after Force Refresh):**
- Fetch 10.09 MB from GitHub: **9405 ms** *(measured — highly network-dependent)*
- Parse JSON: **17 ms** *(measured)*
- Save to IndexedDB: ~120 ms *(estimated)*
- **Total: ~9.5 s on a slow connection; faster on a good connection**

**Filter operations:**
- Text search on 24,262 cards: < 20 ms *(estimated — filter is pure Array.filter)*
- Dropdown filter change: same

**Why is IndexedDB load so much faster than network?**

IndexedDB reads from the local disk (or OS file cache if recently accessed). At 119 ms
for 10 MB, that's roughly 84 MB/s — typical for an SSD read with IDB deserialization
overhead. Network is limited by TCP handshake, TLS, GitHub CDN latency, and bandwidth.
Even on a fast connection, raw network latency adds 100–300 ms before a single byte is
received. The measured cache speedup is ~79× (9405 ms vs 119 ms) — the original "26×"
estimate was based on both an optimistic cache time (33 ms) and a fast network. On a
good connection the GitHub fetch may be as low as ~500 ms; on a slow one it exceeds 9 s.
The cache time is consistent regardless of network.

---

## 6. What I Would Do Differently

These are honest retrospective observations — things I'd change if starting over today.

**1. Measure performance from day 1, not as an afterthought**

The performance targets in CLAUDE.md were written without measuring. "< 100ms for filter"
is a guess. I should have set up a simple performance test early:

```javascript
const t0 = performance.now();
applyFilters(allCards, filter);
console.log(`Filter took: ${performance.now() - t0} ms`);
```

This takes 2 minutes to add and gives real data. Not measuring means you might optimize
the wrong thing.

**2. Plan the location data model more carefully**

The `Location` concept went through three iterations:
1. Just a free-text string on `CollectionEntry` (no separate store)
2. A separate `locations` IndexedDB store for autocomplete
3. Realized later that entries with typed locations (not in the manager store) couldn't
   be used as move destinations — bug!

If I had designed the data model with "locations can come from two sources" in mind from
the start, this bug would not have happened. Lesson: **write down the data model edge
cases before writing code**.

**3. Virtualization should have been the first thing built, not the last**

I built the UI first, then added `VirtualList` when performance became a problem. Because
of this, the initial list renderer (which created 24k DOM nodes) was mixed into the UI
code. Extracting it into a generic `VirtualList<T>` class required refactoring all the
call sites.

Starting with `VirtualList<T>` from day 1 would have meant zero refactoring and a
generic, reusable component from the beginning.

**4. IndexedDB schema migration strategy**

Every time I added a new store, I incremented the DB version and added a `if (!db.objectStoreNames.contains(...))` check. This works for additive migrations (adding
new stores) but would fail for destructive migrations (renaming a field, changing a
store's keyPath).

A more robust approach: write a migration function per version number:

```typescript
req.onupgradeneeded = (event) => {
  const oldVersion = event.oldVersion;
  if (oldVersion < 1) migrate_v0_to_v1(db);
  if (oldVersion < 2) migrate_v1_to_v2(db);
  if (oldVersion < 3) migrate_v2_to_v3(db);
};
```

**5. TypeScript `strict: true` from the very first commit**

I added strict mode early, but not from commit zero. There was a brief period of writing
code without it, then fixing dozens of type errors when it was enabled. It's much easier
to start strict and stay strict.

**6. The module size limit (200 lines) should have been enforced earlier**

`collection-tab.ts` grew to 410 lines before the `buildEditSection` function was
identified as an extraction candidate. If I'd enforced the 200-line limit more aggressively,
I would have extracted it at ~220 lines instead of waiting until 410. The cost of
refactoring grows with file size.

---

---

### 3.14 Focus trap: why `releaseTrap = () => {}` before the assignment

`trapFocus(container)` auto-focuses the first focusable element and returns a cleanup function. In `confirm-dialog.ts`, the cleanup is stored in `releaseTrap` and called from `cleanup(result)`:

```typescript
let releaseTrap = () => {};
const cleanup = (result: boolean) => {
  _overlay!.classList.remove("is-open");
  releaseTrap();  // ← releaseTrap is referenced here...
  document.removeEventListener("keydown", onKeydown);
  resolve(result);
};
document.addEventListener("keydown", onKeydown);
releaseTrap = trapFocus(dialog);  // ← ...but assigned HERE
```

`cleanup` is defined before `releaseTrap = trapFocus(dialog)`. Initializing `releaseTrap` as a no-op `() => {}` prevents a `ReferenceError` if `cleanup` were somehow called before the assignment, and satisfies TypeScript's type checker (`() => void` is a valid default). When `cleanup` actually runs (from a button click or Esc keydown), `releaseTrap` has already been overwritten by `trapFocus()`.

**The pattern:** Initialize mutable closure references as no-ops, then overwrite after the async work is wired up. More readable than `let releaseTrap: (() => void) | null = null` with null checks everywhere.

---

### 3.15 emptyNode factory: extending VirtualList without breaking existing callers

All six lists in the app (Browse list+grid, Collection list+grid, Wishlist list+grid) already had `emptyMessage?: string`. The Browse tab needed an actionable empty state — "No cards match — try clearing filters" + a "Clear filters" button. Changing `emptyMessage` to accept DOM would break the existing string callers.

**Solution: additive option `emptyNode?: () => HTMLElement`.**

```typescript
// VirtualList — if emptyNode is provided, call it; otherwise use emptyMessage string
if (this.options.emptyNode) {
  this.spacer.appendChild(this.options.emptyNode());
} else {
  const el = document.createElement("div");
  el.className = "virtual-list-empty";
  el.textContent = this.options.emptyMessage;
  this.spacer.appendChild(el);
}
```

The factory function is called on every empty render — allowing it to build fresh DOM each time with up-to-date closure state (e.g., `filterRefs` module variable). Existing callers pass only `emptyMessage` and are unaffected.

---

### 3.16 Grouped view memoization: cheap signature avoids full DOM rebuild

`renderGroupedView()` did a full `container.innerHTML = ""` + rebuild on every `applyFilters()` call — even when nothing changed (e.g., user clicks a filter dropdown that doesn't match any entries). For 500+ entries with many groups, this re-creates hundreds of DOM nodes for no reason.

**Fix: compute a signature string before touching the DOM.**

```typescript
let _lastSig = "";

export function renderGroupedView(...): void {
  const sig = entries.map((e) => `${e.id}:${e.quantity}`).join(",")
    + `|${selectedId}|`
    + [...collapsed].sort().join(",");
  if (sig === _lastSig) return;
  _lastSig = sig;
  container.innerHTML = "";
  // ... rebuild
}
```

The sig encodes: which entries exist (by id), their quantities, which entry is selected, and which groups are collapsed. If none of these change between calls, the DOM is untouched. Cost: O(n) string concatenation — for 500 entries, well under 1 ms.

**Trade-off:** Module-level `_lastSig` means the memo is shared across all callers. In practice `renderGroupedView` is only called from one place (`collection-tab.ts`) so this is fine.

---

---

### 3.17 Phase 8: Unified Card shape — normalization layer between raw JSON and the app

EN cards (`cards.json`) have `enCardNo`, `name`, `imageUrlEn`. JP cards (`cards_jp.json`) have `jpCardNo`, `nameJp`, `imageUrlJp`. Two options for the app to consume both:

**Option A — Two parallel Card types (`EnCard`, `JpCard`):** Every consumer (row builders, filter functions, preview pane) would need to branch on the type. A `VirtualList<EnCard | JpCard>` would need union-type guards everywhere.

**Option B — Normalize at load time (chosen):**
```typescript
export function normalizeEn(raw: RawEnCard): Card {
  return { ...raw, cardNo: raw.enCardNo, displayName: raw.name, imageUrl: raw.imageUrlEn, region: "EN" };
}
export function normalizeJp(raw: RawJpCard): Card {
  return { ...raw, cardNo: raw.jpCardNo, displayName: raw.nameJp, imageUrl: raw.imageUrlJp, region: "JP" };
}
```

`RawEnCard` and `RawJpCard` exist only in `cache.ts` and `types.ts`. The rest of the app only ever sees `Card`. Consumer code (`card-row.ts`, `filters.ts`, `card-preview.ts`) required zero conditional logic — just renamed field references from `enCardNo` → `cardNo`, `name` → `displayName`, `imageUrlEn` → `imageUrl`.

**Trade-off:** The `Card` interface has `unitType: string | null` and `trigger: string | null` (not the `UnitType`/`TriggerType` unions) because JP values are Japanese strings. The type unions are still defined in `types.ts` as documentation for EN values, but aren't enforced on the `Card` interface.

---

### 3.18 Phase 8: region as first-class data in CollectionEntry and WishlistEntry

The naive approach: store EN and JP data in separate files (`collection_en.json`, `collection_jp.json`). This doubles the file I/O code and makes Import/Export more complex.

The chosen approach: add `region: "EN" | "JP"` to `CollectionEntry` and `WishlistEntry`, keep a single `collection.json` and `wishlist.json`. All query functions accept a `region` parameter and filter by it:

```typescript
// collection-db.ts
export async function getCollectionEntries(region: "EN" | "JP"): Promise<CollectionEntry[]> {
  const all = await loadCollectionFile();
  return all.filter((e) => (e.region ?? "EN") === region);
}
```

**Backward compatibility:** Old entries without a `region` field default to `"EN"` via the `?? "EN"` coalesce, applied in `loadCollectionFile()`. No migration script needed.

**Trade-off:** A single `collection.json` means a read + filter on every query instead of reading a smaller per-region file. For a personal collection (< 500 entries), this is imperceptible.

---

### 3.19 Phase 8: nationless filter bug — Unicode-dash in JP scraped data

The JP scraper stored nationless cards with `nations: ["‐"]` (U+2010 Unicode hyphen-minus look-alike) instead of `nations: []`. The EN filter compared against `"-"` (ASCII U+002D). The comparison never matched, so JP nationless cards appeared in no-nation queries but couldn't be explicitly filtered.

The fix: a dash-normalization regex applied in both filter and dropdown extraction:
```typescript
const DASH_RE = /^[\-‐–—−]+$/; // ASCII -  U+2010  en-dash  em-dash  minus
const realNations = card.nations.filter((n) => !DASH_RE.test(n));
if (filter.nation === "-") {
  if (realNations.length !== 0) return false;
} else {
  if (!realNations.includes(filter.nation)) return false;
}
```

The same pattern runs in `filters.ts` (`applyFilters`, `extractUniqueOptions`), `collection-tab.ts` (`populateCollectionFilters`), and `wishlist-tab.ts` (`populateWishlistFilters`) — every place that builds the nation dropdown or filters by nation.

**Root fix:** `fix_data.js` Fix 4 patched the one affected card in `cards_jp.json` (DAIGO V-SS08/005). The scraper was also updated to skip all Unicode-dash variants going forward. The regex in the app code remains as a defensive layer for any edge cases.

---

### 3.20 Phase 8: nation priority sort — EN and JP equivalents interleaved

The nation dropdown in Browse was sorted alphabetically. This meant "Brandt Gate" appeared before "Dragon Empire" despite Dragon Empire being the most popular clan. In JP mode, Japanese nation names (ドラゴンエンパイア) appeared buried in a list sorted by Unicode codepoint, with no relationship to their EN counterparts.

`sortNations()` in `filters.ts` uses a fixed priority list with EN and JP equivalents interleaved:
```typescript
const NATION_PRIORITY = [
  "Dragon Empire",  "ドラゴンエンパイア",
  "Dark States",    "ダークステイツ",
  "Keter Sanctuary","ケテルサンクチュアリ",
  // ...
  "-",  // nationless last in the priority section
];
```

Nations in the priority list appear first, in that order. Nations not in the list fall through to alphabetical sort. This keeps the most-used options at the top without hardcoding all possible set-specific nations.

---

---

### 3.21 Phase 8 refactor: extracting `browse-tab.ts` from `main.ts`

`main.ts` grew to 649 lines after JP integration — Browse tab logic (virtual list, filters, preview pane, availability guard) lived alongside app-level orchestration (region switching, cache loading, settings). The module boundary was blurry.

The extraction followed the same pattern already established by `collection-tab.ts` and `wishlist-tab.ts`: a focused module exports a clean public API, and `main.ts` calls it via callbacks at init time.

**Public API shape (8 exports):**
- `initBrowseTab(callbacks)` — setup once at app start
- `loadBrowseTab(cards, qtyMap)` — initial load or background update
- `reloadBrowseTab(cards, qtyMap)` — region switch; destroys list, repopulates dropdowns
- `refreshBrowseQtyMap(qtyMap)` — collection mutated; refresh badges only
- `clearBrowseTab()`, `closeBrowsePreview()`, `updateBrowseAvailability()`, `getBrowseBackPanes()`

Result: `main.ts` dropped from 649 → 451 lines. `browse-tab.ts` is 249 lines (slightly above the ~200 guideline, justified by Browse being the most complex tab).

**Key decision — `updateBrowseAvailability` exposed vs internal:** Called both inside `loadBrowseTab`/`clearBrowseTab` (on data changes) AND from `main.ts`'s `finally` block (on fetch failure where `loadBrowseTab` never runs). Exposing it avoids a separate `onFetchError` callback.

---

### 3.22 Offline image cache — lazy download + base64 storage

**Problem:** Card images load from CDN URLs. At a card shop without WiFi, users can't see card images in their collection.

**Approach: lazy + base64 text storage via Rust download**

On each preview open, `getImageSrc(cardNo, cdnUrl)` in `image-cache.ts`:
1. Checks in-memory Map (instant) — `null` value = permanently unavailable this session (4xx), don't retry
2. Checks `userdata/images/{fileKey(cardNo)}` via `read_text_file` (existing Rust command, ~10–30ms IPC)
3. If found: returns `data:image/jpeg;base64,{content}` — no network needed
4. If not: returns CDN URL immediately, starts background download

Background download (`_downloadBackground`):
- Calls Rust `download_image` command — reqwest client with Chrome User-Agent → saves base64 text to disk → resolves with b64 string
- Protected by `pendingDownloads: Set<string>` — prevents duplicate concurrent fetches for the same card if previews opened in rapid succession
- On 4xx: caches `null` sentinel in memCache to skip future retries this session
- Silent failure on other network errors — retry happens on next preview open

**Why base64 text instead of binary file + asset protocol?**
- `write_text_file` / `read_text_file` already exist — zero new Rust infrastructure
- Tauri's asset protocol requires additional capability config that can break silently on Tauri updates
- Trade-off: ~33% storage overhead. A 150KB JPEG → ~200KB on disk. For typical collections (50–200 unique cards) this is 10–40 MB — acceptable

**Sanitizing cardNos as filenames:** Vanguard codes like `V-BT01/001EN` contain `/` which is a path separator on all platforms. `fileKey()` replaces `/` and other filesystem-reserved chars with `_`.

**New Rust commands:** `list_dir_files(path)` → filenames in a directory; `delete_file(path)` → idempotent delete. Both follow the existing minimal-surface pattern (no `tauri-plugin-fs` dependency).

**Clear image cache UI:** "Image Cache ▾" button in Browse toolbar opens a context menu with two options — clear all, or clear only images for cards not currently in the collection (orphaned). The latter also catches images cached from Browse-only previews.

---

### 3.23 Why image download moved to Rust: CORS + CDN hotlink protection

The first implementation of `_downloadBackground` used JS `fetch(cdnUrl)`:

```typescript
const res = await fetch(cdnUrl);
const buf = await res.arrayBuffer();
// encode + save...
```

This failed with `TypeError: Failed to fetch` — a CORS error.

**Why CORS blocks JS fetch but not `<img src>`:**
Browsers apply CORS only to *programmatic* fetches (`fetch()`, `XMLHttpRequest`). Loading an image via `<img src>` is a "no-cors" request — the browser just renders the bytes, the JS origin never touches them. CDN servers are configured to serve images to browsers but do NOT include `Access-Control-Allow-Origin` headers, because they expect `<img>` usage only. When WebView JS calls `fetch()` on those URLs, the browser enforces CORS and blocks the response.

**The fix:** Move the HTTP download to Rust (`reqwest`). Rust is not a browser and has no CORS restrictions — it just makes an HTTP request and returns bytes.

**Second bug: CDN returns fake 404 without a browser User-Agent:**
Even after moving to Rust, the CDN was returning HTTP 404. Direct PowerShell test confirmed the URL was valid. Root cause: the CDN uses fake 404 (not 403) as hotlink protection — requests without a recognizable browser `User-Agent` string are silently rejected as if the resource doesn't exist.

**The fix:** Add a real Chrome User-Agent to the reqwest client:
```rust
client.get(&url)
    .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36")
```

**Distinguishing hotlink-blocked 404 from genuine 404:** Some old sets (BT01, DZ-BT series) genuinely have no CDN images regardless of User-Agent — the image simply doesn't exist. These return 404 with the correct User-Agent too. The `memCache` null sentinel handles this: first 4xx caches `null`, all future previews of that card skip the network check entirely.

---

### 3.24 Shared singleton UI: `lightbox.ts`

When Phase 9 added card images to Collection and Wishlist preview panes, those panes had no click-to-zoom functionality — it had only existed in Browse tab (via `CardPreview` class internals).

**Pattern: extract a singleton DOM element into its own module**

`lightbox.ts` creates one `<div class="lightbox">` element (lazily, on first use) and exports three functions:
- `showLightbox(src, alt)` — sets image src, adds `is-open` class
- `hideLightbox()` — removes `is-open` class
- `isLightboxOpen()` — checks class presence

All three tabs import from `lightbox.ts` and call `showLightbox()` directly on image click. `CardPreview` was refactored to delegate to these functions instead of managing its own private lightbox element.

**Back button integration:** `main.ts` registers the lightbox as the first `BackPane` entry in `initBackButton`. This means Android back button closes the lightbox regardless of which tab opened it — no per-tab wiring needed.

**Why not a class / Why not attach to `CardPreview`?**
- A class would require passing the instance across module boundaries (circular import risk)
- Attaching to `CardPreview` would require Collection/Wishlist to import the Browse-specific preview module
- A module with three exports is the simplest possible shared singleton in TypeScript — no instantiation, no lifecycle management, no import chain

---

### 3.25 Android import: `tauri-plugin-fs` over `into_path()` for content URIs

On Android, the file picker dialog (`blocking_pick_file`) returns `FilePath::Url(content_uri)` — a content URI like `content://com.android.providers.downloads.documents/...` — not a regular `FilePath::Path(PathBuf)`. The original code called `path.into_path()` which returns `Err(url)` for content URIs, and the error "INVALID URL PATH" was propagated to the frontend.

**Fix:** Added `tauri-plugin-fs` and replaced `into_path()` + `std::fs::read` with `app.fs().read(file_path)`. The `Fs::read()` method accepts `P: Into<FilePath>` and handles both variants transparently — regular paths on desktop, content URIs on Android.

```rust
// One line replaces three, works on both platforms:
let bytes = app.fs().read(file_path).map_err(|e| e.to_string())?;
```

**Why not call `into_path()` and branch on `Err`?** The `Err(url)` gives back a `url::Url` which doesn't implement `Into<FilePath>` directly. Passing the original `FilePath` to `app.fs().read()` avoids the type conversion entirely.

**Trade-off:** `tauri-plugin-fs` is a new dependency. But `tauri-plugin-dialog` already depends on it internally, so binary size impact is minimal.

---

### 3.26 Desktop preview: centered modal over side panel

The original side panel (`width: 0 → 380px` sliding in from the right) required the list container to shrink when the preview opened. In a grid/virtualized layout, this causes a `ResizeObserver` reflow: column count changes, scroll position resets, and there's a layout shift on every card click.

A centered modal (`position: fixed; inset: 0`) avoids all of this: the list never changes size, and the modal overlays it. This is always the right choice when the preview is supplementary and not part of the page flow.

**Structure change:** `.preview-pane` becomes the backdrop overlay; a new `.preview-inner` wrapper inside it holds the visible content box. This allows:
- Click on `.preview-pane` (backdrop area) → `e.target === panel` → close
- Click on `.preview-inner` (content) → event.target is a descendant → no close

**2-column layout via CSS Grid:**
```css
.preview-body {
  display: grid;
  grid-template-columns: 220px minmax(240px, max-content);
}
.preview-image-wrap {
  grid-column: 1;
  grid-row: 1 / span 3;  /* span right-column row count */
  aspect-ratio: 5/7;
}
.preview-body > *:not(.preview-image-wrap) {
  grid-column: 2;
}
```

No JS changes needed — pure CSS grid assigns image to column 1, all siblings to column 2.

**`span 3` not `span 20`:** Larger span values create empty implicit rows which, with `gap: 12px`, add invisible vertical space. Match span to actual right-column item count.

**Adaptive width:** `width: fit-content` on `.preview-inner` + `minmax(240px, max-content)` on the right column makes the modal shrink for short card names and expand for long ones, capped at `max-width: 740px`. `.preview-name { max-width: 36ch }` prevents excessively long names from widening the modal beyond a readable line length.

**Mobile unaffected:** `@media (max-width: 767px)` overrides `.preview-inner { width: 100% }` and `.preview-body { display: flex; flex-direction: column }` — the grid is completely replaced by a flex column, restoring the bottom sheet layout.

---

---

### 3.27 Splitting a 600-line orchestrator without circular dependencies

`main.ts` reached 624 lines because it was the only module that knew about all shared state (`allCards`, `activeRegion`, `collectionQtyMap`, etc.). Splitting it naively creates circular imports: `startup.ts` needs to mutate state, but state lives in `main.ts`.

**Solution: mutable state object pattern.**

Declare one `AppState` object in `main.ts` and pass it by reference to extracted modules:

```typescript
// main.ts
const state: AppState = { allEnCards: [], allCards: [], activeRegion: "EN", ... };
await runStartup(state, callbacks);  // startup.ts mutates state directly
```

JS objects are passed by reference. When `startup.ts` does `state.allCards = [...newCards]`, `main.ts` sees the updated value — no return values, no setter functions, no event bus.

Each extracted module declares its own minimal interface that matches the subset of `AppState` it needs. TypeScript structural typing (`{ allCards: Card[] }` is assignable to a type that requires `allCards: Card[]`) means the full `AppState` object satisfies any narrower interface automatically.

**The one unavoidable circular dep: `sync-menu.ts` → `main.ts`.**

`sync-menu.ts` calls `handleSyncOutcome` after Google Sign In completes. `handleSyncOutcome` lives in `main.ts` because it needs `syncDeps` which captures `state`. Making `sync-menu.ts` import `main.ts` statically would create a load-time circular dep (both modules import each other at the top level).

Fix: dynamic import in `sync-menu.ts`:

```typescript
const { handleSyncOutcome } = await import("./main.ts");
handleSyncOutcome(await runSync());
```

`await import()` defers the import until the function is called — by then both modules are fully initialized. Vite warns "module will not move into another chunk" but this is a chunking advisory, not a runtime error. The pattern is sound.

**When to accept a large file instead of splitting.**

`collection-tab.ts` was assessed at 415 lines and kept as-is. It has 10 functions that all share the same 8 module-level state variables (`allEntries`, `visibleEntries`, `cardMap`, `selectedId`, `virtualList`, `virtualGrid`, `viewMode`, `collapsedGroups`). Any split would require a `deps` object with 8+ fields — more boilerplate than the file's current length warrants. The file boundary stays; the functions stay cohesive.

Rule of thumb: split when modules have *independent state*. Don't split when splitting just relocates shared mutable state into a larger parameter list.

---

---

### 3.28 Flex header overflow: why one element must have `flex: 1`

A flex row with `gap` and no `flex: 1` element is fragile when any child has dynamic width.

The header is a flex row: `[title] [spinner] [regionBtn] [syncBtn] [themeBtn] [aboutBtn]`. When the user signs in, `syncBtn` gains a label (~80px). All flex items have `flex-shrink: 1, flex-grow: 0` (the default), meaning they resist growing but will try to shrink proportionally. If the total natural width exceeds the container, items shrink — but they don't go below their minimum content size. When they can't shrink further, they overflow the container and the page becomes horizontally scrollable.

**The fix:**

```css
.header-mobile-title {
  flex: 1;        /* grow to fill all remaining space */
  min-width: 0;   /* allow shrinking below content size */
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
```

`flex: 1` is shorthand for `flex: 1 1 0%` — the title grows to fill available space. The buttons remain at their natural widths. `min-width: 0` overrides the browser default `min-width: auto` (which prevents flex items from shrinking below their content width). Without it, a long tab name would still overflow even with `flex: 1`.

**The pattern:** Every flex row that contains both fixed-size elements (buttons) and variable-size content (titles, labels) should have exactly one element with `flex: 1; min-width: 0` to act as the flexible filler. Without it, adding or widening any fixed element will eventually overflow the container.

---

*Last updated: Post-Phase 10 — flex header overflow fix, version bump to v0.4.0.*
*See [REFLECTION.md](REFLECTION.md) for personal lessons and growth notes.*
