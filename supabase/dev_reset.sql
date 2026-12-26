-- =============================================================================
-- KilatPOS - DEV RESET  ⚠️ MENGHAPUS SEMUA DATA KilatPOS di schema public
-- Pakai HANYA di project Supabase dev/kosong, mis. bila migrasi gagal karena
-- tabel lama (template Starter) bernama sama. Setelah ini jalankan 0001 lalu 0002.
-- Tidak menghapus pengguna di auth.users.
-- =============================================================================

-- Template "User Management Starter" memasang trigger yang mengisi tabel profiles lama.
-- Jika dibiarkan, pendaftaran akan gagal karena kolomnya berbeda dengan profiles KilatPOS.
drop trigger if exists on_auth_user_created on auth.users;
drop function if exists public.handle_new_user() cascade;

-- Policy storage (bucket logo toko) bergantung pada fungsi helper, hapus lebih dulu.
drop policy if exists store_assets_read   on storage.objects;
drop policy if exists store_assets_write  on storage.objects;
drop policy if exists store_assets_update on storage.objects;
drop policy if exists store_assets_delete on storage.objects;

drop view if exists public.v_daily_sales, public.v_payment_summary, public.v_best_sellers, public.v_low_stock cascade;

drop table if exists
  public.stock_opname_items, public.stock_opnames, public.stock_movements, public.held_orders,
  public.transaction_payments, public.transaction_items, public.transactions, public.shifts,
  public.product_barcodes, public.product_variants, public.products, public.categories,
  public.profiles, public.stores
cascade;

drop function if exists public.sync_offline_transaction(jsonb);
drop function if exists public.sync_offline_shift_open(uuid, numeric, timestamptz);
drop function if exists public.sync_offline_shift_close(uuid, numeric, text, timestamptz);
drop function if exists public.finalize_stock_opname(uuid);
drop function if exists public.close_shift(uuid, numeric, text);
drop function if exists public.void_transaction(uuid, text);
drop function if exists public.attach_staff_to_store(uuid, uuid, text, public.user_role);
drop function if exists public.create_store_with_owner(text, text);
drop function if exists public.apply_stock_on_sale() cascade;
drop function if exists public.enforce_transaction_tenant() cascade;
drop function if exists public.protect_profile_columns() cascade;
drop function if exists public.set_updated_at() cascade;
drop function if exists public.is_manager_up(), public.is_owner(), public.auth_role(), public.auth_store_id();

drop type if exists public.opname_status, public.stock_movement_type, public.shift_status,
  public.transaction_status, public.payment_method, public.user_role;
