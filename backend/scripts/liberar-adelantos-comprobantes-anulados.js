// NOMINA-ANULAR-COMPROBANTE-001 · reparación de datos
// ─────────────────────────────────────────────────────────────────────────────
// Busca adelantos de nómina que quedaron "cruzados" contra un comprobante que
// después se anuló (antes de este fix la anulación no los liberaba), y los
// deja otra vez pendientes para que la siguiente nómina los descuente.
// También marca `anulado: true` en esos comprobantes anulados.
//
// SIMULA por defecto. No cambia nada hasta pasar --aplicar.
//   node scripts/liberar-adelantos-comprobantes-anulados.js             (todos los tenants)
//   node scripts/liberar-adelantos-comprobantes-anulados.js <adminId>
//   node scripts/liberar-adelantos-comprobantes-anulados.js --comprobante=EGR-0695 --aplicar
require('dotenv').config();
const { db, admin } = require('../config/firebase');
const fmt = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO');
const APLICAR = process.argv.includes('--aplicar');
// --comprobante=EGR-0695 (se puede repetir) → solo esos comprobantes anulados
const SOLO = process.argv.filter(a => a.startsWith('--comprobante='))
  .map(a => a.split('=')[1].trim().toUpperCase()).filter(Boolean);
const adminArg = process.argv.slice(2).find(a => !a.startsWith('--'));

(async () => {
  let q = db.collection('egresos').where('esComprobanteNomina', '==', true);
  if (adminArg) q = q.where('userId', '==', adminArg);
  const comps = (await q.get()).docs
    .filter(d => d.data().estado === 'ANULADO')
    .filter(d => SOLO.length === 0 || SOLO.includes(String(d.data().numero || '').toUpperCase()));
  if (APLICAR && SOLO.length === 0) {
    console.log('Por seguridad, --aplicar exige indicar los comprobantes: --comprobante=EGR-XXXX');
    process.exit(1);
  }
  console.log(`${APLICAR ? 'APLICANDO' : 'SIMULACIÓN'} · comprobantes de nómina anulados: ${comps.length}`);

  let liberados = 0, total = 0;
  for (const c of comps) {
    const cd = c.data();
    const ad = await db.collection('egresos').where('userId', '==', cd.userId)
      .where('cruzadoEnEgresoId', '==', c.id).get();
    const vivos = ad.docs.filter(d => d.data().cruzadoEnNomina === true);
    if (vivos.length === 0 && cd.anulado === true) continue;
    console.log(`\n${cd.numero} · ${cd.empleadoNombre || ''} · ${cd.periodoNomina?.desde || ''} a ${cd.periodoNomina?.hasta || ''} · tenant ${cd.userId}`);
    for (const d of vivos) {
      const a = d.data();
      const v = Number(a.totalPagar || a.monto) || 0;
      console.log(`   adelanto ${a.numero} · ${String(a.fecha || '').slice(0, 10)} · ${fmt(v)} → queda PENDIENTE`);
      liberados += 1; total += v;
    }
    if (!APLICAR) continue;
    const batch = db.batch();
    if (cd.anulado !== true) batch.update(c.ref, { anulado: true, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    for (const d of vivos) {
      batch.update(d.ref, {
        cruzadoEnNomina: false, cruzadoEnEgresoId: null, cruzadoEnEgresoNumero: null, cruzadoEn: null,
        liberadoPorAnulacionDe: cd.numero || c.id,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }
    await batch.commit();
    await db.collection('audit_logs').add({
      accion: 'ADELANTOS_LIBERADOS_REPARACION', modulo: 'empleados',
      descripcion: `Reparación NOMINA-ANULAR-COMPROBANTE-001: ${vivos.length} adelanto(s) liberados del comprobante anulado ${cd.numero}`,
      usuarioId: cd.userId, documento: cd.numero || c.id,
      datos: { comprobanteId: c.id, adelantos: vivos.map(d => d.data().numero || d.id) },
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
      fecha: new Date().toISOString()
    });
  }
  console.log(`\nTotal: ${liberados} adelanto(s) por ${fmt(total)}${APLICAR ? ' liberados.' : '. Nada cambió: corré con --aplicar.'}`);
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
