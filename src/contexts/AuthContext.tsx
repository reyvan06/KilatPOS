import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  clearAllLocalData,
  clearAuthCache,
  clearTenantCache,
  countUnsynced,
  db,
  readAuthCache,
  writeAuthCache,
} from '@/lib/db'
import { supabase } from '@/lib/supabase'
import { syncEngine } from '@/services/syncEngine'
import type { ProfileRow, StoreRow, UserRole } from '@/types/database'
import { can as roleCan } from '@/types/roles'

// -----------------------------------------------------------------------------
// Tipe
// -----------------------------------------------------------------------------
export type AuthStatus =
  | 'loading' // memeriksa sesi
  | 'authenticated' // login + profil toko lengkap (bisa dari cache offline)
  | 'unauthenticated' // belum login
  | 'needs_store' // sudah login (Auth) tetapi belum punya toko => onboarding

export interface AuthUser {
  id: string
  email: string | null
}

export interface ActionResult {
  ok: boolean
  error?: string
}

export interface RegisterResult extends ActionResult {
  /** true bila Supabase mengharuskan konfirmasi email sebelum bisa login. */
  needsEmailConfirmation?: boolean
}

export interface SignOutResult extends ActionResult {
  /** Jumlah data offline yang belum tersinkron (bila logout ditolak karena itu). */
  pending?: number
}

interface AuthState {
  status: AuthStatus
  user: AuthUser | null
  profile: ProfileRow | null
  store: StoreRow | null
  /** true = berjalan memakai cache lokal karena server tidak terjangkau. */
  isOfflineSession: boolean
  notice: string | null
}

export interface AuthContextValue extends AuthState {
  role: UserRole | null
  isOwner: boolean
  isManager: boolean
  isCashier: boolean
  /** Cek apakah role saat ini termasuk salah satu role yang diberikan. */
  hasRole: (...roles: UserRole[]) => boolean
  /** Cek izin berdasarkan matriks role (lihat ROLE_PERMISSIONS). Penegakan sebenarnya di RLS. */
  can: (permission: string) => boolean
  signIn: (email: string, password: string) => Promise<ActionResult>
  signUp: (input: { email: string; password: string; fullName: string; storeName: string }) => Promise<RegisterResult>
  /** Lengkapi akun yang sudah login tetapi belum punya toko. */
  completeOnboarding: (input: { storeName: string; fullName: string }) => Promise<ActionResult>
  signOut: (opts?: { force?: boolean }) => Promise<SignOutResult>
  /** Muat ulang profil & toko dari server (mis. setelah role diubah). */
  refreshAccount: () => Promise<void>
  clearNotice: () => void
}

const INITIAL: AuthState = {
  status: 'loading',
  user: null,
  profile: null,
  store: null,
  isOfflineSession: false,
  notice: null,
}

const PENDING_REGISTRATION_KEY = 'kilatpos:pending_registration'

interface PendingRegistration {
  storeName: string
  fullName: string
}

const readPendingRegistration = (): PendingRegistration | null => {
  try {
    const raw = localStorage.getItem(PENDING_REGISTRATION_KEY)
    return raw ? (JSON.parse(raw) as PendingRegistration) : null
  } catch {
    return null
  }
}
const writePendingRegistration = (v: PendingRegistration) => {
  try {
    localStorage.setItem(PENDING_REGISTRATION_KEY, JSON.stringify(v))
  } catch {
    /* storage penuh / diblokir: abaikan, user akan melihat layar onboarding */
  }
}
const clearPendingRegistration = () => {
  try {
    localStorage.removeItem(PENDING_REGISTRATION_KEY)
  } catch {
    /* abaikan */
  }
}

/** Terjemahkan error Supabase Auth ke bahasa Indonesia. */
export function friendlyAuthError(message: string): string {
  const m = message.toLowerCase()
  if (m.includes('invalid login credentials')) return 'Email atau kata sandi salah.'
  if (m.includes('email not confirmed')) return 'Email belum dikonfirmasi. Cek kotak masuk email Anda.'
  if (m.includes('user already registered') || m.includes('already been registered')) return 'Email ini sudah terdaftar. Silakan masuk.'
  if (m.includes('password should be at least')) return 'Kata sandi terlalu pendek.'
  if (m.includes('rate limit') || m.includes('too many')) return 'Terlalu banyak percobaan. Coba lagi beberapa saat.'
  if (m.includes('failed to fetch') || m.includes('network')) return 'Tidak dapat terhubung ke server. Periksa koneksi internet.'
  if (m.includes('signups not allowed')) return 'Pendaftaran akun baru dinonaktifkan di Supabase.'
  return message
}

/** Pesan error database yang ramah untuk masalah setup yang umum. */
function friendlyDbError(message: string): string {
  if (/permission denied/i.test(message)) {
    return 'Akses database ditolak. Jalankan supabase/migrations/0003_table_grants.sql di Supabase SQL Editor (lihat docs/SUPABASE_SETUP.md).'
  }
  if (/relation .* does not exist|could not find the table/i.test(message)) {
    return 'Tabel database belum ada. Jalankan migrasi 0001, 0002, lalu 0003 di Supabase SQL Editor.'
  }
  return message
}

type AccountResult =
  | { kind: 'ok'; profile: ProfileRow; store: StoreRow }
  | { kind: 'no_profile' }
  | { kind: 'network_error' }
  | { kind: 'error'; message: string }

async function fetchAccount(userId: string): Promise<AccountResult> {
  const { data: profile, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle()
  if (error) return error.code ? { kind: 'error', message: friendlyDbError(error.message) } : { kind: 'network_error' }
  if (!profile) return { kind: 'no_profile' }

  const { data: store, error: storeErr } = await supabase.from('stores').select('*').eq('id', profile.store_id).maybeSingle()
  if (storeErr) return storeErr.code ? { kind: 'error', message: friendlyDbError(storeErr.message) } : { kind: 'network_error' }
  if (!store) return { kind: 'error', message: 'Data toko tidak ditemukan atau Anda tidak memiliki akses.' }
  return { kind: 'ok', profile, store }
}

// -----------------------------------------------------------------------------
// Context
// -----------------------------------------------------------------------------
const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>(INITIAL)
  const stateRef = useRef(state)
  stateRef.current = state
  /** Mencegah balapan antar pemanggilan loadAccount (hanya hasil terbaru yang dipakai). */
  const loadSeq = useRef(0)

  const patch = useCallback((p: Partial<AuthState>) => setState((s) => ({ ...s, ...p })), [])

  /** Terapkan akun yang valid: simpan ke cache offline & state. */
  const applyAccount = useCallback(async (user: AuthUser, profile: ProfileRow, store: StoreRow, offline: boolean) => {
    if (!offline) {
      // Ganti toko/akun di perangkat yang sama => buang cache master data toko lama.
      const cached = await readAuthCache()
      if (cached && cached.store.id !== store.id) await clearTenantCache()
      await writeAuthCache({ user_id: user.id, email: user.email, profile, store })
      await db.store_settings.put(store)
    }
    setState((s) => ({ ...s, status: 'authenticated', user, profile, store, isOfflineSession: offline, notice: null }))
  }, [])

  /**
   * Muat profil + toko untuk user yang punya sesi Supabase.
   * Bila server tidak terjangkau, jatuh ke cache lokal (mode offline).
   */
  const loadAccount = useCallback(
    async (user: AuthUser): Promise<ActionResult> => {
      const seq = ++loadSeq.current
      const result = await fetchAccount(user.id)
      if (seq !== loadSeq.current) return { ok: true } // ada pemanggilan yang lebih baru

      if (result.kind === 'ok') {
        if (!result.profile.is_active) {
          await supabase.auth.signOut({ scope: 'local' })
          await clearAuthCache()
          patch({
            status: 'unauthenticated', user: null, profile: null, store: null, isOfflineSession: false,
            notice: 'Akun Anda dinonaktifkan oleh Owner toko.',
          })
          return { ok: false, error: 'Akun dinonaktifkan.' }
        }
        clearPendingRegistration()
        await applyAccount(user, result.profile, result.store, false)
        return { ok: true }
      }

      if (result.kind === 'no_profile') {
        // Akun Auth ada tetapi belum punya toko. Selesaikan pendaftaran yang tertunda (konfirmasi email) bila ada.
        const pending = readPendingRegistration()
        if (pending) {
          const { error } = await supabase.rpc('create_store_with_owner', {
            p_store_name: pending.storeName,
            p_full_name: pending.fullName,
          })
          if (!error) {
            clearPendingRegistration()
            return loadAccount(user)
          }
          if (error.code) clearPendingRegistration() // gagal permanen => tampilkan onboarding manual
        }
        patch({ status: 'needs_store', user, profile: null, store: null, isOfflineSession: false })
        return { ok: true }
      }

      if (result.kind === 'network_error') {
        const cached = await readAuthCache()
        if (cached && cached.user_id === user.id) {
          await applyAccount({ id: cached.user_id, email: cached.email }, cached.profile, cached.store, true)
          return { ok: true }
        }
        patch({ status: 'unauthenticated', notice: 'Tidak dapat terhubung ke server. Login pertama kali membutuhkan internet.' })
        return { ok: false, error: 'Tidak dapat terhubung ke server.' }
      }

      patch({ status: 'unauthenticated', notice: result.message })
      return { ok: false, error: result.message }
    },
    [applyAccount, patch],
  )

  /** Verifikasi sesi yang tersimpan (saat aplikasi dibuka / kembali online). */
  const verifySession = useCallback(async () => {
    const { data, error } = await supabase.auth.getSession()

    if (data.session) {
      const u = data.session.user
      await loadAccount({ id: u.id, email: u.email ?? null })
      return
    }

    const cached = await readAuthCache()
    // Error saat membaca/refresh sesi ATAU sedang offline => percayai cache (mode offline).
    if (cached && (error || !navigator.onLine)) {
      await applyAccount({ id: cached.user_id, email: cached.email }, cached.profile, cached.store, true)
      return
    }

    // Online dan memang tidak ada sesi => harus login.
    if (cached) await clearAuthCache()
    setState((s) => ({ ...s, status: 'unauthenticated', user: null, profile: null, store: null, isOfflineSession: false }))
  }, [applyAccount, loadAccount])

  // --- Inisialisasi: tampilkan cache lebih dulu agar kasir bisa langsung bekerja, lalu verifikasi ----
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const cached = await readAuthCache()
      if (cached && !cancelled && stateRef.current.status === 'loading') {
        setState((s) => ({
          ...s,
          status: 'authenticated',
          user: { id: cached.user_id, email: cached.email },
          profile: cached.profile,
          store: cached.store,
          isOfflineSession: !navigator.onLine,
        }))
      }
      if (!cancelled) await verifySession()
    })()

    // Hanya tangani SIGNED_OUT di sini (mis. refresh token dicabut). Alur login ditangani langsung oleh signIn/signUp.
    const { data: sub } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        setTimeout(() => {
          void clearAuthCache()
          setState((s) => ({ ...s, status: 'unauthenticated', user: null, profile: null, store: null, isOfflineSession: false }))
        }, 0)
      }
    })

    // Kembali online: validasi ulang sesi & perbarui profil/role dari server.
    const onOnline = () => {
      if (stateRef.current.status === 'authenticated' || stateRef.current.status === 'needs_store') void verifySession()
    }
    window.addEventListener('online', onOnline)

    return () => {
      cancelled = true
      sub.subscription.unsubscribe()
      window.removeEventListener('online', onOnline)
    }
  }, [verifySession])

  // --- Jalankan sync engine selama ada sesi toko yang aktif ---------------------------------
  const storeId = state.profile?.store_id
  const profileId = state.profile?.id
  const authed = state.status === 'authenticated'
  useEffect(() => {
    if (!authed || !storeId || !profileId) return
    syncEngine.start({ storeId, userId: profileId })
    return () => syncEngine.stop()
  }, [authed, storeId, profileId])

  // --- Aksi ------------------------------------------------------------------------------------------
  const signIn = useCallback<AuthContextValue['signIn']>(
    async (email, password) => {
      if (!navigator.onLine) return { ok: false, error: 'Login membutuhkan koneksi internet.' }
      const { data, error } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
      if (error || !data.user) return { ok: false, error: friendlyAuthError(error?.message ?? 'Gagal masuk.') }
      return loadAccount({ id: data.user.id, email: data.user.email ?? null })
    },
    [loadAccount],
  )

  const completeOnboarding = useCallback<AuthContextValue['completeOnboarding']>(
    async ({ storeName, fullName }) => {
      const { error } = await supabase.rpc('create_store_with_owner', { p_store_name: storeName.trim(), p_full_name: fullName.trim() })
      if (error) return { ok: false, error: friendlyAuthError(error.message) }
      clearPendingRegistration()
      const user = stateRef.current.user
      if (!user) return { ok: false, error: 'Sesi tidak ditemukan. Silakan masuk kembali.' }
      return loadAccount(user)
    },
    [loadAccount],
  )

  const signUp = useCallback<AuthContextValue['signUp']>(
    async ({ email, password, fullName, storeName }) => {
      if (!navigator.onLine) return { ok: false, error: 'Pendaftaran membutuhkan koneksi internet.' }
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
        options: { data: { full_name: fullName.trim() } },
      })
      if (error) return { ok: false, error: friendlyAuthError(error.message) }

      if (!data.session || !data.user) {
        // Konfirmasi email aktif: simpan niat pendaftaran, selesaikan otomatis setelah login pertama.
        writePendingRegistration({ storeName: storeName.trim(), fullName: fullName.trim() })
        return { ok: true, needsEmailConfirmation: true }
      }

      patch({ user: { id: data.user.id, email: data.user.email ?? null } })
      const created = await supabase.rpc('create_store_with_owner', {
        p_store_name: storeName.trim(),
        p_full_name: fullName.trim(),
      })
      if (created.error) {
        // Akun sudah dibuat; arahkan ke layar onboarding agar bisa mencoba lagi tanpa mendaftar ulang.
        writePendingRegistration({ storeName: storeName.trim(), fullName: fullName.trim() })
        await loadAccount({ id: data.user.id, email: data.user.email ?? null })
        return { ok: false, error: `Akun dibuat, tetapi toko gagal dibuat: ${created.error.message}` }
      }
      return loadAccount({ id: data.user.id, email: data.user.email ?? null })
    },
    [loadAccount, patch],
  )

  const signOut = useCallback<AuthContextValue['signOut']>(async (opts) => {
    const storeId_ = stateRef.current.profile?.store_id
    const pending = await countUnsynced(storeId_)
    if (pending > 0 && !opts?.force) {
      return { ok: false, pending, error: `Masih ada ${pending} data offline yang belum tersinkron.` }
    }
    syncEngine.stop()
    // scope 'local' = tidak memerlukan internet; sesi di perangkat ini dihapus.
    await supabase.auth.signOut({ scope: navigator.onLine ? 'global' : 'local' }).catch(() => undefined)
    clearPendingRegistration()
    if (opts?.force) await clearAllLocalData()
    else {
      await clearAuthCache()
      await clearTenantCache()
    }
    setState({ ...INITIAL, status: 'unauthenticated' })
    return { ok: true }
  }, [])

  const refreshAccount = useCallback(async () => {
    const user = stateRef.current.user
    if (user && navigator.onLine) await loadAccount(user)
  }, [loadAccount])

  const clearNotice = useCallback(() => patch({ notice: null }), [patch])

  const value = useMemo<AuthContextValue>(() => {
    const role = state.profile?.role ?? null
    return {
      ...state,
      role,
      isOwner: role === 'owner',
      isManager: role === 'manager',
      isCashier: role === 'cashier',
      hasRole: (...roles) => !!role && roles.includes(role),
      can: (permission) => roleCan(role, permission),
      signIn,
      signUp,
      completeOnboarding,
      signOut,
      refreshAccount,
      clearNotice,
    }
  }, [state, signIn, signUp, completeOnboarding, signOut, refreshAccount, clearNotice])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth harus dipakai di dalam <AuthProvider>')
  return ctx
}
