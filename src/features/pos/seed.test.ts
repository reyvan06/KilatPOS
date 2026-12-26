import { describe, expect, it, vi } from 'vitest'

const batches: Array<[string, Array<Record<string, unknown>>]> = []

vi.mock('@/lib/supabase', () => ({
  supabase: {
    from: (table: string) => ({
      upsert: (rows: Array<Record<string, unknown>>) => {
        batches.push([table, rows])
        const data = rows.map((r, i) => ({ ...r, id: `${table}-${i}` }))
        const result = Promise.resolve({ data, error: null })
        return Object.assign(result, { select: () => result })
      },
    }),
  },
}))
vi.mock('@/services/syncEngine', () => ({ syncEngine: { syncNow: () => Promise.resolve() } }))

import { seedDemoProducts } from '@/features/pos/service'

describe('seedDemoProducts', () => {
  it('setiap bulk upsert memakai kolom yang seragam dan tanpa nilai kosong', async () => {
    await seedDemoProducts('store-1')
    expect(batches.map(([t]) => t)).toEqual(['categories', 'products', 'product_variants', 'product_barcodes'])
    for (const [table, rows] of batches) {
      const columns = Object.keys(rows[0]!).sort()
      for (const row of rows) {
        expect(Object.keys(row).sort(), table).toEqual(columns)
        expect(Object.values(row).every((v) => v !== null && v !== undefined), table).toBe(true)
      }
    }
  })
})
