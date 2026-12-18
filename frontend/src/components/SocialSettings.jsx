// Settings → Instagram / YouTube (Phase 5): honest connection
// state, connect/disconnect, and the exact setup guidance. Tokens
// live encrypted on the backend; this panel never sees them.
import { useCallback, useEffect, useState } from 'react';
import {
  disconnectInstagram, disconnectYouTube, getInstagramStatus,
  getYouTubeStatus, startInstagramOAuth, startYouTubeOAuth,
} from '../services/apiService.js';
import { showToast } from '../utils/toast.js';

function ConnectionPanel({ title, status, connectLabel, setupText, onConnect, onDisconnect, busy }) {
  const connected = status?.connected;
  const configured = status?.configured;
  return (
    <div className="rounded-2xl border border-border bg-panel-2/60 px-4 py-3">
      <p className="text-sm font-medium text-text">
        {title}: {connected ? `Connected${status.account ? ` as ${status.account}` : ''}` : configured ? 'Configured, not connected' : 'Not configured'}
      </p>
      <p className="mt-1 text-xs leading-relaxed text-text-3">{status?.detail || 'Loading…'}</p>
      {status && !configured && (
        <p className="mt-2 text-xs leading-relaxed text-text-3">
          {setupText} Redirect URI: <span className="font-mono text-text-2">{status.redirectUri}</span>
        </p>
      )}
      <div className="mt-3 flex gap-2">
        {connected ? (
          <button type="button" disabled={busy} onClick={onDisconnect}
            className="rounded-xl border border-border bg-panel px-3 py-1.5 text-xs font-medium text-red-400 transition hover:bg-panel-2 disabled:opacity-50">
            Disconnect
          </button>
        ) : (
          <button type="button" disabled={busy || !configured} onClick={onConnect}
            className="rounded-xl btn-primary px-4 py-2 text-sm font-medium text-white shadow transition hover:opacity-90 disabled:opacity-50">
            {connectLabel}
          </button>
        )}
      </div>
      <p className="mt-2 text-xs text-text-3">
        Tokens are stored encrypted on this machine only. Publishing/uploading always needs your approval on the exact preview.
      </p>
    </div>
  );
}

export function InstagramSettings() {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setStatus(await getInstagramStatus()); } catch (err) { showToast(err.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const connect = async () => {
    setBusy(true);
    try { window.location.href = await startInstagramOAuth(); }
    catch (err) { showToast(err.message, 8000); setBusy(false); }
  };
  const disconnect = async () => {
    if (!window.confirm('Disconnect Instagram? The stored token on this machine is deleted and app access revoke is attempted; your Instagram account is not changed.')) return;
    setBusy(true);
    try { await disconnectInstagram(); showToast('Instagram disconnected.'); await load(); }
    catch (err) { showToast(err.message); }
    setBusy(false);
  };

  return (
    <ConnectionPanel
      title="Instagram"
      status={status}
      connectLabel="Connect Instagram"
      setupText="Setup (docs/instagram.md): create a Meta developer app, add META_APP_ID / META_APP_SECRET to backend/.env, register the redirect URI in Facebook Login settings, and use an Instagram professional (Business/Creator) account linked to a Facebook Page. Personal accounts cannot connect — Meta does not support them."
      onConnect={connect}
      onDisconnect={disconnect}
      busy={busy}
    />
  );
}

export function YouTubeSettings() {
  const [status, setStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    try { setStatus(await getYouTubeStatus()); } catch (err) { showToast(err.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const connect = async () => {
    setBusy(true);
    try { window.location.href = await startYouTubeOAuth(); }
    catch (err) { showToast(err.message, 8000); setBusy(false); }
  };
  const disconnect = async () => {
    if (!window.confirm('Disconnect YouTube? The stored token on this machine is deleted and Google revoke is attempted; your channel is not changed.')) return;
    setBusy(true);
    try { await disconnectYouTube(); showToast('YouTube disconnected.'); await load(); }
    catch (err) { showToast(err.message); }
    setBusy(false);
  };

  return (
    <ConnectionPanel
      title="YouTube"
      status={status}
      connectLabel="Connect YouTube"
      setupText="Setup (docs/youtube.md): in your Google Cloud project enable the YouTube Data API v3 + YouTube Analytics API, add the redirect URI to your OAuth client, and put GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET in backend/.env. Note: uploads from an unaudited API project are locked to private by YouTube."
      onConnect={connect}
      onDisconnect={disconnect}
      busy={busy}
    />
  );
}
