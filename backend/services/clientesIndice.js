// ============================================================
// Control360 — Índice de búsqueda de clientes en memoria
// Ubicación: backend/services/clientesIndice.js
// ------------------------------------------------------------
// ✅ LECTURAS-002 (2026-12-02)
//
// POR QUÉ EXISTE
// GET /api/clients?buscar= leía TODOS los clientes activos del tenant en cada
// búsqueda (NuevaOrden, Cotizaciones, Clientes). Con ~16.000 clientes, cada
// búsqueda costaba ~16.000 lecturas; varias por cada orden creada.
//
// CÓMO FUNCIONA
//  · Por tenant se guarda un índice liviano (id + campos de búsqueda/filtro),
//    construido con .select() en una sola pasada. Vive 30 min.
//  · La búsqueda filtra sobre el índice y luego trae SOLO los documentos que
//    coinciden (getAll, máx. `limite`) → ~100 lecturas en vez de ~16.000.
//  · Todo punto que crea/edita/desactiva/borra/importa clientes llama
//    invalidar(adminId).
//  · Red de seguridad: si la búsqueda no encuentra nada y el índice tiene más
//    de 60 s, se reconstruye UNA vez y se reintenta (como máximo una vez cada
//    2 min por tenant). Así un cliente creado por una vía no conectada no
//    queda invisible.
//
// MISMO RESULTADO que la consulta anterior: mismos filtros (adminId,
// empresaId, activo == true salvo 'todos'), mismo orden (id de documento),
// misma comparación de texto, mismo recorte a `limite`.
// ============================================================
const { db } = require('../config/firebase');

const TTL_MS = 30 * 60 * 1000;
const EDAD_MIN_RECONSTRUIR_MS = 60 * 1000;
const PAUSA_RECONSTRUIR_MS = 2 * 60 * 1000;

const CAMPOS = ['nombre', 'nit', 'celular', 'email', 'emailLegal', 'empresaId', 'activo'];
const CACHE = new Map(); // adminId → { filas, creado, expira, ultimaReconstruccion }

async function construir(adminId) {
  const snap = await db.collection('clients').where('adminId', '==', adminId).select(...CAMPOS).get();
  const filas = snap.docs.map(d => {
    const c = d.data();
    return {
      id: d.id,
      nombreU: (c.nombre || '').toString().toUpperCase(),
      nit: c.nit != null ? c.nit.toString() : '',
      celular: c.celular != null ? c.celular.toString() : '',
      email: (c.email || '').toString().toLowerCase(),
      emailLegal: (c.emailLegal || '').toString().toLowerCase(),
      empresaId: c.empresaId || null,
      activo: c.activo,
    };
  });
  const ahora = Date.now();
  const previo = CACHE.get(adminId);
  const entrada = { filas, creado: ahora, expira: ahora + TTL_MS, ultimaReconstruccion: previo?.ultimaReconstruccion || 0 };
  CACHE.set(adminId, entrada);
  return entrada;
}

async function obtener(adminId) {
  const e = CACHE.get(adminId);
  if (e && e.expira > Date.now()) return e;
  return construir(adminId);
}

function invalidar(adminId) {
  if (adminId) CACHE.delete(adminId);
}

function filtrar(filas, { buscar, empresaId, incluirInactivos }) {
  const term = buscar.toUpperCase();
  const termL = buscar.toLowerCase();
  return filas.filter(c =>
    (!empresaId || c.empresaId === empresaId) &&
    (incluirInactivos || c.activo === true) &&
    (c.nombreU.includes(term) || c.nit.includes(buscar) || c.celular.includes(buscar) ||
     c.email.includes(termL) || c.emailLegal.includes(termL))
  );
}

/**
 * Busca clientes del tenant. Devuelve los documentos completos (máx. limite).
 */
async function buscar(adminId, { buscar: texto, empresaId = null, incluirInactivos = false, limite = 100 }) {
  let entrada = await obtener(adminId);
  let ids = filtrar(entrada.filas, { buscar: texto, empresaId, incluirInactivos });

  if (!ids.length) {
    const ahora = Date.now();
    if (ahora - entrada.creado > EDAD_MIN_RECONSTRUIR_MS && ahora - (entrada.ultimaReconstruccion || 0) > PAUSA_RECONSTRUIR_MS) {
      entrada = await construir(adminId);
      entrada.ultimaReconstruccion = ahora;
      ids = filtrar(entrada.filas, { buscar: texto, empresaId, incluirInactivos });
    }
  }

  ids = ids.slice(0, Number(limite) || 100);
  if (!ids.length) return [];
  const docs = await db.getAll(...ids.map(c => db.collection('clients').doc(c.id)));
  return docs.filter(d => d.exists).map(d => ({ id: d.id, ...d.data() }));
}

module.exports = { buscar, invalidar, TTL_MS };
