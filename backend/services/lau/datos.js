// ============================================================
// Control360 — Lau · lectura de datos de un suscriptor
// Ubicación: backend/services/lau/datos.js
// ✅ LAU-001 (Fase 1)
// ------------------------------------------------------------
// Un "contexto" por suscriptor y por corrida. Cada fuente se lee
// UNA sola vez (memo) y la comparten todos los detectores y todos
// los usuarios del suscriptor. Así una corrida cuesta lo mismo con
// 2 usuarios que con 20.
//
// Reglas copiadas, no reinventadas:
//   · ventas por causación  → misma regla que Dashboard y ERI
//     (VENTAS-UNIF-001): anuladas, internas y producción no cuentan.
//   · cartera               → services/carteraService.js (única verdad).
//   · calendario laboral    → services/calendarioColombia.js.
// Todas las consultas filtran por el adminId del suscriptor.
// ============================================================
const { db } = require('../../config/firebase');
const { Timestamp } = require('firebase-admin').firestore;
const { carteraPorCliente } = require('../carteraService');

// ─── Fechas en Colombia ─────────────────────────────────────────────────────
const hoyCO = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);

const rangoDia = (fecha) => ({
  inicioISO: new Date(`${fecha}T00:00:00-05:00`).toISOString(),
  finISO: new Date(`${fecha}T23:59:59.999-05:00`).toISOString(),
});

const rangoMes = (anio, mes) => {
  const ultimo = new Date(anio, mes, 0).getDate();
  const m = String(mes).padStart(2, '0');
  return {
    inicioISO: new Date(`${anio}-${m}-01T00:00:00-05:00`).toISOString(),
    finISO: new Date(`${anio}-${m}-${String(ultimo).padStart(2, '0')}T23:59:59.999-05:00`).toISOString(),
  };
};

const aFecha = (v) => {
  if (!v) return null;
  if (v instanceof Date) return v;
  if (typeof v === 'string' || typeof v === 'number') { const d = new Date(v); return isNaN(d) ? null : d; }
  if (typeof v.toDate === 'function') return v.toDate();
  if (v._seconds) return new Date(v._seconds * 1000);
  if (v.seconds) return new Date(v.seconds * 1000);
  return null;
};

const dentro = (v, ini, fin) => {
  const d = aFecha(v);
  if (!d) return false;
  const t = d.getTime();
  return t >= new Date(ini).getTime() && t <= new Date(fin).getTime();
};

// Igual que Dashboard: si falta un índice compuesto, cae a la consulta sin
// filtro y deja el aviso. Una optimización pendiente nunca deja sin resumen.
async function leerConFallback(filtrada, base, etiqueta) {
  try {
    return await filtrada.get();
  } catch (e) {
    const msg = String(e?.message || '');
    if (msg.includes('index') || e?.code === 9) {
      console.warn(`[LAU-001] ${etiqueta}: falta índice compuesto, usando consulta sin filtro → ${msg.slice(0, 300)}`);
      return await base.get();
    }
    throw e;
  }
}

const CAMPOS_ORDEN = ['estado', 'anulada', 'tipoOrden', 'createdAt', 'total', 'subtotal', 'montoPagado',
  'formaPago', 'pagado', 'numeroOrden', 'clienteNombre', 'empresaId', 'requiereFactura', 'numeroFactura'];

// Estados en los que una orden todavía no termina su recorrido.
const ESTADOS_ABIERTOS = ['programada', 'en_ruta_recogida', 'en_taller', 'taller_proceso',
  'listo_entregar', 'despacho', 'en_ruta_entrega', 'entrega_cobranza'];

const esVentaCausada = (o) =>
  o.estado !== 'anulada' && o.anulada !== true &&
  o.tipoOrden !== 'interna' && o.tipoOrden !== 'produccion';

// ============================================================
// crearContexto(adminId, { fecha }) → objeto con lectores memo
// ============================================================
function crearContexto(adminId, opciones = {}) {
  const fecha = opciones.fecha || hoyCO();
  const [anio, mes] = fecha.split('-').map(Number);
  const memo = new Map();
  const una = (clave, fn) => {
    if (!memo.has(clave)) memo.set(clave, fn().catch(e => {
      console.error(`[LAU-001] lectura ${clave} falló para ${adminId}:`, e.message);
      return null; // null = no se pudo leer; el detector lo omite
    }));
    return memo.get(clave);
  };
  const baseOrders = db.collection('orders').where('adminId', '==', adminId);

  const ordenesDeRango = (clave, ini, fin) => una(clave, async () => {
    const snap = await leerConFallback(
      baseOrders.where('createdAt', '>=', Timestamp.fromDate(new Date(ini)))
        .where('createdAt', '<=', Timestamp.fromDate(new Date(fin)))
        .select(...CAMPOS_ORDEN),
      baseOrders.select(...CAMPOS_ORDEN),
      clave
    );
    return snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(o => dentro(o.createdAt, ini, fin));
  });

  const ctx = {
    adminId,
    fecha,
    anio,
    mes,
    esLunes: new Date(`${fecha}T12:00:00-05:00`).getUTCDay() === 1,

    usuarios: () => una('usuarios', async () => {
      const [adminDoc, subs] = await Promise.all([
        db.collection('users').doc(adminId).get(),
        db.collection('users').where('creadoPor', '==', adminId).get(),
      ]);
      const lista = [];
      if (adminDoc.exists) lista.push({ id: adminDoc.id, ...adminDoc.data(), role: 'admin' });
      subs.docs.forEach(d => { if (d.id !== adminId) lista.push({ id: d.id, ...d.data() }); });
      return lista
        .filter(u => u.activo !== false)
        .map(u => ({
          id: u.id,
          nombre: u.nombre || u.email || '',
          role: u.role,
          metaLlamadasDiarias: Number(u.metaLlamadasDiarias) || 0,
        }));
    }),

    ordenesMes: () => {
      const r = rangoMes(anio, mes);
      return ordenesDeRango('ordenesMes', r.inicioISO, r.finISO);
    },

    // Mismo mes del año anterior, hasta el mismo día: comparación justa.
    ordenesMesAnioAnterior: () => {
      const r = rangoMes(anio - 1, mes);
      const dia = String(Math.min(Number(fecha.slice(8, 10)), new Date(anio - 1, mes, 0).getDate())).padStart(2, '0');
      const fin = new Date(`${anio - 1}-${String(mes).padStart(2, '0')}-${dia}T23:59:59.999-05:00`).toISOString();
      return ordenesDeRango('ordenesMesAnterior', r.inicioISO, fin);
    },

    ordenesAbiertas: () => una('ordenesAbiertas', async () => {
      const campos = ['estado', 'createdAt', 'updatedAt', 'creadoPor', 'mensajeroId', 'mensajeroNombre',
        'fechaProgramada', 'numeroOrden', 'clienteNombre', 'fechaEnTaller', 'historialEstados', 'tipoOrden'];
      const snap = await leerConFallback(
        baseOrders.where('estado', 'in', ESTADOS_ABIERTOS).select(...campos),
        baseOrders.select(...campos),
        'ordenesAbiertas'
      );
      return snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(o => ESTADOS_ABIERTOS.includes(o.estado));
    }),

    ordenesPorFacturar: () => una('ordenesPorFacturar', async () => {
      const snap = await baseOrders.where('requiereFactura', '==', true)
        .select('estado', 'anulada', 'numeroFactura', 'createdAt', 'numeroOrden', 'clienteNombre', 'total', 'tipoOrden')
        .get();
      return snap.docs.map(d => ({ id: d.id, ...d.data() }))
        .filter(o => o.estado !== 'anulada' && o.anulada !== true && !String(o.numeroFactura || '').trim());
    }),

    // Órdenes (de esta lista) a las que el taller ya les dio "Recibir equipos".
    // Los ids vienen de ordenesAbiertas() del mismo suscriptor; el filtro por
    // adminId se mantiene igual como segunda barrera.
    recepcionesDe: (ordenIds) => una('recepciones', async () => {
      const recibidas = new Set();
      for (let i = 0; i < ordenIds.length; i += 30) {
        const lote = ordenIds.slice(i, i + 30);
        const base = db.collection('taller_recepciones').where('ordenId', 'in', lote);
        const snap = await leerConFallback(
          base.where('adminId', '==', adminId).select('ordenId', 'adminId'),
          base.select('ordenId', 'adminId'),
          'recepciones'
        );
        snap.docs.forEach(d => {
          const r = d.data();
          if (r.adminId === adminId) recibidas.add(r.ordenId);
        });
      }
      return recibidas;
    }),

    cartera: () => una('cartera', () => carteraPorCliente(adminId)),

    gestionesCobranza: () => una('gestiones', async () => {
      const snap = await db.collection('gestiones_cobranza').where('realizadoPorId', '==', adminId)
        .select('clienteId', 'createdAt').get();
      const ultima = {}; // clienteId → Date de la gestión más reciente
      snap.docs.forEach(d => {
        const g = d.data();
        const f = aFecha(g.createdAt);
        if (!g.clienteId || !f) return;
        if (!ultima[g.clienteId] || f > ultima[g.clienteId]) ultima[g.clienteId] = f;
      });
      return ultima;
    }),

    cajas: () => una('cajas', async () => {
      const snap = await db.collection('cajas').where('userId', '==', adminId)
        .select('nombre', 'saldo', 'activa', 'tipo').get();
      return snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(c => c.activa !== false);
    }),

    egresos: () => una('egresos', async () => {
      const snap = await db.collection('egresos').where('userId', '==', adminId)
        .select('estado', 'totalPagar', 'monto', 'tipo', 'categoria', 'legalizado', 'cuadrado',
          'anulado', 'fechaCausacion', 'fecha', 'pagadoEn', 'createdAt', 'concepto', 'mensajeroNombre')
        .get();
      return snap.docs.map(d => ({ id: d.id, ...d.data() })).filter(e => e.anulado !== true);
    }),

    llamadasHoy: () => una('llamadasHoy', async () => {
      const snap = await db.collection('comercial_llamadas')
        .where('adminId', '==', adminId).where('fecha', '==', fecha)
        .select('vendedoraId').get();
      const porVendedora = {};
      snap.docs.forEach(d => {
        const v = d.data().vendedoraId;
        if (v) porVendedora[v] = (porVendedora[v] || 0) + 1;
      });
      return porVendedora;
    }),

    provisiones: () => una('provisiones', async () => {
      const snap = await db.collection('provisiones_prestaciones').where('userId', '==', adminId).get();
      return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    }),
  };
  return ctx;
}

module.exports = {
  crearContexto,
  hoyCO,
  rangoDia,
  aFecha,
  dentro,
  esVentaCausada,
  ESTADOS_ABIERTOS,
};
