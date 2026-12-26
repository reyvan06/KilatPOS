import { Minus, PauseCircle, Percent, Plus, Scissors, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/controls'
import { discountValue, lineGross, lineTotal, type CartLine, type Totals } from '@/lib/pos/pricing'
import { formatRupiah } from '@/lib/utils'
import { useCart } from '@/stores/cartStore'

interface Props {
  totals: Totals
  taxRate: number
  onDiscount: (line: CartLine | 'order') => void
  onHold: () => void
  onSplit: () => void
  onPay: () => void
}

export function CartPanel({ totals, taxRate, onDiscount, onHold, onSplit, onPay }: Props) {
  const { lines, setQuantity, clear } = useCart()
  const empty = lines.length === 0

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ul className="min-h-0 flex-1 divide-y overflow-y-auto px-4">
        {empty && <li className="py-12 text-center text-muted-foreground">Scan barcode atau ketuk produk untuk mulai.</li>}
        {lines.map((l) => {
          const disc = discountValue(lineGross(l), l.discount)
          return (
            <li key={l.key} className="py-3">
              <div className="flex justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-bold leading-snug">{l.product_name}</p>
                  <p className="text-sm text-muted-foreground">
                    {l.variant_name ? `${l.variant_name} · ` : ''}
                    {formatRupiah(l.unit_price)}
                  </p>
                </div>
                <div className="text-right">
                  <p className="font-extrabold tabular-nums">{formatRupiah(lineTotal(l))}</p>
                  {disc > 0 && <p className="text-xs font-semibold text-success">Hemat {formatRupiah(disc)}</p>}
                </div>
              </div>
              <div className="mt-2 flex items-center gap-2">
                <Button variant="outline" className="w-12" onClick={() => setQuantity(l.key, l.quantity - 1)} aria-label={`Kurangi ${l.product_name}`}>
                  <Minus className="h-4 w-4" />
                </Button>
                <span className="w-10 text-center text-lg font-extrabold tabular-nums">{l.quantity}</span>
                <Button variant="outline" className="w-12" onClick={() => setQuantity(l.key, l.quantity + 1)} aria-label={`Tambah ${l.product_name}`}>
                  <Plus className="h-4 w-4" />
                </Button>
                <Button variant="ghost" className="ml-auto w-12" onClick={() => onDiscount(l)} aria-label={`Diskon ${l.product_name}`}>
                  <Percent className="h-4 w-4" />
                </Button>
                <Button variant="ghost" className="w-12 text-destructive" onClick={() => setQuantity(l.key, 0)} aria-label={`Hapus ${l.product_name}`}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </li>
          )
        })}
      </ul>

      <div className="space-y-2 border-t p-4">
        <dl className="space-y-1 text-sm tabular-nums">
          <div className="flex justify-between"><dt>Subtotal ({totals.itemCount} item)</dt><dd>{formatRupiah(totals.subtotal)}</dd></div>
          <div className="flex justify-between">
            <dt>
              <button type="button" className="font-semibold underline underline-offset-4 disabled:opacity-40" disabled={empty} onClick={() => onDiscount('order')}>
                Diskon total
              </button>
            </dt>
            <dd>-{formatRupiah(totals.orderDiscount)}</dd>
          </div>
          {taxRate > 0 && <div className="flex justify-between"><dt>Pajak {taxRate}%</dt><dd>{formatRupiah(totals.tax)}</dd></div>}
          <div className="flex items-baseline justify-between pt-1"><dt className="text-base font-bold">Total</dt><dd className="text-3xl font-extrabold">{formatRupiah(totals.grandTotal)}</dd></div>
        </dl>
        <div className="grid grid-cols-3 gap-2">
          <Button variant="outline" onClick={onHold} disabled={empty}><PauseCircle className="h-4 w-4" />Tahan</Button>
          <Button variant="outline" onClick={onSplit} disabled={totals.itemCount < 2}><Scissors className="h-4 w-4" />Pisah</Button>
          <Button variant="danger" onClick={() => window.confirm('Kosongkan keranjang?') && clear()} disabled={empty}><Trash2 className="h-4 w-4" />Batal</Button>
        </div>
        <Button className="h-16 w-full text-xl" onClick={onPay} disabled={empty}>Bayar (F9)</Button>
      </div>
    </div>
  )
}
