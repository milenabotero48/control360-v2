// ============================================================
// Control360 — Lau · configuración de alertas por suscriptor
// Ubicación: backend/services/lau/config.js
// ✅ LAU-001 (Fase 1)
// ------------------------------------------------------------
// Umbrales por defecto = los de la hoja "Alertas de Lau por rol".
// Cada suscriptor puede sobrescribirlos en lau_config/{adminId}:
//   { alertas: { TIPO: { activa: bool, umbral: number } } }
// Sin documento, aplican estos valores. Una clave desconocida en
// el documento se ignora: el catálogo vive aquí, no en Firestore.
// ============================================================
const { db } = require('../../config/firebase');

// ─── Catálogo de alertas de Lau ─────────────────────────────────────────────
//   umbral   · número que el Admin puede ajustar (null = no aplica)
//   unidad   · cómo se lee el umbral en pantalla
//   roles    · quién la recibe
//   momento  · en qué resumen aparece: manana | cierre | mediodia
//   soloLunes· true → solo en el resumen del lunes
const CATALOGO = {
  // ── Gerente (resumen ejecutivo: decisión de Milena, solo el rol Admin) ──
  VENTAS_DIA:            { umbral: null,     unidad: '',                       roles: ['admin'], momento: 'cierre' },
  VENTAS_CREDITO:        { umbral: 30,       unidad: '% de las ventas del mes', roles: ['admin'], momento: 'cierre' },
  SALDOS_CAJAS:          { umbral: null,     unidad: '',                       roles: ['admin'], momento: 'cierre' },
  CARTERA_VENCIDA:       { umbral: 15,       unidad: 'días de mora',           roles: ['admin'], momento: 'manana' },
  CARTERA_REPRESADA:     { umbral: 10000000, unidad: 'COP vencidos',           roles: ['admin'], momento: 'manana', soloLunes: true },
  COBRANZA_SIN_GESTION:  { umbral: 7,        unidad: 'días sin gestión',       roles: ['admin', 'comercial'], momento: 'manana' },
  GASTOS_MES:            { umbral: 15,       unidad: '% de aumento',           roles: ['admin'], momento: 'manana', soloLunes: true },
  ORDENES_SIN_FACTURAR:  { umbral: 2,        unidad: 'días sin factura',       roles: ['admin'], momento: 'manana' },
  RECORDATORIOS_NOMINA:  { umbral: null,     unidad: '',                       roles: ['admin'], momento: 'manana' },
  LLAMADAS_BAJO_META:    { umbral: 50,       unidad: '% de la meta',           roles: ['admin', 'comercial'], momento: 'mediodia' },
  // ── Taller ──
  EQUIPOS_SIN_RECIBIR:   { umbral: 4,        unidad: 'horas',                  roles: ['admin', 'taller'], momento: 'manana' },
  // ── Comercial ──
  ORDENES_REPRESADAS:    { umbral: 2,        unidad: 'días sin avanzar',       roles: ['comercial'], momento: 'manana' },
  // ── Mensajero ──
  RUTA_DEL_DIA:          { umbral: null,     unidad: '',                       roles: ['mensajero'], momento: 'manana' },
  RUTA_SIN_GESTIONAR:    { umbral: 1,        unidad: 'órdenes pendientes',     roles: ['mensajero'], momento: 'cierre' },
  // ── Tesorería ──
  PROVISIONALES:         { umbral: 2,        unidad: 'días sin legalizar',     roles: ['admin', 'tesoreria'], momento: 'manana' },
};

// Alertas del motor existente (alertasService.js) que Lau incluye en
// sus resúmenes. No se recalculan aquí: se leen de su caché.
const EXISTENTES = {
  TALLER_ATORADO:     { roles: ['admin', 'taller'], momento: 'manana' },
  DEFECTO_RESPONDIDO: { roles: ['admin', 'taller'], momento: 'manana' },
  PAGO_PENDIENTE:     { roles: ['admin', 'tesoreria'], momento: 'manana' },
  PRESTAMO_VIEJO:     { roles: ['admin'], momento: 'manana' },
  FOTOS_FALTANTES:    { roles: ['admin', 'mensajero'], momento: 'cierre' },
  CLIENTE_FUGANDOSE:  { roles: ['admin'], momento: 'manana', soloLunes: true },
};

const ROLES_LAU = ['admin', 'tesoreria', 'comercial', 'taller', 'mensajero'];

// ─── Caché corta: la configuración casi nunca cambia ────────────────────────
const CACHE = new Map();
const TTL_MS = 5 * 60 * 1000;

async function obtenerConfig(adminId) {
  const c = CACHE.get(adminId);
  if (c && c.exp > Date.now()) return c.valor;

  let guardado = {};
  try {
    const doc = await db.collection('lau_config').doc(adminId).get();
    guardado = doc.exists ? (doc.data()?.alertas || {}) : {};
  } catch (e) {
    console.error('[LAU-001] config: lectura falló, se usan valores por defecto:', e.message);
  }

  const valor = {};
  for (const [tipo, def] of Object.entries(CATALOGO)) {
    const g = guardado[tipo] || {};
    const umbral = def.umbral === null ? null
      : (Number.isFinite(Number(g.umbral)) && Number(g.umbral) >= 0 ? Number(g.umbral) : def.umbral);
    valor[tipo] = { ...def, activa: g.activa !== false, umbral };
  }
  CACHE.set(adminId, { valor, exp: Date.now() + TTL_MS });
  return valor;
}

// Solo acepta claves del catálogo y números válidos. Devuelve lo guardado.
async function guardarConfig(adminId, cambios = {}, usuario = {}) {
  const limpio = {};
  for (const [tipo, v] of Object.entries(cambios || {})) {
    if (!CATALOGO[tipo] || !v || typeof v !== 'object') continue;
    const entrada = {};
    if (typeof v.activa === 'boolean') entrada.activa = v.activa;
    if (CATALOGO[tipo].umbral !== null && Number.isFinite(Number(v.umbral)) && Number(v.umbral) >= 0) {
      entrada.umbral = Number(v.umbral);
    }
    if (Object.keys(entrada).length) limpio[tipo] = entrada;
  }
  await db.collection('lau_config').doc(adminId).set({
    alertas: limpio,
    actualizadoPor: usuario.nombre || usuario.email || '',
    actualizadoPorId: usuario.uid || usuario.id || '',
    actualizadoEn: new Date().toISOString(),
  }, { merge: true });
  CACHE.delete(adminId);
  return obtenerConfig(adminId);
}

module.exports = { CATALOGO, EXISTENTES, ROLES_LAU, obtenerConfig, guardarConfig };
