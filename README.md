# ⚡ KilatPOS

Aplikasi kasir (Point of Sale) modern, multi-tenant (SaaS), offline-first, dengan dukungan barcode scanner & printer thermal ESC/POS langsung dari browser.

**Stack:** React 19 + Vite + TypeScript (strict) · Tailwind CSS + shadcn/ui + Lucide · Zustand · Supabase (Postgres, Auth, Realtime, RLS) · Dexie.js (IndexedDB) · Vite PWA · WebSerial/WebUSB + ESC/POS · JsBarcode

> 100% JavaScript/TypeScript murni, tidak ada native binary, sehingga kompatibel dengan StackBlitz (WebContainers).

## Status Pengerjaan

| Tahap | Isi | Status |
|---|---|---|
| 1 | Pondasi proyek, `package.json`, skema SQL Supabase + RLS | ✅ Selesai |
| 2 | Supabase client, Auth multi-tenant, Dexie offline sync engine | ✅ Selesai |
| 3 | Layar kasir, Zustand, barcode listener, modal pembayaran | ⏳ |
| 4 | Printer thermal ESC/POS, cash drawer, kustomisasi struk | ⏳ |
| 5 | Back-office, generator barcode, dashboard laporan | ⏳ |

## Mulai Cepat

```bash
npm install
cp .env.example .env        # isi VITE_SUPABASE_URL & VITE_SUPABASE_ANON_KEY
npm run dev
```

Setup database: lihat [`docs/SUPABASE_SETUP.md`](docs/SUPABASE_SETUP.md).
Struktur proyek & keputusan arsitektur: lihat [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).
