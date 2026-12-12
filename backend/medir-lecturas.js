/**
 * medir-lecturas.js — Control360
 * ------------------------------------------------------------------
 * Mide CUÁNTOS documentos tiene cada colección grande, para calcular
 * exactamente cuántas lecturas cuesta cada llamada del frontend.
 *
 * Usa count() de Firestore: cuesta 1 lectura por cada 1.000 documentos
 * contados, no 1 por documento. Contar 50.000 docs cuesta 50 lecturas.
 * O sea: este script es prácticamente gratis.
 *
 * Cómo se usa:
 *   1. Guardá este archivo dentro de la carpeta  backend/
 *   2. cd C:\Users\milen\control360-v2\backend
 *   3. node medir-lecturas.js
 * ------------------------------------------------------------------
 */

const admin = require('firebase-admin');
const serviceAccount = require('./serviceAccountKey.json');

if (!admin.apps.length) {
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
}
const db = admin.firestore();

// Colecciones que tocan los endpoints que el frontend consulta en bucle
const COLECCIONES = [
  'gestiones_cobranza',   // /cxc/gestiones/todas   — cada 60 s, SIN filtro de tenant
  'orders',               // /dashboards/admin y /alertas/*
  'movimientos',          // /dashboards/admin
  'egresos',              // /dashboards/admin
  'cajas',                // /dashboards/admin
  'products',             // /dashboards/admin
  'clients',              // /alertas/*
  'cxc',                  // /alertas/*
  'cotizaciones',
  'users',
];

// Endpoints que el frontend llama en bucle, con su frecuencia real
const POLLING = [
  { endpoint: '/api/dashboards/admin',    cadaSeg: 60,   origen: 'Dashboard.js:169',              lee: ['orders', 'cajas', 'movimientos', 'egresos', 'products'] },
  { endpoint: '/api/cxc/gestiones/todas', cadaSeg: 60,   origen: 'App.js:333 (todas las páginas)', lee: ['gestiones_cobranza'] },
  { endpoint: '/api/alertas/*',           cadaSeg: 300,  origen: 'CampanaAlertas.js:54',           lee: ['orders', 'clients', 'cxc'] },
  { endpoint: '/api/alertas/*',           cadaSeg: 300,  origen: 'PanelAlertasInteligentes.js:48', lee: ['orders', 'clients', 'cxc'] },
  { endpoint: '/api/anny/config + chats', cadaSeg: 30,   origen: 'VencimientosAnny.js:55',         lee: [] },
];

const fmt = (n) => n.toLocaleString('es-CO');

(async () => {
  console.log('\n═══ CONTEO DE DOCUMENTOS POR COLECCIÓN ═══\n');

  const totales = {};
  for (const nombre of COLECCIONES) {
    try {
      const snap = await db.collection(nombre).count().get();
      const n = snap.data().count;
      totales[nombre] = n;
      console.log(`  ${nombre.padEnd(22)} ${fmt(n).padStart(10)} documentos`);
    } catch (e) {
      totales[nombre] = 0;
      console.log(`  ${nombre.padEnd(22)} ${'—'.padStart(10)}  (${e.message.slice(0, 45)})`);
    }
  }

  console.log('\n═══ COSTO EN LECTURAS DEL POLLING DEL FRONTEND ═══');
  console.log('    (por CADA pestaña abierta, asumiendo 10 horas al día)\n');

  const HORAS = 10;
  let granTotal = 0;

  for (const p of POLLING) {
    const docsPorLlamada = p.lee.reduce((acc, c) => acc + (totales[c] || 0), 0);
    const llamadasDia = (HORAS * 3600) / p.cadaSeg;
    const lecturasDia = docsPorLlamada * llamadasDia;
    granTotal += lecturasDia;

    console.log(`  ${p.endpoint}`);
    console.log(`    origen        : ${p.origen}`);
    console.log(`    frecuencia    : cada ${p.cadaSeg} s  →  ${fmt(Math.round(llamadasDia))} llamadas/día`);
    console.log(`    docs x llamada: ${fmt(docsPorLlamada)}`);
    console.log(`    LECTURAS/DÍA  : ${fmt(Math.round(lecturasDia))}\n`);
  }

  console.log(`  ────────────────────────────────────────────`);
  console.log(`  TOTAL por pestaña abierta : ${fmt(Math.round(granTotal))} lecturas/día`);
  console.log(`  Con 3 pestañas abiertas   : ${fmt(Math.round(granTotal * 3))} lecturas/día`);

  const costoMes = ((granTotal * 3 * 30) / 100000) * 0.03;
  console.log(`\n  Costo estimado Firestore  : US$${costoMes.toFixed(2)} / mes (3 pestañas)`);
  console.log(`  (US$0,03 por cada 100.000 lecturas)\n`);

  process.exit(0);
})().catch((err) => {
  console.error('\n❌ Error:', err.message);
  process.exit(1);
});
