// Trainingsplan-App · Mitteilungen aufs Handy (Glocke oben, Hinweis-Leiste, Versand nach dem Speichern)

const PUSH = {
  ok: 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window && isSecureContext,
  ios: /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  app: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
  state: 'unknown',   // aus | an | blockiert | homescreen | geht-nicht
  reg: null,
};
if ('serviceWorker' in navigator) PUSH.regP = navigator.serviceWorker.register('sw.js').then(r => PUSH.reg = r).catch(e => console.warn('sw', e));

const u8 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));

async function pushSub() {
  if (!PUSH.ok) return null;
  const reg = PUSH.reg || await PUSH.regP;
  return reg ? await reg.pushManager.getSubscription() : null;
}

async function pushCheck() {
  if (!PUSH.ok) PUSH.state = PUSH.ios && !PUSH.app ? 'homescreen' : 'geht-nicht';
  else if (Notification.permission === 'denied') PUSH.state = 'blockiert';
  else {
    const sub = Notification.permission === 'granted' ? await pushSub() : null;
    PUSH.state = sub ? 'an' : 'aus';
    if (sub && ME) await pushSave(sub).catch(e => console.warn('push save', e));
  }
  pushBell();
  return PUSH.state;
}

async function pushSave(sub) {
  const j = sub.toJSON();
  await ok(SB.from('push_subs').upsert({ member_id: ME.id, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth,
    ua: navigator.userAgent.slice(0, 200) }, { onConflict: 'endpoint' }));
}

async function pushOn() {
  if (PUSH.state === 'homescreen') return alert('Mitteilungen gehen auf dem iPhone nur, wenn die App auf dem Home-Bildschirm liegt.\n\nIn Safari unten auf „Teilen“ → „Zum Home-Bildschirm“. Dann die App dort öffnen, anmelden und die Glocke antippen.');
  if (PUSH.state === 'geht-nicht') return alert('Dieser Browser kann leider keine Mitteilungen empfangen.');
  if (PUSH.state === 'blockiert') return alert('Mitteilungen sind für diese App blockiert.\n\n' + (PUSH.ios
    ? 'iPhone: Einstellungen → Mitteilungen → Trainingsplan → „Mitteilungen erlauben“ einschalten.'
    : 'In den Browser-Einstellungen bei dieser Seite „Benachrichtigungen“ auf „Zulassen“ stellen.'));
  try {
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return pushCheck();
    const reg = PUSH.reg || await PUSH.regP;
    const { data, error } = await SB.functions.invoke('push', { body: { type: 'key' } });
    if (error || !data || !data.key) throw error || new Error('kein Schlüssel');
    const sub = await reg.pushManager.getSubscription() ||
      await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: u8(data.key) });
    await pushSave(sub);
    localStorage.setItem('tp-push-hint', 'x');
    await pushCheck(); render();
    SB.functions.invoke('push', { body: { type: 'test' } }).catch(() => {});
  } catch (e) {
    console.error(e);
    alert('Mitteilungen konnten nicht eingeschaltet werden: ' + friendly(e));
    pushCheck();
  }
}

async function pushOff(silent) {
  try {
    const sub = await pushSub();
    if (sub) {
      if (ME) await SB.from('push_subs').delete().eq('endpoint', sub.endpoint);
      await sub.unsubscribe();
    }
  } catch (e) { console.warn(e) }
  if (!silent) { await pushCheck(); render() }
}

function pushBell() {
  const b = document.getElementById('bell'); if (!b) return;
  const on = PUSH.state === 'an';
  b.textContent = on ? '🔔' : '🔕';
  b.title = on ? 'Mitteilungen sind an' : 'Mitteilungen einschalten';
  b.setAttribute('aria-label', b.title);
  b.classList.toggle('on', on);
}
document.getElementById('bell').onclick = () => {
  if (PUSH.state === 'an') { if (confirm('Mitteilungen auf diesem Gerät ausschalten?')) pushOff() }
  else pushOn();
};

// Hinweis-Leiste unter der Navigation, bis man einschaltet oder „Nicht jetzt“ sagt
function pushHint() {
  if (!ME || ME.role === 'viewer' || !['aus', 'homescreen'].includes(PUSH.state) || localStorage.getItem('tp-push-hint')) return;
  const app = document.getElementById('app'); if (!app || app.querySelector('.pushhint')) return;
  const T = ME.role === 'trainer';
  const what = T ? 'wenn ein Sportler kommentiert, „passt“ sagt oder Urlaub beantragt'
    : ME.role === 'guest' ? 'wenn eine neue Zimmereinteilung da ist'
    : ME.role === 'physio' ? 'wenn ein Sportler einen Termin bucht oder absagt'
    : ME.role === 'greco' ? 'wenn neue Physio-Termine frei sind oder dein Termin bestätigt wurde'
    : 'wenn dein Plan da ist, dein Urlaub entschieden wurde oder neue Physio-Termine frei sind';
  const home = PUSH.state === 'homescreen';
  const div = document.createElement('div');
  div.className = 'banner k-training pushhint';
  div.innerHTML = `<b>🔔 Mitteilungen aufs Handy?</b> Dann erfährst du sofort, ${what}.` +
    (home ? '<div style="margin-top:6px;font-size:13px">Auf dem iPhone geht das nur, wenn die App auf dem Home-Bildschirm liegt: in Safari unten auf „Teilen“ → „Zum Home-Bildschirm“.</div>' : '') +
    `<div class="row" style="margin-top:10px">${home ? '' : '<button class="primary" data-pon>Einschalten</button>'}<button data-poff>${home ? 'Verstanden' : 'Nicht jetzt'}</button></div>`;
  const nav = app.querySelector('.nav');
  nav ? nav.after(div) : app.prepend(div);
  const on = div.querySelector('[data-pon]'); if (on) on.onclick = pushOn;
  div.querySelector('[data-poff]').onclick = () => { localStorage.setItem('tp-push-hint', 'x'); div.remove() };
}

// Nach dem Speichern: was soll wer erfahren? (Die Funktion prüft alles noch einmal in der Datenbank.)
function pushEvents(prev, next) {
  const T = ME.role === 'trainer', ev = [];
  const ch = (a, b) => Object.keys(b).filter(id => !a[id] || a[id].j !== b[id].j);
  for (const k of ch(prev.p, next.p)) {
    const n = next.p[k].row, o = prev.p[k] && prev.p[k].row;
    if (o && o.status === n.status) continue;
    if (T && ['pruefung', 'bestaetigt'].includes(n.status)) ev.push({ type: 'plan', id: n.id });
    if (!T && ['passt', 'aenderung'].includes(n.status)) ev.push({ type: 'status', id: n.id });
  }
  for (const id of ch(prev.c, next.c)) {
    const n = next.c[id].row, o = prev.c[id] && prev.c[id].row;
    if (!o || (T && n.data.state !== o.data.state)) ev.push({ type: 'comment', id });
  }
  for (const id of ch(prev.l, next.l)) {
    const n = next.l[id].row, o = prev.l[id] && prev.l[id].row;
    if (!o ? !T : (T && n.status !== o.status)) ev.push({ type: 'leave', id });
  }
  if (T) for (const id of Object.keys(next.f)) if (!prev.f[id]) ev.push({ type: 'rooms', id });
  if (['physio', 'trainer'].includes(ME.role) && typeof physioEvents === 'function') ev.push(...physioEvents(prev, next));
  return ev;
}
function pushNotify(prev, next) {
  const events = pushEvents(prev, next);
  if (events.length) SB.functions.invoke('push', { body: { events } }).catch(e => console.warn('push', e));
}
