import { useCallback, useEffect, useState } from 'react';
import { Mail, RefreshCw } from 'lucide-react';
import { disconnectGmailOAuth, getEmailStatus, startGmailOAuth } from '../services/apiService';

// Email connection panel (Settings → Email).
//
// Shows whether the agent can send email, and as which account —
// never any credential. Email is configured in backend/.env
// (EMAIL_USER + EMAIL_PASS; for Gmail, an app password, not the
// account password). Without those, the panel honestly says Not
// connected and shows the setup steps; the agent refuses to send
// until they are set.
export default function EmailSettings() {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const refreshStatus = useCallback(async () => {
    setBusy(true);
    try {
      const s = await getEmailStatus();
      setStatus(s);
      setError('');
    } catch (err) {
      setStatus(null);
      setError(err.message || 'Could not reach the backend.');
    } finally {
      setBusy(false);
    }
  }, []);

  // Refresh while the panel is open, so the status does not go stale
  // after a backend restart (it used to fetch once on mount only).
  useEffect(() => {
    refreshStatus();
    const timer = window.setInterval(refreshStatus, 8000);
    return () => window.clearInterval(timer);
  }, [refreshStatus]);

  const configured = Boolean(status?.configured);
  return (
    <div className="mt-3 space-y-3">
      <div className="flex items-center gap-2">
        <Mail className="h-4 w-4 text-text-2" />
        <p className="text-sm font-medium text-text">
          {configured ? `Connected as ${status.account}` : 'Not connected'}
        </p>
        <button
          type="button"
          onClick={refreshStatus}
          disabled={busy}
          title="Refresh email status"
          aria-label="Refresh email status"
          className="rounded-lg px-2 py-1 text-xs text-text-2 transition hover:bg-panel-2 hover:text-text disabled:opacity-50"
        >
          <RefreshCw className="h-4 w-4" />
        </button>
      </div>
      {status?.transport === 'stream' && (
        <p className="text-xs text-amber-400">Test transport — messages are composed but not delivered.</p>
      )}
      {configured && status?.verified === false && (
        <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-300">
          The account is set, but the credentials could not be verified. Check EMAIL_USER and
          EMAIL_PASS in backend/.env (for Gmail, a 16-character app password — not the account
          password), then restart the backend.
        </p>
      )}
      {configured && status?.verified === null && (
        <p className="text-xs text-text-3">Verifying credentials with the mail server…</p>
      )}
      {error && <p className="text-sm text-red-400">{error}</p>}
      {!configured && !error && (
        <div className="rounded-xl border border-border bg-panel px-3 py-2 text-xs leading-relaxed text-text-2">
          <p className="font-semibold text-text">To connect email:</p>
          <ol className="mt-1 list-decimal pl-5">
            <li>
              In your Google Account, turn on 2-Step Verification, then create an app password
              (Security → 2-Step Verification → App passwords).
            </li>
            <li>
              In <span className="font-mono">backend/.env</span> set{' '}
              <span className="font-mono">EMAIL_USER</span> to your Gmail address and{' '}
              <span className="font-mono">EMAIL_PASS</span> to the 16-character app password.
            </li>
            <li>Restart the backend and come back here — it will show Connected.</li>
          </ol>
          <p className="mt-1">
            Your Gmail password itself never goes in .env, and nothing here is ever sent to GitHub.
          </p>
        </div>
      )}
      {configured && status?.detail && <p className="text-xs text-text-3">{status.detail}</p>}
      {status && (
        <p className="text-xs text-text-3">
          Reading (IMAP {status.imap ? `${status.imap.host}:${status.imap.port}` : ''}):{' '}
          {status.readingConfigured ? 'configured — open Email in the sidebar to read your inbox.' : 'not configured yet (same app password; enable IMAP in Gmail settings).'}
        </p>
      )}
      {status?.oauth && (
        <div className="rounded-xl border border-border bg-panel px-3 py-2">
          <p className="text-xs font-semibold text-text">Gmail OAuth (alternative to app password)</p>
          <p className="mt-1 text-xs leading-relaxed text-text-2">{status.oauth.detail}</p>
          {status.oauth.configured && !status.oauth.connected && (
            <button type="button" className="mt-2 rounded-xl btn-primary px-3 py-1.5 text-sm font-medium text-white shadow transition hover:opacity-90"
              onClick={async () => {
                try { window.location.href = await startGmailOAuth(); }
                catch (err) { setError(err.message); }
              }}>
              Connect with Google
            </button>
          )}
          {status.oauth.connected && (
            <button type="button" className="mt-2 rounded-xl border border-border bg-panel px-3 py-1.5 text-sm font-medium text-text transition hover:bg-panel-2"
              onClick={async () => { await disconnectGmailOAuth().catch(() => {}); refreshStatus(); }}>
              Disconnect OAuth
            </button>
          )}
        </div>
      )}
    </div>
  );
}
