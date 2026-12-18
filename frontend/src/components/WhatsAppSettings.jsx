import { useCallback, useEffect, useRef, useState } from 'react';
import { MessageCircle, QrCode, RefreshCw } from 'lucide-react';
import { connectWhatsapp, disconnectWhatsapp, getWhatsappHistory, getWhatsappQr, getWhatsappStatus, reconnectWhatsapp } from '../services/apiService';

// WhatsApp connection panel (Settings → WhatsApp).
//
// Status is polled while the panel is open: after Connect, the
// backend shows a QR code; scanning it with the phone links the
// browser session, and the status flips to connected. The session
// lives on the backend (backend/data/whatsapp-state.json) and
// survives restarts — reconnecting is only needed after Disconnect
// or when the phone's WhatsApp session expires. Uses the same
// panel tokens as the rest of Settings, so it works in dark and
// light mode.
export default function WhatsAppSettings() {
  const [status, setStatus] = useState(null);
  const [qr, setQr] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [qrError, setQrError] = useState('');
  const [history, setHistory] = useState([]);
  const qrTimer = useRef(null);

  const refreshStatus = useCallback(async () => {
    try {
      const s = await getWhatsappStatus();
      setStatus(s);
      setError('');
      return s;
    } catch (err) {
      // Do not keep showing a stale "Connected": if the backend
      // cannot be reached (e.g. it restarted), the last status is no
      // longer evidence of anything — clear it so the panel honestly
      // says Not connected until a poll succeeds again.
      setStatus(null);
      setError(err.message || 'Could not reach the backend.');
      return null;
    }
  }, []);

  const fetchQr = useCallback(async () => {
    try {
      const image = await getWhatsappQr();
      if (image) setQr(`data:image/png;base64,${image}`);
      setQrError('');
    } catch {
      setQrError('The QR code is not available yet — it refreshes every few seconds. Wait a moment and try again.');
    }
  }, []);

  // Poll the status every 3 seconds while the panel is open so the
  // QR/connect state updates without a page reload. QR codes are
  // short-lived; refetch while awaiting one.
  useEffect(() => {
    let alive = true;
    const tick = async () => {
      if (!alive) return;
      const s = await refreshStatus();
      if (!alive) return;
      if (s?.status === 'awaiting_qr') {
        await fetchQr();
      } else {
        setQr('');
      }
      qrTimer.current = setTimeout(tick, 3000);
    };
    tick();
    return () => {
      alive = false;
      if (qrTimer.current) clearTimeout(qrTimer.current);
    };
  }, [refreshStatus, fetchQr]);

  const handleConnect = async () => {
    setBusy(true);
    setError('');
    try {
      const s = await connectWhatsapp();
      setStatus(s);
      if (s.status === 'awaiting_qr') await fetchQr();
    } catch (err) {
      setError(err.message || 'Could not start the WhatsApp connection.');
    } finally {
      setBusy(false);
    }
  };

  const handleReconnect = async () => {
    setBusy(true);
    setError('');
    try {
      const s = await reconnectWhatsapp();
      setStatus(s);
      if (s.status === 'awaiting_qr' || s.status === 'session_expired') await fetchQr();
    } catch (err) {
      setError(err.message || 'Could not reconnect WhatsApp.');
    } finally {
      setBusy(false);
    }
  };

  const handleDisconnect = async () => {
    setBusy(true);
    setError('');
    try {
      const s = await disconnectWhatsapp();
      setStatus(s);
      setQr('');
    } catch (err) {
      setError(err.message || 'Could not disconnect WhatsApp.');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    getWhatsappHistory().then(setHistory).catch(() => setHistory([]));
  }, [status?.status]);

  const connected = status?.status === 'connected';
  const reconnecting = status?.status === 'reconnecting';
  const sessionExpired = status?.status === 'session_expired';
  const awaitingQr = status?.status === 'awaiting_qr' || sessionExpired;
  // 'unknown' means the page is still loading or WhatsApp Web has
  // not answered yet — that is "checking", not "not connected".
  // Showing "Not connected" for it is what made a slow load look
  // like an auto-disconnect.
  const unknown = status?.status === 'unknown';

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-3">
        <MessageCircle className="mt-0.5 h-5 w-5 shrink-0 text-green-500" />
        <div className="min-w-0">
          <p className="text-sm font-medium text-text">WhatsApp</p>
          <p className="text-sm text-text-2">
            {connected
              ? 'Connected — the agent can send WhatsApp messages after your approval.'
              : reconnecting
                ? status.detail || 'Connection dropped — reconnecting automatically…'
                : sessionExpired
                  ? 'Session expired or unlinked from your phone. Scan the QR code again to reconnect — nothing can send until you do.'
                  : awaitingQr
                    ? 'Scan the QR code below with your phone to connect.'
                    : unknown
                      ? 'Checking connection — WhatsApp Web is still loading. Wait a few seconds.'
                      : 'Not connected. Connect to let the agent send WhatsApp messages (always after your approval).'}
          </p>
          {status?.phone && <p className="text-sm text-text-2">Linked number: {status.phone}</p>}
          {status?.lastVerifiedAt && (
            <p className="text-xs text-text-3">Last verified: {new Date(status.lastVerifiedAt).toLocaleTimeString()}</p>
          )}
          {reconnecting && status?.nextRetryAt && (
            <p className="text-xs text-text-3">
              Attempt {status.reconnectAttempts} of {status.maxReconnectAttempts} · next try {new Date(status.nextRetryAt).toLocaleTimeString()}
            </p>
          )}
          {error && <p className="mt-1 text-sm text-red-400">{error}</p>}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {connected ? (
          <button
            type="button"
            onClick={handleDisconnect}
            disabled={busy}
            className="rounded-xl border border-border bg-panel px-4 py-2 text-sm font-medium text-text transition hover:bg-panel-2 disabled:opacity-50"
          >
            {busy ? 'Disconnecting…' : 'Disconnect'}
          </button>
        ) : (
          <button
            type="button"
            onClick={handleConnect}
            disabled={busy}
            className="rounded-xl btn-primary px-4 py-2 text-sm font-medium text-white shadow transition hover:opacity-90 disabled:opacity-50"
          >
            {busy ? 'Opening WhatsApp Web…' : 'Connect WhatsApp'}
          </button>
        )}
        {!connected && (
          <button
            type="button"
            onClick={handleReconnect}
            disabled={busy}
            className="rounded-xl border border-border bg-panel px-4 py-2 text-sm font-medium text-text transition hover:bg-panel-2 disabled:opacity-50"
          >
            {busy ? 'Reconnecting…' : 'Reconnect'}
          </button>
        )}
        <button
          type="button"
          onClick={refreshStatus}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-panel px-4 py-2 text-sm font-medium text-text transition hover:bg-panel-2 disabled:opacity-50"
        >
          <RefreshCw className="h-4 w-4" /> Refresh status
        </button>
      </div>

      {awaitingQr && (
        <div className="rounded-xl border border-border bg-panel p-4">
          <p className="flex items-center gap-2 text-sm font-medium text-text">
            <QrCode className="h-4 w-4" /> Scan with your phone
          </p>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-text-2">
            <li>Open WhatsApp on your phone.</li>
            <li>Go to Settings → Linked Devices → Link a Device.</li>
            <li>Point your phone at the code below.</li>
          </ol>
          {qr ? (
            <img src={qr} alt="WhatsApp QR code — scan with your phone" className="mt-3 h-64 w-64 rounded-xl bg-white p-2" />
          ) : (
            <p className="mt-3 text-sm text-text-2">Waiting for the QR code…</p>
          )}
          {qrError && <p className="mt-2 text-sm text-amber-400">{qrError}</p>}
          <p className="mt-2 text-xs text-text-3">
            The QR code refreshes every few seconds. Your phone must stay online for messages to send — WhatsApp Web mirrors your phone.
          </p>
        </div>
      )}
      {connected && (
        <p className="text-xs text-text-3">
          Messages are only ever sent after you approve them on the agent task card. Disconnecting forgets the session — you will need to scan a new QR code to reconnect.
        </p>
      )}
      {history.length > 0 && (
        <div className="rounded-xl border border-border bg-panel p-3">
          <p className="text-sm font-medium text-text">Approved sends</p>
          <ul className="mt-2 space-y-2">
            {history.slice(0, 10).map((h) => (
              <li key={h.id} className="text-sm text-text-2">
                <span className="font-medium text-text">{h.status}</span> · {h.recipient}
                {h.phone ? ` (${h.phone})` : ''} · {new Date(h.at).toLocaleString()}
                <span className="block whitespace-pre-wrap text-text-3">{h.message}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-text-3">Only sends you approved are recorded. Incoming WhatsApp history is not read.</p>
        </div>
      )}
    </div>
  );
}
