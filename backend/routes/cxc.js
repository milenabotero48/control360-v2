const express = require('express');
const router = express.Router();
const { db, admin } = require('../config/firebase');
const jwt = require('jsonwebtoken');
const { authenticate, validarTenant } = require('../middleware/auth');

// ✅ CANDADO-MONTO-001: TODO ingreso a caja pasa por la función única de
// orders.js (candado por monto: jamás entra a caja más que el total de la
// orden). Antes este módulo sumaba a caja directo y era una de las puertas
// de los ingresos duplicados (caso real OS-0475).
const ordersRouter = require('./orders');
const registrarIngresoEnCaja = ordersRouter.registrarIngresoEnCaja;

// ✅ PAGO-VALIDACION-003: criterio único de validación de pagos electrónicos.
// Un recaudo de cartera por transferencia/Nequi/datáfono también necesita que
// alguien confirme que llegó al banco. Antes CxC encendía dineroEnCaja sin
// tocar pagoValidado y la orden quedaba pendiente de validar para siempre.
const { camposValidacionAutomatica } = require('../services/validacionPagos');

// ✅ CARTERA-SHARED-001: el cálculo de días vencidos y bloqueo vive ahora en un
// solo lugar. Antes esta ruta y la cobranza de Anny lo calculaban por separado
// con reglas distintas: el panel decía 30 días y el WhatsApp del cliente 45.
const carteraService = require('../services/carteraService');

// ─── AUDITORÍA ────────────────────────────────────────────────────────────────
const auditar = async ({ accion, descripcion, usuarioId, usuarioEmail, datos = {} }) => {
  try {
    await db.collection('audit_logs').add({
      accion, modulo: 'cxc', descripcion,
      usuarioId, usuarioEmail, datos,
      fecha: new Date().toISOString(),
      timestamp: admin.firestore.FieldValue.serverTimestamp()
    });
  } catch (e) { console.error('Auditoría CXC error:', e); }
};

// ─── HELPER: normalizar fecha (timestamp Firestore o ISO) → ISO legible ──────
// Firestore guarda fechas como { _seconds }. Si se manda crudo al frontend,
// se ve como "[object Object]" o "Invalid Date". Esto lo convierte siempre.
const fechaISO = (f) => {
  if (!f) return null;
  if (f._seconds) return new Date(f._seconds * 1000).toISOString();
  if (f.seconds) return new Date(f.seconds * 1000).toISOString();
  if (f.toDate) { try { return f.toDate().toISOString(); } catch { /* sigue */ } }
  const d = new Date(f);
  return isNaN(d.getTime()) ? null : d.toISOString();
};

// ─── ✅ SALDO-UNICO-001: misma regla que orders.js ────────────────────────────
// saldo = total − montoPagado; "pagada" solo con saldo 0. Fuente única.
const saldoRealDe = (o) => Math.max(0, Math.round(Number(o.total) || 0) - Math.round(Number(o.montoPagado) || 0));

// ✅ ABONO-PERMISO-001: abonos parciales para quien tiene el módulo 'caja'
const puedeManejarCaja = async (req) => {
  if (['admin', 'tesoreria'].includes(req.user.role)) return true;
  try {
    const uid = req.user.uid || req.user.id;
    const u = await db.collection('users').doc(uid).get();
    return u.exists && Array.isArray(u.data().modulos) && u.data().modulos.includes('caja');
  } catch { return false; }
};

// ══════════════════════════════════════════════════════════════════════════════
// GET /api/cxc — Listar todas las CXC agrupadas por cliente
// ══════════════════════════════════════════════════════════════════════════════
router.get('/', authenticate, async (req, res) => {
  try {
    const userId = req.adminId || req.user.uid || req.user.id;

    // ✅ CARTERA-SHARED-001: toda la lógica (qué órdenes son cartera, saldo,
    // días desde la factura, bloqueo) vive en services/carteraService.js y la
    // comparte con la cobranza de Anny. La respuesta de esta ruta NO cambia:
    // mismos campos, mismo orden, para no tocar el frontend.
    const { clientes, config } = await carteraService.carteraPorCliente(userId);

    // `ref` es el DocumentReference de Firestore que usa la cobranza para
    // marcar el aviso; no puede viajar al navegador.
    const lista = clientes.map(c => ({
      clienteId: c.clienteId,
      clienteNombre: c.clienteNombre,
      clienteNit: c.clienteNit,
      clienteCelular: c.clienteCelular,
      ordenes: c.ordenes.map(({ ref, ultimaCobranzaAnny, referencia, ...o }) => o),
      totalPendiente: c.totalPendiente,
      fechaMasAntigua: c.fechaMasAntigua,
      diasVencido: c.diasVencido,
      bloqueado: c.bloqueado,
      ...(c.tieneFacturasPendientes ? { tieneFacturasPendientes: true } : {}),
    }));

    res.json({ clientes: lista, diasBloqueo: config.diasBloqueoCartera });
  } catch (e) {
    console.error('GET CXC:', e);
    res.status(500).json({ error: e.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// GET /api/cxc/verificar/:clienteId — Verificar si cliente está bloqueado
// ══════════════════════════════════════════════════════════════════════════════
router.get('/verificar/:clienteId', authenticate, async (req, res) => {
  try {
    const userId = req.adminId || req.user.uid || req.user.id;
    const { clienteId } = req.params;

    const configDoc = await db.collection('configuracion').doc(userId).get();
    const diasBloqueo = configDoc.exists ? (configDoc.data().diasBloqueoCartera || 30) : 30;

    const snap = await db.collection('orders')
      .where('clienteId', '==', clienteId)
      .where('estado', '==', 'cxc')
      .get();

    if (snap.empty) return res.json({ bloqueado: false, diasVencido: 0, totalPendiente: 0 });

    const hoy = new Date();
    let diasVencido = 0;
    let totalPendiente = 0;
    let hayFacturaPendiente = false;

    snap.forEach(doc => {
      const o = doc.data();
      const facturaPendiente = !!o.requiereFactura && !o.numeroFactura;
      if (facturaPendiente) hayFacturaPendiente = true;
      // Contar desde la FACTURA (consistente con el estado de cuenta).
      const base = fechaISO(o.fechaFactura) || fechaISO(o.createdAt);
      const fechaRef = base ? new Date(base) : hoy;
      const dias = Math.floor((hoy - fechaRef) / (1000 * 60 * 60 * 24));
      // Una orden sin factura aún no cuenta para mora.
      if (!facturaPendiente && dias > diasVencido) diasVencido = dias;
      totalPendiente += (o.total || 0) - (o.montoPagado || 0);
    });

    res.json({
      bloqueado: diasVencido >= diasBloqueo,
      diasVencido,
      totalPendiente,
      hayFacturaPendiente,
      diasBloqueo
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// ✅ LECTURAS-001 / SEG-TENANT-CXC-001 (2026-12-02)
// Antes: /gestiones/todas leía la colección COMPLETA, sin filtro de empresa,
// cada 60 s desde App.js en todas las páginas → fuga multi-tenant (cualquier
// usuario recibía las gestiones de cobranza de otras empresas) y millones de
// lecturas. Las gestiones no tenían adminId: el id de la empresa vive en
// `realizadoPorId` (= req.adminId). Desde ahora también se guarda `adminId`.
// ══════════════════════════════════════════════════════════════════════════════
const adminDe = (req) => req.adminId || req.user.uid || req.user.id;

const gestionesDelTenant = async (adminId) => {
  // Igualdad simple sobre un campo: no requiere índice compuesto.
  const snap = await db.collection('gestiones_cobranza').where('realizadoPorId', '==', adminId).get();
  const lista = [];
  snap.forEach(doc => lista.push({ id: doc.id, ...doc.data() }));
  const seg = (t) => t?._seconds || t?.seconds || 0;
  return lista.sort((a, b) => seg(b.createdAt) - seg(a.createdAt));
};

// Contador de seguimientos vencidos — mismo cálculo que hacía App.js en el
// navegador, ahora en el servidor y cacheado 10 min por empresa.
const CACHE_CONTADOR = new Map(); // adminId → { valor, exp }
const TTL_CONTADOR_MS = 10 * 60 * 1000;
const hoyCO = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);

router.get('/alertas/contador', authenticate, async (req, res) => {
  try {
    const adminId = adminDe(req);
    const c = CACHE_CONTADOR.get(adminId);
    if (c && c.exp > Date.now()) return res.json({ vencidos: c.valor, cache: true });
    const gestiones = await gestionesDelTenant(adminId);
    const porCliente = {};
    gestiones.forEach(g => {
      if (!g.proximoSeguimiento) return;
      if (!porCliente[g.clienteId] || g.proximoSeguimiento > porCliente[g.clienteId].proximoSeguimiento) porCliente[g.clienteId] = g;
    });
    const hoy = hoyCO();
    const valor = Object.values(porCliente).filter(g => g.proximoSeguimiento <= hoy).length;
    CACHE_CONTADOR.set(adminId, { valor, exp: Date.now() + TTL_CONTADOR_MS });
    res.json({ vencidos: valor });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.get('/gestiones/todas', authenticate, async (req, res) => {
  try {
    res.json(await gestionesDelTenant(adminDe(req)));   // SEG-TENANT-CXC-001: solo la empresa propia
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// GET /api/cxc/gestiones/:clienteId — Historial de gestiones de cobranza
// ══════════════════════════════════════════════════════════════════════════════
router.get('/gestiones/:clienteId', authenticate, async (req, res) => {
  try {
    const snap = await db.collection('gestiones_cobranza')
      .where('clienteId', '==', req.params.clienteId)
      .orderBy('createdAt', 'desc')
      .get();
    const adminId = adminDe(req);
    const gestiones = [];
    // SEG-TENANT-CXC-001: nunca devolver gestiones de otra empresa
    snap.forEach(doc => { const g = doc.data(); if ((g.adminId || g.realizadoPorId) === adminId) gestiones.push({ id: doc.id, ...g }); });
    res.json(gestiones);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// POST /api/cxc/gestiones — Registrar gestión de cobranza
// ══════════════════════════════════════════════════════════════════════════════
router.post('/gestiones', authenticate, async (req, res) => {
  try {
    const { clienteId, clienteNombre, nota, proximoSeguimiento } = req.body;
    if (!clienteId || !nota?.trim()) {
      return res.status(400).json({ error: 'clienteId y nota son requeridos' });
    }
    const gestion = {
      clienteId,
      clienteNombre: clienteNombre || '',
      nota: nota.trim(),
      proximoSeguimiento: proximoSeguimiento || null,
      realizadoPor: req.user.nombre || req.user.email,
      realizadoPorId: req.adminId || req.user.uid || req.user.id,
      adminId: req.adminId || req.user.uid || req.user.id,   // SEG-TENANT-CXC-001
      fecha: new Date().toISOString(),
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    };
    const ref = await db.collection('gestiones_cobranza').add(gestion);
    CACHE_CONTADOR.delete(gestion.adminId);   // LECTURAS-001: el contador se recalcula
    res.status(201).json({ id: ref.id, ...gestion });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// POST /api/cxc/:ordenId/pago — Registrar pago de una orden CXC
// ══════════════════════════════════════════════════════════════════════════════
router.post('/:ordenId/pago', authenticate, async (req, res) => {
  try {
    const { ordenId } = req.params;
    const { formaPago, cajaId, fechaPago, retencion = 0, numeroFactura } = req.body;

    if (!formaPago || !cajaId) {
      return res.status(400).json({ error: 'formaPago y cajaId son requeridos' });
    }

    const ordenRef = db.collection('orders').doc(ordenId);
    const ordenDoc = await ordenRef.get();
    if (!ordenDoc.exists) return res.status(404).json({ error: 'Orden no encontrada' });

    const orden = ordenDoc.data();

    // ✅ Aislamiento multi-tenant (antes este endpoint no lo validaba)
    const adminId = req.adminId || req.user.uid || req.user.id;
    if (orden.adminId && orden.adminId !== adminId) {
      return res.status(403).json({ error: 'No tienes acceso a esta orden' });
    }

    // ✅ SALDO-UNICO-001: la validez de la CxC es el SALDO REAL, no el estado
    // ni la bandera. Antes: el saldo se calculaba distinto aquí y en la lista
    // (cxcSaldo desactualizado vs total−pagado) — pagabas y la orden seguía
    // apareciendo, y al re-registrar por Órdenes el ingreso a caja se duplicaba.
    const saldoActual = saldoRealDe(orden);
    if (orden.estado === 'anulada' || saldoActual <= 0) {
      return res.status(409).json({ error: 'Esta orden no tiene saldo pendiente por cobrar.', yaPagada: true });
    }

    // ✅ DINERO-UN-IDIOMA-001: si el mensajero ya registró el cobro, ese
    // dinero está EN TRÁNSITO y solo entra por el Cuadre del Mensajero.
    if (orden.dineroEstado === 'con_mensajero') {
      return res.status(409).json({
        error: `💰 El dinero de esta orden lo tiene el mensajero${orden.mensajeroNombre ? ' ' + orden.mensajeroNombre : ''}. Recíbelo en Logística → Cuadre del Mensajero — no se registra desde aquí.`,
        dineroConMensajero: true
      });
    }

    const montoRetencion = Number(retencion) || 0;
    // ✅ FIX: usar montoAbono si se envía (abono parcial), si no usar el saldo
    const montoAbonoSolicitado = req.body.montoAbono ? Number(req.body.montoAbono) : null;
    const montoAPagar = montoAbonoSolicitado
      ? Math.min(montoAbonoSolicitado - montoRetencion, saldoActual - montoRetencion)
      : (saldoActual - montoRetencion);
    if (montoAPagar <= 0) {
      return res.status(400).json({ error: 'El monto a ingresar debe ser mayor a 0 (revisa monto y retención).' });
    }
    // ✅ ABONO-PERMISO-001
    const esAbonoParcialCxc = (montoAPagar + montoRetencion) < saldoActual - 1;
    if (esAbonoParcialCxc && !(await puedeManejarCaja(req))) {
      return res.status(403).json({ error: 'Los abonos parciales solo los puede registrar un usuario con el módulo Caja en su perfil (o admin/tesorería).' });
    }
    const facturaLimpia = numeroFactura ? numeroFactura.trim().toUpperCase() : (orden.numeroFactura || '');

    // 1. Ingresar el dinero a caja por la PUERTA ÚNICA (candado por monto).
    // ✅ CANDADO-MONTO-001: antes este endpoint sumaba a caja directo, sin
    // candado — si el mismo pago se registraba también por Órdenes (o dos
    // veces), la caja recibía el dinero doble. Ahora registrarIngresoEnCaja
    // reserva el cupo (total − ya ingresado) de forma atómica: el segundo
    // intento devuelve 'duplicado' y NO suma nada.
    const cajaRef = db.collection('cajas').doc(cajaId);
    const cajaDoc = await cajaRef.get();
    if (!cajaDoc.exists) return res.status(404).json({ error: 'Caja no encontrada' });

    const resCaja = await registrarIngresoEnCaja({
      userId: adminId,
      ordenId,
      numeroOrden: orden.numeroOrden,
      clienteNombre: orden.clienteNombre,
      monto: montoAPagar,
      formaPago,
      usuarioEmail: req.user.email,
      numeroFactura: facturaLimpia,
      cajaIdSeleccionada: cajaId
    });

    if (resCaja.tipo === 'duplicado') {
      return res.status(409).json({
        error: 'El dinero de esta orden ya está completo en caja — el candado evitó duplicar el ingreso. Si la deuda sigue apareciendo, usa "Reparar pagos" para reconciliar.',
        duplicadoEvitado: true
      });
    }
    if (resCaja.tipo === 'error') {
      return res.status(500).json({ error: `No se pudo ingresar a caja: ${resCaja.mensaje}` });
    }
    // Si el candado recortó el monto (ya había entrado una parte por otra
    // vía), la orden se actualiza con lo que DE VERDAD entró a caja.
    const montoIngresado = resCaja.tipo === 'caja' ? (resCaja.monto ?? montoAPagar) : montoAPagar;

    const batch = db.batch();

    // 2. Actualizar orden — si quedó saldo 0 marcar completada, si no dejar como abono parcial
    // ✅ SALDO-UNICO-001: la retención TAMBIÉN es pago del cliente (la practica
    // por impuesto). Antes solo se sumaba el efectivo a montoPagado y la orden
    // quedaba con "saldo" igual a la retención para siempre — por eso las
    // órdenes pagadas con retefuente no se quitaban de la lista de CxC.
    const nuevoSaldo = Math.max(0, saldoActual - montoIngresado - montoRetencion);
    const quedoPagada = nuevoSaldo <= 1;
    const ordenUpdate = {
      cxcSaldo: nuevoSaldo,
      cxcEstado: quedoPagada ? 'pagada' : 'parcial',
      montoPagado: admin.firestore.FieldValue.increment(montoIngresado + montoRetencion),
      fechaPago: quedoPagada ? (fechaPago || new Date().toISOString()) : undefined,
      cajaId: quedoPagada ? cajaId : undefined,
      numeroFactura: facturaLimpia || undefined,
      retencionPracticada: quedoPagada ? montoRetencion : undefined,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      cxcHistorial: admin.firestore.FieldValue.arrayUnion({
        tipo: quedoPagada ? 'pago_total' : 'abono_parcial',
        monto: montoIngresado,
        retencion: montoRetencion,
        metodoPago: formaPago,
        fecha: new Date().toISOString(),
        saldoAnterior: saldoActual,
        saldoNuevo: nuevoSaldo,
        registradoPor: req.user.email
      }),
      historialEstados: admin.firestore.FieldValue.arrayUnion({
        estado: quedoPagada ? 'completada' : 'abono_parcial',
        fecha: new Date().toISOString(),
        usuarioId: req.adminId || req.user.uid || req.user.id,
        usuarioNombre: req.user.nombre || req.user.email,
        nota: quedoPagada
          ? `Pago CxC completo — ${formaPago} — $${montoIngresado.toLocaleString('es-CO')}`
          : `Abono parcial — ${formaPago} — $${montoIngresado.toLocaleString('es-CO')} — Saldo restante: $${nuevoSaldo.toLocaleString('es-CO')}`
      })
    };
    // Solo marcar pagada si quedó saldo 0.
    // ✅ CANDADO-MONTO-001: la bandera dineroEnCaja y el acumulador
    // ingresadoCaja los administra registrarIngresoEnCaja (ya corrió arriba).
    // Aquí solo se enciende en el caso de retención: la retención es pago del
    // cliente que NUNCA entra a caja, por eso el candado no la ve.
    if (quedoPagada) {
      ordenUpdate.estado = 'completada';
      ordenUpdate.pagado = true;
      // ✅ PAGO-VALIDACION-003: si el recaudo virtual lo registra admin o
      // tesorería, nace validado; de cualquier otro rol queda pendiente de
      // confirmarse contra el banco.
      Object.assign(ordenUpdate, camposValidacionAutomatica({ user: req.user, formaPago }));
      if (montoRetencion > 0) {
        ordenUpdate.dineroEnCaja = true;
        ordenUpdate.dineroEnCajaFecha = new Date().toISOString();
        ordenUpdate.dineroEnCajaPor = req.user.email;
      }
    }
    // Limpiar undefined
    Object.keys(ordenUpdate).forEach(k => ordenUpdate[k] === undefined && delete ordenUpdate[k]);
    batch.update(ordenRef, ordenUpdate);

    await batch.commit();

    // ✅ SALDO-UNICO-001: cerrar también el documento de la colección cxc
    // (se crea al nacer la orden a crédito y antes nadie lo marcaba pagado).
    if (quedoPagada) {
      try {
        const cxcSnap = await db.collection('cxc').where('ordenId', '==', ordenId).limit(1).get();
        if (!cxcSnap.empty) {
          await cxcSnap.docs[0].ref.update({
            estado: 'pagada',
            fechaPago: new Date().toISOString(),
            pagadaPor: req.user.email
          });
        }
      } catch (eCxcDoc) { console.warn('CxC doc no actualizado:', eCxcDoc.message); }
    }

    // 3. Movimiento en caja: YA lo registró registrarIngresoEnCaja (con
    // ordenId y trazabilidad completa) — aquí no se duplica.

    // 4. Si hay retención → registrar en egresos como CXP categoría Impuestos
    if (montoRetencion > 0) {
      await db.collection('egresos').add({
        userId: req.adminId || req.user.uid || req.user.id,
        concepto: `Retención practicada por ${orden.clienteNombre} — ${orden.numeroOrden}`,
        categoria: 'Retefuente',
        monto: montoRetencion,
        formaPago: 'CXP',
        estado: 'PENDIENTE',
        origen: 'retencion_cxc',
        ordenId,
        numeroOrden: orden.numeroOrden,
        clienteNombre: orden.clienteNombre,
        fecha: fechaPago || new Date().toISOString().split('T')[0],
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }

    await auditar({
      accion: 'PAGO_CXC',
      descripcion: `Pago CXC registrado — ${orden.numeroOrden} — ${orden.clienteNombre} — $${montoIngresado.toLocaleString('es-CO')}`,
      usuarioId: req.adminId || req.user.uid || req.user.id,
      usuarioEmail: req.user.email,
      datos: { ordenId, formaPago, cajaId, montoIngresado, montoRetencion, resultadoCaja: resCaja.tipo }
    });

    res.json({
      ok: true,
      montoIngresado,
      retencion: montoRetencion,
      saldoRestante: nuevoSaldo,
      quedoPagada
    });
  } catch (e) {
    console.error('POST CXC pago:', e);
    res.status(500).json({ error: e.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// GET /api/cxc/config — Leer configuración de bloqueo y alertas
// ══════════════════════════════════════════════════════════════════════════════
router.get('/config', authenticate, async (req, res) => {
  try {
    const userId = req.adminId || req.user.uid || req.user.id;
    const doc = await db.collection('configuracion').doc(userId).get();
    const data = doc.exists ? doc.data() : {};
    res.json({
      diasBloqueoCartera: data.diasBloqueoCartera || 30,
      diasAlertaCobranza: data.diasAlertaCobranza || 7,
      // ✅ ANNY-COBRANZA-066: desde cuántos días de mora cobra Anny.
      diasMinimoCobranza: data.diasMinimoCobranza || carteraService.DIAS_MINIMO_COBRANZA_DEFAULT,
    });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ══════════════════════════════════════════════════════════════════════════════
// PUT /api/cxc/config — Guardar configuración de bloqueo y alertas
// ══════════════════════════════════════════════════════════════════════════════
router.put('/config', authenticate, async (req, res) => {
  try {
    const userId = req.adminId || req.user.uid || req.user.id;
    const { diasBloqueoCartera, diasAlertaCobranza, diasMinimoCobranza } = req.body;

    // ✅ ANNY-COBRANZA-066: cobrar antes que la factura venza molesta al
    // cliente; cobrar después del bloqueo llega tarde. Se valida el orden.
    const bloqueo = Number(diasBloqueoCartera) || 30;
    const minimo = Number(diasMinimoCobranza) || carteraService.DIAS_MINIMO_COBRANZA_DEFAULT;
    if (minimo < 1 || minimo > 365) {
      return res.status(400).json({ error: 'Los días mínimos para cobrar deben estar entre 1 y 365' });
    }
    if (minimo > bloqueo) {
      return res.status(400).json({ error: `Anny no puede empezar a cobrar a los ${minimo} días si el bloqueo ocurre a los ${bloqueo}` });
    }

    await db.collection('configuracion').doc(userId).set({
      diasBloqueoCartera: bloqueo,
      diasAlertaCobranza: Number(diasAlertaCobranza) || 7,
      diasMinimoCobranza: minimo,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });
    res.json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});


// ══════════════════════════════════════════════════════════════════════════════
// POST /api/cxc/cobrar — Registrar cobranza parcial (CTRL-003)
// ══════════════════════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/cxc/cobrar — Cobranza Ola 2.5 Bloque 3 (ampliado)
// ─────────────────────────────────────────────────────────────────────────────
// Ahora soporta los 4 escenarios completos de cobranza:
//   A. Cliente paga TODO (montoAbonado = saldoPendiente)
//   B. Cliente paga SOLO ALGUNAS (frontend filtra ordenesCobradas)
//   C. ABONO PARCIAL (montoAbonado < saldoPendiente)
//   D. Con RETENCIÓN por orden (tipoRetencion + porcentaje + valor calculado)
//
// Body esperado:
// {
//   clienteId, metodoPago, cambio,
//   cajaId,                      ← AHORA viene del request (no de orden.cajaId)
//   ordenesCobradas: [{
//     ordenId, numeroOrden,
//     monto,                     ← cuánto efectivo recibió el mensajero
//     retenciones: [{            ← NUEVO: una o varias retenciones por orden
//       tipoId, etiqueta, porcentaje, base, valor
//     }],
//     retencionTotal             ← suma de las retenciones para esta orden
//   }]
// }
//
// La regla: el SALDO de la orden baja por (monto + retencionTotal).
// El efectivo en caja sube solo por `monto`. La retención se registra como
// egreso categoría "Retefuente" (cuenta por pagar a la DIAN).
// ═══════════════════════════════════════════════════════════════════════════════
router.post('/cobrar', authenticate, validarTenant('clients'), async (req, res) => {
  try {
    const userId = req.adminId || req.user.uid || req.user.id;
    const { clienteId, ordenesCobradas = [], dineroTotal, metodoPago, cambio, cajaId } = req.body;

    if (!clienteId) return res.status(400).json({ error: 'clienteId requerido' });
    if (!ordenesCobradas || ordenesCobradas.length === 0) {
      return res.status(400).json({ error: 'Selecciona al menos una factura' });
    }
    if (dineroTotal === undefined || dineroTotal === null) {
      return res.status(400).json({ error: 'dineroTotal requerido' });
    }
    if (!cajaId) return res.status(400).json({ error: 'cajaId requerido' });
    if (!metodoPago) return res.status(400).json({ error: 'metodoPago requerido' });

    // Validar existencia de la caja
    const cajaRef = db.collection('cajas').doc(cajaId);
    const cajaDoc = await cajaRef.get();
    if (!cajaDoc.exists) return res.status(404).json({ error: 'Caja no encontrada' });

    // ── Validaciones por orden ────────────────────────────────────────────────
    for (const oc of ordenesCobradas) {
      const ordenDoc = await db.collection('orders').doc(oc.ordenId).get();
      if (!ordenDoc.exists) {
        return res.status(404).json({ error: `Orden ${oc.numeroOrden || oc.ordenId} no encontrada` });
      }

      const orden = ordenDoc.data();
      // ✅ SALDO-UNICO-001: saldo real = total − montoPagado (fuente única)
      const saldo = saldoRealDe(orden);
      if (saldo <= 0) {
        return res.status(400).json({ error: `Orden ${oc.numeroOrden} ya está pagada` });
      }

      // ✅ DINERO-UN-IDIOMA-001: dinero en tránsito con el mensajero solo
      // entra por el Cuadre del Mensajero.
      if (orden.dineroEstado === 'con_mensajero') {
        return res.status(409).json({
          error: `💰 El dinero de ${oc.numeroOrden} lo tiene el mensajero${orden.mensajeroNombre ? ' ' + orden.mensajeroNombre : ''}. Recíbelo en Logística → Cuadre del Mensajero.`,
          dineroConMensajero: true
        });
      }

      const montoEfectivo = Number(oc.monto) || 0;
      const retencionTotal = Number(oc.retencionTotal) || 0;
      const aplicadoTotal = montoEfectivo + retencionTotal;

      if (aplicadoTotal <= 0) {
        return res.status(400).json({ error: `Monto inválido para ${oc.numeroOrden}` });
      }
      if (aplicadoTotal > saldo + 1) { // tolerancia $1 por redondeo
        return res.status(400).json({
          error: `Para ${oc.numeroOrden}: monto + retención ($${aplicadoTotal.toLocaleString('es-CO')}) excede saldo ($${saldo.toLocaleString('es-CO')})`
        });
      }
    }

    // ── Registrar cobranza maestra ────────────────────────────────────────────
    const cobroRef = await db.collection('cxc_cobros').add({
      adminId: userId,
      clienteId,
      dineroTotal,
      metodoPago,
      cambio: cambio || 0,
      cajaId,
      ordenesCobradas,
      usuarioId: req.user.uid || req.user.id,
      usuarioNombre: req.user.nombre || req.user.email,
      fecha: new Date().toISOString(),
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    // ── Procesar cada orden ──────────────────────────────────────────────────
    let saldoTotalPendiente = 0;
    let efectivoIngresadoCaja = 0;
    const retencionesGeneradas = [];

    for (const oc of ordenesCobradas) {
      const ordenRef = db.collection('orders').doc(oc.ordenId);
      const ordenDoc = await ordenRef.get();
      const orden = ordenDoc.data();

      // ✅ SALDO-UNICO-001: saldo real y retención como parte del pago.
      // Antes montoPagado solo sumaba el efectivo: una factura pagada con
      // retefuente quedaba con "saldo" fantasma (la retención) y la orden
      // NUNCA salía de la lista de CxC — el bug de cobranza reportado.
      const saldoAnterior = saldoRealDe(orden);
      const montoEfectivo = Number(oc.monto) || 0;
      const retencionTotal = Number(oc.retencionTotal) || 0;

      // ✅ CANDADO-MONTO-001: el efectivo entra a caja ORDEN POR ORDEN por la
      // puerta única (candado por monto + movimiento con ordenId). Antes se
      // sumaba todo el grupo directo a la caja sin candado — otra de las
      // puertas de los ingresos duplicados. Si el dinero de una orden ya
      // había entrado por otra vía, se recorta o se rechaza: jamás se duplica.
      let efectivoReal = 0;
      if (montoEfectivo > 0) {
        const resIng = await registrarIngresoEnCaja({
          userId,
          ordenId: oc.ordenId,
          numeroOrden: orden.numeroOrden,
          clienteNombre: orden.clienteNombre,
          monto: montoEfectivo,
          formaPago: metodoPago,
          usuarioEmail: req.user.email,
          numeroFactura: orden.numeroFactura || '',
          cajaIdSeleccionada: cajaId
        });
        efectivoReal = (resIng && resIng.tipo === 'caja') ? (resIng.monto ?? montoEfectivo) : 0;
        if (resIng && resIng.tipo === 'duplicado') {
          console.warn(`Cobranza: ${orden.numeroOrden} ya estaba en caja — el candado evitó duplicar`);
        }
      }
      const aplicado = efectivoReal + retencionTotal;
      const nuevoSaldo = Math.max(0, saldoAnterior - aplicado);

      // Determinar estado nuevo
      const yaPagada = nuevoSaldo <= 1;
      const ordenUpdate = {
        cxcSaldo: nuevoSaldo,
        cxcEstado: yaPagada ? 'pagada' : 'parcial',
        montoPagado: admin.firestore.FieldValue.increment(aplicado),
        cxcHistorial: admin.firestore.FieldValue.arrayUnion({
          tipo: yaPagada ? 'pago_total' : 'abono_parcial',
          monto: efectivoReal,
          retencionTotal,
          retenciones: oc.retenciones || [],
          metodoPago,
          cobroId: cobroRef.id,
          fecha: new Date().toISOString(),
          saldoAnterior, saldoNuevo: nuevoSaldo
        }),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      };

      // Si quedó completamente pagada, marcar completada
      // ✅ CANDADO-MONTO-001: dineroEnCaja/ingresadoCaja los administra
      // registrarIngresoEnCaja (ya corrió arriba). Solo se enciende a mano
      // en el caso de retención (dinero que nunca pasa por caja).
      if (yaPagada) {
        ordenUpdate.estado = 'completada';
        ordenUpdate.pagado = true;
        ordenUpdate.fechaPago = new Date().toISOString();
        // ✅ PAGO-VALIDACION-003: mismo criterio en la cobranza masiva.
        Object.assign(ordenUpdate, camposValidacionAutomatica({ user: req.user, formaPago: metodoPago }));
        if (retencionTotal > 0) {
          ordenUpdate.dineroEnCaja = true;
          ordenUpdate.dineroEnCajaFecha = new Date().toISOString();
          ordenUpdate.dineroEnCajaPor = req.user.email;
        }
        ordenUpdate.retencionPracticada = (orden.retencionPracticada || 0) + retencionTotal;
        ordenUpdate.historialEstados = admin.firestore.FieldValue.arrayUnion({
          estado: 'completada',
          fecha: new Date().toISOString(),
          usuarioId: req.user.uid || req.user.id,
          usuarioNombre: req.user.nombre || req.user.email,
          nota: `Pago CxC final — efectivo $${montoEfectivo.toLocaleString('es-CO')}${retencionTotal > 0 ? ` + retención $${retencionTotal.toLocaleString('es-CO')}` : ''}`
        });
      }

      await ordenRef.update(ordenUpdate);

      // ✅ SALDO-UNICO-001: cerrar el documento espejo de la colección cxc
      if (yaPagada) {
        try {
          const cxcSnap = await db.collection('cxc').where('ordenId', '==', oc.ordenId).limit(1).get();
          if (!cxcSnap.empty) {
            await cxcSnap.docs[0].ref.update({
              estado: 'pagada',
              fechaPago: new Date().toISOString(),
              pagadaPor: req.user.email
            });
          }
        } catch (eCxcDoc) { console.warn('CxC doc no actualizado:', eCxcDoc.message); }
      }

      saldoTotalPendiente += nuevoSaldo;
      efectivoIngresadoCaja += efectivoReal;

      // Registrar las retenciones de esta orden como egresos (cuenta por pagar a DIAN)
      for (const r of (oc.retenciones || [])) {
        const valor = Number(r.valor) || 0;
        if (valor <= 0) continue;
        const egresoRef = await db.collection('egresos').add({
          userId,
          numero: 'RET-' + new Date().getTime() + '-' + Math.floor(Math.random() * 100),
          concepto: `${r.etiqueta || 'Retención'} (${r.porcentaje}%) practicada por ${orden.clienteNombre} — ${orden.numeroOrden}`,
          categoria: 'Retefuente',
          tipo: 'retencion',
          subtipo: r.tipoId || '',
          monto: valor,
          base: r.base || 0,
          porcentaje: r.porcentaje || 0,
          estado: 'PENDIENTE',
          clienteId,
          ordenOrigen: oc.ordenId,
          numeroOrdenOrigen: orden.numeroOrden,
          cobroId: cobroRef.id,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        });
        retencionesGeneradas.push({ id: egresoRef.id, ...r, ordenId: oc.ordenId });
      }
    }

    // ── ✅ CANDADO-MONTO-001: el efectivo YA entró a caja orden por orden ─────
    // (registrarIngresoEnCaja, arriba en el bucle: candado por monto y un
    // movimiento con ordenId por cada orden). Aquí solo queda la huella del
    // cobro agrupado en la caja para trazabilidad del recibo.
    if (efectivoIngresadoCaja > 0) {
      await cajaRef.update({
        ultimoIngreso: new Date().toISOString(),
        historialMovimientos: admin.firestore.FieldValue.arrayUnion({
          tipo: 'ingreso_cobranza',
          monto: efectivoIngresadoCaja,
          formaPago: metodoPago,
          cobroId: cobroRef.id,
          clienteId,
          cantidadOrdenes: ordenesCobradas.length,
          fecha: new Date().toISOString(),
          usuarioNombre: req.user.nombre || req.user.email
        }),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }

    // ── Actualizar CxC cliente ───────────────────────────────────────────────
    const cxcRef = db.collection('cxc_clientes').doc(clienteId);
    const cxcDoc = await cxcRef.get();
    const cxcAnterior = cxcDoc.exists ? cxcDoc.data() : { ordenes: [] };

    const nuevasOrdenes = (cxcAnterior.ordenes || []).map(o => {
      const ordenCobrada = ordenesCobradas.find(oc => oc.ordenId === o.ordenId);
      if (!ordenCobrada) return o;
      const aplicado = (Number(ordenCobrada.monto) || 0) + (Number(ordenCobrada.retencionTotal) || 0);
      const nuevoSaldo = Math.max(0, (o.saldoPendiente || 0) - aplicado);
      return { ...o, saldoPendiente: nuevoSaldo, cxcEstado: nuevoSaldo === 0 ? 'pagada' : 'parcial' };
    });

    await cxcRef.set({
      adminId: userId,
      ordenes: nuevasOrdenes,
      totalPendiente: saldoTotalPendiente,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    }, { merge: true });

    await auditar({
      accion: 'CXC_COBRO',
      descripcion: `Cobranza: ${ordenesCobradas.length} factura(s), efectivo $${efectivoIngresadoCaja.toLocaleString('es-CO')}, retención $${retencionesGeneradas.reduce((s, r) => s + (Number(r.valor) || 0), 0).toLocaleString('es-CO')}. Saldo restante cliente: $${saldoTotalPendiente.toLocaleString('es-CO')}`,
      usuarioId: req.user.uid || req.user.id,
      usuarioEmail: req.user.email,
      datos: { clienteId, dineroTotal, efectivoIngresadoCaja, ordenesCobradas, retenciones: retencionesGeneradas, saldoNuevo: saldoTotalPendiente }
    });

    res.json({
      success: true,
      cobroId: cobroRef.id,
      efectivoIngresadoCaja,
      retencionesGeneradas,
      saldoNuevo: saldoTotalPendiente,
      ordenesCobradas: nuevasOrdenes
    });
  } catch (error) {
    console.error('Error en cobranza:', error);
    res.status(500).json({ error: error.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// GET /api/cxc/retenciones-config — Catálogo de tipos de retención del admin
// ─────────────────────────────────────────────────────────────────────────────
// Ola 2.5 Bloque 3: devuelve el catálogo de tipos de retención configurado por
// el admin (4% Renta, 6% Servicios, 15% ReteIVA, etc). Si no hay catálogo,
// devuelve los defaults estándar Colombia.
// ═══════════════════════════════════════════════════════════════════════════════
router.get('/retenciones-config', authenticate, async (req, res) => {
  try {
    const userId = req.adminId || req.user.uid || req.user.id;
    const doc = await db.collection('configuracion').doc(userId).get();

    const DEFAULTS = [
      { id: 'rte_compras_4',    etiqueta: 'Retención Renta Compras',   porcentaje: 4,    tipo: 'renta',  activo: true },
      { id: 'rte_servicios_6',  etiqueta: 'Retención Renta Servicios', porcentaje: 6,    tipo: 'renta',  activo: true },
      { id: 'rte_iva_15',       etiqueta: 'ReteIVA',                    porcentaje: 15,   tipo: 'iva',    activo: true },
      { id: 'rte_ica_com_07',   etiqueta: 'ReteICA Comercial',          porcentaje: 0.7,  tipo: 'ica',    activo: true },
      { id: 'rte_ica_srv_10',   etiqueta: 'ReteICA Servicios',          porcentaje: 1.0,  tipo: 'ica',    activo: true },
      { id: 'rte_personalizado',etiqueta: 'Personalizado (digitar %)',  porcentaje: null, tipo: 'custom', activo: true },
    ];

    if (!doc.exists) return res.json({ retenciones: DEFAULTS });

    const data = doc.data();
    const retenciones = Array.isArray(data.retenciones) && data.retenciones.length > 0
      ? data.retenciones
      : DEFAULTS;

    res.json({ retenciones });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;