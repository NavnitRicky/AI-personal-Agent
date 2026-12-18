import { useCallback, useEffect, useState } from 'react';
import { Brain, Check, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import {
  createMemory,
  deleteMemory,
  getMemoryConfigured,
  listMemories,
  updateMemory,
} from '../services/apiService.js';
import { CATEGORY_LABELS } from './MemoryCards.jsx';
import { showToast } from '../utils/toast.js';

const CATEGORIES = Object.keys(CATEGORY_LABELS);

// Memory Management — the Settings section for the Personal Memory
// System. Everything here is real: counts come from Supabase, and
// every action calls the backend /api/memory routes. Memories are
// only used by the AI after they are approved.
export default function MemoryManager() {
  const [configured, setConfigured] = useState(null); // null = still checking
  const [memories, setMemories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [showAdd, setShowAdd] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [editKey, setEditKey] = useState('');
  const [editValue, setEditValue] = useState('');
  const [newCategory, setNewCategory] = useState('preference');
  const [newKey, setNewKey] = useState('');
  const [newValue, setNewValue] = useState('');
  const [newImportance, setNewImportance] = useState('medium');

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const isConfigured = await getMemoryConfigured();
      setConfigured(isConfigured);
      if (!isConfigured) {
        setMemories([]);
        return;
      }
      setMemories(await listMemories({ limit: 200 }));
    } catch (err) {
      setError(err.message || 'Could not load memories.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const visible = memories.filter((m) => {
    if (categoryFilter !== 'all' && m.category !== categoryFilter) return false;
    if (search.trim()) {
      const q = search.toLowerCase();
      if (!`${m.memory_key} ${m.memory_value}`.toLowerCase().includes(q)) return false;
    }
    return true;
  });

  const counts = {
    total: memories.length,
    approved: memories.filter((m) => m.status === 'approved').length,
    pending: memories.filter((m) => m.status === 'pending').length,
  };
  // "Recently added" really is the newest first (by created date),
  // not just the first three rows the API happened to return.
  const recent = [...memories]
    .sort((a, b) => String(b.created_at || b.updated_at || '').localeCompare(String(a.created_at || a.updated_at || '')))
    .slice(0, 3);

  const act = async (fn, failMsg) => {
    try {
      await fn();
      await refresh();
    } catch (err) {
      showToast(err.message || failMsg);
    }
  };

  const handleAdd = async () => {
    if (!newKey.trim() || !newValue.trim()) return;
    const payload = {
      category: newCategory,
      memory_key: newKey.trim(),
      memory_value: newValue.trim(),
      importance: newImportance,
      source: 'user',
      status: 'approved', // added by the user directly — no approval needed
    };
    try {
      await createMemory(payload);
      await refresh();
    } catch (err) {
      // Duplicate detection: show the existing one, let the user decide.
      if (err.status === 409 && err.data?.duplicate) {
        const dup = err.data.duplicate;
        if (!window.confirm(`A very similar memory already exists:\n\n"${dup.memory_key} — ${dup.memory_value}"\n\nSave yours anyway?`)) return;
        await act(() => createMemory({ ...payload, force: true }), 'Could not add that memory.');
      } else {
        showToast(err.message || 'Could not add that memory.');
        return;
      }
    }
    setNewKey('');
    setNewValue('');
    setShowAdd(false);
  };

  const handleDeleteAll = async () => {
    if (!memories.length) return;
    if (!window.confirm(`Delete ALL ${memories.length} saved memories?\n\nThis cannot be undone.`)) return;
    for (const m of memories) {
      try { await deleteMemory(m.id); } catch { /* keep deleting the rest */ }
    }
    await refresh();
  };

  const startEdit = (m) => {
    setEditingId(m.id);
    setEditKey(m.memory_key);
    setEditValue(m.memory_value);
  };

  const saveEdit = async (m) => {
    if (!editKey.trim() || !editValue.trim()) return;
    await act(
      () => updateMemory(m.id, { memory_key: editKey.trim(), memory_value: editValue.trim() }),
      'Could not save that change.'
    );
    setEditingId(null);
  };

  const handleDelete = async (m) => {
    if (!window.confirm(`Delete this saved memory?\n\n"${m.memory_key}"\n\nThis cannot be undone.`)) return;
    await act(() => deleteMemory(m.id), 'Could not delete that memory.');
  };

  if (configured === false) {
    return (
      <div className="rounded-2xl border border-border bg-bg p-4 text-sm leading-relaxed text-text-2">
        <p className="flex items-center gap-2 font-semibold text-text">
          <Brain className="h-4 w-4 text-accent" /> Supabase is not connected yet
        </p>
        <p className="mt-2">
          Memories are stored in Supabase. To switch it on:
        </p>
        <ol className="mt-2 list-decimal space-y-1 pl-5">
          <li>Create a project at supabase.com, then run the SQL in <span className="font-mono text-xs">backend/supabase/migrations/001_create_memories.sql</span> in its SQL Editor.</li>
          <li>Copy <span className="font-mono text-xs">backend/.env.example</span> values into <span className="font-mono text-xs">backend/.env</span>: <span className="font-mono text-xs">SUPABASE_URL</span> and <span className="font-mono text-xs">SUPABASE_SERVICE_ROLE_KEY</span> (Settings → API in Supabase).</li>
          <li>Restart the backend (<span className="font-mono text-xs">npm run dev:backend</span>) and reopen Settings.</li>
        </ol>
        <p className="mt-2 text-xs text-text-3">
          The service-role key stays on the server only — never in frontend code or in git.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Dashboard */}
      <div className="grid grid-cols-3 gap-2 text-center">
        <div className="rounded-2xl border border-border bg-bg px-2 py-3">
          <p className="text-lg font-bold text-text">{loading ? '…' : counts.total}</p>
          <p className="text-[11px] text-text-3">Saved</p>
        </div>
        <div className="rounded-2xl border border-border bg-bg px-2 py-3">
          <p className="text-lg font-bold text-text">{loading ? '…' : counts.approved}</p>
          <p className="text-[11px] text-text-3">Approved</p>
        </div>
        <div className="rounded-2xl border border-border bg-bg px-2 py-3">
          <p className="text-lg font-bold text-violet-400">{loading ? '…' : counts.pending}</p>
          <p className="text-[11px] text-text-3">Pending approval</p>
        </div>
      </div>

      {error && <p className="text-sm text-red-400">{error}</p>}

      {/* Search + category filter */}
      <div className="flex gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-text-3" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search memories…"
            aria-label="Search memories"
            className="w-full rounded-xl border border-border bg-input py-2 pl-9 pr-3 text-sm text-text outline-none placeholder:text-text-3"
          />
        </div>
        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          aria-label="Filter by category"
          className="shrink-0 rounded-xl border border-border bg-input px-2 py-2 text-sm text-text outline-none"
        >
          <option value="all">All</option>
          {CATEGORIES.map((c) => (
            <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>
          ))}
        </select>
      </div>

      {/* Add manually */}
      {!showAdd ? (
        <button
          type="button"
          onClick={() => setShowAdd(true)}
          className="flex items-center gap-2 rounded-xl border border-border bg-bg px-3 py-2 text-sm font-medium text-text-2 transition hover:text-text"
        >
          <Plus className="h-4 w-4" /> Add a memory manually
        </button>
      ) : (
        <div className="space-y-2 rounded-2xl border border-border bg-bg p-3">
          <div className="flex gap-2">
            <select
              value={newCategory}
              onChange={(e) => setNewCategory(e.target.value)}
              aria-label="Category"
              className="rounded-xl border border-border bg-input px-2 py-2 text-sm text-text outline-none"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>{CATEGORY_LABELS[c]}</option>
              ))}
            </select>
            <select
              value={newImportance}
              onChange={(e) => setNewImportance(e.target.value)}
              aria-label="Importance"
              className="rounded-xl border border-border bg-input px-2 py-2 text-sm text-text outline-none"
            >
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
          </div>
          <input
            value={newKey}
            onChange={(e) => setNewKey(e.target.value)}
            placeholder="What is it about? e.g. Preferred meeting time"
            aria-label="Memory label"
            className="w-full rounded-xl border border-border bg-input px-3 py-2 text-sm text-text outline-none placeholder:text-text-3"
          />
          <textarea
            value={newValue}
            onChange={(e) => setNewValue(e.target.value)}
            rows={2}
            placeholder="What should I remember? e.g. 10 AM"
            aria-label="Memory detail"
            className="w-full resize-none rounded-xl border border-border bg-input px-3 py-2 text-sm text-text outline-none placeholder:text-text-3"
          />
          <div className="flex gap-2">
            <button
              type="button"
              onClick={handleAdd}
              disabled={!newKey.trim() || !newValue.trim()}
              className="rounded-full btn-primary px-3.5 py-1.5 text-xs font-medium text-white transition disabled:opacity-50"
            >
              Save memory
            </button>
            <button
              type="button"
              onClick={() => setShowAdd(false)}
              className="rounded-full border border-border bg-panel px-3.5 py-1.5 text-xs font-medium text-text-2 transition hover:text-text"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* List */}
      {loading ? (
        <p className="text-sm text-text-3">Loading memories…</p>
      ) : visible.length === 0 ? (
        <p className="text-sm text-text-3">
          {memories.length === 0
            ? 'No memories yet. When the assistant notices something worth remembering, it will ask you first — or add one manually above.'
            : 'No memories match that search.'}
        </p>
      ) : (
        <ul className="space-y-2">
          {visible.map((m) => (
            <li key={m.id} className="rounded-2xl border border-border bg-bg p-3">
              {editingId === m.id ? (
                <div className="space-y-2">
                  <input
                    value={editKey}
                    onChange={(e) => setEditKey(e.target.value)}
                    aria-label="Memory label"
                    className="w-full rounded-xl border border-border bg-input px-3 py-2 text-sm text-text outline-none"
                  />
                  <textarea
                    value={editValue}
                    onChange={(e) => setEditValue(e.target.value)}
                    rows={2}
                    aria-label="Memory detail"
                    className="w-full resize-none rounded-xl border border-border bg-input px-3 py-2 text-sm text-text outline-none"
                  />
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => saveEdit(m)}
                      disabled={!editKey.trim() || !editValue.trim()}
                      className="flex items-center gap-1.5 rounded-full btn-primary px-3 py-1.5 text-xs font-medium text-white transition disabled:opacity-50"
                    >
                      <Check className="h-3.5 w-3.5" /> Save
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingId(null)}
                      className="rounded-full border border-border bg-panel px-3 py-1.5 text-xs font-medium text-text-2 transition hover:text-text"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex items-start justify-between gap-2">
                    <p className="text-sm leading-relaxed text-text-2">
                      <span className="font-medium text-text">{m.memory_key}</span>
                      {' — '}
                      {m.memory_value}
                    </p>
                    <button
                      type="button"
                      onClick={() => handleDelete(m)}
                      aria-label={`Delete memory ${m.memory_key}`}
                      className="shrink-0 rounded-lg p-1.5 text-text-3 transition hover:bg-panel-2 hover:text-red-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-panel-2 px-2 py-0.5 text-[11px] text-text-3">
                      {CATEGORY_LABELS[m.category] || m.category}
                    </span>
                    <span className="rounded-full bg-panel-2 px-2 py-0.5 text-[11px] text-text-3">
                      {m.importance}
                    </span>
                    <span className="text-[11px] text-text-3" title={m.source_excerpt || undefined}>
                      {m.source === 'user' ? 'Added by you' : 'Suggested in chat'}
                      {m.created_at ? ` · ${new Date(m.created_at).toLocaleDateString()}` : ''}
                    </span>
                    {m.status === 'pending' ? (
                      <>
                        <span className="rounded-full bg-violet-500/20 px-2 py-0.5 text-[11px] font-medium text-violet-300">
                          Awaiting approval
                        </span>
                        <button
                          type="button"
                          onClick={() => act(() => updateMemory(m.id, { status: 'approved' }), 'Could not approve.')}
                          className="flex items-center gap-1 rounded-full btn-primary px-2.5 py-1 text-[11px] font-medium text-white"
                        >
                          <Check className="h-3 w-3" /> Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => act(() => updateMemory(m.id, { status: 'rejected' }), 'Could not reject.')}
                          className="flex items-center gap-1 rounded-full border border-border bg-panel px-2.5 py-1 text-[11px] font-medium text-text-2 transition hover:text-text"
                        >
                          <X className="h-3 w-3" /> Reject
                        </button>
                      </>
                    ) : (
                      <span className="rounded-full bg-panel-2 px-2 py-0.5 text-[11px] text-text-3">
                        {m.status === 'approved' ? 'Approved' : 'Rejected'}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => startEdit(m)}
                      className="flex items-center gap-1 rounded-full border border-border bg-panel px-2.5 py-1 text-[11px] font-medium text-text-2 transition hover:text-text"
                    >
                      <Pencil className="h-3 w-3" /> Edit
                    </button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      )}

      {memories.length > 0 && (
        <button
          type="button"
          onClick={handleDeleteAll}
          className="flex items-center gap-2 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm font-medium text-red-400 transition hover:bg-red-500/20"
        >
          <Trash2 className="h-4 w-4" /> Delete all memories
        </button>
      )}

      {recent.length > 0 && (
        <p className="text-xs text-text-3">
          Recently added: {recent.map((m) => m.memory_key).join(' · ')}
        </p>
      )}
    </div>
  );
}
