/* Mali generator .xlsx datoteka (bez vanjskih biblioteka).
 * XLSX.napravi([{ime, kolone:[{naslov, sirina}], redovi:[[...]], zbir:[...] }]) -> Uint8Array
 * Ćelija može biti broj, tekst ili {v, f:"min"} (minute prikazane kao h:mm). */
(() => {
"use strict";
const enc = new TextEncoder();
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xFFFFFFFF; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }

function zip(files) {          // files: [{name, data:Uint8Array}] – bez kompresije (STORE)
  const parts = [], central = []; let off = 0;
  const u16 = v => [v & 255, (v >>> 8) & 255], u32 = v => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
  for (const f of files) {
    const nm = enc.encode(f.name), c = crc32(f.data), n = f.data.length;
    const loc = new Uint8Array([...u32(0x04034b50), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(c), ...u32(n), ...u32(n), ...u16(nm.length), ...u16(0)]);
    parts.push(loc, nm, f.data);
    central.push(new Uint8Array([...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(c), ...u32(n), ...u32(n), ...u16(nm.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off)]), nm);
    off += loc.length + nm.length + n;
  }
  const cdLen = central.reduce((a, b) => a + b.length, 0);
  const end = new Uint8Array([...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(cdLen), ...u32(off), ...u16(0)]);
  const all = [...parts, ...central, end], out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let p = 0; for (const a of all) { out.set(a, p); p += a.length; }
  return out;
}

const x = s => String(s ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])).replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "");
const col = i => { let s = ""; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

// stilovi: 0 obično, 1 zaglavlje, 2 h:mm (minute/1440), 3 zbir tekst, 4 zbir h:mm, 5 naslov
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="[h]:mm"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font><font><b/><sz val="13"/><name val="Calibri"/></font></fonts>
<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF0F1B24"/></patternFill></fill><fill><patternFill patternType="solid"><fgColor rgb="FFFFE3D1"/></patternFill></fill></fills>
<borders count="2"><border/><border><bottom style="thin"><color rgb="FFD5DDE2"/></bottom></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="6">
<xf xfId="0" fillId="0" fontId="0" numFmtId="0" borderId="1" applyBorder="1"/>
<xf xfId="0" borderId="0" numFmtId="0" fontId="1" fillId="2" applyFont="1" applyFill="1"><alignment vertical="center" wrapText="1"/></xf>
<xf xfId="0" fillId="0" fontId="0" numFmtId="164" borderId="1" applyNumberFormat="1" applyBorder="1"/>
<xf xfId="0" borderId="0" numFmtId="0" fontId="2" fillId="3" applyFont="1" applyFill="1"/>
<xf xfId="0" borderId="0" numFmtId="164" fontId="2" fillId="3" applyNumberFormat="1" applyFont="1" applyFill="1"/>
<xf xfId="0" borderId="0" fillId="0" numFmtId="0" fontId="2" applyFont="1"/>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

function sheetXml(sh) {
  const rows = []; let r = 1;
  const cell = (c, v, st) => {
    const ref = col(c) + r;
    if (v && typeof v === "object" && "v" in v) { if (v.v === "" || v.v == null) return `<c r="${ref}" s="${st}"/>`; return `<c r="${ref}" s="${st === 3 ? 4 : 2}"><v>${(+v.v || 0) / 1440}</v></c>`; }
    if (typeof v === "number" && isFinite(v)) return `<c r="${ref}" s="${st}"><v>${v}</v></c>`;
    if (v === "" || v == null) return `<c r="${ref}" s="${st}"/>`;
    return `<c r="${ref}" s="${st}" t="inlineStr"><is><t xml:space="preserve">${x(v)}</t></is></c>`;
  };
  if (sh.naslov) { rows.push(`<row r="${r}">${cell(0, sh.naslov, 5)}</row>`); r++; r++; }
  const hdr = r;
  rows.push(`<row r="${r}" ht="30" customHeight="1">${sh.kolone.map((k, i) => cell(i, k.naslov, 1)).join("")}</row>`); r++;
  for (const red of sh.redovi) { rows.push(`<row r="${r}">${red.map((v, i) => cell(i, v, 0)).join("")}</row>`); r++; }
  if (sh.zbir) { rows.push(`<row r="${r}">${sh.zbir.map((v, i) => cell(i, v, 3)).join("")}</row>`); r++; }
  const last = col(sh.kolone.length - 1);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="${hdr}" topLeftCell="A${hdr + 1}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
<cols>${sh.kolone.map((k, i) => `<col min="${i + 1}" max="${i + 1}" width="${k.sirina || 12}" customWidth="1"/>`).join("")}</cols>
<sheetData>${rows.join("")}</sheetData>
${sh.redovi.length ? `<autoFilter ref="A${hdr}:${last}${hdr + sh.redovi.length}"/>` : ""}
</worksheet>`;
}

function napravi(listovi) {
  const imena = listovi.map((s, i) => (s.ime || "List" + (i + 1)).replace(/[\\/?*[\]:]/g, " ").slice(0, 31));
  const f = (name, s) => ({ name, data: enc.encode(s) });
  const files = [
    f("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${listovi.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("")}</Types>`),
    f("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`),
    f("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${imena.map((n, i) => `<sheet name="${x(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`),
    f("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${listovi.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("")}<Relationship Id="rId${listovi.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`),
    f("xl/styles.xml", STYLES),
    ...listovi.map((s, i) => f(`xl/worksheets/sheet${i + 1}.xml`, sheetXml(s))),
  ];
  return zip(files);
}
function base64(u8) { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }
window.XLSX = { napravi, base64 };
})();
