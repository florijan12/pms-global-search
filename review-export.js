/* PMS Global Search 2.1 — document builders: XLSX, DOCX and download helpers.
   No dependencies: small OOXML writers zipped with PMSReviewStore.makeZip. */
(function(){
"use strict";
const S = window.PMSReviewStore;
const xml = s => String(s == null ? "" : s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&apos;"}[c]));
const colName = n => { let s = ""; n++; while (n > 0){ const m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = Math.floor((n - 1) / 26); } return s; };

/* ---------- XLSX ---------- */
function xlsx(sheets){
 const files = [];
 const sheetXml = sheets.map(sh => {
  const cols = Math.max(1, ...sh.rows.map(r => r.length));
  const widths = Array.from({length: cols}, (_, c) => { let w = 10; sh.rows.slice(0, 200).forEach(r => { w = Math.max(w, Math.min(60, String(r[c] == null ? "" : r[c]).length + 2)); }); return `<col min="${c+1}" max="${c+1}" width="${w}" customWidth="1"/>`; }).join("");
  const rows = sh.rows.map((r, ri) => `<row r="${ri+1}">` + r.map((v, ci) => {
   const ref = colName(ci) + (ri + 1), style = ri === 0 ? ' s="1"' : "";
   if (typeof v === "number" && isFinite(v)) return `<c r="${ref}"${style}><v>${v}</v></c>`;
   const t = String(v == null ? "" : v).slice(0, 32000);
   return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${xml(t)}</t></is></c>`;
  }).join("") + "</row>").join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths}</cols><sheetData>${rows}</sheetData><autoFilter ref="A1:${colName(cols-1)}${Math.max(1, sh.rows.length)}"/></worksheet>`;
 });
 const safe = sheets.map((sh, i) => { let n = String(sh.name || ("Sheet" + (i+1))).replace(/[\\\/?*\[\]:]/g, " ").slice(0, 31); return n || ("Sheet" + (i+1)); });
 files.push({name:"[Content_Types].xml", data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`});
 files.push({name:"_rels/.rels", data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`});
 files.push({name:"xl/workbook.xml", data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${safe.map((n, i) => `<sheet name="${xml(n)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join("")}</sheets></workbook>`});
 files.push({name:"xl/_rels/workbook.xml.rels", data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${safe.map((_, i) => `<Relationship Id="rId${i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join("")}<Relationship Id="rId${safe.length+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`});
 files.push({name:"xl/styles.xml", data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs></styleSheet>`});
 sheetXml.forEach((x, i) => files.push({name:`xl/worksheets/sheet${i+1}.xml`, data:x}));
 sheets.forEach(sh => (sh.rows || []).forEach(r => r.forEach((v, ci) => { if (typeof v === "string" && v.length > 32000) sh.rows[sh.rows.indexOf(r)][ci] = v.slice(0, 32000); })));
 return S.makeZip(files);
}

/* ---------- DOCX ---------- */
const run = (text, opt) => { opt = opt || {}; const rpr = (opt.b ? "<w:b/>" : "") + (opt.i ? "<w:i/>" : "") + (opt.size ? `<w:sz w:val="${opt.size}"/><w:szCs w:val="${opt.size}"/>` : "") + (opt.color ? `<w:color w:val="${opt.color}"/>` : "");
 return `<w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ""}<w:t xml:space="preserve">${xml(text)}</w:t></w:r>`; };
const para = (text, opt) => { opt = opt || {}; return `<w:p><w:pPr>${opt.size === 32 ? '<w:spacing w:before="240" w:after="120"/>' : '<w:spacing w:after="100"/>'}${opt.size === 32 ? '<w:outlineLvl w:val="0"/>' : opt.size === 26 ? '<w:outlineLvl w:val="1"/>' : ""}</w:pPr>${run(text, opt)}</w:p>`; };
function table(rows, widths){
 const total = 9000, ws = widths && widths.length ? widths : rows[0].map(() => 1), sum = ws.reduce((a, b) => a + b, 0);
 const grid = ws.map(w => `<w:gridCol w:w="${Math.round(total * w / sum)}"/>`).join("");
 const body = rows.map((r, ri) => `<w:tr>${r.map(c => `<w:tc><w:tcPr><w:tcW w:w="${Math.round(total / r.length)}" w:type="dxa"/></w:tcPr><w:p>${run(c, {b: ri === 0, size: 18})}</w:p></w:tc>`).join("")}</w:tr>`).join("");
 return `<w:tbl><w:tblPr><w:tblW w:w="${total}" w:type="dxa"/><w:tblBorders><w:top w:val="single" w:sz="4" w:color="999999"/><w:left w:val="single" w:sz="4" w:color="999999"/><w:bottom w:val="single" w:sz="4" w:color="999999"/><w:right w:val="single" w:sz="4" w:color="999999"/><w:insideH w:val="single" w:sz="4" w:color="CCCCCC"/><w:insideV w:val="single" w:sz="4" w:color="CCCCCC"/></w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${grid}</w:tblGrid>${body}</w:tbl><w:p/>`;
}
function docx(blocks){
 const body = blocks.map(b => {
  if (b.type === "h1") return para(b.text, {b: true, size: 32});
  if (b.type === "h2") return para(b.text, {b: true, size: 26});
  if (b.type === "h3") return para(b.text, {b: true, size: 22});
  if (b.type === "small") return para(b.text, {size: 18, color: "555555"});
  if (b.type === "table") return table(b.rows, b.widths);
  if (b.type === "pagebreak") return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
  return para(b.text);
 }).join("");
 const doc = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;
 return S.makeZip([
  {name:"[Content_Types].xml", data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`},
  {name:"_rels/.rels", data:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`},
  {name:"word/document.xml", data:doc}
 ]);
}
const blob = (u8, mime) => new Blob([u8], {type: mime});
window.PMSReviewExport = {
 xlsx, docx,
 xlsxBlob: sheets => blob(xlsx(sheets), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
 docxBlob: blocks => blob(docx(blocks), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
 xml
};
})();
