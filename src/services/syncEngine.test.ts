import { beforeEach, describe, expect, it, vi } from 'vitest'

// ---- Mock Supabase client ------------------------------------------------------------
const rpc = vi.fn()
const tableData: Record<string, unknown[]> = {}
const queryResult = (table: string) => ({ data: tableData[table] ?? [], error: null })

vi.mock('@/lib/supabase', () => {
  const builder = (table: string) => {
    const b: Record<string, unknown> = {}
    b.select = () => b
    b.eq = () => b
    b.order = () => b
    b.range = () => Promise.resolve(queryResult(table))
    b.maybeSingle = () => Promise.resolve({ data: (tableData[table] ?? [])[0] ?? null, error: null })
    return b
  }
  const channel: Record<string, unknown> = {}
  channel.on = () => channel
  channel.subscribe = () => channel
  return {
    isSupabaseConfigured: true,
    supabase: {
      rpc: (...a: unknown[]) => rpc(...a),
      from: (t: string) => builder(t),
      auth: { getSession: () => Promise.resolve({ data: { session: { user: { id: 'u1' } } }, error: null }) },
      channel: () => channel,
      removeChannel: vi.fn(),
    },
  }
})

import {
  buildTransactionPayload, db, enqueueShiftClose, enqueueShiftOpen, enqueueTransaction, getLocalOpenShift,
} from '@/lib/db'
import { syncEngine } from '@/services/syncEngine'
import type { ProductRow } from '@/types/database'

const STORE = 'store-1'
const USER = 'u1'

const product = (over: Partial<ProductRow> = {}): ProductRow => ({
  id: 'p1', store_id: STORE, category_id: null, sku: 'SKU', name: 'Kopi', description: null, image_url: null,
  cost_price: 6000, selling_price: 10000, stock: 10, min_stock: 0, track_stock: true, has_variants: false,
  is_active: true, created_at: '', updated_at: '', ...over,
})

const sale = (invoiceNo: string, shiftId: string | null = null, qty = 1) =>
  enqueueTransaction(
    buildTransactionPayload({
      storeId: STORE, cashierId: USER, shiftId, invoiceNo,
      items: [{ product_id: 'p1', product_name: 'Kopi', quantity: qty, unit_price: 10000, unit_cost: 6000 }],
      payments: [{ method: 'cash', amount: 10000 * qty }],
    }),
  )

const run = async () => {
  syncEngine.start({ storeId: STORE, userId: USER })
  await syncEngine.syncNow({ forcePull: true })
}

beforeEach(async () => {
  syncEngine.stop()
  rpc.mockReset()
  for (const k of Object.keys(tableData)) delete tableData[k]
  await Promise.all(db.tables.map((t) => t.clear()))
  await db.products.put(product())
})

describe('enqueueTransaction', () => {
  it('mengurangi stok cache lokal dan menyimpan antrean pending', async () => {
    await sale('INV-1', null, 3)
    expect((await db.products.get('p1'))?.stock).toBe(7)
    const rows = await db.offline_transactions.toArray()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ sync_status: 'pending', retry_count: 0, invoice_no: 'INV-1' })
  })
})

describe('push', () => {
  it('mengirim transaksi secara FIFO dan menandai synced (termasuk respons duplicate)', async () => {
    await sale('INV-1'); await sale('INV-2'); await sale('INV-3')
    const order: string[] = []
    rpc.mockImplementation((fn: string, args: { p_payload?: { transaction: { invoice_no: string } } }) => {
      if (fn === 'sync_offline_transaction') {
        const inv = args.p_payload!.transaction.invoice_no
        order.push(inv)
        return Promise.resolve({ data: { status: inv === 'INV-2' ? 'duplicate' : 'inserted' }, error: null })
      }
      return Promise.resolve({ data: null, error: null })
    })
    await run()
    expect(order).toEqual(['INV-1', 'INV-2', 'INV-3'])
    expect((await db.offline_transactions.toArray()).every((r) => r.sync_status === 'synced')).toBe(true)
  })

  it('error jaringan (transient) menghentikan antrean TANPA menambah retry_count', async () => {
    await sale('INV-1'); await sale('INV-2')
    rpc.mockResolvedValue({ data: null, error: { message: 'TypeError: Failed to fetch', code: '' } })
    await run()
    expect(rpc).toHaveBeenCalledTimes(1) // berhenti di yang pertama
    const rows = await db.offline_transactions.orderBy('seq').toArray()
    expect(rows.map((r) => [r.sync_status, r.retry_count])).toEqual([['pending', 0], ['pending', 0]])
  })

  it('error permanen menaikkan retry_count + backoff dan TIDAK memblokir transaksi berikutnya', async () => {
    await sale('BAD'); await sale('GOOD')
    rpc.mockImplementation((_fn: string, args: { p_payload: { transaction: { invoice_no: string } } }) =>
      Promise.resolve(
        args.p_payload.transaction.invoice_no === 'BAD'
          ? { data: null, error: { message: 'duplicate key', code: '23505' } }
          : { data: { status: 'inserted' }, error: null },
      ),
    )
    await run()
    const [bad, good] = await db.offline_transactions.orderBy('seq').toArray()
    expect(good?.sync_status).toBe('synced')
    expect(bad).toMatchObject({ sync_status: 'pending', retry_count: 1 })
    expect(bad!.next_retry_at).toBeGreaterThan(Date.now())
    expect(bad!.last_error).toContain('Duplikat')
  })

  it("menjadi 'failed' setelah 5 kegagalan permanen, lalu retryFailed() memulihkannya", async () => {
    await sale('BAD')
    rpc.mockResolvedValue({ data: null, error: { message: 'boom', code: '42501' } })
    syncEngine.start({ storeId: STORE, userId: USER })
    for (let i = 0; i < 5; i++) {
      await db.offline_transactions.toCollection().modify({ next_retry_at: 0 }) // lewati backoff
      await syncEngine.syncNow()
    }
    expect((await db.offline_transactions.toArray())[0]).toMatchObject({ sync_status: 'failed', retry_count: 5 })
    rpc.mockResolvedValue({ data: { status: 'inserted' }, error: null })
    await syncEngine.retryFailed()
    expect((await db.offline_transactions.toArray())[0]?.sync_status).toBe('synced')
  })

  it('urutan shift: buka -> transaksi -> tutup; tutup menunggu transaksi shift tersinkron', async () => {
    const shiftId = await enqueueShiftOpen({ storeId: STORE, cashierId: USER, openingCash: 100000 })
    expect((await getLocalOpenShift(USER))?.shift_id).toBe(shiftId)
    await sale('INV-1', shiftId)
    await enqueueShiftClose({ storeId: STORE, cashierId: USER, shiftId, countedCash: 110000 })
    expect(await getLocalOpenShift(USER)).toBeNull()

    const calls: string[] = []
    let txFails = true
    rpc.mockImplementation((fn: string) => {
      calls.push(fn)
      if (fn === 'sync_offline_transaction' && txFails) return Promise.resolve({ data: null, error: { message: 'x', code: '23503' } })
      return Promise.resolve({ data: { status: 'inserted' }, error: null })
    })
    await run()
    // transaksi gagal => shift TIDAK boleh ditutup
    expect(calls).toEqual(['sync_offline_shift_open', 'sync_offline_transaction'])
    expect((await db.offline_shifts.where('action').equals('close').first())?.sync_status).toBe('pending')

    txFails = false
    calls.length = 0
    await db.offline_transactions.toCollection().modify({ next_retry_at: 0 })
    await syncEngine.syncNow()
    expect(calls).toEqual(['sync_offline_transaction', 'sync_offline_shift_close'])
  })
})

describe('urutan antar shift', () => {
  it('shift A ditutup lebih dulu sebelum shift B dibuka (keduanya dibuat offline)', async () => {
    const a = await enqueueShiftOpen({ storeId: STORE, cashierId: USER, openingCash: 0 })
    await sale('A-1', a)
    await enqueueShiftClose({ storeId: STORE, cashierId: USER, shiftId: a, countedCash: 10000 })
    const b = await enqueueShiftOpen({ storeId: STORE, cashierId: USER, openingCash: 0 })
    await sale('B-1', b)

    const calls: string[] = []
    rpc.mockImplementation((fn: string, args: { p_shift_id?: string; p_payload?: { transaction: { invoice_no: string } } }) => {
      calls.push(`${fn.replace('sync_offline_', '')}:${args.p_payload?.transaction.invoice_no ?? (args.p_shift_id === a ? 'A' : 'B')}`)
      return Promise.resolve({ data: { status: 'inserted' }, error: null })
    })
    await run()
    expect(calls).toEqual(['shift_open:A', 'transaction:A-1', 'shift_close:A', 'shift_open:B', 'transaction:B-1'])
  })
})

describe('pull', () => {
  it('menimpa cache dengan data server, menghapus yang sudah hilang, dan mempertahankan pengurangan stok offline', async () => {
    await sale('INV-1', null, 4) // lokal 10 -> 6, belum tersinkron
    await db.products.put(product({ id: 'old', sku: 'OLD' })) // sudah dihapus di server
    tableData.products = [product({ stock: 10, name: 'Kopi (harga baru)', selling_price: 12000 })] // server belum tahu penjualan
    tableData.stores = [{ id: STORE, name: 'Toko', paper_size: '58mm' }]
    rpc.mockResolvedValue({ data: null, error: { message: 'ditolak', code: '23503' } }) // push gagal permanen => tetap pending, pull tetap jalan

    await run()
    const p = await db.products.get('p1')
    expect(p?.name).toBe('Kopi (harga baru)')
    expect(p?.selling_price).toBe(12000)
    expect(p?.stock).toBe(6) // 10 (server) - 4 (antrean pending)
    expect(await db.products.get('old')).toBeUndefined()
    expect((await db.store_settings.get(STORE))?.name).toBe('Toko')
  })
})
