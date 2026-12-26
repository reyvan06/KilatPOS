-- Tes isolasi tenant, RBAC, stok otomatis, void, dan tutup shift.
-- Jalankan di Postgres lokal setelah 00_supabase_stub.sql + migrasi. Semua assert harus lolos.
\set ON_ERROR_STOP on
begin;

insert into auth.users(id, email) values
  ('aaaaaaaa-0000-0000-0000-000000000001','ownerA@t.id'),
  ('bbbbbbbb-0000-0000-0000-000000000001','ownerB@t.id'),
  ('aaaaaaaa-0000-0000-0000-000000000002','cashA@t.id'),
  ('aaaaaaaa-0000-0000-0000-000000000003','mgrA@t.id');

do $$
declare
  sA uuid; sB uuid; pA uuid := gen_random_uuid(); n int; v_stock numeric;
  txid uuid := gen_random_uuid(); shiftid uuid := gen_random_uuid(); r record;
begin
  -- Onboarding dua toko
  perform set_config('request.jwt.claim.sub','aaaaaaaa-0000-0000-0000-000000000001',true); set local role authenticated;
  sA := public.create_store_with_owner('Toko A','Owner A');
  reset role;
  perform set_config('request.jwt.claim.sub','bbbbbbbb-0000-0000-0000-000000000001',true); set local role authenticated;
  sB := public.create_store_with_owner('Toko B','Owner B');
  reset role;

  -- Staf toko A via service role
  perform public.attach_staff_to_store('aaaaaaaa-0000-0000-0000-000000000002', sA, 'Kasir A', 'cashier');
  perform public.attach_staff_to_store('aaaaaaaa-0000-0000-0000-000000000003', sA, 'Manager A', 'manager');

  -- Authenticated tidak boleh memanggil attach_staff_to_store
  perform set_config('request.jwt.claim.sub','aaaaaaaa-0000-0000-0000-000000000002',true); set local role authenticated;
  begin perform public.attach_staff_to_store(gen_random_uuid(), sA, 'x', 'owner'); raise exception 'FAIL: attach_staff dapat dipanggil klien';
  exception when insufficient_privilege then null; end;
  reset role;

  -- Owner A membuat produk
  perform set_config('request.jwt.claim.sub','aaaaaaaa-0000-0000-0000-000000000001',true); set local role authenticated;
  insert into public.products(id, store_id, sku, name, cost_price, selling_price, stock, min_stock)
    values (pA, sA, 'SKU-1', 'Kopi', 6000, 10000, 10, 3);
  insert into public.product_barcodes(store_id, product_id, barcode) values (sA, pA, '8991234567890'), (sA, pA, 'ALT-001');
  reset role;

  -- Isolasi: Owner B tidak melihat produk A dan tak bisa menyisipkan ke toko A
  perform set_config('request.jwt.claim.sub','bbbbbbbb-0000-0000-0000-000000000001',true); set local role authenticated;
  select count(*) into n from public.products; assert n = 0, 'FAIL: B melihat produk A';
  begin insert into public.products(store_id, sku, name) values (sA, 'HACK', 'x'); raise exception 'FAIL: B menulis ke toko A';
  exception when insufficient_privilege then null; end;
  update public.products set name='pwn' where id = pA; get diagnostics n = row_count; assert n = 0, 'FAIL: B mengubah produk A';
  reset role;

  -- Kasir: baca produk OK, tulis produk DITOLAK, ubah role sendiri DITOLAK
  perform set_config('request.jwt.claim.sub','aaaaaaaa-0000-0000-0000-000000000002',true); set local role authenticated;
  select count(*) into n from public.products; assert n = 1, 'FAIL: kasir tidak bisa baca produk';
  begin insert into public.products(store_id, sku, name) values (sA, 'K1', 'x'); raise exception 'FAIL: kasir menulis produk';
  exception when insufficient_privilege then null; end;
  begin update public.profiles set role='owner' where id = auth.uid(); raise exception 'FAIL: eskalasi role';
  exception when insufficient_privilege then null; end;
  begin update public.profiles set store_id = sB where id = auth.uid(); raise exception 'FAIL: pindah toko';
  exception when insufficient_privilege then null; end;

  -- Kasir buka shift (modal 100.000), transaksi 2 item tunai
  insert into public.shifts(id, store_id, cashier_id, opening_cash) values (shiftid, sA, auth.uid(), 100000);
  begin insert into public.shifts(store_id, cashier_id, opening_cash) values (sA, auth.uid(), 0); raise exception 'FAIL: 2 shift terbuka';
  exception when unique_violation then null; end;

  -- Spoofing: kasir tak boleh mencatat transaksi ke toko B
  begin
    insert into public.transactions(id, store_id, cashier_id, invoice_no, grand_total) values (gen_random_uuid(), sB, auth.uid(), 'X-1', 1);
    raise exception 'FAIL: kasir menulis transaksi ke toko B';
  exception when insufficient_privilege then null; end;

  insert into public.transactions(id, store_id, shift_id, cashier_id, invoice_no, subtotal, grand_total, total_cost, amount_paid, change_amount)
    values (txid, sA, shiftid, auth.uid(), 'INV-20261218-001', 20000, 20000, 12000, 50000, 30000);
  insert into public.transaction_items(store_id, transaction_id, product_id, product_name, quantity, unit_price, unit_cost, line_total)
    values (sA, txid, pA, 'Kopi', 2, 10000, 6000, 20000);
  insert into public.transaction_payments(store_id, transaction_id, method, amount) values (sA, txid, 'cash', 50000);

  -- Duplikat invoice (idempotensi sync) ditolak
  begin insert into public.transactions(id, store_id, cashier_id, invoice_no) values (gen_random_uuid(), sA, auth.uid(), 'INV-20261218-001');
        raise exception 'FAIL: invoice duplikat';
  exception when unique_violation then null; end;

  -- Kasir tidak bisa void
  begin perform public.void_transaction(txid, 'coba'); raise exception 'FAIL: kasir void';
  exception when insufficient_privilege then null; end;
  -- Kasir tidak bisa UPDATE/DELETE transaksi langsung
  -- Ditolak di level GRANT (permission denied) atau RLS (0 baris): keduanya berarti transaksi tetap immutable.
  begin update public.transactions set grand_total = 1 where id = txid; get diagnostics n = row_count; assert n = 0, 'FAIL: kasir mengubah transaksi';
  exception when insufficient_privilege then null; end;
  begin delete from public.transactions where id = txid; get diagnostics n = row_count; assert n = 0, 'FAIL: kasir menghapus transaksi';
  exception when insufficient_privilege then null; end;
  reset role;

  -- Stok terpotong otomatis: 10 - 2 = 8
  select stock into v_stock from public.products where id = pA; assert v_stock = 8, format('FAIL: stok=%s, harusnya 8', v_stock);
  select count(*) into n from public.stock_movements where product_id = pA and type = 'sale'; assert n = 1, 'FAIL: movement sale';

  -- Manager melihat low stock? stok 8 > min 3 -> tidak. Turunkan min_stock lalu cek view
  perform set_config('request.jwt.claim.sub','aaaaaaaa-0000-0000-0000-000000000003',true); set local role authenticated;
  update public.products set min_stock = 8 where id = pA;
  select count(*) into n from public.v_low_stock; assert n = 1, 'FAIL: v_low_stock';
  select revenue, gross_profit into r from public.v_daily_sales; assert r.revenue = 20000 and r.gross_profit = 8000, 'FAIL: v_daily_sales';
  select qty_sold into r from public.v_best_sellers; assert r.qty_sold = 2, 'FAIL: v_best_sellers';

  -- Manager void -> stok kembali 10
  perform public.void_transaction(txid, 'salah input');
  reset role;
  select stock into v_stock from public.products where id = pA; assert v_stock = 10, format('FAIL: stok setelah void=%s', v_stock);
  assert (select status from public.transactions where id = txid) = 'voided', 'FAIL: status void';
  begin
    perform set_config('request.jwt.claim.sub','aaaaaaaa-0000-0000-0000-000000000003',true); set local role authenticated;
    perform public.void_transaction(txid); raise exception 'FAIL: void ganda';
  exception when invalid_parameter_value then null; end;
  reset role;

  -- Transaksi kedua (tunai 20rb bayar 50rb) lalu tutup shift: expected = 100000 + 50000 - 30000 = 120000
  perform set_config('request.jwt.claim.sub','aaaaaaaa-0000-0000-0000-000000000002',true); set local role authenticated;
  txid := gen_random_uuid();
  insert into public.transactions(id, store_id, shift_id, cashier_id, invoice_no, grand_total, total_cost, amount_paid, change_amount)
    values (txid, sA, shiftid, auth.uid(), 'INV-20261218-002', 20000, 12000, 50000, 30000);
  insert into public.transaction_payments(store_id, transaction_id, method, amount) values (sA, txid, 'cash', 50000);
  select * into r from public.close_shift(shiftid, 119000, 'kurang seribu');
  assert r.expected_cash = 120000 and r.cash_difference = -1000 and r.status = 'closed', format('FAIL: close_shift %s/%s', r.expected_cash, r.cash_difference);
  begin perform public.close_shift(shiftid, 1); raise exception 'FAIL: tutup shift ganda';
  exception when invalid_parameter_value then null; end;
  reset role;

  -- Anon tidak punya akses data sama sekali
  set local role anon;
  begin select count(*) into n from public.products; assert n = 0, 'FAIL: anon dapat membaca produk';
  exception when insufficient_privilege then null; end;
  begin select count(*) into n from public.transactions; assert n = 0, 'FAIL: anon dapat membaca transaksi';
  exception when insufficient_privilege then null; end;
  begin insert into public.stores(name) values ('hack'); raise exception 'FAIL: anon menulis stores';
  exception when insufficient_privilege then null; end;
  reset role;

  raise notice '✅ SEMUA TES RLS & LOGIKA BISNIS LOLOS';
end $$;

rollback;
