// Pure helpers for the Planner workspace (Phase 4) — kept free of
// JSX so they can be unit-tested with plain node.

export function formatDateTime(iso, timeZone) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: timeZone || undefined,
    weekday: 'short', day: 'numeric', month: 'short',
    hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(d);
}

export function formatTime(iso, timeZone) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return new Intl.DateTimeFormat('en-IN', {
    timeZone: timeZone || undefined,
    hour: 'numeric', minute: '2-digit', hour12: true,
  }).format(d);
}

// Group agenda items (events/reminders/tasks with an ISO instant)
// by local calendar day in the given timezone, for the weekly view.
export function groupByDay(items, getIso, timeZone) {
  const groups = new Map();
  for (const item of items || []) {
    const iso = getIso(item);
    if (!iso) continue;
    const key = new Intl.DateTimeFormat('en-CA', {
      timeZone: timeZone || undefined,
      year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date(iso));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, dayItems]) => ({ date, items: dayItems }));
}

export function recurrenceLabel(recurrence) {
  if (!recurrence || recurrence.type === 'none') return '';
  const names = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  if (recurrence.type === 'weekdays') {
    return `Every ${(recurrence.weekdays || []).map((d) => names[d]).join(', ')}`;
  }
  const base = { daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' }[recurrence.type] || recurrence.type;
  return recurrence.interval > 1 ? `${base} (every ${recurrence.interval})` : base;
}

export const PRIORITY_STYLES = {
  urgent: 'bg-red-500/15 text-red-400',
  high: 'bg-amber-500/15 text-amber-400',
  medium: 'bg-blue-500/15 text-blue-400',
  low: 'bg-panel-2 text-text-3',
};

// datetime-local input value (local wall time) from an ISO instant.
export function toLocalInputValue(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
