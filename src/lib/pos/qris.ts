/** QRIS dinamis: menyisipkan nominal ke string QRIS statis milik merchant (format EMVCo TLV). */

export function crc16(data: string): string {
  let crc = 0xffff
  for (let i = 0; i < data.length; i++) {
    crc ^= data.charCodeAt(i) << 8
    for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return crc.toString(16).toUpperCase().padStart(4, '0')
}

function parse(payload: string): Array<[string, string]> {
  const out: Array<[string, string]> = []
  let i = 0
  while (i < payload.length) {
    const tag = payload.slice(i, i + 2)
    const len = Number(payload.slice(i + 2, i + 4))
    const value = payload.slice(i + 4, i + 4 + len)
    if (!/^\d{2}$/.test(tag) || !Number.isInteger(len) || value.length !== len) throw new Error('Format QRIS tidak valid')
    out.push([tag, value])
    i += 4 + len
  }
  return out
}

export function isValidQris(payload: string): boolean {
  const s = payload.trim()
  if (!s.startsWith('000201') || s.slice(-8, -4) !== '6304') return false
  if (crc16(s.slice(0, -4)) !== s.slice(-4).toUpperCase()) return false
  try {
    return parse(s).some(([t]) => t === '58')
  } catch {
    return false
  }
}

export function toDynamicQris(staticPayload: string, amount: number): string {
  if (!isValidQris(staticPayload)) throw new Error('QRIS toko tidak valid')
  if (!Number.isInteger(amount) || amount <= 0) throw new Error('Nominal QRIS tidak valid')
  const fields = parse(staticPayload.trim()).filter(([t]) => t !== '54' && t !== '63')
  const value = String(amount)
  const body = fields
    .flatMap(([t, v]): Array<[string, string]> => {
      if (t === '01') return [[t, '12']] // 12 = dinamis
      if (t === '58') return [['54', value], [t, v]]
      return [[t, v]]
    })
    .map(([t, v]) => `${t}${String(v.length).padStart(2, '0')}${v}`)
    .join('')
  return `${body}6304${crc16(`${body}6304`)}`
}
