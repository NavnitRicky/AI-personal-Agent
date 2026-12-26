// Dashboard / home (Phase 9): at-a-glance cards from real data
// only. Every card loads independently and shows its own honest
// loading / error-with-retry / not-connected / empty state — a
// failed card never renders as a reassuring zero.
import { useCallback, useEffect, useState } from 'react';
import {
  Activity, AudioLines, Bell, CalendarDays, ListTodo, Mail, MessageSquare,
  Plus, RefreshCw, ShieldAlert, Sparkles,
} from 'lucide-react';
import {
  getAgenda,
  listActivityPage,
  listEmailMessages,
  listLocalTasks,
} from '../services/apiService.js';
import { activityStatus, formatWhen, humanizeAction, integrationById, integrationState } from './activityUtils.js';
import { EmptyState, ErrorState, LoadingState, StatusDot, WorkspaceHeader } from './shellUtils.jsx';

function Card({ icon: Icon, title, action, children }) {
  return (
    <section className="card rounded-2xl p-4" aria-label={title}>
      <div className="flex items-center gap-2">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent-soft text-accent">
          <Icon className="h-4 w-4" aria-hidden />
        </span>
        <h2 className="flex-1 text-sm font-semibold text-text">{title}</h2>
        {action}
      </div>
      <div className="mt-3">{children}</div>
    </section>
  );
}

const linkCls = '-mr-2 inline-flex min-h-9 items-center rounded-lg px-2 text-xs font-medium text-accent transition hover:bg-accent-soft';

export default function Dashboard({ user, integrations, pendingApprovals, unreadNotifications, onNavigate, onNewChat, onOpenMobile }) {
  const [agenda, setAgenda] = useState(null);
  const [agendaError, setAgendaError] = useState('');
  const [tasks, setTasks] = useState(null);
  const [tasksError, setTasksError] = useState('');
  const [activity, setActivity] = useState(null);
  const [activityError, setActivityError] = useState('');
  const [unreadEmail, setUnreadEmail] = useState(null); // null=unknown/not checked
  const [emailError, setEmailError] = useState('');

  const emailIntegration = integrationById(integrations, 'email');
  const emailReady = emailIntegration?.state === 'connected' && emailIntegration?.readingConfigured;

  const load = useCallback(async () => {
    setAgendaError(''); setTasksError(''); setActivityError(''); setEmailError('');
    const [a, t, act] = await Promise.allSettled([
      getAgenda('today'),
      listLocalTasks({}),
      listActivityPage({ limit: 5 }),
    ]);
    if (a.status === 'fulfilled') setAgenda(a.value); else setAgendaError(a.reason?.message || 'Could not load today’s schedule.');
    if (t.status === 'fulfilled') setTasks((t.value.tasks || []).filter((x) => x.status !== 'done'));
    else setTasksError(t.reason?.message || 'Could not load tasks.');
    if (act.status === 'fulfilled') setActivity(act.value.activity || []);
    else setActivityError(act.reason?.message || 'Could not load recent activity.');
  }, []);

  useEffect(() => { load(); }, [load]);

  // Unread email only when email is really connected + readable;
  // the count is the server's unread total, not a sample.
  useEffect(() => {
    if (!emailReady) { setUnreadEmail(null); return; }
    let cancelled = false;
    listEmailMessages({ folder: 'INBOX', unread: true, limit: 1 })
      .then((data) => { if (!cancelled) setUnreadEmail(data.total ?? null); })
      .catch((err) => { if (!cancelled) setEmailError(err.message || 'Could not check unread email.'); });
    return () => { cancelled = true; };
  }, [emailReady]);

  const firstName = (user?.name || '').trim().split(/\s+/)[0];
  const todayItems = agenda
    ? [
        ...(agenda.events || []).map((e) => ({ id: `ev-${e.id}`, label: e.title || '(no title)', when: e.start, kind: 'Event' })),
        ...(agenda.reminders || []).map((r) => ({ id: `rem-${r.id}`, label: r.title, when: r.dueAt, kind: r.overdue ? 'Reminder · overdue' : 'Reminder' })),
        ...(agenda.tasks || []).map((t) => ({ id: `task-${t.id}`, label: t.title, when: t.deadline, kind: t.overdue ? 'Task · overdue' : 'Task due' })),
      ].sort((x, y) => String(x.when || '').localeCompare(String(y.when || '')))
    : [];

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <WorkspaceHeader
        title={firstName ? `Hi ${firstName}` : 'Home'}
        subtitle="Your day, approvals and connections at a glance"
        onOpenMobile={onOpenMobile}
        actions={
          <button
            type="button"
            onClick={load}
            aria-label="Refresh dashboard"
            className="inline-flex min-h-10 items-center gap-1.5 rounded-xl border border-border bg-panel px-3 py-2 text-sm font-medium text-text transition hover:bg-panel-2"
          >
            <RefreshCw className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">Refresh</span>
          </button>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 pb-24 md:px-5 md:pb-6">
        <div className="mx-auto max-w-5xl space-y-4">
          {/* Quick actions — every one really navigates/acts. */}
          <div className="flex flex-wrap gap-2" aria-label="Quick actions">
            <button type="button" onClick={onNewChat} className="btn-primary inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-sm font-semibold text-white shadow transition hover:opacity-90">
              <Plus className="h-4 w-4" aria-hidden /> New chat
            </button>
            <button type="button" onClick={() => onNavigate('voice')} className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-panel px-4 py-2.5 text-sm font-medium text-text transition hover:bg-panel-2">
              <AudioLines className="h-4 w-4 text-accent" aria-hidden /> Talk
            </button>
            <button type="button" onClick={() => onNavigate('planner')} className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-panel px-4 py-2.5 text-sm font-medium text-text transition hover:bg-panel-2">
              <CalendarDays className="h-4 w-4 text-accent" aria-hidden /> Calendar &amp; tasks
            </button>
            <button type="button" onClick={() => onNavigate('email')} className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-panel px-4 py-2.5 text-sm font-medium text-text transition hover:bg-panel-2">
              <Mail className="h-4 w-4 text-accent" aria-hidden /> Email
            </button>
            <button type="button" onClick={() => onNavigate('activity')} className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-panel px-4 py-2.5 text-sm font-medium text-text transition hover:bg-panel-2">
              <Activity className="h-4 w-4 text-accent" aria-hidden /> Activity
            </button>
          </div>

          {(pendingApprovals > 0 || unreadNotifications > 0) && (
            <div className="flex flex-wrap gap-2">
              {pendingApprovals > 0 && (
                <button type="button" onClick={() => onNavigate('activity')} className="inline-flex items-center gap-2 rounded-2xl border border-amber-500/40 bg-amber-500/[0.07] px-4 py-3 text-sm font-medium text-amber-300 transition hover:bg-amber-500/15">
                  <ShieldAlert className="h-4 w-4" aria-hidden />
                  {pendingApprovals} approval{pendingApprovals === 1 ? '' : 's'} waiting — review the exact preview
                </button>
              )}
              {unreadNotifications > 0 && (
                <button type="button" onClick={() => onNavigate('activity')} className="inline-flex items-center gap-2 rounded-2xl border border-border bg-panel px-4 py-3 text-sm font-medium text-text transition hover:bg-panel-2">
                  <Bell className="h-4 w-4 text-accent" aria-hidden />
                  {unreadNotifications} unread notification{unreadNotifications === 1 ? '' : 's'}
                </button>
              )}
            </div>
          )}

          <div className="grid gap-4 md:grid-cols-2">
            <Card icon={CalendarDays} title="Today" action={<button type="button" className={linkCls} onClick={() => onNavigate('planner')}>Open planner</button>}>
              {agendaError ? <ErrorState message={agendaError} onRetry={load} />
                : !agenda ? <LoadingState text="Loading today…" />
                : todayItems.length === 0 ? (
                  <EmptyState text={agenda.googleConnected
                    ? 'Nothing scheduled today — no events, reminders or due tasks.'
                    : 'No reminders or due tasks today. Google Calendar is not connected, so events are not shown.'} />
                ) : (
                  <ul className="space-y-2">
                    {todayItems.slice(0, 6).map((item) => (
                      <li key={item.id} className="flex items-center justify-between gap-3 text-sm">
                        <span className="min-w-0 truncate text-text">{item.label}</span>
                        <span className="shrink-0 text-xs text-text-3">{item.kind}{item.when ? ` · ${formatWhen(item.when)}` : ''}</span>
                      </li>
                    ))}
                  </ul>
                )}
              {agenda?.googleError && <p className="mt-2 text-xs text-amber-400">Google Calendar could not be read: {agenda.googleError}</p>}
            </Card>

            <Card icon={ListTodo} title="Pending tasks" action={<button type="button" className={linkCls} onClick={() => onNavigate('planner')}>All tasks</button>}>
              {tasksError ? <ErrorState message={tasksError} onRetry={load} />
                : !tasks ? <LoadingState text="Loading tasks…" />
                : tasks.length === 0 ? <EmptyState text="No pending tasks. Add one in Calendar & Tasks, or ask the assistant." />
                : (
                  <>
                    <p className="text-2xl font-bold text-text">{tasks.length}</p>
                    <ul className="mt-2 space-y-1.5">
                      {tasks.slice(0, 4).map((t) => (
                        <li key={t.id} className="flex items-center justify-between gap-3 text-sm">
                          <span className="min-w-0 truncate text-text">{t.title}</span>
                          <span className={`shrink-0 text-xs ${t.overdue ? 'font-semibold text-red-400' : 'text-text-3'}`}>
                            {t.overdue ? 'Overdue' : t.deadline ? formatWhen(t.deadline) : t.priority}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </>
                )}
            </Card>

            <Card icon={Mail} title="Email" action={<button type="button" className={linkCls} onClick={() => onNavigate('email')}>Open email</button>}>
              {!emailIntegration ? <LoadingState text="Checking email connection…" />
                : emailIntegration.state !== 'connected' ? (
                  <EmptyState text={`Email is ${integrationState(emailIntegration.state).label.toLowerCase()} — unread count is only shown for a connected mailbox. ${emailIntegration.detail || ''}`} />
                ) : !emailIntegration.readingConfigured ? (
                  <EmptyState text="Email sending is connected, but mailbox reading (IMAP/OAuth) is not configured, so there is no unread count to show." />
                ) : emailError ? <ErrorState message={emailError} onRetry={load} />
                : unreadEmail === null ? <LoadingState text="Counting unread email…" />
                : (
                  <>
                    <p className="text-2xl font-bold text-text">{unreadEmail}</p>
                    <p className="mt-1 text-sm text-text-2">unread in Inbox{emailIntegration.account ? ` · ${emailIntegration.account}` : ''}</p>
                  </>
                )}
            </Card>

            <Card icon={Sparkles} title="Connections" action={<button type="button" className={linkCls} onClick={() => onNavigate('settings')}>Manage</button>}>
              {!integrations ? <LoadingState text="Checking connections…" /> : (
                <ul className="space-y-2">
                  {integrations.map((i) => (
                    <li key={i.id}>
                      <button type="button" onClick={() => onNavigate(i.view)} className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-sm transition hover:bg-panel-2">
                        <StatusDot state={i.state} />
                        <span className="min-w-0 flex-1 truncate text-text">{i.label}</span>
                        <span className="shrink-0 text-xs text-text-3">{integrationState(i.state).label}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </Card>

            <div className="md:col-span-2">
              <Card icon={Activity} title="Recent activity" action={<button type="button" className={linkCls} onClick={() => onNavigate('activity')}>Activity centre</button>}>
                {activityError ? <ErrorState message={activityError} onRetry={load} />
                  : !activity ? <LoadingState text="Loading activity…" />
                  : activity.length === 0 ? <EmptyState text="No activity recorded yet. Actions the assistant takes will appear here with their real result." />
                  : (
                    <ul className="space-y-2">
                      {activity.map((e) => (
                        <li key={e.id} className="flex items-center gap-3 text-sm">
                          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            e.status === 'success' ? 'bg-green-500/15 text-green-400'
                            : e.status === 'failed' ? 'bg-red-500/15 text-red-400'
                            : e.status === 'pending' ? 'bg-amber-500/15 text-amber-400'
                            : 'bg-panel-2 text-text-2'}`}>
                            {activityStatus(e.status).label}
                          </span>
                          <span className="min-w-0 flex-1 truncate text-text">
                            {humanizeAction(e.action)}{e.details ? ` — ${e.details}` : ''}
                          </span>
                          <span className="shrink-0 text-xs text-text-3">{formatWhen(e.timestamp)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
              </Card>
            </div>
          </div>

          <button type="button" onClick={() => onNavigate('chat')} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-accent transition hover:bg-accent-soft">
            <MessageSquare className="h-4 w-4" aria-hidden /> Go to chat
          </button>
        </div>
      </div>
    </div>
  );
}
