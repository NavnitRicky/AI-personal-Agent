// Planner workspace (Phase 4) — Calendar agenda (daily/weekly),
// local Reminders, local Tasks, notification centre, activity log.
//
// Honesty rules mirrored from the backend: Google Calendar shows
// its real connection state (not configured / not connected /
// connected as …) and local reminders/tasks work regardless.
// Calendar create/edit/cancel always go through a preview modal
// showing the exact event + any conflicts; the backend requires
// the bound approval token from that preview.
import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft, Bell, CalendarDays, Check, Clock, ListTodo, Pencil,
  Plus, RefreshCw, Search, ShieldAlert, Trash2, X,
} from 'lucide-react';
import {
  cancelCalendarEvent, completeReminder, createCalendarEvent, createLocalTask,
  createReminder, deleteLocalTask, deleteReminder, getAgenda, getCalendarStatus,
  listActivity, listLocalTasks, listNotifications, listReminders,
  markAllNotificationsRead, markNotificationRead, previewCalendarMutation,
  searchCalendarEvents, snoozeReminder, updateCalendarEvent, updateLocalTask,
  updateReminder,
} from '../services/apiService.js';
import { showToast } from '../utils/toast.js';
import { formatDateTime, formatTime, groupByDay, recurrenceLabel, PRIORITY_STYLES, toLocalInputValue } from './plannerUtils.js';

const inputCls = 'w-full rounded-xl border border-border bg-input px-3 py-2 text-sm text-text outline-none focus:border-accent';
const btnCls = 'rounded-xl border border-border bg-panel px-3 py-1.5 text-xs font-medium text-text-2 transition hover:bg-panel-2 hover:text-text disabled:opacity-50';
const primaryCls = 'rounded-xl btn-primary px-4 py-2 text-sm font-medium text-white shadow transition hover:opacity-90 disabled:opacity-50';
const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export default function PlannerWorkspace({ onClose }) {
  const [tab, setTab] = useState('calendar');
  const [status, setStatus] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const timezone = status?.timezone || 'Asia/Kolkata';
  const google = status?.google;

  const refreshStatus = useCallback(async () => {
    try { setStatus(await getCalendarStatus()); } catch (err) { setError(err.message); }
  }, []);
  useEffect(() => { refreshStatus(); }, [refreshStatus]);

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-panel/70 px-3 backdrop-blur md:px-5">
        <button type="button" onClick={onClose} aria-label="Back to chat" className="rounded-lg p-2 text-text-2 transition hover:bg-panel-2 hover:text-text">
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold tracking-tight">Calendar, Reminders & Tasks</p>
          <p className="truncate text-xs text-text-3">
            {google?.connected ? `Google Calendar connected${google.account ? ` as ${google.account}` : ''}` : 'Local reminders & tasks active · Google Calendar not connected'} · {timezone}
          </p>
        </div>
        <button type="button" onClick={refreshStatus} className={btnCls}><RefreshCw className="mr-1 inline h-3.5 w-3.5" />Refresh</button>
      </header>

      <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-border px-3 py-2 md:px-5">
        {[
          ['calendar', 'Calendar', CalendarDays],
          ['reminders', 'Reminders', Clock],
          ['tasks', 'Tasks', ListTodo],
          ['notifications', 'Notifications', Bell],
          ['activity', 'Activity', ShieldAlert],
        ].map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${tab === id ? 'bg-accent-soft text-accent' : 'text-text-2 hover:bg-panel-2 hover:text-text'}`}
          >
            <Icon className="h-3.5 w-3.5" />{label}
          </button>
        ))}
      </div>

      {error && <p className="shrink-0 bg-red-900/70 px-4 py-2 text-center text-sm text-red-100">{error}</p>}

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 pb-24 md:px-5 md:pb-4">
        {tab === 'calendar' && <CalendarTab google={google} timezone={timezone} busy={busy} setBusy={setBusy} />}
        {tab === 'reminders' && <RemindersTab timezone={timezone} />}
        {tab === 'tasks' && <TasksTab timezone={timezone} />}
        {tab === 'notifications' && <NotificationsTab />}
        {tab === 'activity' && <ActivityTab />}
      </div>
    </div>
  );
}

function EmptyState({ text }) {
  return <p className="rounded-2xl border border-dashed border-border px-4 py-8 text-center text-sm text-text-3">{text}</p>;
}

// --- Calendar ---------------------------------------------------------

function CalendarTab({ google, timezone, busy, setBusy }) {
  const [range, setRange] = useState('today');
  const [agenda, setAgenda] = useState(null);
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [searchResults, setSearchResults] = useState(null);
  const [selected, setSelected] = useState(null);
  const [form, setForm] = useState(null); // {id?, title, start, end, location, description, attendees, recurrence}
  const [approval, setApproval] = useState(null); // {preview, approvalToken, payload}

  const load = useCallback(async () => {
    setLoading(true);
    try { setAgenda(await getAgenda(range)); } catch (err) { showToast(err.message); }
    setLoading(false);
  }, [range]);
  useEffect(() => { load(); }, [load]);

  const doSearch = async () => {
    if (!query.trim()) { setSearchResults(null); return; }
    try { setSearchResults(await searchCalendarEvents(query.trim())); }
    catch (err) { showToast(err.message); }
  };

  const previewMutation = async (payload) => {
    setBusy(true);
    try {
      const data = await previewCalendarMutation(payload);
      setApproval({ preview: data.preview, approvalToken: data.approvalToken, payload });
    } catch (err) { showToast(err.message, 8000); }
    setBusy(false);
  };

  const submitForm = () => {
    const event = {
      title: form.title,
      start: new Date(form.start).toISOString(),
      end: new Date(form.end).toISOString(),
      location: form.location || '',
      description: form.description || '',
      attendees: (form.attendees || '').split(',').map((s) => s.trim()).filter(Boolean),
      recurrence: form.recurrence ? [form.recurrence] : [],
      timeZone: timezone,
    };
    previewMutation(form.id
      ? { action: 'update', calendarId: 'primary', eventId: form.id, event }
      : { action: 'create', calendarId: 'primary', event });
  };

  const executeApproval = async () => {
    if (!approval) return;
    setBusy(true);
    try {
      const { payload, approvalToken } = approval;
      if (payload.action === 'create') {
        await createCalendarEvent({ calendarId: payload.calendarId, event: payload.event, approvalToken });
        showToast('Event created.');
      } else if (payload.action === 'update') {
        await updateCalendarEvent(payload.eventId, { calendarId: payload.calendarId, event: payload.event, approvalToken });
        showToast('Event updated.');
      } else {
        await cancelCalendarEvent(payload.eventId, { calendarId: payload.calendarId, title: payload.title || '', approvalToken });
        showToast('Event cancelled.');
      }
      setApproval(null); setForm(null); setSelected(null);
      await load();
    } catch (err) { showToast(err.message, 8000); }
    setBusy(false);
  };

  const events = searchResults ?? agenda?.events ?? [];
  const grouped = range === 'week' && !searchResults ? groupByDay(events, (e) => (e.allDay ? `${e.start}T00:00:00` : e.start), timezone) : null;

  const renderEvent = (e) => (
    <button key={e.id} type="button" onClick={() => setSelected(e)} className="w-full rounded-2xl border border-border bg-panel px-4 py-3 text-left transition hover:bg-panel-2">
      <p className="text-sm font-medium text-text">{e.title}</p>
      <p className="mt-0.5 text-xs text-text-3">
        {e.allDay ? `All day · ${e.start}` : `${formatDateTime(e.start, timezone)} – ${formatTime(e.end, timezone)}`}
        {e.location ? ` · ${e.location}` : ''}
        {e.recurrence?.length ? ` · ${e.recurrence.join(' ')}` : ''}
      </p>
    </button>
  );

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      {!google?.connected && (
        <div className="rounded-2xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-300">
          {google?.detail || 'Google Calendar is not connected.'}
          <span className="mt-1 block text-xs text-text-2">Your local reminders and tasks below still work. Connect in Settings → Calendar.</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {['today', 'tomorrow', 'week'].map((r) => (
          <button key={r} type="button" onClick={() => { setRange(r); setSearchResults(null); }}
            className={`rounded-full px-3 py-1.5 text-xs font-medium capitalize transition ${range === r && !searchResults ? 'bg-accent-soft text-accent' : 'text-text-2 hover:bg-panel-2'}`}>
            {r === 'week' ? 'This week' : r}
          </button>
        ))}
        <div className="ml-auto flex gap-2">
          <input value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && doSearch()}
            placeholder="Search events" className="w-40 rounded-xl border border-border bg-input px-3 py-1.5 text-sm text-text outline-none" />
          <button type="button" onClick={doSearch} className={btnCls}><Search className="h-3.5 w-3.5" /></button>
          {google?.connected && (
            <button type="button" className={primaryCls} onClick={() => setForm({ title: '', start: toLocalInputValue(new Date(Date.now() + 3600000).toISOString()), end: toLocalInputValue(new Date(Date.now() + 7200000).toISOString()), location: '', description: '', attendees: '', recurrence: '' })}>
              <Plus className="mr-1 inline h-4 w-4" />New event
            </button>
          )}
        </div>
      </div>

      {loading && <p className="text-sm text-text-3">Loading…</p>}
      {agenda?.googleError && <p className="text-sm text-red-400">Google Calendar could not be read: {agenda.googleError}</p>}

      <section className="space-y-2">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-text-3">{searchResults ? 'Search results' : 'Events'}</h3>
        {events.length === 0 && <EmptyState text={google?.connected ? 'No events in this period.' : 'No Google events to show — Calendar is not connected.'} />}
        {grouped
          ? grouped.map((g) => (
            <div key={g.date} className="space-y-2">
              <p className="pt-2 text-xs font-medium text-text-2">{g.date}</p>
              {g.items.map(renderEvent)}
            </div>
          ))
          : events.map(renderEvent)}
      </section>

      {!searchResults && (
        <>
          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-text-3">Reminders due</h3>
            {(agenda?.reminders || []).length === 0 && <EmptyState text="No reminders due in this period." />}
            {(agenda?.reminders || []).map((r) => (
              <div key={r.id} className="rounded-2xl border border-border bg-panel px-4 py-3">
                <p className="text-sm text-text">{r.title}{r.overdue && <span className="ml-2 text-xs font-medium text-red-400">Overdue</span>}</p>
                <p className="text-xs text-text-3">{formatDateTime(r.dueAt, timezone)}{recurrenceLabel(r.recurrence) ? ` · ${recurrenceLabel(r.recurrence)}` : ''}</p>
              </div>
            ))}
          </section>
          <section className="space-y-2">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-text-3">Tasks due</h3>
            {(agenda?.tasks || []).length === 0 && <EmptyState text="No tasks due in this period." />}
            {(agenda?.tasks || []).map((t) => (
              <div key={t.id} className="rounded-2xl border border-border bg-panel px-4 py-3">
                <p className="text-sm text-text">{t.title}{t.overdue && <span className="ml-2 text-xs font-medium text-red-400">Overdue</span>}</p>
                <p className="text-xs text-text-3">{t.priority} · {t.category}{t.deadline ? ` · due ${formatDateTime(t.deadline, timezone)}` : ''}</p>
              </div>
            ))}
          </section>
        </>
      )}

      {selected && !form && (
        <div className="rounded-2xl border border-border bg-panel px-4 py-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="font-semibold text-text">{selected.title}</p>
              <p className="mt-1 text-sm text-text-2">{selected.allDay ? `All day · ${selected.start}` : `${formatDateTime(selected.start, timezone)} – ${formatDateTime(selected.end, timezone)} (${timezone})`}</p>
              {selected.location && <p className="text-sm text-text-2">Location: {selected.location}</p>}
              {selected.description && <p className="mt-2 whitespace-pre-wrap text-sm text-text-2">{selected.description}</p>}
              {selected.attendees?.length > 0 && <p className="text-sm text-text-2">Attendees: {selected.attendees.map((a) => a.email).join(', ')}</p>}
              {selected.recurrence?.length > 0 && <p className="text-sm text-text-2">Recurrence: {selected.recurrence.join(' ')}</p>}
            </div>
            <button type="button" onClick={() => setSelected(null)} aria-label="Close details" className="rounded-lg p-1.5 text-text-3 hover:bg-panel-2"><X className="h-4 w-4" /></button>
          </div>
          <div className="mt-3 flex gap-2">
            <button type="button" className={btnCls} onClick={() => setForm({
              id: selected.id, title: selected.title,
              start: toLocalInputValue(selected.start), end: toLocalInputValue(selected.end),
              location: selected.location || '', description: selected.description || '',
              attendees: (selected.attendees || []).map((a) => a.email).join(', '),
              recurrence: selected.recurrence?.[0] || '',
            })}><Pencil className="mr-1 inline h-3.5 w-3.5" />Edit / reschedule</button>
            <button type="button" className={`${btnCls} text-red-400`} disabled={busy}
              onClick={() => previewMutation({ action: 'cancel', calendarId: selected.calendarId || 'primary', eventId: selected.id, title: selected.title })}>
              <Trash2 className="mr-1 inline h-3.5 w-3.5" />Cancel event
            </button>
          </div>
        </div>
      )}

      {form && (
        <div className="space-y-3 rounded-2xl border border-border bg-panel px-4 py-4">
          <p className="font-semibold text-text">{form.id ? 'Edit event' : 'New event'}</p>
          <input className={inputCls} placeholder="Title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs text-text-2">Start<input type="datetime-local" className={`${inputCls} mt-1`} value={form.start} onChange={(e) => setForm({ ...form, start: e.target.value })} /></label>
            <label className="text-xs text-text-2">End<input type="datetime-local" className={`${inputCls} mt-1`} value={form.end} onChange={(e) => setForm({ ...form, end: e.target.value })} /></label>
          </div>
          <input className={inputCls} placeholder="Location (optional)" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} />
          <textarea className={inputCls} placeholder="Description (optional)" rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          <input className={inputCls} placeholder="Attendees, comma-separated emails (optional)" value={form.attendees} onChange={(e) => setForm({ ...form, attendees: e.target.value })} />
          <label className="block text-xs text-text-2">Recurrence
            <select className={`${inputCls} mt-1`} value={form.recurrence} onChange={(e) => setForm({ ...form, recurrence: e.target.value })}>
              <option value="">Does not repeat</option>
              <option value="RRULE:FREQ=DAILY">Daily</option>
              <option value="RRULE:FREQ=WEEKLY">Weekly</option>
              <option value="RRULE:FREQ=MONTHLY">Monthly</option>
              <option value="RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR">Every weekday</option>
            </select>
          </label>
          <div className="flex gap-2">
            <button type="button" className={primaryCls} disabled={busy || !form.title.trim()} onClick={submitForm}>Preview & confirm</button>
            <button type="button" className={btnCls} onClick={() => setForm(null)}>Discard</button>
          </div>
          <p className="text-xs text-text-3">Nothing is saved until you approve the exact preview, including any conflict warning.</p>
        </div>
      )}

      {approval && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4">
          <div className="w-full max-w-md rounded-2xl border border-amber-500/30 bg-panel px-5 py-5 shadow-lift">
            <p className="flex items-center gap-2 font-semibold text-amber-300"><ShieldAlert className="h-5 w-5" />Confirm calendar change</p>
            <div className="mt-3 space-y-1 text-sm text-text-2">
              <p><span className="font-medium text-text">Action:</span> {approval.preview.action} event</p>
              {approval.preview.existing && <p><span className="font-medium text-text">Existing:</span> “{approval.preview.existing.title}” · {formatDateTime(approval.preview.existing.start, timezone)}</p>}
              {approval.preview.event && (
                <>
                  <p><span className="font-medium text-text">Title:</span> {approval.preview.event.title}</p>
                  <p><span className="font-medium text-text">When:</span> {formatDateTime(approval.preview.event.start, timezone)} – {formatDateTime(approval.preview.event.end, timezone)} ({timezone})</p>
                  {approval.preview.event.location && <p><span className="font-medium text-text">Location:</span> {approval.preview.event.location}</p>}
                  {approval.preview.event.attendees?.length > 0 && <p><span className="font-medium text-text">Attendees:</span> {approval.preview.event.attendees.join(', ')}</p>}
                  {approval.preview.event.recurrence?.length > 0 && <p><span className="font-medium text-text">Recurrence:</span> {approval.preview.event.recurrence.join(' ')}</p>}
                </>
              )}
            </div>
            {approval.preview.conflicts?.length > 0 && (
              <div className="mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
                <p className="font-medium">Conflict warning — this overlaps:</p>
                <ul className="mt-1 list-disc pl-5">
                  {approval.preview.conflicts.map((c) => <li key={c.id}>“{c.title}” · {formatDateTime(c.start, timezone)} – {formatTime(c.end, timezone)}</li>)}
                </ul>
              </div>
            )}
            <div className="mt-4 flex gap-2">
              <button type="button" className={primaryCls} disabled={busy} onClick={executeApproval}>
                {approval.preview.action === 'cancel' ? 'Approve and cancel' : 'Approve and save'}
              </button>
              <button type="button" className={btnCls} onClick={() => setApproval(null)}>Back</button>
            </div>
            <p className="mt-2 text-xs text-text-3">Approving runs exactly this change. Editing afterwards needs a fresh preview.</p>
          </div>
        </div>
      )}
    </div>
  );
}

// --- Reminders --------------------------------------------------------

function RemindersTab({ timezone }) {
  const [reminders, setReminders] = useState([]);
  const [form, setForm] = useState(null);
  const load = useCallback(async () => {
    try { const data = await listReminders(); setReminders(data.reminders); }
    catch (err) { showToast(err.message); }
  }, []);
  useEffect(() => { load(); }, [load]);

  const blank = () => ({ title: '', notes: '', dueAt: toLocalInputValue(new Date(Date.now() + 3600000).toISOString()), recurrenceType: 'none', weekdays: [] });
  const save = async () => {
    try {
      const payload = {
        title: form.title, notes: form.notes,
        dueAt: new Date(form.dueAt).toISOString(), timezone,
        recurrence: { type: form.recurrenceType, interval: 1, weekdays: form.weekdays },
      };
      if (form.id) await updateReminder(form.id, payload); else await createReminder(payload);
      setForm(null); showToast('Reminder saved.'); load();
    } catch (err) { showToast(err.message, 8000); }
  };
  const act = async (fn, msg) => { try { await fn(); showToast(msg); load(); } catch (err) { showToast(err.message); } };

  return (
    <div className="mx-auto max-w-3xl space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-text-2">Local reminders fire into the notification centre (and a browser notification if you allow it).</p>
        <button type="button" className={primaryCls} onClick={() => setForm(blank())}><Plus className="mr-1 inline h-4 w-4" />New reminder</button>
      </div>
      {form && (
        <div className="space-y-3 rounded-2xl border border-border bg-panel px-4 py-4">
          <input className={inputCls} placeholder="Remind me to…" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <textarea className={inputCls} placeholder="Notes (optional)" rows={2} value={form.notes} onChange={(e) => setForm({ ...form, notes: e.target.value })} />
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs text-text-2">Date & time<input type="datetime-local" className={`${inputCls} mt-1`} value={form.dueAt} onChange={(e) => setForm({ ...form, dueAt: e.target.value })} /></label>
            <label className="text-xs text-text-2">Repeat
              <select className={`${inputCls} mt-1`} value={form.recurrenceType} onChange={(e) => setForm({ ...form, recurrenceType: e.target.value })}>
                <option value="none">Does not repeat</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="weekdays">Custom weekdays</option>
              </select>
            </label>
          </div>
          {form.recurrenceType === 'weekdays' && (
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAY_NAMES.map((name, d) => (
                <button key={name} type="button"
                  onClick={() => setForm({ ...form, weekdays: form.weekdays.includes(d) ? form.weekdays.filter((x) => x !== d) : [...form.weekdays, d] })}
                  className={`rounded-full px-3 py-1.5 text-xs font-medium ${form.weekdays.includes(d) ? 'bg-accent-soft text-accent' : 'bg-panel-2 text-text-2'}`}>
                  {name}
                </button>
              ))}
            </div>
          )}
          <div className="flex gap-2">
            <button type="button" className={primaryCls} disabled={!form.title.trim()} onClick={save}>Save reminder</button>
            <button type="button" className={btnCls} onClick={() => setForm(null)}>Discard</button>
          </div>
        </div>
      )}
      {reminders.length === 0 && !form && <EmptyState text="No reminders yet. Create one, or ask in chat: “Remind me tomorrow at 10 AM to study DBMS”." />}
      {reminders.map((r) => (
        <div key={r.id} className={`rounded-2xl border px-4 py-3 ${r.overdue && r.status !== 'completed' ? 'border-red-500/40 bg-red-500/5' : 'border-border bg-panel'}`}>
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className={`text-sm font-medium ${r.status === 'completed' ? 'text-text-3 line-through' : 'text-text'}`}>
                {r.title}
                {r.status === 'due' && <span className="ml-2 text-xs font-semibold text-red-400">Due now</span>}
                {r.overdue && r.status !== 'completed' && r.status !== 'due' && <span className="ml-2 text-xs font-medium text-red-400">Overdue</span>}
              </p>
              <p className="mt-0.5 text-xs text-text-3">
                {formatDateTime(r.dueAt, timezone)} ({timezone})
                {recurrenceLabel(r.recurrence) ? ` · ${recurrenceLabel(r.recurrence)}` : ''}
                {r.snoozedUntil ? ' · snoozed' : ''}
              </p>
              {r.notes && <p className="mt-1 text-sm text-text-2">{r.notes}</p>}
            </div>
          </div>
          {r.status !== 'completed' && (
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" className={btnCls} onClick={() => act(() => completeReminder(r.id), 'Reminder completed.')}><Check className="mr-1 inline h-3.5 w-3.5" />Complete</button>
              <button type="button" className={btnCls} onClick={() => act(() => snoozeReminder(r.id, 10), 'Snoozed 10 minutes.')}>Snooze 10m</button>
              <button type="button" className={btnCls} onClick={() => act(() => snoozeReminder(r.id, 60), 'Snoozed 1 hour.')}>Snooze 1h</button>
              <button type="button" className={btnCls} onClick={() => setForm({ id: r.id, title: r.title, notes: r.notes || '', dueAt: toLocalInputValue(r.dueAt), recurrenceType: r.recurrence?.type || 'none', weekdays: r.recurrence?.weekdays || [] })}><Pencil className="mr-1 inline h-3.5 w-3.5" />Edit</button>
              <button type="button" className={`${btnCls} text-red-400`} onClick={() => window.confirm(`Delete reminder "${r.title}"?`) && act(() => deleteReminder(r.id), 'Reminder deleted.')}><Trash2 className="mr-1 inline h-3.5 w-3.5" />Delete</button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

// --- Tasks ------------------------------------------------------------

function TasksTab({ timezone }) {
  const [tasks, setTasks] = useState([]);
  const [categories, setCategories] = useState([]);
  const [filters, setFilters] = useState({ status: '', category: '', priority: '', sort: 'deadline', search: '' });
  const [form, setForm] = useState(null);
  const load = useCallback(async () => {
    try {
      const data = await listLocalTasks(filters);
      setTasks(data.tasks); setCategories(data.categories);
    } catch (err) { showToast(err.message); }
  }, [filters]);
  useEffect(() => { load(); }, [load]);

  const blank = () => ({ title: '', description: '', category: 'General', priority: 'medium', status: 'todo', progress: 0, deadline: '' });
  const save = async () => {
    try {
      const payload = { ...form, deadline: form.deadline ? new Date(form.deadline).toISOString() : null, progress: Number(form.progress) };
      if (form.id) await updateLocalTask(form.id, payload); else await createLocalTask(payload);
      setForm(null); showToast('Task saved.'); load();
    } catch (err) { showToast(err.message, 8000); }
  };
  const act = async (fn, msg) => { try { await fn(); if (msg) showToast(msg); load(); } catch (err) { showToast(err.message); } };

  return (
    <div className="mx-auto max-w-3xl space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input className="w-44 rounded-xl border border-border bg-input px-3 py-1.5 text-sm text-text outline-none" placeholder="Search tasks"
          value={filters.search} onChange={(e) => setFilters({ ...filters, search: e.target.value })} />
        <select className={btnCls} value={filters.status} onChange={(e) => setFilters({ ...filters, status: e.target.value })}>
          <option value="">All statuses</option><option value="todo">To do</option><option value="in_progress">In progress</option><option value="done">Done</option>
        </select>
        <select className={btnCls} value={filters.category} onChange={(e) => setFilters({ ...filters, category: e.target.value })}>
          <option value="">All categories</option>
          {categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select className={btnCls} value={filters.priority} onChange={(e) => setFilters({ ...filters, priority: e.target.value })}>
          <option value="">All priorities</option><option value="urgent">Urgent</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option>
        </select>
        <select className={btnCls} value={filters.sort} onChange={(e) => setFilters({ ...filters, sort: e.target.value })}>
          <option value="deadline">Sort: deadline</option><option value="priority">Sort: priority</option>
          <option value="created">Sort: newest</option><option value="title">Sort: title</option>
        </select>
        <button type="button" className={`${primaryCls} ml-auto`} onClick={() => setForm(blank())}><Plus className="mr-1 inline h-4 w-4" />New task</button>
      </div>

      {form && (
        <div className="space-y-3 rounded-2xl border border-border bg-panel px-4 py-4">
          <input className={inputCls} placeholder="Task title" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          <textarea className={inputCls} placeholder="Description (optional)" rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="text-xs text-text-2">Category<input className={`${inputCls} mt-1`} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} /></label>
            <label className="text-xs text-text-2">Priority
              <select className={`${inputCls} mt-1`} value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
                <option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option><option value="urgent">Urgent</option>
              </select>
            </label>
            <label className="text-xs text-text-2">Deadline<input type="datetime-local" className={`${inputCls} mt-1`} value={form.deadline} onChange={(e) => setForm({ ...form, deadline: e.target.value })} /></label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="text-xs text-text-2">Status
              <select className={`${inputCls} mt-1`} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                <option value="todo">To do</option><option value="in_progress">In progress</option><option value="done">Done</option>
              </select>
            </label>
            <label className="text-xs text-text-2">Progress: {form.progress}%
              <input type="range" min="0" max="100" step="5" className="mt-2 w-full" value={form.progress} onChange={(e) => setForm({ ...form, progress: e.target.value })} />
            </label>
          </div>
          <div className="flex gap-2">
            <button type="button" className={primaryCls} disabled={!form.title.trim()} onClick={save}>Save task</button>
            <button type="button" className={btnCls} onClick={() => setForm(null)}>Discard</button>
          </div>
        </div>
      )}

      {tasks.length === 0 && !form && <EmptyState text="No tasks match. Create one, or ask in chat: “Add a task: finish assignment by tomorrow”." />}
      {tasks.map((t) => (
        <div key={t.id} className={`rounded-2xl border px-4 py-3 ${t.overdue ? 'border-red-500/40 bg-red-500/5' : 'border-border bg-panel'}`}>
          <div className="flex items-start gap-3">
            <button type="button" aria-label={t.status === 'done' ? 'Reopen task' : 'Complete task'}
              onClick={() => act(() => updateLocalTask(t.id, { status: t.status === 'done' ? 'todo' : 'done' }), t.status === 'done' ? 'Task reopened.' : 'Task completed.')}
              className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${t.status === 'done' ? 'border-accent bg-accent text-white' : 'border-border text-transparent hover:border-accent'}`}>
              <Check className="h-3.5 w-3.5" />
            </button>
            <div className="min-w-0 flex-1">
              <p className={`text-sm font-medium ${t.status === 'done' ? 'text-text-3 line-through' : 'text-text'}`}>
                {t.title}
                {t.overdue && <span className="ml-2 text-xs font-semibold text-red-400">Overdue</span>}
              </p>
              <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-text-3">
                <span className={`rounded-full px-2 py-0.5 font-medium ${PRIORITY_STYLES[t.priority]}`}>{t.priority}</span>
                <span>{t.category}</span>
                <span>· {t.status.replace('_', ' ')}</span>
                {t.deadline && <span>· due {formatDateTime(t.deadline, timezone)}</span>}
              </p>
              {t.description && <p className="mt-1 text-sm text-text-2">{t.description}</p>}
              {t.progress > 0 && t.status !== 'done' && (
                <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-panel-2">
                  <div className="h-full rounded-full bg-accent" style={{ width: `${t.progress}%` }} />
                </div>
              )}
            </div>
            <div className="flex shrink-0 gap-1">
              <button type="button" className={btnCls} onClick={() => setForm({ ...t, deadline: toLocalInputValue(t.deadline) })}><Pencil className="h-3.5 w-3.5" /></button>
              <button type="button" className={`${btnCls} text-red-400`} onClick={() => window.confirm(`Delete task "${t.title}"?`) && act(() => deleteLocalTask(t.id), 'Task deleted.')}><Trash2 className="h-3.5 w-3.5" /></button>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

// --- Notifications & activity ------------------------------------------

function NotificationsTab() {
  const [data, setData] = useState({ notifications: [], unreadCount: 0 });
  const load = useCallback(async () => {
    try { setData(await listNotifications()); } catch (err) { showToast(err.message); }
  }, []);
  useEffect(() => { load(); }, [load]);
  return (
    <div className="mx-auto max-w-3xl space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-text-2">{data.unreadCount} unread</p>
        <button type="button" className={btnCls} onClick={async () => { await markAllNotificationsRead(); load(); }}>Mark all read</button>
      </div>
      {data.notifications.length === 0 && <EmptyState text="No notifications yet. Due reminders will appear here." />}
      {data.notifications.map((n) => (
        <button key={n.id} type="button" onClick={async () => { if (!n.read) { await markNotificationRead(n.id); load(); } }}
          className={`w-full rounded-2xl border px-4 py-3 text-left ${n.read ? 'border-border bg-panel' : 'border-accent/40 bg-accent-soft'}`}>
          <p className="text-sm font-medium text-text">{n.title}</p>
          {n.body && <p className="text-sm text-text-2">{n.body}</p>}
          <p className="mt-0.5 text-xs text-text-3">{formatDateTime(n.createdAt)}</p>
        </button>
      ))}
    </div>
  );
}

function ActivityTab() {
  const [entries, setEntries] = useState([]);
  useEffect(() => { listActivity().then(setEntries).catch((err) => showToast(err.message)); }, []);
  return (
    <div className="mx-auto max-w-3xl space-y-2">
      {entries.length === 0 && <EmptyState text="No activity recorded yet. Reminder, task and calendar changes will appear here." />}
      {entries.map((e) => (
        <div key={e.id} className="rounded-2xl border border-border bg-panel px-4 py-3">
          <p className="text-sm text-text"><span className="font-medium">{e.action.replace(/_/g, ' ')}</span>{e.details ? ` — ${e.details}` : ''}</p>
          <p className="mt-0.5 text-xs text-text-3">{formatDateTime(e.timestamp)} · {e.status} · via {e.source}{e.error ? ` · ${e.error}` : ''}</p>
        </div>
      ))}
    </div>
  );
}
