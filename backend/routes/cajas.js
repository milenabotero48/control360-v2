const express = require('express');
const router = express.Router();
const { db, admin } = require('../config/firebase');
const { authenticate, validarTenant } = require('../middleware/auth');
// ✅ CAJA-TRASLADO-001: corregir o eliminar un traslado mueve saldos reales,
// así que pasa por la MISMA matriz de PIN que el resto de acciones sensibles.
const { verificarPin } = require('./_autorizacion');

const registrarAuditoria = async (datos) => {
  try {
    await db.collection('audit_logs').add({
      ...datos,
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
      fecha: new Date().toISOString()
    });
  } catch (e) { console.error('Auditoría error:', e); }
};

// ═══════════════════════════════════════════════════════════════════════════════
// VISIBILIDAD DE SALDOS BANCARIOS (Ola 3 — regla de negocio)
// ───────────────────────────────────────────────────────────────────────────────
// Los saldos de cuentas bancarias son información sensible: SOLO el admin los
// ve. Los demás usuarios con módulo Caja siguen viendo y usando las cuentas
// de banco en selectores (pueden digitar egresos pagados con banco), pero el
// saldo viaja en null desde el backend — no es un ocultamiento de pantalla.
// El efectivo sí es visible para quien tenga el módulo Caja.
// ═══════════════════════════════════════════════════════════════════════════════
const ROLES_VEN_TODO = ['admin'];

// Regla corregida (feedback del primer cuadre real): lo VISIBLE es solo el
// EFECTIVO físico. Banco, Nequi, Daviplata y cualquier cuenta virtual quedan
// reservados — incluso las cajas nuevas que se creen nacen protegidas.
const esCajaEfectivo = (caja) => (caja?.tipo || '').toLowerCase().includes('efectivo');

// Opción A (definición de negocio): un no-admin solo "posee" las cajas de
// efectivo donde figura como responsable (nombre o email del usuario).
const normTxt = (s) => (s || '').toString().trim().toLowerCase();
const esCajaPropia = (caja, user) => {
  const r = normTxt(caja?.responsable);
  if (!r) return false;
  return r === normTxt(user?.nombre) || r === normTxt(user?.email);
};

// Para no-admins: sus cajas de efectivo viajan completas (propia: true);
// TODAS las demás viajan sin saldo (los selectores de egresos/compras las
// siguen viendo para operar, pero sin montos). El admin ve todo.
const aplicarVisibilidadCajas = (cajas, user) => {
  if (ROLES_VEN_TODO.includes(user?.role)) return cajas.map(c => ({ ...c, propia: true }));
  return cajas.map(c => {
    const propia = esCajaEfectivo(c) && esCajaPropia(c, user);
    return propia
      ? { ...c, propia: true }
      : { ...c, saldo: null, saldoReservado: true, propia: false };
  });
};
// Alias de compatibilidad con el resto del archivo:
const ocultarSaldosBancarios = (cajas, _role, user) => aplicarVisibilidadCajas(cajas, user);

// ─── GET /api/cajas ───────────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const snap = await db.collection('cajas')
      .where('userId', '==', req.adminId || req.user.uid)
      .get();
    let cajas = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    cajas.sort((a, b) => (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0));
    // Ola 3: saldos de cuentas bancarias SOLO para admin (regla de negocio).
    cajas = aplicarVisibilidadCajas(cajas, req.user);
    res.json(cajas);
  } catch (e) {
    console.error('GET cajas:', e);
    res.status(500).json({ error: 'Error al obtener cajas', detalle: e.message });
  }
});

// ─── POST /api/cajas ──────────────────────────────────────────────────────────
// ✅ CIERRE-ANUAL-001: devuelve el id si la empresa es del tenant, null si
// viene vacío y false si no le pertenece (companies usa user_id).
const empresaTitularValida = async (tenantId, empresaId) => {
  if (!empresaId) return null;
  const e = await db.collection('companies').doc(String(empresaId)).get();
  return e.exists && e.data().user_id === tenantId ? e.id : false;
};

router.post('/', authenticate, validarTenant('cajas'), async (req, res) => {
  try {
    const { nombre, tipo, saldo, responsable, banco, numeroCuenta, notas, empresaId } = req.body;
    if (!nombre?.trim()) return res.status(400).json({ error: 'Nombre requerido' });
    // ✅ CIERRE-ANUAL-001: empresa titular (NIT) de la caja o cuenta — para los
    // informes de saldos por empresa (exógena). El formulario ya enviaba
    // empresaId ("Empresa asociada") pero al CREAR se descartaba; solo se
    // guardaba al editar. Opcional: las cajas siguen siendo generales.
    const titular = await empresaTitularValida(req.adminId || req.user.uid, empresaId);
    if (titular === false) return res.status(400).json({ error: 'La empresa titular no pertenece a tu cuenta' });

    const nueva = {
      userId: req.adminId || req.user.uid,
      nombre: nombre.trim(),
      tipo: tipo || 'Efectivo',
      saldo: Number(saldo) || 0,
      responsable: responsable || '',
      banco: banco || '',
      numeroCuenta: numeroCuenta || '',
      notas: notas || '',
      empresaId: titular || null,   // CIERRE-ANUAL-001
      activa: true,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    };

    const ref = await db.collection('cajas').add(nueva);

    if (Number(saldo) > 0) {
      await db.collection('movimientos').add({
        userId: req.adminId || req.user.uid,
        cajaId: ref.id,
        tipo: 'ingreso',
        concepto: 'Saldo inicial',
        monto: Number(saldo),
        referencia: 'APERTURA',
        creadoPor: req.user.email,
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });
    }

    await registrarAuditoria({
      accion: 'CAJA_CREADA', modulo: 'cajas',
      descripcion: `Caja "${nombre}" creada con saldo inicial ${saldo}`,
      usuarioId: req.adminId || req.user.uid, usuarioNombre: req.user.email
    });

    res.status(201).json({ id: ref.id, ...nueva });
  } catch (e) {
    console.error('POST cajas:', e);
    res.status(500).json({ error: 'Error al crear caja' });
  }
});

// ─── PUT /api/cajas/:id ───────────────────────────────────────────────────────
router.put('/:id', async (req, res) => {
  try {
    const ref = db.collection('cajas').doc(req.params.id);
    const doc = await ref.get();
    if (!doc.exists) return res.status(404).json({ error: 'Caja no encontrada' });
    // ✅ SEG-CAJAS-PUT-001: la caja debe ser del tenant (antes no se validaba).
    // Las cajas usan userId (no adminId), por eso no sirve validarTenant().
    const tenantCaja = req.adminId || req.user.uid;
    if (doc.data().userId !== tenantCaja) {
      console.warn(`🔴 [SECURITY] ${tenantCaja} intentó editar cajas/${req.params.id}`);
      return res.status(403).json({ error: 'No tienes acceso', codigo: 'TENANT_MISMATCH' });
    }

    const update = { ...req.body, updatedAt: admin.firestore.FieldValue.serverTimestamp() };
    if (update.saldo !== undefined) update.saldo = Number(update.saldo);
    delete update.userId;
    // ✅ CIERRE-ANUAL-001: empresa titular validada contra las empresas del tenant
    if (update.empresaId !== undefined) {
      const titular = await empresaTitularValida(tenantCaja, update.empresaId);
      if (titular === false) return res.status(400).json({ error: 'La empresa titular no pertenece a tu cuenta' });
      update.empresaId = titular || null;
    }

    await ref.update(update);

    await registrarAuditoria({
      accion: 'CAJA_EDITADA', modulo: 'cajas',
      descripcion: `Caja "${doc.data().nombre}" editada`,
      usuarioId: req.adminId || req.user.uid, usuarioNombre: req.user.email,
      datos: update
    });

    res.json({ id: req.params.id, ...doc.data(), ...update });
  } catch (e) {
    console.error('PUT cajas:', e);
    res.status(500).json({ error: 'Error al actualizar caja' });
  }
});

// ─── DELETE /api/cajas/:id ────────────────────────────────────────────────────
router.delete('/:id', async (req, res) => {
  try {
    const ref = db.collection('cajas').doc(req.params.id);
    const doc = await ref.get();
    if (!doc.exists) return res.status(404).json({ error: 'Caja no encontrada' });

    const caja = doc.data();

    if (Number(caja.saldo) > 0) {
      return res.status(400).json({
        error: `Esta caja tiene ${caja.saldo} en saldo. Traslada el dinero antes de desactivarla.`
      });
    }

    const movSnap = await db.collection('movimientos')
      .where('cajaId', '==', req.params.id)
      .limit(1).get();

    if (!movSnap.empty) {
      await ref.update({ activa: false, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      await registrarAuditoria({
        accion: 'CAJA_DESACTIVADA', modulo: 'cajas',
        descripcion: `Caja "${caja.nombre}" desactivada (tiene movimientos)`,
        usuarioId: req.adminId || req.user.uid, usuarioNombre: req.user.email
      });
      return res.json({ ok: true, accion: 'desactivada', mensaje: 'Caja desactivada. Historial conservado.' });
    }

    await ref.delete();
    await registrarAuditoria({
      accion: 'CAJA_ELIMINADA', modulo: 'cajas',
      descripcion: `Caja "${caja.nombre}" eliminada físicamente (sin movimientos)`,
      usuarioId: req.adminId || req.user.uid, usuarioNombre: req.user.email
    });
    res.json({ ok: true, accion: 'eliminada', mensaje: 'Caja eliminada correctamente.' });
  } catch (e) {
    console.error('DELETE cajas:', e);
    res.status(500).json({ error: 'Error al eliminar caja' });
  }
});

// ─── ✅ OTROS-INGRESOS-001: POST /api/cajas/otro-ingreso ──────────────────────
// Registra un ingreso NO operacional a una caja (recuperación de cartera, venta
// de chatarra, reintegros...). Suma a la caja y queda en el histórico de
// movimientos con referencia OTRO_INGRESO y esNoOperacional=true, para que el
// ERI lo muestre en su línea de "no operacionales" SIN mezclarlo con las ventas.
// NO toca CxC ni el flujo de órdenes — es un movimiento puro de caja.
router.post('/otro-ingreso', async (req, res) => {
  try {
    const { cajaId, concepto, monto, nota, fecha } = req.body;
    if (!cajaId) return res.status(400).json({ error: 'Selecciona la caja destino' });
    if (!concepto || !concepto.trim()) return res.status(400).json({ error: 'El concepto es obligatorio' });
    if (!monto || Number(monto) <= 0) return res.status(400).json({ error: 'El valor debe ser mayor a cero' });

    const cajaRef = db.collection('cajas').doc(cajaId);
    const cajaDoc = await cajaRef.get();
    if (!cajaDoc.exists) return res.status(404).json({ error: 'Caja no encontrada' });

    // Aislamiento multi-tenant
    const adminId = req.adminId || req.user.uid || req.user.id;
    const caja = cajaDoc.data();
    if (caja.userId && caja.userId !== adminId) {
      return res.status(403).json({ error: 'No tienes acceso a esta caja' });
    }

    const montoNum = Number(monto);
    const fechaMov = fecha || new Date().toISOString();

    await cajaRef.update({
      saldo: Number(caja.saldo || 0) + montoNum,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    await db.collection('movimientos').add({
      userId: adminId,
      cajaId,
      tipo: 'ingreso',
      concepto: concepto.trim(),
      nota: nota || '',
      monto: montoNum,
      referencia: 'OTRO_INGRESO',      // etiqueta del movimiento en el histórico
      esNoOperacional: true,           // ✅ solo mueve caja — el ERI NO lo suma
                                       // (decisión contable: cartera ya se
                                       // reconoció al facturar; chatarra es
                                       // esporádica). Es tesorería, no resultado.
      fecha: fechaMov,
      creadoPor: req.user.email,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    });

    await registrarAuditoria({
      accion: 'OTRO_INGRESO', modulo: 'cajas',
      descripcion: `Otro ingreso ${concepto.trim()} $${montoNum} en "${caja.nombre}"`,
      usuarioId: adminId, usuarioNombre: req.user.email,
      datos: { cajaId, concepto: concepto.trim(), monto: montoNum, nota: nota || '' }
    });

    res.json({ ok: true, saldoNuevo: Number(caja.saldo || 0) + montoNum });
  } catch (e) {
    console.error('POST otro-ingreso:', e);
    res.status(500).json({ error: 'Error al registrar el ingreso' });
  }
});

// ─── POST /api/cajas/traslado ─────────────────────────────────────────────────
router.post('/traslado', async (req, res) => {
  try {
    const { cajaOrigenId, cajaDestinoId, monto, concepto } = req.body;
    if (!cajaOrigenId || !cajaDestinoId) return res.status(400).json({ error: 'Origen y destino requeridos' });
    if (!monto || Number(monto) <= 0) return res.status(400).json({ error: 'Monto inválido' });
    if (cajaOrigenId === cajaDestinoId) return res.status(400).json({ error: 'Origen y destino iguales' });

    const [origenDoc, destinoDoc] = await Promise.all([
      db.collection('cajas').doc(cajaOrigenId).get(),
      db.collection('cajas').doc(cajaDestinoId).get()
    ]);

    if (!origenDoc.exists || !destinoDoc.exists) return res.status(404).json({ error: 'Caja no encontrada' });

    const origen = origenDoc.data();
    const destino = destinoDoc.data();

    // ✅ CAJA-TRASLADO-001 · CANDADO MULTI-TENANT
    // Antes las cajas se leían por ID sin verificar el dueño: con el ID de una
    // caja de otro suscriptor se podía mover plata entre tenants. Cierra el
    // hueco señalado en la deuda técnica (ownership-validation sweep).
    const adminIdTr = req.adminId || req.user.uid;
    if (origen.userId !== adminIdTr || destino.userId !== adminIdTr) {
      return res.status(403).json({ error: 'Caja de otro suscriptor' });
    }

    const montoNum = Number(monto);

    if (Number(origen.saldo) < montoNum) {
      return res.status(400).json({ error: `Saldo insuficiente. Disponible: ${origen.saldo}` });
    }

    const batch = db.batch();
    batch.update(db.collection('cajas').doc(cajaOrigenId), {
      saldo: Number(origen.saldo) - montoNum,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    batch.update(db.collection('cajas').doc(cajaDestinoId), {
      saldo: Number(destino.saldo) + montoNum,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    await batch.commit();

    const grupoId = `TRL-${Date.now()}`;
    const ts = admin.firestore.FieldValue.serverTimestamp();
    const base = { userId: req.adminId || req.user.uid, monto: montoNum, concepto: concepto || `Traslado ${origen.nombre} → ${destino.nombre}`, grupoTraslado: grupoId, creadoPor: req.user.email, createdAt: ts };

    await Promise.all([
      db.collection('movimientos').add({ ...base, tipo: 'traslado_salida', cajaId: cajaOrigenId, cajaDestinoId }),
      db.collection('movimientos').add({ ...base, tipo: 'traslado_entrada', cajaId: cajaDestinoId, cajaOrigenId })
    ]);

    await registrarAuditoria({
      accion: 'TRASLADO_CAJAS', modulo: 'cajas',
      descripcion: `Traslado $${montoNum} de "${origen.nombre}" a "${destino.nombre}"`,
      usuarioId: req.adminId || req.user.uid, usuarioNombre: req.user.email,
      datos: { cajaOrigenId, cajaDestinoId, monto: montoNum, concepto }
    });

    res.json({ ok: true, grupoId, saldoOrigen: Number(origen.saldo) - montoNum, saldoDestino: Number(destino.saldo) + montoNum });
  } catch (e) {
    console.error('POST traslado:', e);
    res.status(500).json({ error: 'Error en traslado' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// ✅ CAJA-TRASLADO-001 — CORREGIR Y ELIMINAR UN TRASLADO ENTRE CAJAS
// ───────────────────────────────────────────────────────────────────────────────
// Problema que resuelve (caso real): se digitó $6.200 donde iban $620. El
// traslado quedaba fijo — no había endpoint de edición ni de borrado — y las
// dos cajas quedaban descuadradas hasta que alguien hacía un movimiento manual
// de ajuste, que ensucia el consolidado.
//
// Un traslado son DOS documentos en `movimientos` unidos por `grupoTraslado`:
//     · traslado_salida   en la caja ORIGEN
//     · traslado_entrada  en la caja DESTINO
// Cualquier corrección debe mover los DOS y los DOS saldos, o queda peor que
// antes. Por eso todo va dentro de runTransaction (no batch: hay que LEER los
// saldos y validar que ninguno quede negativo ANTES de escribir).
//
// PIN: matriz de _autorizacion.js → admin y tesorería.
// ═══════════════════════════════════════════════════════════════════════════════

// Carga los dos movimientos del grupo y valida que el traslado sea del tenant.
const leerParTraslado = async (tx, grupoId, adminId) => {
  const q = db.collection('movimientos')
    .where('userId', '==', adminId)
    .where('grupoTraslado', '==', grupoId);
  const snap = await tx.get(q);
  const movs = snap.docs.map(d => ({ id: d.id, ref: d.ref, ...d.data() }));
  const salida  = movs.find(m => m.tipo === 'traslado_salida');
  const entrada = movs.find(m => m.tipo === 'traslado_entrada');
  if (!salida || !entrada) return { ok: false, status: 404, error: 'Traslado no encontrado o incompleto' };
  return { ok: true, salida, entrada };
};

// ─── PUT /api/cajas/traslado/:grupoId — corregir un traslado ──────────────────
router.put('/traslado/:grupoId', async (req, res) => {
  try {
    const adminId = req.adminId || req.user.uid;
    const { monto, concepto, cajaOrigenId, cajaDestinoId, pin } = req.body;

    const verif = await verificarPin(req.user.uid || req.user.id, pin, 'editar_traslado');
    if (!verif.ok) return res.status(403).json({ error: verif.error, codigo: verif.codigo });

    const resultado = await db.runTransaction(async (tx) => {
      const par = await leerParTraslado(tx, req.params.grupoId, adminId);
      if (!par.ok) return par;
      const { salida, entrada } = par;

      const montoViejo = Number(salida.monto) || 0;
      const origenViejoId  = salida.cajaId;
      const destinoViejoId = entrada.cajaId;

      const origenNuevoId  = cajaOrigenId  || origenViejoId;
      const destinoNuevoId = cajaDestinoId || destinoViejoId;
      const montoNuevo = (monto === undefined || monto === null || monto === '')
        ? montoViejo : Number(monto);

      if (!(montoNuevo > 0)) return { ok: false, status: 400, error: 'Monto inválido' };
      if (origenNuevoId === destinoNuevoId) return { ok: false, status: 400, error: 'Origen y destino no pueden ser la misma caja' };

      // Efecto neto sobre cada caja: se REVIERTE el traslado viejo y se APLICA
      // el nuevo en la misma operación. Si origen y destino no cambian, el neto
      // es simplemente la diferencia de monto.
      const delta = {};
      const sumar = (id, v) => { delta[id] = (delta[id] || 0) + v; };
      sumar(origenViejoId,  +montoViejo);
      sumar(destinoViejoId, -montoViejo);
      sumar(origenNuevoId,  -montoNuevo);
      sumar(destinoNuevoId, +montoNuevo);

      // LEER todas las cajas involucradas antes de escribir nada.
      const ids = Object.keys(delta);
      const docs = await Promise.all(ids.map(id => tx.get(db.collection('cajas').doc(id))));
      const cajasInfo = {};
      for (let i = 0; i < ids.length; i++) {
        const d = docs[i];
        if (!d.exists) return { ok: false, status: 404, error: 'Caja no encontrada' };
        const c = d.data();
        if (c.userId !== adminId) return { ok: false, status: 403, error: 'Caja de otro suscriptor' };
        const saldoNuevo = (Number(c.saldo) || 0) + delta[ids[i]];
        if (saldoNuevo < 0) {
          return { ok: false, status: 400, error: `La corrección dejaría "${c.nombre}" en negativo (${saldoNuevo}). Revisá el monto.` };
        }
        cajasInfo[ids[i]] = { ref: d.ref, nombre: c.nombre, saldoAntes: Number(c.saldo) || 0, saldoNuevo };
      }

      // ── Escrituras ────────────────────────────────────────────────────────
      for (const id of ids) {
        if (delta[id] === 0) continue;
        tx.update(cajasInfo[id].ref, {
          saldo: cajasInfo[id].saldoNuevo,
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }

      const conceptoFinal = (concepto !== undefined && concepto !== null && String(concepto).trim() !== '')
        ? String(concepto).trim()
        : (salida.concepto || '');

      // El historial vive en el movimiento: nunca se pierde el valor original.
      const entradaHistorial = {
        montoAntes: montoViejo, montoDespues: montoNuevo,
        cajaOrigenAntes: origenViejoId, cajaOrigenDespues: origenNuevoId,
        cajaDestinoAntes: destinoViejoId, cajaDestinoDespues: destinoNuevoId,
        conceptoAntes: salida.concepto || '', conceptoDespues: conceptoFinal,
        editadoPor: req.user.email, editadoEn: new Date().toISOString()
      };

      tx.update(salida.ref, {
        monto: montoNuevo, concepto: conceptoFinal,
        cajaId: origenNuevoId, cajaDestinoId: destinoNuevoId,
        editado: true,
        historialEdiciones: admin.firestore.FieldValue.arrayUnion(entradaHistorial),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      tx.update(entrada.ref, {
        monto: montoNuevo, concepto: conceptoFinal,
        cajaId: destinoNuevoId, cajaOrigenId: origenNuevoId,
        editado: true,
        historialEdiciones: admin.firestore.FieldValue.arrayUnion(entradaHistorial),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });

      return {
        ok: true, montoViejo, montoNuevo, conceptoFinal,
        origenNombre: cajasInfo[origenNuevoId].nombre,
        destinoNombre: cajasInfo[destinoNuevoId].nombre,
        saldos: Object.keys(cajasInfo).map(id => ({
          cajaId: id, nombre: cajasInfo[id].nombre,
          saldoAntes: cajasInfo[id].saldoAntes, saldoNuevo: cajasInfo[id].saldoNuevo
        }))
      };
    });

    if (!resultado.ok) return res.status(resultado.status || 400).json({ error: resultado.error });

    await registrarAuditoria({
      accion: 'TRASLADO_CORREGIDO', modulo: 'cajas',
      descripcion: `Traslado ${req.params.grupoId} corregido: $${resultado.montoViejo} → $${resultado.montoNuevo} ` +
                   `("${resultado.origenNombre}" → "${resultado.destinoNombre}") por ${req.user.email}`,
      usuarioId: adminId, usuarioNombre: req.user.email, documento: req.params.grupoId,
      datos: {
        grupoTraslado: req.params.grupoId,
        montoAntes: resultado.montoViejo, montoDespues: resultado.montoNuevo,
        concepto: resultado.conceptoFinal, saldos: resultado.saldos
      }
    });

    res.json({ ok: true, grupoId: req.params.grupoId, monto: resultado.montoNuevo, saldos: resultado.saldos });
  } catch (e) {
    console.error('PUT traslado:', e);
    res.status(500).json({ error: 'Error al corregir el traslado' });
  }
});

// ─── DELETE /api/cajas/traslado/:grupoId — eliminar un traslado ───────────────
// Borra los DOS movimientos y devuelve los saldos como estaban. Los documentos
// desaparecen de la pantalla, pero el traslado completo (montos, cajas, quién y
// cuándo) queda registrado en `audit_logs`: la constancia no se pierde.
router.delete('/traslado/:grupoId', async (req, res) => {
  try {
    const adminId = req.adminId || req.user.uid;
    // DELETE no lleva body en todos los clientes: se acepta pin por body o query.
    const pin = (req.body && req.body.pin) || req.query.pin;
    const motivo = ((req.body && req.body.motivo) || req.query.motivo || '').toString().trim();

    const verif = await verificarPin(req.user.uid || req.user.id, pin, 'eliminar_traslado');
    if (!verif.ok) return res.status(403).json({ error: verif.error, codigo: verif.codigo });

    const resultado = await db.runTransaction(async (tx) => {
      const par = await leerParTraslado(tx, req.params.grupoId, adminId);
      if (!par.ok) return par;
      const { salida, entrada } = par;

      const montoViejo = Number(salida.monto) || 0;
      const origenId  = salida.cajaId;
      const destinoId = entrada.cajaId;

      const [origenDoc, destinoDoc] = await Promise.all([
        tx.get(db.collection('cajas').doc(origenId)),
        tx.get(db.collection('cajas').doc(destinoId))
      ]);
      if (!origenDoc.exists || !destinoDoc.exists) return { ok: false, status: 404, error: 'Caja no encontrada' };
      const origen = origenDoc.data();
      const destino = destinoDoc.data();
      if (origen.userId !== adminId || destino.userId !== adminId) {
        return { ok: false, status: 403, error: 'Caja de otro suscriptor' };
      }

      // Revertir: el dinero vuelve al origen y sale del destino.
      const saldoDestinoNuevo = (Number(destino.saldo) || 0) - montoViejo;
      if (saldoDestinoNuevo < 0) {
        return { ok: false, status: 400, error: `No se puede eliminar: "${destino.nombre}" quedaría en negativo. Esa plata ya se usó — corregí el traslado en vez de eliminarlo.` };
      }

      tx.update(origenDoc.ref,  { saldo: (Number(origen.saldo) || 0) + montoViejo, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      tx.update(destinoDoc.ref, { saldo: saldoDestinoNuevo,                        updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      tx.delete(salida.ref);
      tx.delete(entrada.ref);

      return {
        ok: true, monto: montoViejo,
        origenNombre: origen.nombre, destinoNombre: destino.nombre,
        concepto: salida.concepto || '', fechaOriginal: salida.createdAt || null,
        creadoPor: salida.creadoPor || ''
      };
    });

    if (!resultado.ok) return res.status(resultado.status || 400).json({ error: resultado.error });

    await registrarAuditoria({
      accion: 'TRASLADO_ELIMINADO', modulo: 'cajas',
      descripcion: `Traslado ${req.params.grupoId} ELIMINADO por ${req.user.email}: $${resultado.monto} de ` +
                   `"${resultado.origenNombre}" a "${resultado.destinoNombre}"` + (motivo ? ` · Motivo: ${motivo}` : ''),
      usuarioId: adminId, usuarioNombre: req.user.email, documento: req.params.grupoId,
      datos: {
        grupoTraslado: req.params.grupoId, monto: resultado.monto,
        origen: resultado.origenNombre, destino: resultado.destinoNombre,
        concepto: resultado.concepto, creadoOriginalmentePor: resultado.creadoPor, motivo
      }
    });

    res.json({ ok: true, grupoId: req.params.grupoId, monto: resultado.monto });
  } catch (e) {
    console.error('DELETE traslado:', e);
    res.status(500).json({ error: 'Error al eliminar el traslado' });
  }
});

// ─── GET /api/cajas/movimientos/todos ─────────────────────────────────────────
router.get('/movimientos/todos', async (req, res) => {
  try {
    // Opción A: un no-admin solo ve los movimientos de sus cajas propias.
    let cajasPropiasIds = null;
    if (!ROLES_VEN_TODO.includes(req.user?.role)) {
      const snapC = await db.collection('cajas').where('userId', '==', req.adminId || req.user.uid).get();
      cajasPropiasIds = snapC.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .filter(c => esCajaEfectivo(c) && esCajaPropia(c, req.user))
        .map(c => c.id);
    }
    const snap = await db.collection('movimientos')
      .where('userId', '==', req.adminId || req.user.uid)
      .orderBy('createdAt', 'desc')
      .limit(200)
      .get();
    let movsTodos = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (cajasPropiasIds) movsTodos = movsTodos.filter(m => cajasPropiasIds.includes(m.cajaId));
    res.json(movsTodos);
  } catch (e) {
    console.error('GET movimientos:', e);
    try {
      const snap2 = await db.collection('movimientos')
        .where('userId', '==', req.adminId || req.user.uid)
        .limit(200)
        .get();
      let docs = snap2.docs.map(d => ({ id: d.id, ...d.data() }));
      if (cajasPropiasIds) docs = docs.filter(m => cajasPropiasIds.includes(m.cajaId));
      docs.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
      res.json(docs);
    } catch (e2) {
      res.status(500).json({ error: 'Error al obtener movimientos' });
    }
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// ✅ FIX CAJA-002: MOVIMIENTOS HUÉRFANOS (dinero registrado sin caja destino)
// ───────────────────────────────────────────────────────────────────────────────
// Cuando un pago se registró sin caja mapeada, el movimiento quedaba con
// cajaId 'sin_asignar' e INVISIBLE en todas las pantallas: el dinero existía
// pero el sistema lo perdía de vista (caso real OS-0187). Estos endpoints lo
// hacen visible y permiten al admin asignarlo a la caja correcta, con candado
// anti-doble-suma: si el dinero de esa orden ya entró por otra vía (cuadre),
// el movimiento se marca duplicado y NO se suma dos veces.
// ═══════════════════════════════════════════════════════════════════════════════
router.get('/movimientos/sin-asignar', async (req, res) => {
  try {
    // Solo admin gestiona dinero huérfano
    if (!ROLES_VEN_TODO.includes(req.user?.role)) return res.json([]);
    const snap = await db.collection('movimientos')
      .where('userId', '==', req.adminId || req.user.uid)
      .where('cajaId', '==', 'sin_asignar')
      .get();
    const movs = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(m => m.resuelto !== true && m.anulado !== true);
    movs.sort((a, b) =>
      (b.createdAt?.seconds || b.createdAt?._seconds || 0) -
      (a.createdAt?.seconds || a.createdAt?._seconds || 0));
    res.json(movs);
  } catch (e) {
    console.error('GET movimientos/sin-asignar:', e);
    res.status(500).json({ error: 'Error al obtener movimientos sin asignar' });
  }
});

router.put('/movimientos/:id/asignar', async (req, res) => {
  try {
    if (req.user?.role !== 'admin') {
      return res.status(403).json({ error: 'Solo el administrador puede asignar movimientos huérfanos a una caja' });
    }
    const { cajaId } = req.body;
    if (!cajaId) return res.status(400).json({ error: 'cajaId requerido' });
    const adminId = req.adminId || req.user.uid;

    const cajaRef = db.collection('cajas').doc(cajaId);
    const movRef = db.collection('movimientos').doc(req.params.id);

    const resultado = await db.runTransaction(async (tx) => {
      const [cajaDoc, movDoc] = await Promise.all([tx.get(cajaRef), tx.get(movRef)]);
      if (!cajaDoc.exists || cajaDoc.data().userId !== adminId) {
        return { ok: false, status: 404, error: 'Caja no encontrada o de otro suscriptor' };
      }
      if (!movDoc.exists || movDoc.data().userId !== adminId) {
        return { ok: false, status: 404, error: 'Movimiento no encontrado' };
      }
      const mov = movDoc.data();
      if (mov.cajaId !== 'sin_asignar' || mov.resuelto === true) {
        return { ok: false, status: 409, error: 'Este movimiento ya fue asignado o resuelto' };
      }

      // Candado anti-doble-suma: si la orden ya tiene el dinero en caja
      // (entró por cuadre u otra vía), NO se suma de nuevo — se archiva.
      if (mov.ordenId) {
        const ordenDoc = await tx.get(db.collection('orders').doc(mov.ordenId));
        if (ordenDoc.exists && ordenDoc.data().dineroEnCaja === true) {
          tx.update(movRef, {
            resuelto: true,
            resolucion: 'duplicado_no_sumado',
            resueltoPor: req.user.email,
            resueltoEn: new Date().toISOString(),
            updatedAt: admin.firestore.FieldValue.serverTimestamp()
          });
          return { ok: true, duplicado: true };
        }
        // La orden aún no tiene el dinero en caja: se marca ahora (mismo
        // efecto del candado de registrarIngresoEnCaja).
        if (ordenDoc.exists) {
          tx.update(ordenDoc.ref, {
            dineroEnCaja: true,
            dineroEnCajaFecha: new Date().toISOString(),
            dineroEnCajaPor: req.user.email
          });
        }
      }

      const monto = Number(mov.monto) || 0;
      tx.update(cajaRef, {
        saldo: admin.firestore.FieldValue.increment(mov.tipo === 'egreso' ? -monto : monto),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      tx.update(movRef, {
        cajaId,
        cajaNombre: cajaDoc.data().nombre || '',
        pendienteAsignar: false,
        resuelto: true,
        resolucion: 'asignado_a_caja',
        resueltoPor: req.user.email,
        resueltoEn: new Date().toISOString(),
        updatedAt: admin.firestore.FieldValue.serverTimestamp()
      });
      return { ok: true, duplicado: false, monto, cajaNombre: cajaDoc.data().nombre || '' };
    });

    if (!resultado.ok) return res.status(resultado.status).json({ error: resultado.error });

    await registrarAuditoria({
      accion: resultado.duplicado ? 'MOV_HUERFANO_DUPLICADO' : 'MOV_HUERFANO_ASIGNADO',
      modulo: 'caja',
      descripcion: resultado.duplicado
        ? `${req.user.email} archivó movimiento huérfano ${req.params.id} (el dinero ya estaba en caja — no se duplicó)`
        : `${req.user.email} asignó movimiento huérfano ${req.params.id} a caja "${resultado.cajaNombre}" por $${(resultado.monto || 0).toLocaleString('es-CO')}`,
      usuarioId: req.user.uid || req.user.id,
      usuarioEmail: req.user.email
    });

    res.json(resultado);
  } catch (e) {
    console.error('PUT movimientos/asignar:', e);
    res.status(500).json({ error: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// GET /api/cajas/cierre-diario?fecha=YYYY-MM-DD  (Ola 3 — Cuadre diario)
// ───────────────────────────────────────────────────────────────────────────────
// Consolidado COMBINADO de todas las cajas del suscriptor para un día
// (horario Colombia). La continuidad de saldos es matemática, no un dato
// suelto: saldoFinalDía = saldoActual − movimientosPosteriores, y
// saldoInicialDía = saldoFinalDía − netoDelDía. Así el saldo inicial de hoy
// SIEMPRE es exactamente el saldo final de ayer.
// Acceso: admin y tesorería. Si no es admin, los saldos de cuentas de banco
// viajan reservados (regla: saldos bancarios solo admin) aunque los
// movimientos del día sí se reportan.
// ═══════════════════════════════════════════════════════════════════════════════
router.get('/cierre-diario', async (req, res) => {
  try {
    const role = req.user?.role;
    // Ola 3 (ajuste): el cuadre lo genera cualquier usuario con acceso al
    // módulo Caja (regla de negocio: quien opera la caja cierra su día).
    // La protección de lo sensible no está aquí sino abajo: los saldos de
    // cuentas bancarias SOLO viajan para el admin — para todos los demás
    // salen reservados, en pantalla y en el documento impreso.
    const userId = req.adminId || req.user.uid;
    const fecha = (req.query.fecha || '').trim() || new Date(Date.now() - 5 * 3600000).toISOString().split('T')[0];
    const cajaIdFiltro = (req.query.cajaId || '').trim(); // '' = consolidado (todas)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
      return res.status(400).json({ error: 'Fecha inválida. Formato: YYYY-MM-DD' });
    }
    // Ventana del día en horario Colombia (UTC-5)
    const iniDia = Date.parse(`${fecha}T05:00:00.000Z`);
    const finDia = iniDia + 24 * 3600000;

    const msDe = (x) => {
      if (!x) return 0;
      if (typeof x.toMillis === 'function') return x.toMillis();
      if (x.seconds) return x.seconds * 1000;
      const t = Date.parse(x);
      return isNaN(t) ? 0 : t;
    };
    const horaCO = (ms) => new Date(ms).toLocaleTimeString('es-CO', { hour: '2-digit', minute: '2-digit', timeZone: 'America/Bogota' });
    const esEntrada = (t) => ['ingreso', 'traslado_entrada'].includes(t);

    // ── Cargar datos del tenant (filtros de fecha EN MEMORIA — regla del
    //    proyecto: sin índices compuestos) ──────────────────────────────────
    // ✅ PAGO-CUADRE-005: el cálculo de saldoFinalDia/movsPosteriores necesita
    // TODOS los movimientos desde el día de interés hacia ADELANTE (para
    // restarlos del saldo actual) — acotar la query por fecha rompería ese
    // cálculo si se acota mal. Por seguridad, en vez de filtrar por fecha en
    // la query, se sube el límite (5000 → 20000) y se advierte si se alcanza,
    // dejando la optimización con índice compuesto para una iteración futura.
    const LIMITE_MOVS = 20000;
    const [snapCajas, snapMovs, snapOrders, snapEgresos] = await Promise.all([
      db.collection('cajas').where('userId', '==', userId).get(),
      db.collection('movimientos').where('userId', '==', userId).limit(LIMITE_MOVS).get(),
      db.collection('orders').where('adminId', '==', userId).limit(4000).get(),
      db.collection('egresos').where('userId', '==', userId).limit(3000).get(),
    ]);
    if (snapMovs.size >= LIMITE_MOVS) {
      console.warn(`PAGO-CUADRE-005: cierre-diario alcanzó el límite de ${LIMITE_MOVS} movimientos para userId=${userId} — posible truncamiento silencioso, considerar índice compuesto por fecha`);
    }

    let cajas = snapCajas.docs.map(d => ({ id: d.id, ...d.data() })).filter(c => c.activa !== false);

    // ── SELECTOR DE CAJA (feedback del primer cuadre real) ────────────────
    // Quien opera un punto de venta cuadra SU caja, no un consolidado.
    //  - cajaId presente  → cuadre INDIVIDUAL de esa caja.
    //  - sin cajaId       → CONSOLIDADO de todo el negocio (solo admin).
    // No-admin: solo puede cuadrar una caja de efectivo donde sea responsable.
    const esAdminRol = ROLES_VEN_TODO.includes(role);
    const modoIndividual = !!cajaIdFiltro;
    if (modoIndividual) {
      const cajaSel = cajas.find(c => c.id === cajaIdFiltro);
      if (!cajaSel) return res.status(404).json({ error: 'Caja no encontrada' });
      if (!esAdminRol && !(esCajaEfectivo(cajaSel) && esCajaPropia(cajaSel, req.user))) {
        return res.status(403).json({ error: 'Solo puedes cuadrar una caja de efectivo donde seas el responsable' });
      }
      cajas = [cajaSel];
    } else if (!esAdminRol) {
      return res.status(403).json({ error: 'El cuadre consolidado es solo para el administrador. Selecciona tu caja.' });
    }
    const movs = snapMovs.docs.map(d => ({ id: d.id, ...d.data(), _ms: 0 }))
      .map(m => ({ ...m, _ms: msDe(m.createdAt) || msDe(m.fecha) }));

    // ── Saldos por caja con continuidad matemática ────────────────────────
    const cajasReporte = cajas.map(c => {
      const movsCaja = movs.filter(m => m.cajaId === c.id);
      const neto = (lista) => lista.reduce((a, m) => a + (esEntrada(m.tipo) ? 1 : -1) * (Number(m.monto) || 0), 0);

      const movsDia = movsCaja.filter(m => m._ms >= iniDia && m._ms < finDia);
      const movsPosteriores = movsCaja.filter(m => m._ms >= finDia);

      const saldoFinalDia = (Number(c.saldo) || 0) - neto(movsPosteriores);
      const netoDia = neto(movsDia);
      const saldoInicialDia = saldoFinalDia - netoDia; // = saldo final del día anterior

      const suma = (tipos) => movsDia.filter(m => tipos.includes(m.tipo)).reduce((a, m) => a + (Number(m.monto) || 0), 0);

      return {
        id: c.id, nombre: c.nombre, tipo: c.tipo || 'Efectivo',
        responsable: c.responsable || '',
        esBanco: !esCajaEfectivo(c),
        saldoInicial: saldoInicialDia,
        ingresos: suma(['ingreso']),
        egresos: suma(['egreso']),
        trasladosEntrada: suma(['traslado_entrada']),
        trasladosSalida: suma(['traslado_salida']),
        saldoFinal: saldoFinalDia,
        movimientosDia: movsDia.length,
      };
    });

    // ── Detalle de movimientos del día (todas las cajas) ──────────────────
    const nombreCaja = (id) => (cajas.find(c => c.id === id)?.nombre) || '—';
    const movimientosDia = movs
      .filter(m => m._ms >= iniDia && m._ms < finDia)
      .filter(m => !modoIndividual || m.cajaId === cajaIdFiltro)
      .sort((a, b) => a._ms - b._ms)
      .map(m => ({
        hora: horaCO(m._ms), caja: nombreCaja(m.cajaId), tipo: m.tipo,
        concepto: m.concepto || '', referencia: m.referencia || '',
        creadoPor: m.creadoPor || '', monto: Number(m.monto) || 0,
        entrada: esEntrada(m.tipo),
      }));

    // ── CxC del día ───────────────────────────────────────────────────────
    const ordersData = snapOrders.docs.map(d => ({ id: d.id, ...d.data() }));
    const pasoACxCHoy = (o) => (o.historialEstados || []).some(h => h.estado === 'cxc' && msDe(h.fecha) >= iniDia && msDe(h.fecha) < finDia);
    const cxcNuevas = ordersData.filter(pasoACxCHoy).map(o => ({
      numeroOrden: o.numeroOrden, clienteNombre: o.clienteNombre || '',
      monto: (Number(o.total) || 0) - (Number(o.montoPagado) || 0) || (Number(o.total) || 0),
    }));
    const tuvoCxC = (o) => (o.historialEstados || []).some(h => h.estado === 'cxc');
    const cxcCobradas = ordersData
      .filter(o => tuvoCxC(o) && o.pagado && msDe(o.fechaPago) >= iniDia && msDe(o.fechaPago) < finDia)
      .map(o => ({ numeroOrden: o.numeroOrden, clienteNombre: o.clienteNombre || '', monto: Number(o.montoPagado) || Number(o.total) || 0 }));

    // ── CxP / Egresos del día ─────────────────────────────────────────────
    const egresosData = snapEgresos.docs.map(d => ({ id: d.id, ...d.data() }));
    const totalEgreso = (e) => Number(e.totalPagar) || Number(e.monto) || 0;
    const cxpNuevas = egresosData
      .filter(e => e.estado === 'PENDIENTE' && msDe(e.fecha || e.createdAt) >= iniDia && msDe(e.fecha || e.createdAt) < finDia)
      .map(e => ({ numero: e.numero || e.id, proveedor: e.proveedor || '', concepto: e.concepto || e.categoria || '', monto: totalEgreso(e) }));
    const egresosPagadosHoy = egresosData
      .filter(e => e.estado === 'PAGADO' && msDe(e.fechaPago || e.fecha) >= iniDia && msDe(e.fechaPago || e.fecha) < finDia)
      .map(e => ({ numero: e.numero || e.id, proveedor: e.proveedor || '', concepto: e.concepto || e.categoria || '', formaPago: e.formaPago || '', monto: totalEgreso(e) }));

    // ── Reserva de saldos para no-admin (todo lo que no sea su efectivo) ──
    const cajasFinal = cajasReporte.map(c => (!esAdminRol && c.esBanco)
      ? { ...c, saldoInicial: null, saldoFinal: null, saldoReservado: true }
      : c);

    const sumar = (arr, k) => arr.reduce((a, x) => a + (Number(x[k]) || 0), 0);
    const cajasVisibles = cajasFinal.filter(c => c.saldoInicial !== null);

    // ── PAGO-CUADRE-005: dinero real que aún no aparece en ninguna caja ────
    // (a) pagos electrónicos virtuales aún sin validar — el dinero llegó al
    //     banco pero la orden sigue pendiente de aprobación.
    // (b) movimientos de caja creados sin poder resolver una caja destino
    //     (cajaId:'sin_asignar') — ya están en `movs` pero el cierre normal
    //     los descarta porque se filtra por caja real (movs.filter(cajaId===c.id)).
    // Cada bloque va en su propio try/catch: si uno falla, no debe tumbar el
    // resto del cuadre (que ya se calculó arriba).
    let pagosVirtualesPendientes = [];
    let totalPagosVirtualesPendientes = 0;
    try {
      const snapPagosPendientes = await db.collection('orders')
        .where('adminId', '==', userId)
        .where('pagoVirtualPendienteValidar', '==', true)
        .get();
      // ✅ PAGO-CUADRE-006: el aviso de Caja leía el flag crudo
      // `pagoVirtualPendienteValidar`, pero la lista donde se valida (Órdenes /
      // Tesorería) usa el predicado `pagoPendienteValidacion`, que descarta
      // órdenes anuladas, ya validadas, rechazadas o cuyo pago ya no es
      // electrónico. Si una orden quedaba con el flag viejo, Caja la mostraba
      // para siempre y en Órdenes no aparecía para validarla. Mismo criterio
      // en todo el sistema.
      const { pagoPendienteValidacion } = require('../services/validacionPagos');
      pagosVirtualesPendientes = snapPagosPendientes.docs
        .filter(d => pagoPendienteValidacion(d.data()))
        .map(d => {
        const o = d.data();
        return {
          ordenId: d.id,
          numeroOrden: o.numeroOrden || '',
          clienteNombre: o.clienteNombre || '',
          monto: Number(o.total) || 0,
          formaPago: o.formaPago || '',
          fecha: o.fechaCreacion || o.createdAt || null,
        };
      });
      totalPagosVirtualesPendientes = sumar(pagosVirtualesPendientes, 'monto');
    } catch (ePagosPendientes) {
      console.error('PAGO-CUADRE-005: error consultando pagosVirtualesPendientes:', ePagosPendientes);
      pagosVirtualesPendientes = [];
      totalPagosVirtualesPendientes = 0;
    }

    let movimientosSinAsignar = [];
    let totalSinAsignar = 0;
    try {
      movimientosSinAsignar = movs
        .filter(m => m.cajaId === 'sin_asignar' && m.anulado !== true)
        .map(m => ({
          id: m.id, concepto: m.concepto || '', referencia: m.referencia || '',
          ordenId: m.ordenId || null, formaPago: m.formaPago || '',
          monto: Number(m.monto) || 0,
          fecha: m._ms ? new Date(m._ms).toISOString() : null,
        }));
      totalSinAsignar = sumar(movimientosSinAsignar, 'monto');
    } catch (eSinAsignar) {
      console.error('PAGO-CUADRE-005: error calculando movimientosSinAsignar:', eSinAsignar);
      movimientosSinAsignar = [];
      totalSinAsignar = 0;
    }

    res.json({
      fecha,
      modo: modoIndividual ? 'individual' : 'consolidado',
      cajaNombre: modoIndividual ? (cajas[0]?.nombre || '') : '',
      generadoPor: req.user.nombre || req.user.email,
      generadoEn: new Date().toISOString(),
      rol: role,
      cajas: cajasFinal,
      totales: {
        saldoInicial: sumar(cajasVisibles, 'saldoInicial'),
        ingresos: sumar(cajasFinal, 'ingresos'),
        egresos: sumar(cajasFinal, 'egresos'),
        saldoFinal: sumar(cajasVisibles, 'saldoFinal'),
        saldosReservados: cajasFinal.some(c => c.saldoReservado),
      },
      movimientosDia,
      // CxC y CxP son del NEGOCIO, no de una caja → solo en el consolidado.
      cxc: modoIndividual ? null : { nuevas: cxcNuevas, totalNuevas: sumar(cxcNuevas, 'monto'), cobradas: cxcCobradas, totalCobradas: sumar(cxcCobradas, 'monto') },
      cxp: modoIndividual ? null : { nuevas: cxpNuevas, totalNuevas: sumar(cxpNuevas, 'monto'), pagadasHoy: egresosPagadosHoy, totalPagadasHoy: sumar(egresosPagadosHoy, 'monto') },
      // ✅ PAGO-CUADRE-005: dinero real aún invisible en el cuadre (ver arriba).
      pagosVirtualesPendientes,
      totalPagosVirtualesPendientes,
      movimientosSinAsignar,
      totalSinAsignar,
    });
  } catch (e) {
    console.error('GET cierre-diario:', e);
    res.status(500).json({ error: 'Error generando el cuadre diario', detalle: e.message });
  }
});

// ─── GET /api/cajas/:id ───────────────────────────────────────────────────────
router.get('/:id', async (req, res) => {
  try {
    const doc = await db.collection('cajas').doc(req.params.id).get();
    if (!doc.exists) return res.status(404).json({ error: 'Caja no encontrada' });
    const [cajaUnica] = aplicarVisibilidadCajas([{ id: doc.id, ...doc.data() }], req.user);
    res.json(cajaUnica);
  } catch (e) {
    res.status(500).json({ error: 'Error al obtener caja' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// POST /api/cajas/ingresos — CTRL-005
// CRÍTICO: Cuando ingresa dinero, marca orden como PAGADA
// ═══════════════════════════════════════════════════════════════════════════════

router.post('/ingresos', authenticate, validarTenant('cajas'), async (req, res) => {
  try {
    const { cajaId, concepto, monto, metodoPago, ordenIds = [], mensajeroId, comprobante } = req.body;
    
    if (!cajaId) return res.status(400).json({ error: 'Caja requerida' });
    if (!monto || Number(monto) <= 0) return res.status(400).json({ error: 'Monto inválido' });
    if (!metodoPago) return res.status(400).json({ error: 'Método de pago requerido' });
    
    const cajaDoc = await db.collection('cajas').doc(cajaId).get();
    if (!cajaDoc.exists) return res.status(404).json({ error: 'Caja no encontrada' });
    
    const montoNum = Number(monto);
    
    let ordenesActualizadas = [];
    if (ordenIds && ordenIds.length > 0) {
      const batch = db.batch();
      
      for (const ordenId of ordenIds) {
        const ordenDoc = await db.collection('orders').doc(ordenId).get();
        if (!ordenDoc.exists) continue;
        
        const orden = ordenDoc.data();
        
        if (orden.adminId !== (req.adminId || req.user.uid)) {
          return res.status(403).json({ error: 'No tienes acceso a esa orden' });
        }
        
        let estadoPago = 'PAGADA';
        let comprobantePago = null;
        
        if (metodoPago === 'TRANSFERENCIA') {
          estadoPago = 'PAGADA_PENDIENTE_VERIFICACION';
          comprobantePago = comprobante || null;
        }
        
        batch.update(db.collection('orders').doc(ordenId), {
          cxcSaldo: 0,
          cxcEstado: estadoPago,
          fechaPago: admin.firestore.FieldValue.serverTimestamp(),
          metodoPago,
          comprobantePago,
          pagadoPor: req.user.email,
          pagadoPorId: req.adminId || req.user.uid
        });
        
        ordenesActualizadas.push({
          ordenId,
          numero: orden.numero || orden.numeroOrden,
          estado: estadoPago
        });
      }
      
      await batch.commit();
    }
    
    const referencia = ordenIds?.length > 0 
      ? `RECAUDO-${ordenIds.join(',')}\n${metodoPago}`
      : concepto;
    
    const movimiento = {
      userId: req.adminId || req.user.uid,
      adminId: req.adminId || req.user.uid,
      cajaId,
      tipo: 'ingreso',
      concepto: concepto || 'Ingreso cliente',
      monto: montoNum,
      metodoPago,
      referencia,
      ordenIds: ordenIds || [],
      mensajeroId: mensajeroId || null,
      comprobante: comprobante || null,
      creadoPor: req.user.email,
      createdAt: admin.firestore.FieldValue.serverTimestamp()
    };
    
    const movRef = await db.collection('movimientos').add(movimiento);
    
    const nuevoSaldo = Number(cajaDoc.data().saldo) + montoNum;
    await db.collection('cajas').doc(cajaId).update({
      saldo: nuevoSaldo,
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });
    
    await registrarAuditoria({
      accion: 'INGRESO_CAJA',
      modulo: 'cajas',
      descripcion: `Ingreso $${montoNum} (${metodoPago}) - ${ordenesActualizadas.length} órdenes pagadas`,
      usuarioId: req.adminId || req.user.uid,
      usuarioNombre: req.user.email,
      datos: { cajaId, monto: montoNum, metodoPago, ordenesActualizadas, mensajeroId }
    });
    
    res.status(201).json({
      ok: true,
      movimientoId: movRef.id,
      nuevoSaldo,
      ordenesActualizadas,
      mensaje: `Ingreso registrado. ${ordenesActualizadas.length} órdenes marcadas como pagadas`
    });
    
  } catch (e) {
    console.error('POST ingresos error:', e);
    res.status(500).json({ error: 'Error al registrar ingreso', detalle: e.message });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// GET /api/cajas/movimientos/exportar — CTRL-005
// Exporta SOLO las fechas seleccionadas (no 3 años de histórico)
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/movimientos/exportar', authenticate, async (req, res) => {
  try {
    const { fechaDesde, fechaHasta, cajaId } = req.query;
    
    if (!fechaDesde || !fechaHasta) {
      return res.status(400).json({ error: 'fechaDesde y fechaHasta requeridas' });
    }
    
    const desde = new Date(fechaDesde);
    const hasta = new Date(fechaHasta);
    hasta.setHours(23, 59, 59, 999);
    
    if (desde > hasta) {
      return res.status(400).json({ error: 'fechaDesde no puede ser mayor a fechaHasta' });
    }
    
    let query = db.collection('movimientos')
      .where('userId', '==', req.adminId || req.user.uid);
    
    if (cajaId) {
      query = query.where('cajaId', '==', cajaId);
    }
    
    const snap = await query.get();
    
    const movimientos = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(m => {
        const fecha = m.createdAt?.toDate?.() || new Date(m.createdAt);
        return fecha >= desde && fecha <= hasta;
      })
      .sort((a, b) => {
        const fechaA = a.createdAt?.toDate?.() || new Date(a.createdAt);
        const fechaB = b.createdAt?.toDate?.() || new Date(b.createdAt);
        return fechaB - fechaA;
      });
    
    if (movimientos.length === 0) {
      return res.json({
        ok: true,
        movimientos: [],
        totalRegistros: 0,
        totalMonto: 0,
        periodo: `${fechaDesde} a ${fechaHasta}`
      });
    }
    
    const totalMonto = movimientos.reduce((sum, m) => {
      const cantidad = Number(m.monto) || 0;
      return m.tipo === 'ingreso' ? sum + cantidad : sum - cantidad;
    }, 0);
    
    const datosExportar = movimientos.map(m => ({
      FECHA: m.createdAt?.toDate?.()?.toLocaleDateString() || new Date(m.createdAt).toLocaleDateString(),
      CONCEPTO: m.concepto,
      CAJA: m.cajaId,
      TIPO: m.tipo,
      MONTO: m.monto,
      REFERENCIA: m.referencia || '',
      'MÉTODO PAGO': m.metodoPago || '',
      'ORDEN IDS': m.ordenIds?.join(',') || '',
      'CREADO POR': m.creadoPor
    }));
    
    res.json({
      ok: true,
      movimientos: datosExportar,
      totalRegistros: movimientos.length,
      totalMonto,
      periodo: `${fechaDesde} a ${fechaHasta}`,
      descargaDisponible: true
    });
    
  } catch (e) {
    console.error('GET exportar error:', e);
    res.status(500).json({ error: 'Error al exportar', detalle: e.message });
  }
});

module.exports = router;