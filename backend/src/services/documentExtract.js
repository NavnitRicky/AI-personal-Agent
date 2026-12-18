// Document validation + text extraction (Phase 7).
//
// Supported uploads: PDF, DOCX, TXT, MD, CSV, XLSX, JSON. Validation
// is extension + declared MIME + magic bytes (and, for the ZIP-based
// formats, the required package entries) — a renamed executable or a
// PDF masquerading as .docx is refused. Uploaded files are NEVER
// executed, and extracted text is untrusted data (see documents.js
// for the prompt-injection delimiting).
//
// Parsers (pure JS, maintained, small — chosen over exceljs/pdf-parse
// which are 20 MB+ / native):
//   PDF  — unpdf (pdf.js based, no native deps, per-page text)
//   DOCX — mammoth (raw text extraction)
//   XLSX — read-excel-file (all sheets, typed cells)
//   CSV/TXT/MD/JSON — parsed here (RFC 4180 CSV reader below).
const path = require('path');

const MAX_EXTRACTED_CHARS = 2_000_000;
const MAX_ZIP_UNCOMPRESSED = 200 * 1024 * 1024; // zip-bomb guard
const MAX_SHEET_ROWS = 5000;
const MAX_CSV_ROWS = 20000;

const FORMATS = {
  pdf: { format: 'pdf', mime: 'application/pdf', mimes: ['application/pdf', 'application/x-pdf'] },
  docx: {
    format: 'docx',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    mimes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  },
  xlsx: {
    format: 'xlsx',
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    mimes: [
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-excel',
    ],
  },
  txt: { format: 'txt', mime: 'text/plain', mimes: ['text/plain'] },
  md: { format: 'md', mime: 'text/markdown', mimes: ['text/markdown', 'text/plain', 'text/x-markdown'] },
  csv: { format: 'csv', mime: 'text/csv', mimes: ['text/csv', 'text/plain', 'application/vnd.ms-excel', 'application/csv'] },
  json: { format: 'json', mime: 'application/json', mimes: ['application/json', 'text/plain', 'text/json'] },
};
const SUPPORTED_EXTENSIONS = Object.keys(FORMATS);

function docError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  err.expose = true;
  return err;
}

// Sanitise an uploaded filename for display/storage metadata. The
// stored file itself is named by server-generated id, so this name
// can never influence a filesystem path; it is still cleaned of
// path separators, control characters and leading dots.
function sanitiseFilename(originalName, ext) {
  let base = path.basename(String(originalName || '').replace(/\\/g, '/'));
  base = base.replace(/[\u0000-\u001f\u007f]/g, '').replace(/[<>:"/|?*]/g, '_');
  base = base.replace(/\s+/g, ' ').trim().replace(/^\.+/, '').trim();
  const wantedExt = ext ? `.${ext}` : '';
  if (wantedExt && !base.toLowerCase().endsWith(wantedExt)) {
    base = `${base.replace(/\.[^.]*$/, '')}${wantedExt}`;
  }
  if (!base || base === wantedExt) base = `document${wantedExt}`;
  if (base.length > 180) {
    const stem = base.slice(0, 180 - wantedExt.length).trim();
    base = `${stem}${wantedExt}`;
  }
  return base;
}

// List ZIP central-directory entries (names + uncompressed sizes)
// without inflating anything. Returns null when the buffer is not a
// readable ZIP. Used for DOCX/XLSX magic checks + zip-bomb guard.
function zipEntries(buffer) {
  if (!buffer || buffer.length < 22) return null;
  // End Of Central Directory record: scan the last 64 KB + 22.
  const scanFrom = Math.max(0, buffer.length - (65536 + 22));
  let eocd = -1;
  for (let i = buffer.length - 22; i >= scanFrom; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) return null;
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries = [];
  for (let n = 0; n < count; n++) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) return null;
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLen);
    entries.push({ name, uncompressedSize });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function decodeText(buffer) {
  // Reject binary masquerading as text: NUL bytes or invalid UTF-8.
  if (buffer.includes(0)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer).replace(/^\uFEFF/, '');
  } catch {
    return null;
  }
}

// Validate an upload buffer against its claimed name/MIME. Returns
// { ext, format, mime, name } or throws an exposed error. Size and
// quota are enforced by the caller (multer + documents.js).
function validateUpload({ originalName = '', mimetype = '', buffer } = {}) {
  if (!buffer || !buffer.length) throw docError('The uploaded file is empty.');
  const rawExt = path.extname(String(originalName || '')).slice(1).toLowerCase();
  const spec = FORMATS[rawExt];
  if (!spec) {
    throw docError(
      `Unsupported file type${rawExt ? ` ".${rawExt}"` : ''}. Supported: ${SUPPORTED_EXTENSIONS.map((e) => `.${e}`).join(', ')}. Nothing was uploaded.`
    );
  }
  const declared = String(mimetype || '').split(';')[0].trim().toLowerCase();
  if (declared && declared !== 'application/octet-stream' && !spec.mimes.includes(declared)) {
    throw docError(`The file's declared type (${declared}) does not match its .${rawExt} extension. Nothing was uploaded.`);
  }
  if (spec.format === 'pdf') {
    if (buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw docError('This file has a .pdf name but is not a PDF (magic bytes mismatch). Nothing was uploaded.');
    }
  } else if (spec.format === 'docx' || spec.format === 'xlsx') {
    if (buffer[0] !== 0x50 || buffer[1] !== 0x4b || buffer[2] !== 0x03 || buffer[3] !== 0x04) {
      throw docError(`This file has a .${rawExt} name but is not a valid Office document (magic bytes mismatch). Nothing was uploaded.`);
    }
    const entries = zipEntries(buffer);
    if (!entries) throw docError(`This .${rawExt} file is not a readable Office package. Nothing was uploaded.`);
    const totalUncompressed = entries.reduce((sum, e) => sum + e.uncompressedSize, 0);
    if (totalUncompressed > MAX_ZIP_UNCOMPRESSED) {
      throw docError('This document expands to more than 200 MB uncompressed and was refused for safety. Nothing was uploaded.');
    }
    const names = new Set(entries.map((e) => e.name));
    const required = spec.format === 'docx' ? 'word/document.xml' : 'xl/workbook.xml';
    if (!names.has('[Content_Types].xml') || !names.has(required)) {
      throw docError(`This .${rawExt} file is missing ${required} — it is not a genuine ${spec.format.toUpperCase()} document. Nothing was uploaded.`);
    }
  } else {
    if (decodeText(buffer) === null) {
      throw docError(`This .${rawExt} file is not valid UTF-8 text (it may be binary). Nothing was uploaded.`);
    }
    if (spec.format === 'json') {
      try { JSON.parse(decodeText(buffer)); } catch {
        throw docError('This .json file does not contain valid JSON. Nothing was uploaded.');
      }
    }
  }
  return { ext: rawExt, format: spec.format, mime: spec.mime, name: sanitiseFilename(originalName, rawExt) };
}

// --- CSV (RFC 4180) ---------------------------------------------------
function detectDelimiter(firstLine) {
  const candidates = [',', ';', '\t', '|'];
  let best = ',';
  let bestCount = -1;
  for (const d of candidates) {
    let count = 0;
    let inQuotes = false;
    for (const ch of firstLine) {
      if (ch === '"') inQuotes = !inQuotes;
      else if (ch === d && !inQuotes) count++;
    }
    if (count > bestCount) { bestCount = count; best = d; }
  }
  return best;
}

function parseCsv(text) {
  const firstLine = text.split(/\r\n|\r|\n/, 1)[0] || '';
  const delimiter = detectDelimiter(firstLine);
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return { delimiter, rows: rows.filter((r) => r.some((c) => String(c).trim() !== '')) };
}

// --- Sectioning -------------------------------------------------------
// Extracted text is split into labelled sections so search/Q&A can
// cite page/sheet/row/heading precisely.
function chunkParagraphs(paragraphs, labelFor, maxChars = 1600) {
  const sections = [];
  let current = [];
  let size = 0;
  const flush = () => {
    if (!current.length) return;
    sections.push({ label: labelFor(sections.length), text: current.join('\n\n') });
    current = []; size = 0;
  };
  for (const p of paragraphs) {
    const text = String(p || '').trim();
    if (!text) continue;
    if (size + text.length > maxChars && current.length) flush();
    current.push(text);
    size += text.length;
  }
  flush();
  return sections;
}

function textSections(text, format) {
  if (format === 'md') {
    const parts = [];
    let heading = 'Introduction';
    let buf = [];
    for (const line of text.split('\n')) {
      const m = line.match(/^#{1,6}\s+(.+)$/);
      if (m) {
        if (buf.join('').trim()) parts.push({ label: heading, text: buf.join('\n').trim() });
        heading = m[1].trim();
        buf = [];
      } else buf.push(line);
    }
    if (buf.join('').trim()) parts.push({ label: heading, text: buf.join('\n').trim() });
    if (parts.length) {
      // Re-chunk any oversized heading block, keeping its label.
      const out = [];
      for (const part of parts) {
        if (part.text.length <= 2400) out.push(part);
        else out.push(...chunkParagraphs(part.text.split(/\n{2,}/), (i) => `${part.label} (part ${i + 1})`));
      }
      return out;
    }
  }
  return chunkParagraphs(text.split(/\n{2,}/), (i) => `Section ${i + 1}`);
}

function cellText(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value);
}

function rowsToSections(rows, labelPrefix, chunkRows = 50) {
  const sections = [];
  const header = rows[0] || [];
  for (let start = 1; start < rows.length; start += chunkRows) {
    const slice = rows.slice(start, start + chunkRows);
    const lines = slice.map((r, i) =>
      `Row ${start + i + 1}: ${r.map((c, j) => `${header[j] || `Column ${j + 1}`}=${cellText(c)}`).join('; ')}`
    );
    sections.push({
      label: `${labelPrefix}, rows ${start + 1}–${start + slice.length}`,
      text: lines.join('\n'),
    });
  }
  if (!sections.length && rows.length) {
    sections.push({ label: `${labelPrefix}, header`, text: header.map(cellText).join('; ') });
  }
  return sections;
}

// Extract text + sections + metadata. Never throws for a corrupt
// document: returns status 'failed'/'empty' with an honest note (the
// file is still stored and downloadable; only intelligence is
// unavailable). No OCR is performed or claimed.
async function extractDocument(buffer, format) {
  try {
    let result;
    if (format === 'pdf') {
      const { extractText } = await import('unpdf');
      const { totalPages, text: pages } = await extractText(new Uint8Array(buffer), { mergePages: false });
      const pageTexts = (Array.isArray(pages) ? pages : [pages]).map((p) => String(p || '').trim());
      const sections = pageTexts
        .map((text, i) => ({ label: `Page ${i + 1}`, text }))
        .filter((s) => s.text);
      result = {
        sections,
        meta: { pages: totalPages, pagesWithText: sections.length },
        emptyNote: 'No text layer was found in this PDF — it is likely a scanned/image PDF. OCR is not available, so summarise/Q&A cannot read it; the file itself is stored and downloadable.',
      };
    } else if (format === 'docx') {
      const mammoth = require('mammoth');
      const { value } = await mammoth.extractRawText({ buffer });
      const text = String(value || '').trim();
      result = {
        sections: textSections(text, 'txt'),
        meta: { paragraphs: text ? text.split(/\n{2,}/).length : 0 },
        emptyNote: 'No text could be extracted from this DOCX (it may contain only images). The file itself is stored and downloadable.',
      };
    } else if (format === 'xlsx') {
      const readExcelFile = require('read-excel-file/node');
      const sheets = await readExcelFile.default(buffer);
      const sections = [];
      const sheetMeta = [];
      for (const sheet of sheets || []) {
        const data = (sheet.data || []).slice(0, MAX_SHEET_ROWS + 1);
        const rows = data.map((r) => (r || []).map(cellText));
        const header = rows[0] || [];
        sheetMeta.push({
          name: sheet.sheet,
          rows: Math.max(0, rows.length - 1),
          columns: header,
          truncated: (sheet.data || []).length > MAX_SHEET_ROWS + 1,
        });
        sections.push(...rowsToSections(rows, `Sheet "${sheet.sheet}"`));
      }
      result = {
        sections,
        meta: { sheets: sheetMeta },
        emptyNote: 'No cell text could be extracted from this spreadsheet. The file itself is stored and downloadable.',
      };
    } else if (format === 'csv') {
      const text = decodeText(buffer) || '';
      const { delimiter, rows } = parseCsv(text);
      const capped = rows.slice(0, MAX_CSV_ROWS + 1);
      result = {
        sections: rowsToSections(capped, 'CSV'),
        meta: {
          columns: capped[0] || [],
          rows: Math.max(0, capped.length - 1),
          delimiter: delimiter === '\t' ? 'tab' : delimiter,
          truncated: rows.length > MAX_CSV_ROWS + 1,
          previewRows: capped.slice(0, 101),
        },
        emptyNote: 'This CSV contains no data rows.',
      };
    } else if (format === 'json') {
      const parsed = JSON.parse(decodeText(buffer) || 'null');
      const pretty = JSON.stringify(parsed, null, 2);
      const keys = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Object.keys(parsed) : [];
      result = {
        sections: chunkParagraphs(pretty.split(/\n{2,}/).length > 1 ? pretty.split(/\n{2,}/) : [pretty], (i) => `JSON part ${i + 1}`, 2400),
        meta: { topLevelKeys: keys.slice(0, 50), isArray: Array.isArray(parsed), items: Array.isArray(parsed) ? parsed.length : undefined },
        emptyNote: 'This JSON document is empty.',
      };
    } else {
      const text = (decodeText(buffer) || '').trim();
      result = {
        sections: textSections(text, format),
        meta: { lines: text ? text.split('\n').length : 0 },
        emptyNote: 'This document contains no text.',
      };
    }

    let text = result.sections.map((s) => `[${s.label}]\n${s.text}`).join('\n\n');
    let truncated = false;
    if (text.length > MAX_EXTRACTED_CHARS) {
      text = text.slice(0, MAX_EXTRACTED_CHARS);
      truncated = true;
    }
    if (!result.sections.length || !text.trim()) {
      return { status: 'empty', text: '', sections: [], meta: result.meta, note: result.emptyNote };
    }
    return {
      status: 'ok',
      text,
      sections: result.sections,
      meta: result.meta,
      note: truncated ? `Extracted text was capped at ${MAX_EXTRACTED_CHARS.toLocaleString()} characters for search/AI; the original file is complete.` : '',
    };
  } catch (err) {
    return {
      status: 'failed',
      text: '',
      sections: [],
      meta: {},
      note: `Text extraction failed (${String(err.message || err).slice(0, 200)}). The file is stored and downloadable, but summarise/search/Q&A cannot read it.`,
    };
  }
}

module.exports = {
  FORMATS,
  SUPPORTED_EXTENSIONS,
  MAX_EXTRACTED_CHARS,
  docError,
  sanitiseFilename,
  validateUpload,
  zipEntries,
  parseCsv,
  extractDocument,
};
