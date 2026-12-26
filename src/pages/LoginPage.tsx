import { zodResolver } from '@hookform/resolvers/zod'
import { AlertCircle, CheckCircle2, Eye, EyeOff, Loader2, MailCheck, Store, WifiOff, Zap } from 'lucide-react'
import { useEffect, useState, useSyncExternalStore, type InputHTMLAttributes, type ReactNode } from 'react'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { useAuth } from '@/contexts/AuthContext'
import { isSupabaseConfigured } from '@/lib/supabase'
import { cn } from '@/lib/utils'

// -----------------------------------------------------------------------------
// Skema validasi
// -----------------------------------------------------------------------------
const loginSchema = z.object({
  email: z.string().trim().min(1, 'Email wajib diisi').email('Format email tidak valid'),
  password: z.string().min(1, 'Kata sandi wajib diisi'),
})

const registerFields = z.object({
  storeName: z.string().trim().min(2, 'Nama toko minimal 2 karakter').max(120, 'Nama toko terlalu panjang'),
  fullName: z.string().trim().min(2, 'Nama lengkap minimal 2 karakter').max(80),
  email: z.string().trim().min(1, 'Email wajib diisi').email('Format email tidak valid'),
  password: z.string().min(8, 'Kata sandi minimal 8 karakter'),
  confirm: z.string(),
})

const registerSchema = registerFields.refine((v) => v.password === v.confirm, {
  path: ['confirm'],
  message: 'Konfirmasi kata sandi tidak sama',
})

const onboardingSchema = registerFields.pick({ storeName: true, fullName: true })

type LoginValues = z.infer<typeof loginSchema>
type RegisterValues = z.infer<typeof registerSchema>
type OnboardingValues = z.infer<typeof onboardingSchema>

// -----------------------------------------------------------------------------
// UI kecil (touch-friendly: tinggi 48px)
// -----------------------------------------------------------------------------
interface FieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string
  error?: string
  trailing?: ReactNode
}

function Field({ label, error, trailing, id, className, ...props }: FieldProps) {
  const inputId = id ?? `f-${label.replace(/\s+/g, '-').toLowerCase()}`
  return (
    <div className="space-y-1.5">
      <label htmlFor={inputId} className="text-sm font-semibold">
        {label}
      </label>
      <div className="relative">
        <input
          id={inputId}
          aria-invalid={!!error}
          aria-describedby={error ? `${inputId}-err` : undefined}
          className={cn(
            'h-12 w-full rounded-xl border border-input bg-background px-4 text-base outline-none transition',
            'placeholder:text-muted-foreground/70 focus:border-ring focus:ring-2 focus:ring-ring/40',
            error && 'border-destructive focus:border-destructive focus:ring-destructive/30',
            trailing && 'pr-12',
            className,
          )}
          {...props}
        />
        {trailing && <div className="absolute inset-y-0 right-0 flex items-center pr-2">{trailing}</div>}
      </div>
      {error && (
        <p id={`${inputId}-err`} className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

function PasswordField(props: Omit<FieldProps, 'type' | 'trailing'>) {
  const [show, setShow] = useState(false)
  return (
    <Field
      {...props}
      type={show ? 'text' : 'password'}
      trailing={
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          className="flex h-9 w-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted"
          aria-label={show ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'}
        >
          {show ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
        </button>
      }
    />
  )
}

function SubmitButton({ loading, children, disabled }: { loading: boolean; children: ReactNode; disabled?: boolean }) {
  return (
    <button
      type="submit"
      disabled={loading || disabled}
      className="flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-primary text-base font-bold text-primary-foreground shadow-sm transition active:scale-[0.99] hover:opacity-95 disabled:cursor-not-allowed disabled:opacity-60"
    >
      {loading && <Loader2 className="h-5 w-5 animate-spin" aria-hidden />}
      {children}
    </button>
  )
}

function Banner({ tone, children }: { tone: 'error' | 'warning' | 'success'; children: ReactNode }) {
  const styles = {
    error: 'border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950 dark:text-red-200',
    warning: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200',
    success: 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  }[tone]
  const Icon = tone === 'success' ? CheckCircle2 : AlertCircle
  return (
    <div className={cn('flex items-start gap-2.5 rounded-xl border p-3 text-sm', styles)} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div>{children}</div>
    </div>
  )
}

const subscribeOnline = (cb: () => void) => {
  window.addEventListener('online', cb)
  window.addEventListener('offline', cb)
  return () => {
    window.removeEventListener('online', cb)
    window.removeEventListener('offline', cb)
  }
}

// -----------------------------------------------------------------------------
// Form
// -----------------------------------------------------------------------------
function LoginForm({ onError }: { onError: (m: string | null) => void }) {
  const { signIn } = useAuth()
  const [loading, setLoading] = useState(false)
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<LoginValues>({ resolver: zodResolver(loginSchema) })

  const onSubmit = handleSubmit(async (v) => {
    onError(null)
    setLoading(true)
    const res = await signIn(v.email, v.password)
    setLoading(false)
    if (!res.ok) onError(res.error ?? 'Gagal masuk.')
  })

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      <Field label="Email" type="email" autoComplete="email" inputMode="email" placeholder="nama@toko.com" error={errors.email?.message} {...register('email')} />
      <PasswordField label="Kata sandi" autoComplete="current-password" placeholder="••••••••" error={errors.password?.message} {...register('password')} />
      <SubmitButton loading={loading}>Masuk</SubmitButton>
    </form>
  )
}

function RegisterForm({ onError, onConfirmEmail }: { onError: (m: string | null) => void; onConfirmEmail: () => void }) {
  const { signUp } = useAuth()
  const [loading, setLoading] = useState(false)
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<RegisterValues>({ resolver: zodResolver(registerSchema) })

  const onSubmit = handleSubmit(async (v) => {
    onError(null)
    setLoading(true)
    const res = await signUp({ email: v.email, password: v.password, fullName: v.fullName, storeName: v.storeName })
    setLoading(false)
    if (!res.ok) onError(res.error ?? 'Pendaftaran gagal.')
    else if (res.needsEmailConfirmation) onConfirmEmail()
  })

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Nama toko" placeholder="Kopi Kilat" autoComplete="organization" error={errors.storeName?.message} {...register('storeName')} />
        <Field label="Nama lengkap (Owner)" placeholder="Budi Santoso" autoComplete="name" error={errors.fullName?.message} {...register('fullName')} />
      </div>
      <Field label="Email" type="email" autoComplete="email" inputMode="email" placeholder="nama@toko.com" error={errors.email?.message} {...register('email')} />
      <div className="grid gap-4 md:grid-cols-2">
        <PasswordField label="Kata sandi" autoComplete="new-password" placeholder="Min. 8 karakter" error={errors.password?.message} {...register('password')} />
        <PasswordField label="Ulangi kata sandi" autoComplete="new-password" placeholder="Ulangi kata sandi" error={errors.confirm?.message} {...register('confirm')} />
      </div>
      <SubmitButton loading={loading}>Daftarkan Toko Saya</SubmitButton>
      <p className="text-center text-xs text-muted-foreground">Anda otomatis menjadi Owner. Kasir &amp; Manager dapat ditambahkan setelahnya.</p>
    </form>
  )
}

function OnboardingForm({ onError }: { onError: (m: string | null) => void }) {
  const { completeOnboarding, signOut, user } = useAuth()
  const [loading, setLoading] = useState(false)
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<OnboardingValues>({ resolver: zodResolver(onboardingSchema) })

  const onSubmit = handleSubmit(async (v) => {
    onError(null)
    setLoading(true)
    const res = await completeOnboarding(v)
    setLoading(false)
    if (!res.ok) onError(res.error ?? 'Gagal membuat toko.')
  })

  return (
    <form onSubmit={onSubmit} className="space-y-4" noValidate>
      <Banner tone="success">
        Akun <b>{user?.email}</b> sudah aktif. Satu langkah lagi: buat toko pertama Anda.
      </Banner>
      <Field label="Nama toko" placeholder="Kopi Kilat" error={errors.storeName?.message} {...register('storeName')} />
      <Field label="Nama lengkap (Owner)" placeholder="Budi Santoso" error={errors.fullName?.message} {...register('fullName')} />
      <SubmitButton loading={loading}>Buat Toko</SubmitButton>
      <button type="button" onClick={() => void signOut({ force: true })} className="w-full text-center text-sm text-muted-foreground underline underline-offset-4">
        Keluar &amp; pakai akun lain
      </button>
    </form>
  )
}

// -----------------------------------------------------------------------------
// Halaman
// -----------------------------------------------------------------------------
type Mode = 'login' | 'register'

export default function LoginPage() {
  const { status, notice, clearNotice } = useAuth()
  const isOnline = useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true)
  const [mode, setMode] = useState<Mode>('login')
  const [error, setError] = useState<string | null>(null)
  const [confirmEmail, setConfirmEmail] = useState(false)

  useEffect(() => {
    setError(null)
  }, [mode])

  const onboarding = status === 'needs_store'

  return (
    <div className="grid min-h-full bg-background lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]">
      {/* Panel brand (desktop / tablet landscape) */}
      <aside className="relative hidden overflow-hidden bg-primary p-12 text-primary-foreground lg:flex lg:flex-col lg:justify-between">
        <div className="pointer-events-none absolute -right-24 -top-24 h-96 w-96 rounded-full bg-yellow-400/10 blur-3xl" aria-hidden />
        <div className="pointer-events-none absolute -bottom-32 -left-20 h-96 w-96 rounded-full bg-yellow-400/10 blur-3xl" aria-hidden />
        <div className="relative flex items-center gap-3 text-2xl font-extrabold tracking-tight">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-yellow-400 text-slate-900">
            <Zap className="h-6 w-6" fill="currentColor" aria-hidden />
          </span>
          KilatPOS
        </div>
        <div className="relative space-y-6">
          <h1 className="text-4xl font-extrabold leading-tight xl:text-5xl">
            Kasir ngebut,
            <br />
            tetap jalan walau internet mati.
          </h1>
          <ul className="space-y-3 text-lg text-primary-foreground/80">
            <li className="flex items-center gap-3"><CheckCircle2 className="h-5 w-5 text-yellow-400" aria-hidden /> Transaksi offline, otomatis sinkron saat online</li>
            <li className="flex items-center gap-3"><CheckCircle2 className="h-5 w-5 text-yellow-400" aria-hidden /> Barcode scanner &amp; printer struk thermal</li>
            <li className="flex items-center gap-3"><CheckCircle2 className="h-5 w-5 text-yellow-400" aria-hidden /> Data tiap toko terisolasi &amp; aman</li>
          </ul>
        </div>
        <p className="relative text-sm text-primary-foreground/60">© {new Date().getFullYear()} KilatPOS</p>
      </aside>

      {/* Form */}
      <main className="flex items-center justify-center p-5 sm:p-8">
        <div className={cn('w-full space-y-6', mode === 'register' && !onboarding ? 'max-w-xl' : 'max-w-md')}>
          <div className="flex items-center gap-3 text-xl font-extrabold lg:hidden">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-primary-foreground">
              <Zap className="h-5 w-5" fill="currentColor" aria-hidden />
            </span>
            KilatPOS
          </div>

          {confirmEmail ? (
            <div className="space-y-5 rounded-2xl border bg-card p-6 text-center">
              <MailCheck className="mx-auto h-12 w-12 text-emerald-600" aria-hidden />
              <h2 className="text-xl font-bold">Cek email Anda</h2>
              <p className="text-muted-foreground">
                Kami mengirim tautan konfirmasi. Setelah dikonfirmasi, masuk dengan email &amp; kata sandi Anda. Toko akan dibuat otomatis.
              </p>
              <button
                type="button"
                onClick={() => {
                  setConfirmEmail(false)
                  setMode('login')
                }}
                className="h-12 w-full rounded-xl bg-primary font-bold text-primary-foreground"
              >
                Ke halaman masuk
              </button>
            </div>
          ) : (
            <>
              <header className="space-y-1.5">
                <h2 className="text-2xl font-extrabold tracking-tight sm:text-3xl">
                  {onboarding ? 'Buat toko Anda' : mode === 'login' ? 'Selamat datang kembali' : 'Daftarkan toko baru'}
                </h2>
                <p className="text-muted-foreground">
                  {onboarding
                    ? 'Isi data toko untuk mulai berjualan.'
                    : mode === 'login'
                      ? 'Masuk untuk membuka kasir toko Anda.'
                      : 'Mulai gratis. Siap berjualan dalam hitungan menit.'}
                </p>
              </header>

              {!onboarding && (
                <div role="tablist" aria-label="Masuk atau daftar" className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
                  {(['login', 'register'] as const).map((m) => (
                    <button
                      key={m}
                      role="tab"
                      type="button"
                      aria-selected={mode === m}
                      onClick={() => setMode(m)}
                      className={cn(
                        'flex h-11 items-center justify-center gap-2 rounded-lg text-sm font-bold transition',
                        mode === m ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {m === 'register' && <Store className="h-4 w-4" aria-hidden />}
                      {m === 'login' ? 'Masuk' : 'Daftar Toko Baru'}
                    </button>
                  ))}
                </div>
              )}

              {!isSupabaseConfigured && (
                <Banner tone="warning">
                  Supabase belum dikonfigurasi. Isi <code className="font-mono">VITE_SUPABASE_URL</code> dan <code className="font-mono">VITE_SUPABASE_ANON_KEY</code>: di lokal/StackBlitz lewat file <code className="font-mono">.env</code>, di Vercel lewat Settings &gt; Environment Variables lalu Redeploy.
                </Banner>
              )}
              {!isOnline && (
                <Banner tone="warning">
                  <span className="flex items-center gap-1.5 font-semibold"><WifiOff className="h-4 w-4" aria-hidden /> Anda sedang offline.</span>
                  Masuk &amp; pendaftaran membutuhkan internet. Bila Anda sudah pernah masuk di perangkat ini, aplikasi akan terbuka otomatis tanpa login.
                </Banner>
              )}
              {notice && notice !== error && (
                <Banner tone="error">
                  <div className="flex items-start justify-between gap-3">
                    <span>{notice}</span>
                    <button type="button" onClick={clearNotice} className="text-xs underline">Tutup</button>
                  </div>
                </Banner>
              )}
              {error && <Banner tone="error">{error}</Banner>}

              {onboarding ? (
                <OnboardingForm onError={setError} />
              ) : mode === 'login' ? (
                <LoginForm onError={setError} />
              ) : (
                <RegisterForm onError={setError} onConfirmEmail={() => setConfirmEmail(true)} />
              )}
            </>
          )}
        </div>
      </main>
    </div>
  )
}
