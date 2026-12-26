import ReceiptPrinterEncoder from '@point-of-sale/receipt-printer-encoder'
import { COLUMNS, type ReceiptLine } from '@/lib/hardware/receipt'
import type { PaperSize } from '@/types/database'

const newEncoder = (paper: PaperSize) => new ReceiptPrinterEncoder({ language: 'esc-pos', columns: COLUMNS[paper], imageMode: 'raster', feedBeforeCut: 4 })

export interface EncodeOptions {
  paper: PaperSize
  logo?: ImageData | null
  openDrawer?: boolean
}

export function encodeReceipt(lines: ReceiptLine[], { paper, logo, openDrawer }: EncodeOptions): Uint8Array {
  const e = newEncoder(paper).initialize()
  if (openDrawer) e.pulse()
  if (logo) e.align('center').image(logo, logo.width, logo.height, 'atkinson')
  for (const l of lines) {
    const scale = l.big ? 2 : 1
    e.align(l.align ?? 'left').bold(Boolean(l.bold)).width(scale).height(scale).line(l.text)
  }
  return e.width(1).height(1).bold(false).align('left').cut('partial').encode()
}

export const encodeDrawerKick = (paper: PaperSize): Uint8Array => newEncoder(paper).initialize().pulse().encode()
