// ============================================================
// Control360 — Lau · tarea programada de resúmenes
// Ubicación: backend/services/lauCron.js
// ✅ LAU-001 (Fase 1)
// ------------------------------------------------------------
// Revisa cada 5 minutos (hora Colombia) si ya es hora de un resumen:
//   manana 7:00 · mediodia 12:00 · cierre 5:45 p. m.
// Ventana de 3 horas: si Railway estuvo caído a las 7:00 y vuelve a
// las 8:30, el resumen de la mañana igual sale. Pasada la ventana, no.
//
// DIFERENCIA CON LOS CRONS ANTERIORES: el "ya corrí hoy" NO vive en
// memoria sino en Firestore (lau_corridas, con create()). Un reinicio
// no duplica resúmenes ni se los salta, y dos instancias no compiten.
//
// No corre domingos ni festivos (calendario de services/festivosColombia).
// Solo procesa suscriptores con 'lau_ia' y la prueba/plan vigente.
// ============================================================
const { db } = require('../config/firebase');
const { generarResumenesTenant } = require('./lau/resumenes');
const { estadoLau } = require('./lau/acceso');
const { hoyCO } = require('./lau/datos');
const { esFestivo } = require('./festivosColombia');

const HORARIO = [
  { momento: 'manana', minutos: 7 * 60 },
  { momento: 'mediodia', minutos: 12 * 60 },
  { momento: 'cierre', minutos: 17 * 60 + 45 },
];
const VENTANA_MIN = 180;
const INTERVALO_MS = 5 * 60 * 1000;

let corriendo = false;
// Solo un atajo para no tocar Firestore cada 5 minutos: la verdad sigue
// siendo el candado de lau_corridas. Si se pierde (reinicio), nada se duplica.
const hechos = new Set();

function minutosAhoraCO() {
  const co = new Date(Date.now() - 5 * 3600 * 1000);
  return co.getUTCHours() * 60 + co.getUTCMinutes();
}

function esDiaLaboral(fecha) {
  const dow = new Date(`${fecha}T12:00:00Z`).getUTCDay();
  if (dow === 0) return false; // domingo
  try { return !esFestivo(fecha); } catch (e) { return true; }
}

async function tenantsConLau() {
  const snap = await db.collection('users').where('modulos', 'array-contains', 'lau_ia').select('modulos').get();
  return snap.docs.map(d => d.id);
}

async function verificar() {
  if (corriendo) return;
  corriendo = true;
  try {
    const fecha = hoyCO();
    if (!esDiaLaboral(fecha)) return;
    const ahora = minutosAhoraCO();
    const toca = HORARIO.filter(h => ahora >= h.minutos && ahora < h.minutos + VENTANA_MIN).map(h => h.momento);
    if (!toca.length) return;

    if (hechos.size > 5000) hechos.clear();
    const tenants = await tenantsConLau();
    for (const adminId of tenants) {
      if (toca.every(m => hechos.has(`${adminId}_${fecha}_${m}`))) continue;
      const estado = await estadoLau(adminId);
      if (!estado.activo) continue;
      for (const momento of toca) {
        const clave = `${adminId}_${fecha}_${momento}`;
        if (hechos.has(clave)) continue;
        try {
          await generarResumenesTenant(adminId, momento, { fecha });
          hechos.add(clave);
        } catch (e) {
          console.error(`[LAU-001] cron ${momento} falló para ${adminId}:`, e.message);
        }
      }
    }
  } catch (e) {
    console.error('[LAU-001] cron:', e.message);
  } finally {
    corriendo = false;
  }
}

function iniciarCronLau() {
  console.log('[LAU-001] cron de resúmenes de Lau iniciado (7:00 · 12:00 · 17:45, hora Colombia)');
  setTimeout(verificar, 60 * 1000).unref?.();
  setInterval(verificar, INTERVALO_MS).unref?.();
}

module.exports = { iniciarCronLau, verificar };
