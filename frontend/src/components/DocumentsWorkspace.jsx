// Documents workspace (Phase 7).
//
// Per-account library: drag-drop upload (validated server-side:
// extension + MIME + magic bytes), folders/tags/search, extracted-
// text viewer with page/sheet/row sections, summarise + key-info +
// Q&A with citations (labelled degraded fallbacks), generate
// MD/TXT/DOCX/PDF into the library, download/export, storage usage,
// trash with undo + permanent purge. Delete/move/rename/overwrite
// go preview -> approval modal showing the exact file -> bound
// token execute. Honest empty/error states throughout.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, Download, FileSpreadsheet, FileText, FolderOpen, FolderPlus,
  HardDrive, LayoutGrid, List, MessageCircleQuestion, MoveRight, Pencil,
  Plus, RotateCcw, Scale, Search, Sparkles, Tag, Trash2, Upload, X,
} from 'lucide-react';
import {
  askDocuments, compareDocuments, createDocumentFolder, deleteDocumentFolder,
  documentKeyInfo, downloadDocument, executeDocumentAction, exportDocument,
  generateDocument, getDocument, listDocuments, previewDocumentAction,
  restoreDocument, searchDocuments, setDocumentTags, summariseDocument,
  uploadDocument,
} from '../services/apiService.js';
import { approvalLines, extractionBadge, formatBytes, usagePercent, validateUploadName } from './documentUtils.js';
import MarkdownText from './MarkdownText.jsx';
import { showToast } from '../utils/toast.js';
import { useDialogA11y } from '../hooks/useDialogA11y.js';

const inputCls = 'w-full rounded-xl border border-border bg-input px-3 py-2 text-sm text-text outline-none placeholder:text-text-3 focus:border-accent';
const btnCls = 'rounded-xl border border-border bg-panel px-3 py-1.5 text-xs font-medium text-text-2 transition hover:bg-panel-2 hover:text-text disabled:opacity-50';
const primaryCls = 'rounded-xl btn-primary px-4 py-2 text-sm font-medium text-white shadow transition hover:opacity-90 disabled:opacity-50';
const cardCls = 'rounded-2xl border border-border bg-panel-2/60 px-4 py-3';

function DocIcon({ format, className = 'h-5 w-5' }) {
  if (format === 'xlsx' || format === 'csv') return <FileSpreadsheet className={`${className} text-emerald-400`} />;
  if (format === 'pdf') return <FileText className={`${className} text-red-400`} />;
  if (format === 'docx') return <FileText className={`${className} text-blue-400`} />;
  return <FileText className={`${className} text-text-3`} />;
}

function ApprovalModal({ approval, busy, onApprove, onClose }) {
  const dialogRef = useDialogA11y(Boolean(approval), onClose);
  if (!approval) return null;
  const destructive = approval.preview.action === 'purge' || approval.preview.action === 'overwrite';
  return (
    <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label={approval.title}>
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-border bg-panel p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-semibold text-text">{approval.title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1 text-text-3 hover:bg-panel-2 hover:text-text"><X className="h-5 w-5" /></button>
        </div>
        <dl className="mt-4 space-y-2.5">
          {approvalLines(approval.preview).map(([label, value]) => (
            <div key={label}>
              <dt className="text-[11px] font-semibold uppercase tracking-wider text-text-3">{label}</dt>
              <dd className="mt-0.5 whitespace-pre-wrap break-words text-sm text-text">{value || '—'}</dd>
            </div>
          ))}
        </dl>
        {approval.preview.details?.contentPreview && (
          <pre className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap rounded-xl bg-panel-2 p-3 text-xs leading-relaxed text-text-2">{approval.preview.details.contentPreview}</pre>
        )}
        <p className="mt-3 text-xs text-text-3">
          This approval is bound to exactly the file/action above and expires in 5 minutes. If anything changes, you will be asked to preview again.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy} className={btnCls}>Cancel</button>
          <button
            type="button"
            onClick={onApprove}
            disabled={busy}
            className={destructive
              ? 'rounded-xl bg-red-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-red-500 disabled:opacity-50'
              : primaryCls}
          >
            {busy ? 'Working…' : approval.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function DocumentsWorkspace({ onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [folderId, setFolderId] = useState(''); // '' all, 'root', id, 'trash'
  const [tag, setTag] = useState('');
  const [view, setView] = useState('list');
  const [query, setQuery] = useState('');
  const [searchResult, setSearchResult] = useState(null);
  const [selected, setSelected] = useState(null); // {document, sections, extractionNote}
  const [busy, setBusy] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const [approval, setApproval] = useState(null);
  const [summary, setSummary] = useState(null);
  const [keyInfo, setKeyInfo] = useState(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState(null);
  const [compareIds, setCompareIds] = useState([]);
  const [comparison, setComparison] = useState(null);
  const [newFolder, setNewFolder] = useState('');
  const [gen, setGen] = useState({ title: '', content: '', format: 'md' });
  const [showGenerate, setShowGenerate] = useState(false);
  const fileInput = useRef(null);
  const overwriteInput = useRef(null);
  const overwriteTarget = useRef(null);

  const refresh = useCallback(async () => {
    try {
      const result = await listDocuments({
        folderId: folderId && folderId !== 'trash' ? folderId : undefined,
        tag: tag || undefined,
        trash: folderId === 'trash',
      });
      setData(result);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, [folderId, tag]);

  useEffect(() => { refresh(); }, [refresh]);

  const run = async (fn, successMessage) => {
    setBusy(true);
    try {
      const result = await fn();
      if (successMessage) showToast(successMessage);
      await refresh();
      return result;
    } catch (err) {
      showToast(err.message, 'error');
      return null;
    } finally {
      setBusy(false);
    }
  };

  const handleFiles = async (files) => {
    const list = [...(files || [])];
    if (!list.length) return;
    for (const file of list) {
      const problem = validateUploadName(file.name, file.size, data?.limits?.maxFileBytes);
      if (problem) { showToast(`${file.name}: ${problem}`, 'error'); continue; }
      // eslint-disable-next-line no-await-in-loop
      await run(
        () => uploadDocument(file, { folderId: folderId && folderId !== 'root' && folderId !== 'trash' ? folderId : null }),
        `Uploaded ${file.name}`
      );
    }
  };

  const openDocument = async (doc) => {
    setSummary(null); setKeyInfo(null); setAnswer(null);
    const full = await run(() => getDocument(doc.id));
    if (full) setSelected(full);
  };

  const startApproval = async (title, confirmLabel, payload, executeInput, file) => {
    const preview = await run(() => previewDocumentAction(payload));
    if (!preview) return;
    setApproval({
      title,
      confirmLabel,
      preview,
      execute: async () => {
        const result = await executeDocumentAction(
          { action: payload.action, approvalToken: preview.approvalToken, ...executeInput },
          file
        );
        setApproval(null);
        if (payload.action === 'delete' || payload.action === 'purge') setSelected(null);
        if (selected && result?.document) {
          const full = await getDocument(result.document.id).catch(() => null);
          if (full) setSelected(full);
        }
        return result;
      },
    });
  };

  const approve = async () => {
    if (!approval) return;
    await run(approval.execute, 'Done');
  };

  const doSearch = async () => {
    if (!query.trim()) { setSearchResult(null); return; }
    const result = await run(() => searchDocuments(query.trim()));
    if (result) setSearchResult(result);
  };

  const doAsk = async () => {
    if (!question.trim()) return;
    const result = await run(() => askDocuments({
      question: question.trim(),
      documentIds: selected ? [selected.document.id] : [],
    }));
    if (result) setAnswer(result);
  };

  const toggleCompare = (id) => {
    setComparison(null);
    setCompareIds((ids) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids.slice(-1), id]));
  };

  const documents = searchResult ? searchResult.results.map((r) => ({ ...r.document, _snippet: r.snippet, _section: r.section })) : data?.documents || [];
  const usage = data?.usage;
  const sel = selected?.document;

  return (
    <div className="flex min-w-0 flex-1 flex-col overflow-y-auto bg-bg pb-20 md:pb-0">
      <header className="sticky top-0 z-10 flex h-14 shrink-0 items-center gap-2 border-b border-border bg-panel/70 px-3 backdrop-blur md:px-5">
        <button type="button" onClick={onClose} aria-label="Back to chat" className="rounded-lg p-2 text-text-2 transition hover:bg-panel-2 hover:text-text">
          <ArrowLeft className="h-5 w-5" />
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold tracking-tight text-text">Documents</p>
          <p className="truncate text-xs text-text-3">
            {usage ? `${usage.documentCount} document(s) · ${formatBytes(usage.bytes)} of ${formatBytes(usage.quotaBytes)}` : 'Your private document library'}
          </p>
        </div>
        <button type="button" className={btnCls} onClick={() => setShowGenerate((v) => !v)}>
          <Plus className="mr-1 inline h-3.5 w-3.5" /> New document
        </button>
        <button type="button" className={primaryCls} disabled={busy} onClick={() => fileInput.current?.click()}>
          <Upload className="mr-1 inline h-4 w-4" /> Upload
        </button>
        <input
          ref={fileInput}
          type="file"
          multiple
          accept=".pdf,.docx,.txt,.md,.csv,.xlsx,.json"
          className="hidden"
          onChange={(e) => { handleFiles(e.target.files); e.target.value = ''; }}
        />
        <input
          ref={overwriteInput}
          type="file"
          className="hidden"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            const target = overwriteTarget.current;
            if (!file || !target) return;
            const problem = validateUploadName(file.name, file.size, data?.limits?.maxFileBytes);
            if (problem) { showToast(problem, 'error'); return; }
            // Hash in the browser so the preview binds the exact bytes.
            const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
            const newSha256 = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
            await startApproval(
              'Overwrite document?', 'Overwrite',
              { action: 'overwrite', documentId: target.id, newSha256, newSize: file.size },
              { documentId: target.id, newSha256, newSize: file.size },
              file
            );
          }}
        />
      </header>

      <div className="mx-auto w-full max-w-6xl px-3 py-4 md:px-5">
        {error && <p className="mb-3 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">{error}</p>}

        {/* Upload drop zone */}
        <div
          role="button"
          tabIndex={0}
          aria-label="Upload documents"
          onClick={() => fileInput.current?.click()}
          onKeyDown={(e) => { if (e.key === 'Enter') fileInput.current?.click(); }}
          onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { e.preventDefault(); setDragOver(false); handleFiles(e.dataTransfer.files); }}
          className={`mb-4 cursor-pointer rounded-2xl border-2 border-dashed px-4 py-5 text-center transition ${dragOver ? 'border-accent bg-panel-2' : 'border-border bg-panel-2/40 hover:bg-panel-2/70'}`}
        >
          <Upload className="mx-auto h-6 w-6 text-text-3" />
          <p className="mt-1 text-sm text-text">Drop documents here, or click to upload</p>
          <p className="text-xs text-text-3">
            PDF, DOCX, TXT, MD, CSV, XLSX, JSON · max {formatBytes(data?.limits?.maxFileBytes || 25 * 1024 * 1024)} per file ·
            validated by type and content; files are never executed
          </p>
        </div>

        {showGenerate && (
          <section className={`${cardCls} mb-4`} aria-label="Generate document">
            <h3 className="text-sm font-semibold text-text">Create a document</h3>
            <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_140px]">
              <input className={inputCls} placeholder="Title" value={gen.title} onChange={(e) => setGen({ ...gen, title: e.target.value })} />
              <select className={inputCls} value={gen.format} onChange={(e) => setGen({ ...gen, format: e.target.value })} aria-label="Format">
                <option value="md">Markdown (.md)</option>
                <option value="txt">Text (.txt)</option>
                <option value="docx">Word (.docx)</option>
                <option value="pdf">PDF (.pdf)</option>
              </select>
            </div>
            <textarea
              className={`${inputCls} mt-2 min-h-32`}
              placeholder={'Content (markdown supported: # headings, - bullets)'}
              value={gen.content}
              onChange={(e) => setGen({ ...gen, content: e.target.value })}
            />
            <div className="mt-2 flex justify-end gap-2">
              <button type="button" className={btnCls} onClick={() => setShowGenerate(false)}>Cancel</button>
              <button
                type="button"
                className={primaryCls}
                disabled={busy || !gen.title.trim() || !gen.content.trim()}
                onClick={async () => {
                  const created = await run(() => generateDocument(gen), 'Document created');
                  if (created) { setShowGenerate(false); setGen({ title: '', content: '', format: 'md' }); }
                }}
              >
                Create in library
              </button>
            </div>
          </section>
        )}

        <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
          {/* Folders / tags / usage */}
          <aside className="space-y-3">
            <nav className={cardCls} aria-label="Folders">
              <button type="button" onClick={() => { setFolderId(''); setSearchResult(null); }} className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm ${folderId === '' ? 'bg-panel text-text' : 'text-text-2 hover:bg-panel'}`}>
                <FolderOpen className="h-4 w-4" /> All documents
              </button>
              <button type="button" onClick={() => setFolderId('root')} className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm ${folderId === 'root' ? 'bg-panel text-text' : 'text-text-2 hover:bg-panel'}`}>
                <FolderOpen className="h-4 w-4" /> Library root
              </button>
              {(data?.folders || []).map((folder) => (
                <div key={folder.id} className="group flex items-center">
                  <button type="button" onClick={() => setFolderId(folder.id)} className={`flex flex-1 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm ${folderId === folder.id ? 'bg-panel text-text' : 'text-text-2 hover:bg-panel'}`}>
                    <FolderOpen className="h-4 w-4 shrink-0" /> <span className="truncate">{folder.name}</span>
                  </button>
                  <button
                    type="button"
                    aria-label={`Delete folder ${folder.name}`}
                    className="rounded p-1 text-text-3 opacity-0 transition hover:text-red-300 group-hover:opacity-100"
                    onClick={() => run(() => deleteDocumentFolder(folder.id), `Folder "${folder.name}" deleted — its documents moved to the root`)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
              <button type="button" onClick={() => setFolderId('trash')} className={`flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm ${folderId === 'trash' ? 'bg-panel text-text' : 'text-text-2 hover:bg-panel'}`}>
                <Trash2 className="h-4 w-4" /> Trash{usage?.trashCount ? ` (${usage.trashCount})` : ''}
              </button>
              <form
                className="mt-2 flex gap-1"
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newFolder.trim()) return;
                  const created = await run(() => createDocumentFolder(newFolder.trim()), 'Folder created');
                  if (created) setNewFolder('');
                }}
              >
                <input className={inputCls} placeholder="New folder" value={newFolder} onChange={(e) => setNewFolder(e.target.value)} aria-label="New folder name" />
                <button type="submit" className={btnCls} aria-label="Create folder"><FolderPlus className="h-4 w-4" /></button>
              </form>
            </nav>

            {(data?.tags || []).length > 0 && (
              <section className={cardCls} aria-label="Tags">
                <p className="mb-2 flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-text-3"><Tag className="h-3.5 w-3.5" /> Tags</p>
                <div className="flex flex-wrap gap-1.5">
                  <button type="button" onClick={() => setTag('')} className={`${btnCls} ${!tag ? 'border-accent text-text' : ''}`}>All</button>
                  {data.tags.map((t) => (
                    <button key={t} type="button" onClick={() => setTag(t === tag ? '' : t)} className={`${btnCls} ${tag === t ? 'border-accent text-text' : ''}`}>{t}</button>
                  ))}
                </div>
              </section>
            )}

            {usage && (
              <section className={cardCls} aria-label="Storage usage">
                <p className="flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-text-3"><HardDrive className="h-3.5 w-3.5" /> Storage</p>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-panel">
                  <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${usagePercent(usage)}%` }} />
                </div>
                <p className="mt-1.5 text-xs text-text-2">
                  {formatBytes(usage.bytes)} of {formatBytes(usage.quotaBytes)} ({usagePercent(usage)}%)
                  {usage.trashBytes > 0 && <> · trash {formatBytes(usage.trashBytes)}</>}
                </p>
              </section>
            )}
          </aside>

          {/* Library + viewer */}
          <div className="min-w-0 space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex min-w-52 flex-1 items-center gap-2">
                <input
                  className={inputCls}
                  placeholder="Search inside your documents…"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') doSearch(); }}
                  aria-label="Search documents"
                />
                <button type="button" className={btnCls} onClick={doSearch} disabled={busy}><Search className="mr-1 inline h-3.5 w-3.5" />Search</button>
                {searchResult && (
                  <button type="button" className={btnCls} onClick={() => { setSearchResult(null); setQuery(''); }}>Clear</button>
                )}
              </div>
              <div className="flex gap-1" role="group" aria-label="View mode">
                <button type="button" aria-label="List view" onClick={() => setView('list')} className={`${btnCls} ${view === 'list' ? 'border-accent text-text' : ''}`}><List className="h-4 w-4" /></button>
                <button type="button" aria-label="Grid view" onClick={() => setView('grid')} className={`${btnCls} ${view === 'grid' ? 'border-accent text-text' : ''}`}><LayoutGrid className="h-4 w-4" /></button>
              </div>
              {compareIds.length === 2 && (
                <button
                  type="button"
                  className={primaryCls}
                  disabled={busy}
                  onClick={async () => {
                    const result = await run(() => compareDocuments(compareIds));
                    if (result) setComparison(result);
                  }}
                >
                  <Scale className="mr-1 inline h-4 w-4" /> Compare selected
                </button>
              )}
            </div>

            {searchResult && (
              <p className="text-sm text-text-2">
                {searchResult.total} document(s) match “{searchResult.query}”.
              </p>
            )}

            {data && documents.length === 0 && (
              <div className={`${cardCls} py-8 text-center`}>
                <FileText className="mx-auto h-8 w-8 text-text-3" />
                <p className="mt-2 text-sm text-text">
                  {folderId === 'trash' ? 'Trash is empty.' : searchResult ? 'No documents match that search.' : 'No documents yet.'}
                </p>
                <p className="mx-auto mt-1 max-w-md text-xs leading-relaxed text-text-3">
                  {folderId === 'trash'
                    ? 'Deleted documents land here first, so you can undo. Purge removes them permanently.'
                    : 'Upload a PDF, DOCX, TXT, MD, CSV, XLSX or JSON file to summarise it, search inside it, and ask questions with citations.'}
                </p>
              </div>
            )}

            <div className={view === 'grid' ? 'grid gap-3 sm:grid-cols-2 xl:grid-cols-3' : 'space-y-2'}>
              {documents.map((doc) => {
                const badge = extractionBadge(doc);
                return (
                  <article key={doc.id} className={`${cardCls} ${sel?.id === doc.id ? 'border-accent' : ''}`}>
                    <div className="flex items-start gap-3">
                      <DocIcon format={doc.format} />
                      <div className="min-w-0 flex-1">
                        <button type="button" onClick={() => openDocument(doc)} className="block max-w-full truncate text-left text-sm font-medium text-text hover:underline" title={doc.name}>
                          {doc.name}
                        </button>
                        <p className="text-xs text-text-3">
                          {doc.format.toUpperCase()} · {formatBytes(doc.size)}
                          {doc.folderName ? ` · ${doc.folderName}` : ''}
                          {doc.version > 1 ? ` · v${doc.version}` : ''}
                          {doc.source === 'generated' ? ' · generated' : ''}
                        </p>
                        <p className={`text-xs ${badge.tone === 'ok' ? 'text-emerald-400' : badge.tone === 'warn' ? 'text-amber-300' : 'text-red-300'}`}>
                          {badge.label}
                          {doc.extraction?.meta?.pages ? ` · ${doc.extraction.meta.pages} page(s)` : ''}
                          {doc.extraction?.meta?.sheets ? ` · ${doc.extraction.meta.sheets.length} sheet(s)` : ''}
                          {doc.extraction?.meta?.rows !== undefined && doc.format === 'csv' ? ` · ${doc.extraction.meta.rows} row(s)` : ''}
                        </p>
                        {doc._snippet && (
                          <p className="mt-1 text-xs leading-relaxed text-text-2">
                            {doc._section && <span className="font-medium text-text">{doc._section}: </span>}{doc._snippet}
                          </p>
                        )}
                        {(doc.tags || []).length > 0 && (
                          <p className="mt-1 flex flex-wrap gap-1">
                            {doc.tags.map((t) => <span key={t} className="rounded-full bg-panel px-2 py-0.5 text-[11px] text-text-2">{t}</span>)}
                          </p>
                        )}
                      </div>
                      {folderId !== 'trash' && (
                        <label className="flex items-center gap-1 text-[11px] text-text-3" title="Select two documents to compare">
                          <input type="checkbox" checked={compareIds.includes(doc.id)} onChange={() => toggleCompare(doc.id)} />
                          Compare
                        </label>
                      )}
                    </div>
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      <button type="button" className={btnCls} disabled={busy} onClick={() => run(() => downloadDocument(doc.id, doc.name), `Downloaded ${doc.name}`)}>
                        <Download className="mr-1 inline h-3.5 w-3.5" />Download
                      </button>
                      {folderId === 'trash' ? (
                        <>
                          <button type="button" className={btnCls} disabled={busy} onClick={() => run(() => restoreDocument(doc.id), `Restored ${doc.name}`)}>
                            <RotateCcw className="mr-1 inline h-3.5 w-3.5" />Restore (undo)
                          </button>
                          <button
                            type="button"
                            className={`${btnCls} text-red-300`}
                            disabled={busy}
                            onClick={() => startApproval('Permanently delete?', 'Delete forever', { action: 'purge', documentId: doc.id }, { documentId: doc.id })}
                          >
                            <Trash2 className="mr-1 inline h-3.5 w-3.5" />Delete forever
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            className={btnCls}
                            disabled={busy}
                            onClick={() => {
                              const newName = window.prompt('New name for this document:', doc.name);
                              if (newName?.trim()) {
                                startApproval('Rename document?', 'Rename', { action: 'rename', documentId: doc.id, newName: newName.trim() }, { documentId: doc.id, newName: newName.trim() });
                              }
                            }}
                          >
                            <Pencil className="mr-1 inline h-3.5 w-3.5" />Rename
                          </button>
                          <select
                            className={`${btnCls} max-w-40`}
                            value=""
                            aria-label={`Move ${doc.name} to folder`}
                            onChange={(e) => {
                              const toFolderId = e.target.value === 'root' ? null : e.target.value;
                              if (e.target.value) {
                                startApproval('Move document?', 'Move', { action: 'move', documentId: doc.id, toFolderId }, { documentId: doc.id, toFolderId });
                              }
                            }}
                          >
                            <option value="">Move to…</option>
                            <option value="root">Library root</option>
                            {(data?.folders || []).filter((f) => f.id !== doc.folderId).map((f) => (
                              <option key={f.id} value={f.id}>{f.name}</option>
                            ))}
                          </select>
                          <button
                            type="button"
                            className={btnCls}
                            disabled={busy}
                            onClick={() => {
                              const tags = window.prompt('Tags (comma separated):', (doc.tags || []).join(', '));
                              if (tags !== null) run(() => setDocumentTags(doc.id, tags.split(',').map((t) => t.trim()).filter(Boolean)), 'Tags updated');
                            }}
                          >
                            <Tag className="mr-1 inline h-3.5 w-3.5" />Tags
                          </button>
                          <button
                            type="button"
                            className={btnCls}
                            disabled={busy}
                            onClick={() => { overwriteTarget.current = doc; overwriteInput.current?.click(); }}
                          >
                            Overwrite…
                          </button>
                          <button
                            type="button"
                            className={`${btnCls} text-red-300`}
                            disabled={busy}
                            onClick={() => startApproval('Delete document?', 'Move to trash', { action: 'delete', documentId: doc.id }, { documentId: doc.id })}
                          >
                            <Trash2 className="mr-1 inline h-3.5 w-3.5" />Delete
                          </button>
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>

            {comparison && (
              <section className={cardCls} aria-label="Comparison">
                <h3 className="flex items-center gap-2 text-sm font-semibold text-text"><Scale className="h-4 w-4" /> Comparison</h3>
                <div className="mt-2 text-sm leading-relaxed text-text-2"><MarkdownText text={comparison.comparison} /></div>
                {comparison.degraded && <p className="mt-2 text-xs text-amber-300">{comparison.note}</p>}
              </section>
            )}

            {sel && (
              <section className={cardCls} aria-label="Document viewer">
                <div className="flex flex-wrap items-start gap-3">
                  <DocIcon format={sel.format} className="h-7 w-7" />
                  <div className="min-w-0 flex-1">
                    <h3 className="truncate text-base font-semibold text-text">{sel.name}</h3>
                    <p className="text-xs text-text-3">
                      {sel.format.toUpperCase()} · {formatBytes(sel.size)} · uploaded {new Date(sel.createdAt).toLocaleString()}
                      {sel.folderName ? ` · folder ${sel.folderName}` : ''}
                    </p>
                    {selected.extractionNote && <p className="mt-1 text-xs text-amber-300">{selected.extractionNote}</p>}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    <button type="button" className={btnCls} disabled={busy} onClick={async () => {
                      const result = await run(() => summariseDocument(sel.id));
                      if (result) setSummary(result);
                    }}>
                      <Sparkles className="mr-1 inline h-3.5 w-3.5" />Summarise
                    </button>
                    <button type="button" className={btnCls} disabled={busy} onClick={async () => {
                      const result = await run(() => documentKeyInfo(sel.id));
                      if (result) setKeyInfo(result);
                    }}>
                      Key info
                    </button>
                    {['md', 'txt', 'docx', 'pdf'].filter((f) => f !== sel.ext).map((f) => (
                      <button key={f} type="button" className={btnCls} disabled={busy} onClick={() => run(() => exportDocument(sel.id, f), `Exported as .${f}`)}>
                        Export .{f}
                      </button>
                    ))}
                  </div>
                </div>

                {summary && (
                  <div className="mt-3 rounded-xl border border-border bg-panel px-3 py-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-text-3">Summary{summary.degraded ? ' (extractive — AI unavailable)' : ''}</p>
                    {summary.summary
                      ? <div className="mt-1 text-sm leading-relaxed text-text-2"><MarkdownText text={summary.summary} /></div>
                      : <p className="mt-1 text-sm text-amber-300">{summary.note}</p>}
                  </div>
                )}
                {keyInfo && (
                  <div className="mt-3 rounded-xl border border-border bg-panel px-3 py-2 text-sm text-text-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-text-3">Key information{keyInfo.degraded ? ' (local extraction)' : ''}</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5">
                      {keyInfo.dates.length > 0 && <li>Dates: {keyInfo.dates.join(', ')}</li>}
                      {keyInfo.amounts.length > 0 && <li>Amounts: {keyInfo.amounts.join(', ')}</li>}
                      {keyInfo.emails.length > 0 && <li>Emails: {keyInfo.emails.join(', ')}</li>}
                      {keyInfo.names.length > 0 && <li>Names: {keyInfo.names.join(', ')}</li>}
                      {!keyInfo.dates.length && !keyInfo.amounts.length && !keyInfo.emails.length && !keyInfo.names.length && (
                        <li>No dates, amounts, emails or names found.{keyInfo.note ? ` ${keyInfo.note}` : ''}</li>
                      )}
                    </ul>
                  </div>
                )}

                <div className="mt-3 flex gap-2">
                  <input
                    className={inputCls}
                    placeholder={`Ask about “${sel.name}”…`}
                    value={question}
                    onChange={(e) => setQuestion(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') doAsk(); }}
                    aria-label="Ask about this document"
                  />
                  <button type="button" className={primaryCls} disabled={busy || !question.trim()} onClick={doAsk}>
                    <MessageCircleQuestion className="mr-1 inline h-4 w-4" />Ask
                  </button>
                </div>
                {answer && (
                  <div className="mt-3 rounded-xl border border-border bg-panel px-3 py-2">
                    {answer.answer
                      ? <div className="text-sm leading-relaxed text-text-2"><MarkdownText text={answer.answer} /></div>
                      : <p className="text-sm text-amber-300">{answer.note}</p>}
                    {answer.citations?.length > 0 && (
                      <ul className="mt-2 space-y-1 border-t border-border pt-2 text-xs text-text-3">
                        {answer.citations.map((c) => (
                          <li key={c.ref}>[{c.ref}] {c.documentName} — {c.section}: {c.snippet}</li>
                        ))}
                      </ul>
                    )}
                    {answer.degraded && answer.note && <p className="mt-1 text-xs text-amber-300">{answer.note}</p>}
                  </div>
                )}

                <div className="mt-4 max-h-[55vh] space-y-4 overflow-y-auto rounded-xl bg-panel p-3">
                  {selected.sections.length === 0 && (
                    <p className="text-sm text-text-3">{selected.extractionNote || 'No extracted text for this document.'}</p>
                  )}
                  {selected.sections.map((section, i) => (
                    <div key={i}>
                      <p className="text-[11px] font-semibold uppercase tracking-wider text-text-3">{section.label}</p>
                      <pre className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-text-2">{section.text}</pre>
                    </div>
                  ))}
                </div>
                <p className="mt-2 flex items-center gap-1 text-xs text-text-3">
                  <MoveRight className="h-3.5 w-3.5" />
                  Agent: try “summarise my {sel.name.replace(/\.[^.]+$/, '')} document” or “search my documents for …” in chat.
                </p>
              </section>
            )}
          </div>
        </div>
      </div>

      <ApprovalModal approval={approval} busy={busy} onApprove={approve} onClose={() => setApproval(null)} />
    </div>
  );
}
