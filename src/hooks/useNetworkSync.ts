import { useLiveQuery } from 'dexie-react-hooks'
import { useCallback, useSyncExternalStore } from 'react'
import { getOutboxCounts, type OutboxCounts } from '@/lib/db'
import { syncEngine, type SyncState } from '@/services/syncEngine'

const subscribeNetwork = (cb: () => void) => {
  window.addEventListener('online', cb)
  window.addEventListener('offline', cb)
  return () => {
    window.removeEventListener('online', cb)
    window.removeEventListener('offline', cb)
  }
}
const getOnline = () => navigator.onLine

const EMPTY_COUNTS: OutboxCounts = { pendingTransactions: 0, failedTransactions: 0, pendingShifts: 0, failedShifts: 0 }

export interface NetworkSyncInfo extends SyncState {
  /** Status koneksi perangkat (navigator.onLine + event online/offline). */
  isOnline: boolean
  /** Jumlah transaksi yang menunggu dikirim ke server. */
  pendingCount: number
  /** Jumlah transaksi yang gagal permanen (perlu tindakan manual). */
  failedCount: number
  /** Jumlah operasi shift (buka/tutup) yang menunggu. */
  pendingShiftCount: number
  /** Sedang ada proses sinkronisasi berjalan. */
  isSyncing: boolean
  /** Paksa sinkronisasi sekarang (push antrean + pull data terbaru). */
  triggerSyncNow: () => Promise<void>
  /** Reset antrean 'failed' menjadi 'pending' lalu sinkronkan. */
  retryFailed: () => Promise<void>
}

/**
 * Status jaringan + sinkronisasi untuk UI. Hook ini hanya MEMBACA; engine dijalankan oleh AuthProvider,
 * jadi aman dipakai di banyak komponen sekaligus.
 */
export function useNetworkSync(): NetworkSyncInfo {
  const isOnline = useSyncExternalStore(subscribeNetwork, getOnline, () => true)
  const engine = useSyncExternalStore(syncEngine.subscribe, syncEngine.getSnapshot)
  const counts = useLiveQuery(() => getOutboxCounts(), [], EMPTY_COUNTS)

  const triggerSyncNow = useCallback(() => syncEngine.syncNow({ forcePull: true }), [])
  const retryFailed = useCallback(() => syncEngine.retryFailed(), [])

  return {
    ...engine,
    isOnline,
    pendingCount: counts.pendingTransactions,
    failedCount: counts.failedTransactions + counts.failedShifts,
    pendingShiftCount: counts.pendingShifts,
    triggerSyncNow,
    retryFailed,
  }
}
