import type { ButtonHTMLAttributes } from 'react'
import { cn } from '@/lib/utils'

type Variant = 'primary' | 'outline' | 'ghost' | 'danger'
const VARIANTS: Record<Variant, string> = {
  primary: 'bg-primary text-primary-foreground hover:opacity-90',
  outline: 'border border-input bg-card hover:bg-muted',
  ghost: 'hover:bg-muted',
  danger: 'border border-destructive/40 text-destructive hover:bg-destructive/10',
}

export function Button({ variant = 'primary', className, type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant }) {
  return (
    <button
      type={type}
      className={cn('inline-flex h-12 items-center justify-center gap-2 rounded-xl px-4 font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40', VARIANTS[variant], className)}
      {...props}
    />
  )
}

export const inputClass = 'h-12 w-full rounded-xl border border-input bg-card px-4 outline-none focus:ring-2 focus:ring-ring'

/** Input nominal Rupiah: hanya angka, ditampilkan dengan pemisah ribuan. */
export function MoneyInput({ value, onChange, label, autoFocus }: { value: number | null; onChange: (v: number | null) => void; label: string; autoFocus?: boolean }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-semibold">{label}</span>
      <input
        inputMode="numeric"
        autoFocus={autoFocus}
        className={cn(inputClass, 'text-right text-2xl font-extrabold tabular-nums')}
        value={value === null ? '' : value.toLocaleString('id-ID')}
        placeholder="0"
        onChange={(e) => {
          const digits = e.target.value.replace(/\D/g, '').slice(0, 12)
          onChange(digits === '' ? null : Number(digits))
        }}
      />
    </label>
  )
}
