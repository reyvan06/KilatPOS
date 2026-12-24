-- Tes RPC sinkronisasi offline: idempotensi, atomisitas, isolasi, tutup shift.
\set ON_ERROR_STOP on
begin;

insert into auth.users(id, email) values
  ('cccccccc-0000-0000-0000-000000000001','ownerC@t.id'),
  ('cccccccc-0000-0000-0000-000000000002','cashC@t.id'),
  ('dddddddd-0000-0000-0000-000000000001','ownerD@t.id');

do $$
declare
  sC uuid; sD uuid; pid uuid := gen_random_uuid(); shiftid uuid := gen_random_uuid();
  txid uuid := gen_random_uuid(); payload jsonb; res jsonb; n int; v_stock numeric; sh public.shifts%rowtype;
  cash uuid := 'cccccccc-0000-0000-0000-000000000002';
begin
  perform set_config('request.jwt.claim.sub','cccccccc-0000-0000-0000-000000000001',true); set local role authenticated;
  sC := public.create_store_with_owner('Toko C','Owner C');
  insert into public.products(id, store_id, sku, name, cost_price, selling_price, stock) values (pid, sC, 'P1', 'Teh', 3000, 5000, 20);
  reset role;
  perform set_config('request.jwt.claim.sub','dddddddd-0000-0000-0000-000000000001',true); set local role authenticated;
  sD := public.create_store_with_owner('Toko D','Owner D');
  reset role;
  perform public.attach_staff_to_store(cash, sC, 'Kasir C', 'cashier');

  perform set_config('request.jwt.claim.sub', cash::text, true); set local role authenticated;

  -- Buka shift: idempotent
  res := public.sync_offline_shift_open(shiftid, 50000, now() - interval '2 hours');
  assert res->>'status' = 'inserted', 'FAIL: open shift';
  res := public.sync_offline_shift_open(shiftid, 50000, now());
  assert res->>'status' = 'duplicate', 'FAIL: open shift duplikat';

  payload := jsonb_build_object(
    'transaction', jsonb_build_object('id', txid, 'store_id', sC, 'shift_id', shiftid, 'cashier_id', cash,
        'invoice_no', 'INV-C-001', 'subtotal', 15000, 'grand_total', 15000, 'total_cost', 9000,
        'amount_paid', 20000, 'change_amount', 5000, 'client_created_at', now() - interval '1 hour'),
    'items', jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'product_id', pid, 'product_name', 'Teh',
        'quantity', 3, 'unit_price', 5000, 'unit_cost', 3000, 'line_total', 15000)),
    'payments', jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'method', 'cash', 'amount', 20000)));

  res := public.sync_offline_transaction(payload);
  assert res->>'status' = 'inserted', 'FAIL: sync tx';
  -- Panggilan ulang (mis. respons hilang karena koneksi putus) => tidak menggandakan data/stok
  res := public.sync_offline_transaction(payload);
  assert res->>'status' = 'duplicate', 'FAIL: sync tx duplikat';
  reset role;
  select count(*) into n from public.transaction_items where transaction_id = txid; assert n = 1, 'FAIL: item ganda';
  select count(*) into n from public.transaction_payments where transaction_id = txid; assert n = 1, 'FAIL: payment ganda';
  select stock into v_stock from public.products where id = pid; assert v_stock = 17, format('FAIL: stok %s (harus 17)', v_stock);

  -- Atomisitas: item kedua rusak (quantity 0) => seluruh transaksi ter-rollback
  perform set_config('request.jwt.claim.sub', cash::text, true); set local role authenticated;
  txid := gen_random_uuid();
  payload := jsonb_build_object(
    'transaction', jsonb_build_object('id', txid, 'store_id', sC, 'cashier_id', cash, 'invoice_no', 'INV-C-002', 'grand_total', 10000),
    'items', jsonb_build_array(
        jsonb_build_object('product_id', pid, 'product_name', 'Teh', 'quantity', 1, 'unit_price', 5000, 'line_total', 5000),
        jsonb_build_object('product_id', pid, 'product_name', 'Teh', 'quantity', 0, 'unit_price', 5000, 'line_total', 0)),
    'payments', jsonb_build_array(jsonb_build_object('method', 'cash', 'amount', 10000)));
  begin perform public.sync_offline_transaction(payload); raise exception 'FAIL: item rusak lolos';
  exception when check_violation then null; end;
  reset role;
  select count(*) into n from public.transactions where id = txid; assert n = 0, 'FAIL: transaksi setengah jadi tersisa';
  select stock into v_stock from public.products where id = pid; assert v_stock = 17, 'FAIL: stok berubah padahal rollback';

  -- Isolasi: kasir toko C tidak bisa menyinkronkan transaksi untuk toko D / atas nama orang lain
  perform set_config('request.jwt.claim.sub', cash::text, true); set local role authenticated;
  begin
    perform public.sync_offline_transaction(jsonb_build_object(
      'transaction', jsonb_build_object('id', gen_random_uuid(), 'store_id', sD, 'cashier_id', cash, 'invoice_no', 'X', 'grand_total', 1),
      'items', jsonb_build_array(jsonb_build_object('product_name','x','quantity',1,'unit_price',1,'line_total',1)),
      'payments', jsonb_build_array(jsonb_build_object('method','cash','amount',1))));
    raise exception 'FAIL: sync lintas toko';
  exception when insufficient_privilege then null; end;
  -- Payload kosong ditolak
  begin perform public.sync_offline_transaction('{}'::jsonb); raise exception 'FAIL: payload kosong';
  exception when invalid_parameter_value then null; end;

  -- Tutup shift: expected = 50000 + 20000 - 5000 = 65000; counted 65000 => selisih 0; closed_at = waktu perangkat
  res := public.sync_offline_shift_close(shiftid, 65000, 'ok', now() - interval '10 minutes');
  assert res->>'status' = 'closed', 'FAIL: close shift';
  res := public.sync_offline_shift_close(shiftid, 65000, 'ok', now());
  assert res->>'status' = 'duplicate', 'FAIL: close duplikat';
  reset role;
  select * into sh from public.shifts where id = shiftid;
  assert sh.expected_cash = 65000 and sh.cash_difference = 0 and sh.status = 'closed', 'FAIL: hitung kas';
  assert sh.closed_at < now() - interval '5 minutes', 'FAIL: closed_at harus waktu perangkat';

  set local role anon;
  begin perform public.sync_offline_transaction('{}'::jsonb); raise exception 'FAIL: anon memanggil RPC';
  exception when insufficient_privilege then null; end;
  reset role;

  raise notice '✅ SEMUA TES RPC SINKRONISASI LOLOS';
end $$;
rollback;
