// Developer workspace (Phase 6).
//
// Project registry (explicit allowlist), file tree + read-only
// viewer with syntax highlighting (secret files blocked with an
// explanation), code search, project analysis, suggested edits as
// diffs, command runner, git panel, and code-assist chat entry.
// Every write/command/git mutation goes preview -> approval modal
// showing the exact diff/command/files -> bound token execute.
// Honest empty/degraded states throughout; nothing is faked.
import { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft, Code2, FileCode2, FolderGit2, GitBranch, Lock, Play,
  Plus, RefreshCw, Search, Sparkles, Terminal, Trash2, X,
} from 'lucide-react';
import {
  addDevProject, analyseDevProject, applyDevEdit, devCodeAssist,
  devGitBranch, devGitCommit, devGitPush, getDevCommands, getDevFile,
  getDevGitDiff, getDevGitLog, getDevGitStatus, getDevTree,
  listDevProjects, previewDevCommand, previewDevEdit,
  previewDevGitBranch, previewDevGitCommit, previewDevGitPush,
  removeDevProject, runDevCommand, searchDevCode, suggestDevEdit,
} from '../services/apiService.js';
import { highlightCode, diffLineType } from './codeHighlight.js';
import MarkdownText from './MarkdownText.jsx';
import { showToast } from '../utils/toast.js';
import { useDialogA11y } from '../hooks/useDialogA11y.js';

const inputCls = 'w-full rounded-xl border border-border bg-input px-3 py-2 text-sm text-text outline-none placeholder:text-text-3 focus:border-accent';
const btnCls = 'rounded-xl border border-border bg-panel px-3 py-1.5 text-xs font-medium text-text-2 transition hover:bg-panel-2 hover:text-text disabled:opacity-50';
const primaryCls = 'rounded-xl btn-primary px-4 py-2 text-sm font-medium text-white shadow transition hover:opacity-90 disabled:opacity-50';
const cardCls = 'rounded-2xl border border-border bg-panel-2/60 px-4 py-3';

function DiffView({ diff }) {
  if (!diff) return <p className="text-sm text-text-3">No diff.</p>;
  return (
    <pre className="max-h-80 overflow-auto whitespace-pre rounded-xl bg-panel-2 p-3 text-xs leading-relaxed" aria-label="Unified diff">
      {diff.split('\n').map((line, i) => (
        <div key={i} className={`diff-${diffLineType(line)}`}>{line || ' '}</div>
      ))}
    </pre>
  );
}

function CodeView({ code }) {
  return (
    <pre className="max-h-[60vh] overflow-auto whitespace-pre rounded-xl bg-panel-2 p-3 text-xs leading-relaxed">
      <code>{highlightCode(code).map((tok, i) => <span key={i} className={`tok-${tok.type}`}>{tok.text}</span>)}</code>
    </pre>
  );
}

// Exact-payload approval modal. Destructive commands additionally
// require ticking the acknowledgement before Approve enables.
function ApprovalModal({ approval, busy, onApprove, onClose }) {
  const dialogRef = useDialogA11y(Boolean(approval), onClose);
  const [ack, setAck] = useState(false);
  useEffect(() => { setAck(false); }, [approval]);
  if (!approval) return null;
  const destructive = Boolean(approval.destructive);
  return (
    <div ref={dialogRef} tabIndex={-1} className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-3 sm:items-center" role="dialog" aria-modal="true" aria-label={approval.title}>
      <div className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-border bg-panel p-5 shadow-2xl">
        <div className="flex items-start justify-between gap-3">
          <h3 className="text-base font-semibold text-text">{approval.title}</h3>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded-lg p-1 text-text-3 hover:bg-panel-2 hover:text-text"><X className="h-5 w-5" /></button>
        </div>
        <dl className="mt-4 space-y-2.5">
          {(approval.lines || []).map(([label, value]) => (
            <div key={label}>
              <dt className="text-[11px] font-semibold uppercase tracking-wider text-text-3">{label}</dt>
              <dd className="mt-0.5 whitespace-pre-wrap break-words text-sm text-text">{value || '—'}</dd>
            </div>
          ))}
        </dl>
        {approval.diff && <div className="mt-3"><DiffView diff={approval.diff} /></div>}
        {destructive && (
          <div className="mt-3 rounded-xl border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
            <p className="font-semibold">⚠ Destructive command</p>
            <p className="mt-1">{(approval.warnings || []).join('; ')}</p>
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
              I understand this is destructive and approve this exact command.
            </label>
          </div>
        )}
        {approval.note && <p className="mt-3 text-xs leading-relaxed text-text-3">{approval.note}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" className={btnCls} onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className={primaryCls} disabled={busy || (destructive && !ack)} onClick={() => onApprove(ack)}>
            {busy ? 'Working…' : approval.approveLabel || 'Approve'}
          </button>
        </div>
      </div>
    </div>
  );
}

function TreeNode({ node, depth, onOpen }) {
  const [open, setOpen] = useState(depth < 1);
  if (node.type === 'dir') {
    return (
      <div>
        <button type="button" onClick={() => setOpen((v) => !v)} className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left text-sm text-text-2 hover:bg-panel-2" style={{ paddingLeft: `${8 + depth * 14}px` }}>
          <span aria-hidden>{open ? '▾' : '▸'}</span>
          <span className="font-medium text-text">{node.name}/</span>
          {node.ignored && <span className="text-[11px] text-text-3">(contents hidden)</span>}
          {node.secret && <Lock className="h-3 w-3 text-amber-400" aria-label="Secret folder — blocked" />}
        </button>
        {open && (node.children || []).map((child) => <TreeNode key={child.path} node={child} depth={depth + 1} onOpen={onOpen} />)}
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onOpen(node)}
      className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left text-sm text-text-2 hover:bg-panel-2 hover:text-text"
      style={{ paddingLeft: `${22 + depth * 14}px` }}
      title={node.secret ? 'Secret file — never read, searched or edited' : node.path}
    >
      <FileCode2 className="h-3.5 w-3.5 shrink-0 text-text-3" />
      <span className="truncate">{node.name}</span>
      {node.secret && <Lock className="h-3 w-3 shrink-0 text-amber-400" aria-label="Secret file — blocked" />}
    </button>
  );
}

const ASSIST_KINDS = [
  ['explain', 'Explain code'], ['generate', 'Generate code'], ['debug', 'Debug error'],
  ['review', 'Review code'], ['improve', 'Improve'], ['architecture', 'Architecture'],
  ['docs', 'Documentation'], ['tests', 'Test cases'], ['git', 'Git error'],
  ['deployment', 'Deployment'], ['database', 'Database query'], ['general', 'General'],
];

export default function DevWorkspace({ onClose }) {
  const [projects, setProjects] = useState([]);
  const [emptyNote, setEmptyNote] = useState('');
  const [projectId, setProjectId] = useState('');
  const [tab, setTab] = useState('files');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [newPath, setNewPath] = useState('');
  const [newName, setNewName] = useState('');
  const [tree, setTree] = useState(null);
  const [file, setFile] = useState(null);
  const [editContent, setEditContent] = useState('');
  const [suggestText, setSuggestText] = useState('');
  const [newFilePath, setNewFilePath] = useState('');
  const [searchQ, setSearchQ] = useState('');
  const [searchResult, setSearchResult] = useState(null);
  const [analysis, setAnalysis] = useState(null);
  const [detected, setDetected] = useState(null);
  const [command, setCommand] = useState('');
  const [commandResult, setCommandResult] = useState(null);
  const [gitStatus, setGitStatus] = useState(null);
  const [gitDiff, setGitDiff] = useState('');
  const [gitLog, setGitLog] = useState([]);
  const [commitMsg, setCommitMsg] = useState('');
  const [commitFiles, setCommitFiles] = useState([]);
  const [branchName, setBranchName] = useState('');
  const [approval, setApproval] = useState(null);
  const [assistKind, setAssistKind] = useState('explain');
  const [assistPrompt, setAssistPrompt] = useState('');
  const [assistResult, setAssistResult] = useState(null);

  const project = projects.find((p) => p.id === projectId) || null;

  const loadProjects = useCallback(async () => {
    try {
      const data = await listDevProjects();
      setProjects(data.projects || []);
      setEmptyNote(data.note || '');
      setProjectId((cur) => cur || data.projects?.[0]?.id || '');
    } catch (err) { setError(err.message); }
  }, []);
  useEffect(() => { loadProjects(); }, [loadProjects]);

  const run = async (fn) => {
    setBusy(true); setError('');
    try { return await fn(); }
    catch (err) { setError(err.message); showToast(err.message); return null; }
    finally { setBusy(false); }
  };

  const loadTree = useCallback(async () => {
    if (!projectId) return;
    const data = await run(() => getDevTree(projectId));
    if (data) setTree(data);
  }, [projectId]);
  useEffect(() => { setTree(null); setFile(null); setAnalysis(null); setGitStatus(null); setDetected(null); if (projectId) loadTree(); }, [projectId, loadTree]);

  const openFile = async (node) => {
    if (node.secret) {
      setError(`"${node.path}" is a secret/credential file — it is never read, searched, edited or sent to the AI. Open it yourself in your editor if you need it.`);
      setFile(null);
      return;
    }
    const f = await run(() => getDevFile(projectId, node.path));
    if (f) { setFile(f); setEditContent(f.content); }
  };

  const askApproval = (approvalState, execute) => {
    setApproval({ ...approvalState, execute });
  };
  const doApprove = async (ack) => {
    const execute = approval?.execute;
    setApproval(null);
    if (execute) await execute(ack);
  };

  const previewEditFlow = async (path, content) => {
    const preview = await run(() => previewDevEdit(projectId, { path, newContent: content }));
    if (!preview) return;
    askApproval({
      title: preview.isNewFile ? 'Create file — approve exact content' : 'Apply edit — approve exact diff',
      lines: [['Project', preview.project.name], ['File', preview.path]],
      diff: preview.diff, note: preview.warning, approveLabel: preview.isNewFile ? 'Create file' : 'Apply edit',
    }, async () => {
      const result = await run(() => applyDevEdit(projectId, { path, newContent: content, approvalToken: preview.approvalToken }));
      if (result) {
        showToast(`${result.isNewFile ? 'Created' : 'Edited'} ${result.path}`);
        loadTree();
        if (file?.path === path) openFile({ path, secret: false });
      }
    });
  };

  const previewCommandFlow = async (cmd) => {
    const preview = await run(() => previewDevCommand(projectId, { command: cmd }));
    if (!preview) return;
    askApproval({
      title: 'Run command — approve exact command',
      lines: [['Project', `${preview.project.name} (${preview.project.rootPath})`], ['Exact command', preview.command], ['Class', preview.class]],
      note: preview.note, destructive: preview.destructive, warnings: preview.warnings,
      approveLabel: 'Run command',
    }, async (ack) => {
      const result = await run(() => runDevCommand(projectId, {
        command: cmd, timeoutMs: preview.timeoutMs,
        approvalToken: preview.approvalToken, acknowledgedDestructive: Boolean(ack),
      }));
      if (result) setCommandResult(result);
    });
  };

  const loadGit = async () => {
    const status = await run(() => getDevGitStatus(projectId));
    if (status) { setGitStatus(status); setCommitFiles(status.files.map((f) => f.path)); }
    const diff = await run(() => getDevGitDiff(projectId));
    if (diff) setGitDiff(diff.diff || '');
    const log = await run(() => getDevGitLog(projectId));
    if (log) setGitLog(log.commits || []);
  };

  const tabs = [
    ['files', 'Files'], ['search', 'Search'], ['analyse', 'Analyse'],
    ['commands', 'Commands'], ['git', 'Git'], ['assist', 'Code Assist'],
  ];

  return (
    <div className="flex min-w-0 flex-1 flex-col bg-bg text-text">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b border-border bg-panel/70 px-3 backdrop-blur md:px-5">
        <button type="button" onClick={onClose} aria-label="Back to chat" className="rounded-lg p-2 text-text-2 transition hover:bg-panel-2 hover:text-text">
          <ArrowLeft className="h-5 w-5" />
        </button>
        <Code2 className="h-5 w-5 text-accent" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[15px] font-semibold tracking-tight">Developer</p>
          <p className="truncate text-xs text-text-3">Registered projects only · edits, commands and git writes need your approval · secret files blocked</p>
        </div>
        <button type="button" className={btnCls} onClick={loadProjects} disabled={busy}><RefreshCw className="mr-1 inline h-3.5 w-3.5" />Refresh</button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-4 pb-24 md:px-6 md:pb-4">
        {error && <p className="mb-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-200" role="alert">{error}</p>}

        {/* Project registry */}
        <section className={cardCls} aria-label="Registered projects">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><FolderGit2 className="h-4 w-4 text-accent" />Registered projects (allowlist)</h3>
          {projects.length === 0 ? (
            <p className="mt-2 text-sm leading-relaxed text-text-3">{emptyNote || 'No project folders registered yet.'}</p>
          ) : (
            <div className="mt-3 flex flex-wrap gap-2">
              {projects.map((p) => (
                <span key={p.id} className={`flex items-center gap-2 rounded-xl border px-3 py-1.5 text-sm ${p.id === projectId ? 'border-accent bg-accent-soft text-text' : 'border-border bg-panel text-text-2'}`}>
                  <button type="button" onClick={() => setProjectId(p.id)} className="font-medium" title={p.rootPath}>{p.name}{p.exists ? '' : ' (folder missing)'}</button>
                  <button
                    type="button" aria-label={`Unregister ${p.name}`} title="Unregister (files untouched)"
                    className="text-text-3 hover:text-red-400"
                    onClick={async () => { const r = await run(() => removeDevProject(p.id)); if (r) { showToast(r.note); if (projectId === p.id) setProjectId(''); loadProjects(); } }}
                  ><Trash2 className="h-3.5 w-3.5" /></button>
                </span>
              ))}
            </div>
          )}
          {project && <p className="mt-2 break-all text-xs text-text-3">{project.rootPath}</p>}
          <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_2fr_auto]">
            <input className={inputCls} placeholder="Name (optional)" value={newName} onChange={(e) => setNewName(e.target.value)} aria-label="Project name" />
            <input className={inputCls} placeholder="Absolute folder path, e.g. /Users/you/Projects/my-app" value={newPath} onChange={(e) => setNewPath(e.target.value)} aria-label="Project folder path" />
            <button type="button" className={primaryCls} disabled={busy || !newPath.trim()} onClick={async () => {
              const p = await run(() => addDevProject({ name: newName, rootPath: newPath }));
              if (p) { setNewPath(''); setNewName(''); await loadProjects(); setProjectId(p.id); showToast(`Registered "${p.name}"`); }
            }}><Plus className="mr-1 inline h-4 w-4" />Register</button>
          </div>
        </section>

        {project && (
          <>
            <nav className="mt-4 flex flex-wrap gap-1.5" aria-label="Developer sections">
              {tabs.map(([id, label]) => (
                <button key={id} type="button" onClick={() => { setTab(id); if (id === 'git') loadGit(); if (id === 'commands') run(async () => setDetected(await getDevCommands(projectId))); }}
                  className={`rounded-full px-3.5 py-1.5 text-sm font-medium transition ${tab === id ? 'btn-primary text-white' : 'border border-border bg-panel text-text-2 hover:text-text'}`}>
                  {label}
                </button>
              ))}
            </nav>

            {tab === 'files' && (
              <div className="mt-4 grid gap-4 lg:grid-cols-[320px_1fr]">
                <section className={cardCls} aria-label="File tree">
                  <h3 className="text-sm font-semibold">Files</h3>
                  {tree?.truncated && <p className="mt-1 text-xs text-amber-300">Tree truncated at the entry limit.</p>}
                  <div className="mt-2 max-h-[60vh] overflow-y-auto">
                    {tree ? tree.tree.map((node) => <TreeNode key={node.path} node={node} depth={0} onOpen={openFile} />)
                      : <p className="text-sm text-text-3">Loading file tree…</p>}
                  </div>
                  <div className="mt-3 border-t border-border pt-3">
                    <p className="text-xs font-semibold uppercase tracking-wider text-text-3">New file</p>
                    <div className="mt-2 flex gap-2">
                      <input className={inputCls} placeholder="src/new-file.js" value={newFilePath} onChange={(e) => setNewFilePath(e.target.value)} aria-label="New file path" />
                      <button type="button" className={btnCls} disabled={busy || !newFilePath.trim()} onClick={() => { setFile({ path: newFilePath.trim(), language: 'text', lines: 0, content: '' }); setEditContent(''); }}>Start</button>
                    </div>
                  </div>
                </section>
                <section className={cardCls} aria-label="File viewer and editor">
                  {file ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{file.path} <span className="font-normal text-text-3">({file.language}{file.lines ? `, ${file.lines} lines` : ''})</span></h3>
                        <button type="button" className={btnCls} disabled={busy} onClick={() => previewEditFlow(file.path, editContent)}>Preview diff &amp; apply…</button>
                      </div>
                      <div className="mt-3"><CodeView code={file.content} /></div>
                      <label className="mt-3 block text-xs font-semibold uppercase tracking-wider text-text-3" htmlFor="dev-edit">Edit (applied only after diff approval; backup kept)</label>
                      <textarea id="dev-edit" className={`${inputCls} mt-1 min-h-40 font-mono text-xs`} value={editContent} onChange={(e) => setEditContent(e.target.value)} spellCheck={false} />
                      <div className="mt-3 flex flex-col gap-2 sm:flex-row">
                        <input className={inputCls} placeholder='Ask AI to edit, e.g. "add input validation"' value={suggestText} onChange={(e) => setSuggestText(e.target.value)} aria-label="AI edit instruction" />
                        <button type="button" className={btnCls} disabled={busy || !suggestText.trim()} onClick={async () => {
                          const preview = await run(() => suggestDevEdit(projectId, { path: file.path, instruction: suggestText }));
                          if (!preview) return;
                          askApproval({
                            title: 'AI-suggested edit — approve exact diff',
                            lines: [['Project', preview.project.name], ['File', preview.path], ['Instruction', suggestText]],
                            diff: preview.diff, note: preview.warning, approveLabel: 'Apply edit',
                          }, async () => {
                            const result = await run(() => applyDevEdit(projectId, { path: file.path, newContent: preview.proposedContent, approvalToken: preview.approvalToken }));
                            if (result) { showToast(`Edited ${result.path}`); openFile({ path: file.path, secret: false }); }
                          });
                        }}><Sparkles className="mr-1 inline h-3.5 w-3.5" />Suggest edit</button>
                      </div>
                    </>
                  ) : (
                    <p className="text-sm leading-relaxed text-text-3">Pick a file to view it (read-only, syntax highlighted). Files with a lock are secret/credential files — they are never read, searched, edited or sent to the AI.</p>
                  )}
                </section>
              </div>
            )}

            {tab === 'search' && (
              <section className={`${cardCls} mt-4`} aria-label="Code search">
                <div className="flex gap-2">
                  <input className={inputCls} placeholder="Search code (literal text)" value={searchQ} onChange={(e) => setSearchQ(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') run(async () => setSearchResult(await searchDevCode(projectId, searchQ))); }} aria-label="Search query" />
                  <button type="button" className={primaryCls} disabled={busy || !searchQ.trim()} onClick={() => run(async () => setSearchResult(await searchDevCode(projectId, searchQ)))}>
                    <Search className="mr-1 inline h-4 w-4" />Search
                  </button>
                </div>
                {searchResult && (
                  <div className="mt-3">
                    <p className="text-sm text-text-2">{searchResult.matchCount} match(es) in {searchResult.filesScanned} files searched{searchResult.truncated ? ' (capped)' : ''}. {searchResult.note}</p>
                    <ul className="mt-2 space-y-1">
                      {searchResult.results.map((r, i) => (
                        <li key={i}>
                          <button type="button" className="w-full rounded-lg px-2 py-1 text-left text-sm hover:bg-panel-2" onClick={() => { setTab('files'); openFile({ path: r.path, secret: false }); }}>
                            <span className="font-medium text-accent">{r.path}:{r.line}</span>{' '}
                            <code className="text-text-2">{r.text}</code>
                          </button>
                        </li>
                      ))}
                    </ul>
                    {searchResult.results.length === 0 && <p className="mt-2 text-sm text-text-3">No matches.</p>}
                  </div>
                )}
              </section>
            )}

            {tab === 'analyse' && (
              <section className={`${cardCls} mt-4`} aria-label="Project analysis">
                <button type="button" className={primaryCls} disabled={busy} onClick={() => run(async () => setAnalysis(await analyseDevProject(projectId)))}>Analyse from real files</button>
                {analysis && (
                  <div className="mt-3 space-y-3 text-sm text-text-2">
                    <pre className="whitespace-pre-wrap rounded-xl bg-panel-2 p-3 text-sm">{analysis.summary}</pre>
                    {analysis.packageJson && (
                      <>
                        <p><span className="font-medium text-text">Package:</span> {analysis.packageJson.name || '—'} {analysis.packageJson.version || ''}</p>
                        <p><span className="font-medium text-text">Scripts:</span> {Object.entries(analysis.packageJson.scripts).map(([k, v]) => `${k} (${v})`).join(' · ') || 'none'}</p>
                        <p className="break-words"><span className="font-medium text-text">Dependencies ({analysis.packageJson.dependencies.length}):</span> {analysis.packageJson.dependencies.map((d) => `${d.name}@${d.version}`).join(', ') || 'none'}</p>
                        <p className="break-words"><span className="font-medium text-text">Dev dependencies ({analysis.packageJson.devDependencies.length}):</span> {analysis.packageJson.devDependencies.map((d) => `${d.name}@${d.version}`).join(', ') || 'none'}</p>
                      </>
                    )}
                    <p><span className="font-medium text-text">File types:</span> {analysis.extensions.map((e) => `${e.ext} ×${e.count}`).join(', ')}</p>
                  </div>
                )}
              </section>
            )}

            {tab === 'commands' && (
              <section className={`${cardCls} mt-4`} aria-label="Command runner">
                <h3 className="flex items-center gap-2 text-sm font-semibold"><Terminal className="h-4 w-4 text-accent" />Commands (approval-gated, scrubbed environment, timeout, capped output)</h3>
                {detected && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {Object.entries(detected.commands).map(([kind, c]) => (
                      <button key={kind} type="button" className={btnCls} disabled={busy} onClick={() => previewCommandFlow(c.command)} title={c.script}>
                        <Play className="mr-1 inline h-3.5 w-3.5" />{kind}: {c.command}
                      </button>
                    ))}
                    {Object.keys(detected.commands).length === 0 && <p className="text-sm text-text-3">No test/build/lint scripts detected in package.json{detected.hasPackageJson ? '' : ' (no package.json at the root)'}.</p>}
                  </div>
                )}
                <div className="mt-3 flex gap-2">
                  <input className={`${inputCls} font-mono`} placeholder="Exact command, e.g. npm test" value={command} onChange={(e) => setCommand(e.target.value)} aria-label="Command" />
                  <button type="button" className={primaryCls} disabled={busy || !command.trim()} onClick={() => previewCommandFlow(command.trim())}>Preview &amp; run…</button>
                </div>
                <p className="mt-2 text-xs leading-relaxed text-text-3">
                  Allowlist commands (test/build/lint, git reads) run without a shell. Arbitrary commands run in a shell only after you approve the exact text.
                  Destructive commands need an explicit acknowledgement. sudo, force push, disk formatting, pipe-to-shell and secret-file access are refused outright.
                </p>
                {commandResult && (
                  <div className="mt-3">
                    <p className={`text-sm font-medium ${commandResult.success ? 'text-green-400' : 'text-red-300'}`}>
                      {commandResult.command} — {commandResult.timedOut ? 'timed out' : `exit ${commandResult.exitCode}`}
                      {commandResult.testCounts ? ` · tests ${commandResult.testCounts.passed}/${commandResult.testCounts.total} passed, ${commandResult.testCounts.failed} failed (${commandResult.testCounts.framework})` : ''}
                      {` · ${commandResult.durationMs} ms`}{commandResult.truncated ? ' · output truncated' : ''}
                    </p>
                    <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-xl bg-panel-2 p-3 text-xs leading-relaxed">
                      {(commandResult.stdout || '') + (commandResult.stderr ? `\n[stderr]\n${commandResult.stderr}` : '') || '(no output)'}
                    </pre>
                  </div>
                )}
              </section>
            )}

            {tab === 'git' && (
              <section className={`${cardCls} mt-4`} aria-label="Git panel">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="flex items-center gap-2 text-sm font-semibold"><GitBranch className="h-4 w-4 text-accent" />Git</h3>
                  <button type="button" className={btnCls} disabled={busy} onClick={loadGit}>Refresh status</button>
                </div>
                {gitStatus ? (
                  <div className="mt-3 space-y-3 text-sm text-text-2">
                    <p>Branch <span className="font-medium text-text">{gitStatus.branch || '(detached HEAD)'}</span> · {gitStatus.tracking} · {gitStatus.clean ? 'working tree clean' : `${gitStatus.files.length} changed file(s)`}</p>
                    <p>Remotes: {gitStatus.remotes.map((r) => `${r.name} (${r.url})`).join(', ') || 'none'}</p>
                    {!gitStatus.clean && (
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wider text-text-3">Files to commit (exact list is approved)</p>
                        <ul className="mt-1 space-y-1">
                          {gitStatus.files.map((f) => (
                            <li key={f.path}>
                              <label className="flex items-center gap-2">
                                <input type="checkbox" checked={commitFiles.includes(f.path)}
                                  onChange={(e) => setCommitFiles((cur) => e.target.checked ? [...cur, f.path] : cur.filter((x) => x !== f.path))} />
                                <code>{f.status.trim() || 'modified'}</code> {f.path}
                              </label>
                            </li>
                          ))}
                        </ul>
                        <div className="mt-2 flex gap-2">
                          <input className={inputCls} placeholder="Exact commit message" value={commitMsg} onChange={(e) => setCommitMsg(e.target.value)} aria-label="Commit message" />
                          <button type="button" className={primaryCls} disabled={busy || !commitMsg.trim() || !commitFiles.length} onClick={async () => {
                            const preview = await run(() => previewDevGitCommit(projectId, { message: commitMsg, files: commitFiles }));
                            if (!preview) return;
                            askApproval({
                              title: 'Commit — approve exact files and message',
                              lines: [['Project', preview.project.name], ['Branch', preview.branch], ['Message', preview.message], ['Files', preview.files.join('\n')]],
                              note: preview.warning, approveLabel: 'Commit',
                            }, async () => {
                              const result = await run(() => devGitCommit(projectId, { message: commitMsg, files: commitFiles, approvalToken: preview.approvalToken }));
                              if (result) { showToast(`Committed ${result.commit}`); loadGit(); }
                            });
                          }}>Preview &amp; commit…</button>
                        </div>
                      </div>
                    )}
                    <div className="flex flex-wrap gap-2">
                      <input className={`${inputCls} max-w-56`} placeholder="New branch name" value={branchName} onChange={(e) => setBranchName(e.target.value)} aria-label="New branch name" />
                      <button type="button" className={btnCls} disabled={busy || !branchName.trim()} onClick={async () => {
                        const preview = await run(() => previewDevGitBranch(projectId, { name: branchName.trim() }));
                        if (!preview) return;
                        askApproval({
                          title: 'Create branch — approve', lines: [['Project', preview.project.name], ['Branch', preview.name]],
                          note: preview.warning, approveLabel: 'Create branch',
                        }, async () => {
                          const result = await run(() => devGitBranch(projectId, { name: branchName.trim(), approvalToken: preview.approvalToken }));
                          if (result) { showToast(`Created branch ${result.name}`); setBranchName(''); loadGit(); }
                        });
                      }}>Create branch…</button>
                      <button type="button" className={btnCls} disabled={busy} onClick={async () => {
                        const preview = await run(() => previewDevGitPush(projectId, { remote: 'origin', branch: gitStatus.branch || '' }));
                        if (!preview) return;
                        askApproval({
                          title: 'Push — approve exact remote and branch',
                          lines: [['Project', preview.project.name], ['Branch', preview.branch], ['Remote', `${preview.remote} (${preview.remoteUrl})`]],
                          note: preview.warning, approveLabel: 'Push',
                        }, async () => {
                          const result = await run(() => devGitPush(projectId, { remote: 'origin', branch: preview.branch, approvalToken: preview.approvalToken }));
                          if (result) { showToast(`Pushed ${result.branch} to ${result.remote}`); loadGit(); }
                        });
                      }}>Push to origin…</button>
                    </div>
                    {gitDiff && <div><p className="text-xs font-semibold uppercase tracking-wider text-text-3">Working tree diff</p><div className="mt-1"><DiffView diff={gitDiff} /></div></div>}
                    {gitLog.length > 0 && (
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wider text-text-3">Recent commits</p>
                        <ul className="mt-1 space-y-0.5">
                          {gitLog.map((c) => <li key={c.hash}><code className="text-accent">{c.shortHash}</code> {c.subject} <span className="text-text-3">({c.author})</span></li>)}
                        </ul>
                      </div>
                    )}
                  </div>
                ) : <p className="mt-2 text-sm text-text-3">Loading git status… (if this folder is not a git repository, that is reported honestly.)</p>}
              </section>
            )}

            {tab === 'assist' && (
              <section className={`${cardCls} mt-4`} aria-label="Code assistance">
                <div className="flex flex-wrap gap-1.5">
                  {ASSIST_KINDS.map(([id, label]) => (
                    <button key={id} type="button" onClick={() => setAssistKind(id)}
                      className={`rounded-full px-3 py-1 text-xs font-medium transition ${assistKind === id ? 'btn-primary text-white' : 'border border-border bg-panel text-text-2 hover:text-text'}`}>
                      {label}
                    </button>
                  ))}
                </div>
                <textarea className={`${inputCls} mt-3 min-h-32 font-mono text-xs`} placeholder="Paste code, an error/stack trace, or your question. Secret values are redacted before anything reaches the AI provider."
                  value={assistPrompt} onChange={(e) => setAssistPrompt(e.target.value)} aria-label="Code assist prompt" />
                <div className="mt-2 flex items-center gap-2">
                  <button type="button" className={primaryCls} disabled={busy || !assistPrompt.trim()} onClick={() => run(async () => setAssistResult(await devCodeAssist({ kind: assistKind, prompt: assistPrompt, projectId })))}>
                    <Sparkles className="mr-1 inline h-4 w-4" />Ask
                  </button>
                  <span className="text-xs text-text-3">Grounded in {project.name}&rsquo;s real files. Draft guidance only — nothing is run or applied.</span>
                </div>
                {assistResult && (
                  <div className="mt-3 rounded-xl bg-panel-2 px-4 py-3">
                    {assistResult.degraded && <p className="mb-2 text-xs font-medium text-amber-300">Structured guidance — AI provider unavailable ({assistResult.providerError?.message || 'provider error'}). Nothing here was run or verified.</p>}
                    <MarkdownText text={assistResult.answer} />
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </div>

      <ApprovalModal approval={approval} busy={busy} onApprove={doApprove} onClose={() => setApproval(null)} />
    </div>
  );
}
