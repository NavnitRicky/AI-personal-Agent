import { useState } from 'react';
import { motion } from 'framer-motion';
import { AlertTriangle, Brain, Check, Pencil, Trash2, X } from 'lucide-react';

export const CATEGORY_LABELS = {
  personal: 'Personal information',
  preference: 'Preference',
  routine: 'Daily routine',
  instruction: 'Instruction',
  context: 'Other context',
};

// Friendly approval card: the assistant noticed something worth
// remembering. Nothing is saved until the user taps Remember.
// props: suggestion { id, category, memory_key, memory_value },
// onApprove(id), onReject(id), onEdit(id, { memory_key, memory_value })
export function MemorySuggestionCard({ suggestion, onApprove, onReject, onEdit }) {
  const [editing, setEditing] = useState(false);
  const [key, setKey] = useState(suggestion.memory_key);
  const [value, setValue] = useState(suggestion.memory_value);

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="mx-auto w-full max-w-3xl shrink-0 px-4 pb-2 md:px-6"
    >
      <div className="rounded-2xl border border-violet-500/40 bg-violet-500/10 p-4">
        <p className="flex items-center gap-2 text-sm font-semibold text-text">
          <Brain className="h-4 w-4 text-violet-400" />
          Should I remember this?
        </p>
        {editing ? (
          <div className="mt-3 space-y-2">
            <input
              value={key}
              onChange={(e) => setKey(e.target.value)}
              aria-label="Memory label"
              className="w-full rounded-xl border border-border bg-input px-3 py-2 text-sm text-text outline-none"
            />
            <textarea
              value={value}
              onChange={(e) => setValue(e.target.value)}
              rows={2}
              aria-label="Memory detail"
              className="w-full resize-none rounded-xl border border-border bg-input px-3 py-2 text-sm text-text outline-none"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => onEdit(suggestion.id, { memory_key: key, memory_value: value })}
                disabled={!key.trim() || !value.trim()}
                className="flex items-center gap-1.5 rounded-full btn-primary px-3.5 py-1.5 text-xs font-medium text-white transition disabled:opacity-50"
              >
                <Check className="h-3.5 w-3.5" /> Save &amp; remember
              </button>
              <button
                type="button"
                onClick={() => setEditing(false)}
                className="rounded-full border border-border bg-panel px-3.5 py-1.5 text-xs font-medium text-text-2 transition hover:text-text"
              >
                Cancel
              </button>
            </div>
          </div>
        ) : (
          <>
            <p className="mt-2 text-sm leading-relaxed text-text-2">
              <span className="font-medium text-text">{suggestion.memory_key}</span>
              {' — '}
              {suggestion.memory_value}
              <span className="ml-2 rounded-full bg-panel-2 px-2 py-0.5 text-[11px] text-text-3">
                {CATEGORY_LABELS[suggestion.category] || suggestion.category}
              </span>
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => onApprove(suggestion.id)}
                className="flex items-center gap-1.5 rounded-full btn-primary px-3.5 py-1.5 text-xs font-medium text-white transition"
              >
                <Check className="h-3.5 w-3.5" /> Remember this
              </button>
              <button
                type="button"
                onClick={() => setEditing(true)}
                className="flex items-center gap-1.5 rounded-full border border-border bg-panel px-3.5 py-1.5 text-xs font-medium text-text-2 transition hover:text-text"
              >
                <Pencil className="h-3.5 w-3.5" /> Edit memory
              </button>
              <button
                type="button"
                onClick={() => onReject(suggestion.id)}
                className="flex items-center gap-1.5 rounded-full border border-border bg-panel px-3.5 py-1.5 text-xs font-medium text-text-2 transition hover:text-text"
              >
                <X className="h-3.5 w-3.5" /> Don&apos;t remember
              </button>
            </div>
          </>
        )}
      </div>
    </motion.div>
  );
}

// Confirmation card for "forget my ...": shows the saved memories that
// matched, and deletes only the ones the user confirms.
// props: candidates [{ id, category, memory_key, memory_value }],
// onRemove(id), onKeep()
export function ForgetCard({ candidates, onRemove, onKeep }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="mx-auto w-full max-w-3xl shrink-0 px-4 pb-2 md:px-6"
    >
      <div className="rounded-2xl border border-red-500/40 bg-red-500/10 p-4">
        <p className="flex items-center gap-2 text-sm font-semibold text-text">
          <Trash2 className="h-4 w-4 text-red-400" />
          Remove these saved memories?
        </p>
        <ul className="mt-2 space-y-2">
          {candidates.map((c) => (
            <li key={c.id} className="flex items-start justify-between gap-3 text-sm">
              <span className="leading-relaxed text-text-2">
                <span className="font-medium text-text">{c.memory_key}</span>
                {' — '}
                {c.memory_value}
              </span>
              <button
                type="button"
                onClick={() => onRemove(c.id)}
                className="shrink-0 rounded-full border border-red-500/40 bg-red-500/10 px-3 py-1 text-xs font-medium text-red-400 transition hover:bg-red-500/20"
              >
                Remove
              </button>
            </li>
          ))}
        </ul>
        <button
          type="button"
          onClick={onKeep}
          className="mt-3 rounded-full border border-border bg-panel px-3.5 py-1.5 text-xs font-medium text-text-2 transition hover:text-text"
        >
          Keep them
        </button>
      </div>
    </motion.div>
  );
}


// Contradiction card: the user stated a different value for something
// already remembered (approved). The old memory stays until the user
// explicitly chooses — replace, keep both, or keep the old one.
export function MemoryConflictCard({ conflict, onResolve }) {
  const { candidate, existing, reason } = conflict;
  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      className="mx-auto w-full max-w-3xl shrink-0 px-4 pb-2 md:px-6"
    >
      <div className="rounded-2xl border border-amber-500/40 bg-amber-500/10 p-4">
        <p className="flex items-center gap-2 text-sm font-semibold text-text">
          <AlertTriangle className="h-4 w-4 text-amber-400" />
          This differs from what I remember
        </p>
        {reason && <p className="mt-1 text-xs text-text-3">{reason}</p>}
        <div className="mt-3 space-y-2 text-sm leading-relaxed">
          <p className="text-text-2">
            <span className="font-medium text-text">Remembered:</span> {existing.memory_key} — {existing.memory_value}
          </p>
          <p className="text-text-2">
            <span className="font-medium text-text">You just said:</span> {candidate.memory_key} — {candidate.memory_value}
          </p>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" onClick={() => onResolve('replace')} className="flex items-center gap-1.5 rounded-full btn-primary px-3.5 py-1.5 text-xs font-medium text-white transition">
            <Check className="h-3.5 w-3.5" /> Replace with new
          </button>
          <button type="button" onClick={() => onResolve('keep-both')} className="rounded-full border border-border bg-panel px-3.5 py-1.5 text-xs font-medium text-text-2 transition hover:text-text">
            Keep both
          </button>
          <button type="button" onClick={() => onResolve('keep-old')} className="flex items-center gap-1.5 rounded-full border border-border bg-panel px-3.5 py-1.5 text-xs font-medium text-text-2 transition hover:text-text">
            <X className="h-3.5 w-3.5" /> Keep old
          </button>
        </div>
      </div>
    </motion.div>
  );
}
