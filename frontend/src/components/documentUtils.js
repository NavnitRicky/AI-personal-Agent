// Pure helpers for the Documents workspace (Phase 7) — kept free of
// JSX so they can be unit-tested with plain node.

export const SUPPORTED_EXTENSIONS = ['pdf', 'docx', 'txt', 'md', 'csv', 'xlsx', 'json'];

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// Client-side pre-check only (the backend re-validates extension,
// MIME and magic bytes): gives instant feedback on drag-drop.
export function validateUploadName(name, size, maxFileBytes) {
  const ext = String(name || '').split('.').pop()?.toLowerCase() || '';
  if (!SUPPORTED_EXTENSIONS.includes(ext)) {
    return `Unsupported file type ".${ext}". Supported: ${SUPPORTED_EXTENSIONS.map((e) => `.${e}`).join(', ')}.`;
  }
  if (!size) return 'That file is empty.';
  if (maxFileBytes && size > maxFileBytes) {
    return `File is too large (${formatBytes(size)}). The limit is ${formatBytes(maxFileBytes)} per file.`;
  }
  return '';
}

export function usagePercent(usage) {
  if (!usage?.quotaBytes) return 0;
  return Math.min(100, Math.round((usage.bytes / usage.quotaBytes) * 1000) / 10);
}

export function extractionBadge(document) {
  const status = document?.extraction?.status;
  if (status === 'ok') return { label: 'Text extracted', tone: 'ok' };
  if (status === 'empty') return { label: 'No text layer', tone: 'warn' };
  return { label: 'Extraction failed', tone: 'error' };
}

// Lines for the exact-payload approval modal, from a backend preview.
export function approvalLines(preview) {
  if (!preview) return [];
  const d = preview.details || {};
  const docName = preview.document?.name || d.name || '';
  switch (preview.action) {
    case 'delete':
      return [['Delete (move to trash)', docName], ['Size', formatBytes(d.size)], ['Note', d.note]];
    case 'purge':
      return [['Permanently delete', docName], ['Size', formatBytes(d.size)], ['Warning', d.note]];
    case 'rename':
      return [['Rename', `${d.fromName} → ${d.toName}`]];
    case 'move':
      return [
        ['Move', docName],
        ['From', d.fromFolder],
        ['To', d.toFolder],
        ...(d.renamedOnMove ? [['Name in destination', `${d.finalName} (a document with the same name already exists there)`]] : []),
      ];
    case 'overwrite':
      return [
        ['Overwrite', docName],
        ['Current size', formatBytes(d.oldSize)],
        ['Replacement size', formatBytes(d.newSize)],
        ['Warning', d.note],
      ];
    case 'create':
      return [
        ['Create', d.name],
        ['Format', String(d.format || '').toUpperCase()],
        ['Content', `${d.contentChars} characters (exact text below)`],
      ];
    default:
      return [['Action', preview.action], ['Document', docName]];
  }
}
