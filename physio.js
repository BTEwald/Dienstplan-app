// Trainingsplan-App · Physio-Termine
// Physio trägt freie Zeit ein (Tag, von–bis, Dauer) → feste Termine. Sportler (auch Greco) buchen, Physio bestätigt.
// Der Bundestrainer darf alles, was der Physio darf; der Greco-Trainer sieht nur zu. Rechte prüft die Datenbank (physio_slots, physio_book).

const PH_ROLES = ['trainer', 'viewer', 'athlete', 'physio', 'greco'];
const phT2m = t => +t.slice(0, 2) * 60 + +t.slice(3, 5), phM2t = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const phFrom = r => ({ id: r.id, day: r.day, from: r.t_from, to: r.t_to, place: r.place || '', aid: r.member_id || null, status: r.status });
const phRow = x => ({ id: x.id, day: x.day, t_from: x.from, t_to: x.to, place: x.place || null, member_id: x.aid || null, status: x.status });
const phBooker = () => ME && ['athlete', 'greco'].includes(ME.role);
const phAdmin = () => ME && ['physio', 'trainer'].includes(ME.role);   // Termine anlegen, bestätigen, absagen
const phDayLabel = d => `${['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'][dow(d)]}, ${fmt(d)}`;
const phShort = d => `${DOW[dow(d)]} ${fmt(d)}`;
function phName(id) {
  const p = S.names && S.names[id];
  return p ? esc(`${p.vorname} ${p.name || ''}`.trim()) + (p.role === 'greco' ? ' <span class="gtag">Greco</span>' : '') : 'Unbekannt';
}
const phList = () => (S.physio || []).filter(x => x.day >= iso(new Date()));
const phOpen = () => phList().filter(x => x.status === 'angefragt');

async function loadPhysio() {
  if (!ME || !PH_ROLES.includes(ME.role)) return [];
  try { return (await ok(SB.from('physio_slots').select('*').gte('day', iso(new Date())).order('day').order('t_from'))).map(phFrom) }
  catch (e) { console.warn('physio', e); return [] }   // z. B. Tabelle noch nicht angelegt: Rest der App läuft weiter
}

// ---------- Anzeige ----------
function phSlot(x) {
  const mine = phBooker() && x.aid === ME.id, P = phAdmin();
  const cls = ['slot', x.aid ? '' : 'free', x.status === 'angefragt' ? 'req' : x.status === 'bestaetigt' ? 'ok' : '', mine ? 'mine' : ''].join(' ');
  let act = '';
  if (phBooker()) {
    if (!x.aid && !phList().some(y => y.aid === ME.id && y.day === x.day)) act = `<button class="primary" data-phbook="${x.id}">Buchen</button>`;
    if (mine) act = `<button data-phcancel="${x.id}">Absagen</button>`;
  }
  if (P) act = x.status === 'angefragt' ? `<div class="two"><button class="primary" data-phok="${x.id}" title="Bestätigen">✓</button><button data-phno="${x.id}" title="Absagen">✗</button></div>`
    : x.aid ? `<button data-phno="${x.id}">Absagen</button>` : `<button data-phdel="${x.id}">Entfernen</button>`;
  const pill = x.status === 'bestaetigt' ? '<span class="pill st-genehmigt">Bestätigt</span>' : x.status === 'angefragt' ? '<span class="pill st-beantragt">Wartet auf Physio</span>' : '';
  return `<div class="${cls}"><div class="t">${x.from}–${x.to}</div><div class="n">${x.aid ? phName(x.aid) + (mine ? ' (du)' : '') : 'frei'}</div>${x.aid ? pill : ''}${act}</div>`;
}
function phDays() {
  const list = phList(), days = [...new Set(list.map(x => x.day))].sort();
  if (!days.length) return `<div class="banner k-frei">Noch keine freien Physio-Termine eingetragen.</div>`;
  return `<div class="ph-days">${days.map(d => {
    const sl = list.filter(x => x.day === d).sort((a, b) => a.from < b.from ? -1 : 1), place = [...new Set(sl.map(x => x.place).filter(Boolean))].join(', ');
    return `<div class="card ph-day"><h3>${phDayLabel(d)} <span class="where">· ${sl[0].from}–${sl[sl.length - 1].to}${place ? ' · ' + esc(place) : ''}</span></h3><div class="slots">${sl.map(phSlot).join('')}</div></div>`;
  }).join('')}</div>`;
}
// Physio und Bundestrainer: Formular, offene Anfragen, alle Termine
function phAdminParts() {
  const req = phOpen(), f = V.phf || (V.phf = { day: '', from: '13:00', to: '16:00', dur: 30, place: '' });
  return `<div class="card newwin" style="margin-top:12px"><h3 style="margin:0 0 10px">Freie Zeit eintragen</h3>
    <div class="grid"><div><label>Tag</label><input type="date" id="nw_day" value="${f.day}" min="${iso(new Date())}"></div>
    <div><label>Dauer pro Termin</label><select id="nw_dur">${[20, 30, 45, 60].map(m => `<option value="${m}" ${m === +f.dur ? 'selected' : ''}>${m} Minuten</option>`).join('')}</select></div>
    <div><label>von</label><input type="time" id="nw_from" value="${f.from}" step="300"></div><div><label>bis</label><input type="time" id="nw_to" value="${f.to}" step="300"></div></div>
    <label>Ort / Hinweis (optional)</label><input id="nw_where" value="${esc(f.place)}" placeholder="z. B. Physio-Raum Sporthalle" style="width:100%">
    <div class="err" id="nw_err"></div>
    <div class="row" style="margin-top:10px"><button class="primary" id="nw_go">Termine anlegen</button><span class="mute" id="nw_prev" style="font-size:13px"></span></div></div>
  ${req.length ? `<h3 style="margin-top:18px">Anfragen <span class="pill st-beantragt">${req.length}</span></h3><div class="req-list">${req.map(x => `<div class="req-item"><b>${phName(x.aid)}</b><span>${phDayLabel(x.day)} · ${x.from}–${x.to}</span><span class="spacer"></span><button class="primary" data-phok="${x.id}">✓ Bestätigen</button><button data-phno="${x.id}">✗ Absagen</button></div>`).join('')}</div>` : ''}
  <h3 style="margin-top:18px">Alle Termine</h3>${phDays()}`;
}
function physioView() {
  return `<h2>Hallo ${esc(ME.vorname)} 👋</h2><div class="mute">Trag ein, wann du frei bist. Die App teilt die Zeit in Termine, die Sportler buchen, du bestätigst.</div>${phAdminParts()}`;
}
// Sportler und Greco-Sportler
function athletePhysio() {
  const mine = phList().filter(x => x.aid === ME.id);
  return `<h2>${ME.role === 'greco' ? `Hallo ${esc(ME.vorname)} 👋` : 'Physio'}</h2><div class="mute">Freien Termin antippen und buchen. Der Physio bestätigt, dann bekommst du eine Mitteilung. Pro Tag ein Termin.</div>
  ${mine.length ? `<div class="banner k-training"><b>Deine Termine:</b> ${mine.map(x => `${phDayLabel(x.day)} ${x.from} Uhr (${x.status === 'bestaetigt' ? 'bestätigt' : 'wartet auf Physio'})`).join(' · ')}</div>` : ''}
  ${phDays()}`;
}
// Bundestrainer und Greco-Trainer
function physioOverview() {
  if (phAdmin()) return trainerNav() + `<h2>Physio-Termine</h2>
  <div class="mute">Du kannst hier alles, was der Physio kann: freie Zeiten eintragen, Anfragen bestätigen oder absagen, Termine entfernen.</div>${phAdminParts()}`;
  const n = phOpen().length;
  return trainerNav() + `<h2>Physio-Termine<span class="ro">Nur ansehen</span></h2>
  <div class="mute">Alle Buchungen im Überblick${n ? ` · ${n} ${n > 1 ? 'Anfragen warten' : 'Anfrage wartet'} auf den Physio` : ''}.</div>${phDays()}`;
}
function physioScreen() { return ME.role === 'physio' ? physioView() : athletePhysio() }

// ---------- Aktionen ----------
const phById = id => (S.physio || []).find(x => x.id === id);
async function phReload() { S.physio = await loadPhysio(); render() }
function phNotify(events) { if (typeof SB !== 'undefined') SB.functions.invoke('push', { body: { events } }).catch(e => console.warn('push', e)) }
function phErr(e) {
  const m = (e && (e.message || e.error_description)) || String(e || '');
  return /schon vergeben|schon einen Physio|vorbei|nicht mehr da|Nur Sportler/.test(m) ? m : friendly(e);
}
function bindPhysio() {
  const all = (s, fn) => document.querySelectorAll(s).forEach(fn);
  // Sportler: buchen / absagen (sofort in der Datenbank, nicht über save())
  all('[data-phbook]', b => b.onclick = async () => {
    const x = phById(b.dataset.phbook); b.disabled = true; b.textContent = 'Wird gebucht …';
    try { await ok(SB.rpc('physio_book', { p_slot: x.id })); phNotify([{ type: 'physio_book', id: x.id }]) }
    catch (e) { console.error(e); alert(phErr(e)) }
    phReload();
  });
  all('[data-phcancel]', b => b.onclick = async () => {
    const x = phById(b.dataset.phcancel);
    if (!confirm(`Physio-Termin ${phShort(x.day)}, ${x.from} Uhr absagen?`)) return;
    b.disabled = true;
    try { await ok(SB.rpc('physio_cancel', { p_slot: x.id })); phNotify([{ type: 'physio_cancel', day: x.day, from: x.from }]) }
    catch (e) { console.error(e); alert(phErr(e)) }
    phReload();
  });
  if (!phAdmin()) return;
  // Physio und Bundestrainer: bestätigen, absagen, entfernen (gespeichert über save(); Mitteilungen über pushEvents)
  all('[data-phok]', b => b.onclick = () => { const x = phById(b.dataset.phok); x.status = 'bestaetigt'; save(); render() });
  all('[data-phno]', b => b.onclick = () => {
    const x = phById(b.dataset.phno);
    if (!confirm(`Termin von ${S.names[x.aid] ? S.names[x.aid].vorname : 'diesem Sportler'} (${phShort(x.day)}, ${x.from} Uhr) absagen? Er bekommt eine Mitteilung.`)) return;
    x.aid = null; x.status = 'frei'; save(); render();
  });
  all('[data-phdel]', b => b.onclick = () => { S.physio = S.physio.filter(x => x.id !== b.dataset.phdel); save(); render() });
  const q = id => document.getElementById(id), go = q('nw_go'); if (!go) return;
  const f = V.phf, read = () => { f.day = q('nw_day').value; f.from = q('nw_from').value; f.to = q('nw_to').value; f.dur = +q('nw_dur').value; f.place = q('nw_where').value.trim() };
  const count = () => f.from && f.to ? Math.max(0, Math.floor((phT2m(f.to) - phT2m(f.from)) / f.dur)) : 0;
  const prev = () => { read(); const n = count(); q('nw_prev').textContent = n ? `→ ${n} ${n === 1 ? 'Termin' : 'Termine'} à ${f.dur} Min (${f.from}${n > 1 ? ', ' + phM2t(phT2m(f.from) + f.dur) : ''}${n > 2 ? ' …' : ''})` : (f.from && f.to ? '„bis“ muss mindestens eine Termin-Länge nach „von“ liegen' : ''); return n };
  ['nw_day', 'nw_from', 'nw_to', 'nw_dur', 'nw_where'].forEach(i => q(i).oninput = prev); prev();
  go.onclick = () => {
    const n = prev(), err = m => q('nw_err').textContent = m || ''; err();
    if (!f.day) return err('Bitte den Tag auswählen.');
    if (f.day < iso(new Date())) return err('Der Tag liegt in der Vergangenheit.');
    if (!n) return err('Bitte von und bis prüfen.');
    if (n > 40) return err('Das wären mehr als 40 Termine. Bitte den Zeitraum kürzer wählen.');
    const a = phT2m(f.from), b = a + n * f.dur;
    const clash = phList().filter(x => x.day === f.day && phT2m(x.from) < b && phT2m(x.to) > a);
    if (clash.length) return err(`Überschneidet sich mit schon eingetragenen Terminen (${clash[0].from}–${clash[clash.length - 1].to}).`);
    for (let m = a; m + f.dur <= b; m += f.dur) S.physio.push({ id: uid(), day: f.day, from: phM2t(m), to: phM2t(m + f.dur), place: f.place, aid: null, status: 'frei' });
    f.day = ''; save(); render();
  };
}

// Für pushEvents (push.js): was haben Physio oder Bundestrainer geändert, wer soll es erfahren?
function physioEvents(prev, next) {
  const ev = [], P = prev.ph || {}, N = next.ph || {}, news = {};
  for (const id of Object.keys(N)) {
    const n = N[id].row, o = P[id] && P[id].row;
    if (!o) { const g = news[n.day] = news[n.day] || { from: n.t_from, to: n.t_to }; if (n.t_from < g.from) g.from = n.t_from; if (n.t_to > g.to) g.to = n.t_to; continue }
    if (o.member_id && o.status === 'angefragt' && n.status === 'bestaetigt' && n.member_id === o.member_id) ev.push({ type: 'physio_ok', member: n.member_id, day: n.day, from: n.t_from });
    if (o.member_id && !n.member_id) ev.push({ type: 'physio_no', member: o.member_id, day: o.day, from: o.t_from });
  }
  for (const id of Object.keys(P)) if (!N[id] && P[id].row.member_id) { const o = P[id].row; ev.push({ type: 'physio_no', member: o.member_id, day: o.day, from: o.t_from }) }
  for (const [day, g] of Object.entries(news)) ev.push({ type: 'physio_new', day, from: g.from, to: g.to });
  return ev;
}
