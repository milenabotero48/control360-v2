// ============================================================
// Control360 — Anticipo de prima (cruce al causar)
// Ubicación: backend/services/anticipoPrima.js
// ✅ PRIMA-LEGAL-001
// ------------------------------------------------------------
// La prima de diciembre se paga el 20, antes de causar diciembre. Lo que
// se pagó por encima de lo ya provisionado queda en el pago como
// `anticipoPrima.pendiente`. Cada ruta que CAUSA provisiones (manual,
// retroactiva y, a futuro, la automática) usa este servicio para dar por
// pagada la prima del mes nuevo con ese anticipo.
//
// Las dos rutas de causación siguen duplicadas (deuda conocida); por eso
// el cruce vive aquí y no copiado en cada una.
// ============================================================
const { db, admin } = require('../config/firebase');
const PL = require('./pasivoLaboral');

/** Carga los pagos de prima con anticipo vivo y devuelve el cruzador. */
async function prepararCruzador(adminId) {
  const snap = await db.collection('pagos_prestaciones')
    .where('userId', '==', adminId).where('concepto', '==', 'prima').get();
  const pagos = snap.docs.map(d => ({ id: d.id, ...d.data() }));
  return PL.crearCruzadorAnticipos(pagos);
}

/**
 * Calcula el cruce para una provisión nueva y deja en el batch la
 * actualización de los pagos. Devuelve los campos a poner en la provisión.
 *
 * @returns {{ aplicadoPrima: number, cruceAnticipoPrima: Array }}
 */
function cruzarEnBatch(batch, cruzar, provisionRef, empleadoId, periodo, valorPrima) {
  const r = cruzar(empleadoId, periodo, valorPrima);
  const cruces = r.cruces.map(c => ({ pagoId: c.pagoId, provisionId: provisionRef.id, periodo, valor: c.valor }));
  for (const c of cruces) {
    batch.update(db.collection('pagos_prestaciones').doc(c.pagoId), {
      'anticipoPrima.pendiente': admin.firestore.FieldValue.increment(-c.valor),
      'anticipoPrima.cruces': admin.firestore.FieldValue.arrayUnion(c),
    });
  }
  return { aplicadoPrima: r.aplicar, cruceAnticipoPrima: cruces };
}

/** Al revertir una provisión, el anticipo que había cruzado vuelve a quedar pendiente. */
function devolverEnBatch(batch, provision) {
  for (const c of (provision?.cruceAnticipoPrima || [])) {
    batch.update(db.collection('pagos_prestaciones').doc(c.pagoId), {
      'anticipoPrima.pendiente': admin.firestore.FieldValue.increment(Number(c.valor) || 0),
      'anticipoPrima.cruces': admin.firestore.FieldValue.arrayRemove(c),
    });
  }
}

module.exports = { prepararCruzador, cruzarEnBatch, devolverEnBatch };
