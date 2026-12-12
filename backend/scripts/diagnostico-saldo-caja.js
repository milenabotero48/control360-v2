// READ-ONLY: desglose real de una caja por TIPO de movimiento.
// node backend\scripts\diagnostico-saldo-caja.js <cajaId>
require('dotenv').config();
require('../config/firebase');
const { db } = require('../config/firebase');
const fmt = (n) => '$' + (Number(n) || 0).toLocaleString('es-CO');
const CAJA = process.argv[2] || '4YuPCsuTpfEfPJ7Rlt6w';
(async () => {
  const c = await db.collection('cajas').doc(CAJA).get();
  if (!c.exists) { console.log('Caja no encontrada:', CAJA); process.exit(0); }
  const d = c.data();
  console.log('CAJA:', d.nombre || '(sin nombre)', '| id:', CAJA);
  console.log('campos de saldo en el documento:');
  Object.keys(d).filter(k => /saldo|inicial|apertura|base/i.test(k))
    .forEach(k => console.log('   ', k, '=', d[k]));
  const mv = await db.collection('movimientos').where('cajaId', '==', CAJA).get();
  const porTipo = {};
  mv.forEach(m => {
    const x = m.data();
    const t = x.tipo || '(sin tipo)';
    if (!porTipo[t]) porTipo[t] = { n: 0, suma: 0 };
    porTipo[t].n++;
    porTipo[t].suma += Number(x.monto) || 0;
  });
  console.log('\nmovimientos totales:', mv.size);
  console.log('DESGLOSE POR TIPO:');
  Object.entries(porTipo).sort((a,b) => b[1].suma - a[1].suma)
    .forEach(([t, v]) => console.log('   ', t.padEnd(22), 'n=' + String(v.n).padStart(4), fmt(v.suma).padStart(18)));
  const ing = (porTipo['ingreso'] || { suma: 0 }).suma;
  const egr = (porTipo['egreso'] || { suma: 0 }).suma;
  console.log('\nsolo ingreso - egreso:', fmt(ing - egr));
  console.log('saldo declarado:      ', fmt(d.saldo));
  console.log('\nNOTA: si hay tipos distintos de ingreso/egreso, el saldo del');
  console.log('sistema puede ser correcto y la resta de arriba no significar nada.');
  process.exit(0);
})().catch(e => { console.error('ERROR:', e.message); process.exit(1); });
