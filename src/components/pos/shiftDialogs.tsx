import { useEffect, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button, inputClass, MoneyInput } from '@/components/ui/controls'
import { shiftSummary, type ShiftSummary } from '@/features/shifts/service'
import type { ActiveShift } from '@/lib/db'
import { formatRupiah } from '@/lib/utils'

export function OpenShiftDialog({ onOpen, onClose }: { onOpen: (cash: number) => Promise<void>; onClose: () => void }) {
  const [cash, setCash] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  return (
    <Modal title="Buka kasir" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (cash === null || busy) return; setBusy(true); void onOpen(cash).finally(() => setBusy(false)) }}>
        <MoneyInput autoFocus label="Modal awal di laci (isi 0 bila kosong)" value={cash} onChange={setCash} />
        <Button type="submit" className="w-full" disabled={cash === null || busy}>Buka shift</Button>
      </form>
    </Modal>
  )
}

export function CloseShiftDialog({ shift, onConfirm, onClose }: { shift: ActiveShift; onConfirm: (counted: number, note: string | null) => Promise<void>; onClose: () => void }) {
  const [summary, setSummary] = useState<ShiftSummary | null>(null)
  const [counted, setCounted] = useState<number | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { void shiftSummary(shift).then(setSummary) }, [shift])
  const diff = summary && counted !== null ? counted - summary.expectedCash : null

  return (
    <Modal title="Tutup kasir" onClose={onClose}>
      {!summary ? (
        <p>Menghitung rekap…</p>
      ) : (
        <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); if (counted === null || busy) return; setBusy(true); void onConfirm(counted, note.trim() || null).finally(() => setBusy(false)) }}>
          <dl className="space-y-1 tabular-nums">
            {([['Modal awal', shift.opening_cash], [`Penjualan tunai (${summary.transactionCount} transaksi)`, summary.cashSales], ['Penjualan non-tunai', summary.nonCashSales], ['Kas seharusnya', summary.expectedCash]] as const).map(([label, v]) => (
              <div key={label} className="flex justify-between"><dt>{label}</dt><dd className="font-bold">{formatRupiah(v)}</dd></div>
            ))}
          </dl>
          {!summary.complete && <p className="text-sm font-semibold text-destructive">Rekap hanya dari perangkat ini. Angka final dihitung server setelah sinkron.</p>}
          <MoneyInput autoFocus label="Uang fisik di laci" value={counted} onChange={setCounted} />
          {diff !== null && (
            <p className="flex justify-between rounded-xl bg-muted p-3 font-extrabold">
              <span>{diff === 0 ? 'Pas' : diff > 0 ? 'Lebih' : 'Kurang'}</span>
              <span className={diff < 0 ? 'text-destructive' : ''}>{formatRupiah(Math.abs(diff))}</span>
            </p>
          )}
          <input className={inputClass} placeholder="Catatan (opsional)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} />
          <Button type="submit" className="w-full" disabled={counted === null || busy}>Tutup shift</Button>
        </form>
      )}
    </Modal>
  )
}
