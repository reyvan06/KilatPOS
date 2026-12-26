import { useState } from 'react'
import { toast } from 'sonner'
import { Modal } from '@/components/ui/Modal'
import { Button, inputClass } from '@/components/ui/controls'
import { kickDrawer, printThermal } from '@/features/receipts/service'
import { db } from '@/lib/db'
import { disconnectPrinter, pairPrinter, readPrinterConfig, savePrinterConfig, transportSupported, type Transport } from '@/lib/hardware/printer'
import { layoutReceipt, type ReceiptData } from '@/lib/hardware/receipt'
import { supabase } from '@/lib/supabase'
import { cn } from '@/lib/utils'
import type { StoreRow } from '@/types/database'

const sample = (s: StoreRow): ReceiptData => ({
  storeName: s.name, address: s.address, phone: s.phone, header: s.receipt_header, footer: s.receipt_footer,
  invoiceNo: 'INV-CONTOH-0001', date: new Date().toISOString(), cashier: 'Kasir',
  items: [{ name: 'Kopi Susu', variant: 'Large', quantity: 2, price: 23000, discount: 0, total: 46000 }],
  subtotal: 46000, discount: 0, tax: 0, grandTotal: 46000, payments: [{ method: 'cash', amount: 50000 }], change: 4000,
})

/** Perkecil logo dan simpan sebagai data URL, sehingga tetap tercetak saat offline. */
async function readLogo(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file)
  const scale = Math.min(320 / bitmap.width, 160 / bitmap.height, 1)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(bitmap.width * scale))
  canvas.height = Math.max(1, Math.round(bitmap.height * scale))
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/png')
}

export function SettingsDialog({ store, canEdit, onSaved, onClose }: { store: StoreRow; canEdit: boolean; onSaved: () => void; onClose: () => void }) {
  const [tab, setTab] = useState<'printer' | 'receipt'>('printer')
  return (
    <Modal title="Pengaturan" onClose={onClose} className="max-w-xl">
      {canEdit && (
        <div className="mb-4 grid grid-cols-2 gap-2">
          <Button variant={tab === 'printer' ? 'primary' : 'outline'} onClick={() => setTab('printer')}>Printer</Button>
          <Button variant={tab === 'receipt' ? 'primary' : 'outline'} onClick={() => setTab('receipt')}>Struk</Button>
        </div>
      )}
      {tab === 'printer' ? <PrinterTab store={store} canEdit={canEdit} /> : <ReceiptTab store={store} onSaved={onSaved} />}
    </Modal>
  )
}

function PrinterTab({ store, canEdit }: { store: StoreRow; canEdit: boolean }) {
  const [config, setConfig] = useState(readPrinterConfig)
  const [busy, setBusy] = useState(false)

  const run = async (task: () => Promise<unknown>, success: string) => {
    setBusy(true)
    try {
      await task()
      setConfig(readPrinterConfig())
      toast.success(success)
    } catch (e) {
      const cancelled = e instanceof DOMException && e.name === 'NotFoundError'
      if (!cancelled) toast.error(e instanceof Error ? e.message : 'Gagal')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-3">
      <p className="rounded-xl bg-muted p-3 text-sm">
        {config.transport ? <>Terpasang: <strong>{config.label}</strong> ({config.transport})</> : 'Belum ada printer. Struk bisa dicetak lewat browser.'}
      </p>
      <label className="block text-sm font-semibold">
        Baud rate (khusus Serial)
        <select className={cn(inputClass, 'mt-1')} value={config.baudRate} onChange={(e) => setConfig(savePrinterConfig({ baudRate: Number(e.target.value) }))}>
          {[9600, 19200, 38400, 57600, 115200].map((b) => <option key={b} value={b}>{b}</option>)}
        </select>
      </label>
      <div className="grid grid-cols-3 gap-2">
        {(['usb', 'serial', 'bluetooth'] as Transport[]).map((t) => (
          <Button key={t} variant="outline" disabled={busy || !transportSupported(t)} onClick={() => void run(() => pairPrinter(t, config.baudRate), 'Printer terpasang')}>
            {t === 'usb' ? 'USB' : t === 'serial' ? 'Serial' : 'Bluetooth'}
          </Button>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        Butuh Chrome/Edge lewat HTTPS (tidak didukung iPhone/iPad). Di Windows, printer USB yang memakai driver bawaan sering tidak bisa diakses lewat USB; pakai Serial atau cetak browser.
      </p>
      <label className="flex min-h-12 items-center gap-3 font-semibold">
        <input type="checkbox" className="h-5 w-5" checked={config.autoPrint} onChange={(e) => setConfig(savePrinterConfig({ autoPrint: e.target.checked }))} />
        Cetak otomatis setelah pembayaran
      </label>
      {config.transport && (
        <div className="grid grid-cols-2 gap-2">
          <Button disabled={busy} onClick={() => void run(() => printThermal(store, sample(store)), 'Struk uji terkirim')}>Cetak uji</Button>
          {canEdit && <Button variant="outline" disabled={busy} onClick={() => void run(() => kickDrawer(store), 'Perintah buka laci terkirim')}>Uji laci uang</Button>}
          <Button variant="danger" className="col-span-2" disabled={busy} onClick={() => void run(async () => { await disconnectPrinter(); savePrinterConfig({ transport: null, label: '' }) }, 'Printer dilepas')}>Lepas printer</Button>
        </div>
      )}
    </div>
  )
}

function ReceiptTab({ store, onSaved }: { store: StoreRow; onSaved: () => void }) {
  const [draft, setDraft] = useState(store)
  const [busy, setBusy] = useState(false)
  const set = <K extends keyof StoreRow>(key: K, value: StoreRow[K]) => setDraft((d) => ({ ...d, [key]: value }))

  const save = async () => {
    setBusy(true)
    const { data, error } = await supabase
      .from('stores')
      .update({
        name: draft.name.trim(), address: draft.address || null, phone: draft.phone || null,
        receipt_header: draft.receipt_header || null, receipt_footer: draft.receipt_footer || null,
        logo_url: draft.logo_url, paper_size: draft.paper_size, open_drawer_on_cash: draft.open_drawer_on_cash,
      })
      .eq('id', store.id)
      .select()
      .single()
    setBusy(false)
    if (error) return void toast.error(`Gagal menyimpan: ${error.message}`)
    await db.store_settings.put(data)
    onSaved()
    toast.success('Pengaturan struk disimpan')
  }

  const fields = [['name', 'Nama toko', 120], ['address', 'Alamat', 200], ['phone', 'Telepon', 30], ['receipt_header', 'Header struk', 200], ['receipt_footer', 'Footer struk', 200]] as const

  return (
    <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); void save() }}>
      {fields.map(([key, label, max]) => (
        <label key={key} className="block text-sm font-semibold">
          {label}
          <input className={cn(inputClass, 'mt-1')} maxLength={max} required={key === 'name'} value={draft[key] ?? ''} onChange={(e) => set(key, e.target.value)} />
        </label>
      ))}
      <label className="block text-sm font-semibold">
        Ukuran kertas
        <select className={cn(inputClass, 'mt-1')} value={draft.paper_size} onChange={(e) => set('paper_size', e.target.value as StoreRow['paper_size'])}>
          <option value="58mm">58 mm</option>
          <option value="80mm">80 mm</option>
        </select>
      </label>
      <label className="block text-sm font-semibold">
        Logo
        <input type="file" accept="image/png,image/jpeg,image/webp" className="mt-1 block w-full text-sm"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void readLogo(f).then((url) => set('logo_url', url), () => toast.error('Gambar tidak bisa dibaca')) }} />
      </label>
      {draft.logo_url && <Button variant="outline" onClick={() => set('logo_url', null)}>Hapus logo</Button>}
      <label className="flex min-h-12 items-center gap-3 font-semibold">
        <input type="checkbox" className="h-5 w-5" checked={draft.open_drawer_on_cash} onChange={(e) => set('open_drawer_on_cash', e.target.checked)} />
        Buka laci uang otomatis saat bayar tunai
      </label>

      <div className="overflow-x-auto rounded-xl border bg-white p-3 text-black" aria-label="Pratinjau struk">
        <div className="mx-auto w-fit font-mono text-[11px] leading-tight">
          {draft.logo_url && <img src={draft.logo_url} alt="" className="mx-auto mb-1 max-h-16" />}
          {layoutReceipt(sample(draft), draft.paper_size).map((l, i) => (
            <div key={i} className={cn('whitespace-pre', l.align === 'center' && 'text-center', l.bold && 'font-bold', l.big && 'text-[22px]')}>{l.text}</div>
          ))}
        </div>
      </div>
      <Button type="submit" className="w-full" disabled={busy || !navigator.onLine}>{navigator.onLine ? 'Simpan' : 'Perlu internet untuk menyimpan'}</Button>
    </form>
  )
}
