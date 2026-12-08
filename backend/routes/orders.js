const express = require('express');
const router = express.Router();

// ✅ LECTURAS-006: caché de la lista de órdenes para búsquedas (ver GET /).
// Va al inicio del archivo: el router.use debe registrarse ANTES que las
// rutas de escritura para enterarse de todas.
const CACHE_LISTA_ORDENES = new Map(); // `${adminId}|${rol}` → { ordenes, exp }
const TTL_LISTA_BUSQUEDA_MS = 60 * 1000;
const MAX_ORDENES_TEXTO_RAPIDO = 300; // si hay más con createdAt en texto, camino completo

const invalidarListaOrdenes = (adminId) => {
  for (const k of CACHE_LISTA_ORDENES.keys()) if (k.startsWith(`${adminId}|`)) CACHE_LISTA_ORDENES.delete(k);
};
setInterval(() => {
  const t = Date.now();
  for (const [k, v] of CACHE_LISTA_ORDENES) if (v.exp < t) CACHE_LISTA_ORDENES.delete(k);
}, 5 * 60 * 1000).unref();

// Toda escritura en este router (crear, editar, avanzar, pagar, anular…)
// deja la búsqueda en vivo para ese tenant.
router.use((req, res, next) => {
  if (req.method !== 'GET') {
    res.on('finish', () => {
      const a = req.adminId || req.user?.uid || req.user?.id;
      if (a) invalidarListaOrdenes(a);
    });
  }
  next();
});

const { db, admin } = require('../config/firebase');
const jwt = require('jsonwebtoken');
const { authenticate, validarTenant } = require('../middleware/auth');

// Servicio de vencimientos — hook por categoría (RECARGA Y MANTENIMIENTO / EXTINTORES)
const { crearVencimientosDeOrden, anularVencimientosDeOrden } = require('../services/vencimientosService');

// ✅ FIX ANNY-NOTIF-001: notificaciones al cliente vía la línea de Anny.
// Fire-and-forget: si el tenant no tiene anny_ia o no está conectado,
// se omite en silencio — NUNCA afecta al módulo que llama.
const { notificarClienteWhatsApp, notificarVentaCliente } = require('../services/annyNotificaciones');

// ✅ FIX CAPACIDAD-TENANT-001: capacidades operativas del tenant (qué módulos
// tiene realmente contratado). Entran como parámetro de la máquina de estados
// para que un suscriptor SIN el módulo Taller no genere órdenes que nacen en
// 'en_taller' y quedan muertas (no tiene quién las saque de ese estado).
const { getCapacidades } = require('../services/capacidadesTenant');

// FIX PIN-UNICO-001: verificador de PIN compartido (routes/_autorizacion.js).
// Un solo PIN en todo el sistema: el del usuario logueado. Lo que cambia por
// accion son los ROLES permitidos, no el PIN.
const { verificarPin } = require('./_autorizacion');

// ✅ PAGO-VALIDACION-003: criterio ÚNICO de validación de pagos electrónicos.
// Vive en services/validacionPagos.js y lo comparten órdenes, CxC, dashboards
// y el frontend (frontend/src/utils/validacionPagos.js, archivo espejo).
const { camposValidacionAutomatica, pagoPendienteValidacion, esPagoVirtual: esPagoVirtualFn } = require('../services/validacionPagos');

// ─── ESTADOS VÁLIDOS ──────────────────────────────────────────────────────────
const ESTADOS = [
  'programada', 'en_ruta_recogida', 'en_taller', 'listo_entregar', 'facturado',
  'despacho', 'en_ruta_entrega', 'entrega_cobranza', 'cuadre_dinero',
  'reparacion_proceso', 'interna_proceso', 'completada', 'cxc', 'anulada'
];

const ESTADO_LABELS = {
  programada: 'Programada', en_ruta_recogida: 'En Ruta Recogida',
  en_taller: 'En Taller', listo_entregar: 'Listo para Entregar',
  facturado: 'Facturado', despacho: 'Despacho',
  en_ruta_entrega: 'En Ruta Entrega', entrega_cobranza: 'Entrega Cobranza',
  reparacion_proceso: 'Reparación en Proceso', cuadre_dinero: 'Completada',
  interna_proceso: 'En Proceso', // ✅ INTERNA-FLUJO-001
  completada: 'Completada', cxc: 'Cuenta por Cobrar', anulada: 'Anulada'
};

// Categorías que SÍ son trabajo de taller (lista blanca, no lista negra).
// Solo recarga, mantenimiento y prueba hidrostática cuentan como equipo
// procesado. Un botiquín, chaleco o domicilio NO cuentan aunque estén en
// la orden (son venta, no servicio de taller).
const CATEGORIAS_TALLER = [
  'recarga', 'mantenimiento', 'prueba hidrostatica', 'prueba hidrostática',
  'hidrostatica', 'hidrostática'
];
const CATEGORIAS_CERTIFICADO = [
  'recargas y mantenimiento', 'recarga y mantenimiento', 'recargas',
  'mantenimiento', 'prueba hidrostatica', 'prueba hidrostática', 'ph', 'recarga'
];

// ─── HELPER: ¿este item es trabajo de taller? ────────────────────────────────
const esItemTaller = (item = {}) => {
  const cat = (item.categoria || '').toLowerCase();
  return CATEGORIAS_TALLER.some(c => cat.includes(c));
};
const contarEquiposTaller = (items = []) =>
  (items || []).filter(esItemTaller).reduce((s, it) => s + (it.cantidad || 1), 0);

// ══════════════════════════════════════════════════════════════════════════════
// MÁQUINA DE ESTADOS ÚNICA — FUENTE DE VERDAD DEL FLUJO EN TODO EL SISTEMA
// ──────────────────────────────────────────────────────────────────────────────
// logistics.js y el frontend NO recalculan el flujo: consumen esto.
//   - siguiente: estado al que avanza
//   - auto: true = el sistema avanza solo · false = requiere acción humana
//   - requiereFacturaAntes: true = no avanza sin N° factura
//   - accion: etiqueta de la acción humana esperada
// ══════════════════════════════════════════════════════════════════════════════
const normalizarLugar = (lugar) => {
  const l = (lugar || 'domicilio').toLowerCase();
  if (l === 'oficina_rapida') return 'oficina';
  if (l === 'oficina_taller') return 'taller';
  return l;
};

// ✅ FIX CAPACIDAD-TENANT-001 — segunda mitad del candado.
// Gatear solo `tieneEquipoTaller` no basta: los lugares 'taller' y
// 'produccion' nacen SIEMPRE en 'en_taller' sin mirar los ítems. Para un
// tenant sin el módulo Taller esas órdenes también quedarían muertas.
// Aquí se reinterpretan como atención en oficina (cliente presente, se
// cobra y se cierra) — que es exactamente la operación real de un
// suscriptor que hace el trabajo pero no gestiona el taller en el sistema.
//
// DELIBERADAMENTE NO se tocan 'domicilio', 'despacho' ni 'cobranza' aunque
// dependan de Logística: una orden de cobranza reinterpretada como oficina
// se autocompletaría y distorsionaría la cartera y los abonos. Esos tipos se
// bloquean en la UI (NuevaOrden.js), que es el lugar correcto y no
// destructivo. Ver nota en la entrega.
//
// Si `capacidades` no se pasa → no cambia nada (comportamiento actual).
const normalizarLugarPorCapacidad = (lugar, capacidades = null) => {
  if (!capacidades) return lugar;
  const sinTaller = capacidades.taller === false;
  // Solo el lugar 'taller'. 'produccion' NO se remapea: su flujo arranca en
  // 'programada' y la oficina no define salida para ese estado, así que
  // remapearlo cambiaría un atasco por otro. Producción es una función
  // interna del propio módulo Taller y la UI ya la oculta sin el módulo.
  if (sinTaller && lugar === 'taller') return 'oficina';
  return lugar;
};

// tieneEquipoTaller: ¿la orden lleva extintores de recarga/mantenimiento/PH?
//   true  → flujo de SERVICIO (recoge, va a taller, entrega)
//   false → flujo de VENTA (botiquín, chaleco, extintor nuevo): NO recoge,
//           NO va a taller. Solo se entrega y se cobra. Esto resuelve el
//           "recoger un botiquín no tiene lógica".
// ✅ FIX CAPACIDAD-TENANT-001: `capacidades` es el 4º parámetro OPCIONAL.
// Si no se pasa (o viene sin la clave), se asume true → la expresión queda
// idéntica a la anterior. Para un tenant CON taller: true && X === X, o sea
// comportamiento byte-idéntico. Solo cambia el resultado para el tenant que
// NO tiene el módulo — que es justamente donde hoy la orden queda muerta.
const construirFlujo = (lugarAtencion, requiereFactura, tieneEquipoTaller = true, capacidades = null) => {
  const capTaller = !capacidades || capacidades.taller !== false;
  const lugar = normalizarLugarPorCapacidad(normalizarLugar(lugarAtencion), capacidades);
  const F = !!requiereFactura;
  const T = tieneEquipoTaller !== false && capTaller; // por defecto true (compatibilidad)

  const flujos = {
    // FLUJO 1 — OFICINA: cliente presente. Sin factura: nace 'completada'.
    // Con factura: espera N° y se completa SOLA al digitarlo.
    // ✅ FIX ORDEN-CAMBIO-002 (2026-07-01): si la orden de oficina lleva equipo
    // de taller (recarga sin "cambio"), nace en 'en_taller' (Ola 2.5 Bloque 1)
    // pero este flujo NO definía salida para ese estado → al completar taller
    // caía al default 'facturado' y quedaba ATASCADA (sin factura el flujo
    // era {} vacío: sin salida posible). Ahora oficina+taller tiene sus
    // transiciones completas y ninguna orden puede quedar sin camino.
    oficina: T ? (F ? {
      en_taller: { siguiente: 'facturado',  auto: false, accion: 'taller' },
      facturado: { siguiente: 'completada', auto: true,  requiereFacturaAntes: true }
    } : {
      en_taller: { siguiente: 'completada', auto: false, accion: 'taller' }
    }) : (F ? {
      facturado: { siguiente: 'completada', auto: true, requiereFacturaAntes: true }
    } : {}),

    // FLUJO 2 — TALLER: entra equipo, se trabaja, queda listo para que el
    // cliente lo recoja (a veces se va y vuelve después).
    taller: F ? {
      en_taller:      { siguiente: 'facturado',      auto: false, accion: 'taller' },
      facturado:      { siguiente: 'listo_entregar', auto: true,  requiereFacturaAntes: true },
      listo_entregar: { siguiente: 'completada',     auto: false, accion: 'entregar_oficina' }
    } : {
      en_taller:      { siguiente: 'listo_entregar', auto: false, accion: 'taller' },
      listo_entregar: { siguiente: 'completada',     auto: false, accion: 'entregar_oficina' }
    },

    // FLUJO 3 — DESPACHO:
    //   Sin equipo de taller (venta lista): sale a entregar y cobrar.
    //   Con equipo de taller (el cliente trajo recarga o se marcó despacho
    //   por error): pasa por taller y luego sale a entregar. Evita que la
    //   orden quede atascada en 'facturado'.
    despacho: T ? (F ? {
      en_taller:        { siguiente: 'facturado',        auto: false, accion: 'taller' },
      facturado:        { siguiente: 'en_ruta_entrega',  auto: true,  requiereFacturaAntes: true },
      en_ruta_entrega:  { siguiente: 'entrega_cobranza', auto: false, accion: 'entrega' },
      entrega_cobranza: { siguiente: 'cuadre_dinero',    auto: false, accion: 'cuadre' }
    } : {
      en_taller:        { siguiente: 'en_ruta_entrega',  auto: false, accion: 'taller' },
      en_ruta_entrega:  { siguiente: 'entrega_cobranza', auto: false, accion: 'entrega' },
      entrega_cobranza: { siguiente: 'cuadre_dinero',    auto: false, accion: 'cuadre' }
    }) : (F ? {
      despacho:         { siguiente: 'facturado',        auto: true },
      // ✅ FACTURA-ATASCO-001: el candado va en 'facturado', igual que en TODOS
      // los demás flujos. Estaba en 'despacho', y la cascada pasaba de
      // 'facturado' a 'en_ruta_entrega' SIN número de factura — así se
      // escapaban las órdenes que después quedaban atascadas.
      facturado:        { siguiente: 'en_ruta_entrega',  auto: true,  requiereFacturaAntes: true },
      en_ruta_entrega:  { siguiente: 'entrega_cobranza', auto: false, accion: 'entrega' },
      entrega_cobranza: { siguiente: 'cuadre_dinero',    auto: false, accion: 'cuadre' }
    } : {
      despacho:         { siguiente: 'en_ruta_entrega',  auto: true },
      en_ruta_entrega:  { siguiente: 'entrega_cobranza', auto: false, accion: 'entrega' },
      entrega_cobranza: { siguiente: 'cuadre_dinero',    auto: false, accion: 'cuadre' }
    }),

    // FLUJO 4 — DOMICILIO:
    //   CON equipo de taller (servicio): recoge → taller → entrega → cobra.
    //   SIN equipo de taller (venta a domicilio): NO recoge, NO va a taller.
    //   Solo se asigna mensajero, entrega y cobra. Aquí está la corrección
    //   del "recoger un botiquín no tiene lógica".
    domicilio: T ? (F ? {
      programada:       { siguiente: 'en_ruta_recogida', auto: false, accion: 'asignar' },
      en_ruta_recogida: { siguiente: 'en_taller',        auto: false, accion: 'recogida' },
      en_taller:        { siguiente: 'facturado',        auto: false, accion: 'taller' },
      facturado:        { siguiente: 'en_ruta_entrega',  auto: true,  requiereFacturaAntes: true },
      en_ruta_entrega:  { siguiente: 'entrega_cobranza', auto: false, accion: 'entrega' },
      entrega_cobranza: { siguiente: 'cuadre_dinero',    auto: false, accion: 'cuadre' }
    } : {
      programada:       { siguiente: 'en_ruta_recogida', auto: false, accion: 'asignar' },
      en_ruta_recogida: { siguiente: 'en_taller',        auto: false, accion: 'recogida' },
      en_taller:        { siguiente: 'en_ruta_entrega',  auto: false, accion: 'taller' },
      en_ruta_entrega:  { siguiente: 'entrega_cobranza', auto: false, accion: 'entrega' },
      entrega_cobranza: { siguiente: 'cuadre_dinero',    auto: false, accion: 'cuadre' }
    }) : (F ? {
      // VENTA a domicilio con factura: asignar → entregar → cobrar.
      programada:       { siguiente: 'en_ruta_entrega',  auto: false, accion: 'asignar' },
      en_ruta_entrega:  { siguiente: 'entrega_cobranza', auto: false, accion: 'entrega' },
      entrega_cobranza: { siguiente: 'cuadre_dinero',    auto: false, accion: 'cuadre' }
    } : {
      // VENTA a domicilio sin factura: asignar → entregar → cobrar.
      programada:       { siguiente: 'en_ruta_entrega',  auto: false, accion: 'asignar' },
      en_ruta_entrega:  { siguiente: 'entrega_cobranza', auto: false, accion: 'entrega' },
      entrega_cobranza: { siguiente: 'cuadre_dinero',    auto: false, accion: 'cuadre' }
    }),

    // COBRANZA: solo se va a cobrar cartera en calle.
    cobranza: {
      programada:       { siguiente: 'en_ruta_recogida', auto: false, accion: 'asignar' },
      en_ruta_recogida: { siguiente: 'entrega_cobranza', auto: false, accion: 'entrega' },
      entrega_cobranza: { siguiente: 'cuadre_dinero',    auto: false, accion: 'cuadre' }
    },

    // INTERNA: tarea operativa (vueltas, compras). Sin factura ni cobro.
    // ✅ INTERNA-FLUJO-001: flujo de 2 pasos. La nota de lo realizado es la
    // evidencia de que la tarea se hizo (equivalente a la foto de entrega).
    //   programada → interna_proceso (el mensajero deja la nota) → completada
    // NUNCA pasa por cuadre_dinero ni cxc: una tarea interna no le cobra a nadie.
    interna: {
      programada:      { siguiente: 'interna_proceso', auto: false, accion: 'iniciar_interna' },
      interna_proceso: { siguiente: 'completada',        auto: false, accion: 'cerrar_interna' }
    },

    // PRODUCCIÓN: stock de equipos de cambio. Pedro los carga, salen con QR
    // "sin dueño". No factura, no CxC. Es interna de inventario.
    produccion: {
      programada: { siguiente: 'en_taller',  auto: true },
      en_taller:  { siguiente: 'completada', auto: false, accion: 'producir' }
    }
  };

  return flujos[lugar] || flujos.domicilio;
};

// ✅ FIX CAPACIDAD-TENANT-001: `capacidades` opcional. Esto es lo que alimenta
// `orden.siguientePaso` que consume DetalleOrden.js para pintar el botón de
// avance — al gatearlo aquí, el frontend hereda el fix sin tocar una línea.
const pasoSiguiente = (orden, capacidades = null) => {
  const tieneTaller = (orden.items || []).some(esItemTaller);
  const flujo = construirFlujo(orden.lugarAtencion, orden.requiereFactura, tieneTaller, capacidades);
  return flujo[orden.estado] || null;
};

// Obtiene el flag de equipo-taller de una orden ya guardada. Si la orden es
// vieja y no tiene el campo, lo calcula de sus items (compatibilidad).
const ordenTieneTaller = (orden) => {
  if (typeof orden.tieneEquipoTaller === 'boolean') return orden.tieneEquipoTaller;
  return (orden.items || []).some(esItemTaller);
};

// ✅ FIX CAPACIDAD-TENANT-001: mismo candado que construirFlujo, para que el
// estado con el que NACE la orden y el flujo que la mueve nunca discrepen.
const calcularEstadoInicial = (lugarAtencion, requiereFactura, tieneEquipoTaller = true, items = [], capacidades = null) => {
  const capTaller = !capacidades || capacidades.taller !== false;
  const lugar = normalizarLugarPorCapacidad(normalizarLugar(lugarAtencion), capacidades);
  const T = tieneEquipoTaller !== false && capTaller;

  if (lugar === 'oficina') {
    // Ola 2.5 Bloque 1: Oficina con equipo de taller (recarga/mant sin Cambio)
    // pasa a TALLER en lugar de completarse al instante. Antes se completaba
    // y el extintor nunca llegaba a Pedro.
    if (T) return 'en_taller';
    return requiereFactura ? 'facturado' : 'completada';
  }
  if (lugar === 'taller')     return 'en_taller';
  // Si una orden tiene equipo de taller (recarga/mant sin cambio), ese equipo
  // SÍ o SÍ pasa por taller, aunque la marcaran despacho por error o porque
  // el cliente lo trajo. Evita que quede atascada en 'facturado'.
  if (lugar === 'despacho')   return T ? 'en_taller' : 'despacho';
  if (lugar === 'domicilio')  return 'programada';
  if (lugar === 'cobranza')   return 'programada';
  if (lugar === 'interna')    return 'programada';
  if (lugar === 'produccion') return 'programada';
  return 'programada';
};

// ─── HELPER: ajuste de fecha para timezone Colombia (UTC-5) ──────────────────
// Railway corre en UTC. El frontend envía "2026-06-07" (sin hora).
// Sin ajuste, Firestore interpreta eso como 2026-06-07T00:00:00Z = 2026-06-06T19:00:00
// en Colombia → la orden aparece un día antes.
// Solución: interpretar la cadena de fecha como medianoche Colombia (UTC+5h).
const ajustarFechaTimezone = (fechaStr) => {
  if (!fechaStr) return null;
  // Si ya tiene hora/zona, no tocar
  if (fechaStr.includes('T') || fechaStr.includes('Z')) return fechaStr;
  // "YYYY-MM-DD" → interpretamos como medianoche Colombia = 05:00 UTC
  return `${fechaStr}T05:00:00.000Z`;
};

// ─── HELPER: auditoría ────────────────────────────────────────────────────────
const auditar = async ({ accion, descripcion, usuarioId, usuarioNombre, ordenId, documento, datos = {} }) => {
  try {
    await db.collection('audit_logs').add({
      accion, modulo: 'ordenes', descripcion,
      usuarioId, usuarioNombre, ordenId: ordenId || null,
      documento: documento || null,
      datos,
      fecha: new Date().toISOString(),
      timestamp: admin.firestore.FieldValue.serverTimestamp()
    });
  } catch (e) { console.error('Auditoría error:', e); }
};

// ─── HELPER: verificar PIN del usuario logueado ──────────────────────────────
// Devuelve { ok: bool, error?: string }.
// Solo Admin y Tesorería pueden tener PIN válido para acciones sensibles.
// Esto sustituye al PIN global de empresa (que ya no se usa en Ola 1).
// FIX PIN-UNICO-001: wrapper delgado. Mismo nombre, mismo contrato de retorno
// ({ ok, error }) que antes, para no romper ninguna llamada existente.
const verificarPinUsuario = (uid, pin, accion = null) => verificarPin(uid, pin, accion);

// ─── HELPER: generar número de orden (ATÓMICO con transacción) ──────────────
// Ola 2: protege contra colisiones cuando varios usuarios crean órdenes
// simultáneamente. Usa un documento contador por (adminId, tipo) que se
// incrementa dentro de una transacción Firestore — si dos transacciones chocan,
// Firestore reintenta automáticamente. Resultado: nunca se generan números
// duplicados, sin importar la concurrencia.
//
// Estructura del contador:
//   counters/{adminId}_orders_{tipo} → { value: N, updatedAt: ... }
//
// Migración automática: si el contador no existe (sistema viejo), se inicializa
// leyendo el máximo actual de la colección 'orders' filtrando por tipo Y adminId.
const generarNumeroOrden = async (tipo, adminId) => {
  if (!adminId) throw new Error('generarNumeroOrden requiere adminId');

  const prefijoDefault = tipo === 'interna' ? 'OI'
    : tipo === 'produccion' ? 'OP'
    : tipo === 'cxc' ? 'OCX' : 'OS';

  const counterRef = db.collection('counters').doc(`${adminId}_orders_${tipo}`);

  const siguiente = await db.runTransaction(async (tx) => {
    const counterDoc = await tx.get(counterRef);

    let valorActual;
    // ✅ FIX NUMERACION-001 (2026-06-30): si el tenant personalizó el
    // prefijo desde Mi Empresa → Numeración (hoy solo aplica a tipo
    // 'servicio' → OS), se respeta. Si no, se usa el prefijo de siempre.
    let prefijo = prefijoDefault;
    if (counterDoc.exists) {
      valorActual = Number(counterDoc.data().value) || 0;
      if (counterDoc.data().prefijo) prefijo = counterDoc.data().prefijo;
    } else {
      // Primera vez: calcular el máximo histórico de ese tipo+admin
      // (fuera de la transacción no — Firestore obliga a leer todo dentro,
      // pero collection().get() no se puede dentro de tx. Por eso esta
      // inicialización corre solo una vez por tipo, y aceptamos esa lectura
      // previa fuera del lock — es segura porque solo pasa cuando el contador
      // no existe aún).
      valorActual = 0;
      // Nota: la inicialización real con max() se hace abajo, fuera de la tx,
      // en la primera llamada. Si llegamos aquí significa que ya se inicializó.
    }

    const nuevo = valorActual + 1;
    tx.set(counterRef, {
      value: nuevo,
      tipo,
      adminId,
      prefijo,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    return { nuevo, prefijo };
  });

  return `${siguiente.prefijo}-${String(siguiente.nuevo).padStart(4, '0')}`;
};

// ─── HELPER: inicializar contador desde el máximo histórico (1 sola vez) ────
// Se invoca antes de la primera creación si el contador aún no existe en la BD.
const asegurarContadorInicializado = async (tipo, adminId) => {
  const counterRef = db.collection('counters').doc(`${adminId}_orders_${tipo}`);
  const counterDoc = await counterRef.get();
  if (counterDoc.exists) return; // ya está

  // Calcular el máximo histórico desde la colección 'orders'
  const snap = await db.collection('orders')
    .where('adminId', '==', adminId)
    .where('tipoOrden', '==', tipo)
    .get();

  let maximo = 0;
  snap.forEach(doc => {
    const num = parseInt((doc.data().numeroOrden || '').replace(/\D/g, '').slice(-4));
    if (!isNaN(num) && num > maximo) maximo = num;
  });

  // Guardar el máximo como valor inicial. La próxima transacción incrementará.
  await counterRef.set({
    value: maximo,
    tipo,
    adminId,
    inicializado: true,
    inicializadoEn: new Date().toISOString(),
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  });
};

// ─── HELPER: verificar si genera certificado ─────────────────────────────────
const requiereCertificado = (items = []) => {
  return items.some(item => {
    const cat = (item.categoria || '').toLowerCase();
    return CATEGORIAS_CERTIFICADO.some(c => cat.includes(c));
  });
};

// ══════════════════════════════════════════════════════════════════════════════
// FIX INV-KARDEX-001: motor del Kardex.
// Los helpers de inventario conservan su lógica de control INTACTA (mismos if,
// mismos try/catch, mismos guardas de tieneStock, mismo orden). Lo único que
// cambia es la línea que escribe el stock: donde antes había un increment()
// ciego, ahora hay un movimiento registrado en transacción atómica.
// Se recibe `orden` (opcional) para que el movimiento sepa a qué número de
// orden y a qué cliente pertenece — sin eso el kardex no responde "¿a quién?".
// ══════════════════════════════════════════════════════════════════════════════
const ledger = require('../services/inventoryLedger');

// ─── HELPER: descontar inventario ────────────────────────────────────────────
const descontarInventario = async (items, ordenId, orden = {}, usuario = {}) => {
  for (const item of items) {
    if (!item.productoId) continue;
    try {
      const prodRef = db.collection('products').doc(item.productoId);
      const prodDoc = await prodRef.get();
      if (!prodDoc.exists) continue;
      const prod = prodDoc.data();
      if (prod.tipo === 'compuesto' && prod.componentes?.length > 0) {
        for (const comp of prod.componentes) {
          if (!comp.productoId) continue;
          try {
            const compRef = db.collection('products').doc(comp.productoId);
            const compDoc = await compRef.get();
            if (!compDoc.exists) continue;
            // ✅ INV-KARDEX-001
            await ledger.registrarMovimiento({
              productoId: comp.productoId,
              tipo: ledger.TIPOS.CONSUMO_COMPUESTO,
              cantidad: comp.cantidad * item.cantidad,
              origenTipo: 'orden', origenId: ordenId,
              origenNumero: orden.numeroOrden || null,
              clienteId: orden.clienteId || null,
              clienteNombre: orden.clienteNombre || null,
              usuarioId: usuario.id || null,
              usuarioNombre: usuario.nombre || null,
              motivo: `Componente de ${item.nombre || 'producto compuesto'}`
            });
          } catch (e) { console.warn('Componente no encontrado:', comp.productoId); }
        }
      } else if (prod.tieneStock) {
        // ✅ INV-KARDEX-001
        await ledger.registrarMovimiento({
          productoId: item.productoId,
          tipo: ledger.TIPOS.SALIDA_VENTA,
          cantidad: item.cantidad,
          origenTipo: 'orden', origenId: ordenId,
          origenNumero: orden.numeroOrden || null,
          clienteId: orden.clienteId || null,
          clienteNombre: orden.clienteNombre || null,
          usuarioId: usuario.id || null,
          usuarioNombre: usuario.nombre || null
        });
      }
    } catch (e) { console.warn('Producto no encontrado:', item.productoId); }
  }
};

// ─── HELPER: devolver inventario al anular ────────────────────────────────────
const devolverInventario = async (items, orden = {}, usuario = {}) => {
  for (const item of items) {
    if (!item.productoId) continue;
    try {
      const prodRef = db.collection('products').doc(item.productoId);
      const prodDoc = await prodRef.get();
      if (!prodDoc.exists) continue;
      const prod = prodDoc.data();
      if (prod.tipo === 'compuesto' && prod.componentes?.length > 0) {
        for (const comp of prod.componentes) {
          if (!comp.productoId) continue;
          try {
            const compRef = db.collection('products').doc(comp.productoId);
            const compDoc = await compRef.get();
            if (!compDoc.exists) continue;
            // ✅ INV-KARDEX-001
            await ledger.registrarMovimiento({
              productoId: comp.productoId,
              tipo: ledger.TIPOS.DEVOLUCION_ANULACION,
              cantidad: comp.cantidad * item.cantidad,
              origenTipo: 'orden', origenId: orden.id || null,
              origenNumero: orden.numeroOrden || null,
              clienteId: orden.clienteId || null,
              clienteNombre: orden.clienteNombre || null,
              usuarioId: usuario.id || null,
              usuarioNombre: usuario.nombre || null,
              motivo: `Anulación de orden — componente de ${item.nombre || 'producto compuesto'}`
            });
          } catch (e) { console.warn('Componente no encontrado al devolver:', comp.productoId); }
        }
      } else if (prod.tieneStock) {
        // ✅ INV-KARDEX-001
        await ledger.registrarMovimiento({
          productoId: item.productoId,
          tipo: ledger.TIPOS.DEVOLUCION_ANULACION,
          cantidad: item.cantidad,
          origenTipo: 'orden', origenId: orden.id || null,
          origenNumero: orden.numeroOrden || null,
          clienteId: orden.clienteId || null,
          clienteNombre: orden.clienteNombre || null,
          usuarioId: usuario.id || null,
          usuarioNombre: usuario.nombre || null,
          motivo: 'Anulación de orden'
        });
      }
    } catch (e) { console.warn('Producto no encontrado al devolver:', item.productoId); }
  }
};

// ══════════════════════════════════════════════════════════════════════════════
// REGISTRAR INGRESO EN CAJA — FUENTE ÚNICA DE VERDAD DEL DINERO
// Marca la orden con dineroEnCaja=true en transacción atómica. Cualquier
// segundo intento se rechaza al ver el flag → ELIMINA la doble suma de raíz.
// ══════════════════════════════════════════════════════════════════════════════
const registrarIngresoEnCaja = async ({ userId, ordenId, numeroOrden, clienteNombre, monto, formaPago, usuarioEmail, numeroFactura, cajaIdSeleccionada = null, fechaContable = null }) => {
  // ✅ PAGO-CUADRE-005: fecha contable opcional. Si viene una fecha válida
  // (p.ej. la fecha real del cobro cuando un pago virtual se valida días
  // después), el movimiento de caja se fecha con ella en vez de "hoy".
  // Fallback seguro: fecha inválida o ausente → comportamiento idéntico al
  // actual (serverTimestamp), sin romper los call-sites que no la pasan.
  let fechaContableTs = null;
  if (fechaContable) {
    const d = new Date(fechaContable);
    if (!isNaN(d.getTime())) fechaContableTs = admin.firestore.Timestamp.fromDate(d);
  }
  try {
    const esCxC = formaPago === 'A crédito (CxC)' || formaPago === 'A crédito'
      || formaPago === 'credito' || formaPago === 'CXC';

    if (esCxC) {
      if (ordenId) {
        const yaCxc = await db.collection('cxc').where('ordenId', '==', ordenId).limit(1).get();
        if (!yaCxc.empty) return { tipo: 'cxc', mensaje: 'CxC ya registrada (no se duplicó)' };
      }
      await db.collection('cxc').add({
        userId, ordenId, numeroOrden,
        numeroFactura: numeroFactura || '',
        clienteNombre, monto, formaPago,
        estado: 'pendiente',
        fechaCreacion: new Date().toISOString(),
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
      return { tipo: 'cxc', mensaje: 'Registrado en CxC' };
    }

    // ✅ FIX CAJA-002: resolver la caja destino ANTES del candado.
    // ANTES: el candado marcaba dineroEnCaja=true PRIMERO y después buscaba la
    // caja. Si la forma de pago no tenía caja mapeada, el movimiento quedaba
    // 'sin_asignar' (invisible en pantalla), NINGUNA caja recibía el dinero,
    // pero la orden ya estaba marcada "dinero en caja" → el cuadre del
    // mensajero la saltaba (esperado $0) y el dinero desaparecía del sistema
    // (caso real OS-0187). AHORA: primero se resuelve la caja; solo si existe
    // caja destino se marca dineroEnCaja.
    //
    // ✅ VALIDAR-CAJA-001: si quien registra el pago eligió una caja destino
    // explícita, esa caja manda sobre el mapeo automático forma→caja
    // (validando que exista y pertenezca al tenant).
    let cajaId = null;
    if (cajaIdSeleccionada) {
      const cajaSelDoc = await db.collection('cajas').doc(cajaIdSeleccionada).get();
      if (cajaSelDoc.exists && (!cajaSelDoc.data().userId || cajaSelDoc.data().userId === userId)) {
        cajaId = cajaIdSeleccionada;
      } else {
        console.warn('VALIDAR-CAJA-001: caja seleccionada inválida o de otro tenant — se usa el mapeo automático');
      }
    }

    const configDoc = await db.collection('configuracion').doc(userId).get();
    if (!cajaId && configDoc.exists) {
      const config = configDoc.data();
      const formaConfig = (config.formasPago || []).find(f =>
        f.nombre?.toLowerCase() === formaPago?.toLowerCase() && f.activa
      );
      if (formaConfig?.cajaId) cajaId = formaConfig.cajaId;
      if (!cajaId && config.mapeoCajas?.[formaPago]) cajaId = config.mapeoCajas[formaPago];
    }

    if (!cajaId && formaPago) {
      const cajasSnap = await db.collection('cajas').where('userId', '==', userId).get();
      const norm = (s) => (s || '').trim().toLowerCase();
      // ✅ CAJA-POR-NOMBRE-001: si la forma de pago NOMBRA una caja del tenant
      // (EFECTIVO SAS, EFECTIVO SALA DE VENTAS, MAY EFECTIVO...), esa caja es
      // el destino natural. Antes, sin mapeo configurado, el dinero caía a la
      // PRIMERA caja con "efectivo" del tenant — la caja equivocada (reporte
      // real: "necesito que entre a EFECTIVO SAS y se va a SALA DE VENTAS").
      const porNombre = cajasSnap.docs.find(d =>
        d.data().activa !== false && norm(d.data().nombre) === norm(formaPago));
      if (porNombre) cajaId = porNombre.id;
      // ✅ FIX CAJA-002 (respaldo): si el mapeo no resolvió y el pago es en
      // EFECTIVO, usar la caja de efectivo del tenant (regla EFECTIVO-PALABRA-002:
      // "efectivo" en el nombre o tipo). Mejor una caja de efectivo real que un
      // movimiento huérfano.
      if (!cajaId && /efectivo/i.test(formaPago)) {
        const cajaEfectivo = cajasSnap.docs.find(d => {
          const c = d.data();
          return c.activa !== false &&
            (/efectivo/i.test(c.nombre || '') || /efectivo/i.test(c.tipo || ''));
        });
        if (cajaEfectivo) cajaId = cajaEfectivo.id;
      }
    }

    if (!cajaId) {
      console.warn(`Sin caja mapeada para forma de pago: ${formaPago}`);
      await db.collection('movimientos').add({
        userId, cajaId: 'sin_asignar', tipo: 'ingreso',
        concepto: `Pago ${numeroOrden} — ${clienteNombre}`,
        monto, referencia: numeroOrden, ordenId, formaPago,
        alerta: 'sin_caja_mapeada',
        pendienteAsignar: true, // ✅ FIX CAJA-002: visible en Caja para asignarlo
        creadoPor: usuarioEmail,
        createdAt: fechaContableTs || admin.firestore.FieldValue.serverTimestamp()
      });
      // ✅ FIX CAJA-002: NO se marca dineroEnCaja — el dinero aún no está en
      // ninguna caja real. La orden sigue viva en el flujo hasta resolverlo.
      return { tipo: 'sin_caja', pendiente: true, mensaje: 'Pago registrado SIN caja asignada — asígnalo a una caja desde el módulo Caja' };
    }

    // ── ✅ CANDADO-MONTO-001 + PAGO-CUADRE-007: TODO ATÓMICO EN UNA SOLA TX ────
    // ANTES el candado era un booleano (dineroEnCaja sí/no). Con abonos
    // parciales el booleano no alcanza: hay que resetearlo para dejar entrar
    // el siguiente abono, y cada reset reabría la puerta a duplicados (caso
    // real OS-0475: $68.000 en caja contra un total de $34.000).
    // La orden lleva un ACUMULADOR `ingresadoCaja`: la transacción reserva el
    // cupo disponible (total − ya ingresado) y NUNCA deja entrar a caja más
    // que el total de la orden, venga el ingreso por la ruta que venga (pago
    // en Órdenes, CxC, cobranza, cuadre, avanzar estado). El booleano
    // dineroEnCaja se mantiene por compatibilidad: se enciende solo cuando el
    // total completo ya está en caja.
    //
    // ✅ PAGO-CUADRE-007: antes, el candado (update de la orden) corría en su
    // propia transacción y el movimiento + el saldo de la caja se escribían
    // DESPUÉS, fuera de ella. Si el proceso moría justo entre medio (deploy,
    // timeout, excepción), la orden quedaba marcada "dinero ya en caja" sin
    // movimiento real ni saldo actualizado — dinero fantasma invisible en el
    // cuadre (caso real: 9 órdenes de julio 2026). AHORA las tres escrituras
    // (candado en la orden, saldo de la caja, movimiento) viven en la MISMA
    // transacción: o se aplican las tres, o ninguna. Todas las lecturas
    // (caja, orden) van primero, como exige Firestore.
    const cajaRef = db.collection('cajas').doc(cajaId);
    const ordenRef = ordenId ? db.collection('orders').doc(ordenId) : null;

    const resultado = await db.runTransaction(async (tx) => {
      // ── Lecturas primero ──────────────────────────────────────────────
      const cajaSnap = await tx.get(cajaRef);
      if (!cajaSnap.exists) return { tipo: 'error', mensaje: 'Caja no encontrada' };

      const ordenSnap = ordenRef ? await tx.get(ordenRef) : null;

      // ── Candado por monto (usa lo leído arriba, sin lecturas nuevas) ───
      let montoFinal = monto;
      let recorte = null;
      if (ordenSnap && ordenSnap.exists) {
        const o = ordenSnap.data();
        const totalOrden = Math.round(Number(o.total) || 0);

        // Acumulado ya ingresado a caja por esta orden.
        let ingresadoPrevio = Number(o.ingresadoCaja);
        if (!Number.isFinite(ingresadoPrevio)) {
          // Migración perezosa (órdenes anteriores a este fix): si la bandera
          // vieja dice que el dinero ya está en caja, se asume el total
          // (mismo comportamiento del candado anterior: bloquear).
          ingresadoPrevio = (o.dineroEnCaja === true) ? totalOrden : 0;
        }

        const cupo = Math.max(0, totalOrden - ingresadoPrevio);
        if (cupo <= 0) {
          return {
            tipo: 'duplicado',
            mensaje: `El dinero de esta orden ya está completo en caja ($${ingresadoPrevio.toLocaleString('es-CO')} de $${totalOrden.toLocaleString('es-CO')}) — no se duplicó`
          };
        }

        // Nunca entra más que el cupo disponible (recorta excesos).
        montoFinal = Math.min(monto, cupo);
        if (montoFinal < monto) recorte = { pedido: monto, permitido: montoFinal };
        const nuevoIngresado = ingresadoPrevio + montoFinal;
        const quedoCompleto = nuevoIngresado >= totalOrden - 1;
        tx.update(ordenRef, {
          ingresadoCaja: nuevoIngresado,
          dineroEnCaja: quedoCompleto,
          dineroEnCajaFecha: new Date().toISOString(),
          dineroEnCajaPor: usuarioEmail || userId,
          // El dinero ya no está "en tránsito" con el mensajero: entró a caja
          // (completo) o queda saldo cobrable por las vías normales (parcial).
          dineroEstado: quedoCompleto ? 'en_caja' : 'pendiente'
        });
      }
      // Si ordenId no existe (orden borrada) el comportamiento previo dejaba
      // pasar el monto completo sin tocar ninguna orden — se conserva igual.

      // ── Escrituras: saldo de caja + movimiento (misma transacción) ─────
      const saldoActual = Number(cajaSnap.data().saldo) || 0;
      tx.update(cajaRef, {
        saldo: saldoActual + montoFinal,
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      const movRef = db.collection('movimientos').doc();
      tx.set(movRef, {
        userId, cajaId, tipo: 'ingreso',
        concepto: `Pago ${numeroOrden} — ${clienteNombre}`,
        monto: montoFinal, referencia: numeroOrden, ordenId, formaPago,
        creadoPor: usuarioEmail,
        createdAt: fechaContableTs || admin.firestore.FieldValue.serverTimestamp()
      });

      return { tipo: 'caja', cajaId, monto: montoFinal, nuevoSaldo: saldoActual + montoFinal, recorte };
    });

    if (resultado.tipo === 'error' || resultado.tipo === 'duplicado') {
      return resultado;
    }

    if (resultado.recorte) {
      console.warn(`CANDADO-MONTO-001: ingreso recortado en ${numeroOrden} — se pidió $${resultado.recorte.pedido.toLocaleString('es-CO')} pero el cupo era $${resultado.recorte.permitido.toLocaleString('es-CO')}`);
    }

    return { tipo: 'caja', cajaId: resultado.cajaId, monto: resultado.monto, nuevoSaldo: resultado.nuevoSaldo };
  } catch (e) {
    console.error('Error registrando ingreso en caja:', e);
    return { tipo: 'error', mensaje: e.message };
  }
};

// ══════════════════════════════════════════════════════════════════════════════
// ✅ SALDO-UNICO-001: REGLA ÚNICA DE PAGO EN TODO EL SISTEMA
// ─────────────────────────────────────────────────────────────────────────────
// saldo = total − montoPagado. "Pagada" SOLO cuando el saldo llega a 0.
// Antes `pagado` era un interruptor que se encendía una vez y nadie recalculaba:
//  - órdenes a crédito con variantes de texto nacían "pagadas" (caso OS-222),
//  - el taller agregaba repuestos y la orden seguía "pagada" con saldo
//    invisible e incobrable (caso OS-192),
//  - registrar un monto parcial marcaba pagada la orden COMPLETA y bloqueaba
//    el resto del cobro (no había abonos),
//  - y el saldo se calculaba distinto en CxC vs Órdenes (doble ingreso a caja).
// ══════════════════════════════════════════════════════════════════════════════
const esFormaPagoCredito = (fp) =>
  /cr[eé]dito|cxc|cuenta\s*por\s*(cobrar|pagar)|fiado/i.test(String(fp || ''));

const estadoPagoDe = (total, montoPagado) => {
  const t = Math.round(Number(total) || 0);
  const p = Math.round(Number(montoPagado) || 0);
  const saldoPendiente = Math.max(0, t - p);
  return {
    saldoPendiente,
    pagado: t > 0 && saldoPendiente <= 1,          // tolerancia $1 por redondeos
    cxcEstado: (t > 0 && saldoPendiente <= 1) ? 'pagada' : (p > 0 ? 'parcial' : 'pendiente')
  };
};

// ✅ ABONO-PERMISO-001: puede registrar abonos parciales quien tenga el módulo
// 'caja' en su perfil (además de admin/tesorería, que lo tienen por rol).
const puedeManejarCaja = async (req) => {
  if (['admin', 'tesoreria'].includes(req.user.role)) return true;
  try {
    const uid = req.user.uid || req.user.id;
    const u = await db.collection('users').doc(uid).get();
    return u.exists && Array.isArray(u.data().modulos) && u.data().modulos.includes('caja');
  } catch { return false; }
};

// ══════════════════════════════════════════════════════════════════════════════
// ✅ LECTURAS-006 (2026-12-08) — la lista de órdenes ya no lee todo el histórico
// ─────────────────────────────────────────────────────────────────────────────
// Antes, CADA llamada leía todas las órdenes del tenant (miles de documentos)
// para mostrar 50: al abrir Órdenes, al volver del detalle, al cambiar de
// página y en CADA TECLA del buscador.
//
// Ahora hay dos caminos con el MISMO resultado:
//  · RÁPIDO (vista sin filtros, que es la más usada): Firestore entrega solo
//    la ventana pedida, ordenada por createdAt, y el total sale de count()
//    (1 lectura por cada 1.000 órdenes). Las órdenes con createdAt guardado
//    como texto (antiguas) se leen aparte y se mezclan con el mismo criterio
//    de orden de siempre. Si hay órdenes con createdAt de otro tipo o vacío,
//    o la página llega al final del histórico, se usa el camino completo:
//    así el resultado es idéntico al anterior en todos los casos.
//  · COMPLETO (búsqueda o filtros): igual que antes. Las búsquedas reutilizan
//    la lectura 60 s (el frontend además espera a que se termine de escribir).
//    Cualquier escritura en /api/orders borra ese caché del tenant.
// Índice: orders adminId ASC + createdAt DESC. Si falta, camino completo con
// aviso [LECTURAS-006] en el log de Railway.
// ══════════════════════════════════════════════════════════════════════════════
// Mismo criterio de orden de siempre (más reciente primero).
const segundosCreacion = (o) => o.createdAt?._seconds || new Date(o.createdAt || 0).getTime() / 1000;
const compararRecientes = (a, b) => segundosCreacion(b) - segundosCreacion(a);

// Camino rápido. Devuelve null cuando no puede garantizar el mismo resultado.
const listaOrdenesRapida = async (adminId, offsetReal, limiteReal) => {
  const { Timestamp } = admin.firestore;
  const base = db.collection('orders').where('adminId', '==', adminId);
  const conFecha = base.where('createdAt', '>=', Timestamp.fromMillis(0));
  const conTexto = base.where('createdAt', '>=', '');
  const [cTotal, cFecha, cTexto] = await Promise.all([
    base.count().get(), conFecha.count().get(), conTexto.count().get()
  ]);
  const total = cTotal.data().count;
  const nFecha = cFecha.data().count;
  const nTexto = cTexto.data().count;
  if (nFecha + nTexto !== total) return null;          // createdAt vacío u otro tipo
  if (nTexto > MAX_ORDENES_TEXTO_RAPIDO) return null;
  const ventana = offsetReal + limiteReal;
  if (ventana >= nFecha) return null;                  // la página toca el final del histórico

  // +10 cubre empates de createdAt en el borde de la página.
  const [snapFecha, snapTexto] = await Promise.all([
    conFecha.orderBy('createdAt', 'desc').limit(ventana + 10).get(),
    nTexto > 0 ? conTexto.get() : Promise.resolve({ docs: [] })
  ]);
  const ordenes = [...snapFecha.docs, ...snapTexto.docs].map(d => ({ id: d.id, ...d.data() }));
  // Empates: antes el orden de lectura era por id ascendente y el sort es estable.
  ordenes.sort((a, b) => compararRecientes(a, b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    ordenes: ordenes.slice(offsetReal, offsetReal + limiteReal),
    total,
    offset: offsetReal,
    limite: limiteReal,
    hayMas: offsetReal + limiteReal < total
  };
};

// ══════════════════════════════════════════════════════════════════════════════
// GET /api/orders — Listar órdenes
// ══════════════════════════════════════════════════════════════════════════════
router.get('/', authenticate, async (req, res) => {
  try {
    // Ola 3: paginación + búsqueda en todas las órdenes.
    // - Sin filtros activos: 50 por página (offset configurable)
    // - Con búsqueda por texto o número: sin límite — busca en todo el historial
    // - Con filtros de fecha/estado/tipo: sin límite — el resultado es el correcto
    // Así en 2 años "OS-0001" siempre aparece al buscarla, aunque haya OS-3000.
    const { estado, clienteId, mensajeroId, tipoOrden, empresaId, buscar,
            fechaDesde, fechaHasta, limite = 50, offset = 0 } = req.query;
    const hayFiltroActivo = buscar || fechaDesde || fechaHasta || estado || tipoOrden || clienteId || mensajeroId;
    const limiteReal = hayFiltroActivo ? 2000 : Math.min(parseInt(limite) || 50, 200);
    const offsetReal = parseInt(offset) || 0;
    const adminId = req.adminId || req.user?.uid || req.user?.id;
    const rol = req.user.role;

    // ✅ LECTURAS-006: camino rápido para la vista sin filtros (no aplica a
    // mensajero ni taller, que ya leen un subconjunto pequeño).
    if (!hayFiltroActivo && !empresaId && !['mensajero', 'taller'].includes(rol)) {
      try {
        const rapida = await listaOrdenesRapida(adminId, offsetReal, limiteReal);
        if (rapida) return res.json(rapida);
      } catch (eRap) {
        if (!(eRap.code === 9 || /index/i.test(eRap.message || ''))) throw eRap;
        console.warn('[LECTURAS-006] falta índice orders adminId+createdAt DESC — camino completo:', String(eRap.message).slice(0, 300));
      }
    }

    let query = db.collection('orders').where('adminId', '==', adminId);

    if (req.user.role === 'mensajero') {
      query = db.collection('orders')
        .where('adminId', '==', adminId)
        .where('mensajeroId', '==', req.adminId || req.user.uid);
    }
    if (req.user.role === 'taller') {
      query = db.collection('orders')
        .where('adminId', '==', adminId)
        .where('estado', 'in', ['en_taller']);
    }

    // ✅ LECTURAS-006: las búsquedas reutilizan la lectura completa 60 s.
    const claveCache = `${adminId}|${rol}|${rol === 'mensajero' ? (req.adminId || req.user.uid) : ''}`;
    let ordenes = null;
    const enCache = buscar ? CACHE_LISTA_ORDENES.get(claveCache) : null;
    if (enCache && enCache.exp > Date.now()) {
      ordenes = enCache.ordenes.slice();
    } else {
      const snap = await query.get();
      ordenes = [];
      snap.forEach(doc => ordenes.push({ id: doc.id, ...doc.data() }));

      // Ordenar en memoria (evita índices compuestos de Firestore)
      ordenes.sort(compararRecientes);
      if (buscar) CACHE_LISTA_ORDENES.set(claveCache, { ordenes: ordenes.slice(), exp: Date.now() + TTL_LISTA_BUSQUEDA_MS });
    }
    // Filtros ANTES del slice (Ola 3: antes el slice se aplicaba primero,
    // dejando invisible cualquier orden fuera del top-50 más recientes).
    if (buscar) {
      const term = buscar.toUpperCase();
      ordenes = ordenes.filter(o =>
        o.numeroOrden?.toUpperCase().includes(term) ||
        o.clienteNombre?.toUpperCase().includes(term)
      );
    }
    if (clienteId)    ordenes = ordenes.filter(o => o.clienteId === clienteId);
    if (mensajeroId)  ordenes = ordenes.filter(o => o.mensajeroId === mensajeroId);
    // ✅ ORDENES-FILTRO-EMPRESA-001: filtrar por empresa que factura, para
    // auditar que las órdenes con IVA (ej. Valle SAS 19%) quedaron correctas.
    if (empresaId)    ordenes = ordenes.filter(o => o.empresaId === empresaId);
    if (fechaDesde) {
      const ms = Date.parse(`${fechaDesde}T05:00:00.000Z`);
      if (!isNaN(ms)) {
        ordenes = ordenes.filter(o => {
          const s = o.createdAt?._seconds || o.createdAt?.seconds;
          if (s) return s * 1000 >= ms;
          return Date.parse(o.createdAt || 0) >= ms;
        });
      }
    }
    if (fechaHasta) {
      const ms = Date.parse(`${fechaHasta}T05:00:00.000Z`) + 86400000; // fin del día
      if (!isNaN(ms)) {
        ordenes = ordenes.filter(o => {
          const s = o.createdAt?._seconds || o.createdAt?.seconds;
          if (s) return s * 1000 < ms;
          return Date.parse(o.createdAt || 0) < ms;
        });
      }
    }
    const totalFiltrado = ordenes.length;
    ordenes = ordenes.slice(offsetReal, offsetReal + limiteReal);

    res.json({
      ordenes,
      total: totalFiltrado,
      offset: offsetReal,
      limite: limiteReal,
      hayMas: offsetReal + limiteReal < totalFiltrado
    });
  } catch (error) {
    console.error('Error listando órdenes:', error);
    res.status(500).json({ error: error.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// GET /api/orders/:id — Detalle orden
// ══════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
// ✅ PAGO-LOTE-004 — GET /api/orders/pagos-pendientes-validacion
// Lista de pagos virtuales que esperan confirmación contra el banco. Usa el
// MISMO predicado que la lista, el detalle y el KPI (validacionPagos.js).
// Va ANTES de GET /:id para que no lo capture como un id.
// ══════════════════════════════════════════════════════════════════════════════
router.get('/pagos-pendientes-validacion', authenticate, async (req, res) => {
  try {
    if (!['admin', 'tesoreria'].includes(req.user.role)) {
      return res.status(403).json({ error: 'Solo Admin o Tesorería pueden validar pagos electrónicos' });
    }
    const adminId = req.adminId || req.user.uid || req.user.id;
    const { pagoPendienteValidacion } = require('../services/validacionPagos');
    const snap = await db.collection('orders').where('adminId', '==', adminId).where('pagado', '==', true).limit(1500).get();
    const snapFlag = await db.collection('orders').where('adminId', '==', adminId).where('pagoVirtualPendienteValidar', '==', true).limit(500).get();
    const vistos = new Set();
    const pendientes = [];
    for (const d of [...snap.docs, ...snapFlag.docs]) {
      if (vistos.has(d.id)) continue;
      vistos.add(d.id);
      const o = d.data();
      if (!pagoPendienteValidacion(o)) continue;
      pendientes.push({
        id: d.id,
        numeroOrden: o.numeroOrden || '',
        clienteNombre: o.clienteNombre || '',
        total: Number(o.total) || 0,
        formaPago: o.formaPago || '',
        estado: o.estado || '',
        fechaPago: o.fechaPago || null,
        pagadoPorNombre: o.pagadoPorNombre || o.pagoRegistradoPorNombre || null,
        fotoTransferenciaUrl: o.fotoTransferenciaUrl || null,
        cajaSugeridaId: o.cajaSugeridaId || null,
        pagoReportadoAnny: o.pagoReportadoAnny || null,
        createdAt: o.createdAt?.seconds ? o.createdAt.seconds * 1000 : null
      });
    }
    pendientes.sort((a, b) => String(a.fechaPago || '').localeCompare(String(b.fechaPago || '')));
    return res.json({ pendientes, total: pendientes.length, montoTotal: pendientes.reduce((s, p) => s + p.total, 0) });
  } catch (error) {
    console.error('Error listando pagos pendientes:', error);
    res.status(500).json({ error: error.message });
  }
});

router.get('/:id', authenticate, validarTenant('orders'), async (req, res) => {
  try {
    const doc = await db.collection('orders').doc(req.params.id).get();
    if (!doc.exists) return res.status(404).json({ error: 'Orden no encontrada' });
    const dataOrden = doc.data();
    // siguientePaso: el frontend pinta el botón de avance con esto.
    // Una sola fuente de verdad del flujo (la máquina de estados de este archivo).
    // ✅ FIX CAPACIDAD-TENANT-001: el paso se calcula con las capacidades del
    // tenant. Así DetalleOrden.js nunca muestra un botón que el backend va a
    // rechazar (el frontend ya NO calcula el flujo: consume esto).
    const capacidadesDet = await getCapacidades(
      dataOrden.adminId || req.adminId || req.user?.uid || req.user?.id
    );
    res.json({
      id: doc.id, ...dataOrden,
      siguientePaso: pasoSiguiente(dataOrden, capacidadesDet) || null
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// POST /api/orders — Crear orden
// ══════════════════════════════════════════════════════════════════════════════
router.post('/', authenticate, async (req, res) => {
  try {
    const {
      tipoOrden = 'servicio',
      clienteId, clienteNombre, clienteNit, clienteCelular,
      sucursalId, sucursalNombre, sucursalDireccion,
      empresaId, empresaNombre,
      items = [],
      fechaProgramada, horaProgramada,
      prioridad = 'normal',
      mensajeroId, mensajeroNombre,
      notasOrden,
      direccionTarea = '', // ✅ INTERNA-DIR-001: dirección de la tarea interna
      lugarAtencion = 'domicilio',
      formaPago = '',
      requiereFactura = false,
      numeroFactura = '',
      extintorPrestamo = '',
      facturaReferencia, montoCobrar,
      trabajadorAsignadoId, trabajadorAsignadoNombre, trabajadorAsignadoRol,
      subtipoInterna,
      // Ola 2.5: pago adelantado al crear (cliente envió comprobante por anticipado)
      fotoTransferenciaUrl = '',
      pagoAdelantado = false
    } = req.body;

    const esProduccion = tipoOrden === 'produccion' || normalizarLugar(lugarAtencion) === 'produccion';
    const esInterna = tipoOrden === 'interna' || normalizarLugar(lugarAtencion) === 'interna';
    // Interna y producción son operativas: no tienen cliente ni van a ventas.
    const sinCliente = esProduccion || esInterna;

    if (!sinCliente && !clienteId) return res.status(400).json({ error: 'El cliente es obligatorio' });

    // ══════════════════════════════════════════════════════════════════════
    // ✅ CARTERA-BLOQUEO-001: bloqueo por cartera vencida (validación BACKEND).
    // Antes el bloqueo vivía solo en el frontend = hueco de seguridad: se podía
    // crear la orden igual. Ahora el backend valida: si el cliente tiene órdenes
    // vencidas más allá del parámetro de días (contados DESDE que se generó la
    // orden), se bloquea. El admin puede autorizar con su PIN (pinCartera).
    // ══════════════════════════════════════════════════════════════════════
    // ✅ FIX: esCxc y esEfectivo deben declararse ANTES de la validación de
    // cartera (que los usa). Antes se declaraban 115 líneas más abajo, causando
    // "Cannot access 'esCxc' before initialization" y bloqueando la creación de
    // TODA orden. Se declaran una sola vez, aquí arriba.
    // ✅ SALDO-UNICO-001: detección robusta — cualquier variante de crédito/CxC
    // (mayúsculas, tildes, textos personalizados). Antes solo 3 textos exactos:
    // una forma de pago tipo "Credito 30 días" nacía "PAGADA" (caso OS-222).
    const esCxc = esFormaPagoCredito(formaPago);
    // ✅ EFECTIVO-PALABRA-001: es efectivo si el NOMBRE contiene "efectivo"
    // (MAY EFECTIVO, EFECTIVO SAS...). El efectivo se entrega en el cuadre, sin foto.
    const esEfectivo = (formaPago || '').toLowerCase().includes('efectivo');

    if (!sinCliente && clienteId && !esCxc) {
      const adminIdCartera = req.adminId || req.user.uid || req.user.id;
      try {
        const cfgDoc = await db.collection('configuracion').doc(adminIdCartera).get();
        const diasBloqueo = cfgDoc.exists ? (cfgDoc.data().diasBloqueoCartera ?? 30) : 30;

        // Órdenes del cliente pendientes de pago (CxC o no pagadas)
        const snapCartera = await db.collection('orders')
          .where('adminId', '==', adminIdCartera)
          .where('clienteId', '==', clienteId)
          .get();

        const hoy = new Date();
        let diasVencidoMax = 0;
        snapCartera.forEach(d => {
          const o = d.data();
          if (o.estado === 'anulada') return;
          // Solo cuentan las que deben dinero: CxC o no pagadas
          const fpCxc = ['A crédito (CxC)', 'CXC', 'A crédito', 'credito'].includes(o.formaPago);
          const debe = o.estado === 'cxc' || (o.pagado !== true && fpCxc);
          if (!debe) return;
          // Días DESDE que se generó la orden (tu regla)
          const base = o.fechaCreacion || o.createdAt;
          const fechaRef = base ? new Date(base.toDate ? base.toDate() : base) : hoy;
          const dias = Math.floor((hoy - fechaRef) / (1000 * 60 * 60 * 24));
          if (dias > diasVencidoMax) diasVencidoMax = dias;
        });

        // Bloqueado si supera el parámetro (día 31 si son 30 días)
        if (diasVencidoMax > diasBloqueo) {
          const pinCartera = req.body.pinCartera;
          if (!pinCartera) {
            return res.status(403).json({
              error: `Este cliente está BLOQUEADO por cartera vencida (${diasVencidoMax} días). Valide o solicite autorización del administrador para crear la orden.`,
              bloqueadoPorCartera: true,
              diasVencido: diasVencidoMax
            });
          }
          // FIX PIN-UNICO-001 (bug de fondo):
          // ANTES: verificarPinUsuario(adminIdCartera, ...) -> validaba el PIN
          // del ADMIN DUENO DEL TENANT, mientras el frontend validaba el PIN
          // del USUARIO LOGUEADO. Con el PIN correcto igual devolvia 403.
          // AHORA: se valida SIEMPRE el PIN del usuario logueado, y quien puede
          // autorizar se decide por la matriz de roles ('autorizar_cartera').
          const uidAutoriza = req.user.uid || req.user.id;
          const verifPin = await verificarPinUsuario(uidAutoriza, pinCartera, 'autorizar_cartera');
          if (!verifPin.ok) {
            await auditar({
              accion: 'AUTORIZA_CARTERA_FALLIDA',
              descripcion: `${req.user.nombre || req.user.email} intento autorizar cliente bloqueado por cartera y fallo: ${verifPin.error}`,
              usuarioId: uidAutoriza,
              usuarioNombre: req.user.nombre || req.user.email,
              datos: { clienteId, diasVencido: diasVencidoMax, codigo: verifPin.codigo }
            });
            return res.status(403).json({
              error: verifPin.error + ' La orden no se creó.',
              codigo: verifPin.codigo,
              bloqueadoPorCartera: true
            });
          }
          // PIN correcto -> se autoriza y se deja rastro de QUIEN autorizo
          await auditar({
            accion: 'AUTORIZA_CARTERA_VENCIDA',
            descripcion: `${verifPin.usuario.nombre} (${verifPin.usuario.role}) autorizó crear orden a cliente bloqueado por cartera (${diasVencidoMax} días vencido)`,
            usuarioId: uidAutoriza,
            usuarioNombre: verifPin.usuario.nombre,
            datos: { clienteId, diasVencido: diasVencidoMax, autorizadoPor: verifPin.usuario.id }
          });
        }
      } catch (eCartera) {
        // Si la verificación falla por un error técnico, NO bloqueamos la
        // operación (para no frenar la venta), pero lo dejamos en el log.
        console.error('CARTERA-BLOQUEO-001: error verificando cartera:', eCartera.message);
      }
    }

    if (tipoOrden === 'servicio' && items.length === 0) {
      return res.status(400).json({ error: 'La orden debe tener al menos un producto' });
    }
    if (esProduccion && items.length === 0) {
      return res.status(400).json({ error: 'La orden de producción debe tener al menos un equipo a cargar' });
    }

    // ─── Ola 2.5 Bloque 1: validación de Domicilio ─────────────────────────
    // Una orden de Domicilio existe porque el cliente tiene equipos a RECARGAR
    // o someter a MANTENIMIENTO. Si todos los ítems son ventas (extintores
    // nuevos, señalización) o todos son "Cambio" (equipos listos), entonces
    // NO debería ser un Domicilio — debería ser Despacho.
    if (normalizarLugar(lugarAtencion) === 'domicilio') {
      const itemsParaRecogerProcesar = (items || []).filter(it => esItemTaller(it) && !it.esCambio);
      if (itemsParaRecogerProcesar.length === 0) {
        return res.status(400).json({
          error: 'Una orden de DOMICILIO debe tener al menos un equipo a recargar o mantener (sin marcar "Cambio"). Si solo vas a entregar productos, usa el tipo DESPACHO.'
        });
      }
    }

    const tipoFinal = esProduccion ? 'produccion' : (esInterna ? 'interna' : tipoOrden);
    const adminId = req.adminId || req.user.uid || req.user.id;

    // Asegurar que el contador atómico esté inicializado para este tipo+admin
    // (solo hace algo la primera vez; después no agrega latencia significativa).
    await asegurarContadorInicializado(tipoFinal, adminId);

    const numeroOrden = await generarNumeroOrden(tipoFinal, adminId);

    // ✅ PRECIO-CERO-001: ningún item puede quedar en $0 — los servicios no
    // tienen costo, así que la regla es precio > 0. Cortesías = descuento.
    const itemCeroCrear = (items || []).find(it => !(Number(it.precioUnitario) > 0));
    if (itemCeroCrear) {
      return res.status(400).json({ error: `El producto "${itemCeroCrear.nombre || 'sin nombre'}" no puede quedar con precio $0. Usa el campo descuento para cortesías.` });
    }
    const subtotal = items.reduce((sum, item) => {
      const precio = item.precioUnitario || 0;
      const cant = item.cantidad || 1;
      const desc = item.descuento || 0;
      return sum + (precio * cant * (1 - desc / 100));
    }, 0);

    // IVA por empresa: si la empresa tiene IVA > 0 → factura OBLIGATORIA auto.
    // Interna y producción NUNCA tienen IVA ni factura (no son ventas).
    const ivaInfo = empresaId ? await db.collection('companies').doc(empresaId).get().catch(() => null) : null;
    const ivaPct = (esProduccion || esInterna) ? 0 : (ivaInfo?.exists ? (ivaInfo.data().iva || 0) : 0);
    const empresaTieneIva = ivaPct > 0;
    const requiereFacturaFinal = (esProduccion || esInterna) ? false : (empresaTieneIva ? true : !!requiereFactura);
    const ivaValor = Math.round(subtotal * ivaPct / 100);
    const total = subtotal + ivaValor;

    const generaCertificado = tipoFinal === 'servicio' && requiereCertificado(items);
    // esCxc y esEfectivo ya se declararon arriba (antes de la validación de cartera)

    // ¿La orden lleva equipos que DEBEN ir a taller? Solo cuenta recarga/
    // mant/PH que NO estén marcados como "cambio". Un equipo de cambio se
    // entrega listo (no se recoge ni se procesa). Si todos los de recarga
    // son cambio → es venta/entrega, no servicio de taller.
    // ✅ FIX CAPACIDAD-TENANT-001: capacidades del tenant. `adminId` ya está
    // declarado arriba en este handler (ojo con el orden de declaración).
    const capacidadesTenant = await getCapacidades(adminId);

    // Un ítem de recarga/mantenimiento/PH solo cuenta como "equipo de taller"
    // si el tenant TIENE el módulo Taller. Sin el módulo no existe quién
    // procese ni quién saque la orden de 'en_taller' → la orden se cierra en
    // el mismo acto (que es la operación real del suscriptor).
    // Con módulo Taller activo: true && X === X → comportamiento idéntico.
    const tieneEquipoTaller = capacidadesTenant.taller
      && (items || []).some(it => esItemTaller(it) && !it.esCambio);

    // ── ESTADO INICIAL — Ola 2.5 Bloque 1: bug raíz corregido ───────────────
    // ANTES: si era CxC saltaba directo a 'cxc' (línea 611 anterior). Esto rompía
    // Despacho y Domicilio porque esos estados no aparecen en logística.
    // AHORA: el estado inicial se calcula SOLO por tipo de servicio. El "cxc"
    // se asigna SOLO al completar el flujo si la orden quedó sin cobrar.
    const estadoInicial = esProduccion ? 'programada'
      : calcularEstadoInicial(lugarAtencion, requiereFacturaFinal, tieneEquipoTaller, items, capacidadesTenant); // CAPACIDAD-TENANT-001

    // ── PAGO AL CREAR — entra a caja cuando el cliente paga en el momento ─────
    // El cliente está presente y entrega el dinero (oficina o taller con pago
    // inmediato). NO aplica a lo que va por ruta del mensajero (domicilio,
    // despacho, cobranza) ni a CxC. Antes solo miraba 'oficina' y por eso un
    // cliente que recarga su extintor en taller pagando en efectivo NO
    // registraba el dinero en caja → la plata se perdía.
    const lugarNorm = normalizarLugar(lugarAtencion);
    // ✅ PAGO-DOMICILIO-001: la FORMA DE PAGO define si la orden nace pagada,
    // NO el lugar de atención. El pago y el flujo logístico son independientes:
    //   - Efectivo/transferencia/etc. seleccionado = el dinero YA ingresa →
    //     la orden nace PAGADA y entra a caja (aunque sea domicilio: caso del
    //     cliente que paga en oficina y pide que le lleven el producto).
    //   - CxC seleccionado = la deben → el mensajero la cobra en ruta o queda
    //     en cartera. NO entra a caja al crear.
    // El mensajero igual la lleva por su ruta, pero si ya está pagada solo
    // entrega (el cuadre reconoce pagado===true y no la cobra de nuevo).
    // Antes esto solo miraba oficina/taller y el dinero de un domicilio pagado
    // en oficina se embolataba: no entraba al crear ni en el cuadre.
    const clientePresentePaga = !esCxc;
    const pagadoAlCrear = !esProduccion && clientePresentePaga
      && !esCxc && !!formaPago && formaPago !== '';

    // Ola 2.5: si el cliente ya pagó por adelantado (cliente envió comprobante),
    // marcamos pagado pero NO entra a caja todavía. Queda pendiente de validar
    // por Admin/Tesorería (igual que pasaría con un pago virtual del mensajero).
    const esPagoVirtual = formaPago && !esEfectivo && !esCxc; // ✅ EFECTIVO-PALABRA-001
    // ✅ PAGO-ADMIN-001: si quien crea la orden con pago adelantado es el ADMIN,
    // su palabra da fe — no tiene sentido que él mismo valide después su propio
    // pago. Entra directo a caja. Para otros roles sigue esperando validación.
    const esAdmin = req.user.role === 'admin';
    const marcarPagoAdelantado = pagoAdelantado === true && esPagoVirtual && !!fotoTransferenciaUrl && !esAdmin;

    // ✅ PAGO-CUADRE-006: se calcula ANTES de construir la orden (y se guarda en
    // variable reusable) porque, además de decidir los campos pagoValidado/
    // pagoValidadoPor/etc. de la orden, también decide si hay que registrar el
    // ingreso en caja al crear. Antes esto se calculaba inline (IIFE) solo para
    // los campos de la orden y nunca se reutilizaba para la caja: cuando el pago
    // virtual nacía auto-validado (admin/tesorería, PAGO-VALIDACION-003), la
    // orden quedaba pagoValidado:true PERO el ingreso nunca entraba a ninguna
    // caja — ni aquí (el bloque de caja solo cubría efectivo) ni después (el
    // guard de aplicarValidacionPago rechaza validar algo que ya está validado).
    const autoValidacion = (pagadoAlCrear || marcarPagoAdelantado)
      ? camposValidacionAutomatica({ user: req.user, formaPago })
      : {};

    // ── Mini-Ola 2.6: calcular sectorId de la orden ────────────────────────
    // Regla: si hay sucursal → toma sucursal.sectorId (fallback cliente.sectorId).
    // Si NO hay sucursal → toma cliente.sectorId.
    // Si ninguno tiene → null (queda "Sin Asignar" en logística).
    let sectorIdOrden = null;
    if (clienteId) {
      try {
        const clienteDoc = await db.collection('clients').doc(clienteId).get();
        if (clienteDoc.exists) {
          const cli = clienteDoc.data();
          if (sucursalId) {
            const suc = (cli.sucursales || []).find(s => s.id === sucursalId);
            sectorIdOrden = (suc && suc.sectorId) || cli.sectorId || null;
          } else {
            sectorIdOrden = cli.sectorId || null;
          }
        }
      } catch { /* sin sector, queda null */ }
    }

    const nuevaOrden = {
      numeroOrden,
      tipoOrden: tipoFinal,
      estado: estadoInicial,
      historialEstados: [{
        estado: estadoInicial,
        fecha: new Date().toISOString(),
        usuarioId: req.adminId || req.user.uid || req.user.id,
        usuarioNombre: req.user.nombre || req.user.email
      }],
      clienteId: clienteId || null,
      clienteNombre: clienteNombre
        || (esProduccion ? 'PRODUCCIÓN INTERNA' : (esInterna ? 'TAREA INTERNA' : '')),
      clienteNit: clienteNit || '',
      clienteCelular: clienteCelular || '',
      trabajadorAsignadoId: trabajadorAsignadoId || mensajeroId || null,
      trabajadorAsignadoNombre: trabajadorAsignadoNombre || mensajeroNombre || '',
      trabajadorAsignadoRol: trabajadorAsignadoRol || '',
      subtipoInterna: esInterna ? (subtipoInterna || 'tarea') : null,
      clienteDireccionPrincipal: req.body.clienteDireccionPrincipal || '',
      sucursalId: sucursalId || null,
      sucursalNombre: sucursalNombre || '',
      sucursalDireccion: sucursalDireccion || '',
      sectorId: sectorIdOrden,        // Mini-Ola 2.6: sector resuelto para logística
      empresaId: empresaId || '',
      empresaNombre: empresaNombre || '',
      ivaPct,
      items: items.map(item => ({
        productoId: item.productoId || '',
        nombre: item.nombre || '',
        categoria: item.categoria || '',
        cantidad: item.cantidad || 1,
        precioUnitario: item.precioUnitario || 0,
        descuento: item.descuento || 0,
        notas: item.notas || '',
        esCambio: !!item.esCambio,
        codigoQR: item.codigoQR || '',
        subtotalItem: Math.round((item.precioUnitario || 0) * (item.cantidad || 1) * (1 - (item.descuento || 0) / 100))
      })),
      subtotal: Math.round(subtotal),
      ivaValor,
      total: Math.round(total),
      fechaProgramada: ajustarFechaTimezone(fechaProgramada) || null,
      horaProgramada: horaProgramada || null,
      prioridad,
      mensajeroId: mensajeroId || null,
      mensajeroNombre: mensajeroNombre || '',
      notasOrden: notasOrden || '',
      direccionTarea: direccionTarea || '', // ✅ INTERNA-DIR-001
      facturaReferencia: facturaReferencia || null,
      montoCobrar: montoCobrar || 0,
      generaCertificado,
      certificadoGenerado: false,
      certificadoUrl: null,
      // ✅ INTERNA-FLUJO-001: la interna debe fluir como interna, no como
      // domicilio. Antes se guardaba 'domicilio' y construirFlujo la enviaba
      // por recogida→taller→cuadre→CxC. Ahora se enruta a su flujo propio.
      // FIX: en el backend la variable es tipoOrden (no tipoServicio, que no
      // existe aquí y rompía TODA creación de órdenes con error 500).
      lugarAtencion: esProduccion ? 'produccion'
                   : (tipoOrden === 'interna' ? 'interna'
                   : (lugarAtencion || 'domicilio')),
      formaPago: formaPago || '',
      numeroFactura: numeroFactura || '',
      fechaFactura: numeroFactura ? new Date().toISOString() : null,
      extintorPrestamo: extintorPrestamo || '',
      requiereFactura: requiereFacturaFinal,
      // Señal para taller/QR: equipo necesita resolver QR (generar/escanear).
      // NO se crea QR automático aquí (causaba duplicados cada año).
      qrPendiente: !esProduccion && requiereCertificado(items),
      tieneEquipoTaller,
      pagado: pagadoAlCrear || marcarPagoAdelantado,
      montoPagado: (pagadoAlCrear || marcarPagoAdelantado) ? Math.round(total) : 0,
      fechaPago: (pagadoAlCrear || marcarPagoAdelantado) ? new Date().toISOString() : null,
      // Ola 2.5: pago adelantado va a caja DESPUÉS de validación
      dineroEnCaja: pagadoAlCrear && !marcarPagoAdelantado && formaPago === 'Efectivo' ? false : false,
      // Marca pendiente de validación si fue pago electrónico anticipado
      pagoVirtualPendienteValidar: marcarPagoAdelantado,
      // ✅ PAGO-VALIDACION-003 (reemplaza PAGO-ADMIN-002): quien tiene acceso a
      // la cuenta bancaria (admin o tesorería) valida con su propio registro —
      // pedirle que apruebe su propio pago es papeleo, no control. Para los
      // demás roles NADA cambia: el pago queda pendiente de que alguien lo
      // confirme contra el banco. El criterio vive en services/validacionPagos.js.
      ...(Object.keys(autoValidacion).length
        ? autoValidacion
        : { pagoValidado: marcarPagoAdelantado ? false : null }),
      fotoTransferenciaUrl: fotoTransferenciaUrl || null,
      cobradoPorMensajero: false,
      creadoPor: req.user.uid || req.user.id,
      creadoPorId: req.user.uid || req.user.id,   // ✅ FIX: requerido por dashboard comercial
      creadoPorEmail: req.user.email,
      creadoPorNombre: req.user.nombre || req.user.email,
      adminId: req.adminId || req.user.uid || req.user.id,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    };

    const ref = await db.collection('orders').add(nuevaOrden);

    if (tipoFinal !== 'interna' && tipoFinal !== 'produccion') {
      // ✅ INV-KARDEX-001: se pasa el contexto de la orden para que el kardex
      // pueda responder "¿a quién se le vendió?" — sin esto el movimiento
      // quedaría huérfano de cliente y de número de orden.
      await descontarInventario(
        items,
        ref.id,
        { id: ref.id, numeroOrden: nuevaOrden.numeroOrden, clienteId: nuevaOrden.clienteId, clienteNombre: nuevaOrden.clienteNombre },
        { id: req.user.uid || req.user.id, nombre: req.user.nombre || req.user.email }
      );
    }

    if (pagadoAlCrear && !marcarPagoAdelantado) {
      // Solo entra a caja efectivo en oficina. Pago virtual adelantado espera validación.
      await registrarIngresoEnCaja({
        userId: req.adminId || req.user.uid,
        ordenId: ref.id, numeroOrden, clienteNombre,
        monto: Math.round(total), formaPago,
        usuarioEmail: req.user.email, numeroFactura
      });
    } else if (marcarPagoAdelantado && autoValidacion.pagoValidado === true) {
      // ✅ PAGO-CUADRE-006: el pago virtual se auto-validó al crearse (admin/
      // tesorería, PAGO-VALIDACION-003) — hay que registrar el ingreso en caja
      // AHORA, porque el flujo de validación manual nunca se ejecutará (la
      // orden ya nació con pagoValidado:true y aplicarValidacionPago la
      // rechaza por "ya fue validada").
      await registrarIngresoEnCaja({
        userId: req.adminId || req.user.uid,
        ordenId: ref.id, numeroOrden, clienteNombre,
        monto: Math.round(total), formaPago,
        usuarioEmail: req.user.email, numeroFactura
      }).catch(e => console.error('Caja (virtual auto-validado al crear):', e));
    }

    // ── CxC AUTOMÁTICA al crear orden a crédito (cualquier flujo) ─────────────
    if (esCxc && !esProduccion) {
      const yaCxc = await db.collection('cxc').where('ordenId', '==', ref.id).limit(1).get();
      if (yaCxc.empty) {
        await db.collection('cxc').add({
          userId: req.adminId || req.user.uid,
          ordenId: ref.id, numeroOrden,
          numeroFactura: numeroFactura || '',
          clienteNombre, clienteId: clienteId || null,
          monto: Math.round(total), formaPago,
          estado: 'pendiente',
          fechaCreacion: new Date().toISOString(),
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
    }

    // ── QR de cambio: el equipo ya existe (vino de producción). Solo se liga
    // al cliente. NO se genera QR automático (eso ahora lo decide el taller).
    try {
      for (const item of items) {
        if (item.esCambio && item.codigoQR) {
          const qrSnap = await db.collection('qr_equipos')
            .where('codigoQR', '==', item.codigoQR.toUpperCase())
            .limit(1).get();
          if (!qrSnap.empty) {
            await qrSnap.docs[0].ref.update({
              clienteId: clienteId || null,
              propietario: clienteNombre || null,
              ubicacion: sucursalNombre || sucursalDireccion || '',
              empresaId: empresaId || null,
              historial: admin.firestore.FieldValue.arrayUnion({
                fecha: new Date().toISOString(),
                tipo: 'Asignación propietario (cambio)',
                ordenId: ref.id, numeroOrden,
                observaciones: `Equipo de cambio asignado a ${clienteNombre} en orden ${numeroOrden}`
              }),
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            });
          }
        }
      }
    } catch (eQR) { console.warn('Error ligando QR de cambio:', eQR.message); }

    if (requiereFacturaFinal && !numeroFactura) {
      await db.collection('notificaciones').add({
        tipo: 'FACTURA_PENDIENTE',
        ordenId: ref.id, numeroOrden, clienteNombre,
        total: Math.round(total), empresaId,
        mensaje: `Orden ${numeroOrden} requiere factura DIAN — ${clienteNombre} — $${Math.round(total).toLocaleString('es-CO')}`,
        leida: false,
        creadoEn: new Date().toISOString(),
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }

    // ✅ AUDITORIA-DINERO-001: registrar CÓMO nace la orden (forma de pago y si
    // nace pagada o a crédito). Antes solo decía "creó orden X — cliente — $" y
    // no se podía saber si se creó en efectivo, transferencia o CxC — clave para
    // investigar descuadres de caja y ediciones posteriores.
    const estadoPagoTexto = esCxc ? 'A crédito (CxC)'
      : (pagadoAlCrear ? `${formaPago} (Pagada)` : (formaPago || 'Sin definir'));
    const lugarTexto = lugarNorm === 'domicilio' ? '🏠 Domicilio'
      : lugarNorm === 'oficina' ? '🏢 Oficina'
      : lugarNorm === 'taller' ? '🔧 Taller'
      : lugarNorm === 'despacho' ? '📦 Despacho'
      : lugarNorm;

    await auditar({
      accion: 'CREAR_ORDEN',
      descripcion: `${req.user.nombre || req.user.email} creó ${tipoFinal === 'produccion' ? 'orden de producción' : 'orden'} ${numeroOrden} — ${clienteNombre || 'Producción'} — $${total.toLocaleString()}${(tipoFinal !== 'produccion' && tipoFinal !== 'interna') ? ` — ${lugarTexto} · ${estadoPagoTexto}` : ''}`,
      usuarioId: req.adminId || req.user.uid || req.user.id,
      usuarioNombre: req.user.nombre || req.user.email,
      ordenId: ref.id,
      datos: { numeroOrden, clienteNombre, total, tipoOrden: tipoFinal, pagadoAlCrear, esCxc, formaPago, lugarAtencion: lugarNorm }
    });

    // ── Hook vencimientos ─────────────────────────────────────────────────────
    // ✅ VENC-CREACION-001 (2026-07-29): antes esto exigía
    // `estadoInicial === 'completada'` y confiaba en que logistics.js y
    // workshop.js cubrieran los demás flujos. logistics.js NUNCA lo llamó, y
    // el de workshop solo dispara si el taller avanza directo a 'completada'
    // (un único caso de cinco). Resultado medido: 565 de 1.594 órdenes del
    // sistema sin vencimiento, 55% de fuga en los tenants con taller.
    // Ahora la regla es la misma que la de CxC: la orden se crea, entra.
    // El estado y la forma de pago son irrelevantes — el tiempo del pago no
    // tiene nada que ver con el tiempo del servicio. Si luego se anula, sale.
    // El servicio es idempotente: no duplica si ya existen.
    if (!esProduccion && !esInterna) {
      const adminId = req.adminId || req.user?.uid;
      crearVencimientosDeOrden(adminId, {
        ...nuevaOrden,
        id: ref.id,
        clienteTelefono: nuevaOrden.clienteCelular || null,
      }).catch(() => {});
    }

    // ✅ FIX ANNY-NOTIF-001: aviso al cliente de que su pedido quedó creado.
    // Solo órdenes con cliente real que NO son de oficina (el cliente está
    // presente) ni internas/producción (no hay cliente). Fire-and-forget:
    // si Anny no está conectada, no pasa nada y la orden se crea normal.
    if (tipoFinal !== 'interna' && tipoFinal !== 'produccion' &&
        lugarNorm !== 'oficina' && nuevaOrden.clienteCelular) {
      const dirNotif = sucursalDireccion || nuevaOrden.clienteDireccionPrincipal || '';
      // ✅ FIX ANNY-NOTIF-DIR-002: si la orden se creó SIN dirección, antes el
      // mensaje simplemente la omitía y el cliente no tenía forma de detectar
      // el faltante. Ahora se le pide explícitamente: la corrección entra antes
      // de que el mensajero salga, no cuando ya llegó a la dirección errada.
      // NO se hace fallback silencioso a otra dirección del cliente: informar
      // una dirección que no es la de esta orden sería peor que no informarla.
      const msgOrden = `✅ ¡Hola ${clienteNombre}! Tu pedido quedó registrado:\n\n` +
        `📋 Orden: ${numeroOrden}\n` +
        (dirNotif
          ? `📍 Dirección: ${dirNotif}\n`
          : `📍 Dirección: no la tenemos registrada — por favor respóndenos con la dirección de entrega.\n`) +
        `💰 Valor: $${Math.round(total).toLocaleString('es-CO')}\n\n` +
        (dirNotif ? `Si la dirección no es correcta, respóndenos a este chat y la corregimos.\n\n` : '') +
        `Te mantendremos informado del avance. ¡Gracias por confiar en nosotros! 🙌`;
      // ✅ ANNY-VENTA-034: si el tenant activó la confirmación de venta,
      // el aviso sale con medios de pago y deja marcada la misión
      // CONFIRMACION_VENTA (la respuesta del cliente se atiende como pago/
      // entrega, no como consulta comercial nueva). Si no la activó, se
      // conserva el aviso clásico. Ambos fire-and-forget.
      notificarVentaCliente(nuevaOrden.adminId, {
        celular: nuevaOrden.clienteCelular,
        nombreCliente: clienteNombre,
        numeroOrden,
        numeroFactura,   // ✅ ANNY-COBRANZA-066: se nombra la factura si ya existe
        empresaId: nuevaOrden.empresaId,   // ✅ ANNY-EMPRESA-067: la cuenta de pago sale de la empresa de la orden
        descripcion: (items || []).map(i => i.nombre || i.descripcion || '').filter(Boolean).slice(0, 3).join(', '),
        total
      }).then(r => {
        if (!r.ok && r.error === 'aviso_desactivado') {
          return notificarClienteWhatsApp(nuevaOrden.adminId, nuevaOrden.clienteCelular, msgOrden);
        }
      }).catch(() => {});
    }

    res.status(201).json({ id: ref.id, ...nuevaOrden });
  } catch (error) {
    console.error('Error creando orden:', error);
    res.status(500).json({ error: error.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// PUT /api/orders/:id — Editar orden
// ══════════════════════════════════════════════════════════════════════════════
router.put('/:id', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const ordenRef = db.collection('orders').doc(id);
    const ordenDoc = await ordenRef.get();
    if (!ordenDoc.exists) return res.status(404).json({ error: 'Orden no encontrada' });

    const actual = ordenDoc.data();
    const {
      items, fechaProgramada, horaProgramada, prioridad,
      mensajeroId, mensajeroNombre, notasOrden,
      sucursalId, sucursalNombre, sucursalDireccion,
      // FIX: campos que faltaban en el PUT
      formaPago,
      clienteId, clienteNombre, clienteNit, clienteCelular, clienteDireccionPrincipal,
      empresaId, empresaNombre,
    } = req.body;

    const estadosEditables = ['programada', 'en_ruta_recogida'];
    if (!estadosEditables.includes(actual.estado) && req.user.role !== 'admin') {
      return res.status(400).json({ error: `No se puede editar una orden en estado "${ESTADO_LABELS[actual.estado]}"` });
    }

    const cambios = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };

    if (items) {
      // ✅ PRECIO-CERO-001: misma regla que en creación
      const itemCeroEdit = items.find(it => !(Number(it.precioUnitario) > 0));
      if (itemCeroEdit) {
        return res.status(400).json({ error: `El producto "${itemCeroEdit.nombre || 'sin nombre'}" no puede quedar con precio $0. Usa el campo descuento para cortesías.` });
      }
      const subtotal = items.reduce((sum, item) => {
        return sum + ((item.precioUnitario || 0) * (item.cantidad || 1) * (1 - (item.descuento || 0) / 100));
      }, 0);
      const ivaValor = Math.round(subtotal * (actual.ivaPct || 0) / 100);
      cambios.items = items.map(item => ({
        productoId: item.productoId || '',
        nombre: item.nombre || '',
        categoria: item.categoria || '',
        cantidad: item.cantidad || 1,
        precioUnitario: item.precioUnitario || 0,
        descuento: item.descuento || 0,
        notas: item.notas || '',
        esCambio: !!item.esCambio,
        codigoQR: item.codigoQR || '',
        subtotalItem: Math.round((item.precioUnitario || 0) * (item.cantidad || 1) * (1 - (item.descuento || 0) / 100))
      }));
      cambios.subtotal = Math.round(subtotal);
      cambios.ivaValor = ivaValor;
      cambios.total = Math.round(subtotal + ivaValor);
      cambios.generaCertificado = requiereCertificado(items);
      cambios.qrPendiente = requiereCertificado(items);
    }

    // ✅ SALDO-UNICO-001: coherencia de pago al editar.
    // (a) Si la forma de pago cambia a CRÉDITO y el dinero NO está en caja ni
    //     validado, la orden deja de estar "pagada" (causa raíz OS-222: nacía
    //     pagada, la editaban a crédito y el flag quedaba encendido).
    // (b) Si cambió el total, el saldo se recalcula: si queda saldo, la orden
    //     pasa a "parcial" y el saldo es cobrable; nunca queda pagado > total.
    const formaPagoFinalEdit = formaPago !== undefined ? formaPago : actual.formaPago;
    const cambioACredito = esFormaPagoCredito(formaPagoFinalEdit)
      && actual.dineroEnCaja !== true && actual.pagoValidado !== true;
    if (cambioACredito && (actual.pagado === true || (Number(actual.montoPagado) || 0) > 0)) {
      cambios.pagado = false;
      cambios.montoPagado = 0;
      cambios.fechaPago = null;
      cambios.cxcSaldo = cambios.total !== undefined ? cambios.total : (actual.total || 0);
      cambios.cxcEstado = 'pendiente';
      cambios.historialEstados = admin.firestore.FieldValue.arrayUnion({
        estado: actual.estado,
        fecha: new Date().toISOString(),
        usuarioId: req.user.uid || req.user.id,
        usuarioNombre: req.user.nombre || req.user.email,
        accion: 'PAGO_RESETEADO_CREDITO',
        nota: 'La forma de pago cambió a crédito sin dinero en caja — la orden vuelve a estado de deuda (SALDO-UNICO-001)'
      });
    } else if (cambios.total !== undefined && cambios.total !== (actual.total || 0)) {
      const epEdit = estadoPagoDe(cambios.total, actual.montoPagado);
      const teniaPago = (Number(actual.montoPagado) || 0) > 0 || actual.pagado === true;
      if (teniaPago) {
        cambios.pagado = epEdit.pagado;
        cambios.montoPagado = Math.min(Number(actual.montoPagado) || 0, cambios.total);
        cambios.cxcSaldo = epEdit.saldoPendiente;
        cambios.cxcEstado = epEdit.cxcEstado;
      } else if (actual.estado === 'cxc' || actual.cxcSaldo !== undefined) {
        cambios.cxcSaldo = epEdit.saldoPendiente;
      }
    }

    if (fechaProgramada !== undefined) cambios.fechaProgramada = ajustarFechaTimezone(fechaProgramada) || null;
    if (horaProgramada !== undefined) cambios.horaProgramada = horaProgramada;
    if (prioridad) cambios.prioridad = prioridad;
    if (mensajeroId !== undefined) { cambios.mensajeroId = mensajeroId; cambios.mensajeroNombre = mensajeroNombre || ''; }
    if (notasOrden !== undefined) cambios.notasOrden = notasOrden;
    if (req.body.direccionTarea !== undefined) cambios.direccionTarea = req.body.direccionTarea; // ✅ INTERNA-DIR-001
    if (sucursalId !== undefined) {
      cambios.sucursalId = sucursalId;
      cambios.sucursalNombre = sucursalNombre || '';
      cambios.sucursalDireccion = sucursalDireccion || '';
    }
    // FIX: guardar formaPago, cliente y empresa al editar
    if (formaPago !== undefined) cambios.formaPago = formaPago;
    if (clienteId !== undefined) {
      cambios.clienteId = clienteId;
      cambios.clienteNombre = clienteNombre || '';
      cambios.clienteNit = clienteNit || '';
      cambios.clienteCelular = clienteCelular || '';
      if (clienteDireccionPrincipal !== undefined) cambios.clienteDireccionPrincipal = clienteDireccionPrincipal;
    }
    if (empresaId !== undefined) {
      cambios.empresaId = empresaId;
      cambios.empresaNombre = empresaNombre || '';
    }

    await ordenRef.update(cambios);

    // ✅ AUDITORIA-DINERO-001: registrar el ANTES → DESPUÉS de los campos
    // sensibles (dinero). Antes la auditoría solo decía "editó orden X" sin
    // decir QUÉ cambió — imposible investigar descuadres como la OS-0024 que
    // Luzma editó 3 veces. Ahora queda el rastro exacto. Es liviano: solo
    // compara valores ya en memoria (actual vs cambios), sin queries extra.
    const fmtMoneda = (v) => `$${(Number(v) || 0).toLocaleString('es-CO')}`;
    const camposSensibles = [
      { key: 'formaPago',    label: 'Forma de pago' },
      { key: 'total',        label: 'Total',        money: true },
      { key: 'montoPagado',  label: 'Monto pagado', money: true },
      { key: 'pagado',       label: 'Estado de pago', map: (v) => v === true ? 'Pagada' : 'Pendiente/CxC' },
      { key: 'clienteNombre',label: 'Cliente' },
    ];
    const diffs = [];
    for (const c of camposSensibles) {
      if (cambios[c.key] === undefined) continue;
      const antes = actual[c.key];
      const despues = cambios[c.key];
      if (antes === despues) continue;
      const fmt = c.money ? fmtMoneda : (c.map || ((x) => x ?? '—'));
      diffs.push(`${c.label}: ${fmt(antes)} → ${fmt(despues)}`);
    }
    // ¿Cambiaron productos/valores? (comparación de cantidad de items o total)
    if (cambios.items !== undefined && Array.isArray(cambios.items)) {
      const nAntes = (actual.items || []).length;
      const nDespues = cambios.items.length;
      if (nAntes !== nDespues) diffs.push(`Productos: ${nAntes} → ${nDespues} ítems`);
    }
    const descripcionEdit = diffs.length > 0
      ? `${req.user.nombre || req.user.email} editó orden ${actual.numeroOrden} — ${diffs.join(' · ')}`
      : `${req.user.nombre || req.user.email} editó orden ${actual.numeroOrden}`;

    await auditar({
      accion: 'EDITAR_ORDEN',
      descripcion: descripcionEdit,
      usuarioId: req.adminId || req.user.uid || req.user.id,
      usuarioNombre: req.user.nombre || req.user.email,
      ordenId: id,
      datos: { campos: Object.keys(cambios), cambiosDinero: diffs }
    });

    res.json({ id, ...cambios });
  } catch (error) {
    console.error('Error editando orden:', error);
    res.status(500).json({ error: error.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// PUT /api/orders/:id/estado — Cambiar estado (AVANCE AUTOMÁTICO EN CASCADA)
// ══════════════════════════════════════════════════════════════════════════════
router.put('/:id/estado', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { notas, numeroFactura, pin, forzar, avanzar } = req.body;
    let nuevoEstado = req.body.nuevoEstado;

    const ordenRef = db.collection('orders').doc(id);
    const ordenDoc = await ordenRef.get();
    if (!ordenDoc.exists) return res.status(404).json({ error: 'Orden no encontrada' });

    const actual = ordenDoc.data();
    const historial = actual.historialEstados || [];
    const usuarioId = req.adminId || req.user.uid || req.user.id;
    const usuarioNombre = req.user.nombre || req.user.email;
    const ahora = () => new Date().toISOString();

    // ✅ FACTURA-FLOW-001: aislamiento multi-tenant (faltaba en este endpoint)
    if (actual.adminId && actual.adminId !== usuarioId) {
      return res.status(403).json({ error: 'No tienes acceso a esta orden' });
    }

    // ✅ FIX CAPACIDAD-TENANT-001: capacidades del tenant DUEÑO de la orden,
    // resueltas UNA sola vez por request (cacheadas 60s en memoria) y
    // reutilizadas en todos los cálculos de flujo de este handler.
    const capacidades = await getCapacidades(actual.adminId || usuarioId);

    // ── ANULACIÓN ─────────────────────────────────────────────────────────────
    // R-02-03: solo Admin/Tesorería con PIN válido pueden anular.
    if (nuevoEstado === 'anulada') {
      if (actual.estado === 'anulada') return res.status(400).json({ error: 'La orden ya está anulada' });

      // Solo Admin puede anular (spec dice "solo Admin"). Tesorería NO.
      if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Solo el administrador puede anular órdenes' });
      }

      // Validar PIN del usuario logueado
      const verificacion = await verificarPinUsuario(req.user.uid || req.user.id, pin, 'anular_orden');
      if (!verificacion.ok) {
        // Registrar intento fallido en auditoría
        await auditar({
          accion: 'ANULACION_PIN_FALLIDO',
          descripcion: `${usuarioNombre} intentó anular ${actual.numeroOrden} con PIN incorrecto`,
          usuarioId, usuarioNombre, ordenId: id,
          documento: actual.numeroOrden,
          datos: { motivo: notas || '', error: verificacion.error }
        });
        return res.status(403).json({ error: verificacion.error });
      }

      if (!notas || !String(notas).trim()) {
        return res.status(400).json({ error: 'Debes indicar el motivo de la anulación' });
      }

      // ✅ INV-KARDEX-001
      await devolverInventario(
        actual.items || [],
        { id, numeroOrden: actual.numeroOrden, clienteId: actual.clienteId, clienteNombre: actual.clienteNombre },
        { id: usuarioId, nombre: usuarioNombre }
      );

      // ✅ FIX CAJA-001: revertir caja si el dinero ya había entrado
      let cajaRevertida = null;
      if (actual.dineroEnCaja === true && actual.total > 0) {
        try {
          // Buscar el movimiento original de esta orden
          // Solo filtramos por ordenId para evitar índice compuesto
          const movSnap = await db.collection('movimientos')
            .where('ordenId', '==', id)
            .limit(5).get();
          // Filtrar ingreso en memoria
          const movDocs = movSnap.docs.filter(d => d.data().tipo === 'ingreso');
          const movSnapFiltrado = { empty: movDocs.length === 0, docs: movDocs };

          if (!movSnapFiltrado.empty) {
            const movData = movSnapFiltrado.docs[0].data();
            const cajaId = movData.cajaId;
            const montoRevertir = movData.monto || actual.total || 0;

            if (cajaId && cajaId !== 'sin_asignar' && montoRevertir > 0) {
              const cajaRef = db.collection('cajas').doc(cajaId);
              const cajaDoc = await cajaRef.get();
              if (cajaDoc.exists) {
                const saldoActual = Number(cajaDoc.data().saldo) || 0;
                await cajaRef.update({
                  saldo: saldoActual - montoRevertir,
                  updatedAt: admin.firestore.FieldValue.serverTimestamp()
                });
                // Registrar egreso por anulación
                await db.collection('movimientos').add({
                  userId: req.adminId || req.user.uid,
                  cajaId,
                  tipo: 'egreso',
                  concepto: `ANULACIÓN ${actual.numeroOrden} — ${actual.clienteNombre || ''} — ${String(notas).trim()}`,
                  monto: montoRevertir,
                  referencia: actual.numeroOrden,
                  ordenId: id,
                  formaPago: actual.formaPago || '',
                  esAnulacion: true,
                  creadoPor: usuarioNombre,
                  createdAt: admin.firestore.FieldValue.serverTimestamp()
                });
                cajaRevertida = { cajaId, montoRevertido: montoRevertir };
              }
            }
          }
        } catch (eCaja) {
          console.error('Error revirtiendo caja al anular:', eCaja);
          // No bloqueamos la anulación si falla la reversión de caja
        }
      }

      historial.push({ estado: 'anulada', fecha: ahora(), usuarioId, usuarioNombre, notas: notas || '' });
      await ordenRef.update({
        estado: 'anulada',
        historialEstados: historial,
        anuladaPor: usuarioNombre,
        anuladaEn: ahora(),
        motivoAnulacion: String(notas).trim(),
        dineroEnCaja: false, // ✅ marcar que ya no está en caja
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      // ✅ VENC-CREACION-001: "si luego la anulan, sale de vencimiento".
      // Fire-and-forget: solo retira los vencimientos con origenDato 'orden'
      // que apunten a ESTA orden. Los importados nunca se tocan.
      anularVencimientosDeOrden(actual.adminId || usuarioId, id).catch(() => {});

      await auditar({
        accion: 'ANULAR_ORDEN',
        descripcion: `${usuarioNombre} anuló orden ${actual.numeroOrden} — Motivo: ${notas}${cajaRevertida ? ` — Caja revertida: -$${cajaRevertida.montoRevertido.toLocaleString('es-CO')}` : ''}`,
        usuarioId, usuarioNombre, ordenId: id,
        documento: actual.numeroOrden,
        datos: { estadoAnterior: actual.estado, motivo: notas, cajaRevertida }
      });
      return res.json({ id, estado: 'anulada', historialEstados: historial, cajaRevertida });
    }

    // ══════════════════════════════════════════════════════════════════════════
    // ✅ FACTURA-FLOW-001: COMPUERTA DE ROLES DEL AVANCE DE ESTADOS
    // ──────────────────────────────────────────────────────────────────────────
    // Antes este endpoint NO validaba rol para avances normales: la restricción
    // "solo admin avanza" vivía únicamente en el frontend (hueco de seguridad).
    // Ahora:
    //   - admin: control total, como siempre.
    //   - comercial/tesorería: ÚNICA jugada permitida — registrar el N° de
    //     factura DIAN con la orden en 'facturado'. El backend calcula el paso
    //     y la cascada automática hace el resto (la orden aterriza en logística
    //     sin esperar al administrador). Registrar la factura ES el evento que
    //     avanza la orden.
    //   - demás roles: 403 (mensajeros y taller usan sus propios endpoints).
    // ══════════════════════════════════════════════════════════════════════════
    if (req.user.role !== 'admin') {
      const facturaEnviada = typeof numeroFactura === 'string' && numeroFactura.trim().length > 0;
      const esJugadaFactura =
        ['comercial', 'tesoreria'].includes(req.user.role) &&
        actual.estado === 'facturado' &&
        facturaEnviada;
      if (!esJugadaFactura) {
        return res.status(403).json({
          error: 'Tu rol solo puede registrar el número de factura DIAN en órdenes en estado Facturado. Los demás avances los realiza el administrador.'
        });
      }
      if (forzar) {
        return res.status(403).json({ error: 'Solo el administrador puede forzar transiciones' });
      }
      // Modo seguro obligatorio: el backend calcula el paso — un rol no-admin
      // nunca elige estados arbitrarios.
      nuevoEstado = 'auto';
    }

    if (!ESTADOS.includes(nuevoEstado) && nuevoEstado !== 'auto' && avanzar !== true) {
      return res.status(400).json({ error: `Estado inválido. Válidos: ${ESTADOS.join(', ')}` });
    }

    // ══════════════════════════════════════════════════════════════════════════
    // VALIDACIÓN DE TRANSICIÓN LEGAL — la máquina de estados manda (Ola 3)
    // ──────────────────────────────────────────────────────────────────────────
    // Antes, este endpoint aceptaba CUALQUIER estado válido aunque no fuera el
    // paso legal. Una pantalla sin refrescar podía enviar un estado viejo y la
    // orden RETROCEDÍA (bug real: orden en En Ruta Entrega devuelta a En Taller).
    // Ahora:
    //   - avanzar: true (o nuevoEstado: 'auto') → el backend calcula el paso.
    //   - nuevoEstado explícito → debe estar en la cadena HACIA ADELANTE del
    //     flujo de la orden. Retrocesos y estados de otro flujo se rechazan.
    //   - Admin puede forzar con { forzar: true } — queda auditado.
    // ══════════════════════════════════════════════════════════════════════════
    const tallerVal = ordenTieneTaller(actual);
    // reparacion_proceso es una pausa dentro de taller: valida como en_taller.
    const estadoBaseVal = actual.estado === 'reparacion_proceso' ? 'en_taller' : actual.estado;
    const flujoVal = construirFlujo(actual.lugarAtencion, actual.requiereFactura, tallerVal, capacidades); // CAPACIDAD-TENANT-001

    // Cadena de estados alcanzables hacia adelante desde el estado actual.
    const alcanzables = new Set();
    let cursorVal = estadoBaseVal;
    let guardiaVal = 0;
    while (guardiaVal++ < 12) {
      const pasoVal = flujoVal[cursorVal];
      if (!pasoVal || !pasoVal.siguiente || alcanzables.has(pasoVal.siguiente)) break;
      alcanzables.add(pasoVal.siguiente);
      cursorVal = pasoVal.siguiente;
    }
    // Salidas legales fuera de la cadena lineal:
    if (actual.estado === 'reparacion_proceso') alcanzables.add('en_taller');
    if (actual.estado === 'entrega_cobranza') alcanzables.add('cxc');       // no pagó → cartera
    if (actual.estado === 'cuadre_dinero') { alcanzables.add('completada'); alcanzables.add('cxc'); }
    if (actual.estado === 'cxc') alcanzables.add('completada');             // cobro registrado

    // Modo AVANZAR: el backend decide el siguiente paso. El frontend ya no
    // necesita (ni debe) calcular el flujo por su cuenta.
    if (avanzar === true || nuevoEstado === 'auto') {
      const pasoAuto = flujoVal[estadoBaseVal];
      if (!pasoAuto || !pasoAuto.siguiente) {
        return res.status(400).json({
          error: `La orden está en "${ESTADO_LABELS[actual.estado] || actual.estado}" y no tiene siguiente paso en su flujo.`,
          estadoActual: actual.estado
        });
      }
      nuevoEstado = pasoAuto.siguiente;
    }

    const transicionLegal = nuevoEstado === actual.estado || alcanzables.has(nuevoEstado);
    if (!transicionLegal) {
      if (forzar === true && req.user.role === 'admin') {
        await auditar({
          accion: 'TRANSICION_FORZADA',
          descripcion: `${usuarioNombre} FORZÓ ${actual.numeroOrden}: ${ESTADO_LABELS[actual.estado] || actual.estado} → ${ESTADO_LABELS[nuevoEstado] || nuevoEstado}`,
          usuarioId, usuarioNombre, ordenId: id,
          documento: actual.numeroOrden,
          datos: { estadoAnterior: actual.estado, estadoForzado: nuevoEstado }
        });
      } else {
        return res.status(409).json({
          error: `La orden ${actual.numeroOrden} está en "${ESTADO_LABELS[actual.estado] || actual.estado}" y no puede pasar a "${ESTADO_LABELS[nuevoEstado] || nuevoEstado}". Refresca la pantalla: es posible que otro usuario ya la haya avanzado.`,
          estadoActual: actual.estado,
          transicionInvalida: true
        });
      }
    }

    // ── BLOQUEO: Orden Interna no se completa sin egreso definitivo ─────────
    // R-02-05: una OI no puede cerrarse hasta que tenga un egreso (no provisional)
    // asociado por número de orden.
    if (nuevoEstado === 'completada' && actual.tipoOrden === 'interna') {
      const snapEgr = await db.collection('egresos')
        .where('numeroOrdenInterna', '==', actual.numeroOrden)
        .get();
      const tieneDefinitivo = snapEgr.docs.some(d => {
        const e = d.data();
        return e.tipo !== 'provisional' && e.estado === 'PAGADO';
      });
      if (!tieneDefinitivo) {
        return res.status(400).json({
          error: 'No puedes cerrar esta orden interna sin el egreso definitivo (factura del proveedor + cuadre del vuelto).'
        });
      }
    }

    // ── BLOQUEO: Orden con extintor de préstamo no devuelto ─────────────────
    // Ola 2.5 Bloque 1: si la orden tiene un extintor de préstamo asignado al
    // cliente y NO se ha registrado su devolución, no se puede completar.
    // El extintor se quedaría perdido en el cliente.
    if ((nuevoEstado === 'completada' || nuevoEstado === 'cuadre_dinero') &&
        actual.extintorPrestamo && !actual.prestamoDevuelto) {
      return res.status(400).json({
        error: `No puedes cerrar esta orden sin recoger el extintor de préstamo (${actual.extintorPrestamo}). Marca la devolución desde Logística o la orden quedará en deuda con el cliente.`,
        prestamoPendiente: true,
        codigoPrestamo: actual.extintorPrestamo
      });
    }

    const cambios = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };
    const facturaLimpia = numeroFactura ? numeroFactura.trim().toUpperCase()
                                        : (actual.numeroFactura || '');
    if (facturaLimpia) {
      // ✅ FACTURA-FLOW-001: corregir un N° ya registrado = solo admin.
      // El número de factura es dato fiscal: la primera escritura está abierta
      // a los roles autorizados; cualquier corrección posterior es del admin.
      if (actual.numeroFactura && facturaLimpia !== actual.numeroFactura && req.user.role !== 'admin') {
        return res.status(403).json({
          error: `Esta orden ya tiene registrada la factura ${actual.numeroFactura}. Solo el administrador puede corregir un número de factura.`
        });
      }
      // ✅ FACTURA-FLOW-001: detección de factura duplicada por empresa.
      // Protege el consecutivo DIAN de errores de transcripción. Si el índice
      // de Firestore aún no existe, NO se bloquea la operación (se loguea).
      if (facturaLimpia !== (actual.numeroFactura || '')) {
        try {
          const dupSnap = await db.collection('orders')
            .where('adminId', '==', actual.adminId || usuarioId)
            .where('empresaId', '==', actual.empresaId || '')
            .where('numeroFactura', '==', facturaLimpia)
            .limit(1).get();
          if (!dupSnap.empty && dupSnap.docs[0].id !== id) {
            const dup = dupSnap.docs[0].data();
            return res.status(400).json({
              error: `El número de factura ${facturaLimpia} ya está registrado en la orden ${dup.numeroOrden} de la misma empresa. Verifica el consecutivo antes de continuar.`,
              facturaDuplicada: true,
              ordenExistente: dup.numeroOrden
            });
          }
        } catch (eDup) {
          console.warn('FACTURA-FLOW-001: verificación de duplicados omitida (posible índice faltante):', eDup.message);
        }
      }
      cambios.numeroFactura = facturaLimpia;
      // La fecha de la factura = el día que se digita el N° por primera vez.
      // No se sobrescribe si la orden ya tenía factura.
      if (!actual.fechaFactura) cambios.fechaFactura = new Date().toISOString();
    }

    // ── VALIDACIÓN FACTURA DIAN — integral, cualquier flujo ──────────────────
    // Si la orden REQUIERE factura y no tiene N°, no puede avanzar a un estado
    // que la cierre o la mande a cartera. Esto incluye CxC con empresa con IVA
    // (una CxC con IVA igual necesita su factura DIAN — Error 4 corregido).
    const tallerActual = ordenTieneTaller(actual);
    const flujoOrden = construirFlujo(actual.lugarAtencion, actual.requiereFactura, tallerActual, capacidades); // CAPACIDAD-TENANT-001
    const pasoDesdeActual = flujoOrden[actual.estado];

    // Estados donde la orden ya no debería seguir sin factura si la requiere.
    const estadosQueExigenFactura = [
      'facturado', 'completada', 'cxc', 'en_ruta_entrega',
      'entrega_cobranza', 'cuadre_dinero', 'listo_entregar'
    ];
    const cruzaFacturacion =
      nuevoEstado === 'facturado' ||
      actual.estado === 'facturado' ||
      estadosQueExigenFactura.includes(nuevoEstado) ||
      (pasoDesdeActual && pasoDesdeActual.requiereFacturaAntes);

    if (actual.requiereFactura && !facturaLimpia && cruzaFacturacion) {
      return res.status(400).json({
        error: 'Esta orden requiere número de factura DIAN antes de continuar.',
        requiereFactura: true,
        estadoActual: actual.estado
      });
    }

    // ── AVANCE AUTOMÁTICO EN CASCADA ──────────────────────────────────────────
    let estadoCursor = nuevoEstado;
    if (estadoCursor !== actual.estado) {
      historial.push({ estado: estadoCursor, fecha: ahora(), usuarioId, usuarioNombre, notas: notas || '' });
    }

    let guardia = 0;
    while (guardia++ < 12) {
      const flujo = construirFlujo(actual.lugarAtencion, actual.requiereFactura, tallerActual, capacidades); // CAPACIDAD-TENANT-001
      const paso = flujo[estadoCursor];
      if (!paso) break;
      if (!paso.auto) break;
      if (paso.requiereFacturaAntes && !facturaLimpia) break;
      estadoCursor = paso.siguiente;
      historial.push({
        estado: estadoCursor, fecha: ahora(), usuarioId, usuarioNombre,
        notas: facturaLimpia ? `Avance automático (N° factura ${facturaLimpia})` : 'Avance automático del sistema'
      });
    }

    cambios.estado = estadoCursor;
    cambios.historialEstados = historial;

    // ── FIX Bug 3+4: ADMIN SIN MENSAJERO ──────────────────────────────────────
    // Si el flujo terminó en 'cuadre_dinero' pero NO hay mensajero asignado,
    // significa que admin/tesorería avanzó la orden directamente sin que un
    // mensajero la operara. En ese caso no hay a quién cuadrar con PIN, así que:
    //   - Saltamos a 'completada' directamente
    //   - Si era efectivo y está pagada, registramos el movimiento en caja
    //     'Efectivo' (no requiere PIN porque no hay mensajero)
    //   - Si era virtual, simplemente cerramos (la validación quedó pendiente
    //     por separado o ya se hizo en /api/orders/:id/pago)
    if (estadoCursor === 'cuadre_dinero' && !actual.mensajeroId && !actual.trabajadorAsignadoId) {
      // Saltar a completada
      estadoCursor = 'completada';
      cambios.estado = 'completada';
      historial.push({
        estado: 'completada', fecha: ahora(), usuarioId, usuarioNombre,
        notas: 'Cierre automático (sin mensajero — no requiere cuadre)'
      });
      cambios.historialEstados = historial;
      cambios.fechaCompletada = ahora();

      // Si fue pagada en efectivo, registrar el ingreso en caja.
      // ✅ FIX AVANZAR-NO-DUPLICA-001 (caso real OS-0475): ANTES este bloque
      // sumaba actual.total DIRECTO a la caja Efectivo, sin pasar por el
      // candado. Si el dinero YA había entrado (pago registrado, cobro del
      // mensajero, CxC), avanzar la orden lo duplicaba en caja. AHORA todo
      // pasa por registrarIngresoEnCaja: el candado por monto garantiza que
      // jamás entra más que el total de la orden. Si el dinero ya estaba
      // completo en caja, la función devuelve 'duplicado' y no suma nada.
      const esEfectivoPagado = actual.pagado === true
        && /efectivo/i.test(actual.formaPago || '');

      if (esEfectivoPagado) {
        try {
          const resCajaAvance = await registrarIngresoEnCaja({
            userId: usuarioId,
            ordenId: id,
            numeroOrden: actual.numeroOrden,
            clienteNombre: actual.clienteNombre || '',
            monto: Number(actual.total) || 0,
            formaPago: actual.formaPago || 'Efectivo',
            usuarioEmail: usuarioNombre,
            numeroFactura: actual.numeroFactura || ''
          });
          console.log(`[orders] Cierre admin sin mensajero (${actual.numeroOrden}):`, resCajaAvance?.tipo, resCajaAvance?.mensaje || '');
        } catch (errCaja) {
          console.error(`[orders] Error registrando ingreso en caja para ${actual.numeroOrden}:`, errCaja.message);
          // No bloqueamos la finalización por esto. Solo logueamos.
        }
      }
    }

    if ((estadoCursor === 'cuadre_dinero' || estadoCursor === 'completada')
        && actual.generaCertificado && !actual.certificadoGenerado) {
      cambios.certificadoGenerado = true;
      cambios.certificadoFecha = ahora();
      const proximoAño = new Date();
      proximoAño.setFullYear(proximoAño.getFullYear() + 1);
      cambios.alertaRenovacion = proximoAño.toISOString();
    }

    // ── Ola 2.5 Bloque 2: cuando una OP se completa ─────────────────────────
    // 1) Descuenta componentes del inventario (los insumos que el taller consumió).
    // 2) Suma cada producto terminado al stock (composición inversa).
    // 3) Genera un QR por cada unidad producida (queda "sin asignar" hasta
    //    que se venda).
    let qrGenerados = 0;
    if (actual.tipoOrden === 'produccion' &&
        (estadoCursor === 'completada' || estadoCursor === 'cuadre_dinero') &&
        actual.estado !== 'completada' && actual.estado !== 'cuadre_dinero') {

      // 1) Descontar componentes de cada producto compuesto producido
      for (const item of (actual.items || [])) {
        if (!item.productoId) continue;
        const cant = Number(item.cantidad) || 0;
        if (cant <= 0) continue;
        try {
          const prodDoc = await db.collection('products').doc(item.productoId).get();
          if (!prodDoc.exists) continue;
          const prod = prodDoc.data();
          if (prod.tipo === 'compuesto' && prod.componentes?.length > 0) {
            for (const comp of prod.componentes) {
              if (!comp.productoId) continue;
              try {
                // ✅ INV-KARDEX-001: consumo de componentes en orden de producción.
                await ledger.registrarMovimiento({
                  productoId: comp.productoId,
                  tipo: ledger.TIPOS.CONSUMO_PRODUCCION,
                  cantidad: comp.cantidad * cant,
                  origenTipo: 'orden', origenId: id,
                  origenNumero: actual.numeroOrden || null,
                  usuarioId, usuarioNombre,
                  motivo: `Producción de ${item.nombre || 'producto terminado'}`
                });
              } catch (e) {
                console.warn(`Error descontando componente ${comp.productoId} en OP:`, e.message);
              }
            }
          }
        } catch (e) {
          console.error(`Error leyendo producto ${item.productoId} para descontar componentes:`, e.message);
        }
      }

      // 2) Sumar stock del producto terminado
      for (const item of (actual.items || [])) {
        if (!item.productoId) continue;
        const cant = Number(item.cantidad) || 0;
        if (cant <= 0) continue;
        try {
          // ✅ INV-KARDEX-001: alta del producto terminado.
          await ledger.registrarMovimiento({
            productoId: item.productoId,
            tipo: ledger.TIPOS.ENTRADA_PRODUCCION,
            cantidad: cant,
            origenTipo: 'orden', origenId: id,
            origenNumero: actual.numeroOrden || null,
            usuarioId, usuarioNombre,
            motivo: 'Producto terminado en orden de producción'
          });
        } catch (e) {
          console.error(`Error sumando stock de ${item.productoId}:`, e.message);
        }
      }

      // 2) Generar un QR por cada unidad producida (sin propietario)
      const adminIdQR = req.adminId || userId;
      for (const item of (actual.items || [])) {
        if (!item.productoId) continue;
        const cant = Number(item.cantidad) || 0;
        for (let i = 0; i < cant; i++) {
          try {
            // Código QR consecutivo por admin: QR-PRO-XXXX
            const counterRef = db.collection('counters').doc(`${adminIdQR}_qr_produccion`);
            const num = await db.runTransaction(async tx => {
              const doc = await tx.get(counterRef);
              const v = doc.exists ? (Number(doc.data().value) || 0) : 0;
              const nuevo = v + 1;
              tx.set(counterRef, { value: nuevo, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
              return nuevo;
            });
            const codigoQR = `QR-PRO-${String(num).padStart(4, '0')}`;

            await db.collection('qr_equipos').add({
              codigoQR,
              productoId: item.productoId,
              productoNombre: item.nombre,
              estado: 'sin_asignar',
              origen: 'produccion',
              ordenProduccionId: id,
              ordenProduccionNumero: actual.numeroOrden,
              adminId: adminIdQR,
              fechaProduccion: ahora(),
              propietario: null,
              clienteId: null,
              historial: [{
                fecha: ahora(),
                evento: 'Producido',
                ordenId: id,
                ordenNumero: actual.numeroOrden,
                usuarioId, usuarioNombre
              }],
              createdAt: admin.firestore.FieldValue.serverTimestamp()
            });
            qrGenerados++;
          } catch (e) {
            console.error('Error generando QR auto:', e.message);
          }
        }
      }

      cambios.qrGenerados = qrGenerados;
      cambios.produccionCompletadaEn = ahora();
    }

    await ordenRef.update(cambios);

    // ✅ FACTURA-FLOW-001: rastro dedicado de quién registró la factura DIAN
    if (facturaLimpia && !actual.numeroFactura) {
      await auditar({
        accion: 'FACTURA_REGISTRADA',
        descripcion: `${usuarioNombre} registró la factura DIAN ${facturaLimpia} en ${actual.numeroOrden}`,
        usuarioId, usuarioNombre, ordenId: id,
        documento: actual.numeroOrden,
        datos: { numeroFactura: facturaLimpia, empresaId: actual.empresaId || '', estadoResultante: estadoCursor }
      });
    }

    await auditar({
      accion: 'CAMBIO_ESTADO_ORDEN',
      descripcion: `${usuarioNombre} avanzó ${actual.numeroOrden}: ${ESTADO_LABELS[actual.estado] || actual.estado} → ${ESTADO_LABELS[estadoCursor] || estadoCursor}`,
      usuarioId, usuarioNombre, ordenId: id,
      datos: { estadoAnterior: actual.estado, estadoNuevo: estadoCursor, numeroFactura: facturaLimpia, notas, qrGenerados }
    });

    res.json({
      id, estado: estadoCursor, historialEstados: historial,
      // El frontend usa esto para pintar el botón del siguiente paso — ya no
      // calcula el flujo por su cuenta (una sola fuente de verdad).
      siguientePaso: pasoSiguiente({ ...actual, estado: estadoCursor }, capacidades) || null // CAPACIDAD-TENANT-001
    });
  } catch (error) {
    console.error('Error cambiando estado:', error);
    res.status(500).json({ error: error.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// POST /api/orders/:id/pago — Registrar pago (anti-recobro + avance auto)
// ══════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
// ✅ FACTURA-ATASCO-001 — Guardar el N° de factura DIAN SIN mover el estado
// ──────────────────────────────────────────────────────────────────────────────
// Por qué existe: la validación integral exige el número en 7 estados
// (facturado, completada, cxc, en_ruta_entrega, entrega_cobranza, cuadre_dinero,
// listo_entregar), pero el ÚNICO camino para digitarlo era PUT /:id/estado, que
// además AVANZA la orden. Una orden que llegó a entrega_cobranza o a cxc sin
// número quedaba atascada: el backend pedía la factura y no había dónde
// escribirla (caso real INVERSIONES J GALLO).
//
// Este endpoint NO toca estado, NO toca dinero, NO dispara cascada. Solo escribe
// el dato fiscal que faltaba, con las mismas defensas del flujo normal:
// duplicado por empresa, corrección solo admin, y auditoría.
// ══════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
// ✅ NO-PAGO-001 — Reportar que el cliente NO pagó y mandar la orden a CxC
// ──────────────────────────────────────────────────────────────────────────────
// Caso real OS-0654 (Club Deportivo Sócrates): el mensajero marcó "cobrado" una
// orden que el cliente nunca pagó. Resultado: la plata quedó sumando en el
// cuadre de efectivo del mensajero —tenía que entregar un dinero que nunca
// recibió— y la deuda nunca apareció en cartera.
//
// PRINCIPIOS DE DISEÑO (decididos con la dueña del producto):
//   1. Solo Tesorería y Admin. El mensajero reporta, la oficina reversa.
//   2. NADA se borra ni se edita. La reversión es un movimiento NUEVO
//      (contra-asiento) en la subcolección `movimientosCobro` de la orden.
//      El cobro original queda intacto y auditable para siempre.
//   3. El cuadre YA CERRADO no se toca nunca. Si el dinero ya había entrado a
//      caja, se crea un egreso de ajuste CON FECHA DE HOY. No se reabren
//      períodos conciliados.
//   4. Motivo obligatorio. Sin motivo no hay reversión.
//
// EFECTO EN EL ERI: ninguno en la utilidad. El ingreso se reconoce al generar
// la orden, así que esto solo mueve la contrapartida de caja a cartera.
// Cambia el flujo de efectivo, no el resultado.
// ══════════════════════════════════════════════════════════════════════════════
const MOTIVOS_NO_PAGO = {
  CLIENTE_NO_PAGO:    'El cliente no pagó',
  ERROR_MENSAJERO:    'El mensajero marcó pagado por error',
  CREDITO_AUTORIZADO: 'Quedó a crédito autorizado',
  PAGO_NO_LLEGO:      'Transferencia reportada que nunca llegó',
  CHEQUE_DEVUELTO:    'Cheque devuelto',
  OTRO:               'Otro motivo'
};

router.post('/:id/reversar-cobro', authenticate, validarTenant('orders'), async (req, res) => {
  try {
    const { id } = req.params;
    const usuarioId = req.user.uid || req.user.id;
    const usuarioNombre = req.user.nombre || req.user.email;

    // 1 · Solo Tesorería y Admin.
    if (!['admin', 'tesoreria'].includes(req.user.role)) {
      return res.status(403).json({
        error: 'Solo Tesorería o el Administrador pueden reportar que un cliente no pagó.'
      });
    }

    const motivoCodigo = String(req.body.motivo || '').trim().toUpperCase();
    const notas = String(req.body.notas || '').trim();
    if (!MOTIVOS_NO_PAGO[motivoCodigo]) {
      return res.status(400).json({
        error: 'Motivo obligatorio.',
        motivosValidos: Object.keys(MOTIVOS_NO_PAGO)
      });
    }
    if (motivoCodigo === 'OTRO' && !notas) {
      return res.status(400).json({ error: 'Con motivo "Otro" tenés que escribir la explicación.' });
    }

    const ordenRef = db.collection('orders').doc(id);
    const snap = await ordenRef.get();
    if (!snap.exists) return res.status(404).json({ error: 'Orden no encontrada' });
    const actual = snap.data();

    if (actual.estado === 'anulada') {
      return res.status(400).json({ error: 'La orden está anulada: no hay cobro que reversar.' });
    }

    const totalOrden   = Math.round(Number(actual.total) || 0);
    const pagadoPrevio = Math.round(Number(actual.montoPagado) || 0);
    if (pagadoPrevio <= 0) {
      return res.status(400).json({
        error: `La orden ${actual.numeroOrden} no tiene ningún pago registrado. No hay nada que reversar.`
      });
    }

    // Monto: por defecto se reversa TODO lo cobrado. Un monto explícito permite
    // reversar solo una parte (el cliente abonó menos de lo que se registró).
    const montoPedido = Math.round(Number(req.body.montoRevertir) || 0);
    const montoRevertir = montoPedido > 0 ? Math.min(montoPedido, pagadoPrevio) : pagadoPrevio;

    const nuevoPagado = Math.max(0, pagadoPrevio - montoRevertir);
    const nuevoSaldo  = Math.max(0, totalOrden - nuevoPagado);
    const quedaPagada = nuevoSaldo <= 1;
    const ahoraISO    = new Date().toISOString();

    // ── 2 · Reversión de caja SOLO si el dinero ya había entrado ──────────────
    // Mismo patrón probado de la anulación (FIX CAJA-001): no se edita el
    // movimiento original, se crea un egreso de ajuste con fecha de HOY.
    let cajaRevertida = null;
    const dineroYaEnCaja = actual.dineroEnCaja === true || Math.round(Number(actual.ingresadoCaja) || 0) > 0;
    if (dineroYaEnCaja) {
      try {
        const movSnap = await db.collection('movimientos').where('ordenId', '==', id).limit(10).get();
        const ingresos = movSnap.docs.filter(d => d.data().tipo === 'ingreso' && !d.data().esReversionCobro);
        if (ingresos.length > 0) {
          const movData = ingresos[0].data();
          const cajaId  = movData.cajaId;
          const montoCaja = Math.min(montoRevertir, Math.round(Number(movData.monto) || montoRevertir));
          if (cajaId && cajaId !== 'sin_asignar' && montoCaja > 0) {
            const cajaRef = db.collection('cajas').doc(cajaId);
            const cajaDoc = await cajaRef.get();
            if (cajaDoc.exists) {
              await cajaRef.update({
                saldo: (Number(cajaDoc.data().saldo) || 0) - montoCaja,
                updatedAt: admin.firestore.FieldValue.serverTimestamp()
              });
              await db.collection('movimientos').add({
                userId: actual.adminId || req.adminId || usuarioId,
                cajaId,
                tipo: 'egreso',
                concepto: `AJUSTE NO PAGO ${actual.numeroOrden} — ${actual.clienteNombre || ''} — ${MOTIVOS_NO_PAGO[motivoCodigo]}${notas ? ` — ${notas}` : ''}`,
                monto: montoCaja,
                referencia: actual.numeroOrden,
                ordenId: id,
                formaPago: actual.formaPago || '',
                // Bandera propia: este egreso NO es un gasto del negocio, es la
                // corrección de un ingreso que nunca existió. Que no lo cuente
                // el P&G como egreso operativo.
                esReversionCobro: true,
                esAjusteContable: true,
                creadoPor: usuarioNombre,
                fecha: ahoraISO,
                createdAt: admin.firestore.FieldValue.serverTimestamp()
              });
              cajaRevertida = { cajaId, montoRevertido: montoCaja, fechaAjuste: ahoraISO };
            }
          }
        }
      } catch (eCaja) {
        // Nunca se bloquea la reversión por un fallo de caja: la deuda del
        // cliente es lo crítico. El descuadre queda visible en la auditoría.
        console.error('NO-PAGO-001: fallo revirtiendo caja:', eCaja);
      }
    }

    // ── 3 · Movimiento append-only. El cobro original NO se toca ──────────────
    await ordenRef.collection('movimientosCobro').add({
      tipo: 'REVERSION',
      monto: montoRevertir,
      motivoCodigo,
      motivoTexto: MOTIVOS_NO_PAGO[motivoCodigo],
      notas,
      // Foto del cobro que se está reversando, para poder reconstruir la
      // historia sin depender de que la orden conserve esos campos.
      cobroOriginal: {
        formaPago: actual.formaPago || null,
        montoPagado: pagadoPrevio,
        fechaPago: actual.fechaPago || null,
        mensajeroId: actual.mensajeroId || null,
        mensajeroNombre: actual.mensajeroNombre || null,
        cuadrado: actual.cuadrado === true,
        fechaCuadre: actual.fechaCuadre || null,
        dineroEnCaja: actual.dineroEnCaja === true
      },
      saldoAntes: Math.max(0, totalOrden - pagadoPrevio),
      saldoDespues: nuevoSaldo,
      estadoAntes: actual.estado,
      cajaRevertida,
      usuarioId,
      usuarioNombre,
      rol: req.user.role,
      fecha: ahoraISO,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    // ── 4 · La orden vuelve a deber ───────────────────────────────────────────
    // El estado operativo solo se mueve a 'cxc' desde los estados de cobranza:
    // una orden que aún va en ruta conserva su flujo (regla Ola 2.5 — pago y
    // estado son dos dimensiones separadas).
    const ESTADOS_COBRANZA = ['entrega_cobranza', 'cuadre_dinero', 'completada', 'cxc'];
    const mueveEstado = !quedaPagada && ESTADOS_COBRANZA.includes(actual.estado);

    const cambios = {
      montoPagado: nuevoPagado,
      pagado: quedaPagada,
      cxcSaldo: nuevoSaldo,
      cxcEstado: quedaPagada ? 'pagada' : (nuevoPagado > 0 ? 'parcial' : 'pendiente'),
      montoRecaudado: 0,
      cobroRevertido: true,
      cobroRevertidoEn: ahoraISO,
      cobroRevertidoPor: usuarioNombre,
      cobroRevertidoMotivo: MOTIVOS_NO_PAGO[motivoCodigo],
      // El mensajero deja de tener esta plata en sus manos: sale de su cuadre.
      cobradoPorMensajero: false,
      dineroEstado: 'pendiente',
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    };
    if (!quedaPagada) {
      cambios.fechaPago = null;
      if (nuevoPagado <= 0) {
        cambios.formaPagoRecaudo = 'A crédito (CxC)';
        cambios.tipoCobro = 'credito';
      }
    }
    if (cajaRevertida) {
      cambios.dineroEnCaja = false;
      cambios.ingresadoCaja = Math.max(0, Math.round(Number(actual.ingresadoCaja) || 0) - cajaRevertida.montoRevertido);
    }
    if (mueveEstado) {
      cambios.estado = 'cxc';
      cambios.historialEstados = admin.firestore.FieldValue.arrayUnion({
        estado: 'cxc',
        fecha: ahoraISO,
        usuarioId,
        usuarioNombre,
        notas: `No pago reportado — ${MOTIVOS_NO_PAGO[motivoCodigo]}${notas ? `: ${notas}` : ''}`
      });
    }
    await ordenRef.update(cambios);

    // ── 5 · Avisar. Quien cobró tiene que enterarse de que su cuadre cambió ───
    try {
      await db.collection('notificaciones').add({
        tipo: 'COBRO_REVERSADO',
        ordenId: id,
        numeroOrden: actual.numeroOrden,
        clienteNombre: actual.clienteNombre || '',
        adminId: actual.adminId || req.adminId || usuarioId,
        empresaId: actual.empresaId || '',
        mensajeroId: actual.mensajeroId || null,
        total: montoRevertir,
        mensaje: `${actual.numeroOrden} — ${actual.clienteNombre || ''}: se reversó un cobro de $${montoRevertir.toLocaleString('es-CO')} y pasó a cartera. Motivo: ${MOTIVOS_NO_PAGO[motivoCodigo]}`,
        leida: false,
        creadoEn: ahoraISO,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    } catch (eNot) { console.warn('NO-PAGO-001: no se pudo notificar:', eNot.message); }

    await auditar({
      accion: 'REVERSAR_COBRO',
      descripcion: `${usuarioNombre} reversó un cobro de $${montoRevertir.toLocaleString('es-CO')} en ${actual.numeroOrden} (${actual.clienteNombre || ''}) — ${MOTIVOS_NO_PAGO[motivoCodigo]}${notas ? ` — ${notas}` : ''}${cajaRevertida ? ` — Caja ajustada: -$${cajaRevertida.montoRevertido.toLocaleString('es-CO')}` : ' — El dinero no había entrado a caja'}`,
      usuarioId, usuarioNombre, ordenId: id,
      documento: actual.numeroOrden,
      datos: {
        motivoCodigo, notas, montoRevertir,
        pagadoAntes: pagadoPrevio, pagadoDespues: nuevoPagado,
        estadoAntes: actual.estado, estadoDespues: mueveEstado ? 'cxc' : actual.estado,
        mensajeroNombre: actual.mensajeroNombre || null,
        cajaRevertida
      }
    });

    return res.json({
      id,
      numeroOrden: actual.numeroOrden,
      estado: mueveEstado ? 'cxc' : actual.estado,
      montoRevertido: montoRevertir,
      saldoPendiente: nuevoSaldo,
      cajaRevertida,
      mensaje: cajaRevertida
        ? `Cobro reversado. Se ajustó la caja con fecha de hoy por $${cajaRevertida.montoRevertido.toLocaleString('es-CO')} y la orden quedó en cartera.`
        : 'Cobro reversado. El dinero aún no había entrado a caja, así que salió del cuadre del mensajero y la orden quedó en cartera.'
    });
  } catch (e) {
    console.error('NO-PAGO-001 error:', e);
    return res.status(500).json({ error: 'Error reversando el cobro' });
  }
});

router.post('/:id/factura-numero', authenticate, validarTenant('orders'), async (req, res) => {
  try {
    const { id } = req.params;
    const usuarioId = req.user.uid || req.user.id;
    const usuarioNombre = req.user.nombre || req.user.email;

    if (!['admin', 'tesoreria', 'comercial'].includes(req.user.role)) {
      return res.status(403).json({ error: 'Tu rol no puede registrar el número de factura DIAN.' });
    }

    const facturaLimpia = String(req.body.numeroFactura || '').trim();
    if (!facturaLimpia) return res.status(400).json({ error: 'Escribe el número de factura DIAN.' });

    const ordenRef = db.collection('orders').doc(id);
    const snap = await ordenRef.get();
    if (!snap.exists) return res.status(404).json({ error: 'Orden no encontrada' });
    const actual = snap.data();

    if (actual.estado === 'anulada') {
      return res.status(400).json({ error: 'No se puede facturar una orden anulada.' });
    }
    if (actual.numeroFactura && actual.numeroFactura !== facturaLimpia && req.user.role !== 'admin') {
      return res.status(403).json({
        error: `Esta orden ya tiene registrada la factura ${actual.numeroFactura}. Solo el administrador puede corregirla.`
      });
    }
    if (actual.numeroFactura === facturaLimpia) {
      return res.json({ id, numeroFactura: facturaLimpia, sinCambios: true });
    }

    // Consecutivo DIAN: no dos órdenes de la misma empresa con el mismo número.
    try {
      const dupSnap = await db.collection('orders')
        .where('adminId', '==', actual.adminId || usuarioId)
        .where('empresaId', '==', actual.empresaId || '')
        .where('numeroFactura', '==', facturaLimpia)
        .limit(1).get();
      if (!dupSnap.empty && dupSnap.docs[0].id !== id) {
        const dup = dupSnap.docs[0].data();
        return res.status(400).json({
          error: `El número de factura ${facturaLimpia} ya está registrado en la orden ${dup.numeroOrden} de la misma empresa.`,
          facturaDuplicada: true, ordenExistente: dup.numeroOrden
        });
      }
    } catch (eDup) {
      console.warn('FACTURA-ATASCO-001: verificación de duplicados omitida (posible índice faltante):', eDup.message);
    }

    const cambios = {
      numeroFactura: facturaLimpia,
      facturaRegistradaPor: usuarioNombre,
      facturaRegistradaEn: new Date().toISOString(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    };
    if (!actual.fechaFactura) cambios.fechaFactura = new Date().toISOString();
    await ordenRef.update(cambios);

    await auditar({
      accion: actual.numeroFactura ? 'CORREGIR_FACTURA' : 'REGISTRAR_FACTURA',
      descripcion: `${usuarioNombre} registró la factura DIAN ${facturaLimpia} en ${actual.numeroOrden} (orden en ${actual.estado}, sin mover el estado)`,
      usuarioId, usuarioNombre, ordenId: id,
      documento: actual.numeroOrden,
      datos: { facturaAnterior: actual.numeroFactura || null, facturaNueva: facturaLimpia, estado: actual.estado }
    });

    return res.json({ id, numeroFactura: facturaLimpia, estado: actual.estado });
  } catch (e) {
    console.error('FACTURA-ATASCO-001 error:', e);
    return res.status(500).json({ error: 'Error registrando el número de factura' });
  }
});

router.post('/:id/pago', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    // ✅ CAJA-DESTINO-001: quien recibe el pago puede elegir la caja destino
    // (EFECTIVO SAS, EFECTIVO SALA DE VENTAS...). Antes el dinero caía a la
    // caja del mapeo automático aunque el receptor quisiera otra.
    const { montoPagado, formaPago, notas, numeroFactura, cajaIdSeleccionada } = req.body;

    const ordenRef = db.collection('orders').doc(id);
    const ordenDoc = await ordenRef.get();
    if (!ordenDoc.exists) return res.status(404).json({ error: 'Orden no encontrada' });

    const actual = ordenDoc.data();
    const usuarioId = req.adminId || req.user.uid || req.user.id;
    const usuarioNombre = req.user.nombre || req.user.email;

    const esCxC = esFormaPagoCredito(formaPago); // ✅ SALDO-UNICO-001

    // ── BLOQUEO ANTI-RECOBRO POR SALDO ────────────────────────────────────────
    // ✅ SALDO-UNICO-001: se bloquea cuando el SALDO real es 0, no por la
    // bandera 'pagado'. Antes la bandera bloqueaba el cobro del saldo restante
    // de una orden abonada, y a la inversa una orden con bandera desactualizada
    // se podía cobrar dos veces (ingresos duplicados en caja).
    const pagadoPrevio = Math.round(Number(actual.montoPagado) || 0);
    const saldoAnterior = Math.max(0, Math.round(Number(actual.total) || 0) - pagadoPrevio);
    if (!esCxC && saldoAnterior <= 0) {
      return res.status(409).json({
        error: 'Esta orden ya está pagada completa. No se puede cobrar de nuevo.',
        yaPagada: true, pagado: true
      });
    }

    // ── BLOQUEO: orden que va por ruta del mensajero ──────────────────────────
    const lugar = normalizarLugar(actual.lugarAtencion);
    const vaPorRuta = (lugar === 'domicilio' || lugar === 'despacho' || lugar === 'cobranza')
      && actual.mensajeroId
      && !['cuadre_dinero', 'completada'].includes(actual.estado);
    if (!esCxC && vaPorRuta && req.user.role !== 'admin') {
      return res.status(409).json({
        error: 'Esta orden se cobra en el cuadre del mensajero, no desde aquí.',
        cobroPorMensajero: true
      });
    }

    // ── ✅ DINERO-UN-IDIOMA-001: dinero EN TRÁNSITO con el mensajero ──────────
    // Si el mensajero YA registró el cobro, ese dinero está en sus manos y
    // solo entra al sistema por el Cuadre del Mensajero. NADIE —tampoco
    // admin— lo registra desde Órdenes o CxC: hacerlo duplicaba el ingreso
    // (caso real OS-0475: se abonó por Órdenes y el cuadre volvió a sumarlo).
    if (!esCxC && actual.dineroEstado === 'con_mensajero') {
      return res.status(409).json({
        error: `💰 El dinero de esta orden lo tiene el mensajero${actual.mensajeroNombre ? ' ' + actual.mensajeroNombre : ''}. Recíbelo en Logística → Cuadre del Mensajero — no se registra desde aquí.`,
        dineroConMensajero: true
      });
    }

    // ✅ SALDO-UNICO-001 + ABONOS: el monto digitado es un ABONO al saldo.
    // Sin monto digitado se asume el saldo completo. Nunca se cobra más que
    // el saldo, y la orden solo queda "pagada" cuando el saldo llega a 0.
    const montoFinal = esCxC ? 0 : Math.min(
      Math.round(parseFloat(montoPagado) || saldoAnterior),
      saldoAnterior
    );
    if (!esCxC && montoFinal <= 0) {
      return res.status(400).json({ error: 'El monto del pago debe ser mayor a 0.' });
    }
    const esAbonoParcial = !esCxC && montoFinal < saldoAnterior - 1;
    // ✅ ABONO-PERMISO-001: abonos parciales solo para quien maneja caja
    if (esAbonoParcial && !(await puedeManejarCaja(req))) {
      return res.status(403).json({ error: 'Los abonos parciales solo los puede registrar un usuario con el módulo Caja en su perfil (o admin/tesorería).' });
    }

    const facturaLimpia = numeroFactura ? numeroFactura.trim().toUpperCase()
                                        : (actual.numeroFactura || '');

    const acumulado = esCxC ? pagadoPrevio : (pagadoPrevio + montoFinal);
    const ep = estadoPagoDe(actual.total, acumulado);

    const updateOrden = {
      pagado: esCxC ? false : ep.pagado,
      montoPagado: acumulado,           // ✅ acumula (antes sobreescribía)
      cxcSaldo: esCxC ? saldoAnterior : ep.saldoPendiente,
      cxcEstado: esCxC ? (pagadoPrevio > 0 ? 'parcial' : 'pendiente') : ep.cxcEstado,
      formaPago,
      notasPago: notas || '',
      fechaPago: (!esCxC && ep.pagado) ? new Date().toISOString() : (actual.fechaPago || null),
      // ✅ PAGO-VALIDACION-003: mismo criterio único que al crear la orden.
      // Admin/tesorería validan con su propio registro; los demás roles dejan
      // el pago pendiente de confirmación contra el banco.
      ...camposValidacionAutomatica({ user: req.user, formaPago, esCxC }),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      historialEstados: admin.firestore.FieldValue.arrayUnion({
        estado: actual.estado,
        fecha: new Date().toISOString(),
        usuarioId, usuarioNombre,
        accion: esCxC ? 'MARCA_CREDITO' : (esAbonoParcial ? 'ABONO_PARCIAL' : 'PAGO_REGISTRADO'),
        nota: esCxC ? `Forma de pago: ${formaPago}`
            : esAbonoParcial
              ? `Abono $${montoFinal.toLocaleString('es-CO')} — saldo restante $${ep.saldoPendiente.toLocaleString('es-CO')}`
              : `Pago $${montoFinal.toLocaleString('es-CO')} — ${formaPago}`
      })
    };
    if (facturaLimpia) {
      updateOrden.numeroFactura = facturaLimpia;
      if (!actual.fechaFactura) updateOrden.fechaFactura = new Date().toISOString();
    }
    // Ola 2.5 — NO cambiamos estado aquí. El estado solo se mueve por flujo.
    await ordenRef.update(updateOrden);

    // Para crédito registra la CxC (colección) con el saldo real; para pago
    // real ingresa a caja SOLO el monto abonado/pagado (nunca el total a ciegas).
    const resultadoCaja = await registrarIngresoEnCaja({
      userId: usuarioId,
      ordenId: id,
      numeroOrden: actual.numeroOrden,
      clienteNombre: actual.clienteNombre,
      monto: esCxC ? saldoAnterior : montoFinal,
      formaPago,
      usuarioEmail: req.user.email,
      numeroFactura: facturaLimpia,
      cajaIdSeleccionada: cajaIdSeleccionada || null // ✅ CAJA-DESTINO-001
    });

    // ── Ola 2.5 REGLA RAÍZ: el pago NO mueve el estado del servicio ─────────
    // Pago y servicio son dos dimensiones separadas. El pago solo marca la
    // orden como pagada; el estado solo avanza con el flujo operativo.
    //
    // ÚNICA excepción: si la orden ya está en 'entrega_cobranza' (mensajero
    // entregó y pidió el dinero), y el pago confirma esa cobranza, entonces
    // sí se completa porque el ciclo operativo terminó.
    let estadoFinal = actual.estado;
    if (esCxC || esAbonoParcial) {
      // CxC explícita o ABONO parcial: NO cambia estado — el saldo sigue
      // pendiente y la orden sigue su flujo (✅ SALDO-UNICO-001).
      estadoFinal = actual.estado;
    } else if (['entrega_cobranza', 'cxc'].includes(actual.estado)) {
      // ✅ FIX PAGO-CIERRA-CXC-001: el pago cierra la orden tanto en cobranza
      // como en CARTERA. Antes una orden en 'cxc' cobrada desde aquí quedaba
      // pagada pero atascada en Cuentas por Cobrar sin salida.
      await ordenRef.update({
        estado: 'completada',
        ...(actual.estado === 'cxc' ? { cxcSaldo: 0, cxcEstado: 'pagada' } : {}),
        historialEstados: admin.firestore.FieldValue.arrayUnion({
          estado: 'completada', fecha: new Date().toISOString(),
          usuarioId, usuarioNombre,
          notas: actual.estado === 'cxc'
            ? `Pago de cartera registrado — ${formaPago}`
            : `Pago registrado en cobranza — ${formaPago}`
        }),
        ...(actual.generaCertificado && !actual.certificadoGenerado ? {
          certificadoGenerado: true,
          certificadoFecha: new Date().toISOString()
        } : {})
      });
      estadoFinal = 'completada';
    }

    await auditar({
      accion: esAbonoParcial ? 'ABONO_PARCIAL' : 'REGISTRAR_PAGO',
      descripcion: `${usuarioNombre} registró ${esAbonoParcial ? 'ABONO' : 'pago'} $${montoFinal?.toLocaleString()} en ${actual.numeroOrden} — ${formaPago}${esAbonoParcial ? ` — saldo restante $${ep.saldoPendiente.toLocaleString('es-CO')}` : ''}`,
      usuarioId, usuarioNombre, ordenId: id,
      datos: { montoPagado: montoFinal, acumulado, saldoRestante: ep.saldoPendiente, formaPago, totalOrden: actual.total, resultadoCaja, estadoFinal }
    });

    res.json({
      message: esAbonoParcial ? 'Abono registrado' : 'Pago registrado',
      montoPagado: montoFinal,
      abonoParcial: esAbonoParcial,
      saldoRestante: ep.saldoPendiente,
      formaPago,
      estado: estadoFinal,
      caja: resultadoCaja
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// POST /api/orders/:id/validar-pago — Admin/Tesorería valida pago electrónico
// ─────────────────────────────────────────────────────────────────────────────
// Ola 2.5 Bloque 1: cuando el mensajero recibe un pago electrónico (transferencia,
// Nequi, datafono), sube la foto del comprobante. Admin/Tesorería verifica en
// el banco y aquí aprueba o rechaza:
//   - APROBADO  → suma a la caja, queda pagado, orden COMPLETADA.
//   - RECHAZADO → la orden pasa a CxC (el cliente debe ese dinero).
//
// Requiere PIN del usuario validador.
//
// Body: { aprobado: bool, motivo: string, pin: string }
// ══════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
// ✅ PAGO-LOTE-004 — aplicarValidacionPago: ÚNICA lógica de aprobar/rechazar
// ─────────────────────────────────────────────────────────────────────────────
// Antes vivía dentro de POST /:id/validar-pago. Se extrae sin cambiar una sola
// regla para que el endpoint individual y el de lote hagan EXACTAMENTE lo
// mismo (Ola 2.5, PAGO-CIERRA-CXC-001, VALIDAR-CAJA-001, CANDADO-MONTO-001).
// El PIN y el rol se verifican en el endpoint, no aquí.
// Devuelve { ok:true, data } o { ok:false, status, error }.
// ══════════════════════════════════════════════════════════════════════════════
async function aplicarValidacionPago({ req, ordenId, aprobado, motivo = '', cajaId = null, formaPagoConfirmada = null }) {
  const id = ordenId;
  const userId = req.user.uid || req.user.id;
  const adminId = req.adminId || userId;
  const usuarioNombre = req.user.nombre || req.user.email;

  const ordenRef = db.collection('orders').doc(id);
  const ordenDoc = await ordenRef.get();
  if (!ordenDoc.exists) return { ok: false, status: 404, error: 'Orden no encontrada' };
  const orden = ordenDoc.data();

  if (orden.adminId && orden.adminId !== adminId) return { ok: false, status: 403, error: 'No tienes acceso a esta orden' };
  if (orden.pagoValidado === true) return { ok: false, status: 400, error: 'Este pago ya fue validado anteriormente' };
  if (!orden.formaPago || orden.formaPago === 'Efectivo' || orden.formaPago === 'A crédito (CxC)') {
    return { ok: false, status: 400, error: 'Esta orden no requiere validación de pago electrónico' };
  }

  const ahora = new Date().toISOString();

  if (aprobado) {
    const cerrarPorCobranza = ['entrega_cobranza', 'cxc'].includes(orden.estado);
    const veniaDeCartera = orden.estado === 'cxc';
    const formaPagoFinal = (typeof formaPagoConfirmada === 'string' && formaPagoConfirmada.trim())
      ? formaPagoConfirmada.trim()
      : orden.formaPago;

    const updateAprobar = {
      pagoValidado: true,
      pagoValidadoPor: userId,
      pagoValidadoPorNombre: usuarioNombre,
      pagoValidadoEn: ahora,
      pagoValidacionMotivo: motivo || '',
      pagoVirtualPendienteValidar: false,
      pagado: true,
      montoPagado: orden.total || 0,
      fechaPago: ahora,
      formaPago: formaPagoFinal,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    };

    if (cerrarPorCobranza) {
      updateAprobar.estado = 'completada';
      if (veniaDeCartera) { updateAprobar.cxcSaldo = 0; updateAprobar.cxcEstado = 'pagada'; }
      updateAprobar.historialEstados = admin.firestore.FieldValue.arrayUnion({
        estado: 'completada', fecha: ahora, usuarioId: userId, usuarioNombre,
        accion: veniaDeCartera ? 'PAGO_VALIDADO_APROBADO_CIERRA_CXC' : 'PAGO_VALIDADO_APROBADO_CIERRA_COBRANZA',
        nota: veniaDeCartera ? 'Pago electrónico aprobado — cartera cobrada, orden completada' : ''
      });
    } else {
      updateAprobar.historialEstados = admin.firestore.FieldValue.arrayUnion({
        estado: orden.estado, fecha: ahora, usuarioId: userId, usuarioNombre,
        accion: 'PAGO_VALIDADO_APROBADO', nota: 'El pago fue aprobado. El servicio sigue su flujo.'
      });
    }
    await ordenRef.update(updateAprobar);

    // ✅ PAGO-CUADRE-005: cuando un pago virtual se valida días después de
    // recibido, fechar el movimiento de caja lo más cerca posible del cobro
    // real (no el día de la validación) para que no "desaparezca" del
    // cuadre del día en que el cliente dice haber pagado. Se usa la mejor
    // fecha ya disponible en la orden; si no hay ninguna, cae a "hoy"
    // (comportamiento actual, sin cambios).
    const fechaContable = orden.fechaCuadre || orden.fechaCompletada || orden.dineroEnCajaFecha || null;

    const caja = await registrarIngresoEnCaja({
      userId: adminId, ordenId: id, numeroOrden: orden.numeroOrden, clienteNombre: orden.clienteNombre,
      monto: orden.total || 0, formaPago: formaPagoFinal, usuarioEmail: req.user.email,
      numeroFactura: orden.numeroFactura || '', cajaIdSeleccionada: cajaId || null,
      fechaContable
    }).catch((e) => { console.error('Caja virtual:', e); return null; });

    if (veniaDeCartera) {
      try {
        const cxcSnap = await db.collection('cxc').where('ordenId', '==', id).limit(1).get();
        if (!cxcSnap.empty) {
          await cxcSnap.docs[0].ref.update({ estado: 'pagada', fechaPago: ahora, pagadaPor: usuarioNombre, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
        }
      } catch (eCxcDoc) { console.warn('PAGO-CIERRA-CXC-001: no se pudo cerrar doc cxc:', eCxcDoc.message); }
    }

    await auditar({
      accion: 'PAGO_ELECTRONICO_APROBADO',
      descripcion: `${usuarioNombre} aprobó el pago electrónico de ${orden.numeroOrden} (${formaPagoFinal})`,
      usuarioId: userId, usuarioNombre, ordenId: id, documento: orden.numeroOrden,
      datos: { motivo, monto: orden.total, formaPago: formaPagoFinal, cajaId: cajaId || null }
    });

    return { ok: true, data: { ok: true, aprobado: true, estado: cerrarPorCobranza ? 'completada' : orden.estado, caja, numeroOrden: orden.numeroOrden, monto: orden.total || 0 } };
  }

  // ── RECHAZAR → la orden pasa a CxC ──
  if (!motivo || motivo.trim().length < 5) return { ok: false, status: 400, error: 'El motivo de rechazo es obligatorio (mínimo 5 caracteres)' };

  await ordenRef.update({
    pagoValidado: false, pagoRechazado: true,
    pagoValidadoPor: userId, pagoValidadoPorNombre: usuarioNombre, pagoValidadoEn: ahora,
    pagoValidacionMotivo: motivo.trim(),
    pagado: false, montoPagado: 0, fechaPago: null,
    estado: 'cxc',
    historialEstados: admin.firestore.FieldValue.arrayUnion({
      estado: 'cxc', fecha: ahora, usuarioId: userId, usuarioNombre, accion: 'PAGO_VALIDADO_RECHAZADO', notas: motivo.trim()
    }),
    updatedAt: admin.firestore.FieldValue.serverTimestamp()
  });

  await auditar({
    accion: 'PAGO_ELECTRONICO_RECHAZADO',
    descripcion: `${usuarioNombre} rechazó el pago electrónico de ${orden.numeroOrden}: ${motivo}`,
    usuarioId: userId, usuarioNombre, ordenId: id, documento: orden.numeroOrden,
    datos: { motivo, monto: orden.total, formaPago: orden.formaPago }
  });

  return { ok: true, data: { ok: true, aprobado: false, estado: 'cxc', motivo, numeroOrden: orden.numeroOrden, monto: orden.total || 0 } };
}

router.post('/:id/validar-pago', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { aprobado, motivo = '', pin, cajaId, formaPagoConfirmada } = req.body;

    if (!['admin', 'tesoreria'].includes(req.user.role)) {
      return res.status(403).json({ error: 'Solo Admin o Tesorería pueden validar pagos electrónicos' });
    }
    const userId = req.user.uid || req.user.id;
    const pinCheck = await verificarPinUsuario(userId, pin, 'validar_pago');
    if (!pinCheck.ok) return res.status(403).json({ error: pinCheck.error, codigo: pinCheck.codigo });

    // ✅ PAGO-LOTE-004: el individual y el lote comparten aplicarValidacionPago.
    const r = await aplicarValidacionPago({ req, ordenId: id, aprobado: aprobado === true, motivo, cajaId, formaPagoConfirmada });
    if (!r.ok) return res.status(r.status || 400).json({ error: r.error });
    return res.json(r.data);
  } catch (error) {
    console.error('Error validando pago:', error);
    res.status(500).json({ error: error.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// ✅ PAGO-LOTE-004 — POST /api/orders/validar-pagos-lote
// ─────────────────────────────────────────────────────────────────────────────
// Tesorería revisa el extracto y resuelve VARIOS pagos pendientes de una vez:
// cada ítem trae su decisión (aprobar / rechazar), su forma exacta y su caja.
// Un solo PIN para la tanda. Se procesa EN SERIE (una orden a la vez) por la
// misma función que el endpoint individual → mismo candado de caja
// (CANDADO-MONTO-001), misma auditoría por orden. Cada orden es independiente:
// si una falla, las demás siguen y el resultado lo dice fila por fila.
//
// Body: { pin, items: [{ ordenId, aprobado: bool, motivo?, cajaId?, formaPagoConfirmada? }] }
// ══════════════════════════════════════════════════════════════════════════════
const MAX_LOTE_VALIDACION = 50;

router.post('/validar-pagos-lote', authenticate, async (req, res) => {
  try {
    const { pin, items } = req.body || {};
    if (!['admin', 'tesoreria'].includes(req.user.role)) {
      return res.status(403).json({ error: 'Solo Admin o Tesorería pueden validar pagos electrónicos' });
    }
    if (!Array.isArray(items) || !items.length) return res.status(400).json({ error: 'No hay pagos para procesar' });
    if (items.length > MAX_LOTE_VALIDACION) return res.status(400).json({ error: `Máximo ${MAX_LOTE_VALIDACION} pagos por tanda` });

    const userId = req.user.uid || req.user.id;
    const pinCheck = await verificarPinUsuario(userId, pin, 'validar_pago');
    if (!pinCheck.ok) return res.status(403).json({ error: pinCheck.error, codigo: pinCheck.codigo });

    // Validación previa de la tanda: un rechazo sin motivo no se procesa a medias.
    for (const it of items) {
      if (!it || !it.ordenId) return res.status(400).json({ error: 'Ítem sin ordenId' });
      if (it.aprobado !== true && String(it.motivo || '').trim().length < 5) {
        return res.status(400).json({ error: `El rechazo de ${it.numeroOrden || it.ordenId} necesita un motivo (mínimo 5 caracteres)` });
      }
      if (it.aprobado === true && !it.cajaId) {
        return res.status(400).json({ error: `Elige la caja destino para ${it.numeroOrden || it.ordenId}` });
      }
    }

    const resultados = [];
    let aprobadas = 0, rechazadas = 0, fallidas = 0, montoAprobado = 0;
    for (const it of items) {
      const r = await aplicarValidacionPago({
        req, ordenId: it.ordenId, aprobado: it.aprobado === true,
        motivo: it.motivo || '', cajaId: it.cajaId || null, formaPagoConfirmada: it.formaPagoConfirmada || null
      });
      if (r.ok) {
        if (r.data.aprobado) { aprobadas++; montoAprobado += Number(r.data.monto) || 0; } else rechazadas++;
        resultados.push({ ordenId: it.ordenId, numeroOrden: r.data.numeroOrden, ok: true, aprobado: r.data.aprobado, estado: r.data.estado, caja: r.data.caja || null });
      } else {
        fallidas++;
        resultados.push({ ordenId: it.ordenId, numeroOrden: it.numeroOrden || null, ok: false, error: r.error });
      }
    }

    await auditar({
      accion: 'PAGOS_VALIDADOS_EN_LOTE',
      descripcion: `${req.user.nombre || req.user.email} procesó una tanda de ${items.length} pagos: ${aprobadas} aprobados ($${montoAprobado.toLocaleString('es-CO')}), ${rechazadas} rechazados, ${fallidas} con error`,
      usuarioId: userId, usuarioNombre: req.user.nombre || req.user.email,
      datos: { total: items.length, aprobadas, rechazadas, fallidas, montoAprobado, ordenes: resultados.map(r => r.numeroOrden || r.ordenId) }
    });

    return res.json({ ok: true, resumen: { total: items.length, aprobadas, rechazadas, fallidas, montoAprobado }, resultados });
  } catch (error) {
    console.error('Error en lote de validación:', error);
    res.status(500).json({ error: error.message });
  }
});

router.get('/:id/certificado', authenticate, async (req, res) => {
  try {
    const ordenDoc = await db.collection('orders').doc(req.params.id).get();
    if (!ordenDoc.exists) return res.status(404).json({ error: 'Orden no encontrada' });

    const orden = { id: ordenDoc.id, ...ordenDoc.data() };
    if (!orden.generaCertificado) {
      return res.status(400).json({ error: 'Esta orden no genera certificado' });
    }

    let empresa = {};
    if (orden.empresaId) {
      const empDoc = await db.collection('companies').doc(orden.empresaId).get();
      if (empDoc.exists) empresa = empDoc.data();
    }

    const itemsRecarga = orden.items.filter(i => {
      const cat = (i.categoria || '').toLowerCase();
      return cat.includes('recarga') || cat.includes('mantenimiento');
    });
    const itemsPH = orden.items.filter(i => {
      const cat = (i.categoria || '').toLowerCase();
      return cat.includes('prueba') || cat.includes('hidrost') || cat.includes(' ph');
    });

    res.json({ orden, empresa, itemsRecarga, itemsPH, fechaGeneracion: new Date().toISOString() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// FACTURA ELECTRÓNICA PDF ADJUNTA A LA ORDEN (Ola 3)
// ──────────────────────────────────────────────────────────────────────────────
// El PDF de la factura DIAN se sube a Cloudinary desde el frontend y aquí se
// guarda la referencia en la orden. Cuando el cliente pida copia, cualquiera
// del equipo entra a la orden, descarga y envía. Carga y borrado quedan en
// auditoría (regla de negocio).
// Quién puede cargar/borrar: admin, tesorería y comercial.
// ══════════════════════════════════════════════════════════════════════════════
const ROLES_FACTURA_PDF = ['admin', 'tesoreria', 'comercial'];

router.post('/:id/factura-pdf', authenticate, validarTenant('orders'), async (req, res) => {
  try {
    if (!ROLES_FACTURA_PDF.includes(req.user?.role)) {
      return res.status(403).json({ error: 'No tienes permiso para adjuntar la factura' });
    }

    // ── Recibir el PDF en base64 y subirlo a Firebase Storage ────────────────
    // Cloudinary no servía PDFs correctamente. Firebase Storage con Admin SDK
    // genera URLs firmadas que el navegador abre y descarga sin problemas.
    const { base64, mimeType = 'application/pdf', nombre } = req.body || {};
    let url = req.body.url || null; // compatibilidad si ya viene URL

    if (base64 && !url) {
      const bucket = admin.storage().bucket('control360-v2.firebasestorage.app');
      const buffer = Buffer.from(base64, 'base64');
      const nombreArchivo = `facturas/${req.params.id}_${Date.now()}.pdf`;
      const file = bucket.file(nombreArchivo);
      await file.save(buffer, {
        metadata: { contentType: 'application/pdf', contentDisposition: `attachment; filename="${nombre || 'factura.pdf'}"` }
      });
      // URL firmada válida por 10 años (facturas son documentos permanentes)
      const [signedUrl] = await file.getSignedUrl({
        action: 'read',
        expires: Date.now() + 10 * 365 * 24 * 3600 * 1000
      });
      url = signedUrl;
    }

    if (!url) return res.status(400).json({ error: 'Se requiere el archivo PDF' });

    const ref = db.collection('orders').doc(req.params.id);
    const doc = await ref.get();
    if (!doc.exists) return res.status(404).json({ error: 'Orden no encontrada' });
    const o = doc.data();

    const usuarioNombre = req.user.nombre || req.user.email;
    const reemplazo = !!o.facturaPdfUrl;
    await ref.update({
      facturaPdfUrl: url,
      facturaPdfNombre: nombre || `Factura ${o.numeroFactura || o.numeroOrden}.pdf`,
      facturaPdfSubidaPor: usuarioNombre,
      facturaPdfFecha: new Date().toISOString(),
    });

    await auditar({
      accion: reemplazo ? 'FACTURA_PDF_REEMPLAZADA' : 'FACTURA_PDF_CARGADA',
      modulo: 'ordenes',
      descripcion: `${usuarioNombre} ${reemplazo ? 'reemplazó' : 'adjuntó'} el PDF de factura en ${o.numeroOrden}${o.numeroFactura ? ` (FE ${o.numeroFactura})` : ''}`,
      usuarioId: req.user.uid || req.user.id, usuarioNombre,
      ordenId: req.params.id, documento: o.numeroOrden,
      datos: { url, nombre: nombre || null, urlAnterior: reemplazo ? o.facturaPdfUrl : null }
    });

    res.json({ ok: true, facturaPdfUrl: url });
  } catch (e) {
    console.error('POST factura-pdf:', e);
    res.status(500).json({ error: 'Error adjuntando la factura' });
  }
});

router.delete('/:id/factura-pdf', authenticate, validarTenant('orders'), async (req, res) => {
  try {
    if (!ROLES_FACTURA_PDF.includes(req.user?.role)) {
      return res.status(403).json({ error: 'No tienes permiso para eliminar la factura' });
    }
    const ref = db.collection('orders').doc(req.params.id);
    const doc = await ref.get();
    if (!doc.exists) return res.status(404).json({ error: 'Orden no encontrada' });
    const o = doc.data();
    if (!o.facturaPdfUrl) return res.status(400).json({ error: 'Esta orden no tiene factura adjunta' });

    const usuarioNombre = req.user.nombre || req.user.email;
    await ref.update({
      facturaPdfUrl: admin.firestore.FieldValue.delete(),
      facturaPdfNombre: admin.firestore.FieldValue.delete(),
      facturaPdfSubidaPor: admin.firestore.FieldValue.delete(),
      facturaPdfFecha: admin.firestore.FieldValue.delete(),
    });

    await auditar({
      accion: 'FACTURA_PDF_ELIMINADA',
      modulo: 'ordenes',
      descripcion: `${usuarioNombre} eliminó el PDF de factura de ${o.numeroOrden}${o.numeroFactura ? ` (FE ${o.numeroFactura})` : ''}`,
      usuarioId: req.user.uid || req.user.id, usuarioNombre,
      ordenId: req.params.id, documento: o.numeroOrden,
      datos: { urlEliminada: o.facturaPdfUrl }
    });

    res.json({ ok: true });
  } catch (e) {
    console.error('DELETE factura-pdf:', e);
    res.status(500).json({ error: 'Error eliminando la factura' });
  }
});


// ══════════════════════════════════════════════════════════════════════════════
// POST /api/orders/:id/fotos-adicionales — Subir foto después del momento
// ──────────────────────────────────────────────────────────────────────────────
// Admin, tesorería y comercial pueden subir fotos que se olvidaron en su
// momento: recolección, entrega o comprobante de pago.
// La foto queda guardada en la orden y auditada.
// ══════════════════════════════════════════════════════════════════════════════
router.post('/:id/fotos-adicionales', authenticate, validarTenant('orders'), async (req, res) => {
  try {
    const ROLES_FOTO = ['admin', 'tesoreria', 'comercial'];
    if (!ROLES_FOTO.includes(req.user?.role)) {
      return res.status(403).json({ error: 'No tienes permiso para subir fotos' });
    }
    const { tipo, url } = req.body || {};
    const camposPorTipo = {
      recogida:    'fotoRecogida',
      entrega:     'fotoEntrega',
      comprobante: 'fotoTransferenciaUrl',
    };
    const campo = camposPorTipo[tipo];
    if (!campo) return res.status(400).json({ error: 'Tipo inválido. Usa: recogida | entrega | comprobante' });
    if (!url || !url.startsWith('https://')) return res.status(400).json({ error: 'URL inválida' });

    const ref = db.collection('orders').doc(req.params.id);
    const doc = await ref.get();
    if (!doc.exists) return res.status(404).json({ error: 'Orden no encontrada' });
    const o = doc.data();
    const usuarioNombre = req.user.nombre || req.user.email;

    await ref.update({ [campo]: url, updatedAt: admin.firestore.FieldValue.serverTimestamp() });

    await auditar({
      accion: `FOTO_${tipo.toUpperCase()}_CARGADA_POSTERIOR`,
      modulo: 'ordenes',
      descripcion: `${usuarioNombre} subió foto de ${tipo} posterior en ${o.numeroOrden}`,
      usuarioId: req.user.uid || req.user.id, usuarioNombre,
      ordenId: req.params.id, documento: o.numeroOrden,
      datos: { tipo, url }
    });

    res.json({ ok: true, campo, url });
  } catch (e) {
    console.error('POST fotos-adicionales:', e);
    res.status(500).json({ error: 'Error guardando la foto' });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// GET /api/orders/:id/certificado/html — HTML imprimible del certificado
// ─────────────────────────────────────────────────────────────────────────────
// Ola 2: Reemplaza la generación de certificado, que antes solo marcaba el flag
// `certificadoGenerado: true`. Ahora devuelve un HTML completo, profesional,
// listo para imprimir desde el navegador (Ctrl+P) o exportar como PDF.
//
// Reglas:
//   - Solo órdenes con generaCertificado: true.
//   - El admin puede haber configurado N categorías distintas; este endpoint
//     genera UN certificado por cada categoría que tenga ítems en la orden.
//   - Si la orden tiene recarga + PH, devuelve 2 certificados en la misma página.
// ══════════════════════════════════════════════════════════════════════════════
router.get('/:id/certificado/html', authenticate, async (req, res) => {
  try {
    const ordenDoc = await db.collection('orders').doc(req.params.id).get();
    if (!ordenDoc.exists) {
      return res.status(404).type('html').send('<h1>Orden no encontrada</h1>');
    }

    const orden = { id: ordenDoc.id, ...ordenDoc.data() };
    if (!orden.generaCertificado) {
      return res.status(400).type('html').send('<h1>Esta orden no genera certificado</h1>');
    }

    // ── Cargar empresa
    let empresa = {};
    if (orden.empresaId) {
      const empDoc = await db.collection('companies').doc(orden.empresaId).get();
      if (empDoc.exists) empresa = empDoc.data();
    }

    // ── Cargar configuración de certificados del admin
    const adminId = req.adminId || req.user.uid || req.user.id;
    const configDoc = await db.collection('certificados_config').doc(adminId).get();
    const categoriasConfig = (configDoc.exists ? (configDoc.data().categorias || []) : [])
      .filter(c => c.activo !== false);

    // ── Para cada categoría configurada, agrupar los ítems de la orden
    // que coincidan con esa categoria (matching parcial, case-insensitive)
    const certificados = categoriasConfig.map(cat => {
      const items = (orden.items || []).filter(item => {
        const catItem = (item.categoria || '').toLowerCase();
        const catCfg = (cat.categoriaProducto || '').toLowerCase();
        return catItem && catCfg && catItem.includes(catCfg.split(' ')[0]);
      });
      return { config: cat, items };
    }).filter(c => c.items.length > 0);

    // Si no hay coincidencias con la config del admin, no hay certificado.
    if (certificados.length === 0) {
      return res.status(400).type('html').send(
        '<h1>No hay categorías configuradas que coincidan con los items de esta orden.</h1>' +
        '<p>Configura las categorías de certificado en Mi Empresa → Certificados.</p>'
      );
    }

    // ── Marcar generado (idempotente)
    if (!orden.certificadoGenerado) {
      await db.collection('orders').doc(req.params.id).update({
        certificadoGenerado: true,
        certificadoFecha: new Date().toISOString()
      });
    }

    const fechaCol = new Date(orden.fechaCompletada || orden.completadaEn || new Date())
      .toLocaleDateString('es-CO', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'America/Bogota' });

    // ── Escapar HTML para evitar XSS (clientes pueden tener nombres con < o &)
    const esc = (s) => String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#039;');

    // ── Generar un bloque por certificado
    const bloques = certificados.map((cert, idx) => {
      const filasItems = cert.items.map((it, i) => `
        <tr>
          <td style="border:1px solid #999; padding:6px; text-align:center;">${i + 1}</td>
          <td style="border:1px solid #999; padding:6px;">${esc(it.nombre)}</td>
          <td style="border:1px solid #999; padding:6px; text-align:center;">${esc(it.cantidad)}</td>
          <td style="border:1px solid #999; padding:6px;">${esc(it.serial || it.notas || '—')}</td>
        </tr>
      `).join('');

      const contenidoHTML = esc(cert.config.contenido || '').replace(/\n/g, '<br>');

      return `
        <section style="page-break-after: ${idx < certificados.length - 1 ? 'always' : 'auto'};
                        padding: 30px 40px; font-family: 'Georgia', 'Times New Roman', serif; color: #1a1a1a;">

          <!-- Cabecera empresa -->
          <header style="display:flex; gap:20px; align-items:center; border-bottom: 3px solid #7c3aed; padding-bottom:14px; margin-bottom:24px;">
            ${empresa.logo ? `<img src="${esc(empresa.logo)}" alt="logo" style="max-height:70px; max-width:140px; object-fit:contain;">` : ''}
            <div style="flex:1;">
              <h2 style="margin:0; font-size:20px; color:#7c3aed; letter-spacing:0.5px;">${esc(empresa.name || 'Empresa')}</h2>
              <p style="margin:4px 0 0; font-size:11px; color:#555; line-height:1.5;">
                NIT ${esc(empresa.nit || '')} &nbsp;·&nbsp; ${esc(empresa.address || '')}<br>
                Tel ${esc(empresa.phone || '')} &nbsp;·&nbsp; ${esc(empresa.email || '')}
              </p>
            </div>
            <div style="text-align:right; font-size:11px; color:#666;">
              <div style="font-weight:bold; color:#7c3aed; font-size:13px;">${esc(orden.numeroOrden)}</div>
              <div>${fechaCol}</div>
            </div>
          </header>

          <!-- Título del certificado -->
          <h1 style="text-align:center; font-size:24px; margin:30px 0 6px; letter-spacing:1px; color:#1a1a1a;">
            ${esc(cert.config.nombreDocumento || 'Certificado')}
          </h1>
          ${cert.config.norma ? `<p style="text-align:center; font-size:12px; color:#666; margin:0 0 30px;">Norma técnica de referencia: <strong>${esc(cert.config.norma)}</strong></p>` : ''}

          <!-- Datos del cliente -->
          <div style="background:#f9f5ff; border-left:4px solid #7c3aed; padding:14px 18px; margin-bottom:24px; font-size:13px;">
            <div style="margin-bottom:6px;"><strong>Cliente:</strong> ${esc(orden.clienteNombre || '—')}</div>
            <div style="margin-bottom:6px;"><strong>NIT / C.C.:</strong> ${esc(orden.clienteNit || '—')}</div>
            ${orden.sucursalNombre ? `<div style="margin-bottom:6px;"><strong>Sucursal:</strong> ${esc(orden.sucursalNombre)}</div>` : ''}
            ${orden.sucursalDireccion ? `<div><strong>Dirección de instalación:</strong> ${esc(orden.sucursalDireccion)}</div>` : ''}
          </div>

          <!-- Texto legal -->
          <p style="text-align:justify; line-height:1.7; font-size:13px; margin-bottom:24px;">
            ${esc(cert.config.texto || '')}
          </p>

          <!-- Tabla de ítems -->
          <table style="width:100%; border-collapse:collapse; font-size:12px; margin-bottom:24px;">
            <thead>
              <tr style="background:#7c3aed; color:white;">
                <th style="border:1px solid #7c3aed; padding:8px; width:50px;">#</th>
                <th style="border:1px solid #7c3aed; padding:8px; text-align:left;">Descripción del servicio / equipo</th>
                <th style="border:1px solid #7c3aed; padding:8px; width:80px;">Cantidad</th>
                <th style="border:1px solid #7c3aed; padding:8px; width:160px;">Serial / Observación</th>
              </tr>
            </thead>
            <tbody>${filasItems}</tbody>
          </table>

          <!-- Procedimientos aplicados -->
          ${contenidoHTML ? `
            <div style="background:#f5f5f5; border-radius:6px; padding:14px 18px; margin-bottom:30px; font-size:12px; line-height:1.7;">
              <strong style="display:block; margin-bottom:6px; color:#7c3aed;">Procedimientos aplicados:</strong>
              ${contenidoHTML}
            </div>
          ` : ''}

          <!-- Firma institucional -->
          <div style="display:flex; justify-content:center; margin-top:60px; font-size:12px;">
            <div style="text-align:center; border-top:1px solid #333; padding-top:10px; min-width:260px;">
              <strong style="font-size:13px;">${esc(empresa.name || '')}</strong><br>
              <span style="color:#666;">NIT: ${esc(empresa.nit || '')}</span><br>
              ${empresa.phone ? `<span style="color:#666;">${esc(empresa.phone)}</span><br>` : ''}
              <span style="color:#888; font-size:11px;">Empresa certificada</span>
            </div>
          </div>

          <!-- Pie -->
          <p style="text-align:center; font-size:10px; color:#999; margin-top:40px;">
            Documento generado el ${fechaCol} · ${esc(empresa.name || '')} · ${esc(orden.numeroOrden)}
          </p>
        </section>
      `;
    }).join('\n');

    const html = `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <title>Certificado ${esc(orden.numeroOrden)} — ${esc(orden.clienteNombre || '')}</title>
  <style>
    @page { size: A4; margin: 0; }
    body { margin: 0; background: #f5f5f5; }
    @media print {
      body { background: #fff; }
      .no-print { display: none !important; }
    }
    .toolbar {
      position: sticky; top: 0; background: #1f2937; color: white;
      padding: 12px 24px; display: flex; gap: 12px; align-items: center;
      box-shadow: 0 2px 8px rgba(0,0,0,0.2); z-index: 100;
    }
    .toolbar button {
      padding: 8px 18px; background: #7c3aed; color: white; border: none;
      border-radius: 6px; cursor: pointer; font-weight: 600; font-size: 13px;
    }
    .toolbar button:hover { background: #6d28d9; }
    .toolbar .info { margin-left: auto; font-size: 12px; opacity: 0.75; }
    .page {
      max-width: 210mm; margin: 20px auto; background: white;
      box-shadow: 0 2px 12px rgba(0,0,0,0.1);
    }
  </style>
</head>
<body>
  <div class="toolbar no-print">
    <button onclick="window.print()">🖨 Imprimir / Guardar PDF</button>
    <button onclick="window.close()" style="background:#6b7280;">Cerrar</button>
    <span class="info">Certificado ${esc(orden.numeroOrden)} · ${esc(orden.clienteNombre || '')}</span>
  </div>
  <div class="page">
    ${bloques}
  </div>
</body>
</html>`;

    res.type('html').send(html);
  } catch (error) {
    console.error('Error generando HTML certificado:', error);
    res.status(500).type('html').send(`<h1>Error</h1><pre>${String(error.message)}</pre>`);
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// GET /api/orders/stats/resumen — Dashboard
// ══════════════════════════════════════════════════════════════════════════════
router.get('/stats/resumen', authenticate, async (req, res) => {
  try {
    const snap = await db.collection('orders').get();
    const stats = { total: 0, programadas: 0, enTaller: 0, facturadas: 0, completadas: 0, totalIngresos: 0 };
    snap.forEach(doc => {
      const d = doc.data();
      stats.total++;
      if (d.estado === 'programada') stats.programadas++;
      if (d.estado === 'en_taller') stats.enTaller++;
      if (d.estado === 'facturado') stats.facturadas++;
      if (d.estado === 'cuadre_dinero' || d.estado === 'completada') {
        stats.completadas++;
        stats.totalIngresos += d.total || 0;
      }
    });
    res.json(stats);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// POST /api/orders/:id/agregar-items
// ─────────────────────────────────────────────────────────────────────────────
// Ola 2 — Frente 3: el mensajero está donde el cliente y este le pide cosas
// adicionales (más extintores, señalización, botiquines). En lugar de llamar a
// Sandra/Carlos para que editen la orden, el mensajero los agrega él mismo.
//
// Validaciones de seguridad:
//   1. Aislamiento multi-tenant: solo el adminId dueño de la orden puede.
//   2. Solo el mensajero asignado a la orden, o admin/tesoreria, pueden agregar.
//   3. Solo se permite en estados intermedios (orden ya en manos del mensajero).
//      No se permite en programada/en_taller/anulada/completada/cuadre_dinero.
//   4. NO se aceptan items de categoría taller (recarga/mantenimiento/PH) — eso
//      sería "llevarse el equipo del cliente", flujo distinto que requiere
//      replanificación de la OS. Mensajero solo vende productos terminados.
//   5. Cada item debe tener productoId + cantidad > 0 + precioUnitario >= 0.
//   6. Si el producto tiene stockMinimo definido y la cantidad lo agotaría
//      bajo 0, se rechaza con error claro.
//
// Efectos al ejecutarse:
//   - Recalcula subtotal / iva / total de la orden con los nuevos items.
//   - Descuenta inventario inmediato.
//   - Registra en historialEstados un evento "ITEMS_AGREGADOS".
//   - Audita con documento = numeroOrden y lista de items agregados.
//
// Body esperado:
//   { items: [ { productoId, nombre, categoria, cantidad, precioUnitario,
//                descuento?, notas?, serial? } ] }
// ══════════════════════════════════════════════════════════════════════════════
// ══════════════════════════════════════════════════════════════════════════════
// ✅ TALLER-REPUESTOS-001: RUTINA COMPARTIDA — AGREGAR ITEMS A UNA ORDEN
// Única fuente de verdad para agregar items a una orden existente (mismo
// principio que construirFlujo). La consumen:
//   - POST /:id/agregar-items (mensajero en sitio) — comportamiento idéntico
//   - workshop.js PUT /defecto/autorizar (repuestos de taller autorizados)
// Hace: validación de estructura + verificación de stock + sanitizado +
// recálculo subtotal/IVA/total + descuento de inventario + historial +
// auditoría + UN SOLO update atómico del documento.
// Lanza Error con .status para errores de validación (400).
// ══════════════════════════════════════════════════════════════════════════════
const agregarItemsAOrden = async ({
  ordenRef, orden, ordenId, itemsNuevos,
  usuarioId, usuarioNombre,
  marcaItems = {},          // campos extra por item, ej. { agregadoEnSitio: true }
  flagsOrden = {},          // campos extra del documento, ej. { itemsAgregadosEnSitio: true }
  accionHistorial,          // ej. 'ITEMS_AGREGADOS_EN_SITIO'
  accionAuditoria,          // ej. 'AGREGAR_ITEMS_EN_SITIO'
  etiquetaHistorial = '',   // ej. 'Mensajero' | 'Taller'
  sufijoHistorial = '',     // ej. ' en sitio' | ' por defecto autorizado'
  sufijoAuditoria = ''      // ej. ' en sitio' | ' — repuestos de defecto autorizado'
}) => {
  const err400 = (msg) => { const e = new Error(msg); e.status = 400; return e; };

  // ── Validación de estructura + sanitizado ────────────────────────────────
  const itemsSanitizados = [];
  for (const it of itemsNuevos) {
    if (!it.productoId || !it.nombre) {
      throw err400('Cada item requiere productoId y nombre');
    }
    const cant = Number(it.cantidad);
    const precio = Number(it.precioUnitario);
    if (!cant || cant <= 0) throw err400(`Cantidad inválida para ${it.nombre}`);
    // ✅ PRECIO-CERO-001: precio debe ser mayor a cero (cortesías = descuento)
    if (isNaN(precio) || precio <= 0) throw err400(`El producto "${it.nombre}" no puede quedar con precio $0. Usa el campo descuento para cortesías.`);

    // Verificar stock real del producto (preventivo, no bloquea si falla lectura)
    try {
      const prodDoc = await db.collection('products').doc(it.productoId).get();
      if (prodDoc.exists) {
        const prod = prodDoc.data();
        if (prod.tieneStock && Number(prod.stock || 0) < cant) {
          throw err400(`Stock insuficiente para ${it.nombre}. Disponible: ${prod.stock || 0}, solicitado: ${cant}.`);
        }
      }
    } catch (e) { if (e.status) throw e; /* lectura fallida no bloquea */ }

    itemsSanitizados.push({
      productoId:     it.productoId,
      nombre:         it.nombre,
      categoria:      it.categoria || '',
      cantidad:       cant,
      precioUnitario: precio,
      descuento:      Number(it.descuento) || 0,
      notas:          it.notas || '',
      serial:         it.serial || '',
      agregadoPorId:      usuarioId,
      agregadoPorNombre:  usuarioNombre,
      agregadoEn:         new Date().toISOString(),
      ...marcaItems
    });
  }

  // ── Recalcular totales (misma fórmula que el PUT de orders) ──────────────
  const itemsCompletos = [...(orden.items || []), ...itemsSanitizados];
  const calcSubtotal = (lista) => lista.reduce((s, x) => {
    const p = Number(x.precioUnitario) || 0;
    const c = Number(x.cantidad)       || 1;
    const d = Number(x.descuento)      || 0;
    return s + (p * c * (1 - d / 100));
  }, 0);
  const subtotal = calcSubtotal(itemsCompletos);
  const ivaPct   = Number(orden.ivaPct) || 0;
  const ivaValor = subtotal * (ivaPct / 100);
  const total    = subtotal + ivaValor;

  // ── Descontar inventario solo de los nuevos ──────────────────────────────
  // ✅ INV-KARDEX-001
  await descontarInventario(
    itemsSanitizados,
    ordenId,
    { id: ordenId, numeroOrden: orden.numeroOrden, clienteId: orden.clienteId, clienteNombre: orden.clienteNombre },
    { id: usuarioId, nombre: usuarioNombre }
  );

  // ✅ SALDO-UNICO-001: al crecer el total, el pago se RE-EVALÚA (caso OS-192:
  // el taller agregaba repuestos aprobados, el total subía, pero la orden
  // seguía "pagada" con el monto viejo — el saldo quedaba invisible e
  // incobrable). Ahora: si hay pagos previos y queda saldo, la orden pasa a
  // "parcial" y el saldo aparece en CxC hasta que se cobre.
  const pagadoPrevioItems = Number(orden.montoPagado) || 0;
  const epItems = estadoPagoDe(Math.round(total), pagadoPrevioItems);
  const generaSaldo = (orden.pagado === true || pagadoPrevioItems > 0) && epItems.saldoPendiente > 1;
  const ajustePago = generaSaldo ? {
    pagado: false,
    cxcSaldo: epItems.saldoPendiente,
    cxcEstado: 'parcial'
  } : ((orden.estado === 'cxc' || orden.cxcSaldo !== undefined) ? { cxcSaldo: epItems.saldoPendiente } : {});

  // ── Historial + UN SOLO update atómico (incluye flagsOrden del llamador) ──
  const historial = orden.historialEstados || [];
  historial.push({
    estado: orden.estado, // se queda en el mismo estado
    fecha: new Date().toISOString(),
    usuarioId, usuarioNombre,
    accion: accionHistorial,
    notas: `${etiquetaHistorial || usuarioNombre} agregó ${itemsSanitizados.length} item(s)${sufijoHistorial}. Subtotal: ${subtotal.toFixed(0)}`
      + (generaSaldo ? ` — la orden estaba pagada con $${pagadoPrevioItems.toLocaleString('es-CO')}: queda SALDO PENDIENTE de $${epItems.saldoPendiente.toLocaleString('es-CO')} (pasa a CxC parcial)` : '')
  });

  await ordenRef.update({
    items: itemsCompletos,
    subtotal, ivaValor, total,
    ...ajustePago,
    historialEstados: historial,
    updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    ...flagsOrden
  });

  // ── Auditoría ─────────────────────────────────────────────────────────────
  await auditar({
    accion: accionAuditoria,
    descripcion: `${usuarioNombre} agregó ${itemsSanitizados.length} item(s) a la orden ${orden.numeroOrden}${sufijoAuditoria} (subtotal anterior ${(orden.subtotal || 0).toFixed(0)} → nuevo ${subtotal.toFixed(0)})`,
    usuarioId, usuarioNombre, ordenId,
    documento: orden.numeroOrden,
    datos: {
      itemsAgregados: itemsSanitizados.map(x => ({
        productoId: x.productoId, nombre: x.nombre, cantidad: x.cantidad, precio: x.precioUnitario
      })),
      subtotalAnterior: orden.subtotal || 0,
      subtotalNuevo: subtotal,
      totalAnterior: orden.total || 0,
      totalNuevo: total
    }
  });

  return { itemsCompletos, itemsSanitizados, subtotal, ivaValor, total };
};

router.post('/:id/agregar-items', authenticate, async (req, res) => {
  try {
    const { id } = req.params;
    const { items: itemsNuevos } = req.body;

    if (!Array.isArray(itemsNuevos) || itemsNuevos.length === 0) {
      return res.status(400).json({ error: 'Debes enviar al menos un item' });
    }

    const ordenRef = db.collection('orders').doc(id);
    const ordenDoc = await ordenRef.get();
    if (!ordenDoc.exists) return res.status(404).json({ error: 'Orden no encontrada' });

    const orden = ordenDoc.data();
    const userId       = req.user.uid || req.user.id;
    const userAdminId  = req.adminId || req.user.uid || req.user.id;
    const userRole     = req.user.role;
    const userNombre   = req.user.nombre || req.user.email;

    // ── Validación 1: aislamiento multi-tenant ───────────────────────────────
    if (orden.adminId && orden.adminId !== userAdminId) {
      return res.status(403).json({ error: 'No tienes acceso a esta orden' });
    }

    // ── Validación 2: permisos (mensajero asignado o admin/tesoreria) ────────
    const esMensajeroAsignado = orden.mensajeroId === userId;
    const esStaffAutorizado   = ['admin', 'tesoreria'].includes(userRole);
    if (!esMensajeroAsignado && !esStaffAutorizado) {
      return res.status(403).json({
        error: 'Solo el mensajero asignado o el administrador pueden agregar items'
      });
    }

    // ── Validación 3: estado de la orden ─────────────────────────────────────
    const ESTADOS_NO_PERMITIDOS = [
      'programada',         // todavía no salió del CRM
      'en_taller',          // está en taller, no en manos del mensajero
      'reparacion_proceso', // pausada por defecto
      'cuadre_dinero',      // ya cerrada
      'completada',         // ya cerrada
      'cxc',                // ya cerrada
      'anulada'             // anulada
    ];
    if (ESTADOS_NO_PERMITIDOS.includes(orden.estado)) {
      return res.status(400).json({
        error: `No puedes agregar items: la orden está en estado "${ESTADO_LABELS[orden.estado] || orden.estado}".`
      });
    }

    // ── Validación 4: nada de categoría taller ───────────────────────────────
    // No se aceptan recargas/mantenimiento porque eso significaría tener que
    // recoger el equipo del cliente y mandarlo a taller — flujo distinto.
    const itemsTaller = itemsNuevos.filter(esItemTaller);
    if (itemsTaller.length > 0) {
      return res.status(400).json({
        error: 'No puedes agregar items de taller (recarga, mantenimiento, prueba hidrostática) en sitio. Crea una orden nueva o coordina con la oficina.'
      });
    }

    // ✅ TALLER-REPUESTOS-001: la validación de estructura, stock, sanitizado,
    // recálculo, inventario, historial y auditoría ahora viven en la rutina
    // compartida agregarItemsAOrden — comportamiento idéntico al anterior.
    const resultado = await agregarItemsAOrden({
      ordenRef, orden, ordenId: id, itemsNuevos,
      usuarioId: userId, usuarioNombre: userNombre,
      marcaItems:  { agregadoEnSitio: true },
      flagsOrden:  { itemsAgregadosEnSitio: true },
      accionHistorial:   'ITEMS_AGREGADOS_EN_SITIO',
      accionAuditoria:   'AGREGAR_ITEMS_EN_SITIO',
      etiquetaHistorial: 'Mensajero',
      sufijoHistorial:   ' en sitio',
      sufijoAuditoria:   ' en sitio'
    });

    res.json({
      ok: true,
      id,
      items: resultado.itemsCompletos,
      itemsAgregados: resultado.itemsSanitizados,
      subtotal: resultado.subtotal,
      ivaValor: resultado.ivaValor,
      total: resultado.total
    });
  } catch (error) {
    console.error('Error agregando items en sitio:', error);
    res.status(error.status || 500).json({ error: error.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// ✅ SALDO-UNICO-001: REPARACIÓN DE DATOS HISTÓRICOS (solo Admin)
// POST /api/orders/reparar-pagos   Body: { aplicar: bool, aplicarAjustesCaja: bool }
// ─────────────────────────────────────────────────────────────────────────────
// Detecta y corrige órdenes dañadas por el modelo de pago anterior:
//  1. CRÉDITO FANTASMA: a crédito pero marcada "pagada" sin dinero en caja
//     (caso OS-222) → vuelve a estado real de deuda.
//  2. SALDO OCULTO: "pagada" con total > monto pagado (caso OS-192: taller
//     agregó repuestos) → pasa a parcial, saldo cobrable en CxC.
//  3. SOBREPAGO DE BANDERA: monto pagado > total (total bajó tras editar).
//  4. cxcSaldo desalineado con (total − montoPagado).
//  5. INGRESO DUPLICADO EN CAJA: la misma orden sumó a caja más de su total
//     (pago registrado dos veces) → genera movimiento de ajuste (egreso) en la
//     caja del ingreso más reciente, solo si aplicarAjustesCaja=true.
// Con aplicar=false solo LISTA los hallazgos (vista previa, no toca nada).
// ══════════════════════════════════════════════════════════════════════════════
router.post('/reparar-pagos', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Solo el administrador puede ejecutar la reparación de pagos' });
    }
    const aplicar = req.body?.aplicar === true;
    const aplicarAjustesCaja = req.body?.aplicarAjustesCaja === true;
    // ✅ REPARAR-SELECTIVO-001: el admin elige QUÉ órdenes corregir. Si envía
    // ordenIds, solo esas se tocan; las demás quedan omitidas (ej: suscriptores
    // que ya ajustaron sus cajas a mano y una corrección doble las descuadraría).
    const ordenIdsSel = Array.isArray(req.body?.ordenIds) && req.body.ordenIds.length > 0
      ? new Set(req.body.ordenIds)
      : null;
    const adminId = req.adminId || req.user.uid || req.user.id;

    const [snapOrdenes, snapMovs, snapCajas] = await Promise.all([
      db.collection('orders').where('adminId', '==', adminId).get(),
      db.collection('movimientos').where('userId', '==', adminId).get(),
      db.collection('cajas').where('userId', '==', adminId).get()
    ]);

    // ✅ FIX REPARAR-CAJA-001: solo cuentan ingresos hacia cajas REALES del
    // tenant. Movimientos viejos con cajaId 'sin_asignar' (bug CAJA-002) nunca
    // sumaron saldo a ninguna caja: no son dinero duplicado y NO se puede
    // hacer update sobre esa caja inexistente (error 5 NOT_FOUND).
    const cajasValidas = new Set(snapCajas.docs.map(d => d.id));

    // Ingresos a caja agrupados por orden (solo movimientos con ordenId)
    const ingresosPorOrden = {};
    snapMovs.forEach(d => {
      const m = d.data();
      if (m.tipo !== 'ingreso' || !m.ordenId) return;
      if (!m.cajaId || !cajasValidas.has(m.cajaId)) return; // sin caja real: no sumó saldo
      if (!ingresosPorOrden[m.ordenId]) ingresosPorOrden[m.ordenId] = [];
      ingresosPorOrden[m.ordenId].push({
        id: d.id, monto: Number(m.monto) || 0, cajaId: m.cajaId,
        concepto: m.concepto || '', creadoEn: m.createdAt?.toMillis?.() || 0
      });
    });

    const hallazgos = [];

    for (const doc of snapOrdenes.docs) {
      const o = doc.data();
      if (o.estado === 'anulada') continue;

      const total = Math.round(Number(o.total) || 0);
      const mp = Math.round(Number(o.montoPagado) || 0);
      const ingresos = ingresosPorOrden[doc.id] || [];
      const sumaIngresos = ingresos.reduce((s, m) => s + m.monto, 0);
      const problemas = [];
      const fix = {};

      // 1. Crédito fantasma (OS-222)
      const esCredito = esFormaPagoCredito(o.formaPago) || esFormaPagoCredito(o.formaPagoRecaudo);
      if (o.pagado === true && esCredito && o.dineroEnCaja !== true
          && o.pagoValidado !== true && sumaIngresos <= 0) {
        problemas.push('Crédito marcado como pagado sin dinero en caja');
        fix.pagado = false; fix.montoPagado = 0; fix.fechaPago = null;
        fix.cxcSaldo = total; fix.cxcEstado = 'pendiente';
        if (!esFormaPagoCredito(o.formaPago)) fix.formaPago = 'A crédito (CxC)';
      } else if (o.pagado === true && total - mp > 1 && sumaIngresos >= total - 1) {
        // 2a. ✅ FIX REPARAR-RECONCILIA-001: el dinero YA está en caja — el que
        // está desactualizado es el monto pagado, NO la deuda. ANTES esto se
        // mandaba a CxC, el admin volvía a cobrar y el ingreso se duplicaba
        // (el ciclo reportado). Ahora se reconcilia el pagado con la caja.
        problemas.push(`Monto pagado desactualizado ($${mp.toLocaleString('es-CO')}) pero el dinero completo ya está en caja — se reconcilia, NO va a CxC`);
        fix.montoPagado = total; fix.cxcSaldo = 0; fix.cxcEstado = 'pagada';
      } else if (o.pagado === true && total - mp > 1) {
        // 2b. Saldo oculto real (OS-192): dinero en caja NO cubre el total
        if (sumaIngresos > mp) {
          // Parte del dinero sí entró a caja: reconciliar lo que hay y dejar
          // como saldo solo la diferencia real.
          problemas.push(`"Pagada" pero en caja hay $${sumaIngresos.toLocaleString('es-CO')} de un total de $${total.toLocaleString('es-CO')} — queda saldo real de $${(total - sumaIngresos).toLocaleString('es-CO')}`);
          fix.pagado = false; fix.montoPagado = sumaIngresos;
          fix.cxcSaldo = total - sumaIngresos; fix.cxcEstado = 'parcial';
        } else {
          problemas.push(`"Pagada" con saldo real de $${(total - mp).toLocaleString('es-CO')}`);
          fix.pagado = false; fix.cxcSaldo = total - mp; fix.cxcEstado = 'parcial';
        }
      } else if (mp > total + 1) {
        // 3. Sobrepago de bandera
        problemas.push(`Monto pagado ($${mp.toLocaleString('es-CO')}) mayor que el total ($${total.toLocaleString('es-CO')})`);
        fix.montoPagado = total; fix.cxcSaldo = 0; fix.cxcEstado = 'pagada';
      } else if (o.cxcSaldo !== undefined && Math.round(Number(o.cxcSaldo) || 0) !== Math.max(0, total - mp)) {
        // 4. cxcSaldo desalineado
        problemas.push(`cxcSaldo desalineado ($${(Number(o.cxcSaldo) || 0).toLocaleString('es-CO')} vs real $${Math.max(0, total - mp).toLocaleString('es-CO')})`);
        fix.cxcSaldo = Math.max(0, total - mp);
        fix.cxcEstado = (total - mp) <= 1 ? 'pagada' : (mp > 0 ? 'parcial' : 'pendiente');
      }

      // 5. Ingreso duplicado en caja
      let ajusteCaja = null;
      if (sumaIngresos > total + 1 && total > 0 && o.ajusteDuplicadoCajaAplicado !== true
          && o.duplicadoCajaConciliado !== true) {
        const exceso = sumaIngresos - total;
        const ultimo = [...ingresos].sort((a, b) => b.creadoEn - a.creadoEn)[0];
        problemas.push(`Ingresos a caja duplicados: $${sumaIngresos.toLocaleString('es-CO')} contra un total de $${total.toLocaleString('es-CO')} (exceso $${exceso.toLocaleString('es-CO')})`);
        ajusteCaja = { exceso, cajaId: ultimo?.cajaId || null, movimientos: ingresos };
      }

      if (problemas.length === 0) continue;

      const hallazgo = {
        ordenId: doc.id,
        numeroOrden: o.numeroOrden,
        clienteNombre: o.clienteNombre || '',
        estado: o.estado,
        total, montoPagado: mp, ingresosCaja: sumaIngresos,
        problemas,
        correccion: { ...fix },
        ajusteCaja: ajusteCaja ? { exceso: ajusteCaja.exceso, cajaId: ajusteCaja.cajaId } : null,
        aplicado: false
      };

      // ✅ REPARAR-SELECTIVO-001: no seleccionada → se omite (no se toca nada)
      const seleccionada = !ordenIdsSel || ordenIdsSel.has(doc.id);
      if (aplicar && !seleccionada) {
        hallazgo.omitida = true;
      }

      if (aplicar && seleccionada) {
        // ✅ FIX REPARAR-CAJA-001: cada orden se corrige de forma independiente;
        // si una falla, se reporta en el hallazgo y las demás continúan.
        try {
          if (Object.keys(fix).length > 0) {
            await doc.ref.update({
              ...fix,
              historialEstados: admin.firestore.FieldValue.arrayUnion({
                estado: o.estado,
                fecha: new Date().toISOString(),
                usuarioId: req.user.uid || req.user.id,
                usuarioNombre: req.user.nombre || req.user.email,
                accion: 'REPARACION_PAGOS',
                nota: `Reparación SALDO-UNICO-001: ${problemas.join(' · ')}`
              }),
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            });
            hallazgo.aplicado = true;
          }
          if (ajusteCaja && aplicarAjustesCaja && ajusteCaja.cajaId && cajasValidas.has(ajusteCaja.cajaId)) {
            await db.collection('cajas').doc(ajusteCaja.cajaId).update({
              saldo: admin.firestore.FieldValue.increment(-ajusteCaja.exceso),
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            });
            await db.collection('movimientos').add({
              userId: adminId,
              cajaId: ajusteCaja.cajaId,
              tipo: 'egreso',
              concepto: `Ajuste ingreso duplicado — orden ${o.numeroOrden} (reparación SALDO-UNICO-001)`,
              monto: ajusteCaja.exceso,
              referencia: o.numeroOrden,
              ordenId: doc.id,
              creadoPor: req.user.email,
              createdAt: admin.firestore.FieldValue.serverTimestamp()
            });
            await doc.ref.update({ ajusteDuplicadoCajaAplicado: true });
            hallazgo.ajusteCajaAplicado = true;
          } else if (ajusteCaja && !aplicarAjustesCaja) {
            // ✅ FIX REPARAR-RECONCILIA-001: el admin decidió NO tocar las cajas
            // (ya las cuadró a mano). Se marca el duplicado como CONCILIADO para
            // que no vuelva a aparecer en cada revisión, con constancia.
            await doc.ref.update({
              duplicadoCajaConciliado: true,
              historialEstados: admin.firestore.FieldValue.arrayUnion({
                estado: o.estado,
                fecha: new Date().toISOString(),
                usuarioId: req.user.uid || req.user.id,
                usuarioNombre: req.user.nombre || req.user.email,
                accion: 'DUPLICADO_CONCILIADO',
                nota: `Ingreso duplicado en caja (exceso $${ajusteCaja.exceso.toLocaleString('es-CO')}) conciliado manualmente — el admin indicó que los saldos de caja ya fueron cuadrados a mano`
              }),
              updatedAt: admin.firestore.FieldValue.serverTimestamp()
            });
            hallazgo.conciliada = true;
          }
        } catch (eOrden) {
          hallazgo.error = eOrden.message;
          console.error(`Reparación ${o.numeroOrden}:`, eOrden.message);
        }
      }

      hallazgos.push(hallazgo);
    }

    const corregidas = hallazgos.filter(h => h.aplicado || h.ajusteCajaAplicado).length;
    const omitidas = hallazgos.filter(h => h.omitida).length;
    if (aplicar && corregidas > 0) {
      await auditar({
        accion: 'REPARACION_PAGOS',
        descripcion: `${req.user.email} ejecutó la reparación de pagos: ${corregidas} orden(es) corregida(s), ${omitidas} omitida(s)${aplicarAjustesCaja ? ' (con ajustes de caja)' : ' (sin tocar saldos de caja)'}`,
        usuarioId: req.user.uid || req.user.id,
        usuarioNombre: req.user.nombre || req.user.email,
        datos: { hallazgos: hallazgos.map(h => ({ numeroOrden: h.numeroOrden, problemas: h.problemas, aplicado: !!h.aplicado, omitida: !!h.omitida })) }
      });
    }

    res.json({ ok: true, modo: aplicar ? 'aplicado' : 'vista_previa', total: hallazgos.length, corregidas, omitidas, hallazgos });
  } catch (e) {
    console.error('POST reparar-pagos:', e);
    res.status(500).json({ error: e.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// ✅ CAPACIDAD-TENANT-001: REPARACIÓN DE ÓRDENES ATASCADAS SIN MÓDULO TALLER
// POST /api/orders/reparar-sin-taller   Body: { aplicar: false }
// ──────────────────────────────────────────────────────────────────────────────
// El fix impide que NAZCAN órdenes muertas de aquí en adelante, pero no
// desatasca las que ya existen: `tieneEquipoTaller: true` quedó GRABADO en el
// documento y `ordenTieneTaller()` lee ese booleano antes de recalcular.
//
// Este endpoint recalcula el estado de las órdenes del tenant que están en
// 'en_taller' cuando el tenant NO tiene el módulo Taller.
//   - aplicar: false (por defecto) → VISTA PREVIA, no escribe nada.
//   - aplicar: true  → corrige, deja rastro en historialEstados y auditoría.
//
// Solo admin, y SOLO sobre las órdenes de su propio tenant (aislamiento).
// Si el tenant SÍ tiene el módulo Taller, devuelve 0 hallazgos: no hay nada
// que reparar porque su flujo es el correcto.
// ══════════════════════════════════════════════════════════════════════════════
router.post('/reparar-sin-taller', authenticate, async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Solo el administrador puede ejecutar esta reparación' });
    }
    const aplicar = req.body?.aplicar === true;
    const propioId = req.adminId || req.user.uid || req.user.id;

    // ✅ CAPACIDAD-TENANT-002: modo SuperAdmin.
    // Las órdenes atascadas son del SUSCRIPTOR, no del operador del SaaS.
    // Milena no puede (ni debe) entrar con el usuario del suscriptor, y
    // pedirle a un cliente que abra la consola del navegador no es opción
    // en un producto que se vende.
    //
    // Regla de seguridad: el campo `adminId` del body SOLO se respeta si
    // quien llama tiene la marca superAdmin===true en Firestore (misma
    // verificación de superadmin.js, leída en cada petición: quitar la
    // marca revoca el acceso al instante). Para cualquier otro usuario el
    // campo se IGNORA por completo y solo puede reparar su propio tenant
    // — el aislamiento multiempresa no se debilita en ningún caso.
    let adminIdRep = propioId;
    let modoSuperAdmin = false;
    const adminIdSolicitado = (req.body?.adminId || '').trim();
    if (adminIdSolicitado && adminIdSolicitado !== propioId) {
      const yo = await db.collection('users').doc(req.user.uid || req.user.id).get();
      if (!yo.exists || yo.data().superAdmin !== true) {
        return res.status(403).json({
          error: 'Solo el SuperAdmin puede reparar órdenes de otro suscriptor.'
        });
      }
      const destino = await db.collection('users').doc(adminIdSolicitado).get();
      if (!destino.exists || destino.data().role !== 'admin') {
        return res.status(404).json({ error: 'Suscriptor no encontrado' });
      }
      adminIdRep = adminIdSolicitado;
      modoSuperAdmin = true;
    }

    const capacidadesRep = await getCapacidades(adminIdRep);
    if (capacidadesRep.taller !== false) {
      return res.json({
        ok: true,
        modo: 'sin_cambios',
        mensaje: 'Este suscriptor SÍ tiene el módulo Taller: su flujo es el correcto y no hay nada que reparar.',
        adminIdReparado: adminIdRep, modoSuperAdmin,
        total: 0, corregidas: 0, hallazgos: []
      });
    }

    const snap = await db.collection('orders')
      .where('adminId', '==', adminIdRep)
      .where('estado', '==', 'en_taller')
      .get();

    const hallazgos = [];
    let corregidas = 0;

    for (const docOrden of snap.docs) {
      const o = docOrden.data();
      if (o.estado === 'anulada') continue;

      // Estado que la orden HABRÍA tenido con el fix ya activo.
      const estadoCorrecto = calcularEstadoInicial(
        o.lugarAtencion, o.requiereFactura, false, o.items || [], capacidadesRep
      );

      // Si requiere factura DIAN y aún no la tiene, se deja en 'facturado':
      // la obligación de facturar NO se salta. Se completará sola al digitar
      // el número (paso automático del flujo de oficina).
      const estadoFinal = (o.requiereFactura && !o.numeroFactura) ? 'facturado' : estadoCorrecto;

      hallazgos.push({
        id: docOrden.id,
        numeroOrden: o.numeroOrden,
        clienteNombre: o.clienteNombre || '',
        total: o.total || 0,
        lugarAtencion: o.lugarAtencion,
        requiereFactura: !!o.requiereFactura,
        numeroFactura: o.numeroFactura || '',
        estadoActual: o.estado,
        estadoPropuesto: estadoFinal
      });

      if (aplicar && estadoFinal && estadoFinal !== o.estado) {
        const historialRep = o.historialEstados || [];
        historialRep.push({
          estado: estadoFinal,
          fecha: new Date().toISOString(),
          usuarioId: req.user.uid || req.user.id,
          usuarioNombre: req.user.nombre || req.user.email,
          notas: 'CAPACIDAD-TENANT-001: orden desatascada — el suscriptor no tiene módulo Taller'
        });
        await docOrden.ref.update({
          estado: estadoFinal,
          tieneEquipoTaller: false,
          historialEstados: historialRep,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
        corregidas++;
      }
    }

    if (aplicar && corregidas > 0) {
      await auditar({
        accion: 'REPARAR_ORDENES_SIN_TALLER',
        descripcion: `${req.user.nombre || req.user.email} desatascó ${corregidas} orden(es) que estaban en taller sin tener el módulo Taller`
          + (modoSuperAdmin ? ` — tenant reparado: ${adminIdRep} (modo SuperAdmin)` : ''),
        usuarioId: req.user.uid || req.user.id,
        usuarioNombre: req.user.nombre || req.user.email,
        datos: { total: hallazgos.length, corregidas, adminIdReparado: adminIdRep, modoSuperAdmin }
      });
    }

    res.json({
      ok: true,
      modo: aplicar ? 'aplicado' : 'vista_previa',
      adminIdReparado: adminIdRep,
      modoSuperAdmin,
      total: hallazgos.length,
      corregidas,
      hallazgos
    });
  } catch (e) {
    console.error('POST reparar-sin-taller:', e);
    res.status(500).json({ error: e.message });
  }
});

// Exportar la máquina de estados para que logistics.js use LA MISMA lógica.
router.construirFlujo = construirFlujo;
router.pasoSiguiente = pasoSiguiente;
router.calcularEstadoInicial = calcularEstadoInicial;
router.normalizarLugar = normalizarLugar;
// ✅ CAPACIDAD-TENANT-001
router.normalizarLugarPorCapacidad = normalizarLugarPorCapacidad;
router.esItemTaller = esItemTaller;
router.contarEquiposTaller = contarEquiposTaller;
router.registrarIngresoEnCaja = registrarIngresoEnCaja;
router.verificarPinUsuario = verificarPinUsuario;
// ✅ FIX NUMERACION-001: expuesto para que configuracion.js pueda mostrar
// el estado real del contador (incluye el histórico) antes de editarlo.
router.asegurarContadorInicializado = asegurarContadorInicializado;
// ✅ TALLER-REPUESTOS-001: rutina compartida para agregar items a una orden
// (la consume workshop.js al autorizar repuestos de defectos).
router.agregarItemsAOrden = agregarItemsAOrden;

module.exports = router;
