# VG Collection Tauri — CLAUDE.md

Card database browser + personal collection tracker untuk **Cardfight!! Vanguard**, dibuat dengan Tauri 2 (Rust + WebView). Rewrite dari app Electron lama yang tidak bisa dipakai di HP (tidak bisa cek koleksi di toko kartu).

- **Pengguna:** pemakaian pribadi; mungkin dibagikan ke teman nanti
- **Bahasa UI:** English
- **Platform:** Windows (portable `.exe`) + Android APK
- **Versi saat ini:** v0.4.0 (rilis 2026-06-01) — dipakai aktif, sync PC ↔ Android lewat akun Google

Riwayat lengkap tiap phase: [`docs/DEVELOPMENT.md`](docs/DEVELOPMENT.md). Spesifikasi lama (s.d. v0.4.0): [`docs/archive/`](docs/archive/).

---

## Arah Pengembangan

Urutan prioritas hasil review 2026-12-14. Kerjakan berurutan; jangan mulai fitur baru sebelum Phase 11 selesai.

### Phase 11 — Stabilisasi Sync (prioritas utama)

Data koleksi asli user dipertaruhkan, jadi ini didahulukan.

- [x] **Fix data loss saat kedua sisi berubah** — semua push lewat satu jalur three-way merge (`sync-merge.ts`); push debounce tidak lagi menimpa cloud tanpa cek versi; `id` di-assign ulang setelah merge
- [x] **Tracking penghapusan** — three-way merge terhadap base (`userdata/sync-base.json`), tanpa tombstone dan tanpa perubahan format data; base awal diambil dari `sync-meta.json` v0.4.0 bila memungkinkan
- [x] **Kunci pilihan konflik** — `cardCode|location|region`; dialog menampilkan lokasi + nilai sebelumnya; tombol "Semua: Pakai Cloud" diperbaiki
- [x] **Batasi retry 409** — maksimal 3 percobaan; Worker memakai satu `UPDATE … WHERE last_modified_at = ?` (atomik) dan versi milik server yang selalu naik
- [x] **Sync terpicu dari semua perubahan** — termasuk tambah kartu/wishlist dari Browse, import, dan Manage Locations
- [x] **Hardening** (dari branch `fix/sync-and-security`) — command file Rust dibatasi ke `userdata/`, download gambar hanya dari CDN Vanguard, parameter `state` OAuth, fallback `pending-oauth.txt` desktop diperbaiki; Worker: batas payload 1,5 MB, JWT HS256, `DELETE /sync` menghapus `sync_data`, error Google tidak bocor
- [x] **Unit test** — Vitest, `npm test`: 18 test merge + 9 test alur dua device dengan Worker palsu
- [ ] **Deploy Worker** (`cd cloudflare-worker && npx wrangler deploy` dari branch ini) — wajib sebelum uji manual; kompatibel dengan app v0.4.0
- [ ] Rilis **v0.5.0** setelah diuji manual di PC + Android dengan skenario dua device offline. Update **kedua** device: app v0.4.0 masih bisa menimpa cloud tanpa cek versi.

### Phase 12 — Housekeeping

- [ ] Samakan versi: `appVersion` di `export-import.ts` masih `"0.2.0"` (`Cargo.toml` sudah `0.4.0`)
- [ ] Hapus deep-link yang sudah tidak dipakai (OAuth pakai loopback): `tauri-plugin-deep-link` di `Cargo.toml`, `.plugin(...)` di `lib.rs`, `deep-link:default` di capabilities, `plugins.deep-link` di `tauri.conf.json`, intent filter di `AndroidManifest.xml`
- [ ] Pecah file > ~200 baris: `collection-tab.ts` (476), `sync-dialog.ts` (291), `sync.ts` (222), `wishlist-tab.ts` (285), `collection-db.ts` (276), `main.ts` (252), `export-import.ts` (250), `browse-tab.ts` (245)
- [ ] GitHub Actions: `tsc --noEmit` + test di setiap push; build Windows `.exe` + Android APK otomatis saat push tag `v*`
- [ ] URL Worker di CSP masih hardcode (Gap 20) — minimal didokumentasikan di `.env.example`

### Phase 13 — Fitur

Urutan dari risiko terkecil:
1. **Stats breakdown** — analitik per set / nation / rarity (read-only)
2. **Bulk edit** — pilih banyak entry → ubah lokasi atau hapus sekaligus
3. **Deck Builder** — validasi deck Vanguard (maks 4 kopi per nama kartu, 50 kartu), export sebagai teks

### Opsional (kalau app mulai dibagikan ke teman)

- Auto-update aplikasi via Tauri updater
- Onboarding untuk teman (Gap 21) — panduan login + sync pertama

---

## Architecture

### Tech Stack

| Layer | Technology |
|---|---|
| Desktop/mobile framework | Tauri 2.x |
| Frontend | Vanilla TypeScript + Vite (tanpa JS component framework) |
| Styling | Tailwind CSS v4 (mobile-first) |
| Local storage | JSON files di `{exe-dir}/userdata/` (Android: `app_data_dir()`) |
| Cloud sync | Cloudflare Workers (Hono) + D1 (SQLite) |
| Auth | Google OAuth 2.0 + PKCE, loopback redirect; Worker menerbitkan JWT 30 hari |
| Card data | GitHub `nerif7/vanguard-library-db` — `cards.json` (EN, ~24k) + `cards_jp.json` (JP, ~27k) |

### Module Structure

```
src/
├── main.ts                   # Orkestrasi app, tab routing, state global
├── startup.ts                # Urutan startup (load cache, update check, sync)
├── card-loader.ts            # Fetch + cache kartu EN/JP, update check per region
├── cache.ts                  # Card data access layer: cache file + fetch GitHub + normalizeEn/normalizeJp
├── collection-db.ts          # CRUD JSON collection/wishlist/locations (loadJsonFile<T>/saveJsonFile<T>)
├── settings.ts               # userdata/settings.json (region preference)
├── region.ts                 # Tombol region di header, switch EN/JP, dialog Change Region
├── onboarding.ts             # Dialog pilih region saat pertama kali
├── types.ts                  # Semua interface & type
├── filters.ts                # Logika filter murni (tanpa DOM)
├── filter-bar.ts             # Wiring UI filter
├── virtual-list.ts           # VirtualList<T> generik (RAF-throttled)
├── virtual-grid.ts           # VirtualGrid<T> generik (ResizeObserver)
├── tab-nav.ts                # Navigasi tab
├── browse-tab.ts             # Tab Browse
├── browse-stats.ts           # Status/stats bar tab Browse
├── collection-tab.ts         # Tab Collection (list/grid/grouped + edit)
├── collection-grouped.ts     # Grouped view per lokasi (belum virtualized)
├── collection-edit.ts        # Kontrol qty/move/remove
├── collection-add-section.ts # Form "Add to Collection" di preview Browse
├── wishlist-tab.ts           # Tab Wishlist
├── card-row.ts / card-tile.ts / collection-row.ts / wishlist-row.ts  # DOM builder baris & tile
├── card-preview.ts           # Preview pane (modal desktop, bottom sheet mobile)
├── lightbox.ts               # Gambar kartu full-size
├── image-cache.ts            # Cache gambar offline (base64 di userdata/images/)
├── location-manager.ts       # Modal Manage Locations (tambah/rename)
├── export-import.ts          # Backup JSON export/import
├── auth.ts                   # PKCE flow, session di userdata/auth.json
├── sync.ts                   # Orkestrator sync: retry, commit hasil merge, resolusi dialog, debounce
├── sync-merge.ts             # Logika murni three-way merge (tanpa I/O) — dites di tests/
├── sync-storage.ts           # File lokal untuk sync: snapshot, base, backup (baca strict)
├── sync-remote.ts            # GET/PUT ke Worker dengan versi (optimistic locking)
├── sync-handlers.ts          # Menangani hasil sync → dialog/toast
├── sync-dialog.ts            # Dialog first-login diff + resolusi konflik per entry
├── sync-menu.ts              # Tombol sync + menu sign-in/sign-out
├── confirm-dialog.ts, about-dialog.ts, toast.ts, theme.ts, context-menu.ts,
├── focus-trap.ts, swipe-dismiss.ts, back-button.ts, stats-collapsible.ts  # Utilitas UI
└── styles.css                # Tailwind v4 — design tokens, layout, dark mode

tests/                        # Vitest: sync-merge.test.ts (unit), sync-flow.test.ts (dua device + Worker palsu)

src-tauri/src/lib.rs          # Command (dibatasi ke userdata/): get_userdata_dir, read/write_text_file, export/import_backup,
                              #   download_image, list_dir_files, delete_file, get_file_mtime,
                              #   start_oauth_listener, read_pending_oauth
cloudflare-worker/src/        # index.ts (router: POST /auth/google, GET/PUT/DELETE /sync),
                              #   auth.ts (token exchange + JWT), sync.ts (D1 CRUD)
```

### Key Architectural Decisions

- **Vanilla TS, tanpa React/Vue** — bundle kecil; Tailwind boleh (CSS utility, bukan component framework)
- **Portable JSON storage** — copy folder = copy data; I/O lewat Rust command sendiri, bukan `tauri-plugin-fs` (plugin fs hanya dipakai untuk content URI Android saat import)
- **Unified `Card`** — `RawEnCard`/`RawJpCard` dinormalisasi di `cache.ts`; sisa app hanya mengenal `Card`
- **`region` di setiap entry** — EN dan JP hidup di file yang sama; entry lama tanpa region dianggap `"EN"`
- **Download gambar di Rust** — menghindari CORS + hotlink protection CDN
- **Callbacks, bukan import silang** — modul tab menerima callback saat init untuk menghindari circular import
- **OAuth loopback** (`http://127.0.0.1:PORT/callback`) di desktop dan Android; deep link ditolak Google; parameter `state` dicek. Fallback file `userdata/pending-oauth.txt` dibaca saat app kembali fokus.
- **Sandbox file** — semua command file Rust menolak path di luar `userdata/`; `download_image` hanya menerima `https://(en.)cf-vanguard.com`. `client_secret` hanya ada di Worker (Cloudflare secret), tidak pernah di app.
- **Sync three-way merge** — base = snapshot terakhir yang disepakati kedua sisi (`sync-base.json`, terikat email akun); per entry: sisi yang berbeda dari base menang, keduanya berbeda = konflik. Perubahan dideteksi dari isi (bukan mtime). Push selalu membawa versi; Worker menolak (409) bila cloud sudah berubah → fetch + merge ulang (maks 3×). Sync berhenti bila file lokal rusak. Backup ke `userdata/backups/` (10 terakhir per jenis) sebelum sync yang menghapus entry cloud dan sebelum dialog konflik.

---

## Data

### Model

```typescript
interface CollectionEntry {
  id?: number;
  cardCode: string;  // = Card.cardNo
  quantity: number;  // >= 1
  location: string;  // "" = unspecified
  region:   "EN" | "JP";
}
interface WishlistEntry { cardCode: string; region: "EN" | "JP"; }
interface Settings {
  region_preference:  "EN" | "JP" | "BOTH";
  last_active_region: "EN" | "JP";
  migration_version:  number;
}
```

- Satu kartu boleh punya banyak entry (beda lokasi); `cardCode + location + region` yang sama → qty di-merge
- Wishlist independen dari collection

### File di `userdata/`

| File | Isi | Di-sync? |
|---|---|---|
| `collection.json`, `wishlist.json`, `locations.json` | Data user | Ya |
| `settings.json` | Preferensi region | Tidak (per device) |
| `auth.json` | Session JWT | Tidak |
| `sync-base.json` | Base three-way merge (snapshot terakhir yang tersinkron + email) | Tidak |
| `sync-meta.json` | Legacy v0.4.0 — hanya dibaca sekali untuk membentuk base awal | Tidak |
| `backups/` | Snapshot sebelum konflik / sebelum sync yang menghapus | Tidak |
| `cache/cards*.json`, `cache/cards*-meta.json` | Cache database kartu EN/JP | Tidak |
| `images/` | Cache gambar kartu (base64) | Tidak |

Force Refresh / Clear Cache tidak boleh menyentuh data user.

### Update database kartu

Saat startup: cek commit SHA terbaru di GitHub → kalau beda, refresh di background + toast. Rate-limit/error → dilewati diam-diam. Di Android cek ditunda ~20 detik. Ada tombol Force Refresh manual.

---

## Code Conventions

### Aturan wajib

1. **Tanpa JS component framework** — jangan menambahkan React, Vue, Svelte, dsb.
2. **Satu file, satu tanggung jawab** — ekstrak modul saat scope melebar
3. **Komentar minimal** — hanya WHY yang tidak jelas; jangan menjelaskan WHAT
4. **Strict TypeScript** — tanpa `any`; `strict: true`
5. **Tanpa abstraksi prematur** — generalisasi setelah pola muncul di ≥ 3 tempat

### Penamaan & ukuran

- `camelCase` variabel/fungsi, `PascalCase` type/interface, `kebab-case` nama file
- File usahakan < ~200 baris

---

## Known Technical Debt

| Item | Lokasi | Prioritas | Catatan |
|---|---|---|---|
| Belum ada CI | — | Tinggi | Test sudah ada (`npm test`); tambahkan ke GitHub Actions di Phase 12 |
| Test baru mencakup sync | `filters.ts` kandidat berikutnya | Sedang | |
| File > 200 baris | lihat Phase 12 | Sedang | |
| Grouped view belum virtualized | `collection-grouped.ts` | Rendah | Profil dulu; coba DocumentFragment; kalau kurang → flatten ke `VirtualList<GroupItem>`. Tunggu sampai koleksi > 500 entry |
| Deep-link plugin tidak terpakai | `lib.rs`, config | Rendah | Lihat Phase 12 |

---

## Git Workflow

Sebelum setiap commit, update dokumen terkait di commit yang sama:
1. `docs/DEVELOPMENT.md` — status phase, fitur baru, perubahan struktur modul
2. `CLAUDE.md` — centang item di "Arah Pengembangan"; update arsitektur/struktur modul jika berubah
3. `docs/LEARN.md` — keputusan teknis baru, deep dive, atau "What I Would Do Differently"
4. `docs/REFLECTION.md` — bug yang diperbaiki atau pelajaran baru
5. `README.md` — hanya jika fitur yang terlihat user, cara instal, atau tech stack berubah (README sengaja dibuat ringkas)

Setelah setiap commit (termasuk push), tanyakan: **"Apakah kita perlu review CLAUDE.md untuk arah pengembangan selanjutnya?"**

---

## Development Commands

```bash
npm run dev                 # Vite dev server (port 1420), browser-only
npm run tauri dev           # Tauri dev window + HMR
npm run build               # tsc + vite build
npm test                    # Vitest (tests/)
npm run tauri build         # Build Windows → src-tauri/target/release/
npm run tauri android dev   # Jalankan di Android (USB debugging)
npm run tauri android build # Release APK → src-tauri/gen/android/app/build/outputs/apk/
```

Android env: `ANDROID_HOME = C:\Android\SDK`, `NDK_HOME = C:\Android\SDK\ndk\30.0.14904198`. Release signing via `keystore.properties` (git-ignored).

Cloud: salin `.env.example` → `.env` (`VITE_WORKER_URL`, `VITE_GOOGLE_CLIENT_ID`). Worker: `cd cloudflare-worker && npx wrangler deploy`; secret (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `WORKER_SECRET`) via `wrangler secret put`; dev lokal pakai `.dev.vars` (contoh: `.dev.vars.example`).

---

## External Dependencies

| Dependency | Fungsi |
|---|---|
| `@tauri-apps/api@2`, `@tauri-apps/cli@2` | Bridge frontend + toolchain |
| `tauri-plugin-opener` | Buka URL di browser sistem |
| `tauri-plugin-dialog` | Dialog save/open native (export/import) |
| `tauri-plugin-fs` | Baca content URI Android (import backup) |
| `tauri-plugin-deep-link` | Tidak terpakai — hapus di Phase 12 |
| `tailwindcss@4`, `@tailwindcss/vite` | Styling |
| `vite`, `typescript` | Bundler + type check |
| `vitest` | Unit test |
| `hono`, `jose`, `wrangler` (Worker) | Router, JWT, deploy Cloudflare |

CSP di `tauri.conf.json` mengizinkan CDN gambar (`en.cf-vanguard.com`, `cf-vanguard.com`), GitHub, Google OAuth, URL Worker, dan `http://127.0.0.1` (loopback OAuth).
