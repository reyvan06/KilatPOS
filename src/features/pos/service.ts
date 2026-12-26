import { buildTransactionPayload, db, enqueueTransaction, uuid, type OfflineTransactionPayload } from '@/lib/db'
import { computeTotals, discountValue, lineGross, paymentStatus, type CartLine, type Discount, type PaymentEntry } from '@/lib/pos/pricing'
import { supabase } from '@/lib/supabase'
import { syncEngine } from '@/services/syncEngine'
import type { ProductRow, ProductVariantRow } from '@/types/database'

export type ScanMatch = { product: ProductRow; variant: ProductVariantRow | null }

/** Cari dari cache lokal (tetap jalan offline): barcode dulu, lalu SKU. */
export async function findByCode(storeId: string, code: string): Promise<ScanMatch | null> {
  const barcode = await db.product_barcodes.where('barcode').equals(code).filter((b) => b.store_id === storeId).first()
  if (barcode) {
    const product = await db.products.get(barcode.product_id)
    if (!product?.is_active) return null
    const variant = barcode.variant_id ? ((await db.product_variants.get(barcode.variant_id)) ?? null) : null
    if (barcode.variant_id && !variant?.is_active) return null
    return { product, variant }
  }
  const product = await db.products.where('sku').equals(code).filter((p) => p.store_id === storeId && p.is_active).first()
  if (product) return { product, variant: null }
  const variant = await db.product_variants.where('store_id').equals(storeId).filter((v) => v.sku === code && v.is_active).first()
  const parent = variant ? await db.products.get(variant.product_id) : undefined
  return variant && parent?.is_active ? { product: parent, variant } : null
}

/** Nomor struk unik tanpa server: tanggal + kode perangkat + urutan harian. */
export function nextInvoiceNo(now = new Date()): string {
  const day = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`
  let device = localStorage.getItem('kilatpos:device')
  if (!device) {
    device = uuid().slice(0, 4).toUpperCase()
    localStorage.setItem('kilatpos:device', device)
  }
  const [lastDay, lastSeq] = (localStorage.getItem('kilatpos:invoice') ?? '').split(':')
  const seq = lastDay === day ? Number(lastSeq) + 1 : 1
  localStorage.setItem('kilatpos:invoice', `${day}:${seq}`)
  return `INV-${day}-${device}-${String(seq).padStart(4, '0')}`
}

export async function checkout(input: {
  storeId: string
  cashierId: string
  shiftId: string
  taxRate: number
  lines: CartLine[]
  orderDiscount: Discount
  payments: PaymentEntry[]
}): Promise<{ invoiceNo: string; grandTotal: number; change: number; payload: OfflineTransactionPayload }> {
  if (input.lines.length === 0) throw new Error('Keranjang kosong.')
  const totals = computeTotals(input.lines, input.orderDiscount, input.taxRate)
  const status = paymentStatus(input.payments, totals.grandTotal)
  if (status.error) throw new Error(status.error)
  const invoiceNo = nextInvoiceNo()

  const payload = buildTransactionPayload({
    storeId: input.storeId,
    cashierId: input.cashierId,
    shiftId: input.shiftId,
    invoiceNo,
    items: input.lines.map((l) => ({
      product_id: l.product_id,
      variant_id: l.variant_id,
      product_name: l.product_name,
      variant_name: l.variant_name,
      sku: l.sku,
      quantity: l.quantity,
      unit_price: l.unit_price,
      unit_cost: l.unit_cost,
      discount_amount: discountValue(lineGross(l), l.discount),
    })),
    // server mewajibkan minimal 1 pembayaran, termasuk untuk tagihan Rp 0
    payments: input.payments.length ? input.payments : [{ method: 'cash', amount: 0 }],
    discountTotal: totals.orderDiscount,
    taxTotal: totals.tax,
  })
  await enqueueTransaction(payload)
  void syncEngine.syncNow()
  return { invoiceNo, grandTotal: totals.grandTotal, change: status.change, payload }
}

/** Produk contoh agar layar kasir bisa dicoba sebelum back-office (Tahap 5) ada. Aman diulang. */
export async function seedDemoProducts(storeId: string): Promise<void> {
  const fail = (e: { message: string } | null) => {
    if (e) throw new Error(e.message)
  }
  const cats = await supabase
    .from('categories')
    .upsert([{ store_id: storeId, name: 'Minuman', sort_order: 1 }, { store_id: storeId, name: 'Makanan', sort_order: 2 }], { onConflict: 'store_id,name' })
    .select()
  fail(cats.error)
  const cat = (name: string) => cats.data?.find((c) => c.name === name)?.id ?? null

  const base = (sku: string, name: string, category: string, cost: number, price: number, extra = {}) => ({
    store_id: storeId, sku, name, category_id: cat(category), cost_price: cost, selling_price: price, stock: 50, min_stock: 5,
    // Semua baris bulk upsert WAJIB punya kolom yang sama: kolom yang hilang dikirim sebagai NULL.
    track_stock: true, has_variants: false, ...extra,
  })
  const products = await supabase
    .from('products')
    .upsert(
      [
        base('DEMO-001', 'Kopi Susu', 'Minuman', 8000, 18000, { has_variants: true }),
        base('DEMO-002', 'Teh Manis', 'Minuman', 2000, 6000),
        base('DEMO-003', 'Air Mineral 600ml', 'Minuman', 2500, 5000),
        base('DEMO-004', 'Roti Cokelat', 'Makanan', 5000, 9000),
        base('DEMO-005', 'Nasi Goreng', 'Makanan', 11000, 22000, { track_stock: false }),
      ],
      { onConflict: 'store_id,sku' },
    )
    .select()
  fail(products.error)
  const bySku = new Map((products.data ?? []).map((p) => [p.sku, p.id]))
  const kopi = bySku.get('DEMO-001')!

  const variants = await supabase.from('product_variants').upsert(
    [
      { store_id: storeId, product_id: kopi, name: 'Regular', cost_price: 8000, selling_price: 18000, stock: 30 },
      { store_id: storeId, product_id: kopi, name: 'Large', cost_price: 10000, selling_price: 23000, stock: 30 },
    ],
    { onConflict: 'product_id,name' },
  )
  fail(variants.error)

  const barcodes = await supabase.from('product_barcodes').upsert(
    ['DEMO-002', 'DEMO-003', 'DEMO-004'].map((sku, i) => ({ store_id: storeId, product_id: bySku.get(sku)!, barcode: `899000000000${i + 2}` })),
    { onConflict: 'store_id,barcode' },
  )
  fail(barcodes.error)
  await syncEngine.syncNow({ forcePull: true })
  await syncEngine.syncNow({ forcePull: true })
}
