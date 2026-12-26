import Dexie, { type EntityTable } from 'dexie'
import type { CartLine, Discount } from '@/lib/pos/pricing'
import type {
  CategoryRow,
  PaymentMethod,
  ProductBarcodeRow,
  ProductRow,
  ProductVariantRow,
  ProfileRow,
  StoreRow,
  TransactionInsert,
  TransactionItemInsert,
  TransactionPaymentInsert,
} from '@/types/database'

// -----------------------------------------------------------------------------
// Tipe entitas lokal
// -----------------------------------------------------------------------------

export type SyncStatus = 'pending' | 'synced' | 'failed'

/** Pengaturan toko yang di-cache lokal (kunci = id toko). */
export type StoreSettings = StoreRow

/** Isi satu transaksi yang dikirim ke RPC `sync_offline_transaction`. */
export interface OfflineTransactionPayload {
  transaction: TransactionInsert
  items: Array<Omit<TransactionItemInsert, 'transaction_id'> & { id: string }>
  payments: Array<Omit<TransactionPaymentInsert, 'transaction_id'> & { id: string }>
}

interface OutboxCommon {
  /** Nomor urut auto-increment: menjamin urutan FIFO yang stabil. */
  seq: number
  /** UUID idempotency key (dibuat di klien). */
  id: string
  store_id: string
  sync_status: SyncStatus
  retry_count: number
  last_error: string | null
  /** Epoch ms; antrean tidak dicoba lagi sebelum waktu ini (exponential backoff). */
  next_retry_at: number
  created_at: string
  synced_at: string | null
}

export interface OfflineTransaction extends OutboxCommon {
  shift_id: string | null
  invoice_no: string
  payload: OfflineTransactionPayload
}

export type OfflineShiftAction = 'open' | 'close'

export interface OfflineShiftOpenData {
  opening_cash: number
  opened_at: string
}
export interface OfflineShiftCloseData {
  counted_cash: number
  note: string | null
  closed_at: string
}

export interface OfflineShift extends OutboxCommon {
  /** `id` pada OutboxCommon = kunci antrean; `shift_id` = id shift di server. */
  shift_id: string
  cashier_id: string
  action: OfflineShiftAction
  data: OfflineShiftOpenData | OfflineShiftCloseData
}

export interface SyncMeta {
  key: string
  value: string
}

/** Cache sesi terakhir untuk mode offline. */
export interface AuthCache {
  key: 'last_session'
  user_id: string
  email: string | null
  profile: ProfileRow
  store: StoreRow
  cached_at: string
}

/** Pesanan ditahan (Hold Order) - disimpan di perangkat ini. */
export interface HeldOrder {
  id: string
  store_id: string
  cashier_id: string
  label: string
  lines: CartLine[]
  orderDiscount: Discount
  created_at: string
}

/** Shift yang sedang terbuka per kasir (tidak ikut terhapus saat antrean dipangkas). */
export interface ActiveShift {
  cashier_id: string
  store_id: string
  shift_id: string
  opening_cash: number
  opened_at: string
}

// -----------------------------------------------------------------------------
// Database
// -----------------------------------------------------------------------------

export class KilatDB extends Dexie {
  // Cache master data (Server -> Lokal)
  products!: EntityTable<ProductRow, 'id'>
  product_variants!: EntityTable<ProductVariantRow, 'id'>
  product_barcodes!: EntityTable<ProductBarcodeRow, 'id'>
  categories!: EntityTable<CategoryRow, 'id'>
  store_settings!: EntityTable<StoreSettings, 'id'>

  // Outbox (Lokal -> Server)
  offline_transactions!: EntityTable<OfflineTransaction, 'seq'>
  offline_shifts!: EntityTable<OfflineShift, 'seq'>

  held_orders!: EntityTable<HeldOrder, 'id'>
  active_shifts!: EntityTable<ActiveShift, 'cashier_id'>

  // Lain-lain
  sync_meta!: EntityTable<SyncMeta, 'key'>
  auth_cache!: EntityTable<AuthCache, 'key'>

  constructor() {
    super('kilatpos')
    this.version(1).stores({
      products: 'id, store_id, category_id, sku, name, is_active',
      product_variants: 'id, store_id, product_id',
      // `barcode` diindeks untuk pencarian instan saat scan (Tahap 3)
      product_barcodes: 'id, store_id, barcode, product_id, variant_id',
      categories: 'id, store_id',
      store_settings: 'id',
      offline_transactions: '++seq, &id, store_id, sync_status, shift_id, invoice_no, created_at',
      offline_shifts: '++seq, &id, store_id, sync_status, shift_id, cashier_id, action, created_at',
      sync_meta: 'key',
      auth_cache: 'key',
    })
    this.version(2).stores({
      held_orders: 'id, store_id, created_at',
      active_shifts: 'cashier_id',
    })
  }
}

export const db = new KilatDB()

// -----------------------------------------------------------------------------
// Util
// -----------------------------------------------------------------------------

/** UUID v4. Memakai crypto.randomUUID bila tersedia (HTTPS/localhost), fallback untuk konteks lain. */
export function uuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x40
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80
  const h = Array.from(bytes, (b) => b.toString(16).padStart(2, '0'))
  return `${h.slice(0, 4).join('')}-${h.slice(4, 6).join('')}-${h.slice(6, 8).join('')}-${h.slice(8, 10).join('')}-${h.slice(10).join('')}`
}

const nowIso = () => new Date().toISOString()

const newOutboxFields = (storeId: string, id: string) => ({
  id,
  store_id: storeId,
  sync_status: 'pending' as SyncStatus,
  retry_count: 0,
  last_error: null,
  next_retry_at: 0,
  created_at: nowIso(),
  synced_at: null,
})

// -----------------------------------------------------------------------------
// Antrean transaksi
// -----------------------------------------------------------------------------

/**
 * Simpan transaksi ke outbox (selalu, baik online maupun offline) dan kurangi stok cache lokal
 * agar tampilan stok kasir langsung akurat. Sync engine yang mengirimnya ke Supabase.
 * ID transaksi = idempotency key; bila payload.transaction.id kosong akan dibuat otomatis.
 */
export async function enqueueTransaction(payload: OfflineTransactionPayload): Promise<OfflineTransaction> {
  const id = payload.transaction.id || uuid()
  const tx: OfflineTransactionPayload = {
    transaction: { ...payload.transaction, id },
    items: payload.items.map((i) => ({ ...i, id: i.id || uuid() })),
    payments: payload.payments.map((p) => ({ ...p, id: p.id || uuid() })),
  }
  const row: Omit<OfflineTransaction, 'seq'> = {
    ...newOutboxFields(tx.transaction.store_id, id),
    shift_id: tx.transaction.shift_id ?? null,
    invoice_no: tx.transaction.invoice_no,
    payload: tx,
  }

  const seq = await db.transaction('rw', db.offline_transactions, db.products, db.product_variants, async () => {
    const newSeq = await db.offline_transactions.add(row as OfflineTransaction)
    for (const item of tx.items) {
      if (!item.product_id) continue
      const product = await db.products.get(item.product_id)
      if (!product?.track_stock) continue
      if (item.variant_id) {
        await db.product_variants.where('id').equals(item.variant_id).modify((v) => {
          v.stock -= item.quantity
        })
      } else {
        await db.products.where('id').equals(item.product_id).modify((p) => {
          p.stock -= item.quantity
        })
      }
    }
    return newSeq
  })

  return { ...row, seq } as OfflineTransaction
}

export interface BuildTransactionInput {
  storeId: string
  cashierId: string
  shiftId: string | null
  invoiceNo: string
  items: Array<{
    product_id: string | null
    variant_id?: string | null
    product_name: string
    variant_name?: string | null
    sku?: string | null
    quantity: number
    unit_price: number
    unit_cost?: number
    discount_amount?: number
  }>
  payments: Array<{ method: PaymentMethod; amount: number; reference?: string | null }>
  discountTotal?: number
  taxTotal?: number
  note?: string | null
}

/** Helper: hitung total dari item & pembayaran lalu bentuk payload siap-antre. */
export function buildTransactionPayload(input: BuildTransactionInput): OfflineTransactionPayload {
  const id = uuid()
  const items = input.items.map((i) => {
    const discount = i.discount_amount ?? 0
    return {
      id: uuid(),
      store_id: input.storeId,
      product_id: i.product_id,
      variant_id: i.variant_id ?? null,
      product_name: i.product_name,
      variant_name: i.variant_name ?? null,
      sku: i.sku ?? null,
      quantity: i.quantity,
      unit_price: i.unit_price,
      unit_cost: i.unit_cost ?? 0,
      discount_amount: discount,
      line_total: i.quantity * i.unit_price - discount,
    }
  })
  const subtotal = items.reduce((s, i) => s + i.line_total, 0)
  const discountTotal = input.discountTotal ?? 0
  const taxTotal = input.taxTotal ?? 0
  const grandTotal = subtotal - discountTotal + taxTotal
  const amountPaid = input.payments.reduce((s, p) => s + p.amount, 0)
  const totalCost = items.reduce((s, i) => s + i.unit_cost * i.quantity, 0)

  return {
    transaction: {
      id,
      store_id: input.storeId,
      shift_id: input.shiftId,
      cashier_id: input.cashierId,
      invoice_no: input.invoiceNo,
      subtotal,
      discount_total: discountTotal,
      tax_total: taxTotal,
      grand_total: grandTotal,
      total_cost: totalCost,
      amount_paid: amountPaid,
      change_amount: Math.max(0, amountPaid - grandTotal),
      note: input.note ?? null,
      client_created_at: nowIso(),
    },
    items,
    payments: input.payments.map((p) => ({
      id: uuid(),
      store_id: input.storeId,
      method: p.method,
      amount: p.amount,
      reference: p.reference ?? null,
    })),
  }
}

// -----------------------------------------------------------------------------
// Antrean shift
// -----------------------------------------------------------------------------

/** Buka shift (modal awal laci). Mengembalikan id shift (UUID dari klien). */
export async function enqueueShiftOpen(params: {
  storeId: string
  cashierId: string
  openingCash: number
  shiftId?: string
}): Promise<string> {
  const shiftId = params.shiftId ?? uuid()
  const data: OfflineShiftOpenData = { opening_cash: params.openingCash, opened_at: nowIso() }
  await db.offline_shifts.add({
    ...newOutboxFields(params.storeId, uuid()),
    shift_id: shiftId,
    cashier_id: params.cashierId,
    action: 'open',
    data,
  } as OfflineShift)
  return shiftId
}

/** Tutup shift. Dikirim ke server hanya setelah semua transaksi shift itu tersinkron. */
export async function enqueueShiftClose(params: {
  storeId: string
  cashierId: string
  shiftId: string
  countedCash: number
  note?: string | null
}): Promise<void> {
  const data: OfflineShiftCloseData = {
    counted_cash: params.countedCash,
    note: params.note ?? null,
    closed_at: nowIso(),
  }
  await db.offline_shifts.add({
    ...newOutboxFields(params.storeId, uuid()),
    shift_id: params.shiftId,
    cashier_id: params.cashierId,
    action: 'close',
    data,
  } as OfflineShift)
}

/** Shift yang sedang terbuka untuk kasir ini menurut antrean lokal (null bila tidak ada). */
export async function getLocalOpenShift(cashierId: string): Promise<OfflineShift | null> {
  const rows = await db.offline_shifts.where('cashier_id').equals(cashierId).sortBy('seq')
  const closed = new Set(rows.filter((r) => r.action === 'close').map((r) => r.shift_id))
  const open = rows.filter((r) => r.action === 'open' && !closed.has(r.shift_id))
  return open.length ? (open[open.length - 1] ?? null) : null
}

// -----------------------------------------------------------------------------
// Statistik & pemeliharaan outbox
// -----------------------------------------------------------------------------

export interface OutboxCounts {
  pendingTransactions: number
  failedTransactions: number
  pendingShifts: number
  failedShifts: number
}

export async function getOutboxCounts(storeId?: string): Promise<OutboxCounts> {
  const inStore = <T extends { store_id: string }>(r: T) => !storeId || r.store_id === storeId
  const [pt, ft, ps, fs] = await Promise.all([
    db.offline_transactions.where('sync_status').equals('pending').filter(inStore).count(),
    db.offline_transactions.where('sync_status').equals('failed').filter(inStore).count(),
    db.offline_shifts.where('sync_status').equals('pending').filter(inStore).count(),
    db.offline_shifts.where('sync_status').equals('failed').filter(inStore).count(),
  ])
  return { pendingTransactions: pt, failedTransactions: ft, pendingShifts: ps, failedShifts: fs }
}

/** Total antrean yang belum tersinkron (pending + failed). Dipakai untuk peringatan saat logout. */
export async function countUnsynced(storeId?: string): Promise<number> {
  const c = await getOutboxCounts(storeId)
  return c.pendingTransactions + c.failedTransactions + c.pendingShifts + c.failedShifts
}

/**
 * Peta pengurangan stok dari transaksi yang BELUM sampai ke server.
 * Kunci: `p:<productId>` atau `v:<variantId>`. Dipakai agar data server (yang belum
 * memuat penjualan offline) tidak menimpa stok lokal dengan angka yang terlalu tinggi.
 */
export async function getPendingStockDeductions(storeId: string): Promise<Map<string, number>> {
  const map = new Map<string, number>()
  const rows = await db.offline_transactions
    .where('sync_status')
    .anyOf('pending', 'failed')
    .filter((r) => r.store_id === storeId)
    .toArray()
  for (const row of rows) {
    for (const item of row.payload.items) {
      if (!item.product_id) continue
      const key = item.variant_id ? `v:${item.variant_id}` : `p:${item.product_id}`
      map.set(key, (map.get(key) ?? 0) + item.quantity)
    }
  }
  return map
}

/** Coba ulang semua antrean berstatus 'failed' (reset retry_count). */
export async function retryFailedOutbox(storeId?: string): Promise<void> {
  const patch = { sync_status: 'pending' as SyncStatus, retry_count: 0, next_retry_at: 0, last_error: null }
  await db.transaction('rw', db.offline_transactions, db.offline_shifts, async () => {
    await db.offline_transactions.where('sync_status').equals('failed').filter((r) => !storeId || r.store_id === storeId).modify(patch)
    await db.offline_shifts.where('sync_status').equals('failed').filter((r) => !storeId || r.store_id === storeId).modify(patch)
  })
}

/** Hapus riwayat antrean yang sudah tersinkron lebih lama dari `days` hari. */
export async function pruneSyncedOutbox(days = 7): Promise<void> {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString()
  await db.offline_transactions.where('sync_status').equals('synced').filter((r) => (r.synced_at ?? '') < cutoff).delete()
  await db.offline_shifts.where('sync_status').equals('synced').filter((r) => (r.synced_at ?? '') < cutoff).delete()
}

// -----------------------------------------------------------------------------
// Cache sesi (offline login fallback) & pembersihan data tenant
// -----------------------------------------------------------------------------

export async function readAuthCache(): Promise<AuthCache | null> {
  try {
    return (await db.auth_cache.get('last_session')) ?? null
  } catch {
    return null
  }
}

export async function writeAuthCache(entry: Omit<AuthCache, 'key' | 'cached_at'>): Promise<void> {
  await db.auth_cache.put({ ...entry, key: 'last_session', cached_at: nowIso() })
}

export async function clearAuthCache(): Promise<void> {
  await db.auth_cache.clear()
}

/** Kosongkan cache master data (BUKAN outbox). Dipakai saat ganti akun/toko di perangkat yang sama. */
export async function clearTenantCache(): Promise<void> {
  await db.transaction(
    'rw',
    [db.products, db.product_variants, db.product_barcodes, db.categories, db.store_settings, db.sync_meta],
    async () => {
      await Promise.all([
        db.products.clear(),
        db.product_variants.clear(),
        db.product_barcodes.clear(),
        db.categories.clear(),
        db.store_settings.clear(),
        db.sync_meta.clear(),
      ])
    },
  )
}

/** Hapus SEMUA data lokal termasuk antrean (logout paksa). Transaksi yang belum tersinkron akan hilang. */
export async function clearAllLocalData(): Promise<void> {
  await clearTenantCache()
  await Promise.all([db.offline_transactions.clear(), db.offline_shifts.clear(), db.held_orders.clear(), db.active_shifts.clear(), clearAuthCache()])
}
