# ⚡ KilatPOS

Aplikasi kasir (Point of Sale) modern, multi-tenant (SaaS), offline-first, dengan dukungan barcode scanner & printer thermal ESC/POS langsung dari browser.

**Stack:** React 19 + Vite + TypeScript (strict) · Tailwind CSS + shadcn/ui + Lucide · Zustand · Supabase (Postgres, Auth, Realtime, RLS) · Dexie.js (IndexedDB) · Vite PWA · WebSerial/WebUSB + ESC/POS · JsBarcode

> 100% JavaScript/TypeScript murni, tidak ada native binary, sehingga kompatibel dengan StackBlitz (WebContainers).

## Status Pengerjaan

| Tahap | Isi | Status |
|---|---|---|
| 1 | Pondasi proyek, `package.json`, skema SQL Supabase + RLS | ✅ Selesai |
| 2 | Supabase client, Auth multi-tenant, Dexie offline sync engine | ✅ Selesai |
| 3 | Layar kasir, Zustand, barcode listener, modal pembayaran | ✅ Selesai |
| 4 | Printer thermal ESC/POS, cash drawer, kustomisasi struk | ✅ Selesai |
| 5 | Back-office, generator barcode, dashboard laporan | ⏳ |

## Mulai Cepat

```bash
npm install
cp .env.example .env        # isi VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY
npm run dev
```

Setup database: lihat [`docs/SUPABASE_SETUP.md`](docs/SUPABASE_SETUP.md).
Struktur proyek & keputusan arsitektur: lihat [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Deploy di Vercel

1. **Project Settings > Environment Variables**: tambahkan `VITE_SUPABASE_URL` dan `VITE_SUPABASE_ANON_KEY` (centang Production & Preview).
2. **Deployments > Redeploy**. Vite menanam variabel saat *build*, jadi deploy lama tidak ikut berubah.

## Catatan Tahap 3

- Jalankan `supabase/migrations/0004_qris.sql` untuk menyimpan QRIS toko.
- QRIS dinamis hanya menyisipkan nominal; pembayaran dikonfirmasi manual oleh kasir.
- Pesanan ditahan disimpan di perangkat (belum disinkronkan antar perangkat).
- Ukuran/topping memakai varian; topping yang bisa dipilih banyak belum ada di skema.

## Catatan Tahap 4

- Printer langsung (USB/Serial/Bluetooth BLE) butuh Chrome/Edge lewat HTTPS; uji di URL deploy, bukan di iframe preview.
- Konfigurasi printer disimpan per perangkat; pengaturan struk disimpan per toko.
- Logo disimpan sebagai data URL kecil di `stores.logo_url` agar tetap tercetak saat offline.
- Bluetooth BLE perlu dipasangkan ulang setelah halaman dimuat ulang.
- Cetak ulang selalu bertanda COPY dan tidak membuka laci.
