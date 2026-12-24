import { Loader2, LogOut, Store as StoreIcon } from 'lucide-react'
import { useState } from 'react'
import { NetworkStatusBadge } from '@/components/NetworkStatusBadge'
import { AuthProvider, useAuth } from '@/contexts/AuthContext'
import { buildTransactionPayload, enqueueTransaction } from '@/lib/db'
import LoginPage from '@/pages/LoginPage'
import { syncEngine } from '@/services/syncEngine'

function Splash() {
  return (
    <div className="flex h-full items-center justify-center bg-primary text-primary-foreground">
      <Loader2 className="h-8 w-8 animate-spin" aria-label="Memuat" />
    </div>
  )
}

/** Panel uji sinkronisasi - hanya tampil saat `npm run dev`. Dihapus/diganti layar kasir di Tahap 3. */
function DevSyncPanel() {
  const { profile, store } = useAuth()
  const [msg, setMsg] = useState<string | null>(null)
  if (!import.meta.env.DEV || !profile || !store) return null

  const addDummy = async () => {
    const invoiceNo = `DEV-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}-${Math.floor(Math.random() * 1000)}`
    const payload = buildTransactionPayload({
      storeId: store.id,
      cashierId: profile.id,
      shiftId: null,
      invoiceNo,
      items: [{ product_id: null, product_name: 'Item uji sinkronisasi', quantity: 1, unit_price: 1000 }],
      payments: [{ method: 'cash', amount: 1000 }],
      note: 'Transaksi uji dari DevSyncPanel',
    })
    await enqueueTransaction(payload)
    setMsg(`Antrean dibuat: ${invoiceNo}`)
    void syncEngine.syncNow()
  }

  return (
    <section className="mt-8 w-full max-w-md rounded-2xl border border-dashed border-primary-foreground/30 p-4 text-left text-sm">
      <h2 className="font-bold">🧪 Uji Sinkronisasi (dev only)</h2>
      <p className="mt-1 text-primary-foreground/80">
        Matikan jaringan (DevTools &gt; Network &gt; Offline), buat beberapa transaksi uji, lalu nyalakan kembali dan lihat badge berubah &amp; antrean terkirim.
      </p>
      <button onClick={() => void addDummy()} className="mt-3 h-11 rounded-xl bg-yellow-400 px-4 font-bold text-slate-900">
        + Buat transaksi uji
      </button>
      {msg && <p className="mt-2 text-xs text-primary-foreground/80">{msg}</p>}
    </section>
  )
}

function Shell() {
  const { profile, store, role, isOfflineSession, signOut } = useAuth()
  const [logoutMsg, setLogoutMsg] = useState<string | null>(null)

  const onLogout = async () => {
    const res = await signOut()
    if (!res.ok && res.pending) {
      const sure = window.confirm(`${res.error}\n\nKeluar sekarang akan MENGHAPUS data tersebut. Lanjutkan?`)
      if (sure) await signOut({ force: true })
      else setLogoutMsg('Logout dibatalkan. Sambungkan internet agar data tersinkron dulu.')
    }
  }

  return (
    <div className="flex h-full flex-col bg-primary text-primary-foreground">
      <header className="flex items-center justify-between gap-3 border-b border-primary-foreground/10 px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <StoreIcon className="h-5 w-5 shrink-0 text-yellow-400" aria-hidden />
          <div className="min-w-0">
            <p className="truncate font-bold leading-tight">{store?.name}</p>
            <p className="truncate text-xs text-primary-foreground/70">
              {profile?.full_name || 'Pengguna'} · {role}
              {isOfflineSession && ' · sesi offline'}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <NetworkStatusBadge />
          <button onClick={() => void onLogout()} className="flex h-10 w-10 items-center justify-center rounded-full border border-primary-foreground/20 hover:bg-primary-foreground/10" aria-label="Keluar">
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </header>

      <main className="flex flex-1 flex-col items-center justify-center p-6 text-center">
        <h1 className="text-3xl font-extrabold tracking-tight">⚡ KilatPOS</h1>
        <p className="mt-2 text-primary-foreground/80">Tahap 2 aktif: autentikasi multi-tenant &amp; sinkronisasi offline.</p>
        {logoutMsg && <p className="mt-3 text-sm text-yellow-300">{logoutMsg}</p>}
        <DevSyncPanel />
      </main>
    </div>
  )
}

function Gate() {
  const { status } = useAuth()
  if (status === 'loading') return <Splash />
  if (status === 'authenticated') return <Shell />
  return <LoginPage />
}

export default function App() {
  return (
    <AuthProvider>
      <Gate />
    </AuthProvider>
  )
}
