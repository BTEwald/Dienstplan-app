// Trainingsplan-App · Urlaubsantrag als echte PDF-Datei (Bw-2050): speichern oder als Mail-Anhang teilen.
// Ohne Bibliothek: Scan als Bild + Text in Helvetica an denselben Stellen wie in der Ansicht (bwItems).

const PDF_ENC = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97 };
function pdfBytes(str) { // Text → WinAnsi-Bytes (Umlaute, ß, Gedankenstrich …)
  const out = [];
  for (const ch of str.normalize('NFC')) {
    const c = ch.codePointAt(0);
    out.push(PDF_ENC[ch] || (c < 256 && (c >= 32 && c < 127 || c >= 160) ? c : c === 10 || c === 9 ? 32 : 63));
  }
  return out;
}
const pdfStr = s => pdfBytes(s).map(b => b === 40 || b === 41 || b === 92 ? '\\' + String.fromCharCode(b) : String.fromCharCode(b)).join('');
const pdfNum = n => (Math.round(n * 100) / 100).toString();

function jpegInfo(b) { // Breite, Höhe, Farbkanäle aus dem JPEG-Kopf
  for (let i = 2; i < b.length;) {
    if (b[i] !== 0xFF) { i++; continue }
    const m = b[i + 1], len = b[i + 2] << 8 | b[i + 3];
    if (m >= 0xC0 && m <= 0xCF && ![0xC4, 0xC8, 0xCC].includes(m))
      return { h: b[i + 5] << 8 | b[i + 6], w: b[i + 7] << 8 | b[i + 8], n: b[i + 9] };
    i += 2 + len;
  }
  throw new Error('Formular-Bild unlesbar');
}

let PDF_CTX;
function pdfWrap(txt, fs, bold, maxW) { // Zeilenumbruch wie im Browser (Helvetica-Breiten über Canvas)
  PDF_CTX = PDF_CTX || document.createElement('canvas').getContext('2d');
  PDF_CTX.font = `${bold ? 'bold ' : ''}${fs}px Helvetica, Arial, sans-serif`;
  const lines = [];
  for (const para of txt.split('\n')) {
    let cur = '';
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const t = cur ? cur + ' ' + w : w;
      if (cur && PDF_CTX.measureText(t).width > maxW) { lines.push(cur); cur = w } else cur = t;
    }
    lines.push(cur);
  }
  return lines;
}

function leavePdfBlob(l) {
  const img = Uint8Array.from(atob(BW_BG), c => c.charCodeAt(0)), ji = jpegInfo(img);
  // Inhalt der Seite: erst der Scan, dann Linien und Text. y in der App zählt von oben, im PDF von unten.
  let c = `q ${BW_W} 0 0 ${BW_H} 0 0 cm /Im0 Do Q\n0 g\n`;
  for (const i of bwItems(l)) {
    if (i.k === 'l') { c += `${pdfNum(i.x1)} ${pdfNum(BW_H - i.y - 1.2)} ${pdfNum(i.x2 - i.x1)} 1.2 re f\n`; continue }
    if (i.k === 's') { // Unterschrift als Linienzug (bleibt scharf)
      const P = (x, y) => `${pdfNum(i.x + (x - i.b.x0) * i.sc)} ${pdfNum(BW_H - i.y - (y - i.b.y0) * i.sc)}`;
      c += `q 0.078 0.141 0.361 RG ${pdfNum(Math.max(i.b.w, i.b.h * 3) / 110 * i.sc)} w 1 J 1 j\n`;
      for (const st of i.sig.s) {
        c += P(st[0], st[1]) + ' m ' + (st.length < 4 ? P(st[0] + .1, st[1]) + ' l ' : '');
        for (let n = 2; n < st.length; n += 2) c += P(st[n], st[n + 1]) + ' l ';
        c += 'S\n';
      }
      c += 'Q\n'; continue;
    }
    if (!i.txt.trim()) continue;
    const lines = i.w ? pdfWrap(i.txt, i.fs, i.b, i.w) : [i.txt];
    lines.forEach((t, n) => {
      const base = i.y + .845 * i.fs + n * 1.15 * i.fs; // Grundlinie wie im Browser (line-height 1.15)
      c += `BT /${i.b ? 'F2' : 'F1'} ${pdfNum(i.fs)} Tf ${pdfNum(i.x)} ${pdfNum(BW_H - base)} Td (${pdfStr(t)}) Tj ET\n`;
    });
  }
  const a = ath(l.aid), title = `Urlaubsantrag ${full(a)} ${rangeShort(l.from, l.to)}`;
  const utf16 = '<FEFF' + [...title].map(ch => ch.charCodeAt(0).toString(16).padStart(4, '0')).join('') + '>';
  const font = n => `<< /Type /Font /Subtype /Type1 /BaseFont /${n} /Encoding /WinAnsiEncoding >>`;
  const cBytes = Uint8Array.from(pdfBytesRaw(c));
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${BW_W} ${BW_H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> /XObject << /Im0 6 0 R >> >> /Contents 7 0 R >>`,
    font('Helvetica'), font('Helvetica-Bold'),
    [`<< /Type /XObject /Subtype /Image /Width ${ji.w} /Height ${ji.h} /ColorSpace /${ji.n === 1 ? 'DeviceGray' : ji.n === 4 ? 'DeviceCMYK' : 'DeviceRGB'} /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.length} >>`, img],
    [`<< /Length ${cBytes.length} >>`, cBytes],
    `<< /Title ${utf16} /Producer (Trainingsplan-App) >>`,
  ];
  const parts = [], offs = []; let pos = 0;
  const put = x => { const b = typeof x === 'string' ? Uint8Array.from(pdfBytesRaw(x)) : x; parts.push(b); pos += b.length };
  put('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  objs.forEach((o, k) => {
    offs.push(pos);
    if (Array.isArray(o)) { put(`${k + 1} 0 obj\n${o[0]}\nstream\n`); put(o[1]); put('\nendstream\nendobj\n') }
    else put(`${k + 1} 0 obj\n${o}\nendobj\n`);
  });
  const x = pos;
  put(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map(o => String(o).padStart(10, '0') + ' 00000 n \n').join(''));
  put(`trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${objs.length} 0 R >>\nstartxref\n${x}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}
function pdfBytesRaw(s) { const o = new Array(s.length); for (let i = 0; i < s.length; i++) o[i] = s.charCodeAt(i) & 255; return o }

function leaveFile(l) {
  const a = ath(l.aid);
  const name = `Urlaubsantrag ${rangeShort(l.from, l.to)} ${a.name || ''} ${a.vorname || ''}`.replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim();
  return new File([leavePdfBlob(l)], name + '.pdf', { type: 'application/pdf' });
}
function leaveMailText(l) {
  const a = ath(l.aid), me = V.role !== 'trainer';
  const subject = `Urlaubsantrag ${full(a)}, ${LTYPES[l.type].t}, ${rangeShort(l.from, l.to)}`;
  const body = me ? `Hallo,\n\nim Anhang finden Sie meinen Urlaubsantrag.\n\nEs ist mit dem Bundestrainer abgeklärt.\n\nLiebe Grüße\n${full(a)}`
    : `Hallo,\n\nim Anhang finden Sie den Urlaubsantrag von ${full(a)}.\n\nEr ist mit mir als Bundestrainer abgeklärt.\n\nLiebe Grüße`;
  const to = (S.urlaubMail || '').trim(), cc = (S.urlaubCc || '').trim();
  return { to, cc, all: [to, cc].filter(Boolean).join(', '), subject, body: body.trim() };
}
const leaveCanShare = f => !!(navigator.canShare && navigator.share && navigator.canShare({ files: [f] }));
function leaveDownload(f) {
  const u = URL.createObjectURL(f), a = document.createElement('a');
  a.href = u; a.download = f.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 60000);
}
const leaveShareErr = e => { if (e && e.name !== 'AbortError') { console.error(e); alert('Das hat nicht geklappt: ' + (e.message || e)) } };

// „PDF speichern“: am iPhone/Android über das Teilen-Menü („In Dateien sichern“), am PC als Download
function leaveSave(l) {
  try {
    const f = leaveFile(l);
    if (PUSH.ios || /Android/.test(navigator.userAgent)) {
      if (leaveCanShare(f)) return navigator.share({ files: [f], title: f.name }).catch(leaveShareErr);
    }
    leaveDownload(f);
  } catch (e) { leaveShareErr(e) }
}
// „Per E-Mail senden“: PDF direkt als Anhang (Teilen → Mail); geht das nicht, Download + Mail-Programm öffnen
function leaveMail(l) {
  try {
    const f = leaveFile(l), m = leaveMailText(l);
    if (m.all) copyText(m.all); // Teilen-Menü kann weder Empfänger noch CC setzen → beide Adressen liegen zum Einsetzen bereit
    if (leaveCanShare(f)) return navigator.share({ files: [f], title: m.subject, text: m.body }).catch(leaveShareErr);
    leaveDownload(f);
    setTimeout(() => {
      alert(`Die PDF „${f.name}“ ist jetzt in deinen Downloads.\n\nGleich öffnet sich dein Mail-Programm mit Betreff und Text. ${m.to ? `Empfänger${m.cc ? ' und Kopie (CC) sind' : ' ist'} schon eingetragen. ` : 'Bitte trag die Empfänger-Adresse ein und '}${m.to ? 'Bitte häng' : 'häng'} die PDF an (Büroklammer).`);
      location.href = `mailto:${encodeURIComponent(m.to).replace(/%40/g, '@')}?${m.cc ? `cc=${encodeURIComponent(m.cc).replace(/%40/g, '@')}&` : ''}subject=${encodeURIComponent(m.subject)}&body=${encodeURIComponent(m.body)}`;
    }, 400);
  } catch (e) { leaveShareErr(e) }
}

// Text in die Zwischenablage, synchron (damit das Teilen-Menü danach noch aufgehen darf)
function copyText(t) {
  const ta = document.createElement('textarea');
  ta.value = t; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
  document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, t.length);
  let ok = false; try { ok = document.execCommand('copy') } catch { }
  ta.remove();
  if (!ok && navigator.clipboard) navigator.clipboard.writeText(t).catch(() => { });
}
