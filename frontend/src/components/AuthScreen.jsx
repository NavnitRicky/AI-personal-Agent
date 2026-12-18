import { useState } from 'react';
import { Copy, KeyRound, Loader2, ShieldCheck, Sparkles } from 'lucide-react';
import {
  loginAccount,
  registerAccount,
  requestEmailReset,
  resetWithEmailToken,
  resetWithRecoveryCode,
} from '../services/apiService.js';
import { useTheme } from '../hooks/useTheme.js';
import { validateEmail, validatePassword } from '../utils/authValidation.js';

// Login / register / first-run setup / password reset (Phase 3).
// Uses the same design tokens as the rest of the app (dark + light).
// Honest states throughout: wrong credentials say so generically,
// email reset is only offered as sent when SMTP is configured, and
// the recovery code is shown once with a save-it warning.
export default function AuthScreen({ firstRun, emailResetAvailable, resetToken, onAuthenticated }) {
  useTheme(); // apply saved dark/light choice on the auth screen too
  const [mode, setMode] = useState(resetToken ? 'reset-token' : firstRun ? 'register' : 'login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [recoveryCodeInput, setRecoveryCodeInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  // After register / recovery-reset: { code, user|null } — user is set
  // when already signed in (registration), null after a reset (must
  // log in with the new password).
  const [recoveryDisplay, setRecoveryDisplay] = useState(null);
  const [copied, setCopied] = useState(false);

  const switchMode = (next) => {
    setMode(next);
    setError('');
    setNotice('');
  };

  const submit = async (e) => {
    e.preventDefault();
    // Instant feedback; the backend re-validates and is the authority.
    const localError =
      (mode !== 'reset-token' ? validateEmail(email) : '') ||
      (mode === 'register' ? validatePassword(password) : '') ||
      (mode === 'reset-recovery' || mode === 'reset-token' ? validatePassword(newPassword) : '');
    if (localError) {
      setError(localError);
      return;
    }
    setBusy(true);
    setError('');
    setNotice('');
    try {
      if (mode === 'register') {
        const data = await registerAccount({ email, password, name });
        setRecoveryDisplay({ code: data.recoveryCode, user: data.user });
      } else if (mode === 'login') {
        const data = await loginAccount({ email, password });
        onAuthenticated(data.user);
      } else if (mode === 'reset-recovery') {
        const data = await resetWithRecoveryCode({ email, recoveryCode: recoveryCodeInput, newPassword });
        setRecoveryDisplay({ code: data.recoveryCode, user: null });
      } else if (mode === 'reset-request') {
        const data = await requestEmailReset(email);
        setNotice(data.message);
      } else if (mode === 'reset-token') {
        await resetWithEmailToken({ token: resetToken, newPassword });
        setNotice('Password changed. Log in with your new password.');
        setMode('login');
      }
    } catch (err) {
      setError(err.message || 'Something went wrong. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const inputClass =
    'w-full rounded-xl border border-border bg-input px-3.5 py-2.5 text-sm text-text outline-none placeholder:text-text-3 focus:border-accent';
  const labelClass = 'mb-1.5 block text-sm font-medium text-text';

  return (
    <div className="flex min-h-full items-center justify-center bg-bg px-4 py-10 text-text">
      <div className="w-full max-w-md">
        <div className="mb-6 flex flex-col items-center text-center">
          <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-violet-500 to-blue-500 text-white shadow-lg shadow-violet-500/40 ring-1 ring-white/15">
            <Sparkles className="h-6 w-6" />
          </div>
          <h1 className="text-xl font-bold tracking-tight">MyPersonalAI</h1>
          <p className="mt-1 text-sm text-text-3">
            {firstRun && mode === 'register'
              ? 'Create your account to get started'
              : 'Your personal assistant, on your own computer'}
          </p>
        </div>

        <div className="rounded-2xl border border-border bg-panel p-6 shadow-soft">
          {recoveryDisplay ? (
            <div>
              <h2 className="flex items-center gap-2 text-base font-bold">
                <KeyRound className="h-5 w-5 text-accent" /> Save your recovery code
              </h2>
              <p className="mt-2 text-sm leading-relaxed text-text-2">
                This code is the only way back into your account if you forget your password
                {emailResetAvailable ? ' and cannot receive email' : ' — email reset is not configured on this device'}.
                It is shown <b>once</b>. Write it down or save it in a password manager now.
              </p>
              <div className="mt-4 flex items-center gap-2 rounded-xl border border-border bg-input px-4 py-3">
                <code className="flex-1 text-center font-mono text-base font-bold tracking-widest">
                  {recoveryDisplay.code}
                </code>
                <button
                  type="button"
                  aria-label="Copy recovery code"
                  className="rounded-lg p-2 text-text-3 transition hover:bg-panel-2 hover:text-text"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(recoveryDisplay.code);
                      setCopied(true);
                    } catch {
                      setCopied(false);
                    }
                  }}
                >
                  <Copy className="h-4 w-4" />
                </button>
              </div>
              {copied && <p className="mt-2 text-xs text-green-400">Copied. Still save it somewhere safe.</p>}
              <button
                type="button"
                className="btn-primary mt-5 w-full rounded-xl px-4 py-2.5 text-sm font-semibold text-white transition hover:opacity-90"
                onClick={() => {
                  if (recoveryDisplay.user) {
                    onAuthenticated(recoveryDisplay.user);
                  } else {
                    setRecoveryDisplay(null);
                    switchMode('login');
                    setNotice('Password changed. Log in with your new password.');
                  }
                }}
              >
                I saved it — continue
              </button>
            </div>
          ) : (
            <form onSubmit={submit} className="space-y-4">
              {firstRun && mode === 'register' && (
                <p className="flex gap-2 rounded-xl border border-border bg-panel-2 px-3.5 py-3 text-[13px] leading-relaxed text-text-2">
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-accent" />
                  <span>
                    This is the first account on this device, so your existing chats, memories,
                    WhatsApp connection and email setup become part of it. Nothing is deleted.
                  </span>
                </p>
              )}

              {mode === 'register' && (
                <div>
                  <label htmlFor="auth-name" className={labelClass}>Name</label>
                  <input
                    id="auth-name"
                    className={inputClass}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="Your name"
                    autoComplete="name"
                  />
                </div>
              )}

              {mode !== 'reset-token' && (
                <div>
                  <label htmlFor="auth-email" className={labelClass}>Email</label>
                  <input
                    id="auth-email"
                    type="email"
                    required
                    className={inputClass}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    autoComplete="email"
                  />
                </div>
              )}

              {(mode === 'login' || mode === 'register') && (
                <div>
                  <label htmlFor="auth-password" className={labelClass}>Password</label>
                  <input
                    id="auth-password"
                    type="password"
                    required
                    minLength={mode === 'register' ? 8 : undefined}
                    className={inputClass}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={mode === 'register' ? 'At least 8 characters' : 'Your password'}
                    autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  />
                </div>
              )}

              {mode === 'reset-recovery' && (
                <div>
                  <label htmlFor="auth-recovery" className={labelClass}>Recovery code</label>
                  <input
                    id="auth-recovery"
                    required
                    className={`${inputClass} font-mono tracking-widest`}
                    value={recoveryCodeInput}
                    onChange={(e) => setRecoveryCodeInput(e.target.value)}
                    placeholder="XXXX-XXXX-XXXX-XXXX"
                    autoComplete="off"
                  />
                </div>
              )}

              {(mode === 'reset-recovery' || mode === 'reset-token') && (
                <div>
                  <label htmlFor="auth-new-password" className={labelClass}>New password</label>
                  <input
                    id="auth-new-password"
                    type="password"
                    required
                    minLength={8}
                    className={inputClass}
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="At least 8 characters"
                    autoComplete="new-password"
                  />
                </div>
              )}

              {mode === 'reset-request' && !emailResetAvailable && (
                <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3.5 py-3 text-[13px] leading-relaxed text-amber-300">
                  Email sending is not configured on this device, so a reset email cannot be sent.
                  Use your recovery code instead.
                </p>
              )}

              {error && (
                <p role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 px-3.5 py-2.5 text-sm text-red-400">
                  {error}
                </p>
              )}
              {notice && (
                <p className="rounded-xl border border-border bg-panel-2 px-3.5 py-2.5 text-sm text-text-2">{notice}</p>
              )}

              <button
                type="submit"
                disabled={busy}
                className="btn-primary flex w-full items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-60"
              >
                {busy && <Loader2 className="h-4 w-4 animate-spin" />}
                {mode === 'register' && (firstRun ? 'Create account' : 'Register')}
                {mode === 'login' && 'Log in'}
                {mode === 'reset-recovery' && 'Reset password'}
                {mode === 'reset-request' && 'Email me a reset link'}
                {mode === 'reset-token' && 'Set new password'}
              </button>

              <div className="space-y-1.5 pt-1 text-center text-sm">
                {mode === 'login' && (
                  <>
                    <p className="text-text-3">
                      No account yet?{' '}
                      <button type="button" className="font-medium text-accent hover:underline" onClick={() => switchMode('register')}>
                        Register
                      </button>
                    </p>
                    <p className="text-text-3">
                      Forgot your password?{' '}
                      <button type="button" className="font-medium text-accent hover:underline" onClick={() => switchMode('reset-recovery')}>
                        Use recovery code
                      </button>
                      {' · '}
                      <button type="button" className="font-medium text-accent hover:underline" onClick={() => switchMode('reset-request')}>
                        Email reset link
                      </button>
                    </p>
                  </>
                )}
                {mode === 'register' && !firstRun && (
                  <p className="text-text-3">
                    Already have an account?{' '}
                    <button type="button" className="font-medium text-accent hover:underline" onClick={() => switchMode('login')}>
                      Log in
                    </button>
                  </p>
                )}
                {(mode === 'reset-recovery' || mode === 'reset-request' || mode === 'reset-token') && (
                  <p className="text-text-3">
                    <button type="button" className="font-medium text-accent hover:underline" onClick={() => switchMode('login')}>
                      Back to log in
                    </button>
                  </p>
                )}
              </div>
            </form>
          )}
        </div>

        <p className="mt-4 text-center text-xs leading-relaxed text-text-3">
          Accounts and chats stay on this computer. Passwords are stored hashed, never in plain text.
        </p>
      </div>
    </div>
  );
}
