import { describe, expect, it } from 'vitest'
import { encodeDrawerKick, encodeReceipt } from '@/lib/hardware/escpos'
import { layoutReceipt, pair, type ReceiptData } from '@/lib/hardware/receipt'

const data: ReceiptData = {
  storeName: 'Toko Uji Dengan Nama Yang Sangat Panjang', invoiceNo: 'INV-20261226-AB12-0001', date: '2026-12-26T03:00:00Z', cashier: 'Rey',
  items: [{ name: 'Kopi Susu Gula Aren Spesial Ekstra Besar', variant: 'Large', quantity: 12, price: 1250000, discount: 5000, total: 14995000 }],
  subtotal: 14995000, discount: 0, tax: 0, grandTotal: 14995000, payments: [{ method: 'cash', amount: 15000000 }], change: 5000,
}
/** Cari urutan byte di dalam keluaran printer. */
const has = (out: Uint8Array, seq: number[]) => out.some((_, i) => seq.every((b, j) => out[i + j] === b))

describe('tata letak struk', () => {
  it('tidak ada baris yang melewati lebar kertas', () => {
    for (const [paper, width] of [['58mm', 32], ['80mm', 48]] as const) {
      for (const l of layoutReceipt(data, paper)) expect(l.text.length).toBeLessThanOrEqual(l.big ? width / 2 : width)
    }
  })
  it('angka tidak terpotong saat label panjang', () => expect(pair('x'.repeat(40), '1.000.000', 32).at(-1)).toContain('1.000.000'))
  it('tanda COPY hanya pada cetak ulang', () => {
    const text = (copy: boolean) => layoutReceipt({ ...data, copy }, '58mm').map((l) => l.text).join('\n')
    expect(text(true)).toContain('** COPY **')
    expect(text(false)).not.toContain('COPY')
  })
})

describe('ESC/POS', () => {
  const lines = layoutReceipt(data, '58mm')
  const PULSE = [0x1b, 0x70]
  const CUT = [0x1d, 0x56]
  it('memotong kertas, membuka laci hanya bila diminta', () => {
    expect(has(encodeReceipt(lines, { paper: '58mm' }), CUT)).toBe(true)
    expect(has(encodeReceipt(lines, { paper: '58mm' }), PULSE)).toBe(false)
    expect(has(encodeReceipt(lines, { paper: '58mm', openDrawer: true }), PULSE)).toBe(true)
    expect(has(encodeDrawerKick('80mm'), PULSE)).toBe(true)
  })
})
