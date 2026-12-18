// Shared Phase 9 shell pieces: status dot, count badge, workspace
// header, and consistent loading / error-with-retry / empty states.
// All colours come from the existing design tokens.
import { AlertTriangle, ArrowLeft, Loader2, Menu, RefreshCw } from 'lucide-react';
import { badgeLabel, integrationState } from './activityUtils.js';

const DOT_TONE = {
  success: 'bg-green-400',
  danger: 'bg-red-400',
  warning: 'bg-amber-400',
  neutral: 'bg-text-3',
};

export function StatusDot({ state, className = '' }) {
  const meta = integrationState(state);
  return (
    <span
      role="img"
      aria-label={meta.label}
      title={meta.label}
      className={`h-2 w-2 shrink-0 rounded-full ${DOT_TONE[meta.tone]} ${className}`}
    />
  );
}

export function CountBadge({ count, label }) {
  const text = badgeLabel(count);
  if (!text) return null;
  return (
    <span
      aria-label={`${count} ${label}`}
      className="ml-auto shrink-0 rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold leading-none text-black"
    >
      {text}
    </span>
  );
}

export function WorkspaceHeader({ title, subtitle, onBack, onOpenMobile, actions }) {
  return (
    <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-panel/70 px-3 backdrop-blur md:px-5">
      {onOpenMobile && (
        <button
          type="button"
          onClick={onOpenMobile}
          aria-label="Open menu"
          className="rounded-lg p-2 text-text-2 transition hover:bg-panel-2 hover:text-text md:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>
      )}
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          aria-label="Back to chat"
          className="rounded-lg p-2 text-text-2 transition hover:bg-panel-2 hover:text-text"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>
      )}
      <div className="min-w-0 flex-1">
        <h1 className="truncate text-[15px] font-semibold tracking-tight text-text">{title}</h1>
        {subtitle && <p className="truncate text-xs text-text-3">{subtitle}</p>}
      </div>
      {actions}
    </header>
  );
}

export function LoadingState({ text = 'Loading…' }) {
  return (
    <p className="flex items-center gap-2 px-1 py-6 text-sm text-text-3" role="status">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {text}
    </p>
  );
}

export function ErrorState({ message, onRetry }) {
  return (
    <div className="rounded-2xl border border-red-500/40 bg-red-500/10 px-4 py-3" role="alert">
      <p className="flex items-start gap-2 text-sm text-red-400">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
        <span>{message || 'Something went wrong.'}</span>
      </p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-2.5 inline-flex items-center gap-1.5 rounded-xl border border-border bg-panel px-3 py-1.5 text-sm font-medium text-text transition hover:bg-panel-2"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden /> Try again
        </button>
      )}
    </div>
  );
}

export function EmptyState({ text }) {
  return (
    <p className="rounded-2xl border border-dashed border-border px-4 py-6 text-center text-sm leading-relaxed text-text-3">
      {text}
    </p>
  );
}
