// Notificaciones de BLACK LIST. Lo ejecuta .github/workflows/daily-push.yml
//   morning  → 10:00 Madrid: aviso de preguntas (solo a quien aún no ha votado; abren a las 8:00)
//   reminder → 19:30 Madrid: recordatorio (solo a quien le falte alguna pregunta)
//   chat     → cada 3 h (9-21 h): resumen de mensajes sin leer, destacando menciones
//   results  → cada 15 min entre 8:00 y 20:40: si en un grupo ya han votado todos
//              (o son las 20:00 o más tarde), avisa una sola vez de que están los resultados
// GitHub programa en UTC: cada aviso se lanza en la hora UTC de invierno y en la de verano,
// y el script decide con la hora real de Madrid. Lanzado a mano (FORCE=1) envía sin mirar la hora.
import admin from 'firebase-admin';
import webpush from 'web-push';

const need = ['FIREBASE_SERVICE_ACCOUNT', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'VAPID_CONTACT'];
for (const k of need) if (!process.env[k]) { console.error(`Falta el secret ${k}`); process.exit(1); }

function madrid() {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const g = t => parts.find(p => p.type === t).value;
  return { date: `${g('year')}-${g('month')}-${g('day')}`, label: `${g('hour')}:${g('minute')}`,
           secs: +g('hour') * 3600 + +g('minute') * 60 + +g('second') };
}
const H = h => h * 3600;
// GitHub suele retrasar los cron: morning y reminder arrancan antes y esperan a la hora exacta.
const TIMED = { morning: { at: H(10), until: H(12) }, reminder: { at: H(19) + 30 * 60, until: H(20) } };
const EARLY = 25 * 60;
const FORCE = process.env.FORCE === '1' || process.env.FORCE === 'true';
const mode = (process.env.MODE || '').trim();
if (!['morning', 'reminder', 'results', 'chat'].includes(mode)) { console.error(`MODE no válido: "${mode}"`); process.exit(1); }
let now = madrid();

if (!FORCE && TIMED[mode]) {
  const t = TIMED[mode];
  if (now.secs < t.at - EARLY || now.secs >= t.until) { console.log(`${mode}: no toca (${now.label} Madrid).`); process.exit(0); }
  const wait = t.at - now.secs;
  if (wait > 0) { console.log(`Esperando ${wait} s hasta la hora exacta…`); await new Promise(r => setTimeout(r, wait * 1000)); }
  now = madrid();
}
if (!FORCE && mode === 'results' && (now.secs < H(8) || now.secs >= H(20) + 40 * 60)) {
  console.log(`results: no toca (${now.label} Madrid).`); process.exit(0);
}
const date = now.date;
console.log(`Modo: ${mode} · ${date} ${now.label} (Madrid)`);

admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });
webpush.setVapidDetails(`mailto:${process.env.VAPID_CONTACT}`, process.env.VAPID_PUBLIC_KEY, process.env.VAPID_PRIVATE_KEY);
const db = admin.firestore();

// Marca un aviso como enviado (una vez por día y clave). Devuelve false si ya lo estaba.
async function claim(key) {
  if (FORCE) return true;
  const ref = db.doc('meta/push');
  return db.runTransaction(async tx => {
    const data = (await tx.get(ref)).data() || {};
    if (data[key] === date) return false;
    tx.set(ref, { [key]: date }, { merge: true });
    return true;
  });
}

// Votos de hoy de un grupo, contados por usuario
// (los votos anteriores a un reinicio del máster no cuentan)
async function votesByVoter(group) {
  const reset = +((await db.doc(`groups/${group}`).get()).data()?.resetPreguntasAt || 0);
  const snap = await db.collection(`groups/${group}/votes`).where('date', '==', date).get();
  const n = {}; snap.forEach(d => { const v = d.data(); if ((v.at || 0) >= reset) n[v.voter] = (n[v.voter] || 0) + 1; });
  return n;
}

const subs = (await db.collection('pushSubs').get()).docs.map(d => ({ ref: d.ref, uid: d.id, ...d.data() }));
const groups = [...new Set(subs.map(s => s.group).filter(Boolean))];

let ok = 0, skipped = 0, removed = 0, failed = 0;
async function send(s, payload, ttl) {
  try { await webpush.sendNotification(s.sub, JSON.stringify(payload), { TTL: ttl }); ok++; }
  catch (e) {
    if (e.statusCode === 404 || e.statusCode === 410) { await s.ref.delete(); removed++; }
    else { failed++; console.error(s.uid, e.statusCode, e.body || e.message); }
  }
}

if (mode === 'morning') {
  // Las preguntas abren a las 8:00; a las 10:00 solo se avisa a quien aún no ha votado las 3
  if (await claim('morning')) {
    const counts = Object.fromEntries(await Promise.all(groups.map(async g => [g, await votesByVoter(g)])));
    await Promise.all(subs.map(s => {
      const left = 3 - Math.min(3, (counts[s.group] || {})[s.uid] || 0);
      if (!left) { skipped++; return; }
      return send(s, { title: 'BLACK LIST',
        body: left === 3 ? '¡Ya tienes las 3 preguntas de hoy! ¿Quién lo haría?'
          : `Te ${left === 1 ? 'queda 1 pregunta' : `quedan ${left} preguntas`} por votar hoy.`,
        url: './#galderak' }, 60 * 60 * 8);
    }));
  } else console.log('El aviso de la mañana ya se envió hoy.');
}

if (mode === 'reminder') {
  if (await claim('reminder')) {
    const counts = Object.fromEntries(await Promise.all(groups.map(async g => [g, await votesByVoter(g)])));
    await Promise.all(subs.map(s => {
      const left = 3 - Math.min(3, (counts[s.group] || {})[s.uid] || 0);
      if (!left) { skipped++; return; }
      return send(s, { title: 'BLACK LIST · última media hora',
        body: `Te ${left === 1 ? 'queda 1 pregunta' : `quedan ${left} preguntas`} por votar. Los resultados salen a las 20:00.`,
        url: './#galderak' }, 300);
    }));
  } else console.log('El recordatorio ya se envió hoy.');
}

if (mode === 'results') {
  for (const g of groups) {
    // Activos en los últimos 3 días, agrupados por nombre (varios móviles de la misma persona cuentan como 1)
    const cut = Date.now() - 3 * 864e5, by = {};
    (await db.collection(`groups/${g}/members`).get()).docs.forEach(d => {
      const v = d.data(); if ((v.at || 0) < cut) return;
      const k = (v.name || d.id).trim().toLowerCase(); (by[k] = by[k] || []).push(d.id);
    });
    const members = Object.values(by);
    const counts = await votesByVoter(g);
    const done = members.filter(ids => ids.some(m => (counts[m] || 0) >= 3)).length;
    const all = members.length > 0 && done === members.length;
    const closed = all || now.secs >= H(20);
    console.log(`Grupo ${g}: han votado ${done}/${members.length}${closed ? ' → resultados' : ''}`);
    if (!closed || !(await claim(`results_${g}`))) continue;
    const body = all && now.secs < H(20)
      ? '¡Ya han votado todos! Ya están los resultados de hoy.'
      : 'Ya están los resultados de hoy.';
    await Promise.all(subs.filter(s => s.group === g).map(s =>
      send(s, { title: 'BLACK LIST · resultados', body, url: './#galderak' }, 60 * 60 * 4)));
  }
}

if (mode === 'chat') {
  const since = Date.now() - 24 * 3600e3;   // solo mensajes de las últimas 24 h
  const clip = (t, n = 80) => (t.length > n ? t.slice(0, n - 1) + '…' : t);
  for (const g of groups) {
    const msgs = (await db.collection(`groups/${g}/messages`).where('at', '>=', since).get()).docs.map(d => d.data());
    if (!msgs.length) continue;
    const members = Object.fromEntries((await db.collection(`groups/${g}/members`).get()).docs.map(d => [d.id, d.data()]));
    for (const s of subs.filter(x => x.group === g)) {
      const me = members[s.uid] || {};
      const from = Math.max(s.chatNotifiedAt || 0, me.chatReadAt || 0, since);
      const fresh = msgs.filter(x => x.at > from && x.byUid !== s.uid).sort((a, b) => a.at - b.at);
      if (!fresh.length) { skipped++; continue; }
      const myName = (me.name || '').trim().toLowerCase();
      const mentions = t => {
        const low = (t || '').toLowerCase();
        const hit = w => { let i = low.indexOf('@' + w); while (i >= 0) { const c = low.charAt(i + 1 + w.length); if (!c || !/[\p{L}\p{N}]/u.test(c)) return true; i = low.indexOf('@' + w, i + 1); } return false; };
        return (myName && hit(myName)) || hit('todos') || hit('all');
      };
      const ment = fresh.filter(x => typeof x.text === 'string' && mentions(x.text));
      const n = fresh.length;
      const who = [...new Set(fresh.map(x => x.by).filter(Boolean))].slice(0, 3).join(', ');
      const body = ment.length
        ? `${ment[ment.length - 1].by || 'Alguien'} te ha mencionado: «${clip(ment[ment.length - 1].text)}»${n > 1 ? ` · ${n} mensajes nuevos` : ''}`
        : `${n} mensaje${n === 1 ? '' : 's'} nuevo${n === 1 ? '' : 's'} en el chat${who ? ` (${who})` : ''}`;
      await send(s, { title: ment.length ? 'BLACK LIST · te han mencionado' : 'BLACK LIST · chat', body, url: './#txat' }, 60 * 60 * 3);
      await s.ref.update({ chatNotifiedAt: Date.now() });
    }
  }
}

console.log(`Enviadas: ${ok} · Ya habían votado: ${skipped} · Caducadas borradas: ${removed} · Fallos: ${failed}`);
