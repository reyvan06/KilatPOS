-- KilatPOS - Migration 0004: QRIS statis toko (untuk QRIS dinamis di layar kasir).
-- Jalankan SETELAH 0003. Aman diulang. Hanya Manager/Owner yang bisa mengubah (policy stores_update).
alter table public.stores add column if not exists qris_static text;
