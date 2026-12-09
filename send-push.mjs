// Notificaciones de BLACK LIST. Lo ejecuta .github/workflows/daily-push.yml
//   morning  → 10:00 Madrid: aviso de preguntas (solo a quien aún no ha votado; abren a las 8:00)
//   reminder → 19:30 Madrid: recordatorio (solo a quien le falte alguna pregunta)
//   auto     → para cron-job.org cada 15 min: hace lo que toque según la hora
//   card     → manual: reparte ya una carta del destino en cada grupo (para probar)
//   (en 'results', entre 10:00 y 20:00, también se reparten las cartas del destino cada 2-3 días)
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
if (!['morning', 'reminder', 'results', 'chat', 'card', 'auto'].includes(mode)) { console.error(`MODE no válido: "${mode}"`); process.exit(1); }
let now = madrid();
// 'auto' (lo usa cron-job.org cada 15 min): hace todo lo que toque según la hora de Madrid
const modes = new Set(mode === 'auto' ? [] : [mode]);
if (mode === 'auto') {
  const s = now.secs, hh = Math.floor(s / 3600), mm = Math.floor(s / 60) % 60;
  if (s >= H(10) - 120 && s < H(12)) modes.add('morning');
  if (s >= H(19) + 28 * 60 && s < H(20)) modes.add('reminder');
  if (s >= H(8) && s < H(20) + 40 * 60) modes.add('results');
  if ([9, 12, 15, 18, 21].includes(hh) && mm < 15) modes.add('chat');
  if (!modes.size) { console.log(`auto: nada que hacer (${now.label} Madrid).`); process.exit(0); }
}

if (!FORCE && mode !== 'auto' && TIMED[mode]) {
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
console.log(`Modo: ${[...modes].join(', ')} · ${date} ${now.label} (Madrid)`);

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
// ---------- Calendario de minijuegos y día invertido (idéntico al de la app) ----------
const EPOCH = '2026-12-09';
const GAME_IDS = ['reflejos', 'crono', 'machaca', 'memoria', 'diana'];
const GAME_NAMES = { reflejos: '⚡ Reflejos', crono: '⏱️ Para en 10 s', machaca: '👆 Machaca botones', memoria: '🧠 Memoria', diana: '🎯 Diana' };
function hash(s) { let h = 2166136261 >>> 0; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return h; }
const addDays = (ds, n) => { const d = new Date(ds + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function gameOf(g, day) {
  if (day < EPOCH) return null;
  let d = addDays(EPOCH, 1 + hash(g + '|g0') % 3), k = 0, prev = -1;
  while (d <= day) {
    let idx = hash(g + '|game|' + d) % GAME_IDS.length; if (idx === prev) idx = (idx + 1) % GAME_IDS.length; prev = idx;
    if (d === day) return GAME_IDS[idx];
    k++; d = addDays(d, 3 + hash(g + '|gap|' + k) % 2);
  }
  return null;
}
const isInverted = (g, day) => day >= EPOCH && !gameOf(g, day) && hash(g + '|inv|' + day) % 6 === 0;
// Cuánto ha hecho cada usuario hoy: votos (0-3) o, en día de minijuego, 3 si ya ha jugado
async function doneByVoter(group) {
  if (!gameOf(group, date)) return votesByVoter(group);
  const reset = +((await db.doc(`groups/${group}`).get()).data()?.resetPreguntasAt || 0);
  const snap = await db.collection(`groups/${group}/scores`).where('date', '==', date).get();
  const n = {}; snap.forEach(d => { const v = d.data(); if ((v.at || 0) >= reset) n[v.uid] = 3; });
  return n;
}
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

if (modes.has('morning')) {
  // Las preguntas abren a las 8:00; a las 10:00 solo se avisa a quien aún no ha votado las 3
  if (await claim('morning')) {
    const counts = Object.fromEntries(await Promise.all(groups.map(async g => [g, await doneByVoter(g)])));
    await Promise.all(subs.map(s => {
      const left = 3 - Math.min(3, (counts[s.group] || {})[s.uid] || 0);
      if (!left) { skipped++; return; }
      return send(s, { title: 'BLACK LIST',
        body: gameOf(s.group, date) ? `🎮 ¡Hoy toca minijuego: ${GAME_NAMES[gameOf(s.group, date)]}! Un solo intento.`
          : left === 3 ? '¡Ya tienes las 3 preguntas de hoy! ¿Quién lo haría?'
          : `Te ${left === 1 ? 'queda 1 pregunta' : `quedan ${left} preguntas`} por votar hoy.`,
        url: './#galderak' }, 60 * 60 * 8);
    }));
  } else console.log('El aviso de la mañana ya se envió hoy.');
}

if (modes.has('reminder')) {
  if (await claim('reminder')) {
    const counts = Object.fromEntries(await Promise.all(groups.map(async g => [g, await doneByVoter(g)])));
    await Promise.all(subs.map(s => {
      const left = 3 - Math.min(3, (counts[s.group] || {})[s.uid] || 0);
      if (!left) { skipped++; return; }
      return send(s, { title: 'BLACK LIST · última media hora',
        body: gameOf(s.group, date) ? 'Te falta jugar el minijuego de hoy. Los resultados salen a las 20:00.'
          : `Te ${left === 1 ? 'queda 1 pregunta' : `quedan ${left} preguntas`} por votar. Los resultados salen a las 20:00.`,
        url: './#galderak' }, 300);
    }));
  } else console.log('El recordatorio ya se envió hoy.');
}

if (modes.has('results')) {
  for (const g of groups) {
    // Activos en los últimos 3 días, agrupados por nombre (varios móviles de la misma persona cuentan como 1)
    const cut = Date.now() - 3 * 864e5, by = {};
    (await db.collection(`groups/${g}/members`).get()).docs.forEach(d => {
      const v = d.data(); if ((v.at || 0) < cut) return;
      const k = (v.name || d.id).trim().toLowerCase(); (by[k] = by[k] || []).push(d.id);
    });
    const members = Object.values(by);
    const counts = await doneByVoter(g);
    const done = members.filter(ids => ids.some(m => (counts[m] || 0) >= 3)).length;
    const all = members.length > 0 && done === members.length;
    const closed = all || now.secs >= H(20);
    console.log(`Grupo ${g}: han votado ${done}/${members.length}${closed ? ' → resultados' : ''}`);
    if (!closed || !(await claim(`results_${g}`))) continue;
    const gm = gameOf(g, date), inv = isInverted(g, date);
    const body = gm ? `🎮 ${all && now.secs < H(20) ? '¡Ya han jugado todos! ' : ''}Ya están los resultados de ${GAME_NAMES[gm]}.`
      : inv ? '🔄 ¡Sorpresa: día invertido! Los menos votados se llevan los puntos. Mira los resultados.'
      : all && now.secs < H(20) ? '¡Ya han votado todos! Ya están los resultados de hoy.' : 'Ya están los resultados de hoy.';
    await Promise.all(subs.filter(s => s.group === g).map(s =>
      send(s, { title: 'BLACK LIST · resultados', body, url: './#galderak' }, 60 * 60 * 4)));
  }
}

if (modes.has('chat')) {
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

// ---------- Cartas del destino: una cada 2-3 días, a una hora aleatoria entre 10 y 20 ----------
const CARD_TYPES = { limpieza: '🧽 Limpieza', francotirador: '🎯 Francotirador', inmunidad: '🛡️ Inmunidad', intercambio: '🔄 Intercambio', juez: '👑 Juez por un día', caos: '🌪️ Caos', votodoble: '🗳️ Voto doble', comodin: '🎰 Comodín', anular: '🙈 Voto anulado' };
const rnd = n => Math.floor(Math.random() * n);
function madridToUTC(ds, h, mi) {
  const [y, mo, d] = ds.split('-').map(Number); const want = Date.UTC(y, mo - 1, d, h, mi); let guess = want;
  for (let i = 0; i < 2; i++) {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Madrid', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(guess));
    const g = t => +p.find(x => x.type === t).value;
    guess -= Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - want;
  }
  return guess;
}
function nextCardTime() {
  const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 2 + rnd(2));
  return madridToUTC(d.toISOString().slice(0, 10), 10 + rnd(10), rnd(60));
}
async function maybeIssueCard(g, force) {
  const gref = db.doc(`groups/${g}`); const gd = (await gref.get()).data() || {};
  const nowMs = Date.now();
  if (!force) {
    if (now.secs < H(10) || now.secs >= H(20)) return;
    if (!gd.nextCardAt) { await gref.set({ nextCardAt: nowMs + rnd(6) * 3600e3 }, { merge: true }); return; }  // primera: en las próximas horas
    if (nowMs < gd.nextCardAt) return;
  }
  // a quién: usuario activo (3 días) al azar, agrupando móviles con el mismo nombre
  const cut = nowMs - 3 * 864e5, by = {};
  (await db.collection(`groups/${g}/members`).get()).docs.forEach(d => {
    const v = d.data(); if ((v.at || 0) < cut || !v.name) return;
    const k = v.name.trim().toLowerCase(); (by[k] = by[k] || { name: v.name.trim(), uids: [] }).uids.push(d.id);
  });
  const cands = Object.values(by); if (!cands.length) return;
  const who = cands[rnd(cands.length)];
  const people = (await db.collection(`groups/${g}/people`).get()).docs.map(d => ({ id: d.id, ...d.data() })).filter(p => !p.removed);
  const types = Object.keys(CARD_TYPES); const type = types[rnd(types.length)];
  const card = { type, toName: who.name, toUids: who.uids, at: nowMs, expiresAt: nowMs + 864e5, used: false };
  if (type === 'limpieza') card.amount = 1 + rnd(2);
  if (type === 'inmunidad') card.days = 2 + rnd(2);
  if (type === 'caos' && people.length) card.caosPersonId = people[rnd(people.length)].id;
  await db.collection(`groups/${g}/cards`).add(card);
  await gref.set({ nextCardAt: nextCardTime() }, { merge: true });
  await db.collection(`groups/${g}/messages`).add({ text: '@todos 🎲 Alguien ha recibido una carta del destino… Tiene 24 h para usarla. ¿Quién será?', by: 'BLACK LIST', byUid: 'sistema', at: nowMs });
  console.log(`Grupo ${g}: carta ${type} para ${who.name}`);
  await Promise.all(subs.filter(s => s.group === g && who.uids.includes(s.uid)).map(s =>
    send(s, { title: '🎲 ¡Carta del destino!', body: `Te ha tocado: ${CARD_TYPES[type]}. Tienes 24 h para usarla.`, url: './' }, 864e2)));
}
if (modes.has('results') || modes.has('card')) {
  const allGroups = (await db.collection('groups').get()).docs.map(d => d.id);
  for (const g of allGroups) { try { await maybeIssueCard(g, modes.has('card')); } catch (e) { console.error('carta', g, e.message); } }
}

console.log(`Enviadas: ${ok} · Ya habían votado: ${skipped} · Caducadas borradas: ${removed} · Fallos: ${failed}`);
