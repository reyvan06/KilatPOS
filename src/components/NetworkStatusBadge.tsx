import { AlertTriangle, Loader2, Wifi, WifiOff } from 'lucide-react'
import { useNetworkSync } from '@/hooks/useNetworkSync'
import { cn } from '@/lib/utils'

type Tone = 'green' | 'amber' | 'blue' | 'red'

const TONES: Record<Tone, string> = {
  green: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  amber: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-200',
  blue: 'border-sky-300 bg-sky-50 text-sky-800 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-200',
  red: 'border-red-300 bg-red-50 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-200',
}

interface NetworkStatusBadgeProps {
  className?: string
}

/**
 * Indikator koneksi & sinkronisasi untuk navbar kasir.
 *  - Hijau  : online & semua tersinkron
 *  - Kuning : offline (menampilkan jumlah transaksi tersimpan lokal) / online dengan antrean menunggu
 *  - Biru   : sedang sinkronisasi (ikon berputar)
 *  - Merah  : ada transaksi gagal sinkron / sesi perlu login ulang
 * Bisa diketuk untuk memaksa sinkronisasi saat online.
 */
export function NetworkStatusBadge({ className }: NetworkStatusBadgeProps) {
  const { isOnline, isSyncing, pendingCount, pendingShiftCount, failedCount, needsReauth, lastError, triggerSyncNow, retryFailed } =
    useNetworkSync()

  const queued = pendingCount + pendingShiftCount
  let tone: Tone
  let label: string
  let short: string
  let Icon = Wifi
  let spin = false

  if (!isOnline) {
    tone = 'amber'
    Icon = WifiOff
    label = queued > 0 ? `Offline - ${pendingCount} Transaksi Tersimpan Lokal` : 'Mode Offline'
    short = queued > 0 ? `Offline · ${pendingCount}` : 'Offline'
  } else if (isSyncing) {
    tone = 'blue'
    Icon = Loader2
    spin = true
    label = queued > 0 ? `Menyinkronkan ${pendingCount} transaksi…` : 'Menyinkronkan…'
    short = 'Sinkron…'
  } else if (needsReauth) {
    tone = 'red'
    Icon = AlertTriangle
    label = 'Login ulang untuk sinkronisasi'
    short = 'Login ulang'
  } else if (failedCount > 0) {
    tone = 'red'
    Icon = AlertTriangle
    label = `${failedCount} data gagal sinkron - ketuk untuk coba lagi`
    short = `${failedCount} gagal`
  } else if (queued > 0) {
    tone = 'amber'
    Icon = Wifi
    label = `Online - ${pendingCount} Transaksi Menunggu Sinkronisasi`
    short = `Menunggu · ${pendingCount}`
  } else {
    tone = 'green'
    label = 'Online & Tersinkronisasi'
    short = 'Online'
  }

  const onClick = () => {
    if (!isOnline || isSyncing) return
    void (failedCount > 0 ? retryFailed() : triggerSyncNow())
  }

  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!isOnline || isSyncing}
      title={lastError ?? label}
      aria-live="polite"
      aria-label={label}
      className={cn(
        'inline-flex h-10 items-center gap-2 rounded-full border px-3.5 text-sm font-semibold transition-colors',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default',
        TONES[tone],
        className,
      )}
    >
      <Icon className={cn('h-4 w-4 shrink-0', spin && 'animate-spin')} aria-hidden />
      <span className="hidden whitespace-nowrap sm:inline">{label}</span>
      <span className="whitespace-nowrap sm:hidden">{short}</span>
    </button>
  )
}
