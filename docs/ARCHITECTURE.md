# Arsitektur KilatPOS

## Struktur Folder

```
KilatPOS/
├── index.html
├── package.json · vite.config.ts · tailwind.config.ts · tsconfig*.json · components.json
├── .env.example
├── public/                     # favicon, ikon PWA
├── docs/                       # dokumentasi
├── supabase/
│   ├── migrations/0001_init_schema.sql   # skema + RLS + fungsi bisnis
│   └── tests/                  # stub Supabase + tes RLS/logika
└── src/
    ├── main.tsx · App.tsx · index.css
    ├── app/                    # router, providers, layout root           (Tahap 2)
    ├── pages/                  # halaman tingkat-route                    (Tahap 2-5)
    ├── features/               # logika per domain (hooks, services, schema zod)
    │   ├── auth/  pos/  products/  inventory/  shifts/  reports/  settings/
    ├── components/
    │   ├── ui/                 # komponen shadcn/ui
    │   ├── layout/  pos/  products/  reports/  settings/
    ├── stores/                 # Zustand (cart, session, hardware)
    ├── lib/
    │   ├── supabase/           # client & helper                          (Tahap 2)
    │   ├── db/                 # Dexie schema + sync engine               (Tahap 2)
    │   └── hardware/           # barcode listener, ESC/POS, WebSerial     (Tahap 3-4)
    ├── hooks/
    └── types/                  # tipe domain & roles
```

## Keputusan Penting

- **React + Vite** (bukan Next.js): start & HMR paling cepat di StackBlitz, cocok untuk PWA offline-first.
- **Tailwind v3.4** dipilih karena paling stabil dengan konfigurasi shadcn/ui (`tailwind.config.ts`).
- **ESC/POS encoder:** memakai `@point-of-sale/receipt-printer-encoder` karena `esc-pos-encoder` sudah *deprecated* di npm (API pengganti kompatibel).
- **Excel:** `write-excel-file` (ringan, murni JS) + `papaparse` untuk CSV.
- **ID transaksi dibuat di klien (UUID)** + `unique(store_id, invoice_no)` ⇒ sinkronisasi offline→online idempoten (aman diulang saat koneksi putus di tengah jalan).
- **Stok dipotong di database (trigger)**, bukan di klien, sehingga konsisten antar-kasir. Stok boleh negatif (penjualan saat offline) lalu dikoreksi lewat Stok Opname.
- **Transaksi immutable dari klien:** tidak ada policy UPDATE/DELETE; pembatalan hanya via `void_transaction()` (Manager/Owner) yang mengembalikan stok.
- **Tutup shift via `close_shift()`**: kas yang diharapkan = modal awal + tunai masuk − kembalian; selisih dihitung server.
- **Eskalasi hak akses dicegah** oleh trigger `protect_profile_columns` + `attach_staff_to_store` yang hanya untuk `service_role`.

## Matriks Hak Akses (ditegakkan oleh RLS)

| Resource | Owner | Manager | Cashier |
|---|---|---|---|
| Produk/kategori/barcode | CRUD | CRUD | Baca |
| Transaksi | Baca semua, void | Baca semua, void | Buat & baca milik sendiri |
| Shift | Semua | Semua | Buka/tutup milik sendiri |
| Stok opname & pergerakan stok | ✅ | ✅ | ❌ |
| Pengaturan toko/struk | ✅ | ✅ | Baca |
| Role & akun staf | ✅ | ❌ | ❌ |

## Catatan Keamanan / Keputusan Tertunda

- **HPP terlihat oleh Cashier.** Karena kasir membaca tabel `products` (perlu harga jual), kolom `cost_price` juga terbaca. Opsi pengerasan untuk Tahap 2: hitung `unit_cost` di server (trigger saat insert item) dan pindahkan HPP ke tabel khusus Manager/Owner. Ini mengubah alur offline sedikit, jadi perlu keputusan sebelum Tahap 2.
- **Total transaksi dipercaya dari klien.** Wajar untuk POS offline-first; validasi ulang `grand_total` vs item bisa ditambahkan di RPC sinkronisasi (Tahap 2).
