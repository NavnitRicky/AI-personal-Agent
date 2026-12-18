// Notification + Activity Centre (Phase 9). One place for:
//   - pending approvals (actionable: opens the exact approval card
//     in chat — approval itself never happens from a list row)
//   - upcoming reminders
//   - notifications (mark read / mark all read)
//   - the full per-account activity log with type/status filters,
//     search and pagination. Failed is always shown as failed.
import { useCallback, useEffect, useState } from 'react';
import { Bell, Check, Clock, RefreshCw, Search, ShieldAlert } from 'lucide-react';
import {
  listActivityPage,
  listAgentTasks,
  listNotifications,
  listReminders,
  markAllNotificationsRead,
  markNotificationRead,
} from '../services/apiService.js';
import {
  ACTIVITY_CATEGORIES,
  activityCategory,
  activityStatus,
  filterActivity,
  formatWhen,
  humanizeAction,
} from './activityUtils.js';
import { EmptyState, ErrorState, LoadingState, WorkspaceHeader } from './shellUtils.jsx';
import { showToast } from '../utils/toast.js';

const PAGE = 30;
const TONE_CLASS = {
  success: 'bg-green-500/15 text-green-400',
  danger: 'bg-red-500/15 text-red-400',
  warning: 'bg-amber-500/15 text-amber-400',
  neutral: 'bg-panel-2 text-text-2',
};
const selectCls =
  'rounded-xl border border-border bg-input px-3 py-2 text-sm text-text outline-none focus:border-accent';
const btnCls =
  'inline-flex items-center gap-1.5 rounded-xl border border-border bg-panel px-3 py-2 text-sm font-medium text-text transition hover:bg-panel-2 disabled:opacity-50';

export default function ActivityCentre({ onBack, onOpenMobile, onOpenApproval, onCountsChange }) {
  const [tab, setTab] = useState('activity'); // activity | notifications
  const [entries, setEntries] = useState([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [category, setCategory] = useState('all');
  const [status, setStatus] = useState('all');
  const [search, setSearch] = useState('');
  const [notifications, setNotifications] = useState([]);
  const [unread, setUnread] = useState(0);
  const [approvals, setApprovals] = useState([]);
  const [reminders, setReminders] = useState([]);

  const loadActivity = useCallback(
    async (offset = 0) => {
      setLoading(true);
      setError('');
      try {
        // Status/search filter server-side; category is derived
        // client-side from action+source, so fetch a full page and
        // filter for display (totals then describe the server set).
        const data = await listActivityPage({
          limit: PAGE,
          offset,
          status: status === 'all' ? '' : status,
          search,
        });
        setEntries((prev) => (offset === 0 ? data.activity : [...prev, ...data.activity]));
        setTotal(data.total);
        setHasMore(data.hasMore);
      } catch (err) {
        setError(err.message || 'Could not load activity.');
      } finally {
        setLoading(false);
      }
    },
    [status, search]
  );

  const loadSide = useCallback(async () => {
    try {
      const [notes, tasks, rems] = await Promise.all([
        listNotifications({ limit: 50 }),
        listAgentTasks(50),
        listReminders({ upcoming: 1, limit: 5 }),
      ]);
      setNotifications(notes.notifications || []);
      setUnread(notes.unreadCount || 0);
      const pending = (tasks || []).filter((t) => t.status === 'awaiting_approval');
      setApprovals(pending);
      setReminders((rems.reminders || []).slice(0, 5));
      if (onCountsChange) onCountsChange({ unread: notes.unreadCount || 0, pending: pending.length });
    } catch {
      /* activity list carries the visible error state */
    }
  }, [onCountsChange]);

  useEffect(() => {
    const timer = setTimeout(() => loadActivity(0), search ? 300 : 0);
    return () => clearTimeout(timer);
  }, [loadActivity, search]);
  useEffect(() => {
    loadSide();
  }, [loadSide]);

  const visible = filterActivity(entries, { category });
  const refresh = () => {
    loadActivity(0);
    loadSide();
  };

  const markRead = async (id) => {
    try {
      await markNotificationRead(id);
      await loadSide();
    } catch (err) {
      showToast(err.message || 'Could not mark that notification read.');
    }
  };
  const markAll = async () => {
    try {
      await markAllNotificationsRead();
      await loadSide();
    } catch (err) {
      showToast(err.message || 'Could not mark notifications read.');
    }
  };

  return (
    <div className="flex min-w-0 flex-1 flex-col">
      <WorkspaceHeader
        title="Activity"
        subtitle="Approvals, notifications and everything the assistant did"
        onBack={onBack}
        onOpenMobile={onOpenMobile}
        actions={
          <button type="button" onClick={refresh} className={btnCls} aria-label="Refresh activity">
            <RefreshCw className="h-4 w-4" aria-hidden /> <span className="hidden sm:inline">Refresh</span>
          </button>
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 pb-24 md:px-5 md:pb-6">
        <div className="mx-auto max-w-3xl space-y-5">
          {approvals.length > 0 && (
            <section aria-label="Pending approvals" className="rounded-2xl border border-amber-500/40 bg-amber-500/[0.07] p-4">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-amber-300">
                <ShieldAlert className="h-4 w-4" aria-hidden />
                {approvals.length} approval{approvals.length === 1 ? '' : 's'} waiting
              </h2>
              <ul className="mt-3 space-y-2">
                {approvals.map((t) => (
                  <li key={t.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-border bg-panel px-3 py-2.5">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-text">{t.approvalDescription || t.instruction}</p>
                      <p className="truncate text-xs text-text-3">{t.instruction} · {formatWhen(t.createdAt)}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenApproval(t)}
                      className="btn-primary shrink-0 rounded-xl px-3 py-2 text-sm font-semibold text-white transition hover:opacity-90"
                    >
                      Review exact preview
                    </button>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-text-3">
                Nothing is approved from this list — reviewing opens the full approval card with the exact recipient and content.
              </p>
            </section>
          )}

          {reminders.length > 0 && (
            <section aria-label="Upcoming reminders" className="card rounded-2xl p-4">
              <h2 className="flex items-center gap-2 text-sm font-semibold text-text">
                <Clock className="h-4 w-4 text-accent" aria-hidden /> Upcoming reminders
              </h2>
              <ul className="mt-2 space-y-1.5">
                {reminders.map((r) => (
                  <li key={r.id} className="flex items-center justify-between gap-3 text-sm">
                    <span className="min-w-0 truncate text-text">{r.title}</span>
                    <span className={`shrink-0 text-xs ${r.overdue ? 'font-semibold text-red-400' : 'text-text-3'}`}>
                      {r.overdue ? 'Overdue · ' : ''}{formatWhen(r.dueAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <div className="flex gap-2" role="tablist" aria-label="Activity centre sections">
            {[
              ['activity', 'Activity log'],
              ['notifications', `Notifications${unread ? ` (${unread} unread)` : ''}`],
            ].map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={`rounded-full px-4 py-2 text-sm font-medium transition ${
                  tab === id ? 'btn-primary text-white shadow' : 'border border-border bg-panel text-text-2 hover:text-text'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {tab === 'notifications' ? (
            <section aria-label="Notifications" className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-sm text-text-2">{unread} unread</p>
                <button type="button" onClick={markAll} disabled={!unread} className={btnCls}>
                  <Check className="h-4 w-4" aria-hidden /> Mark all read
                </button>
              </div>
              {notifications.length === 0 && (
                <EmptyState text="No notifications yet. Due reminders and other real events will appear here." />
              )}
              {notifications.map((n) => (
                <div
                  key={n.id}
                  className={`flex items-start gap-3 rounded-2xl border px-4 py-3 ${n.read ? 'border-border bg-panel' : 'border-accent/40 bg-accent-soft'}`}
                >
                  <Bell className={`mt-0.5 h-4 w-4 shrink-0 ${n.read ? 'text-text-3' : 'text-accent'}`} aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-text">{n.title}</p>
                    {n.body && <p className="text-sm leading-relaxed text-text-2">{n.body}</p>}
                    <p className="mt-0.5 text-xs text-text-3">{formatWhen(n.createdAt)} · {n.kind}{n.read ? '' : ' · unread'}</p>
                  </div>
                  {!n.read && (
                    <button type="button" onClick={() => markRead(n.id)} className={`${btnCls} shrink-0`} aria-label={`Mark read: ${n.title}`}>
                      Mark read
                    </button>
                  )}
                </div>
              ))}
            </section>
          ) : (
            <section aria-label="Activity log" className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <label className="sr-only" htmlFor="activity-category">Filter by type</label>
                <select id="activity-category" value={category} onChange={(e) => setCategory(e.target.value)} className={selectCls}>
                  {ACTIVITY_CATEGORIES.map(([id, label]) => (
                    <option key={id} value={id}>{label}</option>
                  ))}
                </select>
                <label className="sr-only" htmlFor="activity-status">Filter by status</label>
                <select id="activity-status" value={status} onChange={(e) => setStatus(e.target.value)} className={selectCls}>
                  <option value="all">All statuses</option>
                  <option value="success">Completed</option>
                  <option value="failed">Failed</option>
                  <option value="pending">Pending approval</option>
                  <option value="info">Info</option>
                </select>
                <div className="flex min-w-[180px] flex-1 items-center gap-2 rounded-xl border border-border bg-input px-3 py-2">
                  <Search className="h-4 w-4 shrink-0 text-text-3" aria-hidden />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Search activity"
                    aria-label="Search activity"
                    className="w-full bg-transparent text-sm text-text outline-none placeholder:text-text-3"
                  />
                </div>
              </div>

              {error && <ErrorState message={error} onRetry={() => loadActivity(0)} />}
              {loading && entries.length === 0 && <LoadingState text="Loading activity…" />}
              {!loading && !error && visible.length === 0 && (
                <EmptyState text="No activity matches. Completed and failed actions, connection changes and approvals will be recorded here as they happen." />
              )}

              <ul className="space-y-2">
                {visible.map((e) => {
                  const meta = activityStatus(e.status);
                  return (
                    <li key={e.id} className="rounded-2xl border border-border bg-panel px-4 py-3">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="min-w-0 flex-1 truncate text-sm font-medium text-text">{humanizeAction(e.action)}</p>
                        <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium ${TONE_CLASS[meta.tone]}`}>
                          {meta.label}
                        </span>
                      </div>
                      {e.details && <p className="mt-1 text-sm leading-relaxed text-text-2">{e.details}</p>}
                      {e.result && <p className="mt-1 text-sm leading-relaxed text-text-2">Result: {e.result}</p>}
                      {e.error && <p className="mt-1 text-sm leading-relaxed text-red-400">Error: {e.error}</p>}
                      <p className="mt-1 text-xs text-text-3">
                        {formatWhen(e.timestamp)} · {activityCategory(e)} · via {e.source || 'app'}
                      </p>
                    </li>
                  );
                })}
              </ul>

              {hasMore && (
                <button
                  type="button"
                  onClick={() => loadActivity(entries.length)}
                  disabled={loading}
                  className={`${btnCls} w-full justify-center`}
                >
                  {loading ? 'Loading…' : `Load more (${entries.length} of ${total})`}
                </button>
              )}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
