import { isSupabaseConfigured, env } from '@/lib/env'

export default function App() {
  return (
    <main className="flex min-h-full items-center justify-center bg-primary p-6 text-primary-foreground">
      <div className="max-w-md text-center">
        <h1 className="text-4xl font-extrabold tracking-tight">⚡ {env.appName}</h1>
        <p className="mt-3 text-lg opacity-90">Tahap 1 selesai: pondasi proyek &amp; skema database siap.</p>
        <p className="mt-6 rounded-lg bg-background/10 p-3 text-sm">
          Supabase: {isSupabaseConfigured ? '✅ terkonfigurasi' : '⚠️ belum dikonfigurasi (isi file .env)'}
        </p>
      </div>
    </main>
  )
}
