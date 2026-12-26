import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { NO_DISCOUNT, type CartLine, type Discount } from '@/lib/pos/pricing'
import type { ProductRow, ProductVariantRow } from '@/types/database'

interface CartState {
  /** `storeId:userId` pemilik keranjang; ganti akun = keranjang dikosongkan. */
  owner: string
  lines: CartLine[]
  orderDiscount: Discount
  claim: (owner: string) => void
  add: (product: ProductRow, variant?: ProductVariantRow | null) => void
  setQuantity: (key: string, quantity: number) => void
  setLineDiscount: (key: string, discount: Discount) => void
  setOrderDiscount: (discount: Discount) => void
  replace: (lines: CartLine[], orderDiscount: Discount) => void
  clear: () => void
}

const empty = { lines: [] as CartLine[], orderDiscount: NO_DISCOUNT }

export const useCart = create<CartState>()(
  persist(
    (set, get) => ({
      owner: '',
      ...empty,
      claim: (owner) => {
        if (get().owner !== owner) set({ owner, ...empty })
      },
      add: (product, variant = null) =>
        set((s) => {
          const key = `${product.id}:${variant?.id ?? ''}`
          if (s.lines.some((l) => l.key === key)) {
            return { lines: s.lines.map((l) => (l.key === key ? { ...l, quantity: l.quantity + 1 } : l)) }
          }
          const line: CartLine = {
            key,
            product_id: product.id,
            variant_id: variant?.id ?? null,
            product_name: product.name,
            variant_name: variant?.name ?? null,
            sku: variant?.sku ?? product.sku,
            unit_price: Number(variant?.selling_price ?? product.selling_price),
            unit_cost: Number(variant?.cost_price ?? product.cost_price),
            quantity: 1,
            discount: NO_DISCOUNT,
          }
          return { lines: [...s.lines, line] }
        }),
      setQuantity: (key, quantity) =>
        set((s) => ({
          lines: quantity <= 0 ? s.lines.filter((l) => l.key !== key) : s.lines.map((l) => (l.key === key ? { ...l, quantity } : l)),
        })),
      setLineDiscount: (key, discount) => set((s) => ({ lines: s.lines.map((l) => (l.key === key ? { ...l, discount } : l)) })),
      setOrderDiscount: (orderDiscount) => set({ orderDiscount }),
      replace: (lines, orderDiscount) => set({ lines, orderDiscount }),
      clear: () => set(empty),
    }),
    { name: 'kilatpos:cart', storage: createJSONStorage(() => localStorage) },
  ),
)
