import { Loader2, LogOut, Store as StoreIcon } from 'lucide-react'
import { useState } from 'react'
import { Toaster } from 'sonner'
import { NetworkStatusBadge } from '@/components/NetworkStatusBadge'
import { AuthProvider, useAuth } from '@/contexts/AuthContext'
import LoginPage from '@/pages/LoginPage'
import PosPage from '@/pages/PosPage'

function Splash() {
  return (
    <div className="flex h-full items-center justify-center bg-primary text-primary-foreground">
      <Loader2 className="h-8 w-8 animate-spin" aria-label="Memuat" />
    </div>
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
    <div className="flex h-full flex-col bg-background">
      <header className="bg-primary text-primary-foreground flex items-center justify-between gap-3 border-b border-primary-foreground/10 px-4 py-3">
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

      {logoutMsg && <p className="px-4 py-2 text-sm font-semibold text-destructive">{logoutMsg}</p>}
      <PosPage />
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
      <Toaster position="bottom-left" richColors duration={1800} />
    </AuthProvider>
  )
}
