# Setup Supabase

1. Buat project baru di https://supabase.com.
2. Buka **SQL Editor**, tempel seluruh isi [`supabase/migrations/0001_init_schema.sql`](../supabase/migrations/0001_init_schema.sql), lalu **Run**. Skrip aman dijalankan ulang.
3. Buka **Project Settings > API**, salin **Project URL** dan **anon public key** ke file `.env`:
   ```
   VITE_SUPABASE_URL=...
   VITE_SUPABASE_ANON_KEY=...
   ```
   Jangan pernah menaruh `service_role` key di kode frontend / `.env` yang berawalan `VITE_`.
4. **Authentication > Providers**: aktifkan Email. Untuk pengembangan, matikan "Confirm email" agar pendaftaran toko langsung masuk.
5. Alur pendaftaran toko (diimplementasikan di Tahap 2):
   `supabase.auth.signUp()` → `supabase.rpc('create_store_with_owner', { p_store_name, p_full_name })`.
6. Undang staf (Manager/Cashier) harus lewat **Edge Function** (service_role) yang membuat user Auth lalu memanggil `attach_staff_to_store()`. Fungsi ini sengaja tidak bisa dipanggil dari klien.

## Menjalankan tes SQL (opsional, Postgres lokal)

```bash
createdb kt
psql -d kt -f supabase/tests/00_supabase_stub.sql      # stub skema auth/storage Supabase
psql -d kt -f supabase/migrations/0001_init_schema.sql
psql -d kt -f supabase/tests/01_rls_and_logic_tests.sql  # harus berakhir "SEMUA TES ... LOLOS"
```
