// Unified integration status (Phase 9) — one honest snapshot for
// the shell's connection dots, the dashboard cards and Settings →
// Integrations. Every state comes from the owning service's real
// status; nothing here connects, launches a browser, or fabricates
// a "connected". States:
//   connected      verified/configured and usable
//   not_connected  set up (or set-up-able) but not linked yet
//   not_configured credentials missing in backend/.env
//   degraded       configured but the last real check failed
//   unknown        cannot tell right now — never shown as connected
//   local          on-device store, ready (projects/documents)
const { providerStatus } = require('../providers');
const whatsapp = require('./whatsappService');
const email = require('./emailService');
const calendarOAuth = require('./googleCalendarOAuth');
const metaOAuth = require('./metaOAuth');
const youtubeOAuth = require('./youtubeOAuth');
const authService = require('./authService');
const { isSupabaseConfigured } = require('../config/supabase');
const devProjects = require('./devProjects');
const documents = require('./documents');
const agentTasks = require('./agentTasks');
const notifications = require('./notifications');

const NOT_OWNER = 'Connected under the primary account on this device. It is not available for this account yet.';

function oauthEntry(id, label, status, docs, view) {
  return {
    id,
    label,
    state: status.connected ? 'connected' : status.configured ? 'not_connected' : 'not_configured',
    account: status.account || null,
    detail: status.detail || '',
    docs,
    view,
  };
}

async function getIntegrations(user) {
  const userId = user.id;
  const owner = authService.isIntegrationOwner(user);
  const provider = providerStatus();

  let whatsappEntry;
  if (!owner) {
    whatsappEntry = { id: 'whatsapp', label: 'WhatsApp', state: 'not_connected', account: null, detail: NOT_OWNER, docs: 'docs/whatsapp.md', view: 'whatsapp' };
  } else {
    try {
      const wa = await whatsapp.peekStatus();
      const state =
        wa.status === 'connected' ? 'connected'
        : wa.status === 'unknown' || wa.status === 'reconnecting' ? 'unknown'
        : 'not_connected';
      whatsappEntry = {
        id: 'whatsapp', label: 'WhatsApp', state,
        account: wa.phone || null,
        detail: wa.detail || (state === 'connected' ? 'Connected — sends wait for your approval.' : 'Not connected.'),
        docs: 'docs/whatsapp.md', view: 'whatsapp',
      };
    } catch (err) {
      whatsappEntry = { id: 'whatsapp', label: 'WhatsApp', state: 'unknown', account: null, detail: `Could not check WhatsApp status: ${err.message}`, docs: 'docs/whatsapp.md', view: 'whatsapp' };
    }
  }

  let emailEntry;
  if (!owner) {
    emailEntry = { id: 'email', label: 'Email', state: 'not_connected', account: null, detail: NOT_OWNER, docs: 'docs/email.md', view: 'email' };
  } else {
    const st = email.getStatus(userId);
    emailEntry = {
      id: 'email',
      label: 'Email',
      state: !st.configured ? 'not_configured'
        : st.verified === false ? 'degraded'
        : st.verified === null ? 'unknown'
        : 'connected',
      account: st.account || null,
      detail: st.detail || '',
      readingConfigured: Boolean(st.readingConfigured),
      authMethod: st.authMethod || null,
      docs: 'docs/email.md',
      view: 'email',
    };
  }

  const projects = devProjects.listProjects(userId);
  const docs = documents.listDocuments(userId, {});

  const integrations = [
    {
      id: 'ai',
      label: `AI provider (${provider.label || provider.id || 'Groq'})`,
      state: !provider.configured ? 'not_configured' : provider.degraded ? 'degraded' : 'connected',
      account: provider.chatModel || null,
      detail: !provider.configured
        ? 'No API key configured. Add GROQ_API_KEY to backend/.env and restart the backend.'
        : provider.degraded
          ? (provider.lastError?.message || 'The provider rejected the last request — check the API key in backend/.env.')
          : `Configured · chat ${provider.chatModel} · speech-to-text ${provider.transcriptionModel}.`,
      docs: 'docs/project-architecture.md',
      view: 'settings',
    },
    whatsappEntry,
    emailEntry,
    oauthEntry('calendar', 'Google Calendar', calendarOAuth.getStatus(userId), 'docs/calendar-tasks.md', 'planner'),
    oauthEntry('instagram', 'Instagram', metaOAuth.getStatus(userId), 'docs/instagram.md', 'instagram'),
    oauthEntry('youtube', 'YouTube', youtubeOAuth.getStatus(userId), 'docs/youtube.md', 'youtube'),
    {
      id: 'memory',
      label: 'Memory (Supabase)',
      state: isSupabaseConfigured() ? 'connected' : 'not_configured',
      account: null,
      detail: isSupabaseConfigured()
        ? 'Supabase is configured; approved memories are used in replies.'
        : 'Supabase is not configured. Add SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY to backend/.env and restart the backend.',
      docs: 'docs/project-architecture.md',
      view: 'memory',
    },
    {
      id: 'developer',
      label: 'Developer projects',
      state: projects.length ? 'local' : 'not_connected',
      account: projects.length ? `${projects.length} project${projects.length === 1 ? '' : 's'} registered` : null,
      detail: projects.length
        ? projects.map((p) => `${p.name}${p.exists ? '' : ' (folder missing)'}`).join(', ')
        : 'No project folders registered yet. Register one in the Developer workspace.',
      docs: 'docs/developer-assistant.md',
      view: 'developer',
    },
    {
      id: 'documents',
      label: 'Documents storage',
      state: 'local',
      account: `${docs.documents.length} document${docs.documents.length === 1 ? '' : 's'} on this device`,
      detail: 'Stored per account on this machine; deletes and overwrites wait for your approval.',
      docs: 'docs/documents.md',
      view: 'documents',
    },
  ];

  const pendingApprovals = agentTasks
    .listTasks(100, userId)
    .filter((t) => t.status === 'awaiting_approval').length;

  return {
    integrations,
    pendingApprovals,
    unreadNotifications: notifications.list(userId, { unreadOnly: true, limit: 1 }).unreadCount,
    checkedAt: new Date().toISOString(),
  };
}

module.exports = { getIntegrations };
