// ============================================================
// Control360 — Emparejar los equipos de una orden con los vencimientos
// Ubicación: backend/services/vencimientosEmparejar.js
// ------------------------------------------------------------
// ✅ CIERRE-POR-EQUIPO-001 (2026-12-10)
//
// PROBLEMA: al crear una orden, cerrarCiclosAnteriores cerraba TODOS los
// vencimientos pendientes del cliente hasta el mes de la orden, sin mirar qué
// equipos trajo. Un cliente con equipos de noviembre y de diciembre que en
// diciembre trae solo los de noviembre quedaba con TODO cerrado, y los de
// diciembre —que siguen vencidos— salían del radar.
//
// REGLA (definida por Milena):
//   · Si hay datos de equipo, se cierra por TIPO y CANTIDAD, del más antiguo
//     al más reciente. Lo que no se emparejó sigue vencido.
//   · Si no hay datos (la base arrancó en agosto 2026 y muchos clientes se
//     cargaron sin detalle, o la orden dice algo genérico), se mantiene la
//     regla anterior: se cierra lo pendiente del cliente. La base se va
//     completando con cada servicio.
//   · Puente hacia la Fase 2 (activos con QR): cuando el equipo tenga QR el
//     cierre será exacto por activo; esto queda para los que no lo tengan.
//
// Módulo PURO (sin Firestore): lo usan el cierre al crear la orden
// (vencimientosService) y se puede probar sin base de datos.
// ============================================================

const GENERICO = '__GENERICO__';

// Misma normalización que routes/vencimientos.js (claveEquipo de precios):
// "Extintor ABC 10 LBS" y "RECARGA ABC 10 lb" → "ABC 10 LB".
// Si se cambia allá, cambiarla aquí también.
const claveEquipo = (desc) => {
  let t = String(desc || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toUpperCase();
  t = t.replace(/[^A-Z0-9]+/g, ' ');
  t = t.replace(/(\d)([A-Z])/g, '$1 $2').replace(/([A-Z])(\d)/g, '$1 $2');
  t = t.replace(/\b(?:LIBRAS?|LBS)\b/g, 'LB').replace(/\b(?:KILOS?|KGS)\b/g, 'KG');
  t = t.replace(/\b(?:EXTINTOR(?:ES)?|RECARGAS?|MANTENIMIENTOS?|DE|DEL|EL|LA)\b/g, ' ');
  t = t.replace(/\b0+(\d)/g, '$1');
  t = t.replace(/\b0\s*(?:LB|KG)\b/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  return t || GENERICO;
};

// "ABC 10 LB" ⊂ "ABC 10 LB POLVO QUIMICO" (palabra por palabra, no por
// letras: "ABC 10 LB" NO está dentro de "ABC 100 LB").
const esSubconjunto = (a, b) => {
  const A = a.split(' ');
  const B = new Set(b.split(' '));
  return A.every(x => B.has(x));
};
const compatibles = (k1, k2) => k1 === k2 || esSubconjunto(k1, k2) || esSubconjunto(k2, k1);

/**
 * @param {Array<{descripcion:string,cantidad:number}>} equiposOrden
 * @param {Array<{id:string,descripcionEquipo:string,cantidad:number,fechaVencimiento:string}>} pendientes
 * @returns {{ modo:'cliente'|'equipo', cerrar:string[], parciales:Array<{id:string,atendidos:number,restante:number}>, sinEmparejar:string[] }}
 */
const emparejarOrden = (equiposOrden = [], pendientes = []) => {
  const pend = [...pendientes]
    .map(p => ({
      id: p.id,
      clave: claveEquipo(p.descripcionEquipo),
      cant: Math.max(1, Number(p.cantidad) || 1),
      restante: Math.max(1, Number(p.cantidad) || 1),
      fecha: String(p.fechaVencimiento || ''),
    }))
    .sort((a, b) => a.fecha.localeCompare(b.fecha) || a.id.localeCompare(b.id)); // más antiguo primero

  const orden = (equiposOrden || []).map(e => ({
    clave: claveEquipo(e.descripcion),
    restante: Math.max(1, Number(e.cantidad) || 1),
  }));

  if (!pend.length) return { modo: 'equipo', cerrar: [], parciales: [], sinEmparejar: [] };

  // Sin datos de un lado o del otro → regla anterior: se cierra lo del cliente.
  const ordenGenerica = !orden.length || orden.every(o => o.clave === GENERICO);
  const pendGenericos = pend.every(p => p.clave === GENERICO);
  if (ordenGenerica || pendGenericos) {
    return { modo: 'cliente', cerrar: pend.map(p => p.id), parciales: [], sinEmparejar: [] };
  }

  const consumir = (o, filtro) => {
    for (const p of pend) {
      if (!o.restante) return;
      if (!p.restante || !filtro(p)) continue;
      const n = Math.min(o.restante, p.restante);
      o.restante -= n;
      p.restante -= n;
    }
  };

  const especificos = orden.filter(o => o.clave !== GENERICO);
  const genericos = orden.filter(o => o.clave === GENERICO);

  // A. Mismo equipo exacto
  especificos.forEach(o => consumir(o, p => p.clave !== GENERICO && p.clave === o.clave));
  // B. Mismo equipo con descripción más o menos completa
  especificos.forEach(o => consumir(o, p => p.clave !== GENERICO && compatibles(p.clave, o.clave)));
  // C. Un equipo de la orden que no coincide con ningún pendiente cubre
  //    pendientes SIN detalle (pudo ser ese), nunca uno de otro tipo conocido.
  especificos.forEach(o => consumir(o, p => p.clave === GENERICO));
  // D. Ítems genéricos de la orden ("Recarga") cubren por cantidad, más antiguo primero
  genericos.forEach(o => consumir(o, () => true));

  const cerrar = [], parciales = [], sinEmparejar = [];
  pend.forEach(p => {
    if (p.restante === 0) cerrar.push(p.id);
    else if (p.restante < p.cant) parciales.push({ id: p.id, atendidos: p.cant - p.restante, restante: p.restante });
    else sinEmparejar.push(p.id);
  });
  return { modo: 'equipo', cerrar, parciales, sinEmparejar };
};

module.exports = { GENERICO, claveEquipo, emparejarOrden };
