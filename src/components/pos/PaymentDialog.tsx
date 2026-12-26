import QRCode from 'qrcode'
import { Banknote, CreditCard, Landmark, QrCode, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button, inputClass, MoneyInput } from '@/components/ui/controls'
import { db } from '@/lib/db'
import { paymentStatus, quickCashAmounts, type PaymentEntry } from '@/lib/pos/pricing'
import { isValidQris, toDynamicQris } from '@/lib/pos/qris'
import { supabase } from '@/lib/supabase'
import { cn, formatRupiah } from '@/lib/utils'
import type { PaymentMethod } from '@/types/database'

const METHODS: Array<{ id: PaymentMethod; label: string; icon: typeof Banknote }> = [
  { id: 'cash', label: 'Tunai', icon: Banknote },
  { id: 'qris', label: 'QRIS', icon: QrCode },
  { id: 'transfer', label: 'Transfer', icon: Landmark },
  { id: 'debit', label: 'Debit', icon: CreditCard },
]
const LABEL = Object.fromEntries(METHODS.map((m) => [m.id, m.label])) as Record<PaymentMethod, string>

interface Props {
  total: number
  storeId: string
  qrisStatic: string | null
  canEditQris: boolean
  onConfirm: (payments: PaymentEntry[]) => Promise<void>
  onClose: () => void
}

export function PaymentDialog({ total, storeId, qrisStatic, canEditQris, onConfirm, onClose }: Props) {
  const [entries, setEntries] = useState<PaymentEntry[]>([])
  const [method, setMethod] = useState<PaymentMethod>('cash')
  const due = paymentStatus(entries, total).remaining
  /** null = isi otomatis sisa tagihan (non-tunai) / belum diisi (tunai) */
  const [typed, setTyped] = useState<number | null>(null)
  const [reference, setReference] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const amount = typed ?? (method === 'cash' ? 0 : due)
  const current: PaymentEntry | null = amount > 0 ? { method, amount, reference: reference.trim() || null } : null
  const all = current ? [...entries, current] : entries
  const status = paymentStatus(all, total)
  const canPartial = current !== null && amount < due

  const reset = () => { setTyped(null); setReference(''); setError(null) }
  const submit = async () => {
    if (busy || status.error) return
    setBusy(true)
    try {
      await onConfirm(all)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Pembayaran gagal disimpan.')
      setBusy(false)
    }
  }

  return (
    <Modal title="Pembayaran" onClose={onClose} className="max-w-lg">
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <div className="rounded-xl bg-primary p-4 text-primary-foreground">
          <p className="text-sm">{entries.length ? 'Sisa tagihan' : 'Total tagihan'}</p>
          <p className="text-4xl font-extrabold tabular-nums">{formatRupiah(due)}</p>
        </div>

        {entries.map((p, i) => (
          <div key={i} className="flex items-center justify-between rounded-xl border px-3">
            <span className="font-semibold">{LABEL[p.method]}</span>
            <span className="ml-auto tabular-nums">{formatRupiah(p.amount)}</span>
            <Button variant="ghost" className="w-12" onClick={() => setEntries(entries.filter((_, j) => j !== i))} aria-label="Hapus pembayaran"><X className="h-4 w-4" /></Button>
          </div>
        ))}

        <div className="grid grid-cols-4 gap-2">
          {METHODS.map((m) => (
            <Button key={m.id} variant={method === m.id ? 'primary' : 'outline'} className="h-16 flex-col gap-1 px-1 text-sm" onClick={() => { setMethod(m.id); reset() }}>
              <m.icon className="h-5 w-5" aria-hidden />{m.label}
            </Button>
          ))}
        </div>

        {due > 0 && (
          <>
            <MoneyInput key={method} autoFocus={method === 'cash'} label={method === 'cash' ? 'Uang diterima' : 'Nominal'} value={typed ?? (method === 'cash' ? null : due)} onChange={setTyped} />
            {method === 'cash' && (
              <div className="grid grid-cols-3 gap-2">
                {quickCashAmounts(due).map((v) => (
                  <Button key={v} variant="outline" onClick={() => setTyped(v)}>{v === due ? 'Uang pas' : v.toLocaleString('id-ID')}</Button>
                ))}
              </div>
            )}
            {method === 'qris' && <QrisPanel amount={Math.min(amount, due)} storeId={storeId} initial={qrisStatic} canEdit={canEditQris} />}
            {method !== 'cash' && (
              <input className={inputClass} placeholder="No. referensi (opsional)" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={60} />
            )}
          </>
        )}

        <div className={cn('flex justify-between rounded-xl p-3 text-lg font-extrabold', status.change > 0 ? 'bg-accent' : 'bg-muted')} aria-live="polite">
          <span>{status.remaining > 0 ? 'Kurang' : 'Kembalian'}</span>
          <span className="tabular-nums">{formatRupiah(status.remaining > 0 ? status.remaining : status.change)}</span>
        </div>

        {(error ?? (all.length && status.error && status.remaining === 0 ? status.error : null)) && (
          <p role="alert" className="text-sm font-semibold text-destructive">{error ?? status.error}</p>
        )}

        {canPartial && (
          <Button variant="outline" className="w-full" onClick={() => { setEntries(all); setMethod('cash'); reset() }}>
            Catat sebagai sebagian & tambah metode lain
          </Button>
        )}
        <Button type="submit" className="h-16 w-full text-xl" disabled={busy || status.error !== null}>
          {method === 'cash' || due === 0 ? 'Selesaikan' : 'Dana sudah diterima, selesaikan'}
        </Button>
      </form>
    </Modal>
  )
}

function QrisPanel({ amount, storeId, initial, canEdit }: { amount: number; storeId: string; initial: string | null; canEdit: boolean }) {
  const [saved, setSaved] = useState(initial)
  const [draft, setDraft] = useState('')
  const [image, setImage] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setImage(null)
    if (saved && isValidQris(saved) && amount > 0) {
      void QRCode.toDataURL(toDynamicQris(saved, amount), { width: 480, margin: 2 }).then((url) => !cancelled && setImage(url))
    }
    return () => { cancelled = true }
  }, [saved, amount])

  const save = async () => {
    const value = draft.trim()
    if (!isValidQris(value)) return setMessage('String QRIS tidak valid (cek CRC / salin ulang seluruh teks).')
    const { data, error } = await supabase.from('stores').update({ qris_static: value }).eq('id', storeId).select().single()
    if (error) return setMessage(`Gagal menyimpan: ${error.message}. Pastikan migrasi 0004_qris.sql sudah dijalankan.`)
    await db.store_settings.put(data)
    setSaved(value)
    setMessage(null)
  }

  if (image) {
    return (
      <div className="text-center">
        <img src={image} alt={`Kode QRIS ${formatRupiah(amount)}`} className="mx-auto w-60 rounded-xl border bg-white" />
        <p className="mt-1 text-sm text-muted-foreground">Cek notifikasi merchant sebelum menyelesaikan.</p>
      </div>
    )
  }
  if (saved) return null
  if (!canEdit) return <p className="text-sm text-muted-foreground">QRIS toko belum diatur. Minta Owner/Manager mengisinya.</p>
  return (
    <div className="space-y-2 rounded-xl border border-dashed p-3">
      <p className="text-sm font-semibold">Tempel teks QRIS statis toko (hasil baca kode QR, diawali 000201)</p>
      <textarea className={cn(inputClass, 'h-24 py-2 text-xs')} value={draft} onChange={(e) => setDraft(e.target.value)} />
      <Button variant="outline" className="w-full" onClick={() => void save()}>Simpan QRIS toko</Button>
      {message && <p role="alert" className="text-sm text-destructive">{message}</p>}
    </div>
  )
}
