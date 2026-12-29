import React, { useState } from 'react'
import { AlertCircle, Eye, EyeOff, Lock, Monitor, Moon, Router, ShieldCheck, Sun, User } from 'lucide-react'
import type { ThemeMode } from '../types/dashboard'

interface LoginViewProps {
  onLogin: (username: string, password: string) => Promise<{ ok: boolean; error?: string }>
  themeMode: ThemeMode
  onChangeTheme: (mode: ThemeMode) => void
  routerHost: string
}

export const LoginView: React.FC<LoginViewProps> = ({
  onLogin,
  themeMode,
  onChangeTheme,
  routerHost,
}) => {
  const [username, setUsername] = useState('root')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!username.trim()) {
      setError('Please enter a username.')
      return
    }
    setSubmitting(true)
    setError(null)
    const res = await onLogin(username.trim(), password)
    if (!res.ok) {
      setError(res.error || 'Invalid username or password.')
    }
    setSubmitting(false)
  }

  return (
    <div className="glass-canvas relative flex min-h-screen items-center justify-center px-4 py-10 text-slate-900 dark:text-slate-100">
      <div
        role="group"
        aria-label="Color theme"
        className="glass-navbar fixed top-4 right-4 flex items-center gap-0.5 rounded-xl p-1"
      >
        {(
          [
            { id: 'light', label: 'Light', icon: Sun },
            { id: 'dark', label: 'Dark', icon: Moon },
            { id: 'auto', label: 'Auto (System)', icon: Monitor },
          ] as const
        ).map((opt) => {
          const OptIcon = opt.icon
          const active = themeMode === opt.id
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => onChangeTheme(opt.id)}
              title={opt.label}
              aria-label={opt.label}
              aria-pressed={active}
              className={`flex h-8 w-8 items-center justify-center rounded-lg transition-all duration-150 ${
                active
                  ? 'bg-sky-500/15 text-sky-700 shadow-[inset_0_0_0_1px_rgba(14,165,233,0.25)] dark:bg-sky-400/18 dark:text-sky-300'
                  : 'text-slate-600 hover:bg-slate-900/[0.05] hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/[0.08] dark:hover:text-white'
              }`}
            >
              <OptIcon className="h-3.5 w-3.5" />
            </button>
          )
        })}
      </div>

      <div className="glass-panel-strong relative w-full max-w-md overflow-hidden rounded-3xl p-6 sm:p-8">
        {/* Subtle Top-Edge Specular Sheen */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-6 top-0 h-px bg-gradient-to-r from-transparent via-sky-400/55 to-transparent dark:via-sky-300/40"
        />

        <div className="flex flex-col items-center text-center">
          <div className="relative flex items-center justify-center">
            <div
              aria-hidden="true"
              className="pointer-events-none absolute -inset-2 rounded-3xl bg-sky-500/20 blur-xl dark:bg-sky-400/25"
            />
            <div className="relative flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-500 via-blue-500 to-indigo-600 text-white shadow-lg shadow-sky-500/30 ring-1 ring-inset ring-white/25">
              <Router className="h-7 w-7" />
            </div>
          </div>

          <h1 className="mt-5 text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
            OpenWrt Dashboard
          </h1>
          <p className="mt-2 inline-flex items-center gap-1.5 rounded-full border border-slate-200/85 bg-slate-100/75 px-3 py-0.5 text-[11px] font-medium text-slate-600 dark:border-white/10 dark:bg-white/[0.05] dark:text-slate-300">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
            <span>Router</span>
            <span aria-hidden="true" className="text-slate-400 dark:text-slate-500">
              ·
            </span>
            <span className="font-mono-tabular font-semibold text-slate-800 dark:text-slate-100">
              {routerHost}
            </span>
          </p>
        </div>

        <form onSubmit={handleSubmit} className="mt-7 space-y-4">
          {error && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-2xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2.5 text-xs font-medium text-rose-800 dark:text-rose-200"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          <div>
            <label
              htmlFor="login-username"
              className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              Username
            </label>
            <div className="relative">
              <User className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-500 dark:text-slate-400" />
              <input
                id="login-username"
                type="text"
                autoComplete="username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Enter username"
                className="h-11 w-full rounded-2xl border border-slate-300/85 bg-white/85 pr-4 pl-10 text-sm text-slate-900 placeholder-slate-500 outline-none transition-all duration-150 hover:border-slate-400/80 focus:border-sky-500 focus:bg-white focus:ring-2 focus:ring-sky-400/25 dark:border-white/12 dark:bg-white/[0.06] dark:text-white dark:placeholder-slate-400 dark:hover:border-white/20 dark:focus:border-sky-400/80 dark:focus:bg-white/[0.09] dark:focus:ring-sky-400/25"
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="login-password"
              className="mb-1.5 block text-xs font-semibold text-slate-700 dark:text-slate-200"
            >
              Password
            </label>
            <div className="relative">
              <Lock className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-slate-500 dark:text-slate-400" />
              <input
                id="login-password"
                type={showPassword ? 'text' : 'password'}
                autoComplete="current-password"
                autoFocus
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Enter password (leave blank if unset)"
                className="h-11 w-full rounded-2xl border border-slate-300/85 bg-white/85 pr-11 pl-10 text-sm text-slate-900 placeholder-slate-500 outline-none transition-all duration-150 hover:border-slate-400/80 focus:border-sky-500 focus:bg-white focus:ring-2 focus:ring-sky-400/25 dark:border-white/12 dark:bg-white/[0.06] dark:text-white dark:placeholder-slate-400 dark:hover:border-white/20 dark:focus:border-sky-400/80 dark:focus:bg-white/[0.09] dark:focus:ring-sky-400/25"
              />
              <button
                type="button"
                onClick={() => setShowPassword((s) => !s)}
                className="absolute top-1/2 right-2.5 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-200/70 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-slate-100"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            aria-busy={submitting}
            className="mt-2 flex h-11 w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-r from-sky-600 to-indigo-600 px-4 text-sm font-semibold text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_10px_24px_-8px_rgba(14,165,233,0.5)] transition-all duration-150 hover:from-sky-500 hover:to-indigo-500 active:scale-[0.99] disabled:cursor-not-allowed disabled:opacity-60"
          >
            <ShieldCheck className="h-4 w-4" />
            {submitting ? 'Signing in...' : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  )
}
