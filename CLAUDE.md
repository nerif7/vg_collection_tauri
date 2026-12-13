# VG Collection Tauri — CLAUDE.md

## Project Overview

A **Cardfight!! Vanguard** card database browser and personal collection tracker built with Tauri 2 (Rust + WebView). This is a rewrite of an older Electron app.

**Core motivation:** The old Electron app could not be used on mobile — users couldn't check their collection at card shops. Android APK is now active (dev build running on device).

- **Primary user:** Personal use first; potentially shared with friends later
- **UI language:** English
- **Target platforms:** Windows (portable `.exe`) + Android APK

---

## Architecture

### Tech Stack

| Layer | Technology |
|---|---|
| Desktop framework | Tauri 2.x |
| Frontend | Vanilla TypeScript + Vite (no JS component framework) |
| Styling | Tailwind CSS v4 (utility-first, mobile-first) |
| Local storage | JSON files in `{exe-dir}/userdata/` (portable) |
| Card data source | GitHub — `nerif7/vanguard-library-db` (`cards.json`, ~10MB, 24k+ cards) |
| Build tool | Vite |
| Type checking | TypeScript strict mode |

### Module Structure

```
src/
├── main.ts               # App orchestration, tab routing, global card state + region logic
├── cache.ts              # File-based card DB cache + GitHub fetch helpers (fetchFromGitHub, fetchLatestCommitSha, loadFromCache)
├── collection-db.ts      # JSON file CRUD for collection + wishlist + locations (generic loadJsonFile<T>/saveJsonFile<T>)
├── filters.ts            # Pure filter logic — no DOM, no side effects, testable
├── filter-bar.ts         # Filter UI wiring only (reads filters.ts, writes DOM)
├── virtual-list.ts       # Generic virtualized list renderer (RAF-throttled)
├── virtual-grid.ts       # Generic virtualized grid renderer (ResizeObserver, dynamic cols)
├── card-row.ts           # Card row DOM builder (Browse list view)
├── card-tile.ts          # Card tile DOM builder (grid view — all tabs)
├── collection-row.ts     # Collection row DOM builder
├── wishlist-row.ts       # Wishlist row DOM builder
├── collection-grouped.ts # Grouped view renderer (collapsible location groups)
├── card-preview.ts       # Preview pane + lightbox (Browse tab)
├── tab-nav.ts            # Tab navigation wiring
├── browse-tab.ts         # Browse tab — virtual list/grid, filters, preview pane, availability guard
├── collection-tab.ts     # Collection tab — list/grid/grouped + edit controls
├── collection-edit.ts    # Edit section DOM builder (qty/move/remove controls + callbacks)
├── wishlist-tab.ts       # Wishlist tab view
├── location-manager.ts   # Manage Locations modal
├── confirm-dialog.ts     # Custom centered confirm dialog (replaces native popup)
├── export-import.ts      # Export/Import backup logic (Tauri invoke + import dialog)
├── about-dialog.ts       # About dialog (version, links, GitHub)
├── toast.ts              # Toast notification — shared across modules
├── stats-collapsible.ts  # Shared collapsible stats widget (used by Collection + Wishlist tabs)
├── browse-stats.ts       # Browse tab UI helpers — setStatus, renderStats, renderCacheInfo, showUpdateSpinner
├── theme.ts              # Dark/light mode toggle (localStorage persistence)
├── back-button.ts        # Android back button handler — close previews, double-back exit (BackPane interface); setOnboardingMode() blocks back during region onboarding
├── context-menu.ts       # Generic floating context menu (long-press / right-click on collection rows)
├── focus-trap.ts         # Modal focus trap — Tab cycles within dialog, auto-focuses first element
├── swipe-dismiss.ts      # Swipe-to-dismiss utility for bottom sheet (mobile)
├── image-cache.ts        # Offline image cache — getImageSrc (lazy download + base64 storage), clearAllImageCache, clearOrphanedImageCache
├── settings.ts           # Load/save region preference + active region to userdata/settings.json
├── onboarding.ts         # First-launch region selection dialog
├── sync-merge.ts         # Pure three-way merge (base/local/remote) for cloud sync — no I/O, testable
├── types.ts              # All TypeScript interfaces and types
└── styles.css            # Tailwind CSS v4 — design tokens, responsive layout, dark mode

src-tauri/src/
├── lib.rs              # Tauri app builder, plugin registration, file I/O commands
└── main.rs             # Windows entry point (no console window in release)
```

### Key Architectural Decisions

- **Vanilla TS over React/Vue** — keeps bundle tiny, no JS component framework; Tailwind CSS v4 is used for styling (CSS utility library, not a component framework)
- **JSON files in `{exe-dir}/userdata/`** — portable storage; copy folder = copy data, delete folder = clean uninstall; custom Rust commands (`get_userdata_dir`, `read_text_file`, `write_text_file`) instead of `tauri-plugin-fs`
- **Generic JSON I/O in `collection-db.ts`** — `loadJsonFile<T>(filename, label)` / `saveJsonFile<T>(filename, data)` handle error toasts, parse errors, and path construction once; per-entity functions are thin wrappers (3 lines each)
- **GitHub fetch in `cache.ts`** — `fetchFromGitHub`, `fetchLatestCommitSha`, `loadFromCache` live alongside cache I/O because they form the complete "card data access layer" — load from disk or fetch from network; JP equivalents (`fetchFromGitHubJp`, etc.) follow the same pattern
- **Unified `Card` shape via normalization** — `RawEnCard` and `RawJpCard` are the raw JSON shapes; `normalizeEn()`/`normalizeJp()` in `cache.ts` map them to `Card` with `cardNo`, `displayName`, `imageUrl`, `region`; the rest of the app never sees the raw types
- **`region` field on collection/wishlist entries** — `CollectionEntry.region` and `WishlistEntry.region` let EN and JP data coexist in a single file; old entries without a region default to `"EN"` at load time
- **Offline image cache in `image-cache.ts`** — base64 text storage via existing `write_text_file`/`read_text_file` commands; avoids Tauri asset protocol config; `getImageSrc(cardNo, cdnUrl)` returns cached data URL or CDN URL and triggers background download; `pendingDownloads` Set prevents duplicate concurrent fetches
- **Pure filter module** — `filters.ts` has zero DOM dependencies; easy to test and reuse
- **Generic `VirtualList<T>`** — parameterized by row height + render function; works with any data type
- **Callbacks over imports for cross-tab notifications** — `initCollectionTab(cards, onChange?)` and `initBackButton(panes: BackPane[])` receive callbacks at init time, avoiding circular imports between tab modules and `main.ts`

---

## Code Conventions

### Non-negotiable rules

1. **No JS component framework** — never introduce React, Vue, Svelte, or similar; Tailwind CSS is allowed (it's a CSS utility library, not a component framework)
2. **One file, one responsibility** — never let a file become a god-file; extract a focused module when scope creeps
3. **Minimal comments** — comment only the non-obvious WHY (hidden constraint, subtle invariant, workaround); never comment WHAT the code does
4. **Strict TypeScript** — no `any`; all types must be explicit; `tsconfig.json` has `strict: true`
5. **No premature abstraction** — three similar lines > a helper function; only generalize once the pattern is proven in at least three places

### Naming

- `camelCase` for variables and functions
- `PascalCase` for types and interfaces
- `kebab-case` for file names

### File size

Keep files under ~200 lines where practical. If a file grows beyond that, extract a clearly-scoped module.

---

## Feature Roadmap

### Phase 1 — Done ✅

- Hybrid cache loader (IndexedDB-first ~119ms measured, GitHub fallback ~9.4s on slow network)
- Auto-load on startup (no manual button click)
- Virtualized list rendering for 24k+ cards
- Search + filter (name, card code, set, nation, unit type, trigger)
- Performance stats panel (fetch/parse/load/render times, cache freshness)

### Phase 2 — Done ✅

- Card preview pane: click row → slide-in panel with card image + stats
- Card image full-width (200px height), click → lightbox overlay (Esc/backdrop to close)
- Preview pane 380px wide, 2-column tags grid, smooth transition
- Selected row highlight (inset left border)
- "Add to Collection" button stub (wired in Phase 3)

### Phase 3 — Collection Tracking ✅ Done

> Export & Import was deferred to Phase 3.5. Everything else in this spec is implemented.

#### App structure (UX direction)

The primary view is the user's **own collection** — not the card browser. Navigation uses three tabs:

| Tab | Content |
|---|---|
| **Collection** (default) | Cards owned by the user |
| **Wishlist** | Cards the user is looking for / wants to buy |
| **Browse** | All 24k+ cards — search here to add to Collection or Wishlist |

**Tab state:** Browse tab preserves scroll position, active filters, and selected card when the user navigates away and returns. Preview pane closes when switching tabs (each tab has its own clean context).

---

#### Data model

```typescript
interface Card {
  cardNo:      string;        // enCardNo for EN, jpCardNo for JP
  displayName: string;        // name for EN, nameJp for JP
  imageUrl:    string | null; // imageUrlEn for EN, imageUrlJp for JP
  region:      "EN" | "JP";
  // identical fields in both schemas:
  setCode:    string;
  cardNumber: string;
  unitType:   string | null;  // Japanese string for JP cards (ノーマルユニット, etc.)
  nations:    string[];
  clan:       string[];
  races:      string[];
  grade:      number | null;
  trigger:    string | null;
  rarity:     string | null;
}

interface CollectionEntry {
  id?: number;       // autoIncrement PK (undefined when creating; assigned on save)
  cardCode: string;  // matches Card.cardNo
  quantity: number;  // always >= 1
  location: string;  // free-form; empty string = "unspecified"
  region:   "EN" | "JP";
}

interface WishlistEntry {
  cardCode: string;  // matches Card.cardNo
  region:   "EN" | "JP";
}

interface Settings {
  region_preference:  "EN" | "JP" | "BOTH";
  last_active_region: "EN" | "JP";
  migration_version:  number;
}
```

**Key design decisions:**
- **Multiple entries per cardCode** — a card can have separate entries for different locations (e.g., 3× "Red Binder" + 2× "Storage Box A" = two separate `CollectionEntry` rows for the same cardCode).
- **Duplicate guard:** if user adds a card with a `cardCode + location + region` combination that already exists, quantities are **merged** automatically (no new entry created).
- **Wishlist is independent** — a card can be in both collection and wishlist simultaneously (e.g., owned 1 copy, still looking for more).
- **Empty location is valid** — means "unspecified", stored as `""`.

**File storage:**
- `userdata/collection.json` — `CollectionEntry[]` (EN + JP coexist; filtered by `region` at query time)
- `userdata/wishlist.json` — `WishlistEntry[]` (same)
- `userdata/locations.json` — `string[]`; seeded with `["my collection"]` on first run
- `userdata/settings.json` — `Settings`; region preference + last active region
- Neither collection nor wishlist is affected by Force Refresh or Clear Cache
- Old entries without a `region` field are backward-compatible — loaded as `"EN"` automatically

---

#### Collection tab

**Stats bar at top:**
- Total unique cards owned (count of distinct cardCodes)
- Total copies (sum of all quantities across all entries)
- Wishlist card count
- Location count (count of distinct non-empty location strings)

**List:** Flat virtualized list using `VirtualList<CollectionEntry>` — one row per entry (not grouped by card). Default sort: **Code A–Z**. Each row shows:
- Card name (resolved from card DB) + card code
- Quantity badge (e.g. `×3`)
- Location text (or "—" if empty)

**Click a collection row:** Opens the shared preview pane on the right. Pane shows:
- Card image + stats (same layout as Browse preview)
- Edit section: `[−] N [+]` quantity controls + location free-text input (with autocomplete from existing locations)
- Changes **auto-save** on input change (quantity) or blur (location)
- `Remove from Collection` danger button — shows confirm dialog before deleting

**Quantity controls behavior:**
- `[+]` increments qty, auto-saves immediately
- `[−]` when qty > 1: decrements, auto-saves
- `[−]` when qty = 1: shows confirm dialog "Remove this entry from collection?" — if confirmed, entry is deleted; if cancelled, nothing changes

**Search within collection:** Single text input, filters across card name (resolved from card DB), card code, and location string. No dropdown filters needed.

---

#### Wishlist tab

Same layout as Collection tab. Stats bar shows total wishlist entry count.

Each row: card name + code. No quantity or location.

Click a wishlist row → preview pane shows card image + stats + `Remove from Wishlist` danger button (no confirm dialog — one-click remove).

---

#### Browse tab

Existing Phase 1+2 view with these additions:

**Preview pane — Add to Collection section (always visible):**
```
[ + Add to Collection ]
  qty: [1]  location: [__________]  (with autocomplete)

Already owned: ×3 Red Binder  ×2 Storage Box A  — Edit →
```
- "Add to Collection" form is always visible, not replaced by a different button state
- Below the form, if the card has existing collection entries: list them as compact chips + "Edit →" link
- "Edit →" switches to Collection tab, scrolls to and highlights the first matching entry
- After saving: form resets to defaults (qty=1, location=""), "Already owned" section updates
- Merge rule: if submitted `cardCode + location` already exists → add qty to existing entry; otherwise create new

**Add to Wishlist:**
- One-click button/link below the Add to Collection form
- Immediately adds to wishlist, button label changes to "Remove from Wishlist"
- Collection and wishlist are independent — adding to collection does NOT auto-remove from wishlist

**Browse row collection indicator:**
- Rows for cards already in the user's collection show a small badge (e.g. `×5`) on the right, showing total owned quantity across all locations

---

#### Export & Import ✅ Implemented in Phase 3.5

Full backup only (JSON). Format: `{ collection: CollectionEntry[], wishlist: WishlistEntry[], meta: CacheMeta, exportedAt: number, appVersion: string }`.

**Export:** Tauri native save dialog → writes JSON file via Rust `export_backup` command.

**Import flow:**
1. Tauri native open dialog → reads file via Rust `import_backup` command
2. Centered modal: selectable mode cards (Merge / Replace all) → Confirm button enables after selection
3. Second `showConfirm()` step before execution — user sees exact consequence
4. Merge: `mergeOrAdd()` for each entry (same cardCode+location sums qty)
5. Replace: `clearAll*` → then import
6. Warns if any card codes not in current database (still imports them)

### Phase 3.5 — Export/Import + Auto-update + Polish ✅ Done

- ✅ Auto-update: startup SHA check vs GitHub → auto-refresh + toast if outdated; skip if rate-limited
- ✅ Export: full backup JSON via Tauri native save dialog
- ✅ Import: native open dialog → selectable Merge/Replace cards → two-step confirmation; warns about unknown codes
- ✅ Fix: `moveQtyInput.max` now syncs when qty is changed via +/− buttons
- ✅ Fix: full move (move all copies) now merges with existing destination entry instead of creating duplicate
- ✅ Fix: `deduplicateCollection()` runs on startup to clean up any existing duplicates; Add button disabled during async
- ✅ Fix: Browse tab ×N badges update in real-time after Collection tab mutations
- ✅ Refactor: `buildEditSection` extracted from `collection-tab.ts` → `collection-edit.ts` (callbacks pattern)
- ✅ Perf: real measured numbers (cache 119ms, parse 17ms, GitHub ~9.4s)
- ✅ Fix: grid tile portrait ratio (5:7, object-fit contain) — full card visible
- ✅ UX: import dialog centered; Confirm=blue, Cancel=grey (btn-neutral) across all dialogs

### Pre-Phase 4 — Distribution Readiness Gate ✅ Done

**Decisions locked for v0.1.0:**
- Target OS: Windows 11 only (64-bit, WebView2 pre-installed — no bundling needed)
- Publisher: Nerif
- Version: 0.1.0
- Window title: `"Cardfight!! Vanguard Collection Manager v0.1.0"`
- Distribution: portable `.exe` (not MSI installer) — user copies to any folder
- Data location: `{exe-dir}/userdata/` (portable, survives "delete folder" uninstall)

All items completed:
- ✅ Portable storage — JSON files in `{exe-dir}/userdata/`; custom Rust file I/O commands
- ✅ App identity — `tauri.conf.json`: productName, identifier, window title, size, version
- ✅ App icon — generated via `npm run tauri icon` from Vanguard card sleeve image (1024×1024)
- ✅ CSP — in `tauri.conf.json`; image CDN: `en.cf-vanguard.com`
- ✅ About dialog (`?` button), startup progress bar, offline Browse tab UX
- ✅ Error handling audit — corrupted JSON toasts with file path; write failures via global `unhandledrejection`
- ✅ Production build smoke test — 9.2 MB exe, all features verified

---

#### 6. Error handling audit ✅ Done

- [x] File read fails (corrupted JSON) → show error toast with file path, do not crash (returns empty/null)
- [x] File write fails (disk full, permissions) → error thrown with path info, caught by global `unhandledrejection` handler → toast shown
- [x] GitHub rate-limited → silent skip (already handled); no false update toast
- [x] Import file invalid → error message shown (already handled)

Implementation: `src/toast.ts` extracted as shared module; `showToast(msg, "error")` variant shows red toast for 6s; global `unhandledrejection` handler in `main.ts` catches uncaught write errors.

---

#### 7. Production build & smoke test ✅ Done

- [x] `npm run build` — zero TypeScript errors, zero Vite warnings
- [x] `npm run tauri build` — Rust compile succeeds (9.2 MB exe)
- [x] Copy the built `.exe` to a fresh folder (no dev environment)
- [x] Run `.exe` directly — all verified:
  - userdata/ folder created automatically on first run
  - App loads, Browse tab shows cards after first fetch
  - Collection add/edit/move/delete/export/import all work
  - Auto-update SHA check spinner appears on startup
  - About dialog opens, GitHub links open in browser
  - Top progress bar appears and disappears on startup
  - Default location "my collection" seeded on first run
  - No console errors
- [x] Delete the entire folder → no leftover data anywhere

---

### Phase 4 — Distribution ✅ Done

- ✅ ZIP packaged as `VGCollection-v0.1.0-win64.zip` (2.8 MB compressed)
- ✅ Published as GitHub Release — `v0.1.0` tag on `nerif7/vg_collection_tauri`
- ✅ Android dev build running on physical device via `npm run tauri android dev`

### Phase 5 — Mobile-first UI (Tailwind CSS v4) ✅ Done

- ✅ Full CSS rewrite with Tailwind CSS v4 (`@import "tailwindcss"`, `@theme inline`)
- ✅ Mobile bottom navigation bar (Collection | Wishlist | Browse with icons)
- ✅ Preview pane: bottom sheet on mobile (85dvh, slides up), side panel on desktop
- ✅ Collapsible stats bar on mobile — tap "Stats ›" to expand/collapse
- ✅ Filter bar: search-only by default on mobile, "⊟ Filter" button to expand dropdowns
- ✅ Header: active tab name only on mobile, full app name on desktop
- ✅ Manual dark/light mode toggle with localStorage persistence
- ✅ Safe area insets (`env(safe-area-inset-*)`) — bottom nav clears system nav bar
- ✅ Swipe-to-dismiss bottom sheet (scroll-aware, works from anywhere in sheet)
- ✅ Android back button: closes preview → double-tap exit with toast warning
- ✅ FOUC prevention: app hidden until JS init completes, then revealed
- ✅ Android APK: `get_userdata_dir()` uses `app_data_dir()` on Android, portrait locked

**Phase 5.5 — Refactor (✅ Done)**
- ✅ Extracted `stats-collapsible.ts` — eliminated 100% copy-paste between Collection + Wishlist tabs
- ✅ Extracted `theme.ts`, `back-button.ts`, `browse-stats.ts` — `main.ts` 558 → 353 lines
- ✅ Extracted `wishlist-row.ts` — row builder now consistent with other tab row builders
- ✅ Refactored `collection-db.ts` — generic `loadJsonFile<T>`/`saveJsonFile<T>` eliminates repeated error handling
- ✅ Moved GitHub fetch helpers to `cache.ts` — complete card data access layer in one module

### Phase 6 — UX Polish + Performance ✅ Done

- ✅ Animations: CSS 150ms tab fade (`@keyframes tab-fade-in`), 200ms spring on preview pane, button `:active` scale(0.97)
- ✅ Skeleton rows: animated shimmer while Collection/Wishlist loads from disk (`setSkeleton(n)` on VirtualList)
- ✅ Empty states: descriptive text in all three tabs; Browse no-results shows inline "Clear filters" button (`emptyNode` factory)
- ✅ Long-press context menu on collection rows (500ms touch / right-click) — Edit + Delete without opening preview
- ✅ Lightbox swipe-to-dismiss + Android back button support (`isLightboxOpen` / `hideLightbox()` on `CardPreview`)
- ✅ Filter active indicator: accent dot on "⊟ Filter" button when any filter is active
- ✅ Retry button inline in Browse status bar on fetch error
- ✅ Focus trap in all modals (confirm dialog, import dialog, location manager) — `focus-trap.ts`
- ✅ ARIA labels on all icon-only buttons; `role="dialog"` + `aria-modal` + `aria-labelledby` on dialogs
- ✅ Keyboard navigation: Esc closes all modals, Enter/Space activates mode options, Tab cycles within dialog
- ✅ `img.decoding="async"` on all card images (preview panes, grid tiles) — decode non-blocking
- ✅ Grouped view memo: skip full DOM re-render when entries+selected+collapsed unchanged
- ✅ Version bump: `0.1.0` → `0.2.0` in `tauri.conf.json`, `package.json`, window title, `about-dialog.ts`

### Post-Phase 6 Fixes

- ✅ Fix: Browse "Add to Collection" location dropdown remembers last used location across cards (`_lastLocation` instance variable on `CardPreview`)

### Phase 8 — JP Integration ✅ Done (`feature/jp-integration`)

- ✅ Unified `Card` shape — `normalizeEn()`/`normalizeJp()` in `cache.ts` map raw JSON to `cardNo`, `displayName`, `imageUrl`, `region`
- ✅ JP cache: `loadCardsJp`, `saveCardsJp`, `fetchFromGitHubJp`, `fetchLatestCommitShaJp`, `loadFromCacheJp`
- ✅ `CollectionEntry.region` + `WishlistEntry.region` — EN/JP coexist in one file; backward compat via `?? "EN"`
- ✅ `Settings` persisted to `userdata/settings.json` — `region_preference` (EN/JP/BOTH) + `last_active_region`
- ✅ Onboarding dialog on first launch — blocks back button until region chosen (`setOnboardingMode()`)
- ✅ BOTH mode header: **"Both"** button → Change Region dialog; **"EN ▾"/"JP ▾"** button → context menu switcher
- ✅ BOTH mode stats in Collection tab — EN Unique/Copies/Wishlist + JP Unique/Copies/Wishlist side-by-side
- ✅ Stay on current tab when switching EN↔JP active region
- ✅ Default sort: Code A–Z across all three tabs
- ✅ `sortNations()` — priority order (Dragon Empire/ドラゴンエンパイア first), rest alphabetical
- ✅ Nation filter nationless fix — Unicode-dash regex; `"-"` sentinel in dropdown for nationless cards
- ✅ Data fix: `fix_data.js` Fix 4 + `cards_jp.json` DAIGO patch; JP scraper skips all Unicode-dash variants
- ✅ Dead code removed: `overview-tab.ts` deleted; `setTabVisible()` removed from `tab-nav.ts`
- ✅ Version bump: `0.2.0` → `0.3.0`
- ✅ CSP updated: `https://cf-vanguard.com` added alongside `en.cf-vanguard.com` (JP card image CDN — confirmed via `cards_jp.json`)

### Phase 9 — Offline Image Cache ✅ Done

- ✅ `image-cache.ts` — `getImageSrc(cardNo, cdnUrl)`: mem cache → disk check → CDN fallback + background download
- ✅ Images stored as base64 text in `userdata/images/{fileKey(cardNo)}` via existing `write_text_file` command
- ✅ `pendingDownloads: Set<string>` guards against duplicate concurrent fetches for the same card
- ✅ Chunked base64 encoding (8KB chunks) — faster than char-by-char on Android
- ✅ Collection, Wishlist, Browse preview panes all use `getImageSrc`
- ✅ "Image Cache ▾" button in Browse toolbar → context menu: **Clear all** / **Clear orphaned**
- ✅ New Rust commands: `list_dir_files`, `delete_file`

### Post-Phase 9 Fixes

- ✅ Fix: Browse "Add to Collection" location dropdown remembers last used location across cards (`_lastLocation` on `CardPreview`)
- ✅ Android release signing — keystore + `signingConfigs` in `build.gradle.kts`; `keystore.properties` git-ignored
- ✅ Fix: `kotlin.incremental=false` in `gradle.properties` — cross-drive compile error (project on E:, cargo on C:)
- ✅ Fix: `tauri-plugin-fs` added; `import_backup` uses `app.fs().read(file_path)` to handle Android content URIs (replaces `into_path()` which fails on `content://...`)
- ✅ UX: Desktop preview pane changed from side panel → centered modal popup; mobile bottom sheet unchanged
- ✅ UX: Modal layout 2-column (image portrait left, card details right); image uses `aspect-ratio: 5/7`
- ✅ UX: Modal width adaptive (`fit-content` + `minmax(240px, max-content)` right column) — shrinks for short card names, expands for long ones; cap 740px

### Phase 10 — Cloud Sync (✅ Done — v0.4.0)

**Branch**: `feature/cloud-sync` → merged to `main`

**Tujuan**: Sync otomatis collection + wishlist + locations antar device (PC ↔ Android) tanpa user harus update dua kali.

#### Architecture

```
Tauri App (PC + Android)  ◄──HTTPS──►  Cloudflare Worker (Edge API)
  src/auth.ts                             POST /auth/google
  src/sync.ts                             GET  /sync
  src/sync-dialog.ts                      PUT  /sync
  userdata/auth.json                      DELETE /sync
                                          D1 Database (SQLite)
```

#### Infrastructure
- **Backend**: Cloudflare Workers + D1 (SQLite) — free tier, no server maintenance
- **Auth**: Google OAuth 2.0 + PKCE (no client_secret — safe for native apps)
- **JWT**: Worker-issued JWT 30 hari (bukan Google token langsung — Google token expire 1 jam)
- **Free tier headroom**: 100k req/day limit; 50 users × 10 sync/day = 500 req/day

#### Requirements (locked)

| Aspek | Keputusan |
|---|---|
| User scope | Multi-user; tiap orang punya koleksi sendiri, tidak share |
| Auth | Google account (OAuth 2.0 + PKCE) |
| Sync timing | Debounced 5 detik setelah edit + otomatis saat app dibuka (fallback offline) |
| Data synced | `collection.json`, `wishlist.json`, `locations.json` |
| Data NOT synced | `settings.json` (per-device), image cache (terlalu besar) |
| Conflict resolution | Per-entry UI — user pilih lokal vs remote per kartu konflik |
| Sync failure | Toast "Sync gagal, bekerja offline" — tidak blocking |
| Target users | 2–5 sekarang, didesain untuk 50 |

#### D1 Schema

```sql
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,       -- Google sub
  email TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sync_data (
  user_id          TEXT    PRIMARY KEY REFERENCES users(id),
  collection_json  TEXT    NOT NULL DEFAULT '[]',
  wishlist_json    TEXT    NOT NULL DEFAULT '[]',
  locations_json   TEXT    NOT NULL DEFAULT '["my collection"]',
  last_modified_at INTEGER NOT NULL,
  app_version      TEXT
);
```

#### Conflict Detection Algorithm

```
localDirty  = localModifiedAt > lastSyncedAt
remoteDirty = remote.last_modified_at > lastSyncedAt

if !localDirty && !remoteDirty → nothing to do
if localDirty  && !remoteDirty → push local
if !localDirty && remoteDirty  → pull remote
if localDirty  && remoteDirty  → per-entry conflict UI
```

Per-entry: "local added only" dan "remote added only" → auto-merge tanpa tanya. Hanya `(same cardCode+location+region, different qty)` → tampilkan ke user.

#### New Files

- `cloudflare-worker/src/index.ts` — Router + CORS
- `cloudflare-worker/src/auth.ts` — Google verify + JWT issue
- `cloudflare-worker/src/sync.ts` — D1 CRUD
- `cloudflare-worker/wrangler.toml` + `schema.sql` + `package.json`
- `src/auth.ts` — PKCE flow, session storage, login/logout
- `src/sync.ts` — sync orchestrator
- `src/sync-dialog.ts` — conflict resolution modal

#### Modified Files

- `src/types.ts` — add `AuthSession`, `SyncPayload`, `ConflictEntry`
- `src/main.ts` — call `syncOnStartup()` after tab init
- `index.html` — sync status + Sign in button in header
- `tauri.conf.json` — CSP update + `deepLinkProtocols: ["vgcollection"]`
- `src-tauri/Cargo.toml` — add `tauri-plugin-deep-link`
- `src-tauri/src/lib.rs` — register deep-link plugin + handler
- `src-tauri/capabilities/default.json` — add `deep-link:default`
- `src-tauri/gen/android/app/src/main/AndroidManifest.xml` — deep link intent filter

#### Known Gaps (belum diputuskan, lihat plan file untuk detail)

| # | Gap | Prioritas |
|---|---|---|
| 1 | Login device kedua dengan data lokal → conflict storm | Kritis |
| 5 | Race condition dua device push bersamaan → silent overwrite | Kritis |
| 18 | Multiple sync concurrent → behavior tidak terduga | Kritis |
| 7 | Wishlist/locations tidak ada conflict detection → silent overwrite | Tinggi |
| 4 | Clock skew antar device → false localDirty | Tinggi |
| 9 | Partial push success → false conflict | Sedang |
| 8 | Move entry conflict → duplikasi | Sedang |
| 12 | Schema mismatch antar versi app | Sedang |
| 2 | JWT expire saat app terbuka → silent fail | Sedang |
| 11 | Debounce tanpa max delay → tidak push saat sesi panjang | Sedang |
| 6 | Pull lalu mtime > lastSyncedAt → false localDirty | Rendah |
| 10 | Android kill debounce timer | Rendah (acceptable) |
| 13 | Corrupted JSON di-push ke cloud | Rendah |
| 14 | Tidak ada backup sebelum conflict resolution | Rendah |
| 16 | Tidak ada indikator "data sudah aman di cloud" | Rendah |
| 17 | Conflict dialog belum mobile-friendly | Rendah |
| 20 | Worker URL di-hardcode | Rendah |
| 21 | Tidak ada onboarding untuk teman | Rendah |

#### Phase Breakdown

- **10a**: Cloudflare + D1 + Google Cloud setup → Worker live, test dengan curl
- **10b**: Auth di Tauri (PKCE flow, Sign in with Google, session storage)
- **10c**: Basic sync — push/pull, toast, last-sync status, manual sync button
- **10d**: Conflict resolution UI per-entry

#### Infrastructure Setup Prerequisites (manual, one-time)

1. Buat Cloudflare account (gratis) → `wrangler login` → `wrangler d1 create vg-collection-sync`
2. Google Cloud Console → buat project → enable Google Identity API → OAuth 2.0 Desktop Client ID → catat `client_id`
3. Add redirect URI: `vgcollection://auth/callback`

### Phase 10+ — Future Features (maybe, not in scope now)

- **Deck Builder**: Vanguard deck validation (max 4 copies per card name, 50 cards total), deck export as text list
- **Bulk edit**: Select multiple collection entries → change location or delete in bulk
- **Stats breakdown**: Per-set, per-nation, per-rarity collection analytics

### Current Status

App is stable at **v0.4.0**. Phase 10 (Cloud Sync) is complete and merged to `main`. Android release APK signed and working. User is actively entering real collection data and syncing between PC and Android via Google account.

---

## Data & Caching

### Card Database

**EN:**
- **Source:** `https://raw.githubusercontent.com/nerif7/vanguard-library-db/main/cards.json`
- **Cache:** `userdata/cache/cards.json` — normalized `Card[]` array as JSON
- **Metadata:** `userdata/cache/cards-meta.json` — fetch timestamp, commit SHA, card count, file size

**JP:**
- **Source:** `https://raw.githubusercontent.com/nerif7/vanguard-library-db/main/cards_jp.json`
- **Cache:** `userdata/cache/cards_jp.json`
- **Metadata:** `userdata/cache/cards_jp-meta.json`

- **Staleness threshold:** 7 days (independent for EN and JP)

### Update Strategy (Hybrid) ✅ Implemented

On every app startup:
1. Silently fetch the latest commit SHA from the GitHub API (non-blocking)
2. Compare against the cached SHA in `cards-meta.json`
3. If different → trigger a background refresh and show toast "Cards updated — X cards loaded."
4. Show a "Checking for updates…" spinner in the top toolbar while check runs
5. If rate-limited or network error → `fetchLatestCommitSha()` returns `null`; treated as "up to date" (silent skip)

Also provides a **manual "Force Refresh" button** for immediate re-fetch.

### Collection & Wishlist Data

- `userdata/collection.json` — `CollectionEntry[]` (EN + JP entries coexist, filtered by `region`)
- `userdata/wishlist.json` — `WishlistEntry[]` (same)
- `userdata/locations.json` — `string[]`; seeded with `["my collection"]` on first run
- `userdata/settings.json` — `Settings`; region preference + last active region
- Multiple entries per cardCode are allowed — each `cardCode + location + region` combination is a unique entry
- Must not be affected by card DB cache clears or Force Refresh
- Backward compat: old entries without `region` field are treated as `"EN"` at load time

---

## Performance (Measured)

Measured on Windows 11, 24,262 cards / 10.09 MB:

| Operation | Measured |
|---|---|
| Load from file cache | **119 ms** |
| Parse JSON | **17 ms** |
| Total startup (cache hit) | **~135 ms** |
| Fetch from GitHub (slow network) | **~9.4 s** |

- **Filter/search:** < 20 ms (pure Array.filter, estimated — no DOM involvement)
- **Virtualized scroll:** No jank; GPU-composited, only ~20–30 DOM nodes at a time
- **Collection queries:** Instant for typical collections (< 500 entries)

---

## Known Technical Debt

| Item | Location | Priority | Notes |
|---|---|---|---|
| Grouped view not virtualized | `collection-grouped.ts` | Medium | Full DOM re-render; may lag at 500+ entries. Fix order: (1) profile devtools dulu — kalau bottleneck di `appendChild` → DocumentFragment fix 5 menit; (2) kalau masih lambat → Opsi A: flatten ke `GroupItem = Header \| Row`, reuse `VirtualList<GroupItem>` dengan uniform height, ~3–4 jam; (3) Opsi B: variable-height VirtualList baru ~8–12 jam. Bukan default view, priority rendah sampai collection nyata >500 entries. |
| No automated tests | `filters.ts` (best candidate) | Low | Pure module, zero DOM — easiest to test; no test runner set up yet |

---

## Git Workflow

Before every commit, update all three docs in the same commit:
1. `README.md` — phase status, new features, module structure changes
2. `docs/LEARN.md` — add or update any Decision Log entry, Deep Dive, or "What I Would Do Differently" that reflects work done in this commit
3. `docs/REFLECTION.md` — if any bug was fixed or lesson learned, document it here

After every commit (including push), ask: **"Apakah kita perlu review CLAUDE.md untuk arah pengembangan selanjutnya?"**

---

## Development Commands

```bash
npm run dev                 # Vite dev server (port 1420) + Tauri dev window with HMR
npm run build               # TypeScript type-check + Vite bundle + Tauri production build
npm run tauri               # Direct access to Tauri CLI
npm run tauri android dev   # Run on Android device (USB debugging enabled)
npm run tauri android build # Build release APK
```

Windows build output: `src-tauri/target/release/`
Android APK output: `src-tauri/gen/android/app/build/outputs/apk/`

**Android env vars required:**
```
ANDROID_HOME = C:\Android\SDK
NDK_HOME     = C:\Android\SDK\ndk\30.0.14904198
```

---

## External Dependencies

| Dependency | Purpose |
|---|---|
| `@tauri-apps/api@2` | Frontend Tauri bridge (invoke, events) |
| `@tauri-apps/cli@2` | Build toolchain |
| `tauri-plugin-opener` | Open URLs in system browser (Rust side) |
| `tauri-plugin-dialog` | Native file save/open dialogs (Rust side, used by export/import) |
| `tauri-plugin-fs` | Android content URI file reading (import backup on Android) |
| `tailwindcss@4` | Utility-first CSS framework (mobile-first responsive styling) |
| `@tailwindcss/vite` | Tailwind v4 Vite plugin |
| `vite` | Frontend bundler and dev server |

Card image CDNs (`en.cf-vanguard.com` for EN, `cf-vanguard.com` for JP) and GitHub API are whitelisted in `tauri.conf.json` CSP.
