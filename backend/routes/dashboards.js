const express = require('express');
const router = express.Router();
const { db } = require('../config/firebase');
const { Timestamp } = require('firebase-admin').firestore;

// ✅ PAGO-VALIDACION-003: el contador de "pagos por validar" usa el MISMO
// predicado que la lista de órdenes y el detalle. Antes tenía su propio
// criterio (solo 2 estados) y el dashboard decía un número y la lista otro.
const { pagoPendienteValidacion } = require('../services/validacionPagos');

// ═════════════════════════════════════════════════════════════════════════════
// ✅ LECTURAS-001 (2026-12-02) — caché para el refresco AUTOMÁTICO
// Taller, Tesorería, Comercial y Mensajero leen todas las órdenes del tenant
// en cada respuesta. Con refresco cada 15–30 s y varias pantallas abiertas,
// eran millones de lecturas al día (.select() baja el peso, NO las lecturas:
// Firestore cobra por documento leído).
//  · Peticiones con ?auto=1 (el temporizador de la pantalla) reciben la
//    respuesta cacheada hasta TTL, compartida entre usuarios del mismo tenant.
//  · Peticiones SIN auto (entrar a la pantalla, después de una acción, botón
//    actualizar) calculan en vivo y renuevan el caché → nadie ve datos viejos
//    después de trabajar.
// ═════════════════════════════════════════════════════════════════════════════
const CACHE_AUTO = new Map(); // clave → { data, exp }
const TTL_AUTO_MS = 90 * 1000;
// ✅ LECTURAS-005 (2026-12-02): Tesorería y Comercial calculan cartera e
// indicadores del mes leyendo el histórico de órdenes; esos datos no cambian
// minuto a minuto. Su refresco AUTOMÁTICO reutiliza el cálculo 10 min. Entrar
// a la pantalla, una acción o "actualizar" siguen calculando en vivo.
const TTL_AUTO_POR_DASH = { tesoreria: 10 * 60 * 1000, comercial: 10 * 60 * 1000 };
const cacheAuto = (nombre) => (req, res, next) => {
  const adminId = req.adminId || req.user?.uid || req.user?.id;
  const clave = `${nombre}|${adminId}|${JSON.stringify(req.params || {})}`;
  if (req.query.auto === '1') {
    const c = CACHE_AUTO.get(clave);
    if (c && c.exp > Date.now()) return res.json(c.data);
  }
  const json = res.json.bind(res);
  res.json = (data) => {
    if (res.statusCode < 400) CACHE_AUTO.set(clave, { data, exp: Date.now() + (TTL_AUTO_POR_DASH[nombre] || TTL_AUTO_MS) });   // LECTURAS-005
    return json(data);
  };
  next();
};
// ═════════════════════════════════════════════════════════════════════════════
// ✅ LECTURAS-004 (2026-12-02) — leer solo las órdenes que importan
// Taller y Mensajero leían TODO el histórico de órdenes en cada respuesta.
// Lo que muestran depende solo de: (a) órdenes abiertas (por estado) y
// (b) órdenes que cambiaron este mes (lo completado hoy / en el mes).
// Toda orden completada en el mes tiene updatedAt >= inicio de mes, porque la
// escritura que la completa fija updatedAt.
// Firestore filtra por TIPO: un rango con Timestamp no ve los updatedAt
// guardados como texto (y viceversa) y NO avisa — devuelve menos en silencio.
// Por eso se consultan los dos tipos y se unen. Si falta el índice compuesto
// se vuelve al camino anterior (leer todo) con aviso en el log.
// Índices: orders adminId+updatedAt · orders adminId+mensajeroId+updatedAt
// ═════════════════════════════════════════════════════════════════════════════
const ordenesAcotadas = async (base, { estados, desdeISO, campos, etiqueta }) => {
  const sel = (q) => (campos && campos.length ? q.select(...campos) : q);
  const porId = new Map();
  const agregar = (snap) => snap.docs.forEach(d => porId.set(d.id, { id: d.id, ...d.data() }));
  try {
    const consultas = [];
    if (estados && estados.length) consultas.push(sel(base.where('estado', 'in', estados)).get());
    if (desdeISO) {
      consultas.push(sel(base.where('updatedAt', '>=', Timestamp.fromDate(new Date(desdeISO)))).get());
      consultas.push(sel(base.where('updatedAt', '>=', desdeISO)).get());
    }
    (await Promise.all(consultas)).forEach(agregar);
    return [...porId.values()];
  } catch (e) {
    if (!(e.code === 9 || /index/i.test(e.message || ''))) throw e;
    console.warn(`[LECTURAS-004] ${etiqueta}: falta índice de orders con updatedAt — camino lento. Crear con el enlace de Firestore.`);
    const snap = await sel(base).get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  }
};

// Limpieza de entradas vencidas para que el Map no crezca sin control.
setInterval(() => { const t = Date.now(); for (const [k, v] of CACHE_AUTO) if (v.exp < t) CACHE_AUTO.delete(k); }, 10 * 60 * 1000).unref();

// ═════════════════════════════════════════════════════════════════════════════
// Control360 v2 — Dashboards (Ola 2)
// ─────────────────────────────────────────────────────────────────────────────
// Endpoints agregados por rol. Cada uno hace TODAS las consultas necesarias
// para pintar el dashboard de ese rol en UNA sola llamada HTTP.
//
// Reglas:
//   - Todos los endpoints filtran por adminId (multi-tenant ready).
//   - Las fechas se resuelven en zona horaria Colombia (UTC-5) para no
//     perder registros del último día por diferencia de zona horaria.
//   - Si una consulta falla, el endpoint NO se rompe: devuelve ese KPI en 0
//     y agrega el error en `data.warnings[]`.
// ═════════════════════════════════════════════════════════════════════════════

// ─── HELPERS DE FECHA EN ZONA COLOMBIA ───────────────────────────────────────
// Devuelve { inicioISO, finISO } del día/mes "hoy" en Colombia, expresado
// como rango UTC. Resuelve el bug que tenías antes de filtros por fecha.
const rangoHoyCO = () => {
  const ahora = new Date();
  // Obtener YYYY-MM-DD en zona Colombia
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const hoyCO = fmt.format(ahora); // "2026-05-25"
  return {
    inicioISO: new Date(`${hoyCO}T00:00:00-05:00`).toISOString(),
    finISO:    new Date(`${hoyCO}T23:59:59.999-05:00`).toISOString(),
    fechaCO:   hoyCO
  };
};

const rangoMesCO = () => {
  const ahora = new Date();
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const hoyCO = fmt.format(ahora);
  const [year, month] = hoyCO.split('-');
  const primerDia = `${year}-${month}-01`;
  const ultimoDia = new Date(Number(year), Number(month), 0).getDate();
  const ultimaFecha = `${year}-${month}-${String(ultimoDia).padStart(2, '0')}`;
  return {
    inicioISO: new Date(`${primerDia}T00:00:00-05:00`).toISOString(),
    finISO:    new Date(`${ultimaFecha}T23:59:59.999-05:00`).toISOString(),
    mesCO:     `${year}-${month}`,
    primerDia, ultimaFecha
  };
};

// Convierte cualquier formato de timestamp Firestore a Date
const aTime = (v) => {
  if (!v) return null;
  if (typeof v === 'number') return new Date(v);
  if (typeof v === 'string') return new Date(v);
  if (v.toDate) return v.toDate();
  if (v._seconds) return new Date(v._seconds * 1000);
  if (v.seconds) return new Date(v.seconds * 1000);
  return null;
};

const dentroDeRango = (val, inicioISO, finISO) => {
  const t = aTime(val);
  if (!t) return false;
  const ms = t.getTime();
  return ms >= new Date(inicioISO).getTime() && ms <= new Date(finISO).getTime();
};

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/dashboards/admin
// ─────────────────────────────────────────────────────────────────────────────
// Devuelve 8 KPIs + panel multi-alerta consolidado.
// ═════════════════════════════════════════════════════════════════════════════
// ═════════════════════════════════════════════════════════════════════════════
// ✅ DASHBOARD-001 — Caché por tenant en dos bloques de cadencia distinta
// ─────────────────────────────────────────────────────────────────────────────
// El endpoint /admin traía las colecciones COMPLETAS del tenant y filtraba por
// fecha en memoria, en cada llamada. Con el frontend refrescando cada 60 s eso
// eran ~600 llamadas diarias por pestaña abierta, cada una leyendo miles de
// documentos. Fue el 54% del consumo de lecturas de Firestore.
//
// Ahora:
//   1. Las consultas filtran en Firestore, no en memoria. Los filtros por fecha
//      comparan Timestamp contra Timestamp — NUNCA contra string ISO: Firestore
//      ordena primero por tipo, así que `Timestamp >= "2026-08-01T..."` no falla,
//      devuelve CERO documentos en silencio. Validado con validar-dashboard.js
//      en los 6 tenants antes de aplicarse.
//   2. El resultado se cachea en dos bloques con vencimiento distinto, según qué
//      tan rápido cambia cada dato:
//        · operativo (60 s)  — órdenes del mes, órdenes abiertas, caja de hoy
//        · acumulado (10 min)— cartera histórica, egresos, productos, cajas
//      Varias pestañas del mismo tenant comparten el caché.
//
// LO QUE NO CAMBIA: los 14 KPIs se calculan con las mismas reglas. Cada consulta
// nueva devuelve exactamente el mismo conjunto de documentos que el filtro en
// memoria que reemplaza.
//
// Índices requeridos (creados 31/08/2026):
//   orders      → adminId (Asc) + createdAt (Asc)
//   movimientos → tipo (Asc) + userId (Asc) + createdAt (Asc)
// ═════════════════════════════════════════════════════════════════════════════

// ✅ LECTURAS-006 (2026-12-08): decisión de Milena — el dashboard casi no se
// usa en tiempo real. Los dos bloques se calculan cada 30 min por empresa y el
// botón "Actualizar" (?refrescar=1) recalcula al instante.
const TTL_OPERATIVO = 30 * 60 * 1000;   // antes 1 minuto
const TTL_ACUMULADO = 30 * 60 * 1000;   // antes 10 minutos

const cacheDash = new Map(); // adminId → { operativo:{data,exp}, acumulado:{data,exp} }

const bloqueTenant = (adminId) => {
  if (!cacheDash.has(adminId)) cacheDash.set(adminId, {});
  return cacheDash.get(adminId);
};

// Devuelve el bloque cacheado, o lo recalcula si venció.
const conCache = async (adminId, bloque, ttl, calcular) => {
  const t = bloqueTenant(adminId);
  const e = t[bloque];
  if (e && Date.now() < e.exp) return e.data;
  const data = await calcular();
  t[bloque] = { data, exp: Date.now() + ttl, en: Date.now() };   // LECTURAS-006: 'en' = cuándo se calculó
  return data;
};
// LECTURAS-006: hora del cálculo más antiguo de los bloques del tenant.
const calculadoEnDash = (adminId) => {
  const t = cacheDash.get(adminId) || {};
  const marcas = [t.operativo?.en, t.acumulado?.en].filter(Boolean);
  return marcas.length ? new Date(Math.min(...marcas)).toISOString() : new Date().toISOString();
};

const invalidarCacheDashboard = (adminId) => {
  if (adminId) cacheDash.delete(adminId);
  else cacheDash.clear();
};

// Estados que representan una orden todavía "en movimiento".
const ESTADOS_ABIERTOS = ['en_taller', 'taller_proceso', 'en_ruta_recogida', 'en_ruta_entrega', 'despacho'];
// Estados que pueden dejar saldo pendiente de cobro.
const ESTADOS_CXC = ['completada', 'cuadre_dinero', 'cxc'];

// Si a Firestore le falta un índice, cae a la consulta sin filtrar en vez de
// dejar el dashboard en blanco. Una optimización pendiente nunca rompe la app.
const leerConFallback = async (queryFiltrada, queryBase, etiqueta, warnings) => {
  try {
    return await queryFiltrada.get();
  } catch (e) {
    const msg = String(e?.message || '');
    if (msg.includes('index') || e?.code === 9) {
      warnings.push(`${etiqueta}: falta índice, usando consulta sin filtro`);
      console.warn(`[dashboards] ${etiqueta}: falta índice compuesto → ${msg.slice(0, 300)}`);
      return await queryBase.get();
    }
    throw e;
  }
};

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/dashboards/admin
// ─────────────────────────────────────────────────────────────────────────────
// Devuelve 8 KPIs + panel multi-alerta consolidado.
// ═════════════════════════════════════════════════════════════════════════════
router.get('/admin', async (req, res) => {
  const warnings = [];
  const adminId = req.adminId || req.user.uid || req.user.id;
  // ✅ LECTURAS-006: botón "Actualizar" del dashboard → recalcular ya.
  if (req.query.refrescar === '1') invalidarCacheDashboard(adminId);

  const hoy = rangoHoyCO();
  const mes = rangoMesCO();
  const tsMesIni = Timestamp.fromDate(new Date(mes.inicioISO));
  const tsMesFin = Timestamp.fromDate(new Date(mes.finISO));
  const tsHoyIni = Timestamp.fromDate(new Date(hoy.inicioISO));
  const tsHoyFin = Timestamp.fromDate(new Date(hoy.finISO));

  const baseOrders = db.collection('orders').where('adminId', '==', adminId);

  // ═══════════════════════════════════════════════════════════════════════════
  // BLOQUE OPERATIVO (60 s) — lo que cambia durante el día
  // ═══════════════════════════════════════════════════════════════════════════
  const operativo = await conCache(adminId, 'operativo', TTL_OPERATIVO, async () => {
    const w = [];

    // Órdenes del mes en curso — cubre ordenesHoy, ventas, domicilios, extintores
    let ordenesMes = [];
    try {
      const snap = await leerConFallback(
        baseOrders
          .where('createdAt', '>=', tsMesIni)
          .where('createdAt', '<=', tsMesFin)
          .select('estado', 'createdAt', 'total', 'subtotal', 'lugarAtencion',
                  'items', 'tipoOrden', 'anulada', 'numeroOrden', 'clienteNombre'),
        baseOrders.select('estado', 'createdAt', 'total', 'subtotal', 'lugarAtencion',
                          'items', 'tipoOrden', 'anulada', 'numeroOrden', 'clienteNombre'),
        'orders.mes', w
      );
      ordenesMes = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      // Si hubo fallback, el conjunto viene sin acotar: se acota en memoria.
      ordenesMes = ordenesMes.filter(o => dentroDeRango(o.createdAt, mes.inicioISO, mes.finISO));
    } catch (e) { w.push('orders: ' + e.message); }

    // Órdenes abiertas — cubre enTaller y mensajerosActivos
    let ordenesAbiertas = [];
    try {
      const snap = await leerConFallback(
        baseOrders.where('estado', 'in', ESTADOS_ABIERTOS).select('estado', 'mensajeroId'),
        baseOrders.select('estado', 'mensajeroId'),
        'orders.abiertas', w
      );
      ordenesAbiertas = snap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(o => ESTADOS_ABIERTOS.includes(o.estado));
    } catch (e) { w.push('orders abiertas: ' + e.message); }

    // Últimas 8 órdenes para la sección de actividad
    let ordenesRecientes = [];
    try {
      const snap = await baseOrders
        .orderBy('createdAt', 'desc').limit(8)
        .select('numeroOrden', 'clienteNombre', 'estado', 'lugarAtencion', 'total', 'createdAt')
        .get();
      ordenesRecientes = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    } catch (e) {
      // Fallback: derivarlas de las del mes
      ordenesRecientes = [...ordenesMes]
        .sort((a, b) => (aTime(b.createdAt)?.getTime() || 0) - (aTime(a.createdAt)?.getTime() || 0))
        .slice(0, 8)
        .map(o => ({
          id: o.id, numeroOrden: o.numeroOrden, clienteNombre: o.clienteNombre,
          estado: o.estado, lugarAtencion: o.lugarAtencion, total: o.total, createdAt: o.createdAt,
        }));
    }

    // Recaudo de hoy
    let recaudoHoy = 0;
    try {
      const baseMovs = db.collection('movimientos')
        .where('userId', '==', adminId).where('tipo', '==', 'ingreso');
      const snap = await leerConFallback(
        baseMovs.where('createdAt', '>=', tsHoyIni).where('createdAt', '<=', tsHoyFin)
          .select('monto', 'createdAt'),
        baseMovs.select('monto', 'createdAt'),
        'movimientos.hoy', w
      );
      snap.forEach(d => {
        const m = d.data();
        if (dentroDeRango(m.createdAt, hoy.inicioISO, hoy.finISO)) {
          recaudoHoy += Number(m.monto) || 0;
        }
      });
    } catch (e) { w.push('movimientos: ' + e.message); }

    return { ordenesMes, ordenesAbiertas, ordenesRecientes, recaudoHoy, warnings: w };
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // BLOQUE ACUMULADO (10 min) — histórico y saldos, no cambian minuto a minuto
  // ═══════════════════════════════════════════════════════════════════════════
  const acumulado = await conCache(adminId, 'acumulado', TTL_ACUMULADO, async () => {
    const w = [];

    // Saldo total en cajas
    let totalEnCajas = 0;
    try {
      const snap = await db.collection('cajas').where('userId', '==', adminId).select('saldo').get();
      snap.forEach(d => { totalEnCajas += Number(d.data().saldo) || 0; });
    } catch (e) { w.push('cajas: ' + e.message); }

    // Cartera pendiente — necesita el histórico completo: una factura de hace
    // ocho meses sigue contando. Por eso vive en el bloque de 10 minutos y NO
    // se acota por fecha.
    let cxcPendiente = 0;
    let clientesConMora = 0;
    try {
      const snap = await leerConFallback(
        baseOrders.where('estado', 'in', ESTADOS_CXC)
          .select('estado', 'total', 'montoPagado', 'clienteId', 'clienteNombre',
                  'fechaCompletada', 'completadaEn', 'createdAt'),
        baseOrders.select('estado', 'total', 'montoPagado', 'clienteId', 'clienteNombre',
                          'fechaCompletada', 'completadaEn', 'createdAt'),
        'orders.cxc', w
      );
      const clientesMora = new Set();
      snap.forEach(doc => {
        const o = doc.data();
        if (!ESTADOS_CXC.includes(o.estado) || o.estado === 'anulada') return;
        const saldo = (Number(o.total) || 0) - (Number(o.montoPagado) || 0);
        if (saldo > 0) {
          cxcPendiente += saldo;
          const t = aTime(o.fechaCompletada || o.completadaEn || o.createdAt);
          if (t && (Date.now() - t.getTime()) > 30 * 24 * 3600 * 1000) {
            clientesMora.add(o.clienteId || o.clienteNombre);
          }
        }
      });
      clientesConMora = clientesMora.size;
    } catch (e) { w.push('cxc: ' + e.message); }

    // Egresos — no se acota por fecha porque provisionalesPendientes cuenta
    // TODOS los provisionales sin legalizar, sin importar de cuándo sean.
    let egresosMes = 0;
    let provisionalesPendientes = 0;
    try {
      const snap = await db.collection('egresos').where('userId', '==', adminId)
        .select('estado', 'totalPagar', 'monto', 'tipo', 'cuadrado', 'legalizado',
                'anulado', 'pagadoEn', 'createdAt')
        .get();
      snap.forEach(d => {
        const e = d.data();
        const esAnticipo = e.tipo === 'provisional' || e.estado === 'ANTICIPO';
        if (!esAnticipo && e.anulado !== true
            && e.estado === 'PAGADO'
            && dentroDeRango(e.pagadoEn || e.createdAt, mes.inicioISO, mes.finISO)) {
          egresosMes += Number(e.totalPagar || e.monto) || 0;
        }
        if (e.tipo === 'provisional' && e.legalizado !== true && e.cuadrado !== true && e.anulado !== true) {
          provisionalesPendientes++;
        }
      });
    } catch (e) { w.push('egresos: ' + e.message); }

    // Stock crítico
    let stockCritico = 0;
    let productosStockCritico = [];
    try {
      const snap = await db.collection('products').where('adminId', '==', adminId)
        .select('nombre', 'stock', 'stockMinimo').get();
      snap.forEach(d => {
        const p = d.data();
        const min = Number(p.stockMinimo) || 0;
        const stock = Number(p.stock) || 0;
        if (min > 0 && stock <= min) {
          stockCritico++;
          productosStockCritico.push({ id: d.id, nombre: p.nombre, stock, stockMinimo: min });
        }
      });
    } catch (e) { w.push('productos: ' + e.message); }
    productosStockCritico = productosStockCritico.slice(0, 5);

    return {
      totalEnCajas, cxcPendiente, clientesConMora,
      egresosMes, provisionalesPendientes,
      stockCritico, productosStockCritico, warnings: w,
    };
  });

  warnings.push(...operativo.warnings, ...acumulado.warnings);

  // ═══════════════════════════════════════════════════════════════════════════
  // CÁLCULO DE KPIs — reglas idénticas a la versión anterior
  // ═══════════════════════════════════════════════════════════════════════════
  const { ordenesMes, ordenesAbiertas, ordenesRecientes, recaudoHoy } = operativo;

  const ordenesHoy = ordenesMes.filter(o => dentroDeRango(o.createdAt, hoy.inicioISO, hoy.finISO));

  const completadasMes = ordenesMes.filter(o =>
    ['completada', 'cuadre_dinero', 'cxc'].includes(o.estado)
  );

  // ✅ FIX VENTAS-UNIF-001: ventas del mes por CAUSACIÓN — la MISMA definición
  // del ERI. Toda orden elaborada en el mes cuenta como venta, sin importar su
  // estado operativo — excepto anuladas, internas y de producción.
  const ventasCausadasMes = ordenesMes.filter(o =>
    o.estado !== 'anulada' && o.anulada !== true &&
    o.tipoOrden !== 'interna' && o.tipoOrden !== 'produccion'
  );
  const ventasMes = ventasCausadasMes.reduce((s, o) => s + (Number(o.subtotal) || Number(o.total) || 0), 0);

  const domiciliosMes = completadasMes.filter(o => o.lugarAtencion === 'domicilio').length;

  let extintoresMes = 0;
  completadasMes.forEach(o => {
    (o.items || []).forEach(it => {
      const cat = (it.categoria || '').toLowerCase();
      if (cat.includes('recarga') || cat.includes('mantenimiento') || cat.includes('hidrost')) {
        extintoresMes += Number(it.cantidad) || 0;
      }
    });
  });

  const enTaller = ordenesAbiertas.filter(o => o.estado === 'en_taller').length;

  const mensajerosActivos = new Set(
    ordenesAbiertas
      .filter(o => ['en_ruta_recogida', 'en_ruta_entrega', 'despacho'].includes(o.estado) && o.mensajeroId)
      .map(o => o.mensajeroId)
  ).size;

  const {
    totalEnCajas, cxcPendiente, clientesConMora,
    egresosMes, provisionalesPendientes, stockCritico, productosStockCritico,
  } = acumulado;

  const utilidadMes = ventasMes - egresosMes;

  // ── Alertas consolidadas ──────────────────────────────────────────────────
  const alertas = [];
  if (clientesConMora > 0)         alertas.push({ tipo: 'cartera', nivel: 'critico', mensaje: `${clientesConMora} cliente(s) con mora > 30 días`, modulo: 'cxc' });
  if (provisionalesPendientes > 0) alertas.push({ tipo: 'provisional', nivel: 'advertencia', mensaje: `${provisionalesPendientes} egreso(s) provisional(es) sin cuadrar`, modulo: 'egresos' });
  if (stockCritico > 0)            alertas.push({ tipo: 'stock', nivel: 'advertencia', mensaje: `${stockCritico} producto(s) en stock crítico`, modulo: 'productos' });
  if (enTaller > 10)               alertas.push({ tipo: 'taller', nivel: 'info', mensaje: `${enTaller} órdenes en taller (revisar capacidad)`, modulo: 'taller' });

  res.json({
    fechaCO: hoy.fechaCO,
    mesCO: mes.mesCO,
    kpis: {
      ordenesHoy:           ordenesHoy.length,
      recaudoHoy,
      totalEnCajas,
      enTaller,
      mensajerosActivos,
      stockCritico,
      cxcPendiente,
      egresosMes,
      ventasMes,
      domiciliosMes,
      extintoresMes,
      utilidadMes,
      clientesConMora,
      provisionalesPendientes
    },
    alertas,
    productosStockCritico,
    ordenesRecientes,
    calculadoEn: calculadoEnDash(adminId),   // LECTURAS-006
    warnings
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/dashboards/tesoreria
// ─────────────────────────────────────────────────────────────────────────────
// ✅ LECTURAS-006 (2026-12-08) — Tesorería separada en dos partes
//  · CARTERA (lee el histórico de órdenes): cxcPendiente, clientesConDeuda,
//    topDeudores y pagosElectronicosSinValidar. Decisión de Milena: se calcula
//    cada 30 min por empresa (compartido por todos sus usuarios, también al
//    entrar a la pantalla) y el botón "Actualizar cartera" (?refrescarCartera=1)
//    recalcula ya. Mismas reglas de antes: las cifras no cambian.
//  · EN VIVO (barato): cajas, movimientos SOLO del mes, egresos pendientes y
//    provisionales con consulta directa, órdenes por facturar por estado.
// ═════════════════════════════════════════════════════════════════════════════
const TTL_CARTERA_TES_MS = 30 * 60 * 1000;
const cacheCarteraTes = new Map(); // adminId → { data, exp, en }

const carteraTesoreria = async (adminId, forzar) => {
  const c = cacheCarteraTes.get(adminId);
  if (!forzar && c && c.exp > Date.now()) return c;
  let cxcPendiente = 0;
  let clientesConDeuda = 0;
  let topDeudores = [];
  let pagosElectronicosSinValidar = 0;
  const snap = await db.collection('orders').where('adminId', '==', adminId)
    .select('estado', 'total', 'montoPagado', 'clienteNombre', 'formaPago', 'pagoValidado',
            'pagado', 'pagoRechazado', 'pagoVirtualPendienteValidar')
    .get();
  const deudaPorCliente = {};
  snap.forEach(d => {
    const o = d.data();
    const saldo = (Number(o.total) || 0) - (Number(o.montoPagado) || 0);
    if (saldo > 0 && ['completada', 'cuadre_dinero', 'cxc'].includes(o.estado)) {
      cxcPendiente += saldo;
      const k = o.clienteNombre || 'Sin nombre';
      deudaPorCliente[k] = (deudaPorCliente[k] || 0) + saldo;
    }
    if (pagoPendienteValidacion(o)) pagosElectronicosSinValidar++;
  });
  clientesConDeuda = Object.keys(deudaPorCliente).length;
  topDeudores = Object.entries(deudaPorCliente)
    .map(([nombre, saldo]) => ({ nombre, saldo }))
    .sort((a, b) => b.saldo - a.saldo)
    .slice(0, 5);
  const nuevo = {
    data: { cxcPendiente, clientesConDeuda, topDeudores, pagosElectronicosSinValidar },
    exp: Date.now() + TTL_CARTERA_TES_MS,
    en: Date.now()
  };
  cacheCarteraTes.set(adminId, nuevo);
  return nuevo;
};

router.get('/tesoreria', cacheAuto('tesoreria'), async (req, res) => {
  const warnings = [];
  const adminId = req.adminId || req.user.uid || req.user.id;
  const hoy = rangoHoyCO();
  const mes = rangoMesCO();

  // Saldo por caja
  let cajas = [];
  let totalEnCajas = 0;
  try {
    const snap = await db.collection('cajas').where('userId', '==', adminId).get();
    snap.forEach(d => {
      const c = { id: d.id, ...d.data() };
      cajas.push(c);
      totalEnCajas += Number(c.saldo) || 0;
    });
  } catch (e) { warnings.push('cajas: ' + e.message); }

  // Movimientos del mes (ingresos / egresos)
  // ✅ LECTURAS-006: solo los del mes, con el índice tipo+userId+createdAt que
  // ya usa el dashboard principal. Sin índice → lectura completa (como antes).
  let ingresosMes = 0, egresosMesMovs = 0;
  try {
    const tsIni = Timestamp.fromDate(new Date(mes.inicioISO));
    const tsFin = Timestamp.fromDate(new Date(mes.finISO));
    const baseMov = db.collection('movimientos').where('userId', '==', adminId);
    const [snapIng, snapEgr] = await Promise.all(['ingreso', 'egreso'].map(tipo =>
      leerConFallback(
        baseMov.where('tipo', '==', tipo).where('createdAt', '>=', tsIni).where('createdAt', '<=', tsFin)
          .select('tipo', 'monto', 'createdAt'),
        baseMov.where('tipo', '==', tipo).select('tipo', 'monto', 'createdAt'),
        `movimientos.tesoreria.${tipo}`, warnings
      )
    ));
    [...snapIng.docs, ...snapEgr.docs].forEach(d => {
      const m = d.data();
      if (dentroDeRango(m.createdAt, mes.inicioISO, mes.finISO)) {
        if (m.tipo === 'ingreso') ingresosMes += Number(m.monto) || 0;
        if (m.tipo === 'egreso')  egresosMesMovs += Number(m.monto) || 0;
      }
    });
  } catch (e) { warnings.push('movimientos: ' + e.message); }
  const utilidadMes = ingresosMes - egresosMesMovs;

  // Cartera (histórico) — LECTURAS-006: cada 30 min o con el botón
  let cxcPendiente = 0;
  let clientesConDeuda = 0;
  let topDeudores = [];
  let pagosElectronicosSinValidar = 0;
  let carteraCalculadaEn = null;
  try {
    const c = await carteraTesoreria(adminId, req.query.refrescarCartera === '1');
    ({ cxcPendiente, clientesConDeuda, topDeudores, pagosElectronicosSinValidar } = c.data);
    carteraCalculadaEn = new Date(c.en).toISOString();
  } catch (e) { warnings.push('orders: ' + e.message); }

  // Por facturar — LECTURAS-006: consulta por estado (antes salía de leer
  // todas las órdenes). Mismo criterio.
  let pendientesFacturar = 0;
  try {
    const snap = await db.collection('orders').where('adminId', '==', adminId)
      .where('estado', 'in', ['facturado', 'entrega_cobranza']).select('estado').get();
    pendientesFacturar = snap.size;
  } catch (e) { warnings.push('por facturar: ' + e.message); }

  // Egresos pendientes (por pagar) y provisionales sin cuadrar
  // ✅ LECTURAS-006: dos consultas directas en vez de leer todos los egresos.
  let egresosPorPagar = 0;
  let countEgresosPendientes = 0;
  let provisionalesPendientes = 0;
  try {
    const baseEg = db.collection('egresos').where('userId', '==', adminId);
    const [snapPend, snapProv] = await Promise.all([
      baseEg.where('estado', '==', 'PENDIENTE').select('estado', 'totalPagar', 'monto').get(),
      baseEg.where('tipo', '==', 'provisional').where('cuadrado', '==', false).select('tipo').get()
    ]);
    snapPend.forEach(d => {
      const e = d.data();
      egresosPorPagar += Number(e.totalPagar || e.monto) || 0;
      countEgresosPendientes++;
    });
    provisionalesPendientes = snapProv.size;
  } catch (e) { warnings.push('egresos: ' + e.message); }

  res.json({
    fechaCO: hoy.fechaCO,
    mesCO: mes.mesCO,
    kpis: {
      totalEnCajas, ingresosMes, egresosMes: egresosMesMovs, utilidadMes,
      cxcPendiente, clientesConDeuda,
      egresosPorPagar, countEgresosPendientes,
      pendientesFacturar, pagosElectronicosSinValidar,
      provisionalesPendientes
    },
    cajas,
    topDeudores,
    carteraCalculadaEn,   // LECTURAS-006
    warnings
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/dashboards/mensajero/:mensajeroId
// ─────────────────────────────────────────────────────────────────────────────
router.get('/mensajero/:mensajeroId', cacheAuto('mensajero'), async (req, res) => {
  const warnings = [];
  const { mensajeroId } = req.params;
  // ✅ FIX TENANT-ADMINID-001 (2026-07-01): la query filtraba SOLO por
  // mensajeroId (UID). Aunque los UID son únicos, el invariante multi-tenant
  // exige adminId en toda query — así un usuario de un tenant jamás puede
  // consultar órdenes de otro pasando un mensajeroId ajeno en la URL.
  const adminId = req.adminId || req.user.uid || req.user.id;
  const hoy = rangoHoyCO();
  const mes = rangoMesCO();

  let ordenes = [];
  try {
    // ✅ FIX PERF-DASH-002: sin .select() se traían documentos completos
    // (historialEstados, fotos) cada 15 segundos por cada mensajero activo.
    // ✅ LECTURAS-004: ruta (estados abiertos) + lo que cambió este mes,
    // en vez de todo el histórico del mensajero.
    ordenes = await ordenesAcotadas(
      db.collection('orders').where('adminId', '==', adminId).where('mensajeroId', '==', mensajeroId),
      {
        estados: ['programada', 'en_ruta_recogida', 'despacho', 'en_ruta_entrega', 'entrega_cobranza'],
        desdeISO: mes.inicioISO,
        campos: ['estado', 'fechaCompletada', 'completadaEn', 'updatedAt',
                 'total', 'subtotal', 'ivaValor', 'montoPagado', 'fotoEntrega', 'numeroOrden',
                 'clienteNombre', 'lugarAtencion', 'sucursalDireccion',
                 'clienteDireccion', 'direccionTarea', 'notasOrden', 'items'],
        etiqueta: 'mensajero',
      });
  } catch (e) { warnings.push('orders: ' + e.message); }

  // Ruta de hoy (asignadas y no cerradas)
  const rutaHoy = ordenes.filter(o =>
    ['programada', 'en_ruta_recogida', 'despacho', 'en_ruta_entrega', 'entrega_cobranza'].includes(o.estado)
  );

  // Ola 3 Bloque 2: helper para "fecha efectiva de cierre" de una orden.
  // Para órdenes nuevas usa fechaCompletada (que ahora sí se escribe). Para
  // órdenes viejas en estado 'completada' usa updatedAt como fallback.
  const fechaCierre = (o) => {
    if (o.fechaCompletada) return o.fechaCompletada;
    if (o.completadaEn) return o.completadaEn;
    // Fallback para órdenes viejas que se cerraron sin escribir el campo
    if (o.estado === 'completada' || o.estado === 'cuadre_dinero') {
      return o.updatedAt;
    }
    return null;
  };

  // Entregadas hoy
  const entregadasHoy = ordenes.filter(o => {
    const f = fechaCierre(o);
    return f && dentroDeRango(f, hoy.inicioISO, hoy.finISO);
  });

  // Histórico del mes
  const entregadasMes = ordenes.filter(o => {
    const f = fechaCierre(o);
    return f && dentroDeRango(f, mes.inicioISO, mes.finISO);
  });

  // Cobro pendiente del día (órdenes con saldo y asignadas)
  let cobroPendienteHoy = 0;
  rutaHoy.forEach(o => {
    const saldo = (Number(o.total) || 0) - (Number(o.montoPagado) || 0);
    if (saldo > 0) cobroPendienteHoy += saldo;
  });

  // Fotos pendientes (entregadas pero sin foto de evidencia)
  let fotosPendientes = 0;
  entregadasHoy.forEach(o => {
    if (!o.fotoEntrega) fotosPendientes++;
  });

  // Cuadres recientes (últimos 7 días)
  let cuadresRecientes = [];
  try {
    const cuadresSnap = await db.collection('cuadres_caja')
      .where('mensajeroId', '==', mensajeroId)
      .get();
    cuadresRecientes = cuadresSnap.docs.map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => (aTime(b.fecha)?.getTime() || 0) - (aTime(a.fecha)?.getTime() || 0))
      .slice(0, 5);
  } catch (e) { warnings.push('cuadres: ' + e.message); }

  res.json({
    fechaCO: hoy.fechaCO,
    kpis: {
      ordenesRutaHoy: rutaHoy.length,
      entregadasHoy: entregadasHoy.length,
      entregadasMes: entregadasMes.length,
      cobroPendienteHoy,
      fotosPendientes
    },
    rutaHoy: rutaHoy.map(o => ({
      id: o.id, numeroOrden: o.numeroOrden, clienteNombre: o.clienteNombre,
      estado: o.estado, lugarAtencion: o.lugarAtencion, total: o.total,
      // ✅ LOGISTICA-IVA-001: el mensajero debe ver el desglose IGUAL que la
      // orden (Subtotal + IVA + Total), no un subtotal suelto — así cobra el
      // valor correcto. No se calcula nada: se traen los campos que la orden
      // ya tiene. Si ivaValor es 0, el móvil muestra solo el total.
      subtotal: o.subtotal || null,
      ivaValor: o.ivaValor || 0,
      direccion: o.direccionTarea || o.sucursalDireccion || o.clienteDireccion /* ✅ INTERNA-DIR-001 */,
      // ✅ FIX ORDEN-NOTAS-002: las notas se perdían aquí — el mapper
      // recortaba los campos y las observaciones nunca llegaban al mensajero
      notasOrden: o.notasOrden || '',
      itemsNotas: (o.items || []).filter(it => it.notas).map(it => ({
        cantidad: it.cantidad || 1, nombre: it.nombre || '', notas: it.notas
      }))
    })),
    cuadresRecientes,
    warnings
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/dashboards/taller
// ─────────────────────────────────────────────────────────────────────────────
router.get('/taller', cacheAuto('taller'), async (req, res) => {
  const warnings = [];
  const adminId = req.adminId || req.user.uid || req.user.id;
  const hoy = rangoHoyCO();

  let ordenes = [];
  try {
    // ✅ FIX PERF-DASH-002: este endpoint traía TODOS los campos de TODAS las
    // órdenes del tenant (historialEstados, fotos, etc.) cada 20 segundos.
    // .select() reduce el payload a solo los campos que usan los KPIs.
    // ✅ LECTURAS-004: cola del taller (en_taller) + lo que cambió desde hoy
    // a las 00:00 (completadas hoy), en vez de todo el histórico.
    ordenes = await ordenesAcotadas(
      db.collection('orders').where('adminId', '==', adminId),
      {
        estados: ['en_taller'],
        desdeISO: hoy.inicioISO,
        campos: ['estado', 'fechaCompletada', 'completadaEn', 'updatedAt',
                 'createdAt', 'fechaEnTaller', 'items', 'numeroOrden', 'clienteNombre'],
        etiqueta: 'taller',
      });
  } catch (e) { warnings.push('orders: ' + e.message); }

  const enTaller = ordenes.filter(o => o.estado === 'en_taller');
  const completadasHoy = ordenes.filter(o => {
    // Ola 3 Bloque 2: fallback a updatedAt para órdenes viejas sin fechaCompletada
    const fechaC = o.fechaCompletada || o.completadaEn
      || ((o.estado === 'completada' || o.estado === 'cuadre_dinero') ? o.updatedAt : null);
    return fechaC && o.estado !== 'anulada' && dentroDeRango(fechaC, hoy.inicioISO, hoy.finISO);
  });

  // Equipos atendidos hoy (suma de cantidades de items de taller en completadas)
  let equiposHoy = 0;
  completadasHoy.forEach(o => {
    (o.items || []).forEach(it => {
      const cat = (it.categoria || '').toLowerCase();
      if (cat.includes('recarga') || cat.includes('mantenimiento') || cat.includes('hidrost')) {
        equiposHoy += Number(it.cantidad) || 0;
      }
    });
  });

  // Órdenes >48h en taller (críticas)
  const ahora = Date.now();
  const ordenesCriticas = enTaller.filter(o => {
    const t = aTime(o.fechaEnTaller || o.createdAt);
    if (!t) return false;
    return (ahora - t.getTime()) > 48 * 3600 * 1000;
  });

  // Insumos en stock crítico (workshop_insumos)
  let insumosCriticos = [];
  try {
    const snap = await db.collection('workshop_insumos').where('adminId', '==', adminId).get();
    snap.forEach(d => {
      const i = { id: d.id, ...d.data() };
      const stock = Number(i.stock) || 0;
      const min = Number(i.stockMinimo) || 0;
      if (min > 0 && stock <= min) insumosCriticos.push(i);
    });
  } catch (e) { warnings.push('insumos: ' + e.message); }

  // Configuración de meta diaria
  // Ola 3 Bloque 2: el módulo workshop guarda en `taller_config` (no `workshop_config`).
  // Por eso siempre decía "no configurada" en el dashboard del taller.
  let metaDiaria = 0;
  try {
    const cfg = await db.collection('taller_config').doc(adminId).get();
    if (cfg.exists) metaDiaria = Number(cfg.data().metaDiaria) || 0;
  } catch {}

  res.json({
    fechaCO: hoy.fechaCO,
    kpis: {
      enTaller: enTaller.length,
      completadasHoy: completadasHoy.length,
      equiposHoy,
      ordenesCriticas: ordenesCriticas.length,
      insumosCriticos: insumosCriticos.length,
      metaDiaria
    },
    colaTaller: enTaller.slice(0, 20).map(o => ({
      id: o.id, numeroOrden: o.numeroOrden, clienteNombre: o.clienteNombre,
      fechaEnTaller: o.fechaEnTaller, items: (o.items || []).length
    })),
    ordenesCriticas: ordenesCriticas.map(o => ({
      id: o.id, numeroOrden: o.numeroOrden, clienteNombre: o.clienteNombre,
      fechaEnTaller: o.fechaEnTaller
    })),
    insumosCriticos: insumosCriticos.slice(0, 10),
    warnings
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/dashboards/comercial/:comercialId
// ─────────────────────────────────────────────────────────────────────────────
router.get('/comercial/:comercialId', cacheAuto('comercial'), async (req, res) => {
  const warnings = [];
  const { comercialId } = req.params;
  const adminId = req.adminId || req.user.uid || req.user.id;
  const mes = rangoMesCO();

  // ✅ LECTURAS-006: solo las órdenes/cotizaciones de ESTE comercial (creadas
  // por él o asignadas a él), con dos consultas de igualdad unidas por id.
  // Antes se leían las de toda la empresa y se filtraba en memoria. Mismo
  // conjunto exacto. Si Firestore rechaza la consulta, camino anterior.
  const delComercial = async (coleccion, campos) => {
    const base = db.collection(coleccion).where('adminId', '==', adminId);
    try {
      const [a, b] = await Promise.all([
        base.where('creadoPorId', '==', comercialId).select(...campos).get(),
        base.where('comercialId', '==', comercialId).select(...campos).get()
      ]);
      const porId = new Map();
      [...a.docs, ...b.docs].forEach(d => porId.set(d.id, { id: d.id, ...d.data() }));
      return [...porId.values()];
    } catch (e) {
      console.warn(`[LECTURAS-006] comercial ${coleccion}: camino anterior —`, String(e.message).slice(0, 200));
      const snap = await base.select(...campos).get();
      return snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .filter(o => o.creadoPorId === comercialId || o.comercialId === comercialId);
    }
  };

  let ordenes = [];
  try {
    ordenes = await delComercial('orders', ['estado', 'creadoPorId', 'comercialId', 'total', 'subtotal',
      'montoPagado', 'createdAt', 'fechaCompletada', 'completadaEn']);
  } catch (e) { warnings.push('orders: ' + e.message); }

  // Vendido mes (completadas)
  const completadasMes = ordenes.filter(o =>
    ['completada', 'cuadre_dinero', 'cxc'].includes(o.estado) &&
    dentroDeRango(o.fechaCompletada || o.completadaEn || o.createdAt, mes.inicioISO, mes.finISO)
  );
  const vendidoMes = completadasMes.reduce((s, o) => s + (Number(o.subtotal) || Number(o.total) || 0), 0);

  // Cotizaciones del mes — FILTRADO POR adminId (seguridad multi-tenant)
  let cotizacionesMes = [];
  let cotizadoMes = 0;
  let cotizacionesAprobadas = 0;
  try {
    const cotis = await delComercial('cotizaciones', ['creadoPorId', 'comercialId', 'createdAt', 'estado', 'totales']);   // LECTURAS-006
    cotizacionesMes = cotis
      .filter(c => (c.creadoPorId === comercialId || c.comercialId === comercialId) &&
        dentroDeRango(c.createdAt, mes.inicioISO, mes.finISO));
    cotizadoMes = cotizacionesMes.reduce((s, c) => s + (Number(c.totales?.total) || 0), 0);
    cotizacionesAprobadas = cotizacionesMes.filter(c => c.estado === 'aprobada' || c.estado === 'convertida').length;
  } catch (e) { warnings.push('cotizaciones: ' + e.message); }

  // CxC propio (clientes que él vendió y tienen saldo)
  let cxcPropio = 0;
  ordenes.forEach(o => {
    const saldo = (Number(o.total) || 0) - (Number(o.montoPagado) || 0);
    if (saldo > 0 && ['completada', 'cuadre_dinero', 'cxc'].includes(o.estado)) {
      cxcPropio += saldo;
    }
  });

  // Tasa de conversión
  const tasaConversion = cotizacionesMes.length > 0
    ? (cotizacionesAprobadas / cotizacionesMes.length * 100).toFixed(1)
    : 0;

  res.json({
    mesCO: mes.mesCO,
    kpis: {
      vendidoMes,
      cotizadoMes,
      ordenesCreadas: ordenes.filter(o => dentroDeRango(o.createdAt, mes.inicioISO, mes.finISO)).length,
      cotizacionesCreadas: cotizacionesMes.length,
      cotizacionesAprobadas,
      tasaConversion: Number(tasaConversion),
      cxcPropio
    },
    warnings
  });
});


// ═════════════════════════════════════════════════════════════════════════════
// ✅ OPER-GERENCIAL-001 — GET /api/dashboards/operacion?mes=YYYY-MM
// ─────────────────────────────────────────────────────────────────────────────
// Resumen gerencial de la operación del mes:
//   · por día: órdenes creadas, completadas, anuladas, clientes atendidos
//   · embudo del estado actual (sin ejecutar, recogida, taller, por entregar,
//     en ruta, cobro, cartera, completadas, anuladas)
//   · tiempo por proceso (mediana / promedio / máximo) medido sobre
//     historialEstados de cada orden
//   · ciclo total creación → completada
//   · órdenes más demoradas en su estado actual
//   · comparación con el mes anterior
//
// Reglas DASHBOARD-001 que se respetan: consulta acotada por createdAt con
// Timestamp (índice orders adminId+createdAt ya existe), select de campos,
// caché por tenant+mes (5 min; el mes cerrado, 1 h), fallback si falta índice.
// Solo lectura. No toca el caché de /admin.
// ═════════════════════════════════════════════════════════════════════════════
const TTL_OPERACION_ABIERTO = 30 * 60 * 1000;   // LECTURAS-006: antes 5 min; el botón Actualizar del dashboard fuerza el cálculo
const TTL_OPERACION_CERRADO = 60 * 60 * 1000;
const cacheOperacion = new Map(); // `${adminId}_${mes}` → { data, exp }

const PROCESOS = [
  { id: 'sin_ejecutar', label: 'Sin ejecutar',    estados: ['programada'] },
  { id: 'recogida',     label: 'En recogida',     estados: ['en_ruta_recogida'] },
  { id: 'taller',       label: 'En taller',       estados: ['en_taller', 'taller_proceso', 'reparacion_proceso', 'interna_proceso'] },
  { id: 'por_entregar', label: 'Por entregar',    estados: ['listo_entregar', 'facturado', 'despacho'] },
  { id: 'en_ruta',      label: 'En ruta entrega', estados: ['en_ruta_entrega'] },
  { id: 'cobro',        label: 'Cobro / cuadre',  estados: ['entrega_cobranza', 'cuadre_dinero'] },
  { id: 'cartera',      label: 'En cartera',      estados: ['cxc'] },
  { id: 'completada',   label: 'Completadas',     estados: ['completada'] },
  { id: 'anulada',      label: 'Anuladas',        estados: ['anulada'] }
];
const procesoDe = (estado) => (PROCESOS.find(p => p.estados.includes(estado)) || { id: 'otro', label: 'Otro' }).id;
const PROCESOS_ABIERTOS = ['sin_ejecutar', 'recogida', 'taller', 'por_entregar', 'en_ruta', 'cobro'];

const rangoMesParam = (mesParam) => {
  const hoy = rangoMesCO();
  const m = /^\d{4}-\d{2}$/.test(String(mesParam || '')) ? mesParam : hoy.mesCO;
  const [year, month] = m.split('-');
  const ultimoDia = new Date(Number(year), Number(month), 0).getDate();
  return {
    mesCO: m,
    primerDia: `${year}-${month}-01`,
    ultimaFecha: `${year}-${month}-${String(ultimoDia).padStart(2, '0')}`,
    inicioISO: new Date(`${year}-${month}-01T00:00:00-05:00`).toISOString(),
    finISO: new Date(`${year}-${month}-${String(ultimoDia).padStart(2, '0')}T23:59:59.999-05:00`).toISOString(),
    dias: ultimoDia,
    esActual: m === hoy.mesCO
  };
};
const mesAnteriorDe = (mesCO) => {
  const [y, m] = mesCO.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const fechaCO = (v) => {
  const t = aTime(v);
  if (!t) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota', year: 'numeric', month: '2-digit', day: '2-digit' }).format(t);
};
const mediana = (arr) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};
const promedio = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;
const redondear = (n) => Math.round(n * 10) / 10;

// Línea de tiempo de una orden: [{ estado, inicioMs, finMs }]
const segmentosDe = (o, ahoraMs) => {
  const creado = aTime(o.createdAt)?.getTime() || null;
  const hist = (Array.isArray(o.historialEstados) ? o.historialEstados : [])
    .map(h => ({ estado: h.estado, ms: aTime(h.fecha)?.getTime() || null }))
    .filter(h => h.estado && h.ms)
    .sort((a, b) => a.ms - b.ms);
  const puntos = [];
  if (creado && (!hist.length || hist[0].ms - creado > 60 * 1000)) puntos.push({ estado: hist.length ? hist[0].estado : o.estado, ms: creado });
  for (const h of hist) {
    const ultimo = puntos[puntos.length - 1];
    if (ultimo && ultimo.estado === h.estado) continue; // misma etapa repetida (aprobaciones, notas)
    puntos.push(h);
  }
  const cerrada = ['completada', 'anulada'].includes(o.estado);
  const seg = [];
  for (let i = 0; i < puntos.length; i++) {
    const fin = i + 1 < puntos.length ? puntos[i + 1].ms : (cerrada ? null : ahoraMs);
    if (fin === null) break; // el estado final no dura
    seg.push({ estado: puntos[i].estado, inicioMs: puntos[i].ms, finMs: fin, actual: i + 1 >= puntos.length });
  }
  return { seg, creado, cerrada, puntos };
};

// ✅ OPER-GERENCIAL-003: `liviano` omite historialEstados (el campo más pesado).
// El mes anterior solo se usa para los deltas de órdenes/clientes/completadas,
// así que no necesita el historial: la lectura baja casi a la mitad.
const leerOrdenesMes = async (adminId, rango, warnings, liviano = false) => {
  const base = db.collection('orders').where('adminId', '==', adminId);
  const campos = liviano
    ? ['estado', 'createdAt', 'clienteId', 'clienteNombre', 'tipoOrden']
    : ['estado', 'createdAt', 'numeroOrden', 'clienteId', 'clienteNombre', 'tipoOrden', 'lugarAtencion', 'total', 'historialEstados', 'trabajadorAsignadoNombre', 'mensajeroNombre'];
  const snap = await leerConFallback(
    base.where('createdAt', '>=', Timestamp.fromDate(new Date(rango.inicioISO)))
        .where('createdAt', '<=', Timestamp.fromDate(new Date(rango.finISO)))
        .select(...campos),
    base.select(...campos),
    `orders.operacion.${rango.mesCO}`, warnings
  );
  return snap.docs.map(d => ({ id: d.id, ...d.data() }))
    .filter(o => dentroDeRango(o.createdAt, rango.inicioISO, rango.finISO))
    .filter(o => !['interna', 'produccion'].includes(String(o.tipoOrden || '').toLowerCase()));
};

const resumirMes = (ordenes, rango, ahoraMs) => {
  const porDia = {};
  for (let d = 1; d <= rango.dias; d++) {
    const f = `${rango.mesCO}-${String(d).padStart(2, '0')}`;
    porDia[f] = { fecha: f, creadas: 0, completadas: 0, anuladas: 0, clientes: new Set() };
  }
  const embudo = Object.fromEntries(PROCESOS.map(p => [p.id, { id: p.id, label: p.label, cantidad: 0, valor: 0 }]));
  const duraciones = {}; // procesoId → horas[]
  const ciclos = [];
  const demoradas = [];
  const clientesMes = new Set();

  for (const o of ordenes) {
    const dia = fechaCO(o.createdAt);
    const cli = o.clienteId || (o.clienteNombre || '').trim().toLowerCase();
    if (cli) clientesMes.add(cli);
    if (dia && porDia[dia]) { porDia[dia].creadas++; if (cli) porDia[dia].clientes.add(cli); }

    const pid = procesoDe(o.estado);
    if (embudo[pid]) { embudo[pid].cantidad++; embudo[pid].valor += Number(o.total) || 0; }

    const { seg, creado, puntos } = segmentosDe(o, ahoraMs);
    for (const s of seg) {
      const p = procesoDe(s.estado);
      if (!PROCESOS_ABIERTOS.includes(p) && p !== 'cartera') continue;
      const horas = (s.finMs - s.inicioMs) / 3600000;
      if (horas < 0 || horas > 24 * 120) continue; // datos corruptos fuera
      (duraciones[p] = duraciones[p] || []).push(horas);
      if (s.actual && PROCESOS_ABIERTOS.includes(p)) {
        demoradas.push({ id: o.id, numeroOrden: o.numeroOrden, clienteNombre: o.clienteNombre, proceso: p, estado: o.estado, horas: redondear(horas), responsable: o.trabajadorAsignadoNombre || o.mensajeroNombre || '' });
      }
    }
    const fin = puntos.find(pt => pt.estado === 'completada');
    if (fin && creado) {
      ciclos.push((fin.ms - creado) / 3600000);
      const fc = fechaCO(fin.ms);
      if (fc && porDia[fc]) porDia[fc].completadas++;
    }
    const an = puntos.find(pt => pt.estado === 'anulada');
    if (an) { const fa = fechaCO(an.ms); if (fa && porDia[fa]) porDia[fa].anuladas++; }
  }

  const tiempos = PROCESOS.filter(p => PROCESOS_ABIERTOS.includes(p.id) || p.id === 'cartera').map(p => {
    const arr = duraciones[p.id] || [];
    return { id: p.id, label: p.label, ordenes: arr.length, medianaHoras: redondear(mediana(arr)), promedioHoras: redondear(promedio(arr)), maxHoras: redondear(Math.max(0, ...arr)) };
  });

  const total = ordenes.length;
  const completadas = embudo.completada.cantidad;
  const anuladas = embudo.anulada.cantidad;
  const enCurso = PROCESOS_ABIERTOS.reduce((n, id) => n + embudo[id].cantidad, 0) + embudo.cartera.cantidad;
  const hoyCO = rangoHoyCO().fechaCO;

  return {
    mes: rango.mesCO,
    totales: {
      ordenes: total,
      clientes: clientesMes.size,
      completadas,
      enCurso,
      anuladas,
      cumplimiento: total - anuladas > 0 ? Math.round(completadas / (total - anuladas) * 100) : 0,
      cicloMedianaHoras: redondear(mediana(ciclos)),
      cicloPromedioHoras: redondear(promedio(ciclos)),
      valorTotal: ordenes.filter(o => o.estado !== 'anulada').reduce((s, o) => s + (Number(o.total) || 0), 0),
      diasConActividad: Object.values(porDia).filter(d => d.creadas > 0).length,
      promedioDiario: redondear(total / Math.max(1, rango.esActual ? Math.max(1, Number(hoyCO.slice(-2))) : rango.dias))
    },
    porDia: Object.values(porDia).map(d => ({ ...d, clientes: d.clientes.size })).filter(d => !rango.esActual || d.fecha <= hoyCO),
    embudo: PROCESOS.map(p => embudo[p.id]),
    tiempos,
    demoradas: demoradas.sort((a, b) => b.horas - a.horas).slice(0, 6)
  };
};

router.get('/operacion', async (req, res) => {
  const warnings = [];
  const adminId = req.adminId || req.user.uid || req.user.id;
  const rango = rangoMesParam(req.query.mes);
  const clave = `${adminId}_${rango.mesCO}`;
  if (req.query.refrescar === '1') cacheOperacion.delete(clave);   // LECTURAS-006
  const cached = cacheOperacion.get(clave);
  if (cached && Date.now() < cached.exp) return res.json(cached.data);

  try {
    const ahoraMs = Date.now();
    const rangoAnt = rangoMesParam(mesAnteriorDe(rango.mesCO));
    const [ordenes, ordenesAnt] = await Promise.all([
      leerOrdenesMes(adminId, rango, warnings),
      leerOrdenesMes(adminId, rangoAnt, warnings, true).catch(() => [])
    ]);
    const actual = resumirMes(ordenes, rango, ahoraMs);
    const anterior = resumirMes(ordenesAnt, rangoAnt, ahoraMs);
    const data = {
      ...actual,
      esMesActual: rango.esActual,
      // cicloMedianaHoras del mes anterior ya no se calcula (lectura liviana): null → sin delta en ese KPI
      anterior: { mes: anterior.mes, ordenes: anterior.totales.ordenes, clientes: anterior.totales.clientes, completadas: anterior.totales.completadas, cicloMedianaHoras: null, cumplimiento: anterior.totales.cumplimiento },
      generadoEn: new Date().toISOString(),
      warnings
    };
    cacheOperacion.set(clave, { data, exp: Date.now() + (rango.esActual ? TTL_OPERACION_ABIERTO : TTL_OPERACION_CERRADO) });
    return res.json(data);
  } catch (e) {
    console.error('[dashboards/operacion]', e);
    return res.status(500).json({ error: e.message });
  }
});

module.exports = router;

// ✅ DASHBOARD-001: permite refrescar el caché desde otros módulos si hiciera falta.
module.exports.invalidarCacheDashboard = invalidarCacheDashboard;
