import { Minus, Plus } from 'lucide-react'
import { useState } from 'react'
import { Modal } from '@/components/ui/Modal'
import { Button, inputClass, MoneyInput } from '@/components/ui/controls'
import type { HeldOrder } from '@/lib/db'
import { computeTotals, splitCart, type CartLine, type Discount } from '@/lib/pos/pricing'
import { formatRupiah } from '@/lib/utils'
import type { ProductRow, ProductVariantRow } from '@/types/database'

export function VariantDialog({ product, variants, onPick, onClose }: { product: ProductRow; variants: ProductVariantRow[]; onPick: (v: ProductVariantRow) => void; onClose: () => void }) {
  return (
    <Modal title={product.name} onClose={onClose}>
      {variants.length === 0 && <p className="text-muted-foreground">Produk ini belum punya varian aktif.</p>}
      <div className="grid gap-2">
        {variants.map((v) => (
          <Button key={v.id} variant="outline" className="h-16 justify-between" onClick={() => onPick(v)}>
            <span>{v.name}{product.track_stock && <span className="ml-2 text-xs font-medium text-muted-foreground">stok {Number(v.stock)}</span>}</span>
            <span className="tabular-nums">{formatRupiah(Number(v.selling_price))}</span>
          </Button>
        ))}
      </div>
    </Modal>
  )
}

export function DiscountDialog({ title, current, onSave, onClose }: { title: string; current: Discount; onSave: (d: Discount) => void; onClose: () => void }) {
  const [type, setType] = useState(current.type)
  const [value, setValue] = useState<number | null>(current.value || null)
  return (
    <Modal title={title} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault()
          onSave({ type, value: type === 'percent' ? Math.min(value ?? 0, 100) : (value ?? 0) })
        }}
      >
        <div className="grid grid-cols-2 gap-2">
          {(['amount', 'percent'] as const).map((t) => (
            <Button key={t} variant={type === t ? 'primary' : 'outline'} onClick={() => { setType(t); setValue(null) }}>
              {t === 'amount' ? 'Nominal (Rp)' : 'Persen (%)'}
            </Button>
          ))}
        </div>
        <MoneyInput autoFocus label={type === 'percent' ? 'Persen diskon (maks. 100)' : 'Nilai diskon'} value={value} onChange={setValue} />
        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" onClick={() => onSave({ type: 'amount', value: 0 })}>Hapus diskon</Button>
          <Button type="submit">Terapkan</Button>
        </div>
      </form>
    </Modal>
  )
}

export function HoldDialog({ onSave, onClose }: { onSave: (label: string) => void; onClose: () => void }) {
  const [label, setLabel] = useState('')
  return (
    <Modal title="Tahan pesanan" onClose={onClose}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); onSave(label.trim()) }}>
        <label className="block">
          <span className="mb-1 block text-sm font-semibold">Nama / nomor meja (opsional)</span>
          <input autoFocus className={inputClass} value={label} onChange={(e) => setLabel(e.target.value)} maxLength={40} />
        </label>
        <Button type="submit" className="w-full">Simpan</Button>
      </form>
    </Modal>
  )
}

export function HeldOrdersDialog({ orders, taxRate, onResume, onDelete, onClose }: { orders: HeldOrder[]; taxRate: number; onResume: (o: HeldOrder) => void; onDelete: (o: HeldOrder) => void; onClose: () => void }) {
  return (
    <Modal title="Pesanan ditahan" onClose={onClose}>
      {orders.length === 0 && <p className="text-muted-foreground">Belum ada pesanan ditahan.</p>}
      <ul className="space-y-2">
        {orders.map((o) => {
          const t = computeTotals(o.lines, o.orderDiscount, taxRate)
          return (
            <li key={o.id} className="rounded-xl border p-3">
              <p className="font-bold">{o.label}</p>
              <p className="text-sm text-muted-foreground">
                {new Date(o.created_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} · {t.itemCount} item · {formatRupiah(t.grandTotal)}
              </p>
              <div className="mt-2 grid grid-cols-2 gap-2">
                <Button variant="danger" onClick={() => window.confirm(`Hapus pesanan "${o.label}"?`) && onDelete(o)}>Hapus</Button>
                <Button onClick={() => onResume(o)}>Lanjutkan</Button>
              </div>
            </li>
          )
        })}
      </ul>
    </Modal>
  )
}

export function SplitBillDialog({ lines, orderDiscount, taxRate, onConfirm, onClose }: { lines: CartLine[]; orderDiscount: Discount; taxRate: number; onConfirm: (picks: Record<string, number>) => void; onClose: () => void }) {
  const [picks, setPicks] = useState<Record<string, number>>({})
  const { paid, rest } = splitCart(lines, orderDiscount, picks)
  const total = computeTotals(paid.lines, paid.orderDiscount, taxRate).grandTotal
  const set = (l: CartLine, q: number) => setPicks((p) => ({ ...p, [l.key]: Math.min(Math.max(q, 0), l.quantity) }))

  return (
    <Modal title="Pisah bill" onClose={onClose}>
      <p className="mb-3 text-sm text-muted-foreground">Pilih item yang dibayar sekarang. Sisanya tetap di keranjang.</p>
      <ul className="divide-y">
        {lines.map((l) => (
          <li key={l.key} className="flex items-center gap-2 py-2">
            <span className="min-w-0 flex-1 font-semibold">
              {l.product_name}{l.variant_name ? ` (${l.variant_name})` : ''}
              <span className="block text-xs text-muted-foreground">dari {l.quantity}</span>
            </span>
            <Button variant="outline" className="w-12" onClick={() => set(l, (picks[l.key] ?? 0) - 1)} aria-label="Kurangi"><Minus className="h-4 w-4" /></Button>
            <span className="w-8 text-center font-extrabold">{picks[l.key] ?? 0}</span>
            <Button variant="outline" className="w-12" onClick={() => set(l, (picks[l.key] ?? 0) + 1)} aria-label="Tambah"><Plus className="h-4 w-4" /></Button>
          </li>
        ))}
      </ul>
      <Button className="mt-4 w-full" disabled={paid.lines.length === 0 || rest.lines.length === 0} onClick={() => onConfirm(picks)}>
        Bayar bagian ini · {formatRupiah(total)}
      </Button>
    </Modal>
  )
}
