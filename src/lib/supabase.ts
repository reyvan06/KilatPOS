import { createClient } from '@supabase/supabase-js'
import type { Database } from '@/types/database'

const url = import.meta.env.VITE_SUPABASE_URL
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

/** false bila .env belum diisi / masih placeholder. Dipakai UI untuk menampilkan peringatan. */
export const isSupabaseConfigured =
  Boolean(url) && Boolean(anonKey) && !String(url).includes('YOUR-PROJECT-REF') && !String(anonKey).startsWith('YOUR-')

if (!isSupabaseConfigured) {
  console.warn('[KilatPOS] VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY belum diisi. Salin .env.example ke .env.')
}

/**
 * Client tunggal Supabase untuk seluruh aplikasi.
 * - Sesi disimpan di localStorage dan di-refresh otomatis (penting untuk sesi kasir yang panjang).
 * - Saat belum dikonfigurasi, memakai URL placeholder agar aplikasi tetap bisa render halaman peringatan.
 */
export const supabase = createClient<Database>(
  isSupabaseConfigured ? url : 'http://127.0.0.1:54321',
  isSupabaseConfigured ? anonKey : 'not-configured',
  {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: false,
      storageKey: 'kilatpos-auth',
    },
    realtime: { params: { eventsPerSecond: 10 } },
  },
)
