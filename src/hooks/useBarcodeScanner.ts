import { useEffect, useRef } from 'react'
import { ScanDetector } from '@/lib/hardware/barcodeScanner'

type Field = HTMLInputElement | HTMLTextAreaElement

const isField = (t: EventTarget | null): t is Field =>
  t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement

/** Kembalikan nilai input React seperti sebelum scanner "mengetik" ke dalamnya. */
function restore(field: Field, value: string) {
  const proto = field instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

/** Listener global: scan bisa dilakukan tanpa mengklik kolom apa pun. */
export function useBarcodeScanner(onScan: (code: string) => void) {
  const handler = useRef(onScan)
  handler.current = onScan

  useEffect(() => {
    const detector = new ScanDetector()
    let snapshot: { field: Field; value: string } | null = null

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return detector.reset()
      const now = performance.now()
      if (e.key.length === 1 && detector.startsNew(now)) {
        snapshot = isField(e.target) ? { field: e.target, value: e.target.value } : null
      }
      const code = detector.push(e.key, now)
      if (!code) return
      // Jangan sampai Enter dari scanner menekan tombol yang sedang fokus (mis. "Bayar").
      e.preventDefault()
      e.stopPropagation()
      if (snapshot) restore(snapshot.field, snapshot.value)
      snapshot = null
      handler.current(code)
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])
}
