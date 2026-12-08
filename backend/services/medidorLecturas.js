// ============================================================
// Control360 — Medidor de lecturas de Firestore por ruta y empresa
// Ubicación: backend/services/medidorLecturas.js
// ✅ LECTURAS-MEDIDOR-001 (2026-12-08)
// ============================================================
// POR QUÉ EXISTE
// ------------------------------------------------------------
// La consola de Firebase dice CUÁNTO se lee, no QUIÉN lo lee. Hasta hoy
// cada paquete de optimización se decidió leyendo código y estimando.
// Este medidor cuenta los documentos que devuelve cada consulta y los
// atribuye a la ruta HTTP y a la empresa (adminId) que la pidió.
//
// CÓMO FUNCIONA
//   · Envuelve Query.get, Firestore.getAll (cubre doc.get) y
//     AggregateQuery.get (count). No cambia ninguna respuesta.
//   · AsyncLocalStorage lleva la petición en curso hasta la consulta, así
//     la lectura sabe de qué ruta viene aunque ocurra en un servicio.
//   · Lo que corre fuera de una petición (crons) se anota como "(proceso)".
//   · Acumula en memoria y cada 10 min suma (increment) en
//     metricas_lecturas/{YYYY-MM-DD} → 1 escritura cada 10 min.
//   · Cada volcado deja en el log de Railway las 8 rutas más pesadas,
//     buscable por la etiqueta [LECTURAS-MEDIDOR].
//
// LÍMITES CONOCIDOS
//   · Las lecturas dentro de transacciones (tx.get) no se cuentan.
//   · Es un estimado fiel, no la factura: Firestore cobra 1 lectura por
//     consulta vacía y 1 por cada 1.000 en count(); aquí se replica eso.
//   · Si Railway reinicia, se pierde lo acumulado desde el último volcado
//     (máx. 10 min).
// Ver: node scripts/ver-lecturas.js [YYYY-MM-DD]
// ============================================================

const { AsyncLocalStorage } = require('async_hooks');
const admin = require('firebase-admin');

const als = new AsyncLocalStorage();
const VOLCADO_MS = 10 * 60 * 1000;
const COLECCION = 'metricas_lecturas';

let acumulado = new Map(); // `${fecha}|${adminId}|${ruta}` → { lecturas, consultas }
let instalado = false;
let dbRef = null;

const fechaCO = () => new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit'
}).format(new Date());

// Ruta normalizada: /api/orders/:id en vez de /api/orders/abc123 para que
// no haya una fila por cada documento.
const rutaDe = (req) => {
  if (!req) return '(proceso)';
  const patron = req.route && req.route.path ? `${req.baseUrl || ''}${req.route.path}` : (req.baseUrl || req.path || '');
  return `${req.method} ${patron || '(sin ruta)'}`;
};

const anotar = (lecturas) => {
  try {
    const req = als.getStore();
    const adminId = (req && (req.adminId || req.user?.uid || req.user?.id)) || '-';
    const clave = `${fechaCO()}|${adminId}|${rutaDe(req)}`;
    const e = acumulado.get(clave) || { lecturas: 0, consultas: 0 };
    e.lecturas += lecturas;
    e.consultas += 1;
    acumulado.set(clave, e);
  } catch { /* el medidor nunca rompe una consulta */ }
};

// Las claves de mapas en Firestore no admiten bien "/" ni "." en rutas de
// campo; se guardan como objeto anidado con la ruta saneada.
const sanear = (s) => String(s).replace(/[./[\]*~`]/g, '_');

async function volcar() {
  if (!dbRef || acumulado.size === 0) return;
  const lote = acumulado;
  acumulado = new Map();
  const porFecha = {};
  for (const [clave, v] of lote) {
    const [fecha, adminId, ruta] = clave.split('|');
    porFecha[fecha] = porFecha[fecha] || { total: 0, filas: [] };
    porFecha[fecha].total += v.lecturas;
    porFecha[fecha].filas.push({ adminId, ruta, ...v });
  }
  const inc = admin.firestore.FieldValue.increment;
  for (const [fecha, { total, filas }] of Object.entries(porFecha)) {
    const porRuta = {};
    const porEmpresa = {};
    for (const f of filas) {
      const kr = sanear(f.ruta);
      const ke = sanear(f.adminId);
      porRuta[kr] = porRuta[kr] || { ruta: f.ruta, _l: 0, _c: 0 };
      porRuta[kr]._l += f.lecturas;
      porRuta[kr]._c += f.consultas;
      porEmpresa[ke] = porEmpresa[ke] || { total: 0, rutas: {} };
      porEmpresa[ke].total += f.lecturas;
      porEmpresa[ke].rutas[kr] = (porEmpresa[ke].rutas[kr] || 0) + f.lecturas;
    }
    const doc = { fecha, total: inc(total), actualizadoEn: new Date().toISOString(), porRuta: {}, porEmpresa: {} };
    for (const [k, v] of Object.entries(porRuta)) {
      doc.porRuta[k] = { ruta: v.ruta, lecturas: inc(v._l), consultas: inc(v._c) };
    }
    for (const [k, v] of Object.entries(porEmpresa)) {
      const rutas = {};
      for (const [kr, n] of Object.entries(v.rutas)) rutas[kr] = inc(n);
      doc.porEmpresa[k] = { total: inc(v.total), rutas };
    }
    try {
      await dbRef.collection(COLECCION).doc(fecha).set(doc, { merge: true });
    } catch (e) {
      console.warn('[LECTURAS-MEDIDOR] no se pudo guardar el volcado:', e.message);
    }
    const top = Object.values(porRuta).sort((a, b) => b._l - a._l).slice(0, 8)
      .map(r => `${r.ruta}=${r._l}`).join(' · ');
    console.log(`[LECTURAS-MEDIDOR] ${fecha} últimos 10 min: ${total} lecturas · ${top}`);
  }
}

// ─── Instalación ────────────────────────────────────────────────────────────
function instalar(db) {
  if (instalado) return;
  instalado = true;
  dbRef = db;
  const F = admin.firestore;

  const getQuery = F.Query.prototype.get;
  F.Query.prototype.get = async function (...args) {
    const snap = await getQuery.apply(this, args);
    anotar(Math.max(1, snap.size || 0));
    return snap;
  };

  const getAll = F.Firestore.prototype.getAll;
  F.Firestore.prototype.getAll = async function (...args) {
    const docs = await getAll.apply(this, args);
    anotar(Math.max(1, Array.isArray(docs) ? docs.length : 1));
    return docs;
  };

  try {
    const AggProto = Object.getPrototypeOf(db.collection('_medidor').count());
    const getAgg = AggProto.get;
    AggProto.get = async function (...args) {
      const snap = await getAgg.apply(this, args);
      let n = 0;
      try { n = Number(snap.data().count) || 0; } catch { /* otra agregación */ }
      anotar(Math.max(1, Math.ceil(n / 1000)));
      return snap;
    };
  } catch (e) {
    console.warn('[LECTURAS-MEDIDOR] count() no se mide:', e.message);
  }

  setInterval(() => { volcar().catch(() => {}); }, VOLCADO_MS).unref();
  console.log('[LECTURAS-MEDIDOR] instalado');
}

// Middleware: va ANTES de las rutas en server.js.
const middleware = (req, res, next) => als.run(req, next);

module.exports = { instalar, middleware, volcar, _als: als, _acumulado: () => acumulado };
