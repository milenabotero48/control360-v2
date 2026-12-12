// ============================================================
// Control360 — Órdenes que se COMPLETARON y volvieron a CxC
// Ubicación: backend/scripts/diagnostico-completada-a-cxc.js
// ------------------------------------------------------------
// EJECUTAR:
//   node backend\scripts\diagnostico-completada-a-cxc.js
//   node backend\scripts\diagnostico-completada-a-cxc.js iLc4V2z0UeyjhI653tMC
//
// Qué busca: el patrón "pagué en julio y siguió en cartera".
// Una orden que pasó a 'completada' y DESPUÉS volvió a 'cxc'.
// Para cada una compara el dinero declarado contra el dinero
// que de verdad entró a caja, y marca el descuadre.
//
// 100% READ-ONLY — no modifica NADA.
// ============================================================
require('dotenv').config();
require('../config/firebase');
const { db } = require('../config/firebase');

const fmt = (n) => '$' + (Number(n) || 0).toLocaleString('es-CO');
const iso = (v) => {
  if (!v) return '—';
  if (typeof v === 'string') return v;
  if (typeof v.toDate === 'function') { try { return v.toDate().toISOString(); } catch {} }
  if (v._seconds) return new Date(v._seconds * 1000).toISOString();
  if (v.seconds) return new Date(v.seconds * 1000).toISOString();
  return String(v);
};
const corta = (s) => (s || '—').toString().slice(0, 16).replace('T', ' ');

const TENANT = process.argv[2] || null;

(async () => {
  console.log('==========================================================');
  console.log('  COMPLETADA -> CxC  (pago que no cerro la deuda)');
  console.log('  Tenant:', TENANT || 'TODOS');
  console.log('==========================================================\n');

  let q = db.collection('orders');
  if (TENANT) q = q.where('adminId', '==', TENANT);
  const snap = await q.get();
  console.log('Ordenes revisadas:', snap.size, '\n');

  const sospechosas = [];

  snap.forEach(doc => {
    const o = doc.data();
    const h = Array.isArray(o.historialEstados) ? o.historialEstados : [];
    if (h.length < 2) return;
    // Buscar: un 'completada' seguido mas adelante por un 'cxc'
    let idxCompletada = -1;
    for (let i = 0; i < h.length; i++) {
      if (h[i].estado === 'completada' && idxCompletada === -1) idxCompletada = i;
      if (h[i].estado === 'cxc' && idxCompletada !== -1 && i > idxCompletada) {
        sospechosas.push({ id: doc.id, o, h, idxCompletada, idxCxc: i });
        return;
      }
    }
  });

  console.log('CON EL PATRON completada -> cxc:', sospechosas.length, '\n');

  let totalFaltante = 0;
  let totalSobrante = 0;

  for (const s of sospechosas) {
    const { id, o, h } = s;
    console.log('----------------------------------------------------------');
    console.log('ORDEN', o.numeroOrden, ' (id:', id + ')');
    console.log('  cliente:        ', o.clienteNombre || '—');
    console.log('  adminId:        ', o.adminId || '—');
    console.log('  estado actual:  ', o.estado);
    console.log('  total:          ', fmt(o.total));
    console.log('  montoPagado:    ', fmt(o.montoPagado), '| pagado:', o.pagado === true);
    console.log('  ingresadoCaja:  ', fmt(o.ingresadoCaja), '| dineroEnCaja:', o.dineroEnCaja === true);
    console.log('  cxcSaldo:       ', fmt(o.cxcSaldo), '| cxcEstado:', o.cxcEstado || '—');
    console.log('  formaPago:      ', o.formaPago || '—');

    console.log('  -- historial:');
    h.forEach(e => {
      const nota = (e.nota || e.notas || '').toString().slice(0, 70);
      console.log('     .', corta(iso(e.fecha)), (e.estado || '').padEnd(18), (e.usuarioNombre || '').slice(0, 28), nota ? '| ' + nota : '');
    });

    // Movimientos de caja reales
    const movSnap = await db.collection('movimientos').where('ordenId', '==', id).get();
    let sumaIngresos = 0, sumaEgresos = 0;
    console.log('  -- movimientos de caja (' + movSnap.size + '):');
    if (movSnap.empty) {
      console.log('     !! NINGUNO - el dinero nunca entro a una caja');
    }
    movSnap.forEach(m => {
      const d = m.data();
      const monto = Number(d.monto) || 0;
      if (d.tipo === 'ingreso') sumaIngresos += monto; else sumaEgresos += monto;
      console.log('     .', ('[' + d.tipo + ']').padEnd(10), fmt(monto).padStart(14),
        '| caja:', (d.cajaId || '—'),
        '|', corta(iso(d.createdAt)),
        d.pendienteAsignar ? '| PENDIENTE ASIGNAR' : '',
        d.esAnulacion ? '| ANULACION' : '');
    });

    const neto = sumaIngresos - sumaEgresos;
    const declarado = Number(o.montoPagado) || 0;
    const diff = neto - declarado;
    console.log('  -- CUADRE:');
    console.log('     en caja (neto): ', fmt(neto));
    console.log('     montoPagado:    ', fmt(declarado));
    if (Math.abs(diff) <= 1) {
      console.log('     OK - cuadra');
    } else if (diff < 0) {
      console.log('     !! FALTA EN CAJA:', fmt(Math.abs(diff)), '- la orden dice cobrada pero el dinero no esta');
      totalFaltante += Math.abs(diff);
    } else {
      console.log('     !! SOBRA EN CAJA:', fmt(diff), '- entro mas dinero del que la orden declara (posible doble ingreso)');
      totalSobrante += diff;
    }
    console.log('');
  }

  console.log('==========================================================');
  console.log('  RESUMEN');
  console.log('==========================================================');
  console.log('  Ordenes con el patron:', sospechosas.length);
  console.log('  TOTAL FALTANTE EN CAJA:', fmt(totalFaltante));
  console.log('  TOTAL SOBRANTE EN CAJA:', fmt(totalSobrante));
  console.log('\nDiagnostico terminado (no se modifico ningun dato).');
  process.exit(0);
})().catch(e => { console.error('ERROR:', e); process.exit(1); });
