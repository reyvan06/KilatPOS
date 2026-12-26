import { PackageOpen } from 'lucide-react'
import { cn, formatRupiah } from '@/lib/utils'
import type { ProductRow, ProductVariantRow } from '@/types/database'

export function ProductGrid({ products, variants, onPick }: { products: ProductRow[]; variants: ProductVariantRow[]; onPick: (p: ProductRow) => void }) {
  if (products.length === 0) {
    return (
      <div className="flex flex-col items-center gap-2 py-16 text-muted-foreground">
        <PackageOpen className="h-10 w-10" aria-hidden />
        <p>Tidak ada produk yang cocok.</p>
      </div>
    )
  }
  return (
    <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
      {products.map((p) => {
        const own = variants.filter((v) => v.product_id === p.id)
        const stock = p.has_variants ? own.reduce((s, v) => s + Number(v.stock), 0) : Number(p.stock)
        const price = p.has_variants && own.length ? Math.min(...own.map((v) => Number(v.selling_price))) : Number(p.selling_price)
        return (
          <li key={p.id}>
            <button
              type="button"
              onClick={() => onPick(p)}
              className="flex h-full min-h-28 w-full flex-col justify-between gap-2 rounded-2xl border bg-card p-3 text-left transition hover:border-ring active:scale-[0.97] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <span className="line-clamp-2 font-bold leading-snug">{p.name}</span>
              <span>
                <span className="block text-lg font-extrabold tabular-nums">
                  {p.has_variants && <span className="text-xs font-semibold text-muted-foreground">mulai </span>}
                  {formatRupiah(price)}
                </span>
                {p.track_stock && (
                  <span className={cn('text-xs font-semibold', stock <= Number(p.min_stock) ? 'text-destructive' : 'text-muted-foreground')}>Stok {stock}</span>
                )}
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}
