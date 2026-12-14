# 🃏 VG Collection

Aplikasi untuk mencatat koleksi kartu **Cardfight!! Vanguard**, dibuat dengan **Tauri 2 + TypeScript**. Jalan di Windows dan Android.

## ✨ Fitur

- **Browse** 24.000+ kartu EN dan JP, lengkap dengan search, filter, dan preview gambar
- **Collection** — catat kartu yang dimiliki beserta jumlah dan lokasinya (binder, box, dll.)
- **Wishlist** — daftar kartu yang ingin dicari
- **Offline** — data kartu dan gambar disimpan di perangkat
- **Cloud Sync** — login dengan Google untuk sinkronisasi antar perangkat
- **Backup** — export/import koleksi ke file JSON
- Tampilan list atau grid, dark/light mode, dan UI yang ramah mobile

## 📥 Download

Unduh versi terbaru di halaman [Releases](https://github.com/nerif7/vg_collection_tauri/releases).

## 🏃 Menjalankan Secara Lokal

**Kebutuhan:** Node.js 18+, [Rust](https://rustup.rs/), MSVC C++ Build Tools (Windows) atau Xcode (Mac).

```bash
npm install
npm run tauri dev       # mode development
npm run tauri build     # build production → src-tauri/target/release/bundle/
```

> ⚠️ Build pertama bisa memakan waktu 5–15 menit karena kompilasi Rust. Build berikutnya jauh lebih cepat.

Untuk fitur Cloud Sync, salin `.env.example` menjadi `.env` lalu isi nilainya.

**Android:** butuh Android Studio, SDK 34, dan NDK 30.x. Jalankan `npm run tauri android dev` dengan USB debugging aktif.

## 🛠️ Tech Stack

| Bagian | Teknologi |
|---|---|
| Framework | Tauri 2 (Rust) |
| Frontend | TypeScript + Vite + Tailwind CSS v4 |
| Penyimpanan | File JSON di folder `userdata/` |
| Cloud Sync | Cloudflare Workers + D1 |
| Data kartu | [vanguard-library-db](https://github.com/nerif7/vanguard-library-db) |

## 📚 Dokumentasi

- [DEVELOPMENT.md](docs/DEVELOPMENT.md) — tahap-tahap development, performa, dan struktur project
- [LEARN.md](docs/LEARN.md) — penjelasan arsitektur dan keputusan teknis
- [REFLECTION.md](docs/REFLECTION.md) — bug, pelajaran, dan retrospektif

## 🔗 Terkait

- [vanguard-library-db](https://github.com/nerif7/vanguard-library-db) — scraper database kartu
- [tcg_library](https://github.com/nerif7/tcg_library) — versi Electron sebelumnya
