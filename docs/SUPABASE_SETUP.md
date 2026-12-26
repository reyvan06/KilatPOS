# Setup Supabase

1. Buat project baru di https://supabase.com.
2. Buka **SQL Editor**, jalankan **berurutan** (masing-masing aman dijalankan ulang):
   1. [`supabase/migrations/0001_init_schema.sql`](../supabase/migrations/0001_init_schema.sql) - skema, RLS, logika bisnis
   2. [`supabase/migrations/0002_offline_sync_rpc.sql`](../supabase/migrations/0002_offline_sync_rpc.sql) - RPC sinkronisasi offline (**wajib** untuk Tahap 2) + Realtime tambahan
   3. [`supabase/migrations/0003_table_grants.sql`](../supabase/migrations/0003_table_grants.sql) - **GRANT** akses tabel untuk role `authenticated`. Project Supabase baru tidak lagi membuka tabel `public` otomatis; tanpa ini muncul error `permission denied for table profiles`.
   4. [`supabase/migrations/0004_qris.sql`](../supabase/migrations/0004_qris.sql) - kolom QRIS statis toko
3. Buka **Project Settings > API**, salin **Project URL** dan **anon public key** ke file `.env`:
   ```
   VITE_SUPABASE_URL=...
   VITE_SUPABASE_ANON_KEY=...
   ```
   Jangan pernah menaruh `service_role` key di kode frontend / `.env` yang berawalan `VITE_`.
4. **Authentication > Providers > Email**: pastikan Email aktif. Untuk pengembangan/testing di StackBlitz, **matikan "Confirm email"** agar pendaftaran toko langsung masuk.
   Jika dibiarkan aktif, aplikasi tetap bekerja: nama toko disimpan sementara, lalu toko dibuat otomatis saat login pertama setelah email dikonfirmasi.
   Untuk produksi, aktifkan kembali dan atur **Authentication > URL Configuration > Site URL**.
   **Realtime:** buka **Database > Replication** dan pastikan publikasi `supabase_realtime` memuat `products`, `product_variants`, `product_barcodes`, `categories`, `stores` (migrasi 0001/0002 sudah menambahkannya).
5. Alur pendaftaran toko (sudah diimplementasikan di `AuthContext`):
   `supabase.auth.signUp()` → `supabase.rpc('create_store_with_owner', { p_store_name, p_full_name })`.
6. Undang staf (Manager/Cashier) harus lewat **Edge Function** (service_role) yang membuat user Auth lalu memanggil `attach_staff_to_store()`. Fungsi ini sengaja tidak bisa dipanggil dari klien.

## Menjalankan tes SQL (opsional, Postgres lokal)

```bash
createdb kt
psql -d kt -f supabase/tests/00_supabase_stub.sql      # stub skema auth/storage Supabase
psql -d kt -f supabase/migrations/0001_init_schema.sql
psql -d kt -f supabase/migrations/0002_offline_sync_rpc.sql
psql -d kt -f supabase/migrations/0003_table_grants.sql
psql -d kt -f supabase/tests/01_rls_and_logic_tests.sql  # harus berakhir "SEMUA TES ... LOLOS"
psql -d kt -f supabase/tests/02_sync_rpc_tests.sql
```

## Menjalankan tes frontend

```bash
npm test    # 7 tes sync engine (FIFO, retry/backoff, gating tutup shift, stok offline) memakai fake-indexeddb
```

## Troubleshooting

| Gejala | Penyebab | Solusi |
|---|---|---|
| `42703: column "store_id" does not exist` saat migrasi | Ada tabel lama bernama sama (mis. `profiles` dari template Starter) | Jalankan `supabase/dev_reset.sql` (hanya project dev/kosong), ulangi 0001-0003 |
| `permission denied for table profiles` saat login | Migrasi `0003_table_grants.sql` belum dijalankan | Jalankan 0003 |
| `relation ... does not exist` | Migrasi belum dijalankan | Jalankan 0001, 0002, 0003 berurutan |
