// Revisa el Organizador Saico de cada cuenta y envía avisos al celular (Web Push).
// Corre cada ~10 minutos en GitHub Actions. Necesita el secreto FIREBASE_SA (llave de cuenta de servicio de Firebase).
import { Firestore, FieldValue } from '@google-cloud/firestore';
import webpush from 'web-push';

const APP = 'https://lobito7703.github.io/www.portafoliosaico.com/organizador/';
const TZ_OFF = 5; // Bogotá = UTC-5, sin horario de verano
const CATCHUP = 3 * 3600e3; // si GitHub se atrasa, aún envía avisos de hasta 3 h atrás
const DEF = { agenda: true, tareas: true, pagos: true, ingresos: true, resumen: true };

let db;
if (process.env.FIREBASE_SA) { const k = JSON.parse(process.env.FIREBASE_SA); db = new Firestore({ projectId: k.project_id, credentials: { client_email: k.client_email, private_key: k.private_key } }); }
else if (process.env.GOOGLE_APPLICATION_CREDENTIALS) db = new Firestore({ projectId: 'organizador-saico' });
else { console.log('Sin acceso a Google todavía: los avisos quedan en pausa.'); process.exit(0); }
const FV = FieldValue;

// --- llaves VAPID: se crean una sola vez y quedan guardadas donde solo el servidor las lee ---
const vRef = db.doc('sistema/vapid');
let vapid = (await vRef.get()).data();
if (!vapid?.publicKey) { vapid = webpush.generateVAPIDKeys(); await vRef.set(vapid); console.log('Llaves VAPID creadas.'); }
webpush.setVapidDetails(APP, vapid.publicKey, vapid.privateKey);

// --- utilidades de fecha en hora de Bogotá ---
const pad = n => String(n).padStart(2, '0');
const at = (ymd, hh = 0, mm = 0) => { const [y, m, d] = ymd.split('-').map(Number); return Date.UTC(y, m - 1, d, hh + TZ_OFF, mm); };
const bogNow = t => new Date(t - TZ_OFF * 3600e3); // fecha "de pared" en Bogotá (leer con getUTC*)
const ymdOf = d => d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
const addDays = (ymd, k) => { const d = new Date(at(ymd) - TZ_OFF * 3600e3); d.setUTCDate(d.getUTCDate() + k); return ymdOf(d); };
const daysIn = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const money = n => '$' + Math.round(+n || 0).toLocaleString('es-CO');
const hm = s => { const [h, m] = (s || '0:0').split(':').map(Number); return [h || 0, m || 0]; };
const fmtH = s => { const [h, m] = hm(s); return ((h % 12) || 12) + ':' + pad(m) + (h < 12 ? ' a.m.' : ' p.m.'); };

function triggers(S, cfg, now) {
  const out = [], add = (key, t, title, body, url) => out.push({ key, t, title, body, url, tag: key.split('|')[0] + '|' + key.split('|')[1] });
  const today = ymdOf(bogNow(now)), from = addDays(today, -1), to = addDays(today, 2);
  const inRange = d => d && d >= from && d <= to;

  if (cfg.agenda) for (const e of S.events || []) {
    if (e.done || !inRange(e.date)) continue;
    if (e.time) {
      const [h, m] = hm(e.time), t0 = at(e.date, h, m);
      add(`ev|${e.id}|24h|${e.date}${e.time}`, t0 - 24 * 3600e3, '📅 Mañana: ' + e.title, 'A las ' + fmtH(e.time) + (e.cat ? ' · ' + e.cat : ''), '#calendario');
      add(`ev|${e.id}|30m|${e.date}${e.time}`, t0 - 30 * 60e3, '⏰ En 30 min: ' + e.title, 'Hoy a las ' + fmtH(e.time), '#calendario');
    } else {
      add(`ev|${e.id}|vispera|${e.date}`, at(addDays(e.date, -1), 19), '📅 Mañana: ' + e.title, 'Pendiente para todo el día', '#calendario');
      add(`ev|${e.id}|dia|${e.date}`, at(e.date, 7, 30), '📅 Hoy: ' + e.title, 'Pendiente para todo el día', '#calendario');
    }
  }

  if (cfg.tareas) for (const x of S.todos || []) {
    if (x.done || !inRange(x.due)) continue;
    add(`td|${x.id}|vispera|${x.due}`, at(addDays(x.due, -1), 18), '✅ Mañana vence: ' + x.text, 'Tarea en POR HACER', '#pendientes');
    add(`td|${x.id}|dia|${x.due}`, at(x.due, 8), '🔥 Hoy vence: ' + x.text, 'Tarea en POR HACER', '#pendientes');
  }

  // pagos e ingresos mensuales: se revisan el mes actual y el siguiente (por si mañana es día 1)
  for (const off of [0, 1]) {
    const b = bogNow(now), y0 = b.getUTCFullYear(), m0 = b.getUTCMonth() + 1 + off;
    const y = y0 + Math.floor((m0 - 1) / 12), mo = ((m0 - 1) % 12) + 1, ym = y + '-' + pad(mo);
    const dayOf = d => ym + '-' + pad(Math.min(Math.max(+d || 1, 1), daysIn(y, mo)));
    if (cfg.pagos) {
      for (const f of S.fixed || []) {
        if (f.paid && f.paid[ym]) continue;
        const d = dayOf(f.day); if (!inRange(d)) continue;
        add(`fx|${f.id}|vispera|${d}`, at(addDays(d, -1), 9), '💸 Mañana pagas: ' + f.name, money(f.amount) + ' · gasto fijo', '#finanzas');
        add(`fx|${f.id}|dia|${d}`, at(d, 9), '💸 Hoy pagas: ' + f.name, money(f.amount) + ' · márcalo como pagado', '#finanzas');
      }
      for (const x of S.debts || []) {
        const rest = (+x.total || 0) - (+x.paid || 0); if (rest <= 0) continue;
        const cuota = +x.quota > 0; // sin cuota mensual = un solo pago en su fecha
        if (!cuota && x.due && x.due.slice(0, 7) !== ym) continue;
        const d = !cuota && x.due ? x.due : dayOf(x.day); if (!inRange(d)) continue;
        const ya = (x.pays || []).filter(p => String(p.d).startsWith(ym)).reduce((a, p) => a + +p.v, 0);
        const q = cuota ? Math.min(+x.quota - ya, rest) : rest; if (q <= 0) continue;
        const que = cuota ? 'cuota de ' : 'pagas ';
        add(`db|${x.id}|vispera|${d}`, at(addDays(d, -1), 9), '💳 Mañana: ' + que + x.name, money(q) + ' · te quedan ' + money(rest), '#finanzas');
        add(`db|${x.id}|dia|${d}`, at(d, 9), '💳 Hoy: ' + que + x.name, money(q) + ' · regístrala con ABONAR', '#finanzas');
      }
    }
    if (cfg.ingresos) for (const i of S.incomeFixed || []) {
      if (i.st && i.st[ym] && i.st[ym].s) continue;
      const d = dayOf(i.day); if (!inRange(d)) continue;
      add(`in|${i.id}|dia|${d}`, at(d, 18), '💰 ¿Te llegó ' + i.name + '?', money(i.amount) + ' · márcalo con ✓ o ✗', '#finanzas');
    }
  }

  if (cfg.resumen) {
    const ev = (S.events || []).filter(e => !e.done && e.date === today).length;
    const td = (S.todos || []).filter(x => !x.done && (x.prio === 'hoy' || x.due === today)).length;
    const pay = [...(S.fixed || []).filter(f => !(f.paid && f.paid[today.slice(0, 7)])), ...(S.debts || []).filter(x => (+x.total || 0) > (+x.paid || 0) && (+x.quota > 0 ? (x.pays || []).filter(p => String(p.d).startsWith(today.slice(0, 7))).reduce((a, p) => a + +p.v, 0) < +x.quota : !x.due || x.due === today))]
      .filter(f => { const b = bogNow(now); return Math.min(+f.day || 1, daysIn(b.getUTCFullYear(), b.getUTCMonth() + 1)) === b.getUTCDate(); }).length;
    if (ev + td + pay) {
      const parts = [ev && `${ev} en agenda`, td && `${td} ${td === 1 ? 'tarea' : 'tareas'}`, pay && `${pay} ${pay === 1 ? 'pago' : 'pagos'}`].filter(Boolean);
      add(`rs|dia|${today}`, at(today, 7), '🐺 Buenos días · esto tienes hoy', parts.join(' · '), '#inicio');
    }
  }
  return out;
}

const now = Date.now();
const users = await db.collection('usuarios').get();
let sentTotal = 0;
for (const doc of users.docs) {
  const d = doc.data();
  if (d.vapidPub !== vapid.publicKey) await doc.ref.set({ vapidPub: vapid.publicKey }, { merge: true });
  const subs = Object.entries(d.subs || {});
  if (!subs.length || !d.json) continue;
  let S; try { S = JSON.parse(d.json); } catch { continue; }
  const cfg = { ...DEF, ...(S.notif || {}) };

  const logRef = db.doc('avisos/' + doc.id);
  const log = (await logRef.get()).data() || {};
  const sent = log.sent || {};
  const due = triggers(S, cfg, now).filter(x => x.t <= now && x.t > now - CATCHUP && !sent[x.key]).sort((a, b) => a.t - b.t);
  if (d.testReq && d.testReq > (log.testDone || 0))
    due.unshift({ key: 'test|' + d.testReq, title: '🐺 Saico · prueba', body: '¡Funciona! Así te llegarán tus avisos.', url: '#inicio', tag: 'test' });
  if (!due.length) continue;

  const dead = new Set(), newSent = {};
  for (const n of due.slice(0, 8)) {
    const payload = JSON.stringify({ title: n.title, body: n.body, url: APP + n.url, tag: n.tag });
    let ok = false;
    for (const [id, s] of subs) {
      if (dead.has(id)) continue;
      try { await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys }, payload, { TTL: 6 * 3600, urgency: 'high' }); ok = true; }
      catch (e) { if (e.statusCode === 404 || e.statusCode === 410) dead.add(id); else console.log('Error enviando:', e.statusCode, e.body || e.message); }
    }
    if (ok || dead.size === subs.length) { newSent[n.key] = now; sentTotal++; }
  }
  if (dead.size) await doc.ref.update(Object.fromEntries([...dead].map(id => ['subs.' + id, FV.delete()])));
  const keep = Object.fromEntries(Object.entries({ ...sent, ...newSent }).filter(([, t]) => t > now - 8 * 86400e3));
  await logRef.set({ sent: keep, testDone: d.testReq && due.some(x => x.key.startsWith('test|')) ? d.testReq : (log.testDone || 0) });
}
console.log(`Revisadas ${users.size} cuentas · ${sentTotal} avisos enviados.`);
process.exit(0);
