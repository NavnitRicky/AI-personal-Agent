import { useMemo } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';

// Group saved chats by their updated date, using the real
// createdAt / updatedAt the backend returns per conversation.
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
  onOpenSettings,
  onCloseMobile,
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

  return (
    <div className="flex h-full flex-col bg-sidebar">
      {/* Logo + assistant name */}
      <div className="flex items-center gap-3 px-4 pt-4 pb-3">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-violet-500 to-blue-500 text-white shadow-lg shadow-violet-500/40 ring-1 ring-white/15">
          <Sparkles className="h-5 w-5" />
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

      {/* New chat */}
      <div className="px-3 pb-2">
        <button
          type="button"
          onClick={onNewChat}
          title="New chat"
          className="flex w-full items-center justify-center gap-2 rounded-xl btn-primary px-3 py-2.5 text-sm font-semibold text-white shadow-md shadow-violet-600/25 transition hover:opacity-90 active:scale-[0.98]"
        >
          <Plus className="h-4 w-4" />
          {!collapsed && 'New chat'}
        </button>
      </div>

      {/* Search conversations */}
      {!collapsed && (
        <div className="px-3 pb-2">
          <div className="flex items-center gap-2 rounded-xl border border-border bg-input px-3 py-2">
            <Search className="h-4 w-4 shrink-0 text-text-3" />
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
      )}

      {/* Recent conversation history */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {collapsed ? (
          <div className="flex flex-col items-center gap-1 pt-1">
            {filtered.slice(0, 12).map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => onOpen(c.id)}
                title={c.title}
                className={`rounded-lg p-2.5 transition ${
                  c.id === currentId ? 'bg-panel-2 text-accent' : 'text-text-3 hover:bg-panel-2 hover:text-text'
                }`}
              >
                <MessageSquare className="h-4 w-4" />
              </button>
            ))}
          </div>
        ) : (
          <>
            {groups.length === 0 && (
              <p className="px-3 pt-3 text-[13px] leading-relaxed text-text-3">
                {conversations.length === 0
                  ? 'No saved chats yet. Your chats will appear here after you speak or type.'
                  : 'No conversations match your search.'}
              </p>
            )}
            {groups.map(([label, items]) => (
              <div key={label} className="pt-2">
                <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-text-3">
                  {label}
                </p>
                {items.map((c) => (
                  <div
                    key={c.id}
                    role="button"
                    tabIndex={0}
                    aria-label={`Open chat: ${c.title}`}
                    onClick={() => onOpen(c.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onOpen(c.id);
                      }
                    }}
                    className={`group relative flex cursor-pointer items-center gap-2 rounded-lg px-3 py-2 transition ${
                      c.id === currentId ? 'bg-panel-2' : 'hover:bg-panel-2/70'
                    }`}
                  >
                    {c.id === currentId && (
                      <span aria-hidden className="absolute left-0 top-1/2 h-5 w-0.5 -translate-y-1/2 rounded-full bg-gradient-to-b from-violet-500 to-blue-500" />
                    )}
                    <MessageSquare
                      className={`h-4 w-4 shrink-0 ${c.id === currentId ? 'text-accent' : 'text-text-3'}`}
                    />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm text-text">{c.title}</p>
                      <p className="truncate text-xs text-text-3">
                        {c.messageCount} messages{c.preview ? ` · ${c.preview}` : ''}
                      </p>
                    </div>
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
          </>
        )}
      </div>

      {/* Settings + profile */}
      <div className="border-t border-border p-2">
        <button
          type="button"
          onClick={onOpenSettings}
          className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition hover:bg-panel-2"
        >
          <Settings className="h-4 w-4 shrink-0 text-text-3" />
          {!collapsed && <span className="flex-1 text-sm text-text">Settings</span>}
        </button>
        <button
          type="button"
          onClick={onOpenSettings}
          title="Profile and settings"
          className="mt-1 flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left transition hover:bg-panel-2"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-violet-500 to-blue-500 text-xs font-bold text-white">
            NK
          </span>
          {!collapsed && (
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium text-text">Navnit Kumar</span>
              <span className="block truncate text-xs text-text-3">NavnitRicky · GitHub</span>
            </span>
          )}
        </button>
      </div>
    </div>
  );
}

export default function Sidebar(props) {
  const { collapsed, mobileOpen, onCloseMobile } = props;
  return (
    <>
      {/* Desktop sidebar — collapsible with a smooth width animation */}
      <motion.aside
        animate={{ width: collapsed ? 72 : 280 }}
        transition={{ type: 'spring', stiffness: 320, damping: 32 }}
        className="hidden shrink-0 overflow-hidden border-r border-border md:block"
      >
        <SidebarContent {...props} />
      </motion.aside>

      {/* Mobile navigation drawer */}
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
            >
              <SidebarContent {...props} collapsed={false} onCloseMobile={onCloseMobile} />
            </motion.aside>
          </>
        )}
      </AnimatePresence>
    </>
  );
}
