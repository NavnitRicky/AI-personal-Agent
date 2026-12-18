// Pure helpers for the Phase 9 shell / Activity Centre / dashboard.
// Kept dependency-free so they are unit-tested directly
// (frontend/tests/activityUtils.test.js).

// Honest status presentation: failed is never dressed as success,
// pending is visibly waiting, unknown stays unknown.
export const ACTIVITY_STATUS = {
  success: { label: 'Completed', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  pending: { label: 'Pending approval', tone: 'warning' },
  info: { label: 'Info', tone: 'neutral' },
};

export function activityStatus(status) {
  return ACTIVITY_STATUS[status] || { label: status ? String(status) : 'Unknown', tone: 'neutral' };
}

// Group an activity entry into a filterable type, from its action
// prefix first (most specific), then its source.
export function activityCategory(entry) {
  const action = String(entry?.action || '');
  const source = String(entry?.source || '');
  if (/^(whatsapp|email|calendar|instagram|youtube)_(connected|disconnected|connect|reconnect)/.test(action)) return 'connections';
  if (action.startsWith('whatsapp') || source === 'whatsapp') return 'whatsapp';
  if (action.startsWith('email') || source === 'email') return 'email';
  if (action.startsWith('calendar') || action.startsWith('reminder') || action.startsWith('task')) return 'planner';
  if (action.startsWith('instagram') || action.startsWith('youtube')) return 'publishing';
  if (action.startsWith('dev_') || source === 'developer') return 'developer';
  if (action.startsWith('document') || source === 'documents') return 'documents';
  if (action.startsWith('orchestration') || source === 'orchestration' || source === 'agent') return 'agent';
  return 'other';
}

export const ACTIVITY_CATEGORIES = [
  ['all', 'All types'],
  ['agent', 'Agent & approvals'],
  ['connections', 'Connections'],
  ['whatsapp', 'WhatsApp'],
  ['email', 'Email'],
  ['planner', 'Calendar & tasks'],
  ['publishing', 'Publishing'],
  ['developer', 'Developer'],
  ['documents', 'Documents'],
  ['other', 'Other'],
];

export function filterActivity(entries, { category = 'all', status = 'all', search = '' } = {}) {
  const q = String(search || '').trim().toLowerCase();
  return (entries || []).filter((e) => {
    if (category !== 'all' && activityCategory(e) !== category) return false;
    if (status !== 'all' && e.status !== status) return false;
    if (q && !`${e.action} ${e.details || ''} ${e.result || ''} ${e.error || ''}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

export function humanizeAction(action) {
  const text = String(action || 'activity').replace(/[._]+/g, ' ').trim();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Badge text: hidden at zero, capped so the pill never stretches.
export function badgeLabel(count) {
  const n = Number(count) || 0;
  if (n <= 0) return null;
  return n > 99 ? '99+' : String(n);
}

// Integration state -> dot/label. Unknown and degraded must never
// render as connected.
export const INTEGRATION_STATE = {
  connected: { label: 'Connected', tone: 'success' },
  local: { label: 'Ready on this device', tone: 'success' },
  not_connected: { label: 'Not connected', tone: 'neutral' },
  not_configured: { label: 'Not configured', tone: 'warning' },
  degraded: { label: 'Needs attention', tone: 'danger' },
  unknown: { label: 'Status unknown', tone: 'warning' },
};

export function integrationState(state) {
  return INTEGRATION_STATE[state] || INTEGRATION_STATE.unknown;
}

export function integrationById(integrations, id) {
  return (integrations || []).find((i) => i.id === id) || null;
}

// Which integration (if any) a nav module's dot reflects.
export const MODULE_INTEGRATION = {
  chat: 'ai',
  voice: 'ai',
  agent: 'ai',
  memory: 'memory',
  whatsapp: 'whatsapp',
  email: 'email',
  planner: 'calendar',
  instagram: 'instagram',
  youtube: 'youtube',
  developer: 'developer',
  documents: 'documents',
};

export function formatWhen(iso, now = new Date()) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const sameDay = d.toDateString() === now.toDateString();
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return `Today ${time}`;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`;
}
