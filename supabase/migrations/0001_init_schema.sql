-- =============================================================================
-- KilatPOS - Migration 0001: Skema inti multi-tenant + RLS
-- Jalankan di: Supabase Dashboard > SQL Editor (atau `supabase db push`)
-- Aman dijalankan pada project Supabase baru. Idempotensi parsial (IF NOT EXISTS).
-- =============================================================================

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- 0. PREFLIGHT: hentikan lebih awal bila ada tabel lama bernama sama dengan skema berbeda
--    (mis. tabel `profiles` dari template "User Management Starter" Supabase).
-- -----------------------------------------------------------------------------
do $$
declare
  t text;
  bad text[] := '{}';
begin
  foreach t in array array['profiles','categories','products','product_variants','product_barcodes','shifts',
                           'transactions','transaction_items','transaction_payments','held_orders',
                           'stock_movements','stock_opnames','stock_opname_items'] loop
    if to_regclass('public.' || t) is not null and not exists (
         select 1 from information_schema.columns
          where table_schema = 'public' and table_name = t and column_name = 'store_id') then
      bad := bad || t;
    end if;
  end loop;
  if to_regclass('public.stores') is not null and not exists (
       select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'stores' and column_name = 'receipt_header') then
    bad := bad || 'stores'::text;
  end if;

  if array_length(bad, 1) is not null then
    raise exception
      'Tabel lama dengan skema berbeda ditemukan di schema public: %. Jalankan supabase/dev_reset.sql (HANYA untuk project dev/kosong), lalu ulangi migrasi ini.',
      array_to_string(bad, ', ');
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- 1. ENUM
-- -----------------------------------------------------------------------------
do $$ begin
  create type public.user_role as enum ('owner', 'manager', 'cashier');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.payment_method as enum ('cash', 'qris', 'transfer', 'debit');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.transaction_status as enum ('completed', 'voided', 'refunded');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.shift_status as enum ('open', 'closed');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.stock_movement_type as enum ('sale', 'void', 'purchase', 'adjustment', 'opname');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.opname_status as enum ('draft', 'finalized');
exception when duplicate_object then null; end $$;

-- -----------------------------------------------------------------------------
-- 2. TABEL
-- -----------------------------------------------------------------------------

-- 2.1 Toko (tenant)
create table if not exists public.stores (
  id              uuid primary key default gen_random_uuid(),
  name            text not null check (char_length(name) between 1 and 120),
  address         text,
  phone           text,
  logo_url        text,
  currency        text not null default 'IDR',
  tax_rate        numeric(5,2) not null default 0 check (tax_rate >= 0 and tax_rate <= 100),
  receipt_header  text,
  receipt_footer  text default 'Terima kasih atas kunjungan Anda!',
  paper_size      text not null default '58mm' check (paper_size in ('58mm', '80mm')),
  open_drawer_on_cash boolean not null default true,
  created_by      uuid references auth.users(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

-- 2.2 Profil pengguna (1 user = 1 toko, 1 role)
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  store_id    uuid not null references public.stores(id) on delete cascade,
  full_name   text not null default '',
  role        public.user_role not null default 'cashier',
  is_active   boolean not null default true,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists profiles_store_idx on public.profiles(store_id);

-- 2.3 Kategori
create table if not exists public.categories (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null references public.stores(id) on delete cascade,
  name        text not null,
  sort_order  int not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  unique (store_id, name)
);

-- 2.4 Produk
create table if not exists public.products (
  id             uuid primary key default gen_random_uuid(),
  store_id       uuid not null references public.stores(id) on delete cascade,
  category_id    uuid references public.categories(id) on delete set null,
  sku            text not null,
  name           text not null,
  description    text,
  image_url      text,
  cost_price     numeric(14,2) not null default 0 check (cost_price >= 0),     -- HPP
  selling_price  numeric(14,2) not null default 0 check (selling_price >= 0),
  stock          numeric(14,3) not null default 0,   -- boleh negatif (jual saat offline)
  min_stock      numeric(14,3) not null default 0 check (min_stock >= 0),
  track_stock    boolean not null default true,
  has_variants   boolean not null default false,
  is_active      boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (store_id, sku)
);
create index if not exists products_store_active_idx on public.products(store_id, is_active);
create index if not exists products_category_idx on public.products(category_id);
create index if not exists products_name_idx on public.products(store_id, lower(name));

-- 2.5 Varian produk (ukuran/topping, dst). Jika has_variants = true, stok dikelola per varian.
create table if not exists public.product_variants (
  id             uuid primary key default gen_random_uuid(),
  store_id       uuid not null references public.stores(id) on delete cascade,
  product_id     uuid not null references public.products(id) on delete cascade,
  name           text not null,                              -- contoh: "Large", "Extra Keju"
  sku            text,
  cost_price     numeric(14,2) not null default 0 check (cost_price >= 0),
  selling_price  numeric(14,2) not null default 0 check (selling_price >= 0),
  stock          numeric(14,3) not null default 0,
  is_active      boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (product_id, name)
);
create index if not exists variants_store_idx on public.product_variants(store_id);
create index if not exists variants_product_idx on public.product_variants(product_id);
create unique index if not exists variants_sku_uniq on public.product_variants(store_id, sku) where sku is not null;

-- 2.6 Multi-barcode (1 produk/varian bisa banyak barcode)
create table if not exists public.product_barcodes (
  id          uuid primary key default gen_random_uuid(),
  store_id    uuid not null references public.stores(id) on delete cascade,
  product_id  uuid not null references public.products(id) on delete cascade,
  variant_id  uuid references public.product_variants(id) on delete cascade,
  barcode     text not null check (char_length(barcode) between 1 and 64),
  is_generated boolean not null default false,               -- true = dibuat otomatis oleh KilatPOS
  created_at  timestamptz not null default now(),
  unique (store_id, barcode)
);
create index if not exists barcodes_product_idx on public.product_barcodes(product_id);

-- 2.7 Shift kasir
create table if not exists public.shifts (
  id                   uuid primary key default gen_random_uuid(),  -- dibuat di klien (offline-safe)
  store_id             uuid not null references public.stores(id) on delete cascade,
  cashier_id           uuid not null references public.profiles(id) on delete restrict,
  status               public.shift_status not null default 'open',
  opening_cash         numeric(14,2) not null default 0 check (opening_cash >= 0),
  expected_cash        numeric(14,2),
  closing_cash         numeric(14,2),
  cash_difference      numeric(14,2),
  note                 text,
  opened_at            timestamptz not null default now(),
  closed_at            timestamptz
);
create index if not exists shifts_store_idx on public.shifts(store_id, opened_at desc);
-- Maksimal 1 shift terbuka per kasir
create unique index if not exists shifts_one_open_per_cashier
  on public.shifts(cashier_id) where status = 'open';

-- 2.8 Transaksi
create table if not exists public.transactions (
  id               uuid primary key,                         -- UUID dari klien => sync idempoten
  store_id         uuid not null references public.stores(id) on delete cascade,
  shift_id         uuid references public.shifts(id) on delete set null,
  cashier_id       uuid not null references public.profiles(id) on delete restrict,
  invoice_no       text not null,
  status           public.transaction_status not null default 'completed',
  subtotal         numeric(14,2) not null default 0,
  discount_total   numeric(14,2) not null default 0 check (discount_total >= 0),
  tax_total        numeric(14,2) not null default 0 check (tax_total >= 0),
  grand_total      numeric(14,2) not null default 0,
  total_cost       numeric(14,2) not null default 0,         -- snapshot total HPP (untuk laba kotor)
  amount_paid      numeric(14,2) not null default 0,
  change_amount    numeric(14,2) not null default 0,
  note             text,
  void_reason      text,
  voided_at        timestamptz,
  voided_by        uuid references public.profiles(id) on delete set null,
  client_created_at timestamptz not null default now(),      -- waktu transaksi terjadi di perangkat
  created_at       timestamptz not null default now(),       -- waktu diterima server
  unique (store_id, invoice_no)
);
create index if not exists tx_store_created_idx on public.transactions(store_id, client_created_at desc);
create index if not exists tx_shift_idx on public.transactions(shift_id);
create index if not exists tx_cashier_idx on public.transactions(cashier_id);

-- 2.9 Item transaksi (snapshot nama & harga agar laporan historis tidak berubah)
create table if not exists public.transaction_items (
  id              uuid primary key default gen_random_uuid(),
  store_id        uuid not null references public.stores(id) on delete cascade,
  transaction_id  uuid not null references public.transactions(id) on delete cascade,
  product_id      uuid references public.products(id) on delete set null,
  variant_id      uuid references public.product_variants(id) on delete set null,
  product_name    text not null,
  variant_name    text,
  sku             text,
  quantity        numeric(14,3) not null check (quantity > 0),
  unit_price      numeric(14,2) not null check (unit_price >= 0),
  unit_cost       numeric(14,2) not null default 0 check (unit_cost >= 0),
  discount_amount numeric(14,2) not null default 0 check (discount_amount >= 0),  -- total diskon baris
  line_total      numeric(14,2) not null                      -- quantity*unit_price - discount_amount
);
create index if not exists tx_items_tx_idx on public.transaction_items(transaction_id);
create index if not exists tx_items_product_idx on public.transaction_items(store_id, product_id);

-- 2.10 Pembayaran (mendukung multi-pembayaran & split bill: banyak baris per transaksi)
create table if not exists public.transaction_payments (
  id              uuid primary key default gen_random_uuid(),
  store_id        uuid not null references public.stores(id) on delete cascade,
  transaction_id  uuid not null references public.transactions(id) on delete cascade,
  method          public.payment_method not null,
  amount          numeric(14,2) not null check (amount >= 0),
  reference       text,                                       -- no. ref QRIS/transfer/kartu
  created_at      timestamptz not null default now()
);
create index if not exists tx_pay_tx_idx on public.transaction_payments(transaction_id);
create index if not exists tx_pay_store_method_idx on public.transaction_payments(store_id, method);

-- 2.11 Pesanan ditahan (Hold Order) - disinkronkan agar bisa dilanjutkan di perangkat lain
create table if not exists public.held_orders (
  id          uuid primary key,
  store_id    uuid not null references public.stores(id) on delete cascade,
  cashier_id  uuid not null references public.profiles(id) on delete cascade,
  label       text,
  cart        jsonb not null default '[]'::jsonb,
  created_at  timestamptz not null default now()
);
create index if not exists held_store_idx on public.held_orders(store_id, created_at desc);

-- 2.12 Riwayat pergerakan stok
create table if not exists public.stock_movements (
  id              uuid primary key default gen_random_uuid(),
  store_id        uuid not null references public.stores(id) on delete cascade,
  product_id      uuid not null references public.products(id) on delete cascade,
  variant_id      uuid references public.product_variants(id) on delete cascade,
  type            public.stock_movement_type not null,
  quantity_change numeric(14,3) not null,                     -- negatif = keluar
  stock_after     numeric(14,3),
  reference_id    uuid,                                       -- id transaksi / opname
  note            text,
  created_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now()
);
create index if not exists stock_mv_product_idx on public.stock_movements(store_id, product_id, created_at desc);

-- 2.13 Stok Opname
create table if not exists public.stock_opnames (
  id            uuid primary key default gen_random_uuid(),
  store_id      uuid not null references public.stores(id) on delete cascade,
  status        public.opname_status not null default 'draft',
  note          text,
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  finalized_at  timestamptz
);
create index if not exists opnames_store_idx on public.stock_opnames(store_id, created_at desc);

create table if not exists public.stock_opname_items (
  id            uuid primary key default gen_random_uuid(),
  store_id      uuid not null references public.stores(id) on delete cascade,
  opname_id     uuid not null references public.stock_opnames(id) on delete cascade,
  product_id    uuid not null references public.products(id) on delete cascade,
  variant_id    uuid references public.product_variants(id) on delete cascade,
  system_stock  numeric(14,3) not null,
  counted_stock numeric(14,3) not null,
  difference    numeric(14,3) generated always as (counted_stock - system_stock) stored,
  unique (opname_id, product_id, variant_id)
);
create index if not exists opname_items_opname_idx on public.stock_opname_items(opname_id);

-- -----------------------------------------------------------------------------
-- 3. FUNGSI HELPER
-- -----------------------------------------------------------------------------

-- updated_at otomatis
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['stores','profiles','categories','products','product_variants'] loop
    execute format('drop trigger if exists trg_%1$s_updated_at on public.%1$s', t);
    execute format('create trigger trg_%1$s_updated_at before update on public.%1$s
                    for each row execute function public.set_updated_at()', t);
  end loop;
end $$;

-- store_id & role milik user yang sedang login.
-- SECURITY DEFINER agar tidak rekursif terhadap RLS tabel profiles.
create or replace function public.auth_store_id()
returns uuid language sql stable security definer set search_path = public as $$
  select store_id from public.profiles where id = auth.uid() and is_active
$$;

create or replace function public.auth_role()
returns public.user_role language sql stable security definer set search_path = public as $$
  select role from public.profiles where id = auth.uid() and is_active
$$;

create or replace function public.is_owner()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.auth_role() = 'owner', false)
$$;

create or replace function public.is_manager_up()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce(public.auth_role() in ('owner', 'manager'), false)
$$;

revoke all on function public.auth_store_id(), public.auth_role(), public.is_owner(), public.is_manager_up() from public, anon;
grant execute on function public.auth_store_id(), public.auth_role(), public.is_owner(), public.is_manager_up() to authenticated;

-- -----------------------------------------------------------------------------
-- 4. ONBOARDING: daftar toko baru (user yang baru sign-up menjadi Owner)
-- -----------------------------------------------------------------------------
create or replace function public.create_store_with_owner(p_store_name text, p_full_name text default '')
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_store_id uuid;
begin
  if v_uid is null then
    raise exception 'Harus login terlebih dahulu' using errcode = '28000';
  end if;
  if exists (select 1 from public.profiles where id = v_uid) then
    raise exception 'Akun ini sudah terhubung dengan sebuah toko' using errcode = '23505';
  end if;
  if coalesce(btrim(p_store_name), '') = '' then
    raise exception 'Nama toko wajib diisi' using errcode = '22023';
  end if;

  insert into public.stores (name, created_by) values (btrim(p_store_name), v_uid)
  returning id into v_store_id;

  insert into public.profiles (id, store_id, full_name, role)
  values (v_uid, v_store_id, coalesce(btrim(p_full_name), ''), 'owner');

  insert into public.categories (store_id, name, sort_order)
  values (v_store_id, 'Umum', 0);

  return v_store_id;
end $$;

revoke all on function public.create_store_with_owner(text, text) from public, anon;
grant execute on function public.create_store_with_owner(text, text) to authenticated;

-- Undang staf: dipanggil dari Edge Function / server (service_role) setelah user auth dibuat.
-- Tidak diberikan ke 'authenticated' agar klien tidak bisa menaikkan role sendiri.
create or replace function public.attach_staff_to_store(
  p_user_id uuid, p_store_id uuid, p_full_name text, p_role public.user_role
) returns void
language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, store_id, full_name, role)
  values (p_user_id, p_store_id, coalesce(p_full_name, ''), p_role);
end $$;

revoke all on function public.attach_staff_to_store(uuid, uuid, text, public.user_role) from public, anon, authenticated;
grant execute on function public.attach_staff_to_store(uuid, uuid, text, public.user_role) to service_role;

-- Cegah eskalasi hak akses: hanya Owner yang boleh mengubah role / store / status aktif.
create or replace function public.protect_profile_columns()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  -- service_role / SQL editor (auth.uid() null) diperbolehkan
  if auth.uid() is null then
    return new;
  end if;
  if new.store_id is distinct from old.store_id then
    raise exception 'store_id tidak boleh diubah' using errcode = '42501';
  end if;
  if (new.role is distinct from old.role or new.is_active is distinct from old.is_active)
     and not public.is_owner() then
    raise exception 'Hanya Owner yang dapat mengubah role atau status akun' using errcode = '42501';
  end if;
  -- Owner tidak boleh menurunkan/menonaktifkan dirinya sendiri (mencegah toko tanpa owner)
  if old.id = auth.uid() and old.role = 'owner'
     and (new.role <> 'owner' or new.is_active = false) then
    raise exception 'Owner tidak dapat menurunkan atau menonaktifkan dirinya sendiri' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists trg_profiles_protect on public.profiles;
create trigger trg_profiles_protect before update on public.profiles
  for each row execute function public.protect_profile_columns();

-- -----------------------------------------------------------------------------
-- 5. LOGIKA BISNIS: stok otomatis, validasi tenant, tutup shift
-- -----------------------------------------------------------------------------

-- 5.1 Paksa store_id & cashier_id transaksi sesuai user (anti-spoofing lintas toko)
create or replace function public.enforce_transaction_tenant()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then
    if new.store_id is distinct from public.auth_store_id() then
      raise exception 'store_id tidak valid' using errcode = '42501';
    end if;
    -- Kasir hanya boleh mencatat transaksi atas namanya sendiri
    if public.auth_role() = 'cashier' and new.cashier_id is distinct from auth.uid() then
      raise exception 'cashier_id harus user yang sedang login' using errcode = '42501';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists trg_tx_enforce_tenant on public.transactions;
create trigger trg_tx_enforce_tenant before insert on public.transactions
  for each row execute function public.enforce_transaction_tenant();

-- 5.2 Potong stok otomatis ketika item transaksi masuk
create or replace function public.apply_stock_on_sale()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_status public.transaction_status;
  v_cashier uuid;
  v_new_stock numeric;
  v_track boolean;
begin
  select status, cashier_id into v_status, v_cashier from public.transactions where id = new.transaction_id;
  if v_status is distinct from 'completed' or new.product_id is null then
    return new;
  end if;

  select track_stock into v_track from public.products
   where id = new.product_id and store_id = new.store_id;
  if not coalesce(v_track, false) then
    return new;
  end if;

  if new.variant_id is not null then
    update public.product_variants set stock = stock - new.quantity
     where id = new.variant_id and store_id = new.store_id
     returning stock into v_new_stock;
  else
    update public.products set stock = stock - new.quantity
     where id = new.product_id and store_id = new.store_id
     returning stock into v_new_stock;
  end if;

  insert into public.stock_movements
    (store_id, product_id, variant_id, type, quantity_change, stock_after, reference_id, created_by)
  values
    (new.store_id, new.product_id, new.variant_id, 'sale', -new.quantity, v_new_stock, new.transaction_id, v_cashier);

  return new;
end $$;

drop trigger if exists trg_tx_items_stock on public.transaction_items;
create trigger trg_tx_items_stock after insert on public.transaction_items
  for each row execute function public.apply_stock_on_sale();

-- 5.3 Void transaksi: hanya Manager/Owner; stok dikembalikan otomatis
create or replace function public.void_transaction(p_transaction_id uuid, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_tx public.transactions%rowtype;
  v_item record;
  v_new_stock numeric;
begin
  if not public.is_manager_up() then
    raise exception 'Hanya Manager/Owner yang dapat membatalkan transaksi' using errcode = '42501';
  end if;

  select * into v_tx from public.transactions
   where id = p_transaction_id and store_id = public.auth_store_id() for update;
  if not found then
    raise exception 'Transaksi tidak ditemukan' using errcode = 'P0002';
  end if;
  if v_tx.status <> 'completed' then
    raise exception 'Transaksi sudah dibatalkan/diretur' using errcode = '22023';
  end if;

  for v_item in select * from public.transaction_items where transaction_id = p_transaction_id loop
    if v_item.product_id is not null
       and exists (select 1 from public.products where id = v_item.product_id and track_stock) then
      if v_item.variant_id is not null then
        update public.product_variants set stock = stock + v_item.quantity
         where id = v_item.variant_id returning stock into v_new_stock;
      else
        update public.products set stock = stock + v_item.quantity
         where id = v_item.product_id returning stock into v_new_stock;
      end if;
      insert into public.stock_movements
        (store_id, product_id, variant_id, type, quantity_change, stock_after, reference_id, note, created_by)
      values
        (v_tx.store_id, v_item.product_id, v_item.variant_id, 'void', v_item.quantity, v_new_stock,
         p_transaction_id, p_reason, auth.uid());
    end if;
  end loop;

  update public.transactions
     set status = 'voided', void_reason = p_reason, voided_at = now(), voided_by = auth.uid()
   where id = p_transaction_id;
end $$;

revoke all on function public.void_transaction(uuid, text) from public, anon;
grant execute on function public.void_transaction(uuid, text) to authenticated;

-- 5.4 Tutup shift: hitung kas yang seharusnya & selisih
create or replace function public.close_shift(p_shift_id uuid, p_counted_cash numeric, p_note text default null)
returns public.shifts language plpgsql security definer set search_path = public as $$
declare
  v_shift public.shifts%rowtype;
  v_cash_in numeric;
  v_cash_change numeric;
  v_expected numeric;
begin
  select * into v_shift from public.shifts
   where id = p_shift_id and store_id = public.auth_store_id() for update;
  if not found then
    raise exception 'Shift tidak ditemukan' using errcode = 'P0002';
  end if;
  if v_shift.status = 'closed' then
    raise exception 'Shift sudah ditutup' using errcode = '22023';
  end if;
  if public.auth_role() = 'cashier' and v_shift.cashier_id <> auth.uid() then
    raise exception 'Kasir hanya dapat menutup shift miliknya sendiri' using errcode = '42501';
  end if;
  if p_counted_cash < 0 then
    raise exception 'Jumlah kas tidak valid' using errcode = '22023';
  end if;

  -- Kas masuk = pembayaran tunai pada transaksi 'completed' di shift ini, dikurangi kembalian
  select coalesce(sum(p.amount), 0) into v_cash_in
    from public.transaction_payments p
    join public.transactions t on t.id = p.transaction_id
   where t.shift_id = p_shift_id and t.status = 'completed' and p.method = 'cash';

  select coalesce(sum(t.change_amount), 0) into v_cash_change
    from public.transactions t
   where t.shift_id = p_shift_id and t.status = 'completed';

  v_expected := v_shift.opening_cash + v_cash_in - v_cash_change;

  update public.shifts
     set status = 'closed', closed_at = now(), closing_cash = p_counted_cash,
         expected_cash = v_expected, cash_difference = p_counted_cash - v_expected,
         note = coalesce(p_note, note)
   where id = p_shift_id
   returning * into v_shift;

  return v_shift;
end $$;

revoke all on function public.close_shift(uuid, numeric, text) from public, anon;
grant execute on function public.close_shift(uuid, numeric, text) to authenticated;

-- 5.5 Finalisasi Stok Opname: stok sistem disesuaikan dengan hasil hitung
create or replace function public.finalize_stock_opname(p_opname_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_op public.stock_opnames%rowtype;
  v_item record;
begin
  if not public.is_manager_up() then
    raise exception 'Hanya Manager/Owner yang dapat memfinalisasi stok opname' using errcode = '42501';
  end if;
  select * into v_op from public.stock_opnames
   where id = p_opname_id and store_id = public.auth_store_id() for update;
  if not found then raise exception 'Opname tidak ditemukan' using errcode = 'P0002'; end if;
  if v_op.status = 'finalized' then raise exception 'Opname sudah difinalisasi' using errcode = '22023'; end if;

  for v_item in select * from public.stock_opname_items where opname_id = p_opname_id loop
    if v_item.variant_id is not null then
      update public.product_variants set stock = v_item.counted_stock where id = v_item.variant_id;
    else
      update public.products set stock = v_item.counted_stock where id = v_item.product_id;
    end if;
    if v_item.difference <> 0 then
      insert into public.stock_movements
        (store_id, product_id, variant_id, type, quantity_change, stock_after, reference_id, note, created_by)
      values
        (v_op.store_id, v_item.product_id, v_item.variant_id, 'opname', v_item.difference,
         v_item.counted_stock, p_opname_id, v_op.note, auth.uid());
    end if;
  end loop;

  update public.stock_opnames set status = 'finalized', finalized_at = now() where id = p_opname_id;
end $$;

revoke all on function public.finalize_stock_opname(uuid) from public, anon;
grant execute on function public.finalize_stock_opname(uuid) to authenticated;

-- -----------------------------------------------------------------------------
-- 6. ROW LEVEL SECURITY
-- Prinsip: semua baris dibatasi store_id = auth_store_id(); hak tulis dibatasi per role.
-- -----------------------------------------------------------------------------
alter table public.stores                enable row level security;
alter table public.profiles              enable row level security;
alter table public.categories            enable row level security;
alter table public.products              enable row level security;
alter table public.product_variants      enable row level security;
alter table public.product_barcodes      enable row level security;
alter table public.shifts                enable row level security;
alter table public.transactions          enable row level security;
alter table public.transaction_items     enable row level security;
alter table public.transaction_payments  enable row level security;
alter table public.held_orders           enable row level security;
alter table public.stock_movements       enable row level security;
alter table public.stock_opnames         enable row level security;
alter table public.stock_opname_items    enable row level security;

-- Bersihkan policy lama (hanya tabel milik KilatPOS) agar migrasi bisa diulang
do $$
declare r record;
begin
  for r in select schemaname, tablename, policyname from pg_policies
            where schemaname = 'public'
              and tablename in ('stores','profiles','categories','products','product_variants','product_barcodes',
                                'shifts','transactions','transaction_items','transaction_payments','held_orders',
                                'stock_movements','stock_opnames','stock_opname_items') loop
    execute format('drop policy if exists %I on %I.%I', r.policyname, r.schemaname, r.tablename);
  end loop;
end $$;

-- ---- stores
create policy stores_select on public.stores for select to authenticated
  using (id = public.auth_store_id());
create policy stores_update on public.stores for update to authenticated
  using (id = public.auth_store_id() and public.is_manager_up())
  with check (id = public.auth_store_id());
-- INSERT lewat create_store_with_owner(); DELETE tidak diizinkan dari klien.

-- ---- profiles
create policy profiles_select on public.profiles for select to authenticated
  using (store_id = public.auth_store_id() or id = auth.uid());
create policy profiles_update_self on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
create policy profiles_update_owner on public.profiles for update to authenticated
  using (store_id = public.auth_store_id() and public.is_owner())
  with check (store_id = public.auth_store_id());
create policy profiles_delete_owner on public.profiles for delete to authenticated
  using (store_id = public.auth_store_id() and public.is_owner() and id <> auth.uid());

-- ---- Master data: semua staf toko boleh baca; Manager/Owner boleh tulis
do $$
declare t text;
begin
  foreach t in array array['categories','products','product_variants','product_barcodes'] loop
    execute format($f$create policy %1$s_select on public.%1$s for select to authenticated
                      using (store_id = public.auth_store_id())$f$, t);
    execute format($f$create policy %1$s_insert on public.%1$s for insert to authenticated
                      with check (store_id = public.auth_store_id() and public.is_manager_up())$f$, t);
    execute format($f$create policy %1$s_update on public.%1$s for update to authenticated
                      using (store_id = public.auth_store_id() and public.is_manager_up())
                      with check (store_id = public.auth_store_id())$f$, t);
    execute format($f$create policy %1$s_delete on public.%1$s for delete to authenticated
                      using (store_id = public.auth_store_id() and public.is_manager_up())$f$, t);
  end loop;
end $$;

-- ---- shifts
create policy shifts_select on public.shifts for select to authenticated
  using (store_id = public.auth_store_id()
         and (cashier_id = auth.uid() or public.is_manager_up()));
create policy shifts_insert on public.shifts for insert to authenticated
  with check (store_id = public.auth_store_id()
              and cashier_id = auth.uid()
              and status = 'open');
-- Penutupan shift hanya via close_shift() (SECURITY DEFINER); tidak ada policy UPDATE langsung.

-- ---- transactions (immutable dari klien; pembatalan via void_transaction())
create policy tx_select on public.transactions for select to authenticated
  using (store_id = public.auth_store_id()
         and (cashier_id = auth.uid() or public.is_manager_up()));
create policy tx_insert on public.transactions for insert to authenticated
  with check (store_id = public.auth_store_id()
              and status = 'completed'
              and (cashier_id = auth.uid() or public.is_manager_up()));

-- ---- transaction_items & payments: ikut aturan transaksi induknya
create policy tx_items_select on public.transaction_items for select to authenticated
  using (store_id = public.auth_store_id()
         and exists (select 1 from public.transactions t where t.id = transaction_id));
create policy tx_items_insert on public.transaction_items for insert to authenticated
  with check (store_id = public.auth_store_id()
              and exists (select 1 from public.transactions t
                           where t.id = transaction_items.transaction_id
                             and t.store_id = transaction_items.store_id));

create policy tx_pay_select on public.transaction_payments for select to authenticated
  using (store_id = public.auth_store_id()
         and exists (select 1 from public.transactions t where t.id = transaction_id));
create policy tx_pay_insert on public.transaction_payments for insert to authenticated
  with check (store_id = public.auth_store_id()
              and exists (select 1 from public.transactions t
                           where t.id = transaction_payments.transaction_id
                             and t.store_id = transaction_payments.store_id));

-- ---- held_orders: kasir mengelola pesanan tahannya; Manager/Owner melihat semua
create policy held_select on public.held_orders for select to authenticated
  using (store_id = public.auth_store_id());
create policy held_insert on public.held_orders for insert to authenticated
  with check (store_id = public.auth_store_id() and cashier_id = auth.uid());
create policy held_update on public.held_orders for update to authenticated
  using (store_id = public.auth_store_id() and (cashier_id = auth.uid() or public.is_manager_up()))
  with check (store_id = public.auth_store_id());
create policy held_delete on public.held_orders for delete to authenticated
  using (store_id = public.auth_store_id());

-- ---- stock_movements: baca Manager/Owner; tulis hanya via trigger/RPC (SECURITY DEFINER)
create policy stock_mv_select on public.stock_movements for select to authenticated
  using (store_id = public.auth_store_id() and public.is_manager_up());
create policy stock_mv_insert on public.stock_movements for insert to authenticated
  with check (store_id = public.auth_store_id() and public.is_manager_up());

-- ---- stok opname: Manager/Owner
create policy opname_select on public.stock_opnames for select to authenticated
  using (store_id = public.auth_store_id() and public.is_manager_up());
create policy opname_insert on public.stock_opnames for insert to authenticated
  with check (store_id = public.auth_store_id() and public.is_manager_up());
create policy opname_update on public.stock_opnames for update to authenticated
  using (store_id = public.auth_store_id() and public.is_manager_up() and status = 'draft')
  with check (store_id = public.auth_store_id());
create policy opname_delete on public.stock_opnames for delete to authenticated
  using (store_id = public.auth_store_id() and public.is_manager_up() and status = 'draft');

create policy opname_items_select on public.stock_opname_items for select to authenticated
  using (store_id = public.auth_store_id() and public.is_manager_up());
create policy opname_items_write on public.stock_opname_items for all to authenticated
  using (store_id = public.auth_store_id() and public.is_manager_up()
         and exists (select 1 from public.stock_opnames o where o.id = stock_opname_items.opname_id and o.status = 'draft'))
  with check (store_id = public.auth_store_id() and public.is_manager_up());

-- -----------------------------------------------------------------------------
-- 7. VIEW LAPORAN (security_invoker => RLS pengguna tetap berlaku)
-- Zona waktu laporan: Asia/Jakarta
-- -----------------------------------------------------------------------------
create or replace view public.v_daily_sales with (security_invoker = true) as
select
  t.store_id,
  (t.client_created_at at time zone 'Asia/Jakarta')::date as sale_date,
  count(*)                                   as transaction_count,
  sum(t.grand_total)                         as revenue,          -- omzet
  sum(t.total_cost)                          as cogs,             -- HPP
  sum(t.grand_total - t.total_cost)          as gross_profit,     -- laba kotor
  sum(t.discount_total)                      as discount_total
from public.transactions t
where t.status = 'completed'
group by t.store_id, (t.client_created_at at time zone 'Asia/Jakarta')::date;

create or replace view public.v_payment_summary with (security_invoker = true) as
select
  p.store_id,
  (t.client_created_at at time zone 'Asia/Jakarta')::date as sale_date,
  p.method,
  count(*)      as payment_count,
  sum(p.amount) as total_amount
from public.transaction_payments p
join public.transactions t on t.id = p.transaction_id
where t.status = 'completed'
group by p.store_id, (t.client_created_at at time zone 'Asia/Jakarta')::date, p.method;

create or replace view public.v_best_sellers with (security_invoker = true) as
select
  i.store_id,
  i.product_id,
  i.product_name,
  sum(i.quantity)    as qty_sold,
  sum(i.line_total)  as revenue,
  sum(i.line_total - i.unit_cost * i.quantity) as gross_profit
from public.transaction_items i
join public.transactions t on t.id = i.transaction_id
where t.status = 'completed'
group by i.store_id, i.product_id, i.product_name;

create or replace view public.v_low_stock with (security_invoker = true) as
select p.store_id, p.id as product_id, p.sku, p.name, p.stock, p.min_stock
from public.products p
where p.is_active and p.track_stock and not p.has_variants and p.stock <= p.min_stock
union all
select v.store_id, p.id, coalesce(v.sku, p.sku), p.name || ' - ' || v.name, v.stock, p.min_stock
from public.product_variants v
join public.products p on p.id = v.product_id
where p.is_active and v.is_active and p.track_stock and p.has_variants and v.stock <= p.min_stock;

grant select on public.v_daily_sales, public.v_payment_summary, public.v_best_sellers, public.v_low_stock to authenticated;

-- -----------------------------------------------------------------------------
-- 8. STORAGE: bucket logo toko (path: <store_id>/<file>)
-- -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('store-assets', 'store-assets', true)
on conflict (id) do nothing;

drop policy if exists store_assets_read on storage.objects;
create policy store_assets_read on storage.objects for select
  using (bucket_id = 'store-assets');

drop policy if exists store_assets_write on storage.objects;
create policy store_assets_write on storage.objects for insert to authenticated
  with check (bucket_id = 'store-assets'
              and (storage.foldername(name))[1] = public.auth_store_id()::text
              and public.is_manager_up());

drop policy if exists store_assets_update on storage.objects;
create policy store_assets_update on storage.objects for update to authenticated
  using (bucket_id = 'store-assets'
         and (storage.foldername(name))[1] = public.auth_store_id()::text
         and public.is_manager_up());

drop policy if exists store_assets_delete on storage.objects;
create policy store_assets_delete on storage.objects for delete to authenticated
  using (bucket_id = 'store-assets'
         and (storage.foldername(name))[1] = public.auth_store_id()::text
         and public.is_manager_up());

-- -----------------------------------------------------------------------------
-- 9. REALTIME (produk & transaksi agar stok antar-kasir selalu segar)
-- -----------------------------------------------------------------------------
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin alter publication supabase_realtime add table public.products;
    exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.product_variants;
    exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.transactions;
    exception when duplicate_object then null; end;
    begin alter publication supabase_realtime add table public.held_orders;
    exception when duplicate_object then null; end;
  end if;
end $$;
