import type { PaymentMethod } from '@/types/database'

export interface Discount {
  type: 'amount' | 'percent'
  value: number
}
export const NO_DISCOUNT: Discount = { type: 'amount', value: 0 }

export interface CartLine {
  /** `productId:variantId` - satu baris per kombinasi produk + varian. */
  key: string
  product_id: string
  variant_id: string | null
  product_name: string
  variant_name: string | null
  sku: string | null
  unit_price: number
  unit_cost: number
  quantity: number
  discount: Discount
}

export function discountValue(base: number, d: Discount): number {
  const raw = d.type === 'percent' ? Math.round((base * d.value) / 100) : Math.round(d.value)
  return Math.min(Math.max(raw || 0, 0), base)
}

export const lineGross = (l: CartLine) => Math.round(l.unit_price * l.quantity)
export const lineTotal = (l: CartLine) => lineGross(l) - discountValue(lineGross(l), l.discount)

export interface Totals {
  itemCount: number
  subtotal: number
  orderDiscount: number
  tax: number
  grandTotal: number
}

export function computeTotals(lines: CartLine[], orderDiscount: Discount, taxRate: number): Totals {
  const subtotal = lines.reduce((s, l) => s + lineTotal(l), 0)
  const disc = discountValue(subtotal, orderDiscount)
  const tax = Math.round(((subtotal - disc) * taxRate) / 100)
  return {
    itemCount: lines.reduce((s, l) => s + l.quantity, 0),
    subtotal,
    orderDiscount: disc,
    tax,
    grandTotal: subtotal - disc + tax,
  }
}

export interface SplitResult {
  paid: { lines: CartLine[]; orderDiscount: Discount }
  rest: { lines: CartLine[]; orderDiscount: Discount }
}

/**
 * Pisah bill per item. `picks` = jumlah yang dibayar sekarang per key baris.
 * Diskon persen tetap; diskon nominal dibagi proporsional tanpa selisih pembulatan.
 */
export function splitCart(lines: CartLine[], orderDiscount: Discount, picks: Record<string, number>): SplitResult {
  const paid: CartLine[] = []
  const rest: CartLine[] = []
  for (const l of lines) {
    const qty = Math.min(Math.max(picks[l.key] ?? 0, 0), l.quantity)
    let paidDisc = l.discount
    let restDisc = l.discount
    if (l.discount.type === 'amount') {
      const total = discountValue(lineGross(l), l.discount)
      const part = Math.round((total * qty) / l.quantity)
      paidDisc = { type: 'amount', value: part }
      restDisc = { type: 'amount', value: total - part }
    }
    if (qty > 0) paid.push({ ...l, quantity: qty, discount: paidDisc })
    if (l.quantity - qty > 0) rest.push({ ...l, quantity: l.quantity - qty, discount: restDisc })
  }

  let paidOrder = orderDiscount
  let restOrder = orderDiscount
  if (orderDiscount.type === 'amount') {
    const all = lines.reduce((s, l) => s + lineTotal(l), 0)
    const total = discountValue(all, orderDiscount)
    const part = all > 0 ? Math.round((total * paid.reduce((s, l) => s + lineTotal(l), 0)) / all) : 0
    paidOrder = { type: 'amount', value: part }
    restOrder = { type: 'amount', value: total - part }
  }
  return { paid: { lines: paid, orderDiscount: paidOrder }, rest: { lines: rest, orderDiscount: restOrder } }
}

export interface PaymentEntry {
  method: PaymentMethod
  amount: number
  reference?: string | null
}

export interface PaymentStatus {
  paid: number
  remaining: number
  change: number
  /** null = valid untuk diselesaikan */
  error: string | null
}

/** Hanya tunai yang boleh menghasilkan kembalian. */
export function paymentStatus(entries: PaymentEntry[], grandTotal: number): PaymentStatus {
  const paid = entries.reduce((s, p) => s + p.amount, 0)
  const nonCash = entries.filter((p) => p.method !== 'cash').reduce((s, p) => s + p.amount, 0)
  const remaining = Math.max(0, grandTotal - paid)
  const change = Math.max(0, paid - grandTotal)
  let error: string | null = null
  if (nonCash > grandTotal) error = 'Pembayaran non-tunai melebihi total tagihan.'
  else if (remaining > 0) error = 'Pembayaran belum cukup.'
  return { paid, remaining, change, error }
}

/** Saran uang pas + pecahan umum di atas total. */
export function quickCashAmounts(total: number): number[] {
  if (total <= 0) return []
  const ups = [5_000, 10_000, 20_000, 50_000, 100_000].map((n) => Math.ceil(total / n) * n)
  return [...new Set([total, ...ups])].sort((a, b) => a - b).slice(0, 5)
}
