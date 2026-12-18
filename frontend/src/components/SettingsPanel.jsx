import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Bot,
  CalendarDays,
  Camera,
  KeyRound,
  LogOut,
  UserRound,
  Brain,
  Mail,
  MessageCircle,
  MessageSquareText,
  Mic,
  Moon,
  Play,
  Plug,
  Shield,
  Sun,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import AgentTaskHistory from './AgentTaskHistory.jsx';
import IntegrationsPanel from './IntegrationsPanel.jsx';
import { useDialogA11y } from '../hooks/useDialogA11y.js';
import MemoryManager from './MemoryManager.jsx';
import WhatsAppSettings from './WhatsAppSettings.jsx';
import EmailSettings from './EmailSettings.jsx';
import CalendarSettings from './CalendarSettings.jsx';
import { InstagramSettings, YouTubeSettings } from './SocialSettings.jsx';
import {
  getProviderStatus,
  changePassword,
  listSessions,
  revokeOtherSessions,
} from '../services/apiService.js';

// Settings — every control here does something real. Nothing is a
// placeholder: theme flips the app, voice settings feed the browser
// speech voice, auto-save gates the history save, and Delete all
// really deletes every saved chat through the backend API.
function Section({ icon: Icon, title, children, id }) {
  return (
    <section id={id} className="scroll-mt-4 border-b border-border px-5 py-6 last:border-b-0">
      <h3 className="flex items-center gap-2.5 text-[11px] font-semibold uppercase tracking-[0.12em] text-text-2">
        <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-accent-soft text-accent">
          <Icon className="h-3.5 w-3.5" />
        </span>
        {title}
      </h3>
      <div className="mt-4 space-y-4">{children}</div>
    </section>
  );
}

function Row({ label, hint, children }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0">
        <p className="text-sm text-text">{label}</p>
        {hint && <p className="mt-0.5 text-xs leading-relaxed text-text-3">{hint}</p>}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function Toggle({ on, onChange, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={() => onChange(!on)}
      className={`relative h-6 w-11 shrink-0 rounded-full transition ${on ? 'bg-violet-600' : 'bg-panel-2'}`}
    >
      <span
        className={`absolute top-0.5 h-5 w-5 rounded-full bg-white shadow transition-all ${on ? 'left-[22px]' : 'left-0.5'}`}
      />
    </button>
  );
}

export default function SettingsPanel({
  open,
  onClose,
  theme,
  setTheme,
  replyMode,
  setReplyMode,
  handsFree,
  onToggleHandsFree,
  voiceRate,
  setVoiceRate,
  voicePitch,
  setVoicePitch,
  voiceName,
  setVoiceName,
  autoSave,
  setAutoSave,
  backendOnline,
  conversationCount,
  onDeleteAll,
  user,
  onLogout,
  onNavigate,
}) {
  const dialogRef = useDialogA11y(open, onClose);
  const [voices, setVoices] = useState([]);
  const [provider, setProvider] = useState(null);
  useEffect(() => {
    if (!open) return;
    getProviderStatus().then(setProvider).catch(() => setProvider(null));
  }, [open]);

  // Load the browser's real speech voices (Chrome loads them async).
  useEffect(() => {
    if (!('speechSynthesis' in window)) return;
    const load = () => setVoices(window.speechSynthesis.getVoices().filter((v) => v.lang?.toLowerCase().startsWith('en')));
    load();
    window.speechSynthesis.addEventListener('voiceschanged', load);
    return () => window.speechSynthesis.removeEventListener('voiceschanged', load);
  }, []);

  return (
    <AnimatePresence>
      {open && (
        <>
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={onClose}
            className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm"
          />
          <motion.aside
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Settings"
            tabIndex={-1}
            initial={{ x: 420 }}
            animate={{ x: 0 }}
            exit={{ x: 420 }}
            transition={{ type: 'spring', stiffness: 320, damping: 32 }}
            className="fixed inset-y-0 right-0 z-50 flex w-full max-w-md flex-col border-l border-border bg-panel shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-border px-5 py-4">
              <h2 className="text-base font-bold text-text">Settings</h2>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close settings"
                className="rounded-lg p-1.5 text-text-3 transition hover:bg-panel-2 hover:text-text"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              <Section icon={Sun} title="Appearance">
                <Row label="Theme" hint="Dark is the default. Your choice is remembered.">
                  <div className="flex rounded-full border border-border bg-bg p-1">
                    <button
                      type="button"
                      onClick={() => setTheme('dark')}
                      className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${theme === 'dark' ? 'bg-panel-2 text-text shadow' : 'text-text-2'}`}
                    >
                      <Moon className="h-3.5 w-3.5" /> Dark
                    </button>
                    <button
                      type="button"
                      onClick={() => setTheme('light')}
                      className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${theme === 'light' ? 'bg-panel-2 text-text shadow' : 'text-text-2'}`}
                    >
                      <Sun className="h-3.5 w-3.5" /> Light
                    </button>
                  </div>
                </Row>
              </Section>

              <Section icon={Plug} title="Integrations" id="settings-integrations">
                <p className="text-xs leading-relaxed text-text-3">
                  Every connection in one place, with its real status. Connect or disconnect here,
                  or jump to the detailed section below. Setup guides live in the project
                  folder&rsquo;s <span className="font-mono">docs/</span> directory.
                </p>
                <IntegrationsPanel onNavigate={onNavigate} />
              </Section>

              <Section icon={Mic} title="Voice">
                <Row label="Reply mode" hint="Voice: replies are spoken out loud. Text: replies stay as text.">
                  <div className="flex rounded-full border border-border bg-bg p-1">
                    <button
                      type="button"
                      onClick={() => setReplyMode('voice')}
                      className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${replyMode === 'voice' ? 'btn-primary text-white shadow' : 'text-text-2'}`}
                    >
                      <Volume2 className="h-3.5 w-3.5" /> Voice
                    </button>
                    <button
                      type="button"
                      onClick={() => setReplyMode('text')}
                      className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition ${replyMode === 'text' ? 'btn-primary text-white shadow' : 'text-text-2'}`}
                    >
                      <MessageSquareText className="h-3.5 w-3.5" /> Text
                    </button>
                  </div>
                </Row>
                <Row label="Hands-free listening" hint="When on, the app listens and replies without you pressing the mic.">
                  <Toggle on={handsFree} onChange={onToggleHandsFree} label="Hands-free listening" />
                </Row>
                <div>
                  <div className="flex justify-between text-sm">
                    <span className="text-text">Speech rate</span>
                    <span className="text-text-3">{voiceRate.toFixed(1)}×</span>
                  </div>
                  <input
                    type="range"
                    min="0.5"
                    max="1.5"
                    step="0.1"
                    value={voiceRate}
                    onChange={(e) => setVoiceRate(Number(e.target.value))}
                    aria-label="Speech rate"
                    className="mt-2 w-full accent-violet-600"
                  />
                </div>
                <div>
                  <div className="flex justify-between text-sm">
                    <span className="text-text">Speech pitch</span>
                    <span className="text-text-3">{voicePitch.toFixed(1)}</span>
                  </div>
                  <input
                    type="range"
                    min="0.5"
                    max="1.5"
                    step="0.1"
                    value={voicePitch}
                    onChange={(e) => setVoicePitch(Number(e.target.value))}
                    aria-label="Speech pitch"
                    className="mt-2 w-full accent-violet-600"
                  />
                </div>
                <div>
                  <label htmlFor="voice-select" className="text-sm text-text">Reply voice</label>
                  <select
                    id="voice-select"
                    value={voiceName}
                    onChange={(e) => setVoiceName(e.target.value)}
                    className="mt-2 w-full rounded-xl border border-border bg-input px-3 py-2 text-sm text-text outline-none"
                  >
                    <option value="">Default (browser voice)</option>
                    {voices.map((v) => (
                      <option key={v.name} value={v.name}>
                        {v.name} ({v.lang})
                      </option>
                    ))}
                  </select>
                  <p className="mt-1.5 text-xs text-text-3">Voices come from your browser / operating system.</p>
                </div>
              </Section>

              <Section icon={Brain} title="AI">
                <div className="space-y-2 text-sm">
                  <p className="flex justify-between"><span className="text-text-3">Provider</span><span className="text-text">{provider?.label || 'Groq (free tier)'}</span></p>
                  <p className="flex justify-between">
                    <span className="text-text-3">Status</span>
                    <span className={!provider ? 'text-text-3' : provider.degraded ? 'text-red-400' : provider.configured ? 'text-green-400' : 'text-amber-400'}>
                      {!provider ? 'Checking…' : provider.degraded ? '● Key rejected — check backend/.env' : provider.configured ? '● Configured' : '● Not configured (no API key)'}
                    </span>
                  </p>
                  {provider?.lastError && !provider.degraded && (
                    <p className="text-xs text-amber-400">Last provider error: {provider.lastError.message}</p>
                  )}
                  <p className="flex justify-between"><span className="text-text-3">Chat model</span><span className="font-mono text-xs text-text">{provider?.chatModel || 'openai/gpt-oss-120b'}</span></p>
                  <p className="flex justify-between"><span className="text-text-3">Speech to text</span><span className="font-mono text-xs text-text">{provider?.transcriptionModel || 'whisper-large-v3-turbo'}</span></p>
                  <p className="flex justify-between"><span className="text-text-3">Spoken replies</span><span className="text-text">Browser voice (free)</span></p>
                  <p className="flex justify-between">
                    <span className="text-text-3">Backend</span>
                    <span className={backendOnline ? 'text-green-400' : 'text-red-400'}>
                      {backendOnline ? '● Online' : '● Offline'}
                    </span>
                  </p>
                </div>
              </Section>

              <Section icon={MessageSquareText} title="Conversations">
                <Row label="Auto-save chats" hint="When on, every chat saves itself and the AI can answer from earlier chats.">
                  <Toggle on={autoSave} onChange={setAutoSave} label="Auto-save chats" />
                </Row>
                <p className="text-xs leading-relaxed text-text-3">
                  {conversationCount} saved conversation{conversationCount === 1 ? '' : 's'} on this computer.
                </p>
              </Section>

              <Section icon={Brain} title="Memory">
                <p className="text-xs leading-relaxed text-text-3">
                  Things the assistant remembers about you — preferences, routines, instructions.
                  Only approved memories are used in replies. Nothing is saved without your approval.
                </p>
                <MemoryManager />
              </Section>

              <Section icon={Bot} title="Agent tasks">
                <p className="text-xs leading-relaxed text-text-3">
                  Web research and browser tasks the agent ran for you. Read-only tasks (searching,
                  opening public pages) run on their own; anything that sends, publishes, buys or
                  deletes always waits for your approval first. WhatsApp sends appear here too.
                </p>
                <AgentTaskHistory refreshKey={open} />
              </Section>

              <Section icon={MessageCircle} title="WhatsApp" id="settings-whatsapp">
                <p className="text-xs leading-relaxed text-text-3">
                  Connect WhatsApp Web so the agent can send WhatsApp messages for you — always after
                  your approval on the task card, never on its own. Scan the QR code with your phone.
                </p>
                <WhatsAppSettings />
              </Section>

              <Section icon={Mail} title="Email" id="settings-email">
                <p className="text-xs leading-relaxed text-text-3">
                  Connect an email account so the agent can send emails for you — always after your
                  approval on the task card, never on its own.
                </p>
                <EmailSettings />
              </Section>

              <Section icon={CalendarDays} title="Calendar, reminders & tasks" id="settings-calendar">
                <p className="text-xs leading-relaxed text-text-3">
                  Local reminders and tasks work without Google. Connect Google Calendar to see and
                  manage events — every change waits for your approval on the exact preview.
                </p>
                <CalendarSettings />
              </Section>

              <Section icon={Camera} title="Instagram" id="settings-instagram">
                <p className="text-xs leading-relaxed text-text-3">
                  Connect an Instagram professional account (Business/Creator, linked to a Facebook Page)
                  for real account/media/insights and approval-gated publishing. Personal accounts cannot
                  connect — Meta does not support them.
                </p>
                <InstagramSettings />
              </Section>

              <Section icon={Play} title="YouTube" id="settings-youtube">
                <p className="text-xs leading-relaxed text-text-3">
                  Connect your YouTube channel for real channel/video/analytics data and approval-gated
                  uploads and metadata updates.
                </p>
                <YouTubeSettings />
              </Section>

              <Section icon={UserRound} title="Account">
                <AccountSettings user={user} onLogout={onLogout} />
              </Section>

              <Section icon={Shield} title="Privacy & security">
                <p className="text-xs leading-relaxed text-text-3">
                  Your chats are stored under your account in <span className="font-mono">backend/data/users/</span> on
                  your own computer only — they are never pushed to GitHub, and other accounts on this
                  device cannot see them. Your password is stored hashed (scrypt), never in plain text.
                  Your Groq key lives in{' '}
                  <span className="font-mono">backend/.env</span> on your computer only. The WhatsApp session
                  lives in <span className="font-mono">backend/data/whatsapp-state.json</span> on your computer
                  only — disconnecting in the WhatsApp section forgets it.
                </p>
                <button
                  type="button"
                  onClick={onDeleteAll}
                  className="flex items-center gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-sm font-medium text-red-400 transition hover:bg-red-500/20"
                >
                  <Trash2 className="h-4 w-4" />
                  Delete all saved chats
                </button>
              </Section>
            </div>
          </motion.aside>
        </>
      )}
    </AnimatePresence>
  );
}


// Account section: who is signed in, change password (current
// password required; other sessions are signed out), session list,
// log out. Every control calls the real auth API.
function AccountSettings({ user, onLogout }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [sessions, setSessions] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    listSessions().then(setSessions).catch(() => setSessions([]));
  }, []);

  const inputClass =
    'w-full rounded-xl border border-border bg-input px-3 py-2 text-sm text-text outline-none placeholder:text-text-3 focus:border-accent';

  const submitPassword = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const data = await changePassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setMessage(
        `Password changed.${data.revokedSessions ? ` ${data.revokedSessions} other session(s) signed out.` : ''}`
      );
      listSessions().then(setSessions).catch(() => {});
    } catch (err) {
      setError(err.message || 'Could not change the password.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-text">
        {user?.name ? `${user.name} · ` : ''}{user?.email}
        {user?.isFirstAccount ? <span className="text-text-3"> (primary account on this device)</span> : null}
      </p>

      <form onSubmit={submitPassword} className="space-y-2.5">
        <p className="flex items-center gap-2 text-sm font-medium text-text">
          <KeyRound className="h-4 w-4 text-text-3" /> Change password
        </p>
        <input
          type="password"
          required
          value={currentPassword}
          onChange={(e) => setCurrentPassword(e.target.value)}
          placeholder="Current password"
          autoComplete="current-password"
          aria-label="Current password"
          className={inputClass}
        />
        <input
          type="password"
          required
          minLength={8}
          value={newPassword}
          onChange={(e) => setNewPassword(e.target.value)}
          placeholder="New password (at least 8 characters)"
          autoComplete="new-password"
          aria-label="New password"
          className={inputClass}
        />
        {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
        {message && <p className="text-sm text-green-400">{message}</p>}
        <button
          type="submit"
          disabled={busy}
          className="btn-primary rounded-xl px-4 py-2 text-sm font-semibold text-white transition hover:opacity-90 disabled:opacity-60"
        >
          Change password
        </button>
      </form>

      <div>
        <p className="text-sm font-medium text-text">Signed-in sessions</p>
        {sessions === null ? (
          <p className="mt-1 text-xs text-text-3">Loading…</p>
        ) : (
          <ul className="mt-2 space-y-1.5">
            {sessions.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3 rounded-xl border border-border bg-panel px-3 py-2 text-xs text-text-2">
                <span className="min-w-0 truncate">
                  {s.current ? 'This session' : 'Another session'} · since {new Date(s.createdAt).toLocaleDateString()}
                </span>
                <span className="shrink-0 text-text-3">expires {new Date(s.expiresAt).toLocaleDateString()}</span>
              </li>
            ))}
          </ul>
        )}
        {sessions && sessions.length > 1 && (
          <button
            type="button"
            className="mt-2.5 rounded-xl border border-border bg-panel px-4 py-2 text-sm font-medium text-text transition hover:bg-panel-2"
            onClick={async () => {
              setError('');
              try {
                await revokeOtherSessions();
                setSessions(await listSessions());
                setMessage('Other sessions signed out.');
              } catch (err) {
                setError(err.message || 'Could not sign out other sessions.');
              }
            }}
          >
            Sign out other sessions
          </button>
        )}
      </div>

      {onLogout && (
        <button
          type="button"
          onClick={onLogout}
          className="flex items-center gap-2 rounded-xl border border-border bg-panel px-4 py-2.5 text-sm font-medium text-text transition hover:bg-panel-2"
        >
          <LogOut className="h-4 w-4" /> Log out
        </button>
      )}
    </div>
  );
}
