-- =============================================================================
-- KilatPOS - Migration 0003: GRANT eksplisit (WAJIB di project Supabase baru)
-- Jalankan SETELAH 0001 & 0002. Aman dijalankan ulang.
--
-- Mengapa: project Supabase baru tidak otomatis memberi akses ke tabel baru di schema
-- public. Tanpa GRANT, role `authenticated` mendapat "permission denied for table ..."
-- (42501) SEBELUM RLS sempat dievaluasi. RLS (0001) menentukan baris mana yang boleh;
-- GRANT menentukan tabel mana yang boleh disentuh. Keduanya diperlukan.
--
-- Prinsip least-privilege: hak per tabel dibatasi sesuai yang benar-benar dipakai aplikasi
-- (mis. transaksi hanya SELECT/INSERT: tidak bisa diubah/dihapus dari klien). `anon` tidak
-- mendapat akses data sama sekali.
-- =============================================================================

grant usage on schema public to anon, authenticated, service_role;

do $$
declare
  r record;
  -- tabel | hak untuk role authenticated
  grants text[][] := array[
    ['stores',               'select, update'],
    ['profiles',             'select, update, delete'],
    ['categories',           'select, insert, update, delete'],
    ['products',             'select, insert, update, delete'],
    ['product_variants',     'select, insert, update, delete'],
    ['product_barcodes',     'select, insert, update, delete'],
    ['shifts',               'select, insert'],
    ['transactions',         'select, insert'],
    ['transaction_items',    'select, insert'],
    ['transaction_payments', 'select, insert'],
    ['held_orders',          'select, insert, update, delete'],
    ['stock_movements',      'select, insert'],
    ['stock_opnames',        'select, insert, update, delete'],
    ['stock_opname_items',   'select, insert, update, delete']
  ];
  i int;
begin
  for i in 1 .. array_length(grants, 1) loop
    execute format('revoke all on public.%I from anon, authenticated', grants[i][1]);
    execute format('grant %s on public.%I to authenticated', grants[i][2], grants[i][1]);
    execute format('grant all on public.%I to service_role', grants[i][1]);
  end loop;
end $$;

-- View laporan (security_invoker: RLS tabel dasar tetap berlaku)
revoke all on public.v_daily_sales, public.v_payment_summary, public.v_best_sellers, public.v_low_stock from anon;
grant select on public.v_daily_sales, public.v_payment_summary, public.v_best_sellers, public.v_low_stock
  to authenticated, service_role;

-- Fungsi RPC: eksekusi sudah diatur di 0001/0002 (authenticated saja; attach_staff_to_store hanya service_role).
-- Pastikan service_role tetap bisa memakai helper.
grant execute on function public.auth_store_id(), public.auth_role(), public.is_owner(), public.is_manager_up() to service_role;
