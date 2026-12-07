/* ─────────────────────────────────────────────────────────────────────────────
 * /auth — sign in, sign up and "forgot password", chrome-free.
 *
 * The mode lives in the URL (`?mode=signup`, `?mode=forgot`), not in component
 * state: the landing's primary CTA links straight to `?mode=signup`, and making
 * the URL the single source of truth is what makes that link, the toggle, the
 * back button and a pasted link all agree. Toggling replaces the history entry
 * rather than pushing, so Back still leaves the auth page.
 *
 * NOTHING here calls the app's API. AppShell renders this route without the nav
 * (lib/landingRoute.ts) precisely because a nav would mount ProfileChip, whose
 * overview query 401s while signed out → handle401 → location.assign('/auth') →
 * reload → 401 … the loop this page must never resurrect. There is deliberately
 * no "already signed in, bounce to /series" redirect for the same reason: a
 * stale-but-present session would turn that bounce back into a loop.
 * ───────────────────────────────────────────────────────────────────────────── */
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { supabase, isCloudMode } from '../lib/supabase'
import { safeNextPath } from '../lib/landingRoute'
import {
  PASSWORD_MIN_LENGTH,
  emailProblem,
  friendlyAuthError,
  passwordProblem,
} from '../lib/authErrors'
import { AuthCard, AuthPage, CTA_GHOST, SubmitButton } from './auth/authUi'
import { useRefocusOnFailure } from './auth/useRefocusOnFailure'
import { Field } from '../components/ui/Field'
import { FormAlert } from '../components/ui/FormAlert'
import { StatusPanel } from '../components/ui/StatusPanel'
import { signInWithPasswordBounded, signUpBounded, resetPasswordForEmailBounded } from '../lib/authSession'
import { usePageMeta } from '../lib/seo'

type Mode = 'signin' | 'signup' | 'forgot'

/** Absolute URL for a route in this deploy — Supabase needs one for redirectTo. */
function appUrl(path: string): string {
  return `${window.location.origin}${import.meta.env.BASE_URL}${path.replace(/^\/+/, '')}`
}

// UXC-06: a bare "Sign in" or "Create your account" tells nobody why they
// landed here. When `next` points somewhere this app can name, the heading
// says so instead — the same courtesy /authorize already pays for OAuth.
// Anything not in this short list (a card page, a set, a deep list) falls
// back to the generic copy; guessing a label for an arbitrary path is worse
// than not trying.
function destinationLabel(next: string | null): string | null {
  if (!next) return null
  const path = next.split(/[?#]/)[0]
  if (path === '/lists' || path.startsWith('/lists/')) return 'your lists'
  if (path === '/decks' || path.startsWith('/decks/')) return 'your decks'
  if (path === '/insights') return 'your insights'
  if (path === '/profile' || path.startsWith('/u/')) return 'your profile'
  return null
}

export function Auth() {
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as { mode?: 'signup' | 'forgot'; next?: string }
  const mode: Mode = search.mode === 'signup' ? 'signup' : search.mode === 'forgot' ? 'forgot' : 'signin'
  // Where sign-in (and sign-up confirmation, and password reset) lands.
  // Only ever a same-origin, path-only string — validated again here (not
  // just trusted from the route's own validateSearch) because this is the
  // value about to drive a real navigation. SEC-05: `safeNextPath` is the
  // one place that check happens; nothing here re-implements it.
  const next = safeNextPath(search.next)

  // Named for the form on screen; never indexed, as a sign-in form is not a
  // page anybody searches for.
  usePageMeta({
    title: mode === 'signup' ? 'Create your account' : mode === 'forgot' ? 'Reset your password' : 'Sign in',
    noindex: true,
  })

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [emailError, setEmailError] = useState<string | null>(null)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [done, setDone] = useState<'signup' | 'forgot' | null>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const refocus = useRefocusOnFailure(formRef)

  // Switching tabs must not carry the previous attempt's failure with it.
  useEffect(() => {
    setFormError(null)
    setEmailError(null)
    setPasswordError(null)
    setDone(null)
  }, [mode])

  // Renamed param (not `next`) on purpose — this `next` would shadow the
  // outer redirect target, which is exactly the kind of mix-up that made
  // toggling sign in ⇄ sign up drop it in the first place (UXC-06).
  function goTo(toMode: Mode) {
    navigate({
      to: '/auth',
      search: { ...(toMode === 'signin' ? {} : { mode: toMode }), ...(next ? { next } : {}) },
      replace: true,
    })
  }

  // A11Y-10: this is the only `role="tablist"`/`role="tab"` pair in the app —
  // everywhere else (Tabs.tsx) deliberately uses plain buttons with no ARIA
  // tab role, because that makes no promise it doesn't keep. Here the roles
  // DO make a promise (a screen reader announces "tab 1 of 2"), so it has to
  // be kept: arrow keys move both selection and focus between the two tabs,
  // matching the ARIA APG tabs pattern, rather than dropping the roles —
  // Auth is the one place in this codebase actually shaped like tabs (one
  // tabpanel below, exactly one of two headings selected).
  const tabRefs = useRef<Partial<Record<'signin' | 'signup', HTMLButtonElement | null>>>({})
  function onTabKeyDown(e: KeyboardEvent<HTMLButtonElement>, current: 'signin' | 'signup') {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const next = current === 'signin' ? 'signup' : 'signin'
    goTo(next)
    tabRefs.current[next]?.focus()
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault()
    if (loading) return

    // Validate before spending a round-trip (and before burning an email send).
    const emailIssue = emailProblem(email)
    const passwordIssue = mode === 'forgot' ? null : mode === 'signup' ? passwordProblem(password) : password ? null : 'Enter your password.'
    setEmailError(emailIssue)
    setPasswordError(passwordIssue)
    setFormError(null)
    if (emailIssue || passwordIssue) {
      refocus()
      return
    }

    setLoading(true)
    try {
      const address = email.trim()
      if (mode === 'signin') {
        const { error } = await signInWithPasswordBounded(address, password)
        if (error) throw error
        // A full navigation (not the router) when `next` leaves this route
        // tree — /authorize is a real destination but not one this sign-in
        // form needs typed route knowledge of.
        if (next) window.location.assign(next)
        else navigate({ to: '/series' })
      } else if (mode === 'signup') {
        // UXC-06: confirming the email is itself a sign-in (GoTrue mints a
        // session and redirects here with it in the URL), so it needs the
        // same destination sign-in does. `emailRedirectTo` is a per-call
        // parameter, not a Supabase project setting (AGENTS.md B9) — the
        // project's redirect allow-list is the wildcard
        // `https://deckpal.app/**` (DECISIONS 2026-08-10), which already
        // covers this query string with no infra change. Landing straight on
        // `next` (rather than bouncing through `/auth` again) means a dead
        // or already-used link degrades to AuthGuard's own `next`-preserving
        // redirect back to sign-in — never a silent drop of the destination.
        const { error } = await signUpBounded(address, password, {
          emailRedirectTo: appUrl(next ?? '/series'),
        })
        if (error) throw error
        // With email confirmation on, Supabase deliberately returns the same
        // shape whether or not the address is already taken (account-existence
        // obfuscation), so the success copy has to cover both cases honestly
        // rather than claiming an email is always on its way.
        setDone('signup')
      } else {
        const { error } = await resetPasswordForEmailBounded(address, {
          // `next` rides along as `/auth/reset`'s own `next` search param —
          // same allow-list coverage as above — so "set a new password"
          // can hand it to the same destination once the password is saved.
          redirectTo: appUrl(next ? `auth/reset?next=${encodeURIComponent(next)}` : 'auth/reset'),
        })
        if (error) throw error
        setDone('forgot')
      }
    } catch (err: unknown) {
      setFormError(friendlyAuthError(err))
      refocus()
    } finally {
      setLoading(false)
    }
  }

  // A <Link to="/auth"> would be a no-op from `?mode=signup` — same route, and
  // the success panel would just sit there. Driving the mode change through
  // goTo() is what clears `done` (via the effect above).
  const backToSignIn = (
    <button type="button" onClick={() => goTo('signin')} className={CTA_GHOST}>
      Back to sign in
    </button>
  )

  if (done === 'signup') {
    return (
      <AuthPage>
        <StatusPanel icon="mail" title="Check your email" actions={backToSignIn}>
          <p>
            We sent a confirmation link to <span className="font-semibold text-text-primary">{email.trim()}</span>.
            Open it to activate your account, then sign in.
          </p>
          <p className="mt-[10px] text-[14px] text-text-muted">
            Nothing in your inbox after a minute? Check spam. If an account already exists for this address, no
            new email is sent — sign in instead, or reset your password.
          </p>
        </StatusPanel>
      </AuthPage>
    )
  }

  if (done === 'forgot') {
    return (
      <AuthPage>
        <StatusPanel icon="mail" title="Reset link sent" actions={backToSignIn}>
          <p>
            If an account exists for <span className="font-semibold text-text-primary">{email.trim()}</span>,
            a password reset link is on its way. It is valid for one hour.
          </p>
          <p className="mt-[10px] text-[14px] text-text-muted">
            Check spam before requesting another — DeckPal can only send a couple of emails an hour, so a
            second request may be throttled.
          </p>
        </StatusPanel>
      </AuthPage>
    )
  }

  if (mode === 'forgot') {
    return (
      <AuthPage>
        <AuthCard
          title="Reset your password"
          subtitle="Enter the email you signed up with and we'll send you a link to set a new password."
        >
          <form ref={formRef} onSubmit={handleSubmit} noValidate>
            {formError && <FormAlert kind="error">{formError}</FormAlert>}
            <Field
              label="Email"
              type="email"
              inputMode="email"
              autoComplete="email"
              autoFocus
              placeholder="trainer@example.com"
              value={email}
              disabled={loading}
              error={emailError}
              onChange={(e) => {
                setEmail(e.target.value)
                if (emailError) setEmailError(null)
              }}
            />
            <div className="mt-[6px]">
              <SubmitButton loading={loading}>{loading ? 'Sending…' : 'Send reset link'}</SubmitButton>
            </div>
          </form>
          <button
            type="button"
            onClick={() => goTo('signin')}
            className="mt-[16px] block w-full text-center text-[14px] font-semibold text-text-secondary hover:text-link"
          >
            Back to sign in
          </button>
        </AuthCard>
      </AuthPage>
    )
  }

  const isSignup = mode === 'signup'
  const destination = destinationLabel(next)
  return (
    <AuthPage>
      <AuthCard
        title={isSignup ? 'Create your account' : destination ? `Sign in to see ${destination}` : 'Welcome back'}
        subtitle={
          isSignup
            ? 'Free, open source, and your collection stays private.'
            : 'Sign in to pick up where you left off.'
        }
      >
        {/* Mode toggle — the current tab is the raised, filled one. */}
        <div
          role="tablist"
          aria-label="Sign in or create an account"
          className="mb-[22px] flex rounded-full border border-action-ghost-border bg-surface-tertiary p-[4px]"
        >
          {(['signin', 'signup'] as const).map((m) => (
            <button
              key={m}
              ref={(el) => {
                tabRefs.current[m] = el
              }}
              id={`auth-tab-${m}`}
              type="button"
              role="tab"
              aria-selected={mode === m}
              aria-controls="auth-tabpanel"
              tabIndex={mode === m ? 0 : -1}
              onClick={() => goTo(m)}
              onKeyDown={(e) => onTabKeyDown(e, m)}
              className={[
                'flex-1 rounded-full py-[9px] text-[14px] font-bold transition-colors',
                mode === m
                  ? 'bg-action-primary text-action-primary-text'
                  : 'text-text-secondary hover:text-text-primary',
              ].join(' ')}
            >
              {m === 'signin' ? 'Sign in' : 'Sign up'}
            </button>
          ))}
        </div>

        <form
          ref={formRef}
          id="auth-tabpanel"
          role="tabpanel"
          aria-labelledby={mode === 'signup' ? 'auth-tab-signup' : 'auth-tab-signin'}
          onSubmit={handleSubmit}
          noValidate
        >
          {formError && <FormAlert kind="error">{formError}</FormAlert>}

          <Field
            label="Email"
            type="email"
            inputMode="email"
            autoComplete="email"
            placeholder="trainer@example.com"
            value={email}
            disabled={loading}
            error={emailError}
            onChange={(e) => {
              setEmail(e.target.value)
              if (emailError) setEmailError(null)
            }}
          />

          <Field
            label="Password"
            type="password"
            autoComplete={isSignup ? 'new-password' : 'current-password'}
            placeholder="••••••••"
            value={password}
            disabled={loading}
            error={passwordError}
            hint={isSignup ? `At least ${PASSWORD_MIN_LENGTH} characters.` : undefined}
            onChange={(e) => {
              setPassword(e.target.value)
              if (passwordError) setPasswordError(null)
            }}
          />

          {!isSignup && isCloudMode && (
            <div className="-mt-[6px] mb-[18px] text-right">
              <button
                type="button"
                onClick={() => goTo('forgot')}
                className="text-[14px] font-semibold text-text-secondary hover:text-link"
              >
                Forgot password?
              </button>
            </div>
          )}

          <SubmitButton loading={loading}>
            {loading ? (isSignup ? 'Creating account…' : 'Signing in…') : isSignup ? 'Create free account' : 'Sign in'}
          </SubmitButton>
        </form>

        <p className="mt-[18px] text-center text-[14px] text-text-secondary">
          {isSignup ? (
            <>
              Already have an account?{' '}
              <button type="button" onClick={() => goTo('signin')} className="touch-hit font-semibold text-link hover:text-link-hover">
                Sign in
              </button>
            </>
          ) : (
            <>
              New to DeckPal?{' '}
              <button type="button" onClick={() => goTo('signup')} className="touch-hit font-semibold text-link hover:text-link-hover">
                Create a free account
              </button>
            </>
          )}
        </p>
      </AuthCard>

      {/* Its two links were the muted body colour with no underline: links you
          could only find by hovering, which a phone cannot do. */}
      {isSignup && (
        <p className="mt-[16px] text-center text-[14px] leading-[1.6] text-text-muted">
          By creating an account you agree to keep it civil. DeckPal is AGPL-3.0 open source —{' '}
          <Link to="/" className="text-text-secondary underline decoration-text-muted underline-offset-2 hover:text-link">
            read what it does
          </Link>{' '}
          and{' '}
          <Link to="/privacy" className="text-text-secondary underline decoration-text-muted underline-offset-2 hover:text-link">
            how it handles your data
          </Link>
          .
        </p>
      )}
    </AuthPage>
  )
}
