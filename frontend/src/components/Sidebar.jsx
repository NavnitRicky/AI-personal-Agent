import { useMemo, useState } from 'react';
import { initialsFor } from '../utils/authValidation.js';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Activity,
  AudioLines,
  Bot,
  Brain,
  CalendarDays,
  Camera,
  Code2,
  FileText,
  Home as HomeIcon,
  LogOut,
  Mail,
  Menu,
  MessageCircle,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Play,
  Plus,
  Search,
  Settings,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { MODULE_INTEGRATION, integrationById } from './activityUtils.js';
import { CountBadge, StatusDot } from './shellUtils.jsx';

// Unified module navigation (Phase 9). Every module is reachable
// from here on desktop and from the drawer / bottom bar on mobile.
// Dots reflect real backend integration status (unknown until the
// first check returns — never a fake green).
export const MODULES = [
  { id: 'dashboard', label: 'Home', icon: HomeIcon },
  { id: 'chat', label: 'Chat', icon: MessageSquare },
  { id: 'voice', label: 'Voice', icon: AudioLines },
  { id: 'agent', label: 'Agent', icon: Bot },
  { id: 'memory', label: 'Memory', icon: Brain },
  { id: 'whatsapp', label: 'WhatsApp', icon: MessageCircle },
  { id: 'email', label: 'Email', icon: Mail },
  { id: 'planner', label: 'Calendar & Tasks', icon: CalendarDays },
  { id: 'instagram', label: 'Instagram', icon: Camera },
  { id: 'youtube', label: 'YouTube', icon: Play },
  { id: 'developer', label: 'Developer', icon: Code2 },
  { id: 'documents', label: 'Documents', icon: FileText },
  { id: 'activity', label: 'Activity', icon: Activity },
  { id: 'settings', label: 'Settings', icon: Settings },
];

function groupConversations(list) {
  const startOfDay = (d) => {
    const x = new Date(d);
    x.setHours(0, 0, 0, 0);
    return x.getTime();
  };
  const today = startOfDay(new Date());
  const yesterday = today - 24 * 60 * 60 * 1000;
  const weekAgo = today - 7 * 24 * 60 * 60 * 1000;
  const groups = { Today: [], Yesterday: [], 'Previous 7 days': [], Older: [] };
  for (const c of list) {
    const t = startOfDay(c.updatedAt || c.createdAt || Date.now());
    if (t >= today) groups.Today.push(c);
    else if (t >= yesterday) groups.Yesterday.push(c);
    else if (t >= weekAgo) groups['Previous 7 days'].push(c);
    else groups.Older.push(c);
  }
  return Object.entries(groups).filter(([, items]) => items.length > 0);
}

function ModuleNav({ view, onNavigate, collapsed, integrations, pendingApprovals, unreadNotifications }) {
  return (
    <nav aria-label="Modules" className="px-2 pb-2">
      <ul className="space-y-0.5">
        {MODULES.map(({ id, label, icon: Icon }) => {
          const active = view === id;
          const integrationId = MODULE_INTEGRATION[id];
          const integration = integrationId ? integrationById(integrations, integrationId) : null;
          const badge =
            id === 'agent' || id === 'activity' ? pendingApprovals
            : 0;
          const unreadBadge = id === 'activity' ? unreadNotifications : 0;
          return (
            <li key={id}>
              <button
                type="button"
                onClick={() => onNavigate(id)}
                aria-current={active ? 'page' : undefined}
                title={collapsed ? label : undefined}
                aria-label={
                  collapsed
                    ? `${label}${badge ? `, ${badge} pending approvals` : ''}${unreadBadge ? `, ${unreadBadge} unread notifications` : ''}`
                    : undefined
                }
                className={`relative flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition ${
                  active ? 'bg-panel-2 text-text' : 'text-text-2 hover:bg-panel-2/70 hover:text-text'
                } ${collapsed ? 'justify-center' : ''}`}
              >
                {active && (
                  <span aria-hidden className="absolute left-0 top-1/2 h-5 w-0.5 -translate-y-1/2 rounded-full bg-gradient-to-b from-violet-500 to-blue-500" />
                )}
                <span className="relative shrink-0">
                  <Icon className={`h-4 w-4 ${active ? 'text-accent' : 'text-text-3'}`} aria-hidden />
                  {collapsed && (badge > 0 || unreadBadge > 0) && (
                    <span aria-hidden className="absolute -right-1.5 -top-1.5 h-2 w-2 rounded-full bg-amber-500" />
                  )}
                </span>
                {!collapsed && <span className="min-w-0 flex-1 truncate text-sm">{label}</span>}
                {!collapsed && integration && <StatusDot state={integration.state} />}
                {!collapsed && badge > 0 && <CountBadge count={badge} label="pending approvals" />}
                {!collapsed && unreadBadge > 0 && badge === 0 && (
                  <CountBadge count={unreadBadge} label="unread notifications" />
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function SidebarContent({
  conversations,
  currentId,
  searchQuery,
  onSearchChange,
  collapsed,
  onToggleCollapse,
  onNewChat,
  onOpen,
  onDelete,
  onRename,
  onCloseMobile,
  user,
  onLogout,
  view,
  onNavigate,
  integrations,
  pendingApprovals,
  unreadNotifications,
}) {
  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter(
      (c) =>
        (c.title || '').toLowerCase().includes(q) ||
        (c.preview || '').toLowerCase().includes(q)
    );
  }, [conversations, searchQuery]);
  const groups = useMemo(() => groupConversations(filtered), [filtered]);
  const [renamingId, setRenamingId] = useState(null);
  const [renameText, setRenameText] = useState('');
  const commitRename = (id) => {
    const title = renameText.trim();
    setRenamingId(null);
    if (title && onRename) onRename(id, title);
  };

  return (
    <div className="flex h-full flex-col bg-sidebar">
      <div className="flex items-center gap-3 px-4 pt-4 pb-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 to-blue-500 text-white shadow-lg shadow-violet-500/40 ring-1 ring-white/15">
          <Sparkles className="h-5 w-5" aria-hidden />
        </div>
        {!collapsed && (
          <div className="min-w-0 flex-1">
            <p className="truncate text-[15px] font-bold leading-tight text-text">MyPersonalAI</p>
            <p className="truncate text-xs text-text-3">Your personal assistant</p>
          </div>
        )}
        <button
          type="button"
          onClick={onToggleCollapse}
          title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
          className="hidden rounded-lg p-1.5 text-text-3 transition hover:bg-panel-2 hover:text-text md:block"
        >
          {collapsed ? <PanelLeftOpen className="h-4 w-4" /> : <PanelLeftClose className="h-4 w-4" />}
        </button>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close menu"
            className="rounded-lg p-1.5 text-text-3 transition hover:bg-panel-2 hover:text-text md:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      <div className="px-3 pb-2">
        <button
          type="button"
          onClick={onNewChat}
          title="New chat"
          className="btn-primary flex w-full items-center justify-center gap-2 rounded-xl px-3 py-2.5 text-sm font-semibold text-white shadow-md shadow-violet-600/25 transition hover:opacity-90 active:scale-[0.98]"
        >
          <Plus className="h-4 w-4" aria-hidden />
          {!collapsed && 'New chat'}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <ModuleNav
          view={view}
          onNavigate={onNavigate}
          collapsed={collapsed}
          integrations={integrations}
          pendingApprovals={pendingApprovals}
          unreadNotifications={unreadNotifications}
        />

        {!collapsed && (
          <>
            <div className="px-3 pb-2 pt-1">
              <div className="flex items-center gap-2 rounded-xl border border-border bg-input px-3 py-2">
                <Search className="h-4 w-4 shrink-0 text-text-3" aria-hidden />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => onSearchChange(e.target.value)}
                  placeholder="Search conversations"
                  aria-label="Search conversations"
                  className="w-full bg-transparent text-sm text-text outline-none placeholder:text-text-3"
                />
              </div>
            </div>
            <div className="px-2 pb-2">
              {groups.length === 0 && (
                <p className="px-3 pt-1 text-[13px] leading-relaxed text-text-3">
                  {conversations.length === 0
                    ? 'No saved chats yet. Your chats will appear here after you speak or type.'
                    : 'No conversations match your search.'}
                </p>
              )}
              {groups.map(([label, items]) => (
                <div key={label} className="pt-2">
                  <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-text-3">{label}</p>
                  {items.map((c) => (
                    <div
                      key={c.id}
                      role="button"
                      tabIndex={0}
                      aria-label={`Open chat: ${c.title}`}
                      aria-current={c.id === currentId && view === 'chat' ? 'true' : undefined}
                      onClick={() => onOpen(c.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onOpen(c.id);
                        }
                      }}
                      className={`group relative flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 transition ${
                        c.id === currentId && view === 'chat' ? 'bg-panel-2' : 'hover:bg-panel-2/70'
                      }`}
                    >
                      <MessageSquare className={`h-4 w-4 shrink-0 ${c.id === currentId ? 'text-accent' : 'text-text-3'}`} aria-hidden />
                      <div className="min-w-0 flex-1">
                        {renamingId === c.id ? (
                          <input
                            autoFocus
                            value={renameText}
                            onChange={(e) => setRenameText(e.target.value)}
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => {
                              e.stopPropagation();
                              if (e.key === 'Enter') commitRename(c.id);
                              if (e.key === 'Escape') setRenamingId(null);
                            }}
                            onBlur={() => commitRename(c.id)}
                            aria-label="Rename chat"
                            className="w-full rounded-md border border-border bg-input px-1.5 py-0.5 text-sm text-text outline-none"
                          />
                        ) : (
                          <>
                            <p className="truncate text-sm text-text">{c.title}</p>
                            <p className="truncate text-xs text-text-3">
                              {c.messageCount} messages{(c.matchedPreview || c.preview) ? ` · ${c.matchedPreview || c.preview}` : ''}
                            </p>
                          </>
                        )}
                      </div>
                      {onRename && renamingId !== c.id && (
                        <button
                          type="button"
                          title="Rename this chat"
                          aria-label={`Rename ${c.title}`}
                          onClick={(e) => { e.stopPropagation(); setRenamingId(c.id); setRenameText(c.title); }}
                          className="rounded p-1 text-text-3 opacity-0 transition hover:bg-bg hover:text-text group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100"
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        title="Delete this chat"
                        aria-label={`Delete ${c.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDelete(c.id, c.title);
                        }}
                        className="rounded p-1 text-text-3 opacity-0 transition hover:bg-bg hover:text-red-400 group-hover:opacity-100 group-focus-within:opacity-100 focus:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="border-t border-border p-2">
        <div className="flex w-full items-center gap-3 rounded-lg px-2 py-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-violet-500 to-blue-500 text-xs font-bold text-white" aria-hidden>
            {initialsFor(user)}
          </span>
          {!collapsed && (
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-text">{user?.name || user?.email || 'Signed in'}</span>
              <span className="block truncate text-xs text-text-3">{user?.email || ''}</span>
            </span>
          )}
          {onLogout && (
            <button
              type="button"
              onClick={onLogout}
              title="Log out"
              aria-label="Log out"
              className="shrink-0 rounded-lg p-1.5 text-text-3 transition hover:bg-panel-2 hover:text-text"
            >
              <LogOut className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

// Mobile bottom navigation: the five most-used modules plus More
// (the drawer), so every module stays reachable on a phone.
export function MobileBottomNav({ view, onNavigate, onOpenMore, pendingApprovals, unreadNotifications }) {
  const items = [
    { id: 'dashboard', label: 'Home', icon: HomeIcon },
    { id: 'chat', label: 'Chat', icon: MessageSquare },
    { id: 'agent', label: 'Agent', icon: Bot, badge: pendingApprovals },
    { id: 'activity', label: 'Activity', icon: Activity, badge: pendingApprovals + unreadNotifications },
  ];
  return (
    <nav
      aria-label="Primary"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-panel/95 backdrop-blur md:hidden"
      style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
    >
      <ul className="grid grid-cols-5">
        {items.map(({ id, label, icon: Icon, badge }) => {
          const active = view === id;
          return (
            <li key={id}>
              <button
                type="button"
                onClick={() => onNavigate(id)}
                aria-current={active ? 'page' : undefined}
                aria-label={badge ? `${label}, ${badge} needing attention` : label}
                className={`relative flex w-full flex-col items-center gap-0.5 py-2 text-[11px] font-medium transition ${
                  active ? 'text-accent' : 'text-text-3'
                }`}
              >
                <span className="relative">
                  <Icon className="h-5 w-5" aria-hidden />
                  {badge > 0 && (
                    <span aria-hidden className="absolute -right-2.5 -top-1.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-500 px-1 text-[9px] font-bold text-black">
                      {badge > 99 ? '99+' : badge}
                    </span>
                  )}
                </span>
                {label}
              </button>
            </li>
          );
        })}
        <li>
          <button
            type="button"
            onClick={onOpenMore}
            aria-label="More modules"
            className="flex w-full flex-col items-center gap-0.5 py-2 text-[11px] font-medium text-text-3 transition"
          >
            <Menu className="h-5 w-5" aria-hidden />
            More
          </button>
        </li>
      </ul>
    </nav>
  );
}

export default function Sidebar(props) {
  const { collapsed, mobileOpen, onCloseMobile } = props;
  return (
    <>
      <motion.aside
        animate={{ width: collapsed ? 72 : 280 }}
        transition={{ type: 'spring', stiffness: 320, damping: 32 }}
        className="hidden shrink-0 overflow-hidden border-r border-border md:block"
        aria-label="Sidebar"
      >
        <SidebarContent {...props} />
      </motion.aside>

      <AnimatePresence>
        {mobileOpen && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              onClick={onCloseMobile}
              className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm md:hidden"
            />
            <motion.aside
              initial={{ x: -300 }}
              animate={{ x: 0 }}
              exit={{ x: -300 }}
              transition={{ type: 'spring', stiffness: 320, damping: 32 }}
              className="fixed inset-y-0 left-0 z-50 w-[280px] border-r border-border md:hidden"
              role="dialog"
              aria-modal="true"
              aria-label="Menu"
            >
              <SidebarContent {...props} collapsed={false} onCloseMobile={onCloseMobile} />
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
