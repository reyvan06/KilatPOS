import { useLiveQuery } from 'dexie-react-hooks'
import { CheckCircle2, ClipboardList, History, Lock, Printer, Settings, Search, ShoppingCart, Unlock, X } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { CartPanel } from '@/components/pos/CartPanel'
import { HistoryDialog } from '@/components/pos/HistoryDialog'
import { SettingsDialog } from '@/components/pos/SettingsDialog'
import { DiscountDialog, HeldOrdersDialog, HoldDialog, SplitBillDialog, VariantDialog } from '@/components/pos/dialogs'
import { PaymentDialog } from '@/components/pos/PaymentDialog'
import { ProductGrid } from '@/components/pos/ProductGrid'
import { CloseShiftDialog, OpenShiftDialog } from '@/components/pos/shiftDialogs'
import { Button, inputClass } from '@/components/ui/controls'
import { Modal } from '@/components/ui/Modal'
import { useAuth } from '@/contexts/AuthContext'
import { checkout, findByCode, seedDemoProducts } from '@/features/pos/service'
import { kickDrawer, printBrowser, printThermal, receiptData } from '@/features/receipts/service'
import { closeShift, openShift, reconcileShift } from '@/features/shifts/service'
import { useBarcodeScanner } from '@/hooks/useBarcodeScanner'
import { db, uuid, type HeldOrder } from '@/lib/db'
import { readPrinterConfig } from '@/lib/hardware/printer'
import type { ReceiptData } from '@/lib/hardware/receipt'
import { computeTotals, splitCart, type CartLine, type PaymentEntry } from '@/lib/pos/pricing'
import { cn, formatRupiah } from '@/lib/utils'
import { useCart } from '@/stores/cartStore'
import type { ProductRow } from '@/types/database'

type Dialog =
  | { kind: 'variant'; product: ProductRow }
  | { kind: 'discount'; target: CartLine | 'order' }
  | { kind: 'pay'; picks: Record<string, number> | null }
  | { kind: 'done'; invoiceNo: string; grandTotal: number; change: number; receipt: ReceiptData }
  | { kind: 'hold' | 'held' | 'split' | 'openShift' | 'closeShift' | 'history' | 'settings' }

export default function PosPage() {
  const { profile, store, isManager, isOwner, refreshAccount } = useAuth()
  const storeId = store!.id
  const cashierId = profile!.id

  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<string | null>(null)
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const [cartOpen, setCartOpen] = useState(false)
  const [seeding, setSeeding] = useState(false)

  const cart = useCart()
  const claim = useCart((s) => s.claim)
  useEffect(() => claim(`${storeId}:${cashierId}`), [claim, storeId, cashierId])

  const settings = useLiveQuery(() => db.store_settings.get(storeId), [storeId]) ?? store!
  const products = useLiveQuery(() => db.products.where('store_id').equals(storeId).filter((p) => p.is_active).sortBy('name'), [storeId])
  const variants = useLiveQuery(() => db.product_variants.where('store_id').equals(storeId).filter((v) => v.is_active).toArray(), [storeId], [])
  const categories = useLiveQuery(() => db.categories.where('store_id').equals(storeId).sortBy('sort_order'), [storeId], [])
  const held = useLiveQuery(() => db.held_orders.where('store_id').equals(storeId).sortBy('created_at'), [storeId], [])
  const shift = useLiveQuery(async () => (await db.active_shifts.get(cashierId)) ?? null, [cashierId])

  useEffect(() => {
    const run = () => void reconcileShift(storeId, cashierId)
    run()
    window.addEventListener('focus', run)
    window.addEventListener('online', run)
    return () => {
      window.removeEventListener('focus', run)
      window.removeEventListener('online', run)
    }
  }, [storeId, cashierId])

  const taxRate = Number(settings.tax_rate) || 0
  const totals = computeTotals(cart.lines, cart.orderDiscount, taxRate)

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (products ?? []).filter((p) => (!category || p.category_id === category) && (!q || p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q)))
  }, [products, query, category])

  const pick = useCallback((p: ProductRow) => {
    if (p.has_variants) setDialog({ kind: 'variant', product: p })
    else useCart.getState().add(p)
  }, [])

  const handleCode = useCallback(
    async (code: string) => {
      const match = await findByCode(storeId, code)
      if (!match) return void toast.error(`Kode "${code}" tidak ditemukan`)
      setQuery('')
      if (match.product.has_variants && !match.variant) return setDialog({ kind: 'variant', product: match.product })
      useCart.getState().add(match.product, match.variant)
      toast.success(`${match.product.name}${match.variant ? ` (${match.variant.name})` : ''} ditambahkan`)
    },
    [storeId],
  )

  // Saat dialog terbuka scan diabaikan agar keranjang tidak berubah di tengah pembayaran.
  useBarcodeScanner((code) => {
    if (dialog) return void toast.warning('Tutup dialog dulu sebelum scan.')
    void handleCode(code)
  })

  const startPayment = useCallback(
    (picks: Record<string, number> | null) => {
      if (useCart.getState().lines.length === 0) return
      setDialog(shift ? { kind: 'pay', picks } : { kind: 'openShift' })
    },
    [shift],
  )

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'F9' && !dialog) {
        e.preventDefault()
        startPayment(null)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [dialog, startPayment])

  const paying = dialog?.kind === 'pay' && dialog.picks ? splitCart(cart.lines, cart.orderDiscount, dialog.picks) : null
  const bill = paying?.paid ?? { lines: cart.lines, orderDiscount: cart.orderDiscount }

  const confirmPayment = async (payments: PaymentEntry[]) => {
    if (!shift) throw new Error('Shift belum dibuka.')
    const result = await checkout({ storeId, cashierId, shiftId: shift.shift_id, taxRate, payments, ...bill })
    if (paying) cart.replace(paying.rest.lines, paying.rest.orderDiscount)
    else cart.clear()
    setCartOpen(false)
    const { payload, ...done } = result
    const receipt = receiptData(settings, payload, profile!.full_name || 'Kasir')
    setDialog({ kind: 'done', ...done, receipt })

    // Transaksi sudah tersimpan: kegagalan printer hanya diberi tahu, tidak membatalkan apa pun.
    const printer = readPrinterConfig()
    if (!printer.transport) return
    const drawer = settings.open_drawer_on_cash && payments.some((p) => p.method === 'cash' && p.amount > 0)
    const job = printer.autoPrint ? printThermal(settings, receipt, drawer) : drawer ? kickDrawer(settings) : null
    job?.catch((e: unknown) => toast.error(`Struk/laci gagal: ${e instanceof Error ? e.message : 'printer bermasalah'}`, { duration: 6000 }))
  }

  const hold = async (label: string) => {
    await db.held_orders.add({
      id: uuid(), store_id: storeId, cashier_id: cashierId,
      label: label || `Pesanan ${new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}`,
      lines: cart.lines, orderDiscount: cart.orderDiscount, created_at: new Date().toISOString(),
    })
    cart.clear()
    setDialog(null)
    toast.success('Pesanan ditahan')
  }

  const resume = async (o: HeldOrder) => {
    if (cart.lines.length) return void toast.error('Selesaikan atau tahan keranjang saat ini dulu.')
    cart.replace(o.lines, o.orderDiscount)
    await db.held_orders.delete(o.id)
    setDialog(null)
  }

  const seed = async () => {
    setSeeding(true)
    try {
      await seedDemoProducts(storeId)
      toast.success('Produk contoh ditambahkan')
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Gagal menambah produk contoh')
    } finally {
      setSeeding(false)
    }
  }

  const close = () => setDialog(null)
  const panel = (
    <CartPanel
      totals={totals}
      taxRate={taxRate}
      onDiscount={(target) => setDialog({ kind: 'discount', target })}
      onHold={() => setDialog({ kind: 'hold' })}
      onSplit={() => setDialog({ kind: 'split' })}
      onPay={() => startPayment(null)}
    />
  )

  return (
    <div className="flex min-h-0 flex-1 bg-muted/50 text-foreground">
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="space-y-3 p-3">
          <div className="flex flex-wrap gap-2">
            <form className="relative min-w-52 flex-1" onSubmit={(e) => { e.preventDefault(); if (query.trim()) void handleCode(query.trim()) }}>
              <Search className="absolute left-3 top-3.5 h-5 w-5 text-muted-foreground" aria-hidden />
              <input className={cn(inputClass, 'pl-11')} placeholder="Cari nama / SKU, atau scan barcode" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Cari produk" />
            </form>
            <Button variant="outline" onClick={() => setDialog({ kind: 'held' })}>
              <ClipboardList className="h-4 w-4" />Ditahan ({held.length})
            </Button>
            <Button variant="outline" onClick={() => setDialog({ kind: 'history' })} aria-label="Riwayat transaksi">
              <History className="h-4 w-4" />Riwayat
            </Button>
            <Button variant="outline" onClick={() => setDialog({ kind: 'settings' })} aria-label="Pengaturan">
              <Settings className="h-4 w-4" />
            </Button>
            <Button variant={shift ? 'outline' : 'primary'} onClick={() => setDialog({ kind: shift ? 'closeShift' : 'openShift' })}>
              {shift ? <Lock className="h-4 w-4" /> : <Unlock className="h-4 w-4" />}
              {shift ? 'Tutup kasir' : 'Buka kasir'}
            </Button>
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1" role="group" aria-label="Kategori">
            {[{ id: null, name: 'Semua' }, ...categories].map((c) => (
              <Button key={c.id ?? 'all'} variant={category === c.id ? 'primary' : 'outline'} className="shrink-0" onClick={() => setCategory(c.id)}>{c.name}</Button>
            ))}
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-3 pt-0 pb-24 md:pb-3">
          {products && products.length === 0 ? (
            <div className="mx-auto max-w-sm py-16 text-center">
              <p className="text-lg font-bold">Belum ada produk</p>
              <p className="mt-1 text-muted-foreground">Halaman kelola produk dibuat di Tahap 5.</p>
              {(isOwner || isManager) && <Button className="mt-4" disabled={seeding} onClick={() => void seed()}>{seeding ? 'Menambahkan…' : 'Isi produk contoh'}</Button>}
            </div>
          ) : (
            <ProductGrid products={visible} variants={variants} onPick={pick} />
          )}
        </div>
      </section>

      <aside className="hidden w-[22rem] shrink-0 border-l bg-card md:block lg:w-[26rem]">{panel}</aside>

      <Button className="fixed inset-x-3 bottom-3 z-30 h-16 justify-between md:hidden" onClick={() => setCartOpen(true)}>
        <span className="flex items-center gap-2"><ShoppingCart className="h-5 w-5" />{totals.itemCount} item</span>
        <span className="text-xl tabular-nums">{formatRupiah(totals.grandTotal)}</span>
      </Button>
      {cartOpen && (
        <div className="fixed inset-0 z-30 flex flex-col bg-card md:hidden">
          <div className="flex items-center justify-between border-b px-4 py-2">
            <h2 className="text-lg font-extrabold">Keranjang</h2>
            <Button variant="ghost" onClick={() => setCartOpen(false)} aria-label="Tutup keranjang"><X className="h-5 w-5" /></Button>
          </div>
          <div className="min-h-0 flex-1">{panel}</div>
        </div>
      )}

      {dialog?.kind === 'variant' && (
        <VariantDialog product={dialog.product} variants={variants.filter((v) => v.product_id === dialog.product.id)} onClose={close}
          onPick={(v) => { cart.add(dialog.product, v); close() }} />
      )}
      {dialog?.kind === 'discount' && (
        <DiscountDialog
          title={dialog.target === 'order' ? 'Diskon total' : `Diskon ${dialog.target.product_name}`}
          current={dialog.target === 'order' ? cart.orderDiscount : dialog.target.discount}
          onClose={close}
          onSave={(d) => {
            if (dialog.target === 'order') cart.setOrderDiscount(d)
            else cart.setLineDiscount(dialog.target.key, d)
            close()
          }}
        />
      )}
      {dialog?.kind === 'hold' && <HoldDialog onSave={(l) => void hold(l)} onClose={close} />}
      {dialog?.kind === 'held' && <HeldOrdersDialog orders={held} taxRate={taxRate} onClose={close} onResume={(o) => void resume(o)} onDelete={(o) => void db.held_orders.delete(o.id)} />}
      {dialog?.kind === 'split' && <SplitBillDialog lines={cart.lines} orderDiscount={cart.orderDiscount} taxRate={taxRate} onClose={close} onConfirm={(picks) => startPayment(picks)} />}
      {dialog?.kind === 'pay' && (
        <PaymentDialog total={computeTotals(bill.lines, bill.orderDiscount, taxRate).grandTotal} storeId={storeId} qrisStatic={settings.qris_static ?? null}
          canEditQris={isOwner || isManager} onConfirm={confirmPayment} onClose={close} />
      )}
      {dialog?.kind === 'openShift' && <OpenShiftDialog onClose={close} onOpen={async (cash) => { await openShift(storeId, cashierId, cash); close(); toast.success('Kasir dibuka') }} />}
      {dialog?.kind === 'closeShift' && shift && <CloseShiftDialog shift={shift} onClose={close} onConfirm={async (counted, note) => { await closeShift(shift, counted, note); close(); toast.success('Shift ditutup') }} />}
      {dialog?.kind === 'history' && (
        <HistoryDialog store={settings} user={{ id: cashierId, full_name: profile!.full_name || 'Kasir' }} ownOnly={!(isOwner || isManager)} onClose={close} />
      )}
      {dialog?.kind === 'settings' && <SettingsDialog store={settings} canEdit={isOwner || isManager} onSaved={() => void refreshAccount()} onClose={close} />}
      {dialog?.kind === 'done' && (
        <Modal title="Transaksi berhasil" onClose={close}>
          <div className="space-y-2 text-center">
            <CheckCircle2 className="mx-auto h-14 w-14 text-success" aria-hidden />
            <p className="text-sm text-muted-foreground">{dialog.invoiceNo}</p>
            <p>Total {formatRupiah(dialog.grandTotal)}</p>
            <p className="text-sm font-semibold">Kembalian</p>
            <p className="text-5xl font-extrabold tabular-nums">{formatRupiah(dialog.change)}</p>
            <div className="grid grid-cols-2 gap-2">
              {readPrinterConfig().transport && (
                <Button variant="outline" onClick={() => void printThermal(settings, dialog.receipt).catch((e: Error) => toast.error(e.message))}>
                  <Printer className="h-4 w-4" />Cetak struk
                </Button>
              )}
              <Button variant="outline" className={readPrinterConfig().transport ? '' : 'col-span-2'} onClick={() => printBrowser(settings, dialog.receipt)}>PDF / browser</Button>
            </div>
            <Button className="w-full" autoFocus onClick={close}>Transaksi baru</Button>
          </div>
        </Modal>
      )}
    </div>
  )
}
