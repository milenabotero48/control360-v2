// READ-ONLY · PILA-CAUSACION-002 — estado de la planilla PILA por mes.
// No modifica nada. Uso (desde la carpeta backend):
//   node scripts/diagnostico-pila.js            → todos los tenants con causación activa
//   node scripts/diagnostico-pila.js <adminId>  → un tenant
require('dotenv').config();
const { db } = require('../config/firebase');
const PL = require('../services/pasivoLaboral');
const fmt = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO');
const hoy = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });

(async () => {
  let ids = process.argv[2] ? [process.argv[2]] : [];
  if (!ids.length) {
    const cs = await db.collection('configuracion').where('causarSeguridadSocial', '==', true).get();
    ids = cs.docs.map(d => d.id);
  }
  for (const adminId of ids) {
    const cfg = (await db.collection('configuracion').doc(adminId).get()).data() || {};
    const [pv, eg] = await Promise.all([
      db.collection('provisiones_prestaciones').where('userId', '==', adminId).get(),
      db.collection('egresos').where('userId', '==', adminId).get(),
    ]);
    const provs = pv.docs.map(d => ({ id: d.id, ...d.data() }));
    const egresos = eg.docs.map(d => ({ id: d.id, ...d.data() }));
    console.log(`\n════ ${adminId} · causación SS: ${cfg.causarSeguridadSocial === true} · exonerada: ${cfg.empresaExoneradaAportes !== false}`);
    console.log('MES      ESTADO               RETENIDO     APORTES    SIN PREPARAR   ESTIMADO');
    for (const f of PL.resumenPeriodosPILA(provs, egresos, hoy, { soloPendientes: false })) {
      if (f.periodo < '2026-05') continue;
      console.log(f.periodo, f.estado.padEnd(18), fmt(f.retencionSaldo).padStart(11), fmt(f.patronalSaldo).padStart(11),
        fmt(f.patronalSinMarca).padStart(13), fmt(f.estimadoPlanilla).padStart(11));
    }
    console.log('PAGOS DE PILA / EGRESOS QUE PARECEN PILA (desde jun):');
    egresos.filter(e => String(e.fecha || '') >= '2026-06' && e.esComprobanteNomina !== true)
      .filter(e => e.tipo === 'pago_pila' || /pila|seguridad social|aportes|planilla/i.test(`${e.concepto || ''} ${e.notas || ''}`))
      .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)))
      .forEach(e => console.log(' ', e.numero, String(e.fecha).slice(0, 10), (e.tipo || e.categoria || '').padEnd(28),
        fmt(e.monto).padStart(11), e.estado === 'ANULADO' || e.anulado ? 'ANULADO' : '',
        e.tipo === 'pago_pila' ? `ret ${fmt(e.descargaRetencionEmpleado)} · aportes ${fmt(e.descargaAportesPatronales)} · gasto ${fmt(e.excedenteGasto)}` : ''));
  }
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
