// Trainingsplan-App · Verbindung zu Supabase (Login, Laden, Speichern)
// Die Oberfläche arbeitet weiter mit dem Objekt S. Nach jeder Änderung ruft sie save() auf;
// hier wird verglichen, was sich geändert hat, und nur das an Supabase geschickt.
// Wer was sehen und ändern darf, entscheidet die Datenbank (Row Level Security), nicht dieser Code.

const SB = supabase.createClient(TP_CONFIG.url, TP_CONFIG.key, {
  auth: { flowType: 'pkce', persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
});
const uid = () => crypto.randomUUID();
const J = x => JSON.stringify(x);
let ME = null;          // eigenes Mitglied {id, role, vorname, name, email}
let SNAP = null;        // zuletzt gespeicherter Stand
let PID = {};           // "memberId|YYYY-MM" -> Plan-ID in der Datenbank
let syncTimer = null, syncing = false, again = false;

// ---------- Umwandeln: App-Objekte <-> Datenbank-Zeilen ----------
function fromMember(r) {
  return { ...(r.extra || {}), id: r.id, vorname: r.vorname, name: r.name || '', sport: r.sport || '',
    dg: r.dg || '', pk: r.pk || '', bwstatus: r.bwstatus || '', tel: r.tel || '', email: r.email || '',
    profileSaved: !!r.profile_saved, sort: r.sort || 0, ...(r.role === 'guest' ? { guest: true } : {}) };
}
function memberRow(p) {
  const { id, vorname, name, sport, dg, pk, bwstatus, tel, email, profileSaved, guest, sort, ...extra } = p;
  return { id, vorname: vorname || '', name: name || '', sport: sport || null, dg: dg || null, pk: pk || null,
    bwstatus: bwstatus || null, tel: tel || null, email: (email || '').trim().toLowerCase() || null,
    profile_saved: !!profileSaved, role: guest ? 'guest' : 'athlete', room_member: isRoomMember(id),
    sort: sort ?? 100, extra };
}
function planRow(k, p) {
  const [member_id, month] = k.split('|');
  const { comments, status, ...data } = p;
  return { id: PID[k], member_id, month, status: status || 'entwurf', data };
}
const planEmpty = p => (!p.status || p.status === 'entwurf') && !Object.keys(p.days || {}).length &&
  !Object.values(p.comments || {}).flat().length;
function commentRow(c, day, plan_id) {
  return { id: c.id, plan_id, day, author_id: c.by, text: c.text, resolved: c.state !== 'offen',
    data: { ts: c.ts, state: c.state, reply: c.reply || '' } };
}
const leaveRow = l => ({ id: l.id, member_id: l.aid, type: l.type, from_date: l.from, to_date: l.to || l.from,
  days: +l.days || null, status: l.status, data: l });
const fileRow = f => ({ id: f.id, week_start: f.from, to_date: f.to, title: f.title || '', file_path: f.path || `${f.id}.pdf` });
const SETTINGS = ['cats', 'templates', 'deadline', 'trainer', 'einheit', 'standort', 'urlaubMail', 'urlaubCc'];

// Aktueller Stand als vergleichbare Zeilen
function snapshot() {
  const s = { m: {}, p: {}, c: {}, l: {}, f: {}, s: {}, feed: [] };
  const add = (map, id, row) => map[id] = { row, j: J(row) };
  [...S.athletes, ...S.guests].forEach(p => { if (p.id) add(s.m, p.id, memberRow(p)) });
  Object.entries(S.plans).forEach(([k, p]) => {
    if (!PID[k] && planEmpty(p)) return;
    if (!PID[k]) PID[k] = uid();
    add(s.p, k, planRow(k, p));
    Object.entries(p.comments || {}).forEach(([d, list]) => list.forEach(c => {
      if (!c.id) c.id = uid();
      add(s.c, c.id, commentRow(c, d, PID[k]));
    }));
  });
  S.leaves.forEach(l => { if (!l.id) l.id = uid(); add(s.l, l.id, leaveRow(l)) });
  S.rooms.files.forEach(f => add(s.f, f.id, fileRow(f)));
  SETTINGS.forEach(k => add(s.s, k, S[k]));
  s.feed = S.feed.filter(f => !f.id);
  if (ME && ['physio', 'trainer'].includes(ME.role)) { s.ph = {}; (S.physio || []).forEach(x => add(s.ph, x.id, phRow(x))) }
  return s;
}

// ---------- Speichern ----------
function save() { if (ME && ME.role === 'viewer') return true; clearTimeout(syncTimer); syncTimer = setTimeout(sync, 250); setSync('wait'); return true }

async function sync() {
  syncTimer = null;
  if (!ME || !SNAP) return;
  if (syncing) { again = true; return }
  syncing = true; setSync('saving');
  try {
    const next = snapshot(), before = SNAP;
    await push(SNAP, next);
    SNAP = next; setSync('ok');
    if (typeof pushNotify === 'function') pushNotify(before, next);
  } catch (e) {
    console.error(e);
    setSync('err', e);
    try { await loadAll(); render() } catch (e2) { console.error(e2) }
  } finally {
    syncing = false;
    if (again) { again = false; sync() }
  }
}

const ok = async q => { const { data, error } = await q; if (error) throw error; return data };
const changed = (a, b) => Object.keys(b).filter(id => !a[id] || a[id].j !== b[id].j);
const removed = (a, b) => Object.keys(a).filter(id => !b[id]);

async function push(prev, next) {
  const T = ME.role === 'trainer';

  // Mitglieder (Profil, E-Mail, Zimmer)
  for (const id of changed(prev.m, next.m)) {
    const row = next.m[id].row;
    if (T) {
      if (prev.m[id]) { const { id: _, ...upd } = row; await ok(SB.from('members').update(upd).eq('id', id)) }
      else await ok(SB.from('members').insert(row));
    } else if (id === ME.id) {
      const { id: _, email, role, room_member, sort, ...upd } = row;
      await ok(SB.from('members').update(upd).eq('id', id));
    }
  }

  // Pläne
  for (const k of changed(prev.p, next.p)) {
    const row = next.p[k].row, old = prev.p[k] && prev.p[k].row;
    if (T) await ok(SB.from('plans').upsert(row, { onConflict: 'id' }));
    else if (old) {
      const st = row.status !== old.status ? row.status : null;
      const clear = J(row.data.changes || {}) === '{}' && J(old.data.changes || {}) !== '{}';
      if (st || clear || J(row.data) !== J(old.data))
        await ok(SB.rpc('athlete_plan_update', { p_member: row.member_id, p_month: row.month, p_status: st, p_clear: clear }));
    }
  }

  // Kommentare
  for (const id of changed(prev.c, next.c)) {
    const row = next.c[id].row;
    if (!prev.c[id]) await ok(SB.from('comments').insert(row));
    else if (T) await ok(SB.from('comments').update({ resolved: row.resolved, data: row.data, text: row.text }).eq('id', id));
  }

  // Urlaubsanträge
  for (const id of changed(prev.l, next.l)) {
    const row = next.l[id].row;
    if (!prev.l[id]) await ok(SB.from('leaves').insert(row));
    else if (T) await ok(SB.from('leaves').update(row).eq('id', id));
  }
  for (const id of removed(prev.l, next.l)) await ok(SB.from('leaves').delete().eq('id', id));

  // Zimmer-PDFs
  if (T) {
    for (const id of changed(prev.f, next.f)) {
      const f = S.rooms.files.find(x => x.id === id), row = next.f[id].row;
      if (!prev.f[id] && f && f.data) {
        const blob = await (await fetch(f.data)).blob();
        await ok(SB.storage.from('zimmer').upload(row.file_path, blob, { contentType: 'application/pdf', upsert: true }));
        await ok(SB.from('rooms').insert(row));
        f.path = row.file_path; delete f.data;
        const u = await ok(SB.storage.from('zimmer').createSignedUrl(f.path, 43200)); f.url = u.signedUrl;
      } else if (prev.f[id]) await ok(SB.from('rooms').update(row).eq('id', id));
    }
    for (const id of removed(prev.f, next.f)) {
      const path = prev.f[id].row.file_path;
      await ok(SB.from('rooms').delete().eq('id', id));
      await ok(SB.storage.from('zimmer').remove([path]));
    }
    // Einstellungen
    for (const k of changed(prev.s, next.s))
      await ok(SB.from('settings').upsert({ key: k, value: next.s[k].row ?? null }, { onConflict: 'key' }));
  }

  // Physio-Termine (Physio und Bundestrainer schreiben direkt; Sportler buchen über physio_book)
  if (['physio', 'trainer'].includes(ME.role) && next.ph) {
    for (const id of changed(prev.ph || {}, next.ph)) await ok(SB.from('physio_slots').upsert(next.ph[id].row, { onConflict: 'id' }));
    for (const id of removed(prev.ph || {}, next.ph)) await ok(SB.from('physio_slots').delete().eq('id', id));
  }

  // Letzte Aktivität
  for (const f of next.feed) {
    f.id = uid();
    await ok(SB.from('feed').insert({ id: f.id, member_id: ME.id, t: f.t, txt: f.txt }));
  }
}

// ---------- Laden ----------
async function loadAll() {
  const { data: { user } } = await SB.auth.getUser();
  if (!user) throw Object.assign(new Error('nicht angemeldet'), { code: 'NOAUTH' });
  const mem = await ok(SB.from('members').select('*').order('sort'));
  const me = mem.find(r => r.user_id === user.id);
  if (!me) throw Object.assign(new Error('kein Mitglied'), { code: 'NOMEMBER' });
  ME = { id: me.id, role: me.role, vorname: me.vorname, name: me.name, email: user.email };
  const T = me.role === 'trainer', SEE = T || me.role === 'viewer';

  const [team, plans, comments, leaves, rooms, settings, feed] = await Promise.all([
    ok(SB.rpc('team_names')),
    ok(SB.from('plans').select('*')),
    ok(SB.from('comments').select('*').order('created_at')),
    ok(SB.from('leaves').select('*').order('created_at', { ascending: false })),
    ok(SB.from('rooms').select('*').order('week_start')),
    ok(SB.from('settings').select('*')),
    SEE ? ok(SB.from('feed').select('*').order('created_at', { ascending: false }).limit(30)) : Promise.resolve([]),
  ]);

  const full = mem.filter(r => r.role === 'athlete' || r.role === 'guest').map(fromMember);
  const guests = team.filter(r => r.role === 'guest').map(r => full.find(x => x.id === r.id) ||
    { id: r.id, vorname: r.vorname, name: r.name, guest: true });

  const ns = {
    athletes: full.filter(x => !x.guest),
    guests,
    plans: {}, leaves: [], feed: feed.map(f => ({ id: f.id, t: f.t, txt: f.txt })),
    rooms: { members: team.filter(r => r.room_member).map(r => r.id), files: [] },
    names: Object.fromEntries(team.map(r => [r.id, r])),   // alle Namen + Rolle (für die Physio-Termine)
    physio: await loadPhysio(),
  };
  PID = {};
  plans.forEach(r => {
    const k = r.member_id + '|' + r.month;
    PID[k] = r.id;
    ns.plans[k] = { days: {}, log: [], ...r.data, status: r.status, comments: {} };
  });
  const byPid = Object.fromEntries(Object.entries(PID).map(([k, id]) => [id, k]));
  comments.forEach(r => {
    const p = ns.plans[byPid[r.plan_id]]; if (!p) return;
    (p.comments[r.day] = p.comments[r.day] || []).push({ id: r.id, by: r.author_id, text: r.text,
      ts: r.data.ts || '', state: r.data.state || (r.resolved ? 'umgesetzt' : 'offen'), reply: r.data.reply || '' });
  });
  ns.leaves = leaves.map(r => ({ ...r.data, id: r.id, aid: r.member_id, status: r.status }));
  ns.rooms.files = rooms.map(r => ({ id: r.id, from: r.week_start, to: r.to_date || r.week_start, title: r.title || '',
    path: r.file_path, added: new Date(r.uploaded_at).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) }));
  if (ns.rooms.files.length) {
    const urls = await ok(SB.storage.from('zimmer').createSignedUrls(ns.rooms.files.map(f => f.path), 43200));
    ns.rooms.files.forEach((f, i) => f.url = urls[i] && urls[i].signedUrl);
  }
  settings.forEach(r => ns[r.key] = r.value);
  if (!ns.trainer) ns.trainer = { name: '', tel: '' };
  if (T && !ns.trainer.name) ns.trainer.name = `${me.vorname} ${me.name}`.trim();
  if (Array.isArray(ns.templates) && !ns.templates.length) ns.templates = null;

  S = ns; ensure();
  SNAP = snapshot();
}

// ---------- Anzeige: Speicherstand, Anmelden ----------
function setSync(st, e) {
  const el = document.getElementById('sync'); if (!el) return;
  el.className = 'sync ' + st;
  el.textContent = st === 'saving' || st === 'wait' ? 'Speichert …' : st === 'ok' ? '✓ Gespeichert' :
    '⚠ Nicht gespeichert: ' + friendly(e) + ' – Seite neu geladen.';
  clearTimeout(setSync.t);
  if (st === 'ok') setSync.t = setTimeout(() => el.className = 'sync', 1800);
  if (st === 'err') setSync.t = setTimeout(() => el.className = 'sync', 9000);
}
function friendly(e) {
  const m = (e && (e.message || e.error_description)) || String(e || '');
  if (/rate limit|429|seconds/i.test(m)) return 'Zu viele Versuche. Bitte ein paar Minuten warten.';
  if (/error sending.*email/i.test(m)) return 'Die Mail konnte gerade nicht verschickt werden. Bitte in ein paar Minuten nochmal versuchen; klappt es dann immer noch nicht, dem Bundestrainer Bescheid geben.';
  if (/Database error|nicht für die Trainingsplan-App freigeschaltet|signups not allowed/i.test(m))
    return 'Diese E-Mail ist nicht freigeschaltet. Bitte beim Bundestrainer melden.';
  if (/duplicate key.*email|members_email/i.test(m)) return 'Diese E-Mail ist schon bei einer anderen Person eingetragen.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Keine Internetverbindung.';
  if (/expired|invalid.*token|otp/i.test(m)) return 'Der Code ist falsch oder abgelaufen.';
  return m;
}

function loginView(msg) {
  document.body.classList.add('out');
  const app = document.getElementById('app');
  app.innerHTML = `<div class="card login">
    <h2>Anmelden</h2>
    <p class="mute">Gib deine E-Mail-Adresse ein. Du bekommst eine Mail mit einem Anmelde-Link. Ein Passwort brauchst du nicht.</p>
    ${msg ? `<div class="banner k-wettkampf">${esc(msg)}</div>` : ''}
    <label class="f" for="lg_mail">E-Mail</label>
    <input type="email" id="lg_mail" autocomplete="email" inputmode="email" placeholder="name@beispiel.de" style="width:100%">
    <div class="row" style="margin-top:12px"><button class="primary big" id="lg_send">Anmelde-Link schicken</button></div>
    <div id="lg_two" hidden>
      <div class="banner k-training" style="margin-top:14px">Die Mail ist unterwegs an <b id="lg_to"></b>. Öffne sie und tippe auf den Link. Schau auch im Spam-Ordner nach.</div>
      <label class="f" for="lg_code">Steht in der Mail ein Zahlen-Code? Dann hier eingeben:</label>
      <div class="row" style="flex-wrap:nowrap"><input id="lg_code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" style="flex:1;min-width:0"><button id="lg_ok" style="flex:none">Anmelden</button></div>
    </div>
    <div class="err" id="lg_err"></div></div>`;
  const err = m => document.getElementById('lg_err').textContent = m || '';
  const mail = document.getElementById('lg_mail');
  mail.value = localStorage.getItem('tp-mail') || '';
  document.getElementById('lg_send').onclick = async () => {
    const email = mail.value.trim().toLowerCase(); err();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return err('Bitte eine gültige E-Mail-Adresse eingeben.');
    const b = document.getElementById('lg_send'); b.disabled = true; b.textContent = 'Wird geschickt …';
    const { error } = await SB.auth.signInWithOtp({ email, options: { emailRedirectTo: location.origin + location.pathname } });
    b.disabled = false; b.textContent = 'Nochmal schicken';
    if (error) return err(friendly(error));
    localStorage.setItem('tp-mail', email);
    document.getElementById('lg_to').textContent = email;
    document.getElementById('lg_two').hidden = false;
  };
  mail.onkeydown = e => { if (e.key === 'Enter') document.getElementById('lg_send').click() };
  document.getElementById('lg_ok').onclick = async () => {
    const token = document.getElementById('lg_code').value.replace(/\s/g, ''); err();
    if (!token) return err('Bitte den Code aus der Mail eingeben.');
    const { error } = await SB.auth.verifyOtp({ email: mail.value.trim().toLowerCase(), token, type: 'email' });
    if (error) return err(friendly(error));
  };
}

function setRole() {
  if (ME.role === 'trainer' || ME.role === 'viewer') { if (V.role !== 'trainer') Object.assign(V, { role: 'trainer', screen: 'overview', aid: null }) }
  else if (ME.role === 'physio' || ME.role === 'greco') Object.assign(V, { role: ME.role, aid: ME.id, screen: 'physio' });
  else if (ME.role === 'guest') Object.assign(V, { role: 'guest', aid: ME.id, screen: 'athlete' });
  else Object.assign(V, { role: 'athlete', aid: ME.id, screen: V.screen === 'lview' ? 'lview' : 'athlete' });
}

let booting = false;
async function boot() {
  if (booting) return; booting = true;
  try {
    const { data: { session } } = await SB.auth.getSession();
    if (location.search.includes('code=')) history.replaceState(null, '', location.pathname);
    if (!session) { loginView(); return }
    document.getElementById('app').innerHTML = '<p class="mute" style="padding:30px 0">Lädt …</p>';
    await loadAll();
    document.body.classList.remove('out');
    setRole(); render();
    if (typeof pushCheck === 'function') pushCheck().then(() => pushHint());
  } catch (e) {
    console.error(e);
    if (e.code === 'NOMEMBER') { await SB.auth.signOut(); loginView('Diese E-Mail ist nicht (mehr) für die App freigeschaltet. Bitte beim Bundestrainer melden.') }
    else if (e.code === 'NOAUTH') loginView();
    else { document.body.classList.add('out');
      document.getElementById('app').innerHTML = `<div class="card login"><h2>Das hat nicht geklappt</h2><p class="mute">${esc(friendly(e))}</p><button class="primary" onclick="location.reload()">Nochmal versuchen</button></div>` }
  } finally { booting = false }
}

async function refresh() {
  if (!ME || syncing || syncTimer || document.querySelector('input:focus,textarea:focus')) return;
  try { await loadAll(); setRole(); render() } catch (e) { console.error(e) }
}

SB.auth.onAuthStateChange((ev) => {
  if (ev === 'SIGNED_IN' && !ME) setTimeout(boot, 0);
  if (ev === 'SIGNED_OUT') { ME = null; SNAP = null; loginView() }
});
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh() });
addEventListener('beforeunload', e => { if (syncing || syncTimer) { e.preventDefault(); e.returnValue = '' } });
document.getElementById('logout').onclick = async () => {
  if (!confirm('Abmelden?')) return;
  if (typeof pushOff === 'function') await pushOff(true);
  await SB.auth.signOut();
};

boot();
