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
if (!['morning', 'reminder', 'results', 'chat', 'card', 'joker', 'auto'].includes(mode)) { console.error(`MODE no válido: "${mode}"`); process.exit(1); }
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
const GAME_IDS2 = [...GAME_IDS, 'mayoria'], GAMES2_FROM = '2026-12-10';
// Desde el 11/12/2026: entra «Locura», no se repite ninguno de los 2 últimos juegos y el hueco entre días de minijuego varía de 2 a 5 días
const GAME_IDS3 = [...GAME_IDS2, 'locura'], GAMES3_FROM = '2026-12-11';
const GAP3 = [2, 2, 3, 3, 3, 4, 4, 4, 5, 5];   // 2 días 20 %, 3 días 30 %, 4 días 30 %, 5 días 20 %
const GAME_NAMES = { reflejos: '⚡ Reflejos', crono: '⏱️ Para en 10 s', machaca: '👆 Machaca botones', memoria: '🧠 Memoria', diana: '🎯 Diana', mayoria: '🐑 La mayoría', locura: '⚡ Locura' };
function hash(s) { let h = 2166136261 >>> 0; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; } return h; }
const addDays = (ds, n) => { const d = new Date(ds + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
function baseGame(g, day) {
  if (day < EPOCH) return null;
  let d = addDays(EPOCH, 1 + hash(g + '|g0') % 3), k = 0, prev = -1, recent = [];
  while (d <= day) {
    let id;
    if (d >= GAMES3_FROM) { const L = GAME_IDS3; let idx = hash(g + '|game|' + d) % L.length; while (recent.includes(L[idx])) idx = (idx + 1) % L.length; id = L[idx]; }
    else { const L = d >= GAMES2_FROM ? GAME_IDS2 : GAME_IDS; let idx = hash(g + '|game|' + d) % L.length; if (idx === prev) idx = (idx + 1) % L.length; prev = idx; id = L[idx]; }
    recent = [id, ...recent].slice(0, 2);
    if (d === day) return id;
    k++; d = addDays(d, d >= GAMES3_FROM ? GAP3[hash(g + '|gap3|' + k) % 10] : 3 + hash(g + '|gap|' + k) % 2);
  }
  return null;
}
// Ajustes del máster (igual que en la app): evLog[k] = [[desde, on]] e evDay[fecha] = 'normal' | 'inv' | 'game:<id>'
const GS = {};   // ajustes de cada grupo (se cargan abajo)
const EV_DEF = { joker: false, cartas: true, juegos: true, invertido: true, lobo: false };
function autoOn(S, k, d) { let on = EV_DEF[k]; for (const [f, v] of ((S || {}).evLog || {})[k] || []) if (f <= d) on = v; return on; }
function gameOf(g, day) {
  const o = ((GS[g] || {}).evDay || {})[day]; if (o) return o.startsWith('game:') ? o.slice(5) : null;
  return autoOn(GS[g], 'juegos', day) ? baseGame(g, day) : null;
}
const isInverted = (g, day) => { const o = ((GS[g] || {}).evDay || {})[day]; if (o) return o === 'inv';
  return day >= EPOCH && !gameOf(g, day) && autoOn(GS[g], 'invertido', day) && hash(g + '|inv|' + day) % 6 === 0; };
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
for (const d of (await db.collection('groups').get()).docs) GS[d.id] = d.data() || {};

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
        url: './#hoy' }, 60 * 60 * 8);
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
        body: gameOf(s.group, date) ? 'Te falta jugar el minijuego de hoy. Si no juegas, +3. Los resultados salen a las 20:00.'
          : `Te ${left === 1 ? 'queda 1 pregunta' : `quedan ${left} preguntas`} por votar. Si no votas, +3. Los resultados salen a las 20:00.`,
        url: './#hoy' }, 300);
    }));
  } else console.log('El recordatorio ya se envió hoy.');
}

if (modes.has('results')) {
  for (const g of groups) {
    // Activos en los últimos 3 días, agrupados por nombre (varios móviles de la misma persona cuentan como 1)
    const cut = Date.now() - 3 * 864e5, by = {}, names = {};
    (await db.collection(`groups/${g}/members`).get()).docs.forEach(d => {
      const v = d.data(); if ((v.at || 0) < cut) return;
      const k = (v.name || d.id).trim().toLowerCase(); (by[k] = by[k] || []).push(d.id); names[d.id] = v.name;
    });
    const members = Object.values(by);
    const counts = await doneByVoter(g);
    const done = members.filter(ids => ids.some(m => (counts[m] || 0) >= 3)).length;
    const all = members.length > 0 && done === members.length;
    const closed = all || now.secs >= H(20);
    // Congela quién no ha votado / jugado (+3 en Preguntas). Solo se escribe una vez por día.
    if (closed && date >= '2026-12-10') {
      const aref = db.doc(`groups/${g}/absent/${date}`);
      let ok = counts;   // en minijuego, dejarlo a medias (score null) cuenta como no jugado
      if (gameOf(g, date)) { ok = {}; (await db.collection(`groups/${g}/scores`).where('date', '==', date).get()).forEach(d => { const v = d.data(); if (typeof v.score === 'number') ok[v.uid] = 3; }); }
      if (!(await aref.get()).exists) await aref.set({ names: members.filter(ids => !ids.some(m => (ok[m] || 0) >= 3)).map(ids => names[ids[0]]).filter(Boolean), at: Date.now() });
    }
    console.log(`Grupo ${g}: han votado ${done}/${members.length}${closed ? ' → resultados' : ''}`);
    if (!closed || !(await claim(`results_${g}`))) continue;
    const gm = gameOf(g, date), inv = isInverted(g, date);
    const body = gm ? `🎮 ${all && now.secs < H(20) ? '¡Ya han jugado todos! ' : ''}Ya están los resultados de ${GAME_NAMES[gm]}.`
      : inv ? '🔄 ¡Sorpresa: día invertido! Los menos votados se llevan los puntos. Mira los resultados.'
      : all && now.secs < H(20) ? '¡Ya han votado todos! Ya están los resultados de hoy.' : 'Ya están los resultados de hoy.';
    await Promise.all(subs.filter(s => s.group === g).map(s =>
      send(s, { title: 'BLACK LIST · resultados', body, url: './#hoy' }, 60 * 60 * 4)));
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
    if (!autoOn(gd, 'cartas', date)) return;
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
// ---------- 🃏 Joker secreto: cambia al azar cada 3-8 días ----------
async function maybeRotateJoker(g, force) {
  const gref = db.doc(`groups/${g}`); const gd = (await gref.get()).data() || {};
  const nowMs = Date.now();
  if (!force) {
    if (now.secs < H(10) || now.secs >= H(20)) return;
    if (!autoOn(gd, 'joker', date)) return;
    if ((await loboOpen(g)).length) return;   // el Joker descansa mientras hay partida de lobo
    if (!gd.nextJokerAt || gd.nextJokerAt < nowMs - 2 * 864e5) { await gref.set({ nextJokerAt: nowMs + rnd(5) * 3600e3 }, { merge: true }); return; }
    if (nowMs < gd.nextJokerAt) return;
  }
  const cut = nowMs - 3 * 864e5, by = {};
  (await db.collection(`groups/${g}/members`).get()).docs.forEach(d => {
    const v = d.data(); if ((v.at || 0) < cut || !v.name) return;
    const k = v.name.trim().toLowerCase(); (by[k] = by[k] || { name: v.name.trim(), uids: [] }).uids.push(d.id);
  });
  const jcol = db.collection(`groups/${g}/jokers`);
  const open = (await jcol.get()).docs.filter(d => !d.data().endedAt);
  const prev = open.map(d => d.data().name.trim().toLowerCase());
  let cands = Object.values(by); if (cands.length < 2) return;   // con 1 no tiene gracia
  const fresh = cands.filter(c => !prev.includes(c.name.toLowerCase())); if (fresh.length) cands = fresh;
  const who = cands[rnd(cands.length)];
  await Promise.all(open.map(d => d.ref.update({ endedAt: nowMs })));
  const d = new Date(date + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 3 + rnd(6));
  const next = madridToUTC(d.toISOString().slice(0, 10), 10 + rnd(10), rnd(60));
  await jcol.add({ name: who.name, uids: who.uids, from: nowMs, until: next });
  await gref.set({ nextJokerAt: next }, { merge: true });
  await db.collection(`groups/${g}/messages`).add({ text: '@todos 🃏 Hay un nuevo Joker entre vosotros… Puede manipular votos y minijuegos. ¿Quién será? Si lo cazáis, se come +2.', by: 'BLACK LIST', byUid: 'sistema', at: nowMs + 1 });
  console.log(`Grupo ${g}: nuevo Joker`);
  await Promise.all(subs.filter(s => s.group === g && who.uids.includes(s.uid)).map(s =>
    send(s, { title: '🃏 ¡Eres el nuevo Joker!', body: 'Nadie lo sabe. Una vez al día puedes manipular votos o minijuegos. Que no te pillen…', url: './' }, 864e2)));
}
// ---------- 🐺 Lobo y pueblo ----------
const loboOpen = async g => (await db.collection(`groups/${g}/lobo`).get()).docs.filter(d => !d.data().endedAt);
function loboRoles(n) {
  const r = Array(n >= 12 ? 3 : n >= 8 ? 2 : 1).fill('lobo');
  if (n >= 5) r.push('vidente'); if (n >= 7) r.push('bruja'); if (n >= 8) r.push('cazador');
  while (r.length < n) r.push('aldeano');
  for (let i = r.length - 1; i > 0; i--) { const j = rnd(i + 1); [r[i], r[j]] = [r[j], r[i]]; }
  return r;
}
async function lobo(g) {
  const open = await loboOpen(g);
  // avisos de cambio de fase: al amanecer (8:00) y al anochecer (20:00)
  for (const d of open) {
    const v = d.data(), uids = (v.players || []).flatMap(p => p.uids || []);
    const mins = Math.floor(now.secs / 60);
    let msg = null;
    if (mins >= 8 * 60 && mins < 8 * 60 + 30 && Date.now() - v.from > 3600e3) msg = ['lobo_dia', '🐺 Amanece en el pueblo', 'Mira quién ha caído esta noche y vota a quién echar antes de las 20:00.'];
    if (mins >= 20 * 60 && mins < 20 * 60 + 40) msg = ['lobo_noche', '🐺 Cae la noche', 'Los lobos salen de caza… Si tienes un papel nocturno, entra en Eventos.'];
    if (msg && await claim(`${msg[0]}_${g}`)) await Promise.all(subs.filter(s => s.group === g && uids.includes(s.uid)).map(s => send(s, { title: msg[1], body: msg[2], url: './#eventos' }, 4 * 3600)));
  }
  // al azar (si el máster lo ha activado): una partida cada 2-3 semanas, entre las 12 y las 19
  const gref = db.doc(`groups/${g}`), gd = (await gref.get()).data() || {};
  if (open.length || !autoOn(gd, 'lobo', date) || now.secs < H(12) || now.secs >= H(19)) return;
  const nowMs = Date.now();
  if (!gd.nextLoboAt || gd.nextLoboAt < nowMs - 30 * 864e5) { await gref.set({ nextLoboAt: nowMs + (1 + rnd(3)) * 864e5 }, { merge: true }); return; }
  if (nowMs < gd.nextLoboAt) return;
  const cut = nowMs - 3 * 864e5, by = {};
  (await db.collection(`groups/${g}/members`).get()).docs.forEach(d => { const m = d.data(); if ((m.at || 0) < cut || !m.name) return;
    const k = m.name.trim().toLowerCase(); (by[k] = by[k] || { name: m.name.trim(), uids: [] }).uids.push(d.id); });
  const ps = Object.values(by); if (ps.length < 6) return;
  const roles = loboRoles(ps.length);
  await db.collection(`groups/${g}/lobo`).add({ from: nowMs, players: ps.map((p, i) => ({ ...p, role: roles[i] })), notify: true });
  await gref.set({ nextLoboAt: nowMs + (14 + rnd(8)) * 864e5 }, { merge: true });
  await db.collection(`groups/${g}/messages`).add({ text: `@todos 🐺 ¡Empieza Lobo y pueblo! Entre vosotros hay ${roles.filter(r => r === 'lobo').length} lobos. Mirad vuestro rol en Eventos (sin que nadie vea la pantalla). Esta noche, los lobos atacan…`, by: 'BLACK LIST', byUid: 'sistema', at: nowMs });
  console.log(`Grupo ${g}: nueva partida de lobo`);
}
// Avisos pendientes: Jokers y cartas que el máster ha lanzado desde la app (notify: true)
async function notifyPending(g) {
  for (const [coll, title, body] of [
    ['jokers', '🃏 ¡Eres el nuevo Joker!', 'Nadie lo sabe. Una vez al día puedes trucar votos o minijuegos. Que no te pillen…'],
    ['cards', '🎲 ¡Carta del destino!', 'Te ha tocado una carta. Tienes 24 h para usarla: mira la pestaña Eventos.'],
    ['lobo', '🐺 ¡Empieza Lobo y pueblo!', 'Mira tu rol secreto en la pestaña Eventos, sin que nadie vea tu pantalla.']]) {
    const snap = await db.collection(`groups/${g}/${coll}`).where('notify', '==', true).get();
    for (const d of snap.docs) {
      const v = d.data(), uids = v.uids || v.toUids || (v.players || []).flatMap(p => p.uids || []);
      await d.ref.update({ notify: false });
      await Promise.all(subs.filter(s => s.group === g && uids.includes(s.uid)).map(s => send(s, { title, body, url: './#eventos' }, 864e2)));
      console.log(`Grupo ${g}: aviso pendiente de ${coll}`);
    }
  }
}
if (modes.has('results') || modes.has('card') || modes.has('joker')) {
  const allGroups = (await db.collection('groups').get()).docs.map(d => d.id);
  for (const g of allGroups) {
    if (!modes.has('joker')) { try { await maybeIssueCard(g, modes.has('card')); } catch (e) { console.error('carta', g, e.message); } }
    if (!modes.has('card')) { try { await maybeRotateJoker(g, modes.has('joker')); } catch (e) { console.error('joker', g, e.message); } }
    try { await notifyPending(g); } catch (e) { console.error('avisos', g, e.message); }
    if (!modes.has('card') && !modes.has('joker')) { try { await lobo(g); } catch (e) { console.error('lobo', g, e.message); } }
  }
}

console.log(`Enviadas: ${ok} · Ya habían votado: ${skipped} · Caducadas borradas: ${removed} · Fallos: ${failed}`);
