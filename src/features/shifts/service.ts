import { db, enqueueShiftClose, enqueueShiftOpen, getLocalOpenShift, type ActiveShift } from '@/lib/db'
import { supabase } from '@/lib/supabase'
import { syncEngine } from '@/services/syncEngine'

export async function openShift(storeId: string, cashierId: string, openingCash: number): Promise<void> {
  await db.transaction('rw', db.offline_shifts, db.active_shifts, async () => {
    const shiftId = await enqueueShiftOpen({ storeId, cashierId, openingCash })
    await db.active_shifts.put({ cashier_id: cashierId, store_id: storeId, shift_id: shiftId, opening_cash: openingCash, opened_at: new Date().toISOString() })
  })
  void syncEngine.syncNow()
}

export async function closeShift(shift: ActiveShift, countedCash: number, note: string | null): Promise<void> {
  await db.transaction('rw', db.offline_shifts, db.active_shifts, async () => {
    await enqueueShiftClose({ storeId: shift.store_id, cashierId: shift.cashier_id, shiftId: shift.shift_id, countedCash, note })
    await db.active_shifts.delete(shift.cashier_id)
  })
  void syncEngine.syncNow()
}

/**
 * Samakan shift aktif dengan antrean lokal & server: shift yang dibuka di perangkat lain diambil alih,
 * yang sudah ditutup di perangkat lain dilepas.
 */
export async function reconcileShift(storeId: string, cashierId: string): Promise<void> {
  const current = await db.active_shifts.get(cashierId)
  const unsynced = await db.offline_shifts.where('cashier_id').equals(cashierId).filter((s) => s.sync_status !== 'synced').count()

  if (!current && unsynced > 0) {
    const local = await getLocalOpenShift(cashierId)
    if (local && 'opening_cash' in local.data) {
      await db.active_shifts.put({ cashier_id: cashierId, store_id: storeId, shift_id: local.shift_id, opening_cash: local.data.opening_cash, opened_at: local.data.opened_at })
    }
    return
  }
  if (unsynced > 0 || !navigator.onLine) return

  const { data, error } = await supabase.from('shifts').select('*').eq('cashier_id', cashierId).eq('status', 'open').maybeSingle()
  if (error) return
  if (data) {
    await db.active_shifts.put({ cashier_id: cashierId, store_id: data.store_id, shift_id: data.id, opening_cash: Number(data.opening_cash), opened_at: data.opened_at })
  } else if (current) {
    await db.active_shifts.delete(cashierId)
  }
}

export interface ShiftSummary {
  transactionCount: number
  cashSales: number
  nonCashSales: number
  expectedCash: number
  /** false bila data server tidak bisa dibaca (angka hanya dari perangkat ini). */
  complete: boolean
}

export async function shiftSummary(shift: ActiveShift): Promise<ShiftSummary> {
  const rows = new Map<string, { change: number; payments: Array<{ method: string; amount: number }> }>()
  let complete = false

  if (navigator.onLine) {
    const { data, error } = await supabase.from('transactions').select('id, change_amount, status').eq('shift_id', shift.shift_id).limit(1000)
    if (!error && data) {
      const ids = data.filter((t) => t.status === 'completed').map((t) => t.id)
      for (const t of data) if (t.status === 'completed') rows.set(t.id, { change: Number(t.change_amount), payments: [] })
      complete = data.length < 1000
      for (let i = 0; i < ids.length; i += 100) {
        const res = await supabase.from('transaction_payments').select('transaction_id, method, amount').in('transaction_id', ids.slice(i, i + 100))
        if (res.error) complete = false
        for (const p of res.data ?? []) rows.get(p.transaction_id)?.payments.push({ method: p.method, amount: Number(p.amount) })
      }
    }
  }

  const local = await db.offline_transactions.where('shift_id').equals(shift.shift_id).toArray()
  for (const row of local) {
    if (rows.has(row.id)) continue
    rows.set(row.id, { change: Number(row.payload.transaction.change_amount ?? 0), payments: row.payload.payments })
  }

  let cash = 0
  let nonCash = 0
  for (const r of rows.values()) {
    for (const p of r.payments) {
      if (p.method === 'cash') cash += p.amount
      else nonCash += p.amount
    }
    cash -= r.change
  }
  return { transactionCount: rows.size, cashSales: cash, nonCashSales: nonCash, expectedCash: shift.opening_cash + cash, complete }
}
