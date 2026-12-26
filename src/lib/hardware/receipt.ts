/** Tata letak struk (murni). Dipakai bersama oleh ESC/POS, cetak browser, dan pratinjau. */
import type { PaperSize, PaymentMethod } from '@/types/database'

export interface ReceiptData {
  storeName: string
  address?: string | null
  phone?: string | null
  header?: string | null
  footer?: string | null
  invoiceNo: string
  date: string
  cashier: string
  items: Array<{ name: string; variant?: string | null; quantity: number; price: number; discount: number; total: number }>
  subtotal: number
  discount: number
  tax: number
  grandTotal: number
  payments: Array<{ method: PaymentMethod; amount: number }>
  change: number
  /** Cetak ulang: diberi tanda COPY. */
  copy?: boolean
  voided?: boolean
}

export interface ReceiptLine {
  text: string
  align?: 'left' | 'center'
  bold?: boolean
  /** Huruf 2x: hanya muat setengah jumlah kolom. */
  big?: boolean
}

export const COLUMNS: Record<PaperSize, number> = { '58mm': 32, '80mm': 48 }
const METHOD: Record<PaymentMethod, string> = { cash: 'Tunai', qris: 'QRIS', transfer: 'Transfer', debit: 'Debit' }
const num = (n: number) => Math.round(n).toLocaleString('id-ID')

/** Printer thermal hanya andal untuk ASCII. */
export const toPrintable = (s: string) =>
  s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"').replace(/[\u2013\u2014]/g, '-').replace(/[^\x20-\x7e\n]/g, '')

export function wrap(text: string, width: number): string[] {
  const out: string[] = []
  for (const paragraph of toPrintable(text).split('\n')) {
    let line = ''
    for (let word of paragraph.split(/ +/).filter(Boolean)) {
      while (word.length > width) {
        if (line) out.push(line)
        line = ''
        out.push(word.slice(0, width))
        word = word.slice(width)
      }
      if (!line) line = word
      else if (line.length + 1 + word.length <= width) line += ` ${word}`
      else {
        out.push(line)
        line = word
      }
    }
    if (line) out.push(line)
  }
  return out
}

/** Label di kiri, nilai rata kanan; turun baris bila tidak muat (angka tidak pernah terpotong). */
export function pair(left: string, right: string, width: number): string[] {
  const l = toPrintable(left)
  if (l.length + right.length + 1 <= width) return [l + ' '.repeat(width - l.length - right.length) + right]
  return [...wrap(l, width), right.padStart(width)]
}

export function layoutReceipt(d: ReceiptData, paper: PaperSize): ReceiptLine[] {
  const width = COLUMNS[paper]
  const lines: ReceiptLine[] = []
  const rule = () => lines.push({ text: '-'.repeat(width) })
  const center = (text: string | null | undefined, extra: Partial<ReceiptLine> = {}) => {
    if (text) for (const t of wrap(text, extra.big ? width / 2 : width)) lines.push({ text: t, align: 'center', ...extra })
  }
  const row = (l: string, r: string, extra: Partial<ReceiptLine> = {}) => {
    for (const t of pair(l, r, width)) lines.push({ text: t, ...extra })
  }

  if (d.copy) center('** COPY **', { bold: true, big: true })
  if (d.voided) center('DIBATALKAN', { bold: true, big: true })
  center(d.storeName, { bold: true, big: true })
  center(d.address)
  center(d.phone)
  center(d.header)
  rule()
  lines.push(...wrap(d.invoiceNo, width).map((text) => ({ text })))
  row(new Date(d.date).toLocaleString('id-ID', { dateStyle: 'short', timeStyle: 'short' }), toPrintable(d.cashier).slice(0, 14))
  rule()
  for (const i of d.items) {
    for (const t of wrap(i.variant ? `${i.name} (${i.variant})` : i.name, width)) lines.push({ text: t })
    row(`  ${i.quantity} x ${num(i.price)}`, num(i.total + i.discount))
    if (i.discount > 0) row('  Diskon', `-${num(i.discount)}`)
  }
  rule()
  row('Subtotal', num(d.subtotal))
  if (d.discount > 0) row('Diskon total', `-${num(d.discount)}`)
  if (d.tax > 0) row('Pajak', num(d.tax))
  row('TOTAL', num(d.grandTotal), { bold: true })
  for (const p of d.payments) row(METHOD[p.method], num(p.amount))
  row('Kembalian', num(d.change))
  rule()
  center(d.footer)
  if (d.copy) center('** COPY - BUKAN BUKTI ASLI **', { bold: true })
  return lines
}
