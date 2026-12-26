import { Printer } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/controls'
import { listHistory, loadCopy, printBrowser, printThermal, type HistoryEntry } from '@/features/receipts/service'
import { readPrinterConfig } from '@/lib/hardware/printer'
import { formatRupiah } from '@/lib/utils'
import type { StoreRow } from '@/types/database'

export function HistoryDialog({ store, user, ownOnly, onClose }: { store: StoreRow; user: { id: string; full_name: string }; ownOnly: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<HistoryEntry[] | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  useEffect(() => { void listHistory(store.id, ownOnly ? user.id : null).then(setRows) }, [store.id, user.id, ownOnly])
  const hasPrinter = readPrinterConfig().transport !== null

  const reprint = async (entry: HistoryEntry, thermal: boolean) => {
    setBusy(entry.id)
    try {
      const data = await loadCopy(store, entry, user)
      if (thermal) await printThermal(store, data)
      else printBrowser(store, data)
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Cetak ulang gagal')
    } finally {
      setBusy(null)
    }
  }

  return (
    <Modal title="Riwayat & cetak ulang" onClose={onClose} className="max-w-lg">
      {!rows && <p>Memuat…</p>}
      {rows?.length === 0 && <p className="text-muted-foreground">Belum ada transaksi.</p>}
      <ul className="space-y-2">
        {rows?.map((r) => (
          <li key={r.id} className="rounded-xl border p-3">
            <div className="flex justify-between gap-2">
              <span className="min-w-0 break-all font-bold">{r.invoiceNo}</span>
              <span className="font-extrabold tabular-nums">{formatRupiah(r.total)}</span>
            </div>
            <p className="text-sm text-muted-foreground">
              {new Date(r.date).toLocaleString('id-ID', { dateStyle: 'medium', timeStyle: 'short' })}
              {r.voided && <span className="ml-2 font-bold text-destructive">Dibatalkan</span>}
            </p>
            <div className="mt-2 flex gap-2">
              {hasPrinter && (
                <Button className="flex-1" disabled={busy !== null} onClick={() => void reprint(r, true)}><Printer className="h-4 w-4" />Cetak ulang</Button>
              )}
              <Button variant="outline" className="flex-1" disabled={busy !== null} onClick={() => void reprint(r, false)}>PDF / browser</Button>
            </div>
          </li>
        ))}
      </ul>
    </Modal>
  )
}
