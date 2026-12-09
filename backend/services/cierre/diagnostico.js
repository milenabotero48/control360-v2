// ============================================================
// Control360 — Cierre de período · Fase A: diagnóstico de regularización
// Ubicación: backend/services/cierre/diagnostico.js
// ✅ CIERRE-ANUAL-001 (2026-12-08)
// ============================================================
// QUÉ RESUELVE
// ------------------------------------------------------------
// Antes de cerrar el año cada empresa necesita SABER qué le falta digitar
// o corregir para que su ERI cuadre y para que los informes de la exógena
// (CxC, CxP, cajas/bancos, inventario) salgan completos. Este servicio
// revisa el año y devuelve:
//   · meses[]   → ventas, egresos y nómina mes a mes, con alertas de huecos
//   · alertas[] → pendientes concretos, cada uno con cantidad, monto,
//                 desglose por empresa y una muestra para ir a corregir
//   · checklist → verificaciones manuales (conciliación, arqueo, conteo)
//
// Es SOLO LECTURA. Se calcula a pedido (botón) y se cachea 10 min por
// empresa para no releer el histórico en cada visita.
//
// Reglas reutilizadas, no reinventadas:
//   · pago pendiente de validar → services/validacionPagos.js
//   · ítem que genera vencimiento → services/vencimientosService.js
//   · ventas por causación (fecha de elaboración) → misma regla del ERI
//   · egresos por fecha de causación → misma regla del ERI
// ============================================================

const { db, admin } = require('../../config/firebase');
const { pagoPendienteValidacion } = require('../validacionPagos');
const { esItemConVencimiento } = require('../vencimientosService');
const { carteraPorCliente } = require('../carteraService');   // CIERRE-ANUAL-002: misma regla de CxC y Anny

const { Timestamp } = admin.firestore;
const TTL_MS = 10 * 60 * 1000;
const MUESTRA_MAX = 100;
const cache = new Map(); // `${adminId}|${anio}` → { data, exp }

// Estados que ya no requieren gestión operativa.
const ESTADOS_CERRADOS = ['completada', 'anulada', 'cxc'];
// Estados abiertos del flujo (construirFlujo en routes/orders.js + taller).
// Se consultan con 'in' (igualdad): no exige índice compuesto.
const ESTADOS_ABIERTOS = ['programada', 'en_ruta_recogida', 'en_taller', 'taller_proceso', 'reparacion_proceso',
  'interna_proceso', 'listo_entregar', 'facturado', 'despacho', 'en_ruta_entrega', 'entrega_cobranza', 'cuadre_dinero'];
const DIAS_ATASCADA = 15;

// ─── utilidades ──────────────────────────────────────────────────────────────
const aMs = (v) => {
  if (!v) return null;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (v._seconds) return v._seconds * 1000;
  if (v.seconds) return v.seconds * 1000;
  const t = Date.parse(typeof v === 'string' && v.length === 10 ? `${v}T12:00:00-05:00` : v);
  return isNaN(t) ? null : t;
};
// 'YYYY-MM' en hora Colombia
const mesCO = (ms) => ms == null ? null
  : new Date(ms - 5 * 3600 * 1000).toISOString().slice(0, 7);
const fechaCO = (ms) => ms == null ? null
  : new Date(ms - 5 * 3600 * 1000).toISOString().slice(0, 10);
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
const num = (v) => Number(v) || 0;
const esAnulada = (o) => o.anulada === true || String(o.estado || '').toLowerCase() === 'anulada';
const esNoComercial = (o) => ['interna', 'produccion'].includes(String(o.tipoOrden || '').toLowerCase());
const fechaOrden = (o) => aMs(o.fechaCreacion) ?? aMs(o.createdAt);          // causación (ERI)
const fechaEgreso = (e) => aMs(e.fechaCausacion) ?? aMs(e.fecha) ?? aMs(e.createdAt); // causación (ERI)

const nuevaAlerta = (id, nivel, titulo, detalle, modulo, accion) => ({
  id, nivel, titulo, detalle, modulo, accion,
  cantidad: 0, monto: 0, porEmpresa: {}, muestra: []
});
const sumar = (alerta, empresaId, monto, fila) => {
  alerta.cantidad += 1;
  alerta.monto += monto || 0;
  const k = empresaId || '_sin_empresa';
  alerta.porEmpresa[k] = alerta.porEmpresa[k] || { cantidad: 0, monto: 0 };
  alerta.porEmpresa[k].cantidad += 1;
  alerta.porEmpresa[k].monto += monto || 0;
  if (fila && alerta.muestra.length < MUESTRA_MAX) alerta.muestra.push({ ...fila, empresaId: empresaId || null });
};

// ─── lecturas ────────────────────────────────────────────────────────────────
// Órdenes del año: rango por Timestamp y por texto (Firestore filtra por tipo
// y no avisa) + órdenes abiertas y pagos marcados de CUALQUIER año (una orden
// de 2025 atascada también hay que cerrarla). Índice: orders adminId+createdAt.
const CAMPOS_ORDEN = ['estado', 'anulada', 'tipoOrden', 'createdAt', 'fechaCreacion', 'numeroOrden',
  'clienteNombre', 'clienteId', 'total', 'subtotal', 'empresaId', 'requiereFactura', 'numeroFactura',
  'items', 'formaPago', 'pagado', 'pagoValidado', 'pagoRechazado', 'pagoVirtualPendienteValidar',
  'updatedAt', 'montoPagado'];

async function leerOrdenes(adminId, anio) {
  const base = db.collection('orders').where('adminId', '==', adminId);
  const ini = new Date(`${anio}-01-01T00:00:00-05:00`);
  const fin = new Date(`${anio}-12-31T23:59:59.999-05:00`);
  const porId = new Map();
  const agregar = (snap) => snap.docs.forEach(d => porId.set(d.id, { id: d.id, ...d.data() }));
  const sel = (q) => q.select(...CAMPOS_ORDEN);
  try {
    const consultas = await Promise.all([
      sel(base.where('createdAt', '>=', Timestamp.fromDate(ini)).where('createdAt', '<=', Timestamp.fromDate(fin))).get(),
      sel(base.where('createdAt', '>=', `${anio}-01-01`).where('createdAt', '<=', `${anio}-12-31`)).get(),
      sel(base.where('estado', 'in', ESTADOS_ABIERTOS)).get(),
      sel(base.where('pagoVirtualPendienteValidar', '==', true)).get(),
    ]);
    consultas.forEach(agregar);
  } catch (e) {
    if (!(e.code === 9 || /index/i.test(e.message || ''))) throw e;
    console.warn('[CIERRE-ANUAL] falta índice de orders — lectura completa:', String(e.message).slice(0, 200));
    agregar(await sel(base).get());
  }
  return [...porId.values()];
}

async function leerVencimientosDeOrdenes(adminId, ordenIds) {
  const conVenc = new Set();
  for (let i = 0; i < ordenIds.length; i += 30) {
    const lote = ordenIds.slice(i, i + 30);
    const snap = await db.collection('vencimientos')
      .where('adminId', '==', adminId).where('ordenId', 'in', lote).select('ordenId').get();
    snap.forEach(d => conVenc.add(d.data().ordenId));
  }
  return conVenc;
}

// ─── cálculo ─────────────────────────────────────────────────────────────────
async function calcular(adminId, anio) {
  const hoyMs = Date.now();
  const mesHoy = mesCO(hoyMs);
  const ultimoMes = anio < Number(mesHoy.slice(0, 4)) ? 12 : Number(mesHoy.slice(5, 7));

  const [snapEmp, ordenes, snapEgr, snapCajas, snapProd, snapProv, snapCierre] = await Promise.all([
    db.collection('companies').where('user_id', '==', adminId).get(),
    leerOrdenes(adminId, anio),
    db.collection('egresos').where('userId', '==', adminId)
      .select('estado', 'tipo', 'categoria', 'monto', 'totalPagar', 'fecha', 'fechaCausacion', 'createdAt',
        'anulado', 'legalizado', 'cuadrado', 'proveedor', 'concepto', 'empresaId', 'numero').get(),
    db.collection('cajas').where('userId', '==', adminId).get(),
    db.collection('products').where('creadoPor', '==', adminId).select('nombre', 'stock', 'precioCosto', 'tipo', 'activo').get(),
    db.collection('proveedores').where('adminId', '==', adminId).select('nombre', 'nit').get(),
    db.collection('cierres_periodo').doc(`${adminId}_${anio}`).get(),
  ]);

  const empresas = snapEmp.docs.map(d => {
    const c = d.data();
    return { id: d.id, nombre: c.name || c.nombre || 'Empresa', nit: c.nit || '', iva: Number(c.iva) || 0 };
  });
  const cierreDoc = snapCierre.exists ? snapCierre.data() : {};

  // Meses del año
  const meses = [];
  for (let m = 1; m <= 12; m++) {
    const k = `${anio}-${String(m).padStart(2, '0')}`;
    meses.push({ mes: k, futuro: m > ultimoMes, ordenes: 0, ventas: 0, egresos: 0, cantEgresos: 0, nomina: 0, porEmpresa: {}, alertas: [] });
  }
  const mesIdx = (k) => (k && k.startsWith(`${anio}-`)) ? Number(k.slice(5, 7)) - 1 : -1;

  // ── Alertas ──
  const A = {
    sinFacturar: nuevaAlerta('ORDENES_SIN_FACTURAR', 'critico', 'Órdenes sin facturar',
      `Órdenes que requieren factura y no tienen número de factura. Facturar antes del cierre para que la CxC y el ERI salgan completos.`,
      'ordenes', 'Revisa y factura cuanto antes'),
    pagosSinValidar: nuevaAlerta('PAGOS_SIN_VALIDAR', 'critico', 'Pagos electrónicos sin validar',
      'Pagos por transferencia/Nequi/datáfono registrados por alguien sin acceso al banco. Confírmalos contra el extracto.',
      'ordenes', 'Valida en lote desde Tesorería'),
    atascadas: nuevaAlerta('ORDENES_ABIERTAS', 'advertencia', `Órdenes abiertas hace más de ${DIAS_ATASCADA} días`,
      'Órdenes que no avanzan en el flujo. Complétalas, pásalas a cartera o anúlalas.',
      'ordenes', 'Actualiza el estado de cada orden'),
    sinVencimiento: nuevaAlerta('ORDENES_SIN_VENCIMIENTO', 'advertencia', 'Órdenes con recarga/mantenimiento sin vencimiento',
      'El cliente no aparecerá en Vencimientos el próximo año. Revisa el cliente y los ítems de la orden.',
      'vencimientos', 'Revisa la orden y el cliente'),
    provisionales: nuevaAlerta('PROVISIONALES_SIN_LEGALIZAR', 'critico', 'Egresos provisionales sin legalizar',
      'Anticipos entregados sin la factura definitiva. No entran al ERI hasta legalizarse.',
      'egresos', 'Legaliza con la factura del proveedor'),
    cxpSinEmpresa: nuevaAlerta('CXP_SIN_EMPRESA', 'critico', 'Cuentas por pagar sin empresa asignada',
      'Egresos pendientes de pago sin empresa: no se pueden reportar en la CxP por NIT.',
      'egresos', 'Edita el egreso y asigna la empresa'),
    cxpSinNit: nuevaAlerta('CXP_PROVEEDOR_SIN_NIT', 'advertencia', 'Cuentas por pagar con proveedor sin NIT',
      'El proveedor no está creado o no tiene NIT en Proveedores.',
      'proveedores', 'Crea o completa el proveedor con su NIT'),
    cajasSinEmpresa: nuevaAlerta('CAJAS_SIN_EMPRESA', 'critico', 'Cajas y cuentas sin empresa titular',
      'Cada caja o cuenta bancaria debe pertenecer a una empresa para el informe de saldos por NIT.',
      'caja', 'Edita la caja y elige la empresa titular'),
    bancosSinCuenta: nuevaAlerta('BANCOS_SIN_NUMERO', 'advertencia', 'Cuentas bancarias sin número de cuenta',
      'El informe de saldos en bancos pide banco y número de cuenta.',
      'caja', 'Completa banco y número de cuenta'),
    // ✅ CIERRE-ANUAL-002 (pedido de Milena): alerta permanente de cartera.
    // Regla única de CxC (services/carteraService.js): saldo por factura.
    cxcRevisar: nuevaAlerta('CXC_POR_CONCILIAR', 'critico', 'Cartera por revisar antes del cierre',
      'Revisa las cuentas por cobrar: registra los abonos recibidos y ajusta los saldos de los clientes antes de terminar el período contable. Este saldo es el que sale en el informe de CxC al 31 de diciembre.',
      'cxc', 'Registra abonos y ajusta saldos'),
    stockNegativo: nuevaAlerta('INVENTARIO_NEGATIVO', 'critico', 'Productos con existencias negativas',
      'Un inventario negativo indica salidas sin compra registrada. Haz el conteo físico y ajusta.',
      'productos', 'Conteo físico y ajuste en Inventario'),
    sinCosto: nuevaAlerta('INVENTARIO_SIN_COSTO', 'advertencia', 'Productos con existencias y sin costo',
      'Sin precio de costo el inventario valorizado sale incompleto.',
      'productos', 'Completa el precio de costo'),
  };

  // ── Órdenes ──
  const candidatasVenc = [];
  for (const o of ordenes) {
    const msO = fechaOrden(o);
    const mesO = mesCO(msO);
    const delAnio = mesIdx(mesO) >= 0;
    const anulada = esAnulada(o);
    const noComercial = esNoComercial(o);
    const valor = num(o.subtotal) || num(o.total);
    const fila = { id: o.id, numeroOrden: o.numeroOrden || '', cliente: o.clienteNombre || '', fecha: fechaCO(msO), total: num(o.total), estado: o.estado || '' };

    if (delAnio && !anulada && !noComercial) {
      const m = meses[mesIdx(mesO)];
      m.ordenes += 1;
      m.ventas += valor;
      const ke = o.empresaId || '_sin_empresa';
      m.porEmpresa[ke] = m.porEmpresa[ke] || { ordenes: 0, ventas: 0, egresos: 0, nomina: 0 };
      m.porEmpresa[ke].ordenes += 1;
      m.porEmpresa[ke].ventas += valor;

      if (o.requiereFactura === true && !String(o.numeroFactura || '').trim()) {
        sumar(A.sinFacturar, o.empresaId, num(o.total), fila);
      }
      if ((o.items || []).some(esItemConVencimiento)) candidatasVenc.push(o);
    }
    if (!anulada && pagoPendienteValidacion(o)) {
      sumar(A.pagosSinValidar, o.empresaId, num(o.total), { ...fila, formaPago: o.formaPago || '' });
    }
    if (!anulada && !ESTADOS_CERRADOS.includes(String(o.estado || '').toLowerCase()) && msO
        && hoyMs - msO > DIAS_ATASCADA * 86400000) {
      sumar(A.atascadas, o.empresaId, num(o.total), fila);
    }
  }
  A.atascadas.porEstado = {};
  A.atascadas.muestra.forEach(f => { A.atascadas.porEstado[f.estado] = (A.atascadas.porEstado[f.estado] || 0) + 1; });

  // Vencimientos faltantes (solo órdenes del año con ítems que vencen)
  try {
    const conVenc = await leerVencimientosDeOrdenes(adminId, candidatasVenc.map(o => o.id));
    for (const o of candidatasVenc) {
      if (conVenc.has(o.id)) continue;
      const msO = fechaOrden(o);
      sumar(A.sinVencimiento, o.empresaId, num(o.total), {
        id: o.id, numeroOrden: o.numeroOrden || '', cliente: o.clienteNombre || '', fecha: fechaCO(msO),
        total: num(o.total), estado: o.estado || '', sinCliente: !o.clienteId
      });
    }
  } catch (e) {
    console.warn('[CIERRE-ANUAL] vencimientos:', e.message);
    A.sinVencimiento.error = 'No se pudo revisar en este momento';
  }

  // ── Egresos ──
  const nitProveedor = new Map();
  snapProv.forEach(d => { const p = d.data(); if (p.nombre) nitProveedor.set(norm(p.nombre), String(p.nit || '').trim()); });
  let mesesConNomina = 0;
  snapEgr.forEach(d => {
    const e = d.data();
    if (e.anulado === true) return;
    const ms = fechaEgreso(e);
    const fila = { id: d.id, numero: e.numero || '', proveedor: e.proveedor || '', concepto: e.concepto || '', fecha: fechaCO(ms), total: num(e.totalPagar || e.monto) };
    const esProvisional = e.tipo === 'provisional' || e.estado === 'ANTICIPO';

    if (esProvisional) {
      if (e.legalizado !== true && e.cuadrado !== true) sumar(A.provisionales, e.empresaId, num(e.monto), fila);
      return; // los anticipos no son gasto (regla del ERI)
    }
    if (e.estado === 'PENDIENTE') {
      if (!e.empresaId) sumar(A.cxpSinEmpresa, null, num(e.totalPagar || e.monto), fila);
      const nit = nitProveedor.get(norm(e.proveedor));
      if (e.tipo !== 'nomina' && !nit) sumar(A.cxpSinNit, e.empresaId, num(e.totalPagar || e.monto), fila);
    }
    const i = mesIdx(mesCO(ms));
    if (i < 0) return;
    const m = meses[i];
    const monto = num(e.monto);
    m.egresos += monto;
    m.cantEgresos += 1;
    if (e.tipo === 'nomina') m.nomina += monto;
    const ke = e.empresaId || '_sin_empresa';
    m.porEmpresa[ke] = m.porEmpresa[ke] || { ordenes: 0, ventas: 0, egresos: 0, nomina: 0 };
    m.porEmpresa[ke].egresos += monto;
    if (e.tipo === 'nomina') m.porEmpresa[ke].nomina += monto;
  });

  // ── Huecos mes a mes ──
  const activos = meses.filter(m => !m.futuro);
  // El promedio se compara SIN nómina: la nómina pesa mucho y escondería
  // meses con gastos operativos sin digitar.
  const gastoOp = (m) => m.egresos - m.nomina;
  const conEgresos = activos.filter(m => m.cantEgresos > 0 && gastoOp(m) > 0);
  const promEgr = conEgresos.length ? conEgresos.reduce((s, m) => s + gastoOp(m), 0) / conEgresos.length : 0;
  const primerNomina = activos.findIndex(m => m.nomina > 0);
  mesesConNomina = activos.filter(m => m.nomina > 0).length;
  activos.forEach((m, i) => {
    const enCurso = m.mes === mesHoy;
    // El mes en curso todavía se está digitando: sus huecos son advertencia.
    const nivelHueco = enCurso ? 'advertencia' : 'critico';
    if (m.ordenes === 0) m.alertas.push({ nivel: nivelHueco, texto: 'Sin órdenes registradas' });
    if (m.cantEgresos === 0) m.alertas.push({ nivel: nivelHueco, texto: 'Sin egresos registrados' });
    else if (!enCurso && promEgr > 0 && gastoOp(m) < promEgr * 0.4) {
      m.alertas.push({ nivel: 'advertencia', texto: `Gastos (sin nómina) muy por debajo del promedio: ${Math.round(gastoOp(m) / promEgr * 100)}%` });
    }
    if (primerNomina >= 0 && i > primerNomina && m.nomina === 0 && !enCurso) {
      m.alertas.push({ nivel: 'advertencia', texto: 'Sin nómina registrada' });
    }
  });

  // ── Cartera (CxC) ── CIERRE-ANUAL-002
  try {
    const { clientes } = await carteraPorCliente(adminId);
    let mas90 = 0, sinNit = 0;
    const filas = [];
    for (const c of clientes) {
      if (!(c.totalPendiente > 0)) continue;
      if (c.diasVencido > 90) mas90 += 1;
      if (!String(c.clienteNit || '').trim()) sinNit += 1;
      // Desglose por empresa: el saldo de cada orden va a la empresa que facturó.
      const porEmp = {};
      c.ordenes.forEach(o => { const k = o.empresaId || '_sin_empresa'; porEmp[k] = (porEmp[k] || 0) + (o.saldoPendiente || 0); });
      Object.entries(porEmp).forEach(([emp, saldo]) => {
        const k = emp;
        A.cxcRevisar.porEmpresa[k] = A.cxcRevisar.porEmpresa[k] || { cantidad: 0, monto: 0 };
        A.cxcRevisar.porEmpresa[k].cantidad += 1;
        A.cxcRevisar.porEmpresa[k].monto += saldo;
      });
      A.cxcRevisar.cantidad += 1;
      A.cxcRevisar.monto += c.totalPendiente;
      filas.push({
        id: c.clienteId, cliente: c.clienteNombre || '', nit: c.clienteNit || '—',
        saldo: Math.round(c.totalPendiente), diasVencido: c.diasVencido, ordenes: c.ordenes.length,
        // empresas: para filtrar por empresa en pantalla (un cliente puede deberle a varias)
        empresas: Object.keys(porEmp),
        empresaId: Object.keys(porEmp).length === 1 && Object.keys(porEmp)[0] !== '_sin_empresa' ? Object.keys(porEmp)[0] : null
      });
    }
    filas.sort((a, b) => b.saldo - a.saldo);
    A.cxcRevisar.muestra = filas.slice(0, MUESTRA_MAX);
    A.cxcRevisar.resumen = { clientes: A.cxcRevisar.cantidad, mas90, sinNit };
    if (A.cxcRevisar.cantidad) {
      A.cxcRevisar.detalle += ` ${mas90} cliente(s) con más de 90 días.` + (sinNit ? ` ${sinNit} sin NIT: complétalo en Clientes para el informe por tercero.` : '');
    }
  } catch (e) {
    console.warn('[CIERRE-ANUAL] cartera:', e.message);
    A.cxcRevisar.error = 'No se pudo revisar la cartera en este momento';
  }

  // ── Cajas ──
  snapCajas.forEach(d => {
    const c = d.data();
    if (c.activa === false) return;
    const esBanco = String(c.tipo || '').toLowerCase() === 'banco';   // tipos de GestionCaja.js
    const fila = { id: d.id, nombre: c.nombre || '', tipo: c.tipo || '', banco: c.banco || '', saldo: num(c.saldo) };
    if (!c.empresaId) sumar(A.cajasSinEmpresa, null, num(c.saldo), fila);
    if (esBanco && !String(c.numeroCuenta || '').trim()) sumar(A.bancosSinCuenta, c.empresaId, num(c.saldo), fila);
  });

  // ── Inventario ──
  snapProd.forEach(d => {
    const p = d.data();
    if (p.activo === false) return;
    if (String(p.tipo || '').toLowerCase() === 'servicio') return;
    const stock = num(p.stock);
    const fila = { id: d.id, nombre: p.nombre || '', stock, precioCosto: num(p.precioCosto) };
    if (stock < 0) sumar(A.stockNegativo, null, 0, fila);
    else if (stock > 0 && !(num(p.precioCosto) > 0)) sumar(A.sinCosto, null, 0, fila);
  });

  // ── Checklist manual (se marca desde la pantalla) ──
  const marcas = cierreDoc.checklist || {};
  const checklist = [
    { id: 'conciliacion_bancaria', texto: 'Conciliación bancaria al 31 de diciembre de cada cuenta contra el extracto' },
    { id: 'arqueo_efectivo', texto: 'Arqueo físico del efectivo de cada caja al 31 de diciembre' },
    { id: 'conteo_inventario', texto: 'Conteo físico de inventario y ajuste en el Kardex' },
    { id: 'nomina_diciembre', texto: 'Nómina de diciembre y prestaciones sociales registradas' },
    { id: 'facturacion_completa', texto: 'Toda la facturación del año emitida y registrada en las órdenes' },
  ].map(c => ({ ...c, hecho: !!marcas[c.id]?.hecho, por: marcas[c.id]?.por || null, en: marcas[c.id]?.en || null }));

  const alertas = Object.values(A);
  alertas.forEach(a => { a.monto = Math.round(a.monto); });
  const pendientes = alertas.filter(a => a.cantidad > 0);
  const mesesConAlerta = activos.filter(m => m.alertas.some(x => x.nivel === 'critico')).length;

  return {
    anio,
    generadoEn: new Date().toISOString(),
    empresas,
    meses: meses.map(m => ({ ...m, ventas: Math.round(m.ventas), egresos: Math.round(m.egresos), nomina: Math.round(m.nomina) })),
    alertas,
    checklist,
    estadoCierre: cierreDoc.estado || 'abierto',
    resumen: {
      criticas: pendientes.filter(a => a.nivel === 'critico').length,
      advertencias: pendientes.filter(a => a.nivel === 'advertencia').length,
      mesesConAlerta,
      mesesConNomina,
      checklistHecho: checklist.filter(c => c.hecho).length,
      checklistTotal: checklist.length,
    }
  };
}

async function diagnosticoCierre(adminId, anio, { forzar = false } = {}) {
  const clave = `${adminId}|${anio}`;
  const c = cache.get(clave);
  if (!forzar && c && c.exp > Date.now()) return c.data;
  const data = await calcular(adminId, anio);
  cache.set(clave, { data, exp: Date.now() + TTL_MS });
  return data;
}

const invalidarDiagnostico = (adminId) => {
  for (const k of cache.keys()) if (k.startsWith(`${adminId}|`)) cache.delete(k);
};

module.exports = { diagnosticoCierre, invalidarDiagnostico, _calcular: calcular };
