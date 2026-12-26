/**
 * Deteksi barcode scanner (mode keyboard/HID): rentetan karakter sangat cepat diakhiri Enter.
 * Logika murni agar bisa diuji tanpa DOM.
 */
export class ScanDetector {
  private buffer = ''
  private first = 0
  private last = 0

  constructor(
    private readonly maxGapMs = 50,
    private readonly minLength = 3,
  ) {}

  /** true bila karakter berikutnya akan memulai rentetan baru. */
  startsNew(now: number): boolean {
    return this.buffer === '' || now - this.last > this.maxGapMs
  }

  /** Kembalikan kode bila tombol ini menyelesaikan sebuah scan. */
  push(key: string, now: number): string | null {
    if (key === 'Enter') {
      const code = this.buffer
      const fast = now - this.last <= this.maxGapMs * 2
      // rata-rata jeda menyaring ketikan manusia yang kebetulan cepat
      const average = code.length > 1 ? (this.last - this.first) / (code.length - 1) : Infinity
      this.reset()
      return code.length >= this.minLength && fast && average <= this.maxGapMs * 0.7 ? code : null
    }
    if (key.length !== 1) return null // Shift dll. tidak memutus rentetan
    if (this.startsNew(now)) {
      this.buffer = ''
      this.first = now
    }
    this.buffer += key
    this.last = now
    return null
  }

  reset(): void {
    this.buffer = ''
  }
}
