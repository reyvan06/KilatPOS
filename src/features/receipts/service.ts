import { db, type OfflineTransactionPayload } from '@/lib/db'
import { encodeDrawerKick, encodeReceipt } from '@/lib/hardware/escpos'
import { sendToPrinter } from '@/lib/hardware/printer'
import { layoutReceipt, type ReceiptData } from '@/lib/hardware/receipt'
import { supabase } from '@/lib/supabase'
import type { StoreRow } from '@/types/database'

export function receiptData(store: StoreRow, payload: OfflineTransactionPayload, cashier: string, extra: Pick<ReceiptData, 'copy' | 'voided'> = {}): ReceiptData {
  const t = payload.transaction
  return {
    storeName: store.name,
    address: store.address,
    phone: store.phone,
    header: store.receipt_header,
    footer: store.receipt_footer,
    invoiceNo: t.invoice_no,
    date: t.client_created_at ?? new Date().toISOString(),
    cashier,
    items: payload.items.map((i) => ({
      name: i.product_name,
      variant: i.variant_name,
      quantity: Number(i.quantity),
      price: Number(i.unit_price),
      discount: Number(i.discount_amount ?? 0),
      total: Number(i.line_total),
    })),
    subtotal: Number(t.subtotal ?? 0),
    discount: Number(t.discount_total ?? 0),
    tax: Number(t.tax_total ?? 0),
    grandTotal: Number(t.grand_total ?? 0),
    payments: payload.payments.map((p) => ({ method: p.method, amount: Number(p.amount) })),
    change: Number(t.change_amount ?? 0),
    ...extra,
  }
}

/** Logo (data URL) -> bitmap untuk printer: latar putih, dimensi kelipatan 8. */
async function logoBitmap(src: string, maxWidth: number): Promise<ImageData | null> {
  try {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.src = src
    await img.decode()
    const scale = Math.min(maxWidth / img.width, 160 / img.height, 1)
    const width = Math.max(8, Math.floor((img.width * scale) / 8) * 8)
    const height = Math.max(8, Math.floor((img.height * scale) / 8) * 8)
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(img, 0, 0, width, height)
    return ctx.getImageData(0, 0, width, height)
  } catch {
    return null // logo rusak tidak boleh menggagalkan struk
  }
}

export async function printThermal(store: StoreRow, data: ReceiptData, openDrawer = false): Promise<void> {
  const logo = store.logo_url ? await logoBitmap(store.logo_url, store.paper_size === '80mm' ? 320 : 256) : null
  // cetak ulang tidak pernah membuka laci
  await sendToPrinter(encodeReceipt(layoutReceipt(data, store.paper_size), { paper: store.paper_size, logo, openDrawer: openDrawer && !data.copy }))
}

export const kickDrawer = (store: StoreRow) => sendToPrinter(encodeDrawerKick(store.paper_size))

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export function receiptHtml(store: StoreRow, data: ReceiptData): string {
  const width = store.paper_size === '80mm' ? 72 : 48
  const size = 2.4 // mm; 32/48 kolom pas di lebar cetak
  const rows = layoutReceipt(data, store.paper_size)
    .map((l) => `<div style="text-align:${l.align ?? 'left'};font-weight:${l.bold ? 700 : 400};font-size:${l.big ? size * 2 : size}mm">${escapeHtml(l.text) || '&nbsp;'}</div>`)
    .join('')
  const logo = store.logo_url ? `<img src="${escapeHtml(store.logo_url)}" alt="" style="display:block;margin:0 auto;max-width:60%;max-height:20mm">` : ''
  return `<!doctype html><meta charset="utf-8"><title>${escapeHtml(data.invoiceNo)}</title><style>@page{size:${store.paper_size} auto;margin:0}body{margin:0 auto;padding:3mm 0;width:${width}mm;font-family:ui-monospace,Consolas,monospace;line-height:1.3;color:#000}div{white-space:pre}</style>${logo}${rows}`
}

/** Fallback: dialog cetak browser (printer biasa / simpan PDF). */
export function printBrowser(store: StoreRow, data: ReceiptData): void {
  const frame = document.createElement('iframe')
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0'
  frame.onload = () => {
    const w = frame.contentWindow!
    w.onafterprint = () => frame.remove()
    w.focus()
    w.print()
  }
  frame.srcdoc = receiptHtml(store, data)
  document.body.appendChild(frame)
}

export interface HistoryEntry {
  id: string
  invoiceNo: string
  date: string
  total: number
  voided: boolean
}

/** Riwayat: gabungan antrean lokal (tersedia offline) dan 30 transaksi terakhir di server. */
export async function listHistory(storeId: string, cashierId: string | null): Promise<HistoryEntry[]> {
  const map = new Map<string, HistoryEntry>()
  const local = await db.offline_transactions.where('store_id').equals(storeId).toArray()
  for (const r of local) {
    const t = r.payload.transaction
    if (cashierId && t.cashier_id !== cashierId) continue
    map.set(r.id, { id: r.id, invoiceNo: r.invoice_no, date: t.client_created_at ?? r.created_at, total: Number(t.grand_total), voided: false })
  }
  if (navigator.onLine) {
    let q = supabase.from('transactions').select('id, invoice_no, client_created_at, grand_total, status').eq('store_id', storeId)
    if (cashierId) q = q.eq('cashier_id', cashierId)
    const { data } = await q.order('client_created_at', { ascending: false }).limit(30)
    for (const t of data ?? []) {
      map.set(t.id, { id: t.id, invoiceNo: t.invoice_no, date: t.client_created_at, total: Number(t.grand_total), voided: t.status !== 'completed' })
    }
  }
  return [...map.values()].sort((a, b) => Date.parse(b.date) - Date.parse(a.date)).slice(0, 30)
}

export async function loadCopy(store: StoreRow, entry: HistoryEntry, currentUser: { id: string; full_name: string }): Promise<ReceiptData> {
  const local = await db.offline_transactions.where('id').equals(entry.id).first()
  let payload = local?.payload
  if (!payload) {
    const [t, items, payments] = await Promise.all([
      supabase.from('transactions').select('*').eq('id', entry.id).single(),
      supabase.from('transaction_items').select('*').eq('transaction_id', entry.id),
      supabase.from('transaction_payments').select('*').eq('transaction_id', entry.id),
    ])
    if (t.error || items.error || payments.error) throw new Error('Gagal memuat transaksi. Periksa koneksi internet.')
    payload = { transaction: t.data, items: items.data, payments: payments.data }
  }
  const cashierId = payload.transaction.cashier_id
  let cashier = currentUser.full_name
  if (cashierId !== currentUser.id) {
    const { data } = await supabase.from('profiles').select('full_name').eq('id', cashierId).maybeSingle()
    cashier = data?.full_name || 'Kasir lain'
  }
  return receiptData(store, payload, cashier, { copy: true, voided: entry.voided })
}
