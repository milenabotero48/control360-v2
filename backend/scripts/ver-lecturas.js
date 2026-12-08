// ============================================================
// Control360 — Reporte del medidor de lecturas
// Ubicación: backend/scripts/ver-lecturas.js
// ✅ LECTURAS-MEDIDOR-001 (2026-12-08)
// ------------------------------------------------------------
// EJECUTAR (solo lectura, desde la carpeta backend):
//   node scripts/ver-lecturas.js              → hoy (hora Colombia)
//   node scripts/ver-lecturas.js 2026-12-09   → un día
//   node scripts/ver-lecturas.js 2026-12-09 2026-12-12 → rango
//
// Muestra: total del día, las rutas que más leen y cuánto lee cada
// empresa (suscriptor). Los datos los escribe services/medidorLecturas.js
// cada 10 minutos en metricas_lecturas/{fecha}.
// ============================================================
require('dotenv').config();
const { db } = require('../config/firebase');

const hoyCO = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(new Date());

const fechasEntre = (a, b) => {
  const out = [];
  const d = new Date(`${a}T12:00:00Z`);
  const fin = new Date(`${b}T12:00:00Z`);
  while (d <= fin) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); }
  return out;
};

const fmt = (n) => Number(n || 0).toLocaleString('es-CO');

(async () => {
  const desde = process.argv[2] || hoyCO();
  const hasta = process.argv[3] || desde;
  const fechas = fechasEntre(desde, hasta);

  const porRuta = {};
  const porEmpresa = {};
  let total = 0;
  for (const f of fechas) {
    const doc = await db.collection('metricas_lecturas').doc(f).get();
    if (!doc.exists) { console.log(`${f}: sin datos`); continue; }
    const d = doc.data();
    console.log(`${f}: ${fmt(d.total)} lecturas (actualizado ${d.actualizadoEn || '?'})`);
    total += Number(d.total) || 0;
    for (const v of Object.values(d.porRuta || {})) {
      porRuta[v.ruta] = porRuta[v.ruta] || { lecturas: 0, consultas: 0 };
      porRuta[v.ruta].lecturas += Number(v.lecturas) || 0;
      porRuta[v.ruta].consultas += Number(v.consultas) || 0;
    }
    for (const [adminId, v] of Object.entries(d.porEmpresa || {})) {
      porEmpresa[adminId] = (porEmpresa[adminId] || 0) + (Number(v.total) || 0);
    }
  }
  if (!total) { console.log('\nNo hay lecturas registradas en ese rango.'); process.exit(0); }

  console.log(`\nTOTAL: ${fmt(total)} lecturas\n`);
  console.log('RUTAS QUE MÁS LEEN');
  Object.entries(porRuta).sort((a, b) => b[1].lecturas - a[1].lecturas).slice(0, 25)
    .forEach(([ruta, v], i) => {
      const pct = (v.lecturas / total * 100).toFixed(1);
      const prom = v.consultas ? Math.round(v.lecturas / v.consultas) : 0;
      console.log(`${String(i + 1).padStart(2)}. ${pct.padStart(5)}%  ${fmt(v.lecturas).padStart(12)}  (${fmt(v.consultas)} consultas, ~${fmt(prom)} docs c/u)  ${ruta}`);
    });

  console.log('\nLECTURAS POR EMPRESA');
  const ids = Object.keys(porEmpresa);
  const nombres = {};
  await Promise.all(ids.filter(id => id !== '-').map(async (id) => {
    try {
      const u = await db.collection('users').doc(id).get();
      const x = u.exists ? u.data() : {};
      nombres[id] = x.empresa || x.nombreEmpresa || x.nombre || x.email || id;
    } catch { nombres[id] = id; }
  }));
  Object.entries(porEmpresa).sort((a, b) => b[1] - a[1]).forEach(([id, n]) => {
    const pct = (n / total * 100).toFixed(1);
    console.log(`${pct.padStart(5)}%  ${fmt(n).padStart(12)}  ${id === '-' ? '(procesos automáticos / sin sesión)' : nombres[id]}`);
  });
  process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
