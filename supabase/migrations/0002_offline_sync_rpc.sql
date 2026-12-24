-- =============================================================================
-- KilatPOS - Migration 0002: RPC sinkronisasi offline-first (atomik & idempoten)
-- Jalankan SETELAH 0001_init_schema.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Sinkronisasi 1 transaksi (header + item + pembayaran) dalam SATU transaksi DB.
--    - Idempotent: UUID transaksi dari klien jadi kunci. Panggilan ulang => 'duplicate',
--      item tidak disisipkan lagi, stok tidak terpotong dua kali.
--    - Atomik: jika satu item gagal, seluruh transaksi di-rollback (tidak ada data setengah jadi).
--    - SECURITY INVOKER: RLS & trigger tenant 0001 tetap berlaku penuh.
-- -----------------------------------------------------------------------------
create or replace function public.sync_offline_transaction(p_payload jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_tx       jsonb := p_payload -> 'transaction';
  v_id       uuid;
  v_store    uuid;
  v_rows     int;
begin
  if v_tx is null or jsonb_typeof(v_tx) <> 'object' then
    raise exception 'Payload transaksi tidak valid' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p_payload -> 'items', '[]'::jsonb)) = 0 then
    raise exception 'Transaksi harus memiliki minimal 1 item' using errcode = '22023';
  end if;
  if jsonb_array_length(coalesce(p_payload -> 'payments', '[]'::jsonb)) = 0 then
    raise exception 'Transaksi harus memiliki minimal 1 pembayaran' using errcode = '22023';
  end if;

  v_id    := (v_tx ->> 'id')::uuid;
  v_store := (v_tx ->> 'store_id')::uuid;

  insert into public.transactions (
    id, store_id, shift_id, cashier_id, invoice_no, status,
    subtotal, discount_total, tax_total, grand_total, total_cost,
    amount_paid, change_amount, note, client_created_at
  ) values (
    v_id, v_store, nullif(v_tx ->> 'shift_id', '')::uuid, (v_tx ->> 'cashier_id')::uuid,
    v_tx ->> 'invoice_no', 'completed',
    coalesce((v_tx ->> 'subtotal')::numeric, 0),
    coalesce((v_tx ->> 'discount_total')::numeric, 0),
    coalesce((v_tx ->> 'tax_total')::numeric, 0),
    coalesce((v_tx ->> 'grand_total')::numeric, 0),
    coalesce((v_tx ->> 'total_cost')::numeric, 0),
    coalesce((v_tx ->> 'amount_paid')::numeric, 0),
    coalesce((v_tx ->> 'change_amount')::numeric, 0),
    v_tx ->> 'note',
    coalesce((v_tx ->> 'client_created_at')::timestamptz, now())
  )
  on conflict (id) do nothing;

  get diagnostics v_rows = row_count;
  if v_rows = 0 then
    return jsonb_build_object('status', 'duplicate', 'id', v_id);
  end if;

  -- Item (trigger apply_stock_on_sale memotong stok)
  insert into public.transaction_items (
    id, store_id, transaction_id, product_id, variant_id, product_name, variant_name,
    sku, quantity, unit_price, unit_cost, discount_amount, line_total
  )
  select
    coalesce((i ->> 'id')::uuid, gen_random_uuid()), v_store, v_id,
    nullif(i ->> 'product_id', '')::uuid, nullif(i ->> 'variant_id', '')::uuid,
    i ->> 'product_name', i ->> 'variant_name', i ->> 'sku',
    (i ->> 'quantity')::numeric, (i ->> 'unit_price')::numeric,
    coalesce((i ->> 'unit_cost')::numeric, 0),
    coalesce((i ->> 'discount_amount')::numeric, 0),
    (i ->> 'line_total')::numeric
  from jsonb_array_elements(p_payload -> 'items') as i;

  insert into public.transaction_payments (id, store_id, transaction_id, method, amount, reference)
  select
    coalesce((p ->> 'id')::uuid, gen_random_uuid()), v_store, v_id,
    (p ->> 'method')::public.payment_method, (p ->> 'amount')::numeric, p ->> 'reference'
  from jsonb_array_elements(p_payload -> 'payments') as p;

  return jsonb_build_object('status', 'inserted', 'id', v_id);
end $$;

revoke all on function public.sync_offline_transaction(jsonb) from public, anon;
grant execute on function public.sync_offline_transaction(jsonb) to authenticated;

-- -----------------------------------------------------------------------------
-- 2. Sinkronisasi buka shift (idempotent berdasarkan UUID shift dari klien)
-- -----------------------------------------------------------------------------
create or replace function public.sync_offline_shift_open(
  p_shift_id uuid, p_opening_cash numeric, p_opened_at timestamptz default null
) returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare v_rows int;
begin
  insert into public.shifts (id, store_id, cashier_id, status, opening_cash, opened_at)
  values (p_shift_id, public.auth_store_id(), auth.uid(), 'open',
          coalesce(p_opening_cash, 0), coalesce(p_opened_at, now()))
  on conflict (id) do nothing;

  get diagnostics v_rows = row_count;
  return jsonb_build_object('status', case when v_rows = 0 then 'duplicate' else 'inserted' end, 'id', p_shift_id);
end $$;

revoke all on function public.sync_offline_shift_open(uuid, numeric, timestamptz) from public, anon;
grant execute on function public.sync_offline_shift_open(uuid, numeric, timestamptz) to authenticated;

-- -----------------------------------------------------------------------------
-- 3. Sinkronisasi tutup shift (idempotent; waktu tutup sesuai waktu di perangkat)
--    Klien WAJIB memanggil ini setelah semua transaksi shift tersebut tersinkron,
--    karena kas yang diharapkan dihitung dari transaksi di server.
-- -----------------------------------------------------------------------------
create or replace function public.sync_offline_shift_close(
  p_shift_id uuid, p_counted_cash numeric, p_note text default null, p_closed_at timestamptz default null
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare v_shift public.shifts%rowtype;
begin
  select * into v_shift from public.shifts
   where id = p_shift_id and store_id = public.auth_store_id();
  if not found then
    raise exception 'Shift tidak ditemukan' using errcode = 'P0002';
  end if;
  if v_shift.status = 'closed' then
    return jsonb_build_object('status', 'duplicate', 'id', p_shift_id);
  end if;

  -- close_shift memeriksa kepemilikan (kasir hanya shift sendiri) & menghitung selisih kas
  perform public.close_shift(p_shift_id, p_counted_cash, p_note);

  if p_closed_at is not null and p_closed_at <= now() and p_closed_at >= v_shift.opened_at then
    update public.shifts set closed_at = p_closed_at where id = p_shift_id;
  end if;

  return jsonb_build_object('status', 'closed', 'id', p_shift_id);
end $$;

revoke all on function public.sync_offline_shift_close(uuid, numeric, text, timestamptz) from public, anon;
grant execute on function public.sync_offline_shift_close(uuid, numeric, text, timestamptz) to authenticated;

-- -----------------------------------------------------------------------------
-- 4. Realtime tambahan: pengaturan toko, kategori, barcode (agar cache lokal ikut segar)
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.stores;
    exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.categories;
    exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.product_barcodes;
    exception when duplicate_object then null; end;
  end if;
end $$;
