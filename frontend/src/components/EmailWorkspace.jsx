// Email workspace (Phase 2) — inbox, reader, search/filter, compose
// with Cc/Bcc/attachments, drafts, summarise, send history.
//
// Honesty rules mirrored from the backend: when email is not
// connected the workspace shows setup guidance instead of an empty
// fake inbox; sending and bulk/delete actions go through a preview
// modal showing the exact payload, and the backend requires the
// bound approval token from that preview. Message bodies render as
// plain text (never raw HTML from a sender).
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Archive, ArrowLeft, CheckCheck, FileText, Inbox, Mail, MailOpen, Paperclip,
  PenSquare, RefreshCw, Search, Send, Sparkles, Trash2, X,
} from 'lucide-react';
import {
  applyEmailAction, composeAssistEmail, createEmailDraft, deleteEmailDraft,
  emailAttachmentUrl, getEmailDraft, getEmailFolders, getEmailHistory,
  getEmailMessage, getEmailStatus, listEmailDrafts, listEmailMessages,
  previewDraftSend, previewEmailAction, previewEmailSend, sendEmailDirect,
  sendEmailDraft, summarizeEmailMessages, updateEmailDraft,
} from '../services/apiService.js';
import { showToast } from '../utils/toast.js';
import { useDialogA11y } from '../hooks/useDialogA11y.js';

const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '');
const fmtFrom = (list) => (list || []).map((a) => a.name || a.address).join(', ') || 'Unknown sender';
const fmtSize = (n) => (n == null ? '' : n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

function fileToAttachment(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve({
      filename: file.name,
      contentType: file.type || 'application/octet-stream',
      size: file.size,
      contentBase64: String(reader.result).split(',')[1] || '',
    });
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

export default function EmailWorkspace({ onClose }) {
  const [status, setStatus] = useState(null);
  const [tab, setTab] = useState('inbox'); // inbox | drafts | history
  const [folders, setFolders] = useState([]);
  const [folder, setFolder] = useState('INBOX');
  const [messages, setMessages] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [hasAttachment, setHasAttachment] = useState(false);
  const [since, setSince] = useState('');
  const [selected, setSelected] = useState(new Set());
  const [openMessage, setOpenMessage] = useState(null);
  const [summary, setSummary] = useState('');
  const [drafts, setDrafts] = useState([]);
  const [history, setHistory] = useState([]);
  const [compose, setCompose] = useState(null); // {id?,to,cc,bcc,subject,text,attachments}
  const [approval, setApproval] = useState(null); // {kind, preview, token, payload?, draftId?, actionPayload?}
  // Escape closes the topmost dialog (approval before compose);
  // focus is trapped in whichever dialog is open.
  const dialogRef = useDialogA11y(Boolean(compose || approval), () => {
    if (approval) setApproval(null);
    else setCompose(null);
  });
  const [busy, setBusy] = useState(false);
  const fileInputRef = useRef(null);

  const connected = Boolean(status?.readingConfigured || status?.configured);

  const refreshStatus = useCallback(async () => {
    try {
      setStatus(await getEmailStatus());
    } catch (err) {
      setStatus(null);
      setError(err.message || 'Could not reach the backend.');
    }
  }, []);

  const loadMessages = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const data = await listEmailMessages({ folder, query, unread: unreadOnly, hasAttachment, since, limit: 50 });
      setMessages(data.messages || []);
      setTotal(data.total ?? (data.messages || []).length);
      setSelected(new Set());
    } catch (err) {
      setMessages([]);
      setError(err.message || 'Could not load email.');
    } finally {
      setLoading(false);
    }
  }, [folder, query, unreadOnly, hasAttachment, since]);

  const loadDrafts = useCallback(async () => {
    try { setDrafts(await listEmailDrafts()); } catch (err) { setError(err.message); }
  }, []);
  const loadHistory = useCallback(async () => {
    try { setHistory(await getEmailHistory()); } catch (err) { setError(err.message); }
  }, []);

  useEffect(() => { refreshStatus(); }, [refreshStatus]);
  useEffect(() => {
    if (!connected) return;
    getEmailFolders().then(setFolders).catch(() => setFolders([{ path: 'INBOX', name: 'Inbox' }]));
  }, [connected]);
  useEffect(() => { if (connected && tab === 'inbox') loadMessages(); }, [connected, tab, loadMessages]);
  useEffect(() => { if (tab === 'drafts') loadDrafts(); if (tab === 'history') loadHistory(); }, [tab, loadDrafts, loadHistory]);

  const openMsg = async (m) => {
    setBusy(true);
    try {
      const full = await getEmailMessage(m.folder, m.uid);
      setOpenMessage(full);
      if (full.unread) {
        applyEmailAction({ action: 'markRead', items: [{ folder: m.folder, uid: m.uid }] }).catch(() => {});
        setMessages((list) => list.map((x) => (x.uid === m.uid ? { ...x, unread: false } : x)));
      }
    } catch (err) {
      showToast(err.message || 'Could not open that email.');
    } finally {
      setBusy(false);
    }
  };

  const toggleSelect = (uid) => setSelected((prev) => {
    const next = new Set(prev);
    if (next.has(uid)) next.delete(uid); else next.add(uid);
    return next;
  });

  // Single-message actions run directly; bulk/delete need the bound
  // approval preview (backend enforces the same rule).
  const runAction = async (action, items, targetFolder = '') => {
    const payload = { action, items, targetFolder };
    if (items.length > 1 || action === 'delete') {
      try {
        const data = await previewEmailAction(payload);
        setApproval({ kind: 'manage', preview: data.preview, count: data.count, token: data.approvalToken, actionPayload: payload });
      } catch (err) { showToast(err.message); }
      return;
    }
    setBusy(true);
    try {
      await applyEmailAction(payload);
      showToast(`${action} applied.`);
      setOpenMessage(null);
      loadMessages();
    } catch (err) {
      showToast(err.message || 'Action failed.');
    } finally { setBusy(false); }
  };

  const selectedItems = () => messages.filter((m) => selected.has(m.uid)).map((m) => ({ folder: m.folder, uid: m.uid }));

  const summariseSelected = async () => {
    const uids = selected.size ? [...selected] : messages.slice(0, 10).map((m) => m.uid);
    if (!uids.length) { showToast('No emails to summarise.'); return; }
    setBusy(true);
    try {
      const data = await summarizeEmailMessages(folder, uids, 'Summarise what matters, actions first.');
      setSummary(data.summary + (data.degraded ? '\n\n(Extractive summary — AI was unavailable.)' : ''));
    } catch (err) {
      showToast(err.message || 'Could not summarise.');
    } finally { setBusy(false); }
  };

  const startCompose = (draft = null) => setCompose(draft ? {
    id: draft.id,
    to: (draft.to || []).join(', '), cc: (draft.cc || []).join(', '), bcc: (draft.bcc || []).join(', '),
    subject: draft.subject || '', text: draft.text || '', attachments: draft.attachments || [],
  } : { to: '', cc: '', bcc: '', subject: '', text: '', attachments: [] });

  const saveDraft = async () => {
    setBusy(true);
    try {
      if (compose.id) await updateEmailDraft(compose.id, compose);
      else await createEmailDraft(compose);
      showToast('Draft saved.');
      setCompose(null);
      setTab('drafts');
    } catch (err) { showToast(err.message || 'Could not save draft.'); }
    finally { setBusy(false); }
  };

  const requestSend = async () => {
    setBusy(true);
    try {
      if (compose.id) {
        // Save first so the approved payload is exactly the draft.
        await updateEmailDraft(compose.id, compose);
        const data = await previewDraftSend(compose.id);
        setApproval({ kind: 'draft-send', preview: data.preview, token: data.approvalToken, draftId: compose.id });
      } else {
        const data = await previewEmailSend(compose);
        setApproval({ kind: 'send', preview: data.preview, token: data.approvalToken, payload: compose });
      }
    } catch (err) { showToast(err.message || 'Could not prepare the send.'); }
    finally { setBusy(false); }
  };

  const confirmApproval = async () => {
    setBusy(true);
    try {
      if (approval.kind === 'manage') {
        const result = await applyEmailAction({ ...approval.actionPayload, approvalToken: approval.token });
        showToast(`${result.action} applied to ${result.affected} email(s).`);
        setApproval(null);
        setOpenMessage(null);
        loadMessages();
      } else if (approval.kind === 'draft-send') {
        await sendEmailDraft(approval.draftId, approval.token);
        showToast('Email sent.');
        setApproval(null);
        setCompose(null);
        loadDrafts();
      } else {
        await sendEmailDirect({ ...approval.payload, approvalToken: approval.token });
        showToast('Email sent.');
        setApproval(null);
        setCompose(null);
      }
    } catch (err) {
      showToast(err.message || 'Action failed — nothing was sent or changed.');
      setApproval(null);
    } finally { setBusy(false); }
  };

  const aiAssist = async () => {
    const purpose = window.prompt('What should this email say?');
    if (!purpose) return;
    setBusy(true);
    try {
      const data = await composeAssistEmail({ purpose, recipient: compose.to });
      setCompose((c) => ({ ...c, subject: data.subject || c.subject, text: data.body || c.text }));
      if (data.degraded) showToast(data.detail || 'AI unavailable — template draft inserted.');
    } catch (err) { showToast(err.message); }
    finally { setBusy(false); }
  };

  const inputCls = 'w-full rounded-xl border border-border bg-input px-3 py-2 text-sm text-text outline-none placeholder:text-text-3';
  const btnCls = 'inline-flex items-center gap-1.5 rounded-xl border border-border bg-panel px-3 py-1.5 text-sm font-medium text-text transition hover:bg-panel-2 disabled:opacity-50';

  return (
    <div className="flex min-h-0 flex-1 flex-col pb-16 md:pb-0">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2.5 md:px-5">
        <button type="button" onClick={onClose} className={btnCls}><ArrowLeft className="h-4 w-4" /> Chat</button>
        <p className="flex items-center gap-2 text-[15px] font-semibold text-text"><Mail className="h-4 w-4 text-accent" /> Email</p>
        <span className="text-xs text-text-3">
          {status ? (connected ? `Connected as ${status.account || 'configured account'}${status.authMethod === 'oauth' ? ' (OAuth)' : ''}` : 'Not connected') : 'Checking…'}
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          {['inbox', 'drafts', 'history'].map((t) => (
            <button key={t} type="button" onClick={() => setTab(t)}
              className={`${btnCls} ${tab === t ? 'bg-panel-2 text-accent' : ''}`}>
              {t === 'inbox' ? <Inbox className="h-4 w-4" /> : t === 'drafts' ? <FileText className="h-4 w-4" /> : <CheckCheck className="h-4 w-4" />}
              {t[0].toUpperCase() + t.slice(1)}
            </button>
          ))}
          <button type="button" onClick={() => startCompose()} className="inline-flex items-center gap-1.5 rounded-xl btn-primary px-3 py-1.5 text-sm font-medium text-white shadow transition hover:opacity-90">
            <PenSquare className="h-4 w-4" /> Compose
          </button>
        </div>
      </div>

      {error && <p className="mx-3 mt-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-400 md:mx-5">{error}</p>}

      {!connected && status && (
        <div className="mx-3 mt-4 max-w-2xl rounded-2xl border border-border bg-panel p-4 md:mx-5">
          <p className="text-sm font-semibold text-text">Email is not connected yet</p>
          <p className="mt-1 text-sm leading-relaxed text-text-2">{status.detail}</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-text-2">
            <li>Google Account → Security → turn on 2-Step Verification → App passwords → create one for Mail.</li>
            <li>In Gmail Settings → See all settings → Forwarding and POP/IMAP, enable IMAP.</li>
            <li>In <span className="font-mono">backend/.env</span> set <span className="font-mono">EMAIL_USER</span> and <span className="font-mono">EMAIL_PASS</span> (the 16-character app password, never your Gmail password).</li>
            <li>Restart the backend, then refresh here. Drafts below already work without a connection.</li>
          </ol>
          <button type="button" onClick={refreshStatus} className={`${btnCls} mt-3`}><RefreshCw className="h-4 w-4" /> Refresh status</button>
        </div>
      )}

      {tab === 'inbox' && connected && (
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <div className={`flex min-h-0 flex-1 flex-col ${openMessage ? 'hidden lg:flex' : ''}`}>
            <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2 md:px-5">
              <select value={folder} onChange={(e) => { setFolder(e.target.value); setOpenMessage(null); }} aria-label="Folder"
                className="rounded-xl border border-border bg-input px-2 py-1.5 text-sm text-text">
                {(folders.length ? folders : [{ path: 'INBOX', name: 'Inbox' }]).map((f) => (
                  <option key={f.path} value={f.path}>{f.name || f.path}</option>
                ))}
              </select>
              <div className="flex min-w-40 flex-1 items-center gap-2 rounded-xl border border-border bg-input px-3 py-1.5">
                <Search className="h-4 w-4 shrink-0 text-text-3" />
                <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search sender, subject, body…"
                  aria-label="Search email" className="w-full bg-transparent text-sm text-text outline-none placeholder:text-text-3"
                  onKeyDown={(e) => { if (e.key === 'Enter') loadMessages(); }} />
              </div>
              <label className="flex items-center gap-1.5 text-xs text-text-2">
                <input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} /> Unread
              </label>
              <label className="flex items-center gap-1.5 text-xs text-text-2">
                <input type="checkbox" checked={hasAttachment} onChange={(e) => setHasAttachment(e.target.checked)} /> Attachments
              </label>
              <input type="date" value={since} onChange={(e) => setSince(e.target.value)} aria-label="Since date"
                className="rounded-xl border border-border bg-input px-2 py-1.5 text-sm text-text" />
              <button type="button" onClick={loadMessages} disabled={loading} className={btnCls}>
                <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> Refresh
              </button>
              <button type="button" onClick={summariseSelected} disabled={busy || !messages.length} className={btnCls}>
                <Sparkles className="h-4 w-4" /> Summarise{selected.size ? ` (${selected.size})` : ''}
              </button>
            </div>

            {selected.size > 0 && (
              <div className="flex flex-wrap items-center gap-2 border-b border-border bg-panel px-3 py-2 md:px-5">
                <span className="text-xs font-medium text-text-2">{selected.size} selected</span>
                <button type="button" className={btnCls} onClick={() => runAction('markRead', selectedItems())}><MailOpen className="h-4 w-4" /> Mark read</button>
                <button type="button" className={btnCls} onClick={() => runAction('archive', selectedItems())}><Archive className="h-4 w-4" /> Archive</button>
                <select aria-label="Move to folder" defaultValue="" className="rounded-xl border border-border bg-input px-2 py-1.5 text-sm text-text"
                  onChange={(e) => { if (e.target.value) runAction('move', selectedItems(), e.target.value); e.target.value = ''; }}>
                  <option value="">Move to…</option>
                  {folders.filter((f) => f.path !== folder).map((f) => <option key={f.path} value={f.path}>{f.name || f.path}</option>)}
                </select>
                <button type="button" className={btnCls} onClick={() => runAction('delete', selectedItems())}><Trash2 className="h-4 w-4" /> Delete</button>
              </div>
            )}

            {summary && (
              <div className="mx-3 mt-3 rounded-2xl border border-border bg-panel p-4 md:mx-5">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-sm font-semibold text-text">Summary</p>
                  <button type="button" onClick={() => setSummary('')} aria-label="Close summary" className="text-text-3 hover:text-text"><X className="h-4 w-4" /></button>
                </div>
                <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-text-2">{summary}</p>
              </div>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2 md:px-3">
              {loading && <p className="px-3 py-4 text-sm text-text-3">Loading email…</p>}
              {!loading && !messages.length && !error && (
                <p className="px-3 py-4 text-sm text-text-3">No emails match. {total ? '' : 'This folder is empty.'}</p>
              )}
              {messages.map((m) => (
                <div key={`${m.folder}-${m.uid}`} className={`flex items-start gap-2 rounded-xl px-3 py-2.5 transition hover:bg-panel-2/70 ${openMessage?.uid === m.uid ? 'bg-panel-2' : ''}`}>
                  <input type="checkbox" checked={selected.has(m.uid)} onChange={() => toggleSelect(m.uid)}
                    aria-label={`Select email: ${m.subject}`} className="mt-1" />
                  <button type="button" onClick={() => openMsg(m)} className="min-w-0 flex-1 text-left">
                    <span className="flex items-baseline gap-2">
                      {m.unread && <span className="h-2 w-2 shrink-0 rounded-full bg-accent" aria-label="Unread" />}
                      <span className={`min-w-0 flex-1 truncate text-sm ${m.unread ? 'font-semibold text-text' : 'text-text-2'}`}>{fmtFrom(m.from)}</span>
                      <span className="shrink-0 text-xs text-text-3">{fmtDate(m.date)}</span>
                    </span>
                    <span className={`block truncate text-sm ${m.unread ? 'font-medium text-text' : 'text-text-2'}`}>
                      {m.subject} {m.hasAttachments && <Paperclip className="inline h-3.5 w-3.5 text-text-3" />}
                    </span>
                  </button>
                </div>
              ))}
              {total > messages.length && <p className="px-3 py-2 text-xs text-text-3">Showing {messages.length} of {total} — refine the search to narrow down.</p>}
            </div>
          </div>

          {openMessage && (
            <article className="flex min-h-0 flex-1 flex-col border-t border-border lg:max-w-[55%] lg:border-l lg:border-t-0">
              <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5">
                <button type="button" onClick={() => setOpenMessage(null)} className={`${btnCls} lg:hidden`}><ArrowLeft className="h-4 w-4" /> Back</button>
                <button type="button" className={btnCls} onClick={() => runAction('archive', [{ folder: openMessage.folder, uid: openMessage.uid }])}><Archive className="h-4 w-4" /> Archive</button>
                <button type="button" className={btnCls} onClick={() => runAction(openMessage.unread ? 'markRead' : 'markUnread', [{ folder: openMessage.folder, uid: openMessage.uid }])}>
                  <MailOpen className="h-4 w-4" /> Mark {openMessage.unread ? 'read' : 'unread'}
                </button>
                <button type="button" className={btnCls} onClick={() => runAction('delete', [{ folder: openMessage.folder, uid: openMessage.uid }])}><Trash2 className="h-4 w-4" /> Delete</button>
                <button type="button" className={btnCls} onClick={async () => {
                  setBusy(true);
                  try {
                    const data = await summarizeEmailMessages(openMessage.folder, [openMessage.uid]);
                    setSummary(data.summary);
                  } catch (err) { showToast(err.message); } finally { setBusy(false); }
                }}><Sparkles className="h-4 w-4" /> Summarise</button>
              </div>
              <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
                <h2 className="text-lg font-semibold text-text">{openMessage.subject}</h2>
                <p className="mt-1 text-sm text-text-2">From: {fmtFrom(openMessage.from)}</p>
                <p className="text-sm text-text-2">To: {fmtFrom(openMessage.to)}{openMessage.cc?.length ? ` · Cc: ${fmtFrom(openMessage.cc)}` : ''}</p>
                <p className="text-xs text-text-3">{fmtDate(openMessage.date)}{openMessage.labels?.length ? ` · Labels: ${openMessage.labels.join(', ')}` : ''}</p>
                {openMessage.attachments?.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {openMessage.attachments.map((a) => (
                      <a key={a.index} href={emailAttachmentUrl(openMessage.folder, openMessage.uid, a.index)}
                        className={btnCls} download={a.filename}>
                        <Paperclip className="h-4 w-4" /> {a.filename} ({fmtSize(a.size)})
                      </a>
                    ))}
                  </div>
                )}
                <p className="mt-4 whitespace-pre-wrap break-words text-sm leading-relaxed text-text">
                  {openMessage.text || '(No plain-text body in this email.)'}
                </p>
              </div>
            </article>
          )}
        </div>
      )}

      {tab === 'drafts' && (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 md:px-5">
          {!drafts.length && <p className="text-sm text-text-3">No drafts yet. Compose an email and save it as a draft.</p>}
          {drafts.map((d) => (
            <div key={d.id} className="mb-2 flex flex-wrap items-center gap-2 rounded-2xl border border-border bg-panel px-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-text">{d.subject || '(no subject)'}</p>
                <p className="truncate text-xs text-text-3">To: {(d.to || []).join(', ') || '—'} · {fmtDate(d.updatedAt)}{d.attachments?.length ? ` · ${d.attachments.length} attachment(s)` : ''}</p>
              </div>
              <button type="button" className={btnCls} onClick={async () => {
                try { startCompose(await getEmailDraft(d.id)); } catch (err) { showToast(err.message); }
              }}>Edit</button>
              <button type="button" className={btnCls} onClick={async () => {
                try {
                  const data = await previewDraftSend(d.id);
                  setApproval({ kind: 'draft-send', preview: data.preview, token: data.approvalToken, draftId: d.id });
                } catch (err) { showToast(err.message); }
              }}><Send className="h-4 w-4" /> Send…</button>
              <button type="button" className={btnCls} onClick={async () => {
                if (!window.confirm('Delete this draft?')) return;
                try { await deleteEmailDraft(d.id); loadDrafts(); } catch (err) { showToast(err.message); }
              }}><Trash2 className="h-4 w-4" /> Delete</button>
            </div>
          ))}
        </div>
      )}

      {tab === 'history' && (
        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 md:px-5">
          {!history.length && <p className="text-sm text-text-3">No approved email sends yet. Sends you approve (here or via the agent) are recorded here.</p>}
          {history.map((h) => (
            <div key={h.id} className="mb-2 rounded-2xl border border-border bg-panel px-4 py-3">
              <p className="text-sm text-text"><span className="font-medium">{h.status}</span> · To: {h.recipient} · {fmtDate(h.at)}</p>
              {h.subject && <p className="text-sm text-text-2">Subject: {h.subject}</p>}
              <p className="mt-1 whitespace-pre-wrap text-sm text-text-2">{h.message}</p>
              {h.detail && <p className="mt-1 text-xs text-text-3">{h.detail}</p>}
            </div>
          ))}
        </div>
      )}

      {compose && (
        <div ref={approval ? undefined : dialogRef} tabIndex={-1} className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-0 sm:items-center sm:p-4" role="dialog" aria-modal="true" aria-label="Compose email">
          <div className="flex max-h-[92vh] w-full max-w-2xl flex-col overflow-y-auto rounded-t-2xl border border-border bg-panel p-4 sm:rounded-2xl">
            <div className="flex items-center justify-between">
              <p className="text-base font-semibold text-text">{compose.id ? 'Edit draft' : 'Compose email'}</p>
              <button type="button" onClick={() => setCompose(null)} aria-label="Close compose" className="text-text-3 hover:text-text"><X className="h-5 w-5" /></button>
            </div>
            <div className="mt-3 space-y-2">
              <input className={inputCls} placeholder="To (comma-separated addresses)" value={compose.to}
                onChange={(e) => setCompose({ ...compose, to: e.target.value })} aria-label="To" />
              <div className="grid gap-2 sm:grid-cols-2">
                <input className={inputCls} placeholder="Cc" value={compose.cc} onChange={(e) => setCompose({ ...compose, cc: e.target.value })} aria-label="Cc" />
                <input className={inputCls} placeholder="Bcc" value={compose.bcc} onChange={(e) => setCompose({ ...compose, bcc: e.target.value })} aria-label="Bcc" />
              </div>
              <input className={inputCls} placeholder="Subject" value={compose.subject}
                onChange={(e) => setCompose({ ...compose, subject: e.target.value })} aria-label="Subject" />
              <textarea className={`${inputCls} resize-y`} rows={9} placeholder="Write your email…"
                value={compose.text} onChange={(e) => setCompose({ ...compose, text: e.target.value })} aria-label="Body" />
              {compose.attachments.length > 0 && (
                <div className="flex flex-wrap gap-2">
                  {compose.attachments.map((a, i) => (
                    <span key={i} className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-panel-2 px-2.5 py-1 text-xs text-text-2">
                      <Paperclip className="h-3.5 w-3.5" /> {a.filename} ({fmtSize(a.size)})
                      <button type="button" aria-label={`Remove ${a.filename}`}
                        onClick={() => setCompose({ ...compose, attachments: compose.attachments.filter((_, j) => j !== i) })}>
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <input ref={fileInputRef} type="file" multiple className="hidden" aria-label="Attach files"
                onChange={async (e) => {
                  const files = [...(e.target.files || [])];
                  const added = await Promise.all(files.map(fileToAttachment));
                  setCompose((c) => ({ ...c, attachments: [...c.attachments, ...added] }));
                  e.target.value = '';
                }} />
              <div className="flex flex-wrap gap-2 pt-1">
                <button type="button" className={btnCls} onClick={() => fileInputRef.current?.click()}><Paperclip className="h-4 w-4" /> Attach</button>
                <button type="button" className={btnCls} onClick={aiAssist} disabled={busy}><Sparkles className="h-4 w-4" /> AI draft</button>
                <button type="button" className={btnCls} onClick={saveDraft} disabled={busy}>Save draft</button>
                <button type="button" disabled={busy} onClick={requestSend}
                  className="ml-auto inline-flex items-center gap-1.5 rounded-xl btn-primary px-4 py-1.5 text-sm font-medium text-white shadow transition hover:opacity-90 disabled:opacity-50">
                  <Send className="h-4 w-4" /> Review &amp; send…
                </button>
              </div>
              <p className="text-xs text-text-3">Nothing sends from here directly — you approve the exact recipients, subject, body and attachments on the next screen.</p>
            </div>
          </div>
        </div>
      )}

      {approval && (
        <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4" role="dialog" aria-modal="true" aria-label="Approve action">
          <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-amber-500/40 bg-panel p-4">
            <p className="text-base font-semibold text-amber-300">Approve exactly this?</p>
            {approval.kind === 'manage' ? (
              <p className="mt-2 text-sm leading-relaxed text-text-2">
                <span className="font-medium text-text">{approval.preview.action}</span> {approval.count} email(s)
                {approval.preview.targetFolder ? <> to <span className="font-medium text-text">{approval.preview.targetFolder}</span></> : ''}.
                {approval.preview.action === 'delete' ? ' Delete moves to Trash — it does not permanently erase.' : ''}
              </p>
            ) : (
              <div className="mt-2 space-y-1 text-sm text-text-2">
                <p><span className="font-medium text-text">To:</span> {approval.preview.to.join(', ')}</p>
                {approval.preview.cc.length > 0 && <p><span className="font-medium text-text">Cc:</span> {approval.preview.cc.join(', ')}</p>}
                {approval.preview.bcc.length > 0 && <p><span className="font-medium text-text">Bcc:</span> {approval.preview.bcc.join(', ')}</p>}
                <p><span className="font-medium text-text">Subject:</span> {approval.preview.subject}</p>
                {approval.preview.attachments.length > 0 && (
                  <p><span className="font-medium text-text">Attachments:</span> {approval.preview.attachments.map((a) => `${a.filename} (${fmtSize(a.size)})`).join(', ')}</p>
                )}
                <div className="mt-2 whitespace-pre-wrap break-words rounded-xl border border-border bg-panel-2/70 px-3.5 py-3 text-text">{approval.preview.text}</div>
              </div>
            )}
            <div className="mt-4 flex gap-2">
              <button type="button" onClick={confirmApproval} disabled={busy}
                className="rounded-xl btn-primary px-4 py-2 text-sm font-medium text-white shadow transition hover:opacity-90 disabled:opacity-50">
                {busy ? 'Working…' : approval.kind === 'manage' ? 'Approve and apply' : 'Approve and Send'}
              </button>
              <button type="button" onClick={() => setApproval(null)} disabled={busy} className={btnCls}>Cancel</button>
            </div>
            <p className="mt-2 text-xs text-text-3">This approval is bound to exactly what is shown and expires in 5 minutes. Editing afterwards needs a fresh approval.</p>
          </div>
        </div>
      )}
    </div>
  );
}
