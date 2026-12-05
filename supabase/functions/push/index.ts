// Trainingsplan-App · Versand von Mitteilungen (Supabase Edge Function „push“)
// Die App meldet hier, was passiert ist (z. B. „Plan verschickt“). Die Funktion prüft in der
// Datenbank, ob das stimmt und wer es erfahren soll, und schickt dann die Mitteilung.
// Die Schlüssel zum Versenden erzeugt sie beim ersten Aufruf selbst (Tabelle push_keys).
import { createClient } from 'npm:@supabase/supabase-js@2';

// ---- webpush start (RFC 8291 Verschlüsselung + RFC 8292 VAPID, nur WebCrypto)
const enc = new TextEncoder();
const b64u = {
  enc: (b) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0)),
};
const concat = (...a) => { const r = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let o = 0; for (const x of a) { r.set(x, o); o += x.length } return r };
async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}
async function encryptPayload(payload, uaPublic, authSecret, test) {
  const as = test?.asKeys || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', as.publicKey));
  const ua = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: ua }, as.privateKey, 256));
  const ikm = await hmac(await hmac(authSecret, ecdh), concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])));
  const salt = test?.salt || crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(payload, new Uint8Array([2]))));
  const head = new Uint8Array(21 + asPublic.length);
  head.set(salt, 0); new DataView(head.buffer).setUint32(16, 4096); head[20] = asPublic.length; head.set(asPublic, 21);
  return concat(head, ct);
}
async function newVapidKeys() {
  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  return {
    public_key: b64u.enc(new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey))),
    private_jwk: await crypto.subtle.exportKey('jwk', kp.privateKey),
  };
}
async function vapidHeader(endpoint, keys, sub) {
  const part = (o) => b64u.enc(enc.encode(JSON.stringify(o)));
  const unsigned = part({ typ: 'JWT', alg: 'ES256' }) + '.' +
    part({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub });
  const { key_ops: _o, ext: _e, ...jwk } = keys.private_jwk;
  const k = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, k, enc.encode(unsigned)));
  return `vapid t=${unsigned}.${b64u.enc(sig)}, k=${keys.public_key}`;
}
async function sendPush(sub, data, keys, contact) {
  const body = await encryptPayload(enc.encode(JSON.stringify(data)), b64u.dec(sub.p256dh), b64u.dec(sub.auth));
  const r = await fetch(sub.endpoint, {
    method: 'POST', body,
    headers: { Authorization: await vapidHeader(sub.endpoint, keys, contact), 'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream', TTL: '86400', Urgency: 'high' },
  });
  return r.status;
}
// ---- webpush end

const db = createClient(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
const must = async (q) => { const { data, error } = await q; if (error) throw error; return data };

const MON = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const mon = (m) => { const [y, mm] = m.split('-'); return `${MON[+mm - 1]} ${y}` };
const dm = (d) => d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.` : '';
const range = (a, b) => !b || a === b ? dm(a) : `${dm(a)}–${dm(b)}`;
const full = (m) => `${m.vorname || ''} ${m.name || ''}`.trim();
const cut = (s, n = 140) => (s || '').length > n ? s.slice(0, n - 1) + '…' : (s || '');

async function keys() {
  const row = await must(db.from('push_keys').select('*').eq('id', 1).maybeSingle());
  if (row) return row;
  const k = { id: 1, ...(await newVapidKeys()) };
  const { error } = await db.from('push_keys').insert(k);
  return error ? await must(db.from('push_keys').select('*').eq('id', 1).single()) : k;
}
const trainers = async () => (await must(db.from('members').select('id').eq('role', 'trainer').eq('active', true))).map((r) => r.id);
const one = (t, id) => must(db.from(t).select('*').eq('id', id).maybeSingle());
const byRole = async (roles) => (await must(db.from('members').select('id').in('role', roles).eq('active', true))).map((r) => r.id);
const UUID = /^[0-9a-f-]{36}$/, okDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')), okT = (t) => /^\d\d:\d\d$/.test(String(t || ''));
const dd = (d) => `${['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'][new Date(d + 'T12:00:00Z').getUTCDay()]} ${dm(d)}`;

// Physio-Termine: Physio oder Bundestrainer tragen ein / bestätigen / sagen ab, Sportler (auch Greco) buchen / sagen ab
async function physioMessage(ev, me) {
  const P = ['physio', 'trainer'].includes(me.role), A = ['athlete', 'greco'].includes(me.role);
  if (ev.type === 'physio_new' && P && okDay(ev.day) && okT(ev.from) && okT(ev.to))
    return { key: `physio_new:${ev.day}:${ev.from}`, to: await byRole(['athlete', 'greco']), msg: { title: 'Neue Physio-Termine',
      body: `${dd(ev.day)}, ${ev.from}–${ev.to} Uhr. Jetzt in der App buchen.` } };
  if ((ev.type === 'physio_ok' || ev.type === 'physio_no') && P && okDay(ev.day) && okT(ev.from) && UUID.test(String(ev.member || '')))
    return { key: `${ev.type}:${ev.member}:${ev.day}:${ev.from}`, to: [ev.member], msg: { title: 'Dein Physio-Termin',
      body: ev.type === 'physio_ok' ? `${dd(ev.day)}, ${ev.from} Uhr ist bestätigt ✓` : `${dd(ev.day)}, ${ev.from} Uhr wurde abgesagt.` } };
  if (ev.type === 'physio_book' && A && UUID.test(String(ev.id || ''))) {
    const s = await one('physio_slots', ev.id);
    if (!s || s.member_id !== me.id || s.status !== 'angefragt') return null;
    return { key: `physio_book:${s.id}:${me.id}`, to: await byRole(['physio']), msg: { title: 'Neue Physio-Anfrage', body: `${full(me)}: ${dd(s.day)}, ${s.t_from} Uhr` } };
  }
  if (ev.type === 'physio_cancel' && A && okDay(ev.day) && okT(ev.from))
    return { key: `physio_cancel:${me.id}:${ev.day}:${ev.from}`, to: await byRole(['physio']), msg: { title: 'Physio-Termin abgesagt', body: `${full(me)}: ${dd(ev.day)}, ${ev.from} Uhr` } };
  return null;
}

// Was ist passiert, stimmt das, und wer soll es erfahren?
async function message(ev, me) {
  if (String(ev.type || '').startsWith('physio')) return physioMessage(ev, me);
  const T = me.role === 'trainer', id = String(ev.id || '');
  if (!UUID.test(id)) return null;
  if (ev.type === 'plan' && T) {
    const p = await one('plans', id); if (!p) return null;
    const ch = !!(p.data && p.data.changed);
    if (p.status === 'pruefung') return { key: `plan:${id}:pruefung:${ch}`, to: [p.member_id], msg: { title: 'Dein Dienstplan',
      body: ch ? `Der Bundestrainer hat deinen Plan für ${mon(p.month)} angepasst. Bitte kurz reinschauen.` : `Dein Plan für ${mon(p.month)} ist da. Bitte kurz reinschauen.` } };
    if (p.status === 'bestaetigt') return { key: `plan:${id}:bestaetigt`, to: [p.member_id], msg: { title: 'Dein Dienstplan',
      body: `Dein Plan für ${mon(p.month)} ist bestätigt ✓` } };
    return null;
  }
  if (ev.type === 'status' && !T) {
    const p = await one('plans', id); if (!p || p.member_id !== me.id) return null;
    if (!['passt', 'aenderung'].includes(p.status)) return null;
    return { key: `status:${id}:${p.status}`, to: await trainers(), msg: { title: full(me),
      body: p.status === 'passt' ? `Plan ${mon(p.month)} passt ✓` : `Wünscht Änderungen am Plan ${mon(p.month)}` } };
  }
  if (ev.type === 'comment') {
    const c = await one('comments', id); if (!c) return null;
    const p = await one('plans', c.plan_id); if (!p) return null;
    if (!T && c.author_id === me.id && p.member_id === me.id)
      return { key: `comment:${id}`, to: await trainers(), msg: { title: `Kommentar von ${full(me)}`, body: `${dm(c.day)} ${cut(c.text)}`.trim() } };
    if (T && c.author_id === me.id)
      return { key: `comment:${id}`, to: [p.member_id], msg: { title: 'Kommentar vom Bundestrainer', body: `${dm(c.day)} ${cut(c.text)}`.trim() } };
    const st = c.data && c.data.state;
    if (T && ['umgesetzt', 'abgelehnt'].includes(st))
      return { key: `comment:${id}:${st}`, to: [p.member_id], msg: { title: 'Dein Wunsch',
        body: `${dm(c.day)} wurde ${st}.${c.data.reply ? ' ' + cut(c.data.reply, 100) : ''}` } };
    return null;
  }
  if (ev.type === 'leave') {
    const l = await one('leaves', id); if (!l) return null;
    const r = range(l.from_date, l.to_date);
    if (!T && l.member_id === me.id && l.status === 'beantragt')
      return { key: `leave:${id}:beantragt`, to: await trainers(), msg: { title: 'Neuer Urlaubsantrag', body: `${full(me)}: ${r}` } };
    const txt = { genehmigt: 'genehmigt ✓', abgelehnt: 'abgelehnt', weitergeleitet: 'an die Bundeswehr weitergeleitet' }[l.status];
    if (T && txt) return { key: `leave:${id}:${l.status}`, to: [l.member_id], msg: { title: 'Dein Urlaubsantrag', body: `${r} wurde ${txt}` } };
    return null;
  }
  if (ev.type === 'rooms' && T) {
    const r = await one('rooms', id); if (!r) return null;
    const to = (await must(db.from('members').select('id,role,room_member').eq('active', true)))
      .filter((m) => m.role !== 'trainer' && (m.room_member || m.role === 'guest')).map((m) => m.id);
    return { key: `rooms:${id}`, to, msg: { title: 'Neue Zimmereinteilung', body: range(r.week_start, r.to_date) } };
  }
  return null;
}

// Dieselbe Mitteilung höchstens einmal in 10 Minuten
async function fresh(key) {
  const row = await must(db.from('push_log').select('at').eq('key', key).maybeSingle());
  if (row && Date.now() - new Date(row.at).getTime() < 10 * 60 * 1000) return false;
  await must(db.from('push_log').upsert({ key, at: new Date().toISOString() }));
  return true;
}

async function deliver(to, msg, k, contact) {
  const ids = [...new Set(to)]; if (!ids.length) return 0;
  const subs = await must(db.from('push_subs').select('*').in('member_id', ids));
  const res = await Promise.all(subs.map(async (s) => {
    try {
      const st = await sendPush(s, { url: '/', ...msg }, k, contact);
      if (st === 404 || st === 410) await db.from('push_subs').delete().eq('id', s.id);
      if (st >= 300) console.log('push', st, new URL(s.endpoint).host);
      return st < 300 ? 1 : 0;
    } catch (e) { console.error(e); return 0 }
  }));
  return res.reduce((a, b) => a + b, 0);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  try {
    const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const { data: { user } } = await db.auth.getUser(token);
    if (!user) return json({ error: 'nicht angemeldet' }, 401);
    const me = await must(db.from('members').select('id,role,vorname,name').eq('user_id', user.id).eq('active', true).maybeSingle());
    if (!me) return json({ error: 'kein Mitglied' }, 403);
    const body = await req.json().catch(() => ({}));
    const k = await keys();
    if (body.type === 'key') return json({ key: k.public_key });
    const origin = req.headers.get('origin') || '';
    const contact = origin.startsWith('https://') ? origin : 'https://dienstplan-app-ashen.vercel.app';
    if (body.type === 'test')
      return json({ sent: await deliver([me.id], { title: 'Trainingsplan', body: 'Mitteilungen sind eingeschaltet ✓', tag: 'test' }, k, contact) });
    let sent = 0;
    for (const ev of (Array.isArray(body.events) ? body.events : []).slice(0, 50)) {
      const m = await message(ev, me);
      if (m && await fresh(m.key)) sent += await deliver(m.to.filter((x) => x !== me.id), m.msg, k, contact);
    }
    return json({ sent });
  } catch (e) {
    console.error(e);
    return json({ error: String((e && e.message) || e) }, 500);
  }
});
