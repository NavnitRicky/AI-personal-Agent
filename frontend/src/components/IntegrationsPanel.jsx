// Settings → Integrations (Phase 9): every integration in one
// place with its real status, connect/disconnect where the backend
// supports it directly, and setup guidance naming the local doc.
// OAuth connects open the provider consent page; WhatsApp connect
// needs the QR panel, so its button jumps to that section below.
import { useCallback, useEffect, useState } from 'react';
import {
  disconnectCalendarOAuth,
  disconnectGmailOAuth,
  disconnectInstagram,
  disconnectWhatsapp,
  disconnectYouTube,
  getIntegrations,
  startCalendarOAuth,
  startGmailOAuth,
  startInstagramOAuth,
  startYouTubeOAuth,
} from '../services/apiService.js';
import { integrationState } from './activityUtils.js';
import { ErrorState, LoadingState, StatusDot } from './shellUtils.jsx';
import { showToast } from '../utils/toast.js';

const btnCls =
  'rounded-xl border border-border bg-panel px-3 py-1.5 text-sm font-medium text-text transition hover:bg-panel-2 disabled:opacity-50';
const primaryCls =
  'btn-primary rounded-xl px-3 py-1.5 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-50';

// Direct connect/disconnect per integration. Integrations without
// a direct action (AI key, Supabase, local stores) explain their
// setup in `detail` and offer Manage (jump to the module/section).
const ACTIONS = {
  whatsapp: { disconnect: () => disconnectWhatsapp(), section: 'settings-whatsapp' },
  email: { connect: () => startGmailOAuth(), disconnect: () => disconnectGmailOAuth(), section: 'settings-email' },
  calendar: { connect: () => startCalendarOAuth(), disconnect: () => disconnectCalendarOAuth(), section: 'settings-calendar' },
  instagram: { connect: () => startInstagramOAuth(), disconnect: () => disconnectInstagram(), section: 'settings-instagram' },
  youtube: { connect: () => startYouTubeOAuth(), disconnect: () => disconnectYouTube(), section: 'settings-youtube' },
};

export default function IntegrationsPanel({ onNavigate }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      setData(await getIntegrations());
    } catch (err) {
      setError(err.message || 'Could not load integration status.');
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const connect = async (item) => {
    const action = ACTIONS[item.id];
    if (!action?.connect) return;
    setBusyId(item.id);
    try {
      const url = await action.connect();
      if (url) window.location.href = url;
    } catch (err) {
      showToast(err.message || `Could not start connecting ${item.label}.`, 8000);
      setBusyId('');
    }
  };

  const disconnect = async (item) => {
    const action = ACTIONS[item.id];
    if (!action?.disconnect) return;
    if (!window.confirm(`Disconnect ${item.label}? The stored credential/session on this machine is removed; your account itself is not changed.`)) return;
    setBusyId(item.id);
    try {
      await action.disconnect();
      showToast(`${item.label} disconnected.`);
      await load();
    } catch (err) {
      showToast(err.message || `Could not disconnect ${item.label}.`);
    } finally {
      setBusyId('');
    }
  };

  const jumpToSection = (sectionId) => {
    document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <LoadingState text="Checking every integration…" />;

  return (
    <div className="space-y-2.5">
      {data.integrations.map((item) => {
        const meta = integrationState(item.state);
        const action = ACTIONS[item.id];
        const busy = busyId === item.id;
        return (
          <div key={item.id} className="rounded-2xl border border-border bg-bg px-4 py-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <StatusDot state={item.state} />
              <p className="min-w-0 flex-1 text-sm font-medium text-text">{item.label}</p>
              <span className="shrink-0 text-xs font-medium text-text-2">{meta.label}</span>
            </div>
            {item.account && <p className="mt-1 truncate text-xs text-text-3">{item.account}</p>}
            {item.detail && <p className="mt-1 text-xs leading-relaxed text-text-3">{item.detail}</p>}
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              {item.state !== 'connected' && action?.connect && item.state !== 'not_configured' && (
                <button type="button" disabled={busy} onClick={() => connect(item)} className={primaryCls}>
                  {busy ? 'Opening…' : `Connect ${item.label.replace(/^AI provider.*/, 'AI')}`}
                </button>
              )}
              {item.id === 'whatsapp' && item.state !== 'connected' && (
                <button type="button" onClick={() => jumpToSection(action.section)} className={primaryCls}>
                  Connect with QR code
                </button>
              )}
              {item.state === 'connected' && action?.disconnect && (
                <button type="button" disabled={busy} onClick={() => disconnect(item)} className={btnCls}>
                  {busy ? 'Disconnecting…' : 'Disconnect'}
                </button>
              )}
              {action?.section ? (
                <button type="button" onClick={() => jumpToSection(action.section)} className={btnCls}>
                  Manage below
                </button>
              ) : onNavigate ? (
                <button type="button" onClick={() => onNavigate(item.view)} className={btnCls}>
                  Open
                </button>
              ) : null}
              <span className="text-xs text-text-3">Setup guide: <span className="font-mono">{item.docs}</span> in the project folder</span>
            </div>
          </div>
        );
      })}
      <p className="text-xs text-text-3">
        Status checked {new Date(data.checkedAt).toLocaleTimeString()}. “Status unknown” means the
        connection could not be verified just now — it is never shown as connected.
      </p>
    </div>
  );
}
