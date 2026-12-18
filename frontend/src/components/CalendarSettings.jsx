// Settings → Calendar (Phase 4): account timezone, Google Calendar
// connect/disconnect with honest status, browser-notification
// permission for due reminders.
import { useCallback, useEffect, useState } from 'react';
import {
  disconnectCalendarOAuth, getAccountSettings, getCalendarStatus,
  startCalendarOAuth, updateAccountSettings,
} from '../services/apiService.js';
import { showToast } from '../utils/toast.js';

const COMMON_TIMEZONES = [
  'Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Asia/Tokyo',
  'Europe/London', 'Europe/Berlin', 'America/New_York',
  'America/Chicago', 'America/Denver', 'America/Los_Angeles',
  'Australia/Sydney', 'UTC',
];

export default function CalendarSettings() {
  const [status, setStatus] = useState(null);
  const [timezone, setTimezone] = useState('Asia/Kolkata');
  const [busy, setBusy] = useState(false);
  const [notifPermission, setNotifPermission] = useState(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );

  const load = useCallback(async () => {
    try {
      const [cal, settings] = await Promise.all([getCalendarStatus(), getAccountSettings()]);
      setStatus(cal);
      setTimezone(settings.timezone);
    } catch (err) { showToast(err.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const google = status?.google;
  const allZones = typeof Intl.supportedValuesOf === 'function'
    ? Intl.supportedValuesOf('timeZone')
    : COMMON_TIMEZONES;

  const saveTimezone = async (tz) => {
    setTimezone(tz);
    try {
      const settings = await updateAccountSettings({ timezone: tz });
      showToast(`Timezone set to ${settings.timezone}. New reminders and events use it.`);
    } catch (err) { showToast(err.message); load(); }
  };

  const connect = async () => {
    setBusy(true);
    try {
      const url = await startCalendarOAuth();
      window.location.href = url;
    } catch (err) { showToast(err.message, 8000); setBusy(false); }
  };

  const disconnect = async () => {
    if (!window.confirm('Disconnect Google Calendar? The stored token on this machine is deleted; your Google events are not changed.')) return;
    setBusy(true);
    try {
      await disconnectCalendarOAuth();
      showToast('Google Calendar disconnected.');
      await load();
    } catch (err) { showToast(err.message); }
    setBusy(false);
  };

  const enableNotifications = async () => {
    if (typeof Notification === 'undefined') return;
    const result = await Notification.requestPermission();
    setNotifPermission(result);
    showToast(result === 'granted'
      ? 'Browser notifications enabled for due reminders.'
      : 'Browser notifications were not allowed. Reminders still appear in the in-app notification centre.');
  };

  return (
    <div className="space-y-4">
      <label className="block">
        <span className="text-sm text-text">Timezone</span>
        <span className="mt-0.5 block text-xs leading-relaxed text-text-3">
          “Tomorrow at 10 AM” and recurrence are interpreted in this timezone. Default: Asia/Kolkata.
        </span>
        <select
          value={timezone}
          onChange={(e) => saveTimezone(e.target.value)}
          className="mt-2 w-full rounded-xl border border-border bg-input px-3 py-2 text-sm text-text outline-none"
        >
          {allZones.map((tz) => <option key={tz} value={tz}>{tz}</option>)}
        </select>
      </label>

      <div className="rounded-2xl border border-border bg-panel-2/60 px-4 py-3">
        <p className="text-sm font-medium text-text">
          Google Calendar: {google?.connected ? `Connected${google.account ? ` as ${google.account}` : ''}` : google?.configured ? 'Configured, not connected' : 'Not configured'}
        </p>
        <p className="mt-1 text-xs leading-relaxed text-text-3">{google?.detail || 'Loading…'}</p>
        {google && !google.configured && (
          <p className="mt-2 text-xs leading-relaxed text-text-3">
            Setup (docs/calendar-tasks.md): create a Google Cloud project, enable the Google Calendar API,
            create an OAuth web client, add redirect URI <span className="font-mono text-text-2">{google.redirectUri}</span>,
            and put GOOGLE_OAUTH_CLIENT_ID / GOOGLE_OAUTH_CLIENT_SECRET in backend/.env, then restart the backend.
          </p>
        )}
        <div className="mt-3 flex gap-2">
          {google?.connected ? (
            <button type="button" disabled={busy} onClick={disconnect}
              className="rounded-xl border border-border bg-panel px-3 py-1.5 text-xs font-medium text-red-400 transition hover:bg-panel-2 disabled:opacity-50">
              Disconnect
            </button>
          ) : (
            <button type="button" disabled={busy || !google?.configured} onClick={connect}
              className="rounded-xl btn-primary px-4 py-2 text-sm font-medium text-white shadow transition hover:opacity-90 disabled:opacity-50">
              Connect Google Calendar
            </button>
          )}
        </div>
        <p className="mt-2 text-xs text-text-3">
          Tokens are stored encrypted on this machine only. Every calendar change still needs your approval on the exact preview.
        </p>
      </div>

      <div className="flex items-center justify-between gap-4">
        <div>
          <p className="text-sm text-text">Browser notifications for reminders</p>
          <p className="mt-0.5 text-xs text-text-3">
            {notifPermission === 'granted' ? 'Enabled — due reminders also pop up in the browser.'
              : notifPermission === 'denied' ? 'Blocked in the browser. Reminders still appear in the notification centre.'
                : notifPermission === 'unsupported' ? 'Not supported in this browser. Reminders appear in the notification centre.'
                  : 'Optional. Reminders always appear in the in-app notification centre.'}
          </p>
        </div>
        {notifPermission === 'default' && (
          <button type="button" onClick={enableNotifications}
            className="shrink-0 rounded-xl border border-border bg-panel px-3 py-1.5 text-xs font-medium text-text-2 transition hover:bg-panel-2 hover:text-text">
            Enable
          </button>
        )}
      </div>
    </div>
  );
}
