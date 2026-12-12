// READ-ONLY · AUDITORIA-CAJA-002 — todo lo que movió la caja entre dos fechas.
// No modifica nada. Sirve para explicar un faltante/sobrante: lista cada
// entrada y salida de efectivo, quién la registró, y cada edición, anulación
// o ajuste que quedó en la auditoría.
//
// Uso (desde backend):
//   node scripts/auditoria-caja-dias.js 2026-11-29 2026-11-30
//   node scripts/auditoria-caja-dias.js 2026-11-29 2026-11-30 <adminId>
require('dotenv').config();
const { db } = require('../config/firebase');

const [desde, hasta, adminArg] = process.argv.slice(2);
if (!/^\d{4}-\d{2}-\d{2}$/.test(desde || '') || !/^\d{4}-\d{2}-\d{2}$/.test(hasta || '')) {
  console.log('Uso: node scripts/auditoria-caja-dias.js AAAA-MM-DD AAAA-MM-DD [adminId]'); process.exit(1);
}
// Días completos en hora Colombia (UTC-5)
const ini = new Date(`${desde}T00:00:00-05:00`).getTime();
const fin = new Date(`${hasta}T23:59:59.999-05:00`).getTime();
const ms = (v) => {
  if (!v) return NaN;
  if (typeof v.toDate === 'function') return v.toDate().getTime();
  if (v._seconds) return v._seconds * 1000;
  return new Date(v).getTime();
};
const enRango = (v) => { const t = ms(v); return t >= ini && t <= fin; };
const hora = (v) => { const t = ms(v); return isNaN(t) ? '' : new Date(t).toLocaleString('es-CO', { timeZone: 'America/Bogota' }); };
const fmt = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO');
const SOSPECHOSAS = /EDITAD|ANULAD|ELIMINAD|CORREGID|AJUSTE|TRASLADO|HUERFANO|OTRO_INGRESO|REVERT|RECLASIF|CAJA_/;

(async () => {
  let cajasQ = db.collection('cajas');
  if (adminArg) cajasQ = cajasQ.where('userId', '==', adminArg);
  const cajas = (await cajasQ.get()).docs.map(d => ({ id: d.id, ...d.data() }));
  const nombreCaja = Object.fromEntries(cajas.map(c => [c.id, c.nombre || c.id]));
  const ids = new Set(cajas.map(c => c.id));
  const tenants = new Set(cajas.map(c => c.userId).filter(Boolean));

  console.log(`\n══ AUDITORÍA DE CAJA · ${desde} a ${hasta} (hora Colombia) ══`);
  console.log('Cajas:', cajas.map(c => `${c.nombre} [saldo hoy ${fmt(c.saldo)}]`).join(' · '));

  // 1. Movimientos de caja
  const movs = [];
  for (const t of tenants) {
    const s = await db.collection('movimientos').where('userId', '==', t).get();
    s.forEach(d => { const m = d.data(); if (ids.has(m.cajaId) && enRango(m.createdAt || m.fecha)) movs.push({ id: d.id, ...m }); });
  }
  movs.sort((a, b) => ms(a.createdAt || a.fecha) - ms(b.createdAt || b.fecha));
  console.log(`\n1) MOVIMIENTOS (${movs.length})  hora | caja | tipo | monto | concepto | ref | registró`);
  const porCaja = {};
  for (const m of movs) {
    const signo = m.tipo === 'ingreso' ? 1 : m.tipo === 'egreso' ? -1 : 0;
    porCaja[m.cajaId] = (porCaja[m.cajaId] || 0) + signo * (Number(m.monto) || 0);
    console.log(' ', hora(m.createdAt || m.fecha), '|', (nombreCaja[m.cajaId] || m.cajaId).padEnd(18), '|',
      String(m.tipo || '').padEnd(10), '|', fmt(m.monto).padStart(10), '|', String(m.concepto || '').slice(0, 55), '|',
      m.referencia || '', '|', m.creadoPor || m.usuarioNombre || '');
  }
  console.log('   Neto del período por caja:', Object.entries(porCaja).map(([c, v]) => `${nombreCaja[c] || c}: ${fmt(v)}`).join(' · ') || '—');

  // 2. Egresos creados o pagados en el período (incluye los de montos pequeños)
  console.log('\n2) EGRESOS DEL PERÍODO  hora creado | número | estado | forma | caja | monto | concepto | creó');
  for (const t of tenants) {
    const s = await db.collection('egresos').where('userId', '==', t).get();
    s.docs.map(d => d.data())
      .filter(e => enRango(e.createdAt) || enRango(e.fechaPago) || String(e.fecha || '').slice(0, 10) >= desde && String(e.fecha || '').slice(0, 10) <= hasta)
      .sort((a, b) => ms(a.createdAt) - ms(b.createdAt))
      .forEach(e => console.log(' ', hora(e.createdAt), '|', e.numero, '|', e.estado, '|', e.formaPago || '', '|',
        nombreCaja[e.cajaId] || e.cajaId || '', '|', fmt(e.totalPagar || e.monto), '|', String(e.concepto || '').slice(0, 50), '|', e.creadoPor || ''));
  }

  // 3. Órdenes / ventas cobradas en el período
  console.log('\n3) ÓRDENES COBRADAS  fecha pago | orden | cliente | forma | total | pagado | estado | cobró');
  for (const t of tenants) {
    const s = await db.collection('orders').where('adminId', '==', t).get();
    s.docs.map(d => d.data())
      .filter(o => enRango(o.fechaPago) || enRango(o.updatedAt) && o.pagado === true)
      .sort((a, b) => ms(a.fechaPago) - ms(b.fechaPago))
      .forEach(o => console.log(' ', hora(o.fechaPago), '|', o.numeroOrden, '|', String(o.clienteNombre || '').slice(0, 25), '|',
        o.formaPago || '', '|', fmt(o.total), '|', o.pagado === true ? 'sí' : 'no', '|', o.estado || '', '|',
        o.pagadoPorNombre || o.pagoRegistradoPorNombre || ''));
  }

  // 3b. Órdenes ANULADAS en el período: si se cobraron en efectivo y luego se
  // anularon, la plata pudo quedar por fuera de la caja.
  console.log('\n3b) ÓRDENES ANULADAS EN EL PERÍODO  orden | cliente | forma | total | ¿estaba pagada? | anuló | motivo');
  for (const t of tenants) {
    const s = await db.collection('orders').where('adminId', '==', t).where('estado', '==', 'anulada').get();
    s.docs.map(d => d.data())
      .filter(o => enRango(o.anuladaEn || o.fechaAnulacion || o.updatedAt))
      .forEach(o => console.log(' ', o.numeroOrden, '|', String(o.clienteNombre || '').slice(0, 25), '|', o.formaPago || '', '|',
        fmt(o.total), '|', o.pagado === true ? 'SÍ ⚠️' : 'no', '|', o.anuladaPorNombre || o.anuladoPor || '', '|',
        String(o.motivoAnulacion || '').slice(0, 60)));
  }

  // 4. Auditoría: ediciones, anulaciones, traslados, ajustes
  console.log('\n4) AUDITORÍA (ediciones, anulaciones, traslados, ajustes)  hora | acción | usuario | descripción');
  const logs = await db.collection('audit_logs')
    .where('fecha', '>=', new Date(ini).toISOString())
    .where('fecha', '<=', new Date(fin).toISOString()).get();
  // Usuarios del tenant (para no mezclar suscriptores cuando se pasa adminId)
  const usuariosTenant = new Set([...tenants]);
  const nombresTenant = new Set();
  if (adminArg) {
    for (const campo of ['adminId', 'creadoPor']) {
      try {
        const us = await db.collection('users').where(campo, '==', adminArg).get();
        us.forEach(d => { usuariosTenant.add(d.id); const u = d.data(); if (u.nombre) nombresTenant.add(u.nombre); if (u.email) nombresTenant.add(u.email); });
      } catch (e) { /* campo inexistente */ }
    }
  }
  logs.docs.map(d => d.data())
    .filter(l => adminArg
      ? (usuariosTenant.has(l.usuarioId) || nombresTenant.has(l.usuarioNombre))
      : (tenants.size === 0 || !l.usuarioId || tenants.has(l.usuarioId) || SOSPECHOSAS.test(String(l.accion || ''))))
    .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)))
    .forEach(l => {
      const marca = SOSPECHOSAS.test(String(l.accion || '')) ? '⚠️ ' : '   ';
      console.log(marca, hora(l.fecha), '|', l.accion, '|', l.usuarioNombre || '', '|', String(l.descripcion || '').slice(0, 110));
      if (l.accion === 'CAJA_EDITADA' && l.datos && l.datos.saldo !== undefined) {
        console.log('       ⚠️ SALDO DE CAJA CAMBIADO A MANO →', fmt(l.datos.saldo));
      }
    });
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
