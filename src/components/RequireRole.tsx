import type { ReactNode } from 'react'
import { ShieldAlert } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import type { UserRole } from '@/types/database'

interface RequireRoleProps {
  /** Role yang diizinkan mengakses konten. */
  allow: UserRole[]
  children: ReactNode
  /** Ditampilkan bila tidak berhak. Default: kartu "Akses ditolak". */
  fallback?: ReactNode
}

/** Proteksi tampilan berdasarkan role. (Penegakan data tetap oleh RLS di database.) */
export function RequireRole({ allow, children, fallback }: RequireRoleProps) {
  const { hasRole } = useAuth()
  if (hasRole(...allow)) return <>{children}</>
  return (
    <>
      {fallback ?? (
        <div className="mx-auto mt-16 flex max-w-sm flex-col items-center gap-3 rounded-2xl border bg-card p-8 text-center">
          <ShieldAlert className="h-10 w-10 text-destructive" aria-hidden />
          <h2 className="text-lg font-bold">Akses ditolak</h2>
          <p className="text-sm text-muted-foreground">Role Anda tidak memiliki izin untuk membuka halaman ini.</p>
        </div>
      )}
    </>
  )
}
