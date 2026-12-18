// Document generation (Phase 7): MD / TXT / DOCX / PDF with no
// extra dependencies.
//
// DOCX is a ZIP of XML parts — written here with a minimal
// store-only (uncompressed) ZIP writer. PDF is written directly
// (Helvetica, WinAnsi text, paginated). Both are deliberately simple
// and honest about limits: no embedded fonts/images, PDF text is
// Latin-1 (characters outside it become '?'), DOCX styling is
// headings/bullets/paragraphs only. Generated files round-trip
// through the same extraction path as uploads (tested).

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc = CRC_TABLE[(crc ^ buffer[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Minimal ZIP writer (store method). entries: [{ name, data: Buffer }]
function zipStore(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    local.writeUInt16LE(0, 8); // store
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(entry.data.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, entry.data);

    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt16LE(0x0800, 8);
    cen.writeUInt32LE(crc, 16);
    cen.writeUInt32LE(entry.data.length, 20);
    cen.writeUInt32LE(entry.data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += local.length + nameBuf.length + entry.data.length;
  }
  const centralSize = central.reduce((sum, c) => sum + c.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, ...central, eocd]);
}

function xmlEscape(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Markdown-ish lines -> DOCX paragraphs (headings, bullets, plain).
function markdownToDocx(title, content) {
  const paragraphs = [];
  const push = (text, style) => {
    const clean = String(text || '').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').trim();
    if (!clean) return;
    const styleXml = style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : '';
    paragraphs.push(`<w:p>${styleXml}<w:r><w:t xml:space="preserve">${xmlEscape(clean)}</w:t></w:r></w:p>`);
  };
  if (title) push(title, 'Title');
  for (const rawLine of String(content || '').split('\n')) {
    const line = rawLine.trimEnd();
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) { push(heading[2], `Heading${heading[1].length}`); continue; }
    const bullet = line.match(/^\s*[-*]\s+(.+)$/);
    if (bullet) { push(`• ${bullet[1]}`); continue; }
    if (!line.trim()) continue;
    push(line);
  }
  const documentXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    paragraphs.join('') +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:bottom="1134" w:left="1134" w:right="1134"/></w:sectPr>' +
    '</w:body></w:document>';
  const stylesXml =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:rPr><w:b/><w:sz w:val="40"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:rPr><w:b/><w:sz w:val="32"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:rPr><w:b/><w:sz w:val="28"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:style>' +
    '</w:styles>';
  const contentTypes =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '</Types>';
  const rels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '</Relationships>';
  const docRels =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>';
  return zipStore([
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rels, 'utf8') },
    { name: 'word/document.xml', data: Buffer.from(documentXml, 'utf8') },
    { name: 'word/styles.xml', data: Buffer.from(stylesXml, 'utf8') },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(docRels, 'utf8') },
  ]);
}

function wrapLine(line, width = 92) {
  const words = String(line || '').split(/\s+/).filter(Boolean);
  if (!words.length) return [''];
  const lines = [];
  let current = '';
  for (const word of words) {
    if (current && current.length + 1 + word.length > width) {
      lines.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
    while (current.length > width) {
      lines.push(current.slice(0, width));
      current = current.slice(width);
    }
  }
  if (current) lines.push(current);
  return lines;
}

function pdfEscape(text) {
  return String(text || '')
    .replace(/[^\x20-\x7e\xa0-\xff]/g, '?')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

// Minimal text PDF (A4, Helvetica). Latin-1 only — see header note.
function textToPdf(title, content) {
  const rawLines = [];
  if (title) rawLines.push({ text: title, size: 18, gap: 26 });
  for (const rawLine of String(content || '').split('\n')) {
    const heading = rawLine.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      rawLines.push({ text: heading[2].trim(), size: heading[1].length === 1 ? 15 : 13, gap: 22 });
      continue;
    }
    const clean = rawLine.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1');
    if (!clean.trim()) { rawLines.push({ text: '', size: 11, gap: 8 }); continue; }
    for (const wrapped of wrapLine(clean)) rawLines.push({ text: wrapped, size: 11, gap: 15 });
  }
  if (!rawLines.length) rawLines.push({ text: '(empty document)', size: 11, gap: 15 });

  const pages = [];
  let page = [];
  let y = 800;
  for (const line of rawLines) {
    if (y - line.gap < 50) { pages.push(page); page = []; y = 800; }
    y -= line.gap;
    page.push({ ...line, y });
  }
  pages.push(page);

  const objects = [];
  const addObject = (body) => { objects.push(body); return objects.length; }; // 1-based
  const catalogId = 1;
  const pagesId = 2;
  const fontId = 3;
  const pageIds = pages.map((_, i) => 4 + i * 2);
  const contentIds = pages.map((_, i) => 5 + i * 2);

  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[fontId - 1] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  pages.forEach((lines, i) => {
    objects[pageIds[i] - 1] =
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] ` +
      `/Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentIds[i]} 0 R >>`;
    const stream = lines
      .filter((l) => l.text)
      .map((l) => `BT /F1 ${l.size} Tf 50 ${l.y} Td (${pdfEscape(l.text)}) Tj ET`)
      .join('\n');
    objects[contentIds[i] - 1] = `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`;
  });

  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, i) => {
    offsets[i + 1] = Buffer.byteLength(pdf, 'latin1');
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}

const GENERATE_FORMATS = {
  md: 'text/markdown',
  txt: 'text/plain',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  pdf: 'application/pdf',
};

// Generate a document buffer from a title + markdown-ish content.
function generateDocument({ title = '', content = '', format = 'md' } = {}) {
  const fmt = String(format || 'md').toLowerCase();
  if (!GENERATE_FORMATS[fmt]) {
    const err = new Error(`Cannot generate ".${fmt}" documents. Supported: ${Object.keys(GENERATE_FORMATS).map((f) => `.${f}`).join(', ')}.`);
    err.status = 400;
    err.expose = true;
    throw err;
  }
  const cleanTitle = String(title || '').trim();
  const cleanContent = String(content || '');
  let buffer;
  if (fmt === 'md') {
    const body = cleanTitle && !cleanContent.trimStart().startsWith('#')
      ? `# ${cleanTitle}\n\n${cleanContent.trim()}\n`
      : `${cleanContent.trim()}\n`;
    buffer = Buffer.from(body, 'utf8');
  } else if (fmt === 'txt') {
    const body = cleanTitle ? `${cleanTitle}\n${'='.repeat(Math.min(cleanTitle.length, 60))}\n\n${cleanContent.trim()}\n` : `${cleanContent.trim()}\n`;
    buffer = Buffer.from(body.replace(/^#{1,6}\s+/gm, ''), 'utf8');
  } else if (fmt === 'docx') {
    buffer = markdownToDocx(cleanTitle, cleanContent);
  } else {
    buffer = textToPdf(cleanTitle, cleanContent);
  }
  return { buffer, ext: fmt, format: fmt, mime: GENERATE_FORMATS[fmt] };
}

module.exports = { generateDocument, GENERATE_FORMATS, zipStore, crc32 };
