import type { EntityTable } from 'dexie'
import type { RealtimeChannel, RealtimePostgresChangesPayload } from '@supabase/supabase-js'
import {
  db,
  getPendingStockDeductions,
  pruneSyncedOutbox,
  retryFailedOutbox,
  type OfflineShift,
  type OfflineShiftCloseData,
  type OfflineShiftOpenData,
  type OfflineTransaction,
  type SyncStatus,
} from '@/lib/db'
import { supabase } from '@/lib/supabase'
import type {
  CategoryRow,
  Json,
  ProductBarcodeRow,
  ProductRow,
  ProductVariantRow,
  StoreRow,
} from '@/types/database'

// -----------------------------------------------------------------------------
// Konfigurasi
// -----------------------------------------------------------------------------
const MAX_RETRY = 5 // setelah 5x gagal permanen => status 'failed' (perlu tindakan manual)
const PUSH_INTERVAL_MS = 30_000 // kirim antrean tiap 30 detik (selain event 'online')
const PULL_INTERVAL_MS = 5 * 60_000 // tarik ulang snapshot master data tiap 5 menit
const PAGE_SIZE = 1000

export interface SyncState {
  isSyncing: boolean
  lastSyncAt: string | null
  lastPullAt: string | null
  lastError: string | null
  /** true bila sesi login Supabase tidak ada/kedaluwarsa dan perlu login ulang saat online. */
  needsReauth: boolean
}

interface SyncContext {
  storeId: string
  userId: string
}

type PushResult = 'ok' | 'permanent' | 'transient'
type FailurePatch = Pick<OfflineTransaction, 'sync_status' | 'retry_count' | 'next_retry_at' | 'last_error'>

interface ErrorLike {
  message: string
  code?: string | null
}

/**
 * Transient = bukan salah data, hanya jaringan/auth/server sedang bermasalah => jangan hitung sebagai retry,
 * hentikan siklus dan coba lagi nanti.
 */
function isTransient(error: ErrorLike): boolean {
  const code = error.code ?? ''
  if (!code) return true // fetch gagal / offline (postgrest-js tidak memberi kode)
  if (code === 'PGRST301' || code === 'PGRST303') return true // JWT bermasalah / kedaluwarsa
  if (/^(08|53|57)/.test(code)) return true // koneksi, resource habis, operator intervention
  return false
}

function backoffMs(retryCount: number): number {
  return Math.min(10_000 * 2 ** retryCount, 10 * 60_000) // 20s, 40s, 80s, ... maks 10 menit
}

function failurePatch(row: { retry_count: number }, message: string): FailurePatch {
  const retry = row.retry_count + 1
  const status: SyncStatus = retry >= MAX_RETRY ? 'failed' : 'pending'
  return { sync_status: status, retry_count: retry, next_retry_at: Date.now() + backoffMs(retry), last_error: message }
}

async function fetchAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await fetchPage(from, from + PAGE_SIZE - 1)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if (!data || data.length < PAGE_SIZE) break
  }
  return out
}

/** Terapkan pengurangan stok transaksi yang belum tersinkron ke baris dari server. */
function withPendingStock<T extends { id: string; stock: number; track_stock?: boolean }>(
  rows: T[],
  prefix: 'p' | 'v',
  pending: Map<string, number>,
): T[] {
  if (pending.size === 0) return rows
  return rows.map((r) => {
    const qty = pending.get(`${prefix}:${r.id}`)
    return qty && r.track_stock !== false ? { ...r, stock: r.stock - qty } : r
  })
}

// -----------------------------------------------------------------------------
// Engine
// -----------------------------------------------------------------------------
class SyncEngine {
  private ctx: SyncContext | null = null
  private state: SyncState = { isSyncing: false, lastSyncAt: null, lastPullAt: null, lastError: null, needsReauth: false }
  private listeners = new Set<() => void>()
  private inFlight: Promise<void> | null = null
  private pushTimer: ReturnType<typeof setInterval> | null = null
  private channel: RealtimeChannel | null = null
  private lastPullMs = 0
  private forcePull = false

  // --- store (useSyncExternalStore) -----------------------------------------
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): SyncState => this.state

  private setState(patch: Partial<SyncState>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((l) => l())
  }

  // --- lifecycle --------------------------------------------------------------
  /** Dipanggil AuthProvider ketika user + toko sudah diketahui. Aman dipanggil berulang. */
  start(ctx: SyncContext): void {
    if (this.ctx && this.ctx.storeId === ctx.storeId && this.ctx.userId === ctx.userId) return
    this.stop()
    this.ctx = ctx
    this.lastPullMs = 0

    window.addEventListener('online', this.onOnline)
    document.addEventListener('visibilitychange', this.onVisible)
    this.pushTimer = setInterval(() => void this.syncNow(), PUSH_INTERVAL_MS)

    this.subscribeRealtime(ctx)
    void pruneSyncedOutbox().catch(() => undefined)
    void this.syncNow({ forcePull: true })
  }

  stop(): void {
    window.removeEventListener('online', this.onOnline)
    document.removeEventListener('visibilitychange', this.onVisible)
    if (this.pushTimer) clearInterval(this.pushTimer)
    this.pushTimer = null
    if (this.channel) {
      void supabase.removeChannel(this.channel)
      this.channel = null
    }
    this.ctx = null
    this.inFlight = null
    this.setState({ isSyncing: false, lastError: null, needsReauth: false })
  }

  private onOnline = () => {
    // Beri jeda singkat agar koneksi benar-benar stabil sebelum mengirim.
    setTimeout(() => void this.syncNow({ forcePull: true }), 1_500)
  }

  private onVisible = () => {
    if (document.visibilityState === 'visible') void this.syncNow()
  }

  // --- API publik ---------------------------------------------------------------
  /** Jalankan push lalu (bila perlu) pull. Panggilan bersamaan digabung menjadi satu proses. */
  async syncNow(opts: { forcePull?: boolean } = {}): Promise<void> {
    if (!this.ctx) return
    if (opts.forcePull) this.forcePull = true
    if (this.inFlight) return this.inFlight
    if (typeof navigator !== 'undefined' && !navigator.onLine) return

    const ctx = this.ctx
    this.inFlight = this.run(ctx).finally(() => {
      this.inFlight = null
    })
    return this.inFlight
  }

  /** Reset antrean 'failed' menjadi 'pending' lalu sinkronkan. */
  async retryFailed(): Promise<void> {
    if (!this.ctx) return
    await retryFailedOutbox(this.ctx.storeId)
    await this.syncNow()
  }

  // --- proses utama ---------------------------------------------------------------
  private async run(ctx: SyncContext): Promise<void> {
    this.setState({ isSyncing: true })
    try {
      const { data, error } = await supabase.auth.getSession()
      if (error || !data.session) {
        this.setState({ needsReauth: true, lastError: 'Sesi login berakhir. Login ulang saat online untuk sinkronisasi.' })
        return
      }
      this.setState({ needsReauth: false })

      const push = await this.pushAll(ctx)

      const pullDue = this.forcePull || push.synced > 0 || Date.now() - this.lastPullMs > PULL_INTERVAL_MS
      let pullError: string | null = null
      if (pullDue && push.error !== 'network') {
        this.forcePull = false
        try {
          await this.pullAll(ctx)
        } catch (e) {
          pullError = e instanceof Error ? e.message : 'Gagal menarik data'
        }
      }

      if (this.ctx !== ctx) return // sudah logout / ganti toko saat proses berjalan
      const error_ = pullError ?? (push.error && push.error !== 'network' ? push.error : null)
      this.setState({
        lastSyncAt: error_ ? this.state.lastSyncAt : new Date().toISOString(),
        lastError: push.error === 'network' ? 'Koneksi ke server bermasalah. Akan dicoba lagi.' : error_,
      })
    } catch (e) {
      this.setState({ lastError: e instanceof Error ? e.message : 'Sinkronisasi gagal' })
    } finally {
      if (this.ctx === ctx) this.setState({ isSyncing: false })
    }
  }

  // ===========================================================================
  // PUSH (Lokal -> Server), per shift: buka -> transaksi (FIFO) -> tutup
  // ===========================================================================
  private async pushAll(ctx: SyncContext): Promise<{ synced: number; error: string | null }> {
    let synced = 0
    const due = (r: { next_retry_at: number; store_id: string }) => r.store_id === ctx.storeId && r.next_retry_at <= Date.now()

    let firstError: string | null = null

    const sendTx = async (row: OfflineTransaction): Promise<PushResult | 'waiting'> => {
      // Jangan kirim (dan jangan habiskan retry) sebelum shift-nya ada di server.
      if (row.shift_id && (await this.hasUnsyncedOpen(row.shift_id))) return 'waiting'
      const res = await this.pushTransaction(row)
      if (res === 'ok') synced++
      if (res === 'permanent') firstError ??= `Transaksi ${row.invoice_no} gagal disinkronkan`
      return res
    }
    const pendingTxs = () => db.offline_transactions.where('sync_status').equals('pending').filter(due).sortBy('seq')

    // Operasi shift diproses sesuai urutan kejadian: tutup shift A harus sampai sebelum buka shift B.
    const ops = await db.offline_shifts.where('sync_status').equals('pending').filter(due).sortBy('seq')
    for (const row of ops) {
      if (row.action === 'open') {
        const earlierClose = await db.offline_shifts
          .where('cashier_id')
          .equals(row.cashier_id)
          .filter((s) => s.action === 'close' && s.seq < row.seq && s.sync_status !== 'synced')
          .count()
        if (earlierClose > 0) continue
        const res = await this.pushShiftOpen(row)
        if (res === 'transient') return { synced, error: 'network' }
        if (res === 'ok') synced++
        else firstError ??= 'Pembukaan shift gagal disinkronkan'
        continue
      }

      // Tutup shift: kirim dulu semua transaksinya (kas diharapkan dihitung server).
      for (const tx of (await pendingTxs()).filter((t) => t.shift_id === row.shift_id)) {
        if ((await sendTx(tx)) === 'transient') return { synced, error: 'network' }
      }
      const unsyncedTx = await db.offline_transactions.where('shift_id').equals(row.shift_id).filter((t) => t.sync_status !== 'synced').count()
      if (unsyncedTx > 0 || (await this.hasUnsyncedOpen(row.shift_id))) {
        await db.offline_shifts.update(row.seq, { last_error: 'Menunggu transaksi shift ini selesai tersinkron' })
        continue
      }
      const res = await this.pushShiftClose(row)
      if (res === 'transient') return { synced, error: 'network' }
      if (res === 'ok') synced++
      else firstError ??= 'Penutupan shift gagal disinkronkan'
    }

    // Sisa transaksi, FIFO. Kegagalan permanen satu transaksi tidak memblokir yang lain.
    for (const row of await pendingTxs()) {
      if ((await sendTx(row)) === 'transient') return { synced, error: 'network' }
    }

    return { synced, error: firstError }
  }

  private async hasUnsyncedOpen(shiftId: string): Promise<boolean> {
    const n = await db.offline_shifts
      .where('shift_id')
      .equals(shiftId)
      .filter((s) => s.action === 'open' && s.sync_status !== 'synced')
      .count()
    return n > 0
  }

  private async pushTransaction(row: OfflineTransaction): Promise<PushResult> {
    const { error } = await supabase.rpc('sync_offline_transaction', { p_payload: row.payload as unknown as Json })
    if (error) return this.handleFailure('offline_transactions', row, error)
    // 'inserted' maupun 'duplicate' (sudah pernah masuk, mis. respons sebelumnya hilang) => selesai
    await db.offline_transactions.update(row.seq, {
      sync_status: 'synced',
      synced_at: new Date().toISOString(),
      last_error: null,
    })
    return 'ok'
  }

  private async pushShiftOpen(row: OfflineShift): Promise<PushResult> {
    const d = row.data as OfflineShiftOpenData
    const { error } = await supabase.rpc('sync_offline_shift_open', {
      p_shift_id: row.shift_id,
      p_opening_cash: d.opening_cash,
      p_opened_at: d.opened_at,
    })
    if (error) return this.handleFailure('offline_shifts', row, error)
    await db.offline_shifts.update(row.seq, { sync_status: 'synced', synced_at: new Date().toISOString(), last_error: null })
    return 'ok'
  }

  private async pushShiftClose(row: OfflineShift): Promise<PushResult> {
    const d = row.data as OfflineShiftCloseData
    const { error } = await supabase.rpc('sync_offline_shift_close', {
      p_shift_id: row.shift_id,
      p_counted_cash: d.counted_cash,
      p_note: d.note ?? undefined,
      p_closed_at: d.closed_at,
    })
    if (error) return this.handleFailure('offline_shifts', row, error)
    await db.offline_shifts.update(row.seq, { sync_status: 'synced', synced_at: new Date().toISOString(), last_error: null })
    return 'ok'
  }

  private async handleFailure(
    table: 'offline_transactions' | 'offline_shifts',
    row: OfflineTransaction | OfflineShift,
    error: ErrorLike,
  ): Promise<PushResult> {
    if (isTransient(error)) {
      if (error.code === 'PGRST301' || error.code === 'PGRST303') {
        this.setState({ needsReauth: true })
      }
      return 'transient'
    }
    const message = error.code === '23505' ? `Duplikat data (${error.message})` : error.message
    await db[table].update(row.seq, failurePatch(row, message))
    return 'permanent'
  }

  // ===========================================================================
  // PULL (Server -> Lokal): snapshot penuh per toko + rekonsiliasi penghapusan
  // ===========================================================================
  private async pullAll(ctx: SyncContext): Promise<void> {
    const { storeId } = ctx

    const [storeRes, categories, products, variants, barcodes] = await Promise.all([
      supabase.from('stores').select('*').eq('id', storeId).maybeSingle(),
      fetchAllPages<CategoryRow>((a, b) => supabase.from('categories').select('*').eq('store_id', storeId).order('id').range(a, b)),
      fetchAllPages<ProductRow>((a, b) => supabase.from('products').select('*').eq('store_id', storeId).order('id').range(a, b)),
      fetchAllPages<ProductVariantRow>((a, b) => supabase.from('product_variants').select('*').eq('store_id', storeId).order('id').range(a, b)),
      fetchAllPages<ProductBarcodeRow>((a, b) => supabase.from('product_barcodes').select('*').eq('store_id', storeId).order('id').range(a, b)),
    ])
    if (storeRes.error) throw new Error(storeRes.error.message)

    // Hitung antrean tepat sebelum menulis agar transaksi baru ikut terhitung.
    const pending = await getPendingStockDeductions(storeId)
    const productRows = withPendingStock(products, 'p', pending)
    const variantRows = withPendingStock(variants, 'v', pending)

    await db.transaction(
      'rw',
      [db.products, db.product_variants, db.product_barcodes, db.categories, db.store_settings, db.sync_meta],
      async () => {
        if (storeRes.data) await db.store_settings.put(storeRes.data)
        await this.replaceStoreRows(db.categories, storeId, categories)
        await this.replaceStoreRows(db.products, storeId, productRows)
        await this.replaceStoreRows(db.product_variants, storeId, variantRows)
        await this.replaceStoreRows(db.product_barcodes, storeId, barcodes)
        await db.sync_meta.put({ key: `last_pull:${storeId}`, value: new Date().toISOString() })
      },
    )

    this.lastPullMs = Date.now()
    if (this.ctx === ctx) this.setState({ lastPullAt: new Date().toISOString() })
  }

  /** bulkPut baris server, lalu hapus baris lokal toko ini yang sudah tidak ada di server. */
  private async replaceStoreRows<T extends { id: string; store_id: string }>(
    table: EntityTable<T, 'id'>,
    storeId: string,
    rows: T[],
  ): Promise<void> {
    await table.bulkPut(rows as never)
    const keep = new Set(rows.map((r) => r.id))
    const localIds = (await table.where('store_id' as never).equals(storeId).primaryKeys()) as string[]
    const stale = localIds.filter((id) => !keep.has(id))
    if (stale.length) await table.bulkDelete(stale as never)
  }

  // ===========================================================================
  // REALTIME: perubahan dari perangkat lain (Owner mengubah harga/produk/pengaturan)
  // ===========================================================================
  private subscribeRealtime(ctx: SyncContext): void {
    const filter = `store_id=eq.${ctx.storeId}`
    const channel = supabase
      .channel(`kilatpos-${ctx.storeId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'products', filter }, (p) => void this.onProduct(ctx, p as RealtimePostgresChangesPayload<ProductRow>))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'product_variants', filter }, (p) => void this.onVariant(ctx, p as RealtimePostgresChangesPayload<ProductVariantRow>))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'product_barcodes', filter }, (p) => void this.onSimple(db.product_barcodes, p))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'categories', filter }, (p) => void this.onSimple(db.categories, p))
      .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'stores', filter: `id=eq.${ctx.storeId}` }, (p) => {
        void db.store_settings.put(p.new as StoreRow)
      })
      .subscribe()
    this.channel = channel
  }

  private async onProduct(ctx: SyncContext, p: RealtimePostgresChangesPayload<ProductRow>): Promise<void> {
    if (this.ctx !== ctx) return
    if (p.eventType === 'DELETE') {
      const id = (p.old as Partial<ProductRow>).id
      if (id) await db.products.delete(id)
      return
    }
    const pending = await getPendingStockDeductions(ctx.storeId)
    await db.products.put(withPendingStock([p.new], 'p', pending)[0] ?? p.new)
  }

  private async onVariant(ctx: SyncContext, p: RealtimePostgresChangesPayload<ProductVariantRow>): Promise<void> {
    if (this.ctx !== ctx) return
    if (p.eventType === 'DELETE') {
      const id = (p.old as Partial<ProductVariantRow>).id
      if (id) await db.product_variants.delete(id)
      return
    }
    const pending = await getPendingStockDeductions(ctx.storeId)
    await db.product_variants.put(withPendingStock([p.new], 'v', pending)[0] ?? p.new)
  }

  private async onSimple<T extends { id: string }>(
    table: EntityTable<T, 'id'>,
    p: RealtimePostgresChangesPayload<{ [key: string]: unknown }>,
  ): Promise<void> {
    if (p.eventType === 'DELETE') {
      const id = (p.old as { id?: string }).id
      if (id) await table.delete(id as never)
      return
    }
    await table.put(p.new as never)
  }
}

/** Singleton: dimulai/dihentikan oleh AuthProvider, dibaca UI lewat `useNetworkSync()`. */
export const syncEngine = new SyncEngine()
