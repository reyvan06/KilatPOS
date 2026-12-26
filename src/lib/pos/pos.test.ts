import { describe, expect, it } from 'vitest'
import { ScanDetector } from '@/lib/hardware/barcodeScanner'
import { computeTotals, paymentStatus, splitCart, type CartLine } from '@/lib/pos/pricing'
import { crc16, isValidQris, toDynamicQris } from '@/lib/pos/qris'

const line = (key: string, unit_price: number, quantity: number, discount = 0): CartLine => ({
  key, product_id: key, variant_id: null, product_name: key, variant_name: null, sku: key,
  unit_price, unit_cost: 0, quantity, discount: { type: 'amount', value: discount },
})

describe('harga', () => {
  it('menghitung diskon item, diskon total, lalu pajak', () => {
    const t = computeTotals([line('a', 10000, 3, 5000)], { type: 'percent', value: 10 }, 11)
    expect(t).toMatchObject({ subtotal: 25000, orderDiscount: 2500, tax: 2475, grandTotal: 24975 })
  })
  it('pisah bill tidak kehilangan rupiah diskon', () => {
    const lines = [line('a', 10000, 3, 1000), line('b', 7000, 1)]
    const order = { type: 'amount' as const, value: 1000 }
    const s = splitCart(lines, order, { a: 1 })
    const total = (p: typeof s.paid) => computeTotals(p.lines, p.orderDiscount, 0).grandTotal
    expect(total(s.paid) + total(s.rest)).toBe(computeTotals(lines, order, 0).grandTotal)
  })
  it('hanya tunai yang boleh berlebih', () => {
    expect(paymentStatus([{ method: 'cash', amount: 50000 }], 30000)).toMatchObject({ change: 20000, error: null })
    expect(paymentStatus([{ method: 'qris', amount: 50000 }], 30000).error).not.toBeNull()
    expect(paymentStatus([{ method: 'debit', amount: 10000 }], 30000).remaining).toBe(20000)
  })
})

describe('QRIS', () => {
  const body = '000201010211520458125303360' + '5802ID5904TOKO6007JAKARTA6304'
  const qris = body + crc16(body)
  it('CRC16-CCITT sesuai vektor standar', () => expect(crc16('123456789')).toBe('29B1'))
  it('menyisipkan nominal dan CRC baru', () => {
    const out = toDynamicQris(qris, 15000)
    expect(out).toContain('010212')
    expect(out).toContain('5405150005802ID')
    expect(isValidQris(out)).toBe(true)
  })
  it('menolak string rusak', () => expect(isValidQris(qris.slice(0, -1) + 'Z')).toBe(false))
})

describe('barcode scanner', () => {
  const type = (text: string, gap: number) => {
    const d = new ScanDetector()
    let t = 1000
    for (const ch of text) d.push(ch, (t += gap))
    return d.push('Enter', t + gap)
  }
  it('mengenali input cepat', () => expect(type('8990000000002', 10)).toBe('8990000000002'))
  it('mengabaikan ketikan manusia', () => expect(type('kopi', 150)).toBeNull())
})
