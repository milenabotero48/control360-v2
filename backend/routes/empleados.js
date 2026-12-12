// ═══════════════════════════════════════════════════════════════════════════════
// empleados.js — Maestro de empleados, provisiones de prestaciones y nómina
// ─────────────────────────────────────────────────────────────────────────────
// NOMINA-PROVISIONES-001
//
// EL PROBLEMA QUE RESUELVE
// ------------------------
// El ERI de julio 2026 mostraba $15.440.975 de nómina. Ese número incluía
// pagos y seguridad social, pero NO las prestaciones sociales causadas:
// faltaban entre $2,5 y $2,8 millones MENSUALES ($30–34 millones al año).
//
// Además, los anticipos de nómina se registraban como GASTO. Eso está mal por
// partida doble:
//   1. Un anticipo no es gasto, es una cuenta por cobrar al empleado.
//   2. Si después se registra el salario completo, el gasto se duplica.
//
// ESTE MÓDULO ARREGLA LAS DOS COSAS:
//   · Genera provisiones mensuales de prestaciones → gasto + PASIVO
//   · Cruza los anticipos contra la nómina del período → sin duplicar
//
// COLECCIONES
//   empleados               · maestro
//   provisiones_prestaciones · una por empleado/mes, es el pasivo acumulado
//   egresos                  · el comprobante de nómina se crea aquí (reusa el módulo)
// ═══════════════════════════════════════════════════════════════════════════════

const express = require('express');
const router = express.Router();
const { db, admin } = require('../config/firebase');
const { verificarPin } = require('./_autorizacion');
const N = require('../services/nominaColombia');
// ✅ NOMINA-PASIVO-001: el saldo del pasivo (causado − pagado) se calcula en un
// solo lugar y lo comparten esta ruta, prestaciones.js y el ERI.
const PL = require('../services/pasivoLaboral');
const AP = require('../services/anticipoPrima'); // ✅ PRIMA-LEGAL-001

const resolverAdminId = (req) => req.adminId || req.user?.uid || req.user?.id || null;
const hoyCO = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
const fmt = n => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(n || 0);

const norm = (s) => String(s || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();


// ✅ NOMINA-INTERESES-001
// Cesantías ya causadas en el año por empleado, hasta el mes anterior al que se
// está calculando. Con ese dato los intereses salen EXACTOS aunque el salario
// haya cambiado; sin él se estiman con la base del mes.
const cesantiasAcumuladasPorEmpleado = (provisiones, anio, mes) => {
  const acum = {};
  for (const p of provisiones) {
    if (p.revertida === true) continue;
    if (Number(p.anio) !== anio) continue;
    if (Number(p.mes) >= mes) continue;   // solo meses ANTERIORES
    const v = Number(p.prestaciones?.cesantias?.valor) || 0;
    acum[p.empleadoId] = (acum[p.empleadoId] || 0) + v;
  }
  return acum;
};

const registrarAuditoria = async (datos) => {
  try {
    await db.collection('audit_logs').add({
      ...datos,
      timestamp: admin.firestore.FieldValue.serverTimestamp(),
      fecha: new Date().toISOString()
    });
  } catch (e) { console.error('Auditoría empleados:', e); }
};

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/empleados/config — catálogos para la UI
// ─────────────────────────────────────────────────────────────────────────────
// Se expone el motor de cálculo al frontend para que la pantalla explique los
// porcentajes en vez de mostrarlos como números mágicos.
// ═════════════════════════════════════════════════════════════════════════════
router.get('/config', async (req, res) => {
  const anio = Number(req.query.anio) || new Date().getFullYear();

  // ✅ FIX NOMINA-EXONERACION-PREVIEW-001
  // El catálogo no incluía el criterio de exoneración de la empresa, así que la
  // pantalla que muestra "lo que este empleado cuesta de verdad" lo decidía
  // sola: daba por exonerado a todo el que ganara menos de 10 SMMLV, sin mirar
  // si la empresa tiene derecho. En una empresa NO exonerada eso escondía el
  // 13,5% de la nómina — justo en el número que dice ser el costo real.
  let empresaExonerada = true;
  try {
    const adminId = resolverAdminId(req);
    const cfgDoc = await db.collection('configuracion').doc(adminId || '_').get();
    empresaExonerada = cfgDoc.exists ? (cfgDoc.data().empresaExoneradaAportes !== false) : true;
  } catch (e) { console.error('GET empleados/config exoneración:', e.message); }

  res.json({
    empresaExonerada,
    parametros: N.parametrosAnio(anio),
    tiposContrato: Object.values(N.TIPOS_CONTRATO),
    prestaciones: N.PRESTACIONES,
    seguridadSocial: N.SEGURIDAD_SOCIAL,
    clasesRiesgoARL: N.CLASES_RIESGO_ARL,
    conceptosHoras: N.conceptosHoras(new Date().toISOString().slice(0, 10)),
    horasMes: N.horasMesLegal(),   // NOMINA-HORAS-001: divisor vigente hoy (Ley 2101/2021)
    aniosDisponibles: Object.keys(N.TABLA_ANUAL).map(Number).sort()
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/empleados — lista
// ═════════════════════════════════════════════════════════════════════════════
router.get('/', async (req, res) => {
  try {
    const adminId = resolverAdminId(req);
    if (!adminId) return res.status(401).json({ error: 'No autenticado' });

    const snap = await db.collection('empleados').where('userId', '==', adminId).get();
    const lista = [];
    snap.forEach(d => lista.push({ id: d.id, ...d.data() }));

    lista.sort((a, b) => {
      const aAct = a.activo !== false, bAct = b.activo !== false;
      if (aAct !== bAct) return aAct ? -1 : 1;
      return String(a.nombre || '').localeCompare(String(b.nombre || ''));
    });

    res.json(lista);
  } catch (e) {
    console.error('GET empleados:', e);
    res.status(500).json({ error: 'Error al cargar empleados' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// POST /api/empleados — crear
// ═════════════════════════════════════════════════════════════════════════════
router.post('/', async (req, res) => {
  try {
    const adminId = resolverAdminId(req);
    if (!adminId) return res.status(401).json({ error: 'No autenticado' });

    const {
      nombre, documento, tipoDocumento, cargo, tipoContrato, salario,
      fechaInicio, fechaFin, claseRiesgoARL, tarifaARLPersonalizada, auxilioTransporteManual,
      bonificacionNoSalarial,
      eps, fondoPension, fondoCesantias, caja, email, telefono, notas
    } = req.body;

    if (!nombre?.trim())   return res.status(400).json({ error: 'El nombre es obligatorio' });
    if (!documento?.trim()) return res.status(400).json({ error: 'El documento es obligatorio' });
    if (!fechaInicio)      return res.status(400).json({ error: 'La fecha de inicio es obligatoria' });

    const tipo = N.TIPOS_CONTRATO[tipoContrato];
    if (!tipo) return res.status(400).json({ error: 'Tipo de contrato inválido' });
    if (tipo.requiereFechaFin && !fechaFin) {
      return res.status(400).json({ error: 'Un contrato a término fijo requiere fecha de terminación' });
    }

    const sal = Number(salario) || 0;
    if (sal <= 0) return res.status(400).json({ error: 'El salario debe ser mayor a cero' });

    // Validaciones de coherencia laboral
    const anio = Number(String(fechaInicio).slice(0, 4)) || new Date().getFullYear();
    const P = N.parametrosAnio(anio);
    const avisos = [];

    if (tipo.esLaboral && sal < P.smmlv) {
      avisos.push(`El salario (${fmt(sal)}) es menor al mínimo legal de ${anio} (${fmt(P.smmlv)}). ` +
                  `Solo es válido si trabaja jornada parcial.`);
    }
    if (tipo.minimoSMMLV && sal < P.smmlv * tipo.minimoSMMLV) {
      return res.status(400).json({
        error: `El salario integral no puede ser menor a ${tipo.minimoSMMLV} SMMLV (${fmt(P.smmlv * tipo.minimoSMMLV)}). ` +
               `Son 10 SMMLV de salario más el 30% de factor prestacional.`
      });
    }

    // Documento único por suscriptor
    const existe = await db.collection('empleados')
      .where('userId', '==', adminId)
      .where('documento', '==', String(documento).trim())
      .limit(1).get();
    if (!existe.empty) {
      return res.status(400).json({ error: `Ya existe un empleado con documento ${documento}` });
    }

    const nuevo = {
      userId: adminId,
      nombre: nombre.trim(),
      nombreNorm: norm(nombre),         // para la detección automática en egresos
      documento: String(documento).trim(),
      tipoDocumento: tipoDocumento || 'CC',
      cargo: (cargo || '').trim(),
      tipoContrato: tipo.id,
      salario: sal,
      fechaInicio: String(fechaInicio).slice(0, 10),
      fechaFin: fechaFin ? String(fechaFin).slice(0, 10) : '',
      claseRiesgoARL: N.CLASES_RIESGO_ARL[claseRiesgoARL] ? claseRiesgoARL : 'III',
      // ✅ Tarifa REAL que la ARL asignó. Vacío = usa la inicial de la clase.
      tarifaARLPersonalizada: (tarifaARLPersonalizada === '' || tarifaARLPersonalizada === undefined || tarifaARLPersonalizada === null)
        ? null : Number(tarifaARLPersonalizada),
      auxilioTransporteManual: auxilioTransporteManual === '' || auxilioTransporteManual === undefined || auxilioTransporteManual === null
        ? null : Number(auxilioTransporteManual),
      bonificacionNoSalarial: bonificacionNoSalarial === '' || bonificacionNoSalarial === undefined || bonificacionNoSalarial === null
        ? null : Number(bonificacionNoSalarial),
      eps: (eps || '').trim(),
      fondoPension: (fondoPension || '').trim(),
      fondoCesantias: (fondoCesantias || '').trim(),
      caja: (caja || '').trim(),
      email: (email || '').trim(),
      telefono: (telefono || '').trim(),
      notas: (notas || '').trim(),
      activo: true,
      creadoPor: req.user?.email || '',
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    };

    const ref = await db.collection('empleados').add(nuevo);

    await registrarAuditoria({
      accion: 'EMPLEADO_CREADO', modulo: 'empleados',
      descripcion: `Empleado ${nombre} (${documento}) · ${tipo.etiqueta} · ${fmt(sal)}`,
      usuarioId: adminId, usuarioNombre: req.user?.email || '', documento: String(documento).trim(),
      datos: { empleadoId: ref.id, tipoContrato: tipo.id, salario: sal }
    });

    // Vista previa del costo real, para que el suscriptor vea de una lo que
    // este empleado le cuesta de verdad — no solo el salario.
    const preview = N.calcularProvisionMensual({ ...nuevo, id: ref.id }, { anio });

    res.json({ id: ref.id, ...nuevo, avisos, costoMensualEstimado: preview });
  } catch (e) {
    console.error('POST empleados:', e);
    res.status(500).json({ error: 'Error al crear empleado' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// PUT /api/empleados/:id — editar
// ═════════════════════════════════════════════════════════════════════════════
router.put('/:id', async (req, res) => {
  try {
    const adminId = resolverAdminId(req);
    const ref = db.collection('empleados').doc(req.params.id);
    const doc = await ref.get();
    if (!doc.exists) return res.status(404).json({ error: 'Empleado no encontrado' });
    if (doc.data().userId !== adminId) return res.status(403).json({ error: 'Empleado de otra empresa' });

    const b = req.body;
    const update = { updatedAt: admin.firestore.FieldValue.serverTimestamp() };

    if (b.nombre !== undefined)   { update.nombre = String(b.nombre).trim(); update.nombreNorm = norm(b.nombre); }
    if (b.documento !== undefined) update.documento = String(b.documento).trim();
    if (b.tipoDocumento !== undefined) update.tipoDocumento = b.tipoDocumento;
    if (b.cargo !== undefined)     update.cargo = String(b.cargo).trim();
    // ═══════════════════════════════════════════════════════════════════════
    // ✅ NOMINA-SALARIO-HISTORICO-001 — el historial se arma solo
    // ───────────────────────────────────────────────────────────────────────
    // Cuando se cambia el salario, el sistema guarda desde cuándo rige el nuevo
    // y desde cuándo regía el anterior. Nadie tiene que acordarse de registrarlo.
    //
    // Sirve para dos cosas que antes salían mal:
    //   · Causar provisiones retroactivas con el salario de cada mes
    //   · Liquidar con el promedio cuando el art. 253 lo exige
    //
    // `vigenciaSalarioDesde` permite fechar el aumento hacia atrás si se
    // registra tarde. Si no viene, rige desde hoy.
    // ═══════════════════════════════════════════════════════════════════════
    if (b.salario !== undefined) {
      const salarioNuevo = Number(b.salario) || 0;
      const salarioAnterior = Number(doc.data().salario) || 0;
      update.salario = salarioNuevo;

      if (salarioNuevo !== salarioAnterior && salarioAnterior > 0) {
        const desde = String(b.vigenciaSalarioDesde || hoyCO()).slice(0, 10);
        const hist = Array.isArray(doc.data().historialSalarios) ? [...doc.data().historialSalarios] : [];

        // Si es el primer cambio, el salario viejo rigió desde el ingreso.
        if (hist.length === 0) {
          hist.push({
            desde: String(doc.data().fechaInicio || '').slice(0, 10),
            salario: salarioAnterior,
            registradoEn: new Date().toISOString(),
            automatico: true
          });
        }
        // Reemplazar si ya hay un tramo en esa misma fecha
        const idx = hist.findIndex(x => String(x.desde).slice(0, 10) === desde);
        const tramo = {
          desde, salario: salarioNuevo,
          salarioAnterior,
          registradoPor: req.user?.email || '',
          registradoEn: new Date().toISOString()
        };
        if (idx >= 0) hist[idx] = tramo; else hist.push(tramo);

        hist.sort((x, y) => String(x.desde).localeCompare(String(y.desde)));
        update.historialSalarios = hist;
      }
    }
    // Permite corregir el historial a mano desde la ficha
    if (Array.isArray(b.historialSalarios)) {
      update.historialSalarios = b.historialSalarios
        .map(t => ({ desde: String(t.desde || '').slice(0, 10), salario: Number(t.salario) || 0 }))
        .filter(t => t.desde && t.salario > 0)
        .sort((x, y) => x.desde.localeCompare(y.desde));
    }
    if (b.fechaInicio !== undefined) update.fechaInicio = String(b.fechaInicio).slice(0, 10);
    if (b.fechaFin !== undefined)  update.fechaFin = b.fechaFin ? String(b.fechaFin).slice(0, 10) : '';
    if (b.claseRiesgoARL !== undefined) update.claseRiesgoARL = N.CLASES_RIESGO_ARL[b.claseRiesgoARL] ? b.claseRiesgoARL : 'III';
    if (b.tarifaARLPersonalizada !== undefined) {
      update.tarifaARLPersonalizada = (b.tarifaARLPersonalizada === '' || b.tarifaARLPersonalizada === null)
        ? null : Number(b.tarifaARLPersonalizada);
    }
    if (b.auxilioTransporteManual !== undefined) {
      update.auxilioTransporteManual = (b.auxilioTransporteManual === '' || b.auxilioTransporteManual === null)
        ? null : Number(b.auxilioTransporteManual);
    }
    if (b.bonificacionNoSalarial !== undefined) {
      update.bonificacionNoSalarial = (b.bonificacionNoSalarial === '' || b.bonificacionNoSalarial === null)
        ? null : Number(b.bonificacionNoSalarial);
    }
    for (const k of ['eps', 'fondoPension', 'fondoCesantias', 'caja', 'email', 'telefono', 'notas']) {
      if (b[k] !== undefined) update[k] = String(b[k]).trim();
    }
    if (b.tipoContrato !== undefined) {
      const tipo = N.TIPOS_CONTRATO[b.tipoContrato];
      if (!tipo) return res.status(400).json({ error: 'Tipo de contrato inválido' });
      update.tipoContrato = tipo.id;
    }
    if (b.activo !== undefined) update.activo = b.activo !== false;

    await ref.update(update);

    await registrarAuditoria({
      accion: 'EMPLEADO_EDITADO', modulo: 'empleados',
      descripcion: `Empleado ${update.nombre || doc.data().nombre} actualizado`,
      usuarioId: adminId, usuarioNombre: req.user?.email || '',
      documento: update.documento || doc.data().documento,
      datos: { empleadoId: req.params.id, anterior: doc.data(), cambios: update }
    });

    res.json({ id: req.params.id, ...doc.data(), ...update });
  } catch (e) {
    console.error('PUT empleados:', e);
    res.status(500).json({ error: 'Error al editar empleado' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// DELETE /api/empleados/:id — dar de baja (nunca borra)
// ═════════════════════════════════════════════════════════════════════════════
router.delete('/:id', async (req, res) => {
  try {
    const adminId = resolverAdminId(req);
    const ref = db.collection('empleados').doc(req.params.id);
    const doc = await ref.get();
    if (!doc.exists) return res.status(404).json({ error: 'Empleado no encontrado' });
    if (doc.data().userId !== adminId) return res.status(403).json({ error: 'Empleado de otra empresa' });

    const { fechaRetiro } = req.body || {};

    // ═══════════════════════════════════════════════════════════════════════
    // ✅ FIX NOMINA-RETIRO-SIN-LIQUIDAR-001
    // ───────────────────────────────────────────────────────────────────────
    // "Retirar" solo marcaba al empleado como inactivo. Su provisión acumulada
    // quedaba viva en el balance sin dueño: nadie a quién pagarle, pero el
    // pasivo seguía ahí — y sin la liquidación tampoco se cruzaban los
    // anticipos que se le habían prestado.
    //
    // Si tiene pasivo pendiente, hay que liquidarlo. La liquidación descarga
    // el pasivo, libera el sobrante, cruza los anticipos y genera la CxP.
    // Retirar a secas se permite solo cuando no hay nada que liquidar.
    // ═══════════════════════════════════════════════════════════════════════
    const provSnap = await db.collection('provisiones_prestaciones')
      .where('userId', '==', adminId).where('empleadoId', '==', req.params.id).get();
    const pasivo = PL.consolidarPasivo(provSnap.docs.map(d => ({ id: d.id, ...d.data() })));

    if (pasivo.total > 0 && doc.data().liquidado !== true && req.body.forzarSinLiquidar !== true) {
      return res.status(409).json({
        codigo: 'REQUIERE_LIQUIDACION',
        pasivoPendiente: pasivo.total,
        error: `${doc.data().nombre} tiene ${fmt(pasivo.total)} de prestaciones causadas y sin pagar. ` +
               `Retirarlo así dejaría ese pasivo en el balance sin dueño y sin cruzar los anticipos ` +
               `que le hayas prestado. Usá "Liquidar" en Empleados → Pasivo laboral: calcula la ` +
               `liquidación, descarga el pasivo, cruza los anticipos y genera la cuenta por pagar.`
      });
    }

    await ref.update({
      activo: false,
      fechaFin: fechaRetiro ? String(fechaRetiro).slice(0, 10) : (doc.data().fechaFin || new Date().toISOString().slice(0, 10)),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    });

    await registrarAuditoria({
      accion: 'EMPLEADO_RETIRADO', modulo: 'empleados',
      descripcion: `Empleado ${doc.data().nombre} dado de baja`,
      usuarioId: adminId, usuarioNombre: req.user?.email || '', documento: doc.data().documento,
      datos: { empleadoId: req.params.id, fechaRetiro }
    });

    res.json({ ok: true });
  } catch (e) {
    console.error('DELETE empleados:', e);
    res.status(500).json({ error: 'Error al dar de baja' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/empleados/anticipos?desde&hasta[&empleadoId]
// ─────────────────────────────────────────────────────────────────────────────
// Devuelve los anticipos de nómina PENDIENTES DE CRUCE, agrupados por empleado.
//
// Un anticipo se considera pendiente si:
//   · está marcado como anticipo de nómina (esAnticipoNomina)
//   · tiene empleadoId asignado
//   · no fue cruzado todavía (cruzadoEnNomina !== true)
//
// Esto es lo que la pantalla de nómina consulta cuando se digita la cédula:
// "trae los préstamos que ha realizado en la quincena".
// ═════════════════════════════════════════════════════════════════════════════
router.get('/anticipos', async (req, res) => {
  try {
    const adminId = resolverAdminId(req);
    const { desde, hasta, empleadoId } = req.query;

    const snap = await db.collection('egresos').where('userId', '==', adminId).get();

    const porEmpleado = {};
    let totalGeneral = 0;
    const sinEmpleado = [];

    snap.forEach(d => {
      const e = d.data();
      if (e.anulado === true) return;
      if (e.esAnticipoNomina !== true) return;
      if (e.cruzadoEnNomina === true) return;
      // ✅ NOMINA-ANULAR-COMPROBANTE-002: solo entran adelantos del período, MÁS
      // los que se liberaron al anular un comprobante (`liberadoPorAnulacionDe`).
      // Quitar el filtro `desde` del todo (versión 001) trajo adelantos viejos de
      // meses que se liquidaron por fuera del sistema. Un adelanto anulado nunca entra.
      if (e.estado === 'ANULADO') return;
      if (desde && e.fecha && e.fecha < desde && !e.liberadoPorAnulacionDe) return;
      if (hasta && e.fecha && e.fecha > hasta) return;
      if (empleadoId && e.empleadoId !== empleadoId) return;

      const valor = Number(e.totalPagar || e.monto) || 0;
      const item = {
        egresoId: d.id, numero: e.numero, fecha: e.fecha,
        concepto: e.concepto, valor, categoria: e.categoria
      };

      if (!e.empleadoId) { sinEmpleado.push(item); return; }

      if (!porEmpleado[e.empleadoId]) {
        porEmpleado[e.empleadoId] = {
          empleadoId: e.empleadoId,
          nombre: e.empleadoNombre || '',
          documento: e.empleadoDocumento || '',
          total: 0, cantidad: 0, anticipos: []
        };
      }
      porEmpleado[e.empleadoId].total += valor;
      porEmpleado[e.empleadoId].cantidad += 1;
      porEmpleado[e.empleadoId].anticipos.push(item);
      totalGeneral += valor;
    });

    const lista = Object.values(porEmpleado)
      .map(g => ({ ...g, anticipos: g.anticipos.sort((a, b) => String(a.fecha).localeCompare(String(b.fecha))) }))
      .sort((a, b) => b.total - a.total);

    res.json({
      desde: desde || null, hasta: hasta || null,
      totalGeneral, empleados: lista,
      // Anticipos marcados como tal pero sin empleado asignado: hay que
      // asignarlos antes de poder cruzarlos.
      sinEmpleadoAsignado: sinEmpleado.sort((a, b) => b.valor - a.valor)
    });
  } catch (e) {
    console.error('GET anticipos:', e);
    res.status(500).json({ error: 'Error al cargar anticipos' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/empleados/provisiones?anio&mes
// ─────────────────────────────────────────────────────────────────────────────
// Calcula (sin guardar) la provisión de prestaciones de todos los empleados
// vigentes en el mes, y muestra el pasivo acumulado a la fecha.
// ═════════════════════════════════════════════════════════════════════════════
router.get('/provisiones', async (req, res) => {
  try {
    const adminId = resolverAdminId(req);
    const anio = Number(req.query.anio) || new Date().getFullYear();
    const mes  = Number(req.query.mes)  || (new Date().getMonth() + 1);

    const [empSnap, cfgDoc, provSnap, egSnap] = await Promise.all([
      db.collection('empleados').where('userId', '==', adminId).get(),
      db.collection('configuracion').doc(adminId).get(),
      db.collection('provisiones_prestaciones').where('userId', '==', adminId).get(),
      db.collection('egresos').where('userId', '==', adminId).select('esComprobanteNomina', 'anulado', 'periodoNomina', 'empleadoId', 'liquidacion', 'numero').get()
    ]);

    const empresaExonerada = cfgDoc.exists ? (cfgDoc.data().empresaExoneradaAportes !== false) : true;

    const empleados = [];
    empSnap.forEach(d => empleados.push({ id: d.id, ...d.data() }));

    // Provisiones ya causadas — el pasivo acumulado
    const causadas = [];
    provSnap.forEach(d => causadas.push({ id: d.id, ...d.data() }));
    const yaCausadoEsteMes = causadas.filter(p => p.anio === anio && p.mes === mes);

    // ✅ FIX NOMINA-EXTRAS-001: comprobantes de nómina del mes. Las horas extras
    // y los recargos SON salario (art. 127 CST) y entran en la base de
    // cesantías, intereses, prima y vacaciones. La causación los ignoraba: el
    // motor siempre aceptó `devengadoAdicional`, pero nadie se lo pasaba.
    const comprobantesDelMes = egSnap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(e => e.esComprobanteNomina === true && e.anulado !== true)
      .filter(e => Number(e.periodoNomina?.anio) === anio && Number(e.periodoNomina?.mes) === mes);

    const cesAcum = cesantiasAcumuladasPorEmpleado(causadas, anio, mes);

    const detalle = [];
    let totalPrestaciones = 0, totalSS = 0, totalDevengado = 0, totalCosto = 0;
    let totalDevengadoAdicional = 0;
    const porConcepto = { cesantias: 0, interesesCesantias: 0, prima: 0, vacaciones: 0 };

    for (const emp of empleados) {
      if (!N.vigenteEnMes(emp, anio, mes)) continue;
      const dias = N.diasTrabajadosEnMes(emp, anio, mes, hoyCO());
      if (dias <= 0) continue;

      const extras = N.devengadoAdicionalDeComprobantes(
        comprobantesDelMes.filter(c => c.empleadoId === emp.id)
      );
      totalDevengadoAdicional += extras.total;

      const p = N.calcularProvisionMensual(emp, {
        anio, mes, diasTrabajados: dias, empresaExonerada,
        devengadoAdicional: extras.total,
        // ✅ NOMINA-INTERESES-001: intereses exactos sobre el saldo real
        cesantiasAcumuladasAnio: cesAcum[emp.id] || 0,
        hastaCorte: hoyCO()
      });
      p.devengadoAdicional = extras.total;
      p.devengadoAdicionalDetalle = extras.detalle;
      p.empleadoId = emp.id;
      p.documento = emp.documento;
      p.cargo = emp.cargo || '';
      p.yaCausada = yaCausadoEsteMes.some(x => x.empleadoId === emp.id);

      detalle.push(p);
      totalPrestaciones += p.totalPrestaciones;
      totalSS += p.totalSeguridadSocial;
      totalDevengado += p.baseConAuxilio;
      totalCosto += p.costoTotalEmpleador;

      for (const k of Object.keys(porConcepto)) {
        porConcepto[k] += p.prestaciones[k]?.valor || 0;
      }
    }

    // ✅ FIX NOMINA-PASIVO-001: el pasivo acumulado es NETO — causado menos
    // pagado. Antes solo sumaba las provisiones causadas y nunca restaba nada,
    // así que el pasivo del balance únicamente crecía: al consignar cesantías
    // en febrero o pagar la prima en junio, la provisión seguía completa.
    // El descargue lo lleva `pasivoLaboral.js` sobre el campo `aplicado`.
    const pasivo = PL.consolidarPasivo(causadas);
    const pasivoAcumulado = { ...pasivo.porConcepto, total: pasivo.total };

    res.json({
      anio, mes,
      parametros: N.parametrosAnio(anio),
      empresaExonerada,
      empleadosVigentes: detalle.length,
      totales: {
        devengado: totalDevengado,
        prestaciones: totalPrestaciones,
        seguridadSocial: totalSS,
        costoTotal: totalCosto,
        devengadoAdicional: totalDevengadoAdicional,
        factorPromedio: totalDevengado > 0 ? Number((totalCosto / totalDevengado).toFixed(4)) : 0
      },
      porConcepto,
      pasivoAcumulado,
      // Detalle del pasivo: causado, pagado y saldo por concepto y por empleado
      pasivo,
      yaCausadoEsteMes: yaCausadoEsteMes.length,
      detalle
    });
  } catch (e) {
    console.error('GET provisiones:', e);
    res.status(500).json({ error: 'Error al calcular provisiones' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// POST /api/empleados/provisiones/causar
// ─────────────────────────────────────────────────────────────────────────────
// CAUSA las provisiones del mes: crea el registro del PASIVO.
//
// Esto NO mueve caja. Es un asiento de causación:
//     Débito  · Gasto de prestaciones sociales   (estado de resultados)
//     Crédito · Prestaciones por pagar            (pasivo, balance)
//
// Es exactamente lo que faltaba para que el ERI reflejara el costo real.
// Es idempotente: si el mes ya se causó, no duplica.
// ═════════════════════════════════════════════════════════════════════════════
router.post('/provisiones/causar', async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Solo el admin puede causar provisiones' });
    }
    const adminId = resolverAdminId(req);
    const anio = Number(req.body.anio);
    const mes  = Number(req.body.mes);
    if (!anio || !mes || mes < 1 || mes > 12) {
      return res.status(400).json({ error: 'Año y mes válidos son obligatorios' });
    }

    // ✅ FIX NOMINA-CAUSACION-ANTICIPADA-001
    // Un mes se causa cuando terminó, no antes. Causarlo en curso reconocía como
    // pasivo días que el empleado todavía no había trabajado — y como la
    // causación es idempotente por mes, esos días quedaban mal para siempre.
    // Se puede forzar (`permitirMesEnCurso`), y en ese caso solo se provisionan
    // los días transcurridos.
    if (!N.mesCerrado(anio, mes, hoyCO()) && req.body.permitirMesEnCurso !== true) {
      return res.status(409).json({
        codigo: 'MES_EN_CURSO',
        error: `El mes ${anio}-${String(mes).padStart(2, '0')} todavía no ha terminado. ` +
               `La provisión se causa por lo trabajado, así que causarlo ahora reconocería ` +
               `días que el empleado aún no ha laborado. Causalo el día 30 o a comienzos del mes siguiente.`
      });
    }

    const [empSnap, cfgDoc, yaSnap, egSnap] = await Promise.all([
      db.collection('empleados').where('userId', '==', adminId).get(),
      db.collection('configuracion').doc(adminId).get(),
      db.collection('provisiones_prestaciones')
        .where('userId', '==', adminId).where('anio', '==', anio).where('mes', '==', mes).get(),
      db.collection('egresos').where('userId', '==', adminId).select('esComprobanteNomina', 'anulado', 'periodoNomina', 'empleadoId', 'liquidacion', 'numero').get()
    ]);

    const empresaExonerada = cfgDoc.exists ? (cfgDoc.data().empresaExoneradaAportes !== false) : true;
    // ✅ FASE 3: apagado por defecto a propósito. Ver la nota extensa en
    // services/pasivoLaboral.js — encenderlo sin cambiar cómo se digita la PILA
    // duplica el gasto de aportes patronales desde el primer mes.
    const causarSeguridadSocial = cfgDoc.exists
      ? (cfgDoc.data().causarSeguridadSocial === true) : false;
    const yaCausados = new Set();
    yaSnap.forEach(d => { if (d.data().revertida !== true) yaCausados.add(d.data().empleadoId); });

    // ✅ FIX NOMINA-EXTRAS-001: mismos comprobantes que usa el preview, para que
    // lo que se GUARDA coincida con lo que el usuario vio en pantalla.
    const comprobantesDelMes = egSnap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(e => e.esComprobanteNomina === true && e.anulado !== true)
      .filter(e => Number(e.periodoNomina?.anio) === anio && Number(e.periodoNomina?.mes) === mes);

    const empleados = [];
    empSnap.forEach(d => empleados.push({ id: d.id, ...d.data() }));

    const todasProvSnap = await db.collection('provisiones_prestaciones')
      .where('userId', '==', adminId).get();
    const cesAcum = cesantiasAcumuladasPorEmpleado(
      todasProvSnap.docs.map(d => d.data()), anio, mes);

    const creadas = [];
    const omitidos = [];
    const batch = db.batch();
    let totalPrestaciones = 0;
    // ✅ PRIMA-LEGAL-001: prima de este mes ya pagada por anticipado (20 de dic)
    const cruzarAnticipo = await AP.prepararCruzador(adminId);
    const periodoCausado = `${anio}-${String(mes).padStart(2, '0')}`;

    for (const emp of empleados) {
      if (!N.vigenteEnMes(emp, anio, mes)) { continue; }
      const dias = N.diasTrabajadosEnMes(emp, anio, mes, hoyCO());
      if (dias <= 0) continue;

      if (yaCausados.has(emp.id)) {
        omitidos.push({ empleadoId: emp.id, nombre: emp.nombre, razon: 'Ya causada este mes' });
        continue;
      }

      const extras = N.devengadoAdicionalDeComprobantes(
        comprobantesDelMes.filter(c => c.empleadoId === emp.id)
      );
      const p = N.calcularProvisionMensual(emp, {
        anio, mes, diasTrabajados: dias, empresaExonerada,
        devengadoAdicional: extras.total,
        // ✅ NOMINA-INTERESES-001: intereses exactos sobre el saldo real
        cesantiasAcumuladasAnio: cesAcum[emp.id] || 0,
        hastaCorte: hoyCO()
      });

      if (!p.aplicaProvision) {
        omitidos.push({ empleadoId: emp.id, nombre: emp.nombre, razon: p.motivoNoAplica });
        continue;
      }

      const ref = db.collection('provisiones_prestaciones').doc();
      // ✅ PRIMA-LEGAL-001
      const cruce = AP.cruzarEnBatch(batch, cruzarAnticipo, ref, emp.id, periodoCausado,
        Number(p.prestaciones?.prima?.valor) || 0);
      batch.set(ref, {
        userId: adminId,
        empleadoId: emp.id,
        empleadoNombre: emp.nombre,
        empleadoDocumento: emp.documento,
        tipoContrato: emp.tipoContrato,
        anio, mes,
        periodo: `${anio}-${String(mes).padStart(2, '0')}`,
        diasTrabajados: dias,
        salario: emp.salario,
        auxilioTransporte: p.auxilioTransporte,
        baseConAuxilio: p.baseConAuxilio,
        baseSinAuxilio: p.baseSinAuxilio,
        // ✅ FIX NOMINA-EXTRAS-001: horas extras y recargos incluidos en la base
        devengadoAdicional: extras.total,
        devengadoAdicionalDetalle: extras.detalle,
        prestaciones: p.prestaciones,
        totalPrestaciones: p.totalPrestaciones,
        seguridadSocialPatronal: p.seguridadSocialPatronal,
        totalSeguridadSocial: p.totalSeguridadSocial,
        costoTotalEmpleador: p.costoTotalEmpleador,
        // Naturaleza contable — para que el ERI y el balance sepan qué hacer
        naturaleza: 'pasivo',
        tipoERI: 'gasto_personal',
        // ✅ NOMINA-PASIVO-001: cuánto de cada concepto lleva pagado. Un doc
        // viejo sin este campo se lee como cero — no hace falta migrar nada.
        aplicado: { cesantias: 0, interesesCesantias: 0, prima: cruce.aplicadoPrima, vacaciones: 0 },
        cruceAnticipoPrima: cruce.cruceAnticipoPrima, // ✅ PRIMA-LEGAL-001
        // ✅ FASE 3 (apagada por defecto): si el suscriptor activó la causación
        // de aportes patronales, esta provisión los lleva como PASIVO y el ERI
        // los causa. Si está apagado, los aportes siguen entrando al gasto
        // cuando se digita la PILA como egreso — que es como funciona hoy.
        causaSeguridadSocial: causarSeguridadSocial,
        aplicadoSeguridadSocial: 0,
        pagada: false,
        revertida: false,
        causadaPor: req.user.email,
        causadaEn: new Date().toISOString(),
        createdAt: admin.firestore.FieldValue.serverTimestamp()
      });

      creadas.push({ empleadoId: emp.id, nombre: emp.nombre, valor: p.totalPrestaciones });
      totalPrestaciones += p.totalPrestaciones;
    }

    if (creadas.length === 0) {
      return res.status(400).json({
        error: 'No hay provisiones nuevas para causar en este período',
        omitidos
      });
    }

    await batch.commit();

    await registrarAuditoria({
      accion: 'PROVISIONES_CAUSADAS', modulo: 'empleados',
      descripcion: `Provisión de prestaciones ${anio}-${String(mes).padStart(2, '0')}: ${creadas.length} empleado(s) por ${fmt(totalPrestaciones)}`,
      usuarioId: adminId, usuarioNombre: req.user.email,
      documento: `PROV-${anio}-${String(mes).padStart(2, '0')}`,
      datos: { anio, mes, cantidad: creadas.length, totalPrestaciones, creadas, omitidos }
    });

    res.json({
      ok: true, anio, mes,
      causadas: creadas.length,
      totalPrestaciones,
      detalle: creadas,
      omitidos,
      mensaje: `Se causaron ${fmt(totalPrestaciones)} de prestaciones sociales como gasto del período y como pasivo por pagar.`
    });
  } catch (e) {
    console.error('POST causar provisiones:', e);
    res.status(500).json({ error: 'Error al causar las provisiones' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// POST /api/empleados/provisiones/:anio/:mes/revertir
// ═════════════════════════════════════════════════════════════════════════════
router.post('/provisiones/:anio/:mes/revertir', async (req, res) => {
  try {
    if (req.user.role !== 'admin') return res.status(403).json({ error: 'Solo el admin puede revertir' });
    const adminId = resolverAdminId(req);
    const { pin, motivo } = req.body;
    const anio = Number(req.params.anio), mes = Number(req.params.mes);

    const verif = await verificarPin(req.user.uid || req.user.id, pin, 'editar_egreso_pagado');
    if (!verif.ok) return res.status(403).json({ error: verif.error, codigo: verif.codigo });
    if (!motivo?.trim() || motivo.trim().length < 10) {
      return res.status(400).json({ error: 'Explicá el motivo de la reversión (mínimo 10 caracteres)' });
    }

    const snap = await db.collection('provisiones_prestaciones')
      .where('userId', '==', adminId).where('anio', '==', anio).where('mes', '==', mes).get();

    if (snap.empty) return res.status(404).json({ error: 'No hay provisiones causadas en ese período' });

    const batch = db.batch();
    let n = 0, total = 0;
    snap.forEach(d => {
      if (d.data().revertida === true) return;
      AP.devolverEnBatch(batch, d.data()); // ✅ PRIMA-LEGAL-001: el anticipo vuelve a quedar pendiente
      batch.update(d.ref, {
        cruceAnticipoPrima: [],
        revertida: true, revertidaPor: req.user.email,
        revertidaEn: new Date().toISOString(), motivoReversion: motivo.trim()
      });
      n += 1; total += Number(d.data().totalPrestaciones) || 0;
    });

    if (n === 0) return res.status(400).json({ error: 'Las provisiones de ese período ya fueron revertidas' });
    await batch.commit();

    await registrarAuditoria({
      accion: 'PROVISIONES_REVERTIDAS', modulo: 'empleados',
      descripcion: `Provisión ${anio}-${String(mes).padStart(2, '0')} revertida: ${n} registro(s) por ${fmt(total)}. Motivo: ${motivo.trim()}`,
      usuarioId: adminId, usuarioNombre: req.user.email,
      documento: `PROV-${anio}-${String(mes).padStart(2, '0')}`,
      datos: { anio, mes, cantidad: n, total, motivo: motivo.trim() }
    });

    res.json({ ok: true, revertidas: n, total });
  } catch (e) {
    console.error('POST revertir provisiones:', e);
    res.status(500).json({ error: 'Error al revertir provisiones' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// POST /api/empleados/nomina/preview
// ─────────────────────────────────────────────────────────────────────────────
// Calcula la liquidación SIN guardar nada. Es lo que alimenta el formulario
// del comprobante en vivo: al digitar horas extras o cambiar los días, el
// neto se recalcula al instante.
// ═════════════════════════════════════════════════════════════════════════════
router.post('/nomina/preview', async (req, res) => {
  try {
    const adminId = resolverAdminId(req);
    const { empleadoId, desde, hasta, diasTrabajados, horas, otrosDevengados, otrasDeducciones, incluirAnticipos } = req.body;

    const doc = await db.collection('empleados').doc(empleadoId || '_').get();
    if (!doc.exists) return res.status(404).json({ error: 'Empleado no encontrado' });
    if (doc.data().userId !== adminId) return res.status(403).json({ error: 'Empleado de otra empresa' });
    const emp = { id: doc.id, ...doc.data() };

    const cfgDoc = await db.collection('configuracion').doc(adminId).get();
    const empresaExonerada = cfgDoc.exists ? (cfgDoc.data().empresaExoneradaAportes !== false) : true;

    // Anticipos pendientes del empleado en el período
    let anticipos = [];
    if (incluirAnticipos !== false) {
      const egSnap = await db.collection('egresos').where('userId', '==', adminId).get();
      egSnap.forEach(d => {
        const e = d.data();
        if (e.anulado === true || e.esAnticipoNomina !== true || e.cruzadoEnNomina === true) return;
        if (e.empleadoId !== empleadoId) return;
        // ✅ NOMINA-ANULAR-COMPROBANTE-002: solo entran adelantos del período, MÁS
        // los que se liberaron al anular un comprobante (`liberadoPorAnulacionDe`).
        // Quitar el filtro `desde` del todo (versión 001) trajo adelantos viejos de
        // meses que se liquidaron por fuera del sistema. Un adelanto anulado nunca entra.
        if (e.estado === 'ANULADO') return;
        if (desde && e.fecha && e.fecha < desde && !e.liberadoPorAnulacionDe) return;
        if (hasta && e.fecha && e.fecha > hasta) return;
        anticipos.push({
          egresoId: d.id, numero: e.numero, fecha: e.fecha,
          concepto: e.concepto, valor: Number(e.totalPagar || e.monto) || 0
        });
      });
      anticipos.sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)));
    }

    const anio = Number(String(hasta || desde || '').slice(0, 4)) || new Date().getFullYear();
    const mes  = Number(String(hasta || desde || '').slice(5, 7)) || (new Date().getMonth() + 1);

    const liq = N.liquidarNomina(emp, {
      anio, mes, desde, hasta,
      diasTrabajados, horas, otrosDevengados, otrasDeducciones,
      anticipos, empresaExonerada, fechaPago: hasta
    });

    res.json(liq);
  } catch (e) {
    console.error('POST nomina/preview:', e);
    res.status(500).json({ error: 'Error al calcular la nómina' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// POST /api/empleados/nomina/comprobante
// ─────────────────────────────────────────────────────────────────────────────
// Crea el COMPROBANTE DE EGRESO DE NÓMINA. Esto es lo que hace todo el
// mecanismo funcionar bien:
//
//   1. Crea un egreso por el NETO (lo que realmente sale de caja hoy)
//   2. Marca los anticipos del período como CRUZADOS → dejan de contar aparte
//   3. Guarda el desglose completo (devengados, deducciones, provisión)
//
// El anticipo nunca fue gasto: era una cuenta por cobrar. Al cruzarlo aquí,
// el gasto del mes es el DEVENGADO completo y la salida de caja es el NETO.
// Así se elimina la duplicación que tenía el ERI.
// ═════════════════════════════════════════════════════════════════════════════
router.post('/nomina/comprobante', async (req, res) => {
  try {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Solo el admin puede generar comprobantes de nómina' });
    }
    const adminId = resolverAdminId(req);
    const {
      empleadoId, desde, hasta, diasTrabajados, horas,
      otrosDevengados, otrasDeducciones, cajaId, formaPago, empresaId,
      notas, pin, categoriaNomina, pagos
    } = req.body;

    const verif = await verificarPin(req.user.uid || req.user.id, pin, 'editar_egreso_pagado');
    if (!verif.ok) return res.status(403).json({ error: verif.error, codigo: verif.codigo });

    const doc = await db.collection('empleados').doc(empleadoId || '_').get();
    if (!doc.exists) return res.status(404).json({ error: 'Empleado no encontrado' });
    if (doc.data().userId !== adminId) return res.status(403).json({ error: 'Empleado de otra empresa' });
    const emp = { id: doc.id, ...doc.data() };

    const cfgDoc = await db.collection('configuracion').doc(adminId).get();
    const empresaExonerada = cfgDoc.exists ? (cfgDoc.data().empresaExoneradaAportes !== false) : true;
    // ✅ FASE 3 / NOMINA-RETENCION-001: si la causación está encendida, lo que
    // se le retiene al trabajador queda como PASIVO hasta pagar la PILA.
    // Apagado (por defecto), el comportamiento es el de siempre.
    const causarSeguridadSocial = cfgDoc.exists
      ? (cfgDoc.data().causarSeguridadSocial === true) : false;

    // Anticipos a cruzar
    const anticipos = [];
    const egSnap = await db.collection('egresos').where('userId', '==', adminId).get();
    egSnap.forEach(d => {
      const e = d.data();
      if (e.anulado === true || e.esAnticipoNomina !== true || e.cruzadoEnNomina === true) return;
      if (e.empleadoId !== empleadoId) return;
      // ✅ NOMINA-ANULAR-COMPROBANTE-002: solo entran adelantos del período, MÁS
      // los que se liberaron al anular un comprobante (`liberadoPorAnulacionDe`).
      // Quitar el filtro `desde` del todo (versión 001) trajo adelantos viejos de
      // meses que se liquidaron por fuera del sistema. Un adelanto anulado nunca entra.
      if (e.estado === 'ANULADO') return;
      if (desde && e.fecha && e.fecha < desde && !e.liberadoPorAnulacionDe) return;
      if (hasta && e.fecha && e.fecha > hasta) return;
      anticipos.push({
        egresoId: d.id, ref: d.ref, numero: e.numero, fecha: e.fecha,
        concepto: e.concepto, valor: Number(e.totalPagar || e.monto) || 0
      });
    });

    const anio = Number(String(hasta || desde || '').slice(0, 4)) || new Date().getFullYear();
    const mes  = Number(String(hasta || desde || '').slice(5, 7)) || (new Date().getMonth() + 1);

    const liq = N.liquidarNomina(emp, {
      anio, mes, desde, hasta, diasTrabajados, horas,
      otrosDevengados, otrasDeducciones,
      anticipos: anticipos.map(a => ({ egresoId: a.egresoId, numero: a.numero, fecha: a.fecha, concepto: a.concepto, valor: a.valor })),
      empresaExonerada, fechaPago: hasta
    });

    if (liq.netoAPagar < 0) {
      return res.status(400).json({
        error: `El neto a pagar es negativo (${fmt(liq.netoAPagar)}). Los anticipos superan lo devengado. ` +
               `Revisá si algún anticipo corresponde a otro período.`,
        liquidacion: liq
      });
    }

    // ─── Numeración del comprobante ────────────────────────────────────────
    const counterRef = db.collection('counters').doc(`${adminId}_egresos`);
    const siguiente = await db.runTransaction(async (tx) => {
      const d = await tx.get(counterRef);
      const actual = d.exists ? (Number(d.data().value) || 0) : 0;
      tx.set(counterRef, { value: actual + 1, updatedAt: admin.firestore.FieldValue.serverTimestamp() }, { merge: true });
      return actual + 1;
    });
    const numero = `EGR-${String(siguiente).padStart(4, '0')}`;

    // ═══════════════════════════════════════════════════════════════════════
    // ✅ NOMINA-CXP-001 — PAGO MIXTO Y SALDO A CUENTA POR PAGAR
    // ───────────────────────────────────────────────────────────────────────
    // Problema que resuelve (caso real): había que digitar la nómina pero aún
    // no estaba el dinero. El sistema exigía una caja, no dejaba crear el
    // comprobante, y el gasto del período nunca entró al ERI.
    //
    // Ahora el comprobante se crea SIEMPRE. Lo que cambia es cuánto se paga:
    //   · pagos = []                    → todo queda en CxP (estado PENDIENTE)
    //   · pagos = [efectivo, banco...]  → se paga por varias cajas a la vez
    //   · si la suma < neto             → el resto queda en CxP
    //
    // No se inventa un mecanismo nuevo: se reutiliza EXACTAMENTE la forma que
    // CxP ya maneja para proveedores (`saldo`, `montoPagado`, `abonos[]`), de
    // modo que el saldo se abona después desde el módulo de CxP con el flujo
    // que ya existe (cxp.js → POST /:egresoId/pagar).
    // ═══════════════════════════════════════════════════════════════════════
    const lineasPago = Array.isArray(pagos) && pagos.length > 0
      ? pagos
      : (cajaId ? [{ cajaId, formaPago: formaPago || '', monto: liq.netoAPagar }] : []);

    const pagosNorm = [];
    for (const lp of lineasPago) {
      const m = Number(lp.monto) || 0;
      if (!lp.cajaId) return res.status(400).json({ error: 'Cada línea de pago necesita una caja' });
      if (m <= 0) return res.status(400).json({ error: 'Cada línea de pago necesita un monto mayor a cero' });
      pagosNorm.push({ cajaId: lp.cajaId, formaPago: lp.formaPago || '', monto: m });
    }

    const montoPagado = pagosNorm.reduce((acc, x) => acc + x.monto, 0);
    if (montoPagado > liq.netoAPagar + 0.5) {
      return res.status(400).json({
        error: `Estás pagando ${fmt(montoPagado)} y el neto es ${fmt(liq.netoAPagar)}. Ajustá las líneas de pago.`
      });
    }
    const saldoPendiente = Math.max(0, liq.netoAPagar - montoPagado);

    // Validar TODAS las cajas antes de tocar ninguna: si una falla, no queremos
    // haber descontado ya de las otras.
    const cajasPorId = {};
    for (const lp of pagosNorm) {
      if (!cajasPorId[lp.cajaId]) {
        const cd = await db.collection('cajas').doc(lp.cajaId).get();
        if (!cd.exists) return res.status(404).json({ error: 'Caja no encontrada' });
        const c = cd.data();
        if (c.userId !== adminId) return res.status(403).json({ error: 'Caja de otra empresa' });
        cajasPorId[lp.cajaId] = { ref: cd.ref, nombre: c.nombre, saldo: Number(c.saldo) || 0, aDescontar: 0 };
      }
      cajasPorId[lp.cajaId].aDescontar += lp.monto;
    }
    for (const id of Object.keys(cajasPorId)) {
      const c = cajasPorId[id];
      if (c.saldo < c.aDescontar) {
        return res.status(400).json({ error: `Saldo insuficiente en "${c.nombre}". Disponible: ${fmt(c.saldo)}, requerido: ${fmt(c.aDescontar)}` });
      }
    }

    const ahoraISO = new Date().toISOString();
    const abonosIniciales = pagosNorm.map((lp, idx) => ({
      monto: lp.monto,
      formaPago: lp.formaPago,
      cajaId: lp.cajaId,
      cajaNombre: cajasPorId[lp.cajaId].nombre,
      fecha: (hasta || ahoraISO.slice(0, 10)),
      creadoPor: req.user.email || '',
      origen: 'comprobante_nomina',
      saldoAntes: liq.netoAPagar - pagosNorm.slice(0, idx).reduce((a, x) => a + x.monto, 0),
      saldoDespues: liq.netoAPagar - pagosNorm.slice(0, idx + 1).reduce((a, x) => a + x.monto, 0),
      createdAt: ahoraISO
    }));

    // ─── Crear el egreso por el NETO ───────────────────────────────────────
    const egreso = {
      userId: adminId,
      numero,
      concepto: `Nómina ${emp.nombre} · ${desde || ''} a ${hasta || ''}`,
      proveedor: emp.nombre,
      categoria: categoriaNomina || 'Nómina',
      monto: liq.netoAPagar,
      totalPagar: liq.netoAPagar,
      ivaVal: 0, ivaPct: 0, retenVal: 0, retenPct: 0,
      // ✅ NOMINA-CXP-001: con pago mixto no hay UNA forma de pago ni UNA caja.
      // Se deja la única cuando la hay (compatibilidad con pantallas viejas) y
      // 'Mixto' cuando son varias. El detalle real vive en `abonos[]`.
      formaPago: pagosNorm.length === 1 ? (pagosNorm[0].formaPago || '') : (pagosNorm.length > 1 ? 'Mixto' : 'Cuenta por Pagar'),
      cajaId: pagosNorm.length === 1 ? pagosNorm[0].cajaId : '',
      empresaId: empresaId || '',
      fecha: (hasta || new Date().toISOString().slice(0, 10)).slice(0, 10),
      // ✅ NOMINA-CXP-001 + CAUSACION-001: el ERI lee `fechaCausacion`. La nómina
      // pertenece al mes del período liquidado, se pague cuando se pague.
      fechaCausacion: (hasta || new Date().toISOString().slice(0, 10)).slice(0, 10),
      notas: notas || '',
      tipo: 'nomina',
      // ═══════════════════════════════════════════════════════════════════
      // ✅ NOMINA-CXP-001 — estado y saldo con la MISMA forma que usa CxP
      // Si queda saldo, el comprobante aparece solo en el módulo de CxP bajo
      // el nombre del empleado y se abona desde allí (cxp.js POST /:id/pagar,
      // que ya acumula montoPagado, saldo y abonos[]).
      // ═══════════════════════════════════════════════════════════════════
      estado: saldoPendiente > 0 ? 'PENDIENTE' : 'PAGADO',
      montoPagado,
      saldo: saldoPendiente,
      abonos: abonosIniciales,
      fechaPago: saldoPendiente > 0 ? null : ahoraISO,
      cuadrado: true, legalizado: true,
      // ─── Trazabilidad laboral ───
      esComprobanteNomina: true,
      empleadoId: emp.id,
      empleadoNombre: emp.nombre,
      empleadoDocumento: emp.documento,
      tipoContrato: emp.tipoContrato,
      periodoNomina: { desde, hasta, anio, mes, diasTrabajados: liq.periodo.diasTrabajados },
      liquidacion: {
        devengados: liq.devengados,
        totalDevengado: liq.totalDevengado,
        deducciones: liq.deducciones,
        totalDeducciones: liq.totalDeducciones,
        totalAnticipos: liq.totalAnticipos,
        netoAPagar: liq.netoAPagar,
        retencionSeguridadSocial: liq.retencionSeguridadSocial,
        horasExtras: liq.horasExtras,
        prestacionesProvisionadas: liq.provision.totalPrestaciones,
        seguridadSocialPatronal: liq.provision.totalSeguridadSocial,
        costoTotalEmpleador: liq.costoTotalEmpleador
      },
      anticiposCruzados: anticipos.map(a => ({ egresoId: a.egresoId, numero: a.numero, valor: a.valor })),
      // ═══════════════════════════════════════════════════════════════════
      // ✅ NOMINA-RETENCION-001 · lo retenido al trabajador para la PILA
      // ───────────────────────────────────────────────────────────────────
      // El egreso sale por el NETO — es lo que efectivamente se le entrega.
      // Pero salud, pensión y FSP se le descontaron y se quedan en la caja de
      // la empresa hasta que se paga la planilla el mes siguiente. Esa plata
      // NO es de la empresa.
      //
      // Con nómina QUINCENAL se retiene dos veces y se paga una: entre la
      // primera retención y el pago pasan hasta seis semanas.
      //
      // `causaRetencionEmpleado` marca si esto es pasivo (Fase 3 encendida) o
      // si sigue el camino viejo (entra al gasto cuando se digita la PILA).
      retencionSeguridadSocial: liq.retencionSeguridadSocial,
      causaRetencionEmpleado: causarSeguridadSocial,
      aplicadoRetencionEmpleado: 0,
      // Devengado del período: lo que el ERI debe reconocer como gasto cuando
      // la causación está encendida (el egreso solo lleva el neto).
      totalDevengadoNomina: liq.totalDevengado,
      creadoPor: req.user.email,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
      updatedAt: admin.firestore.FieldValue.serverTimestamp()
    };

    const ref = await db.collection('egresos').add(egreso);

    // ─── Marcar los anticipos como cruzados ────────────────────────────────
    // Esta es la línea que elimina la doble contabilización.
    if (anticipos.length > 0) {
      const batch = db.batch();
      for (const a of anticipos) {
        batch.update(a.ref, {
          cruzadoEnNomina: true,
          cruzadoEnEgresoId: ref.id,
          cruzadoEnEgresoNumero: numero,
          cruzadoEn: new Date().toISOString(),
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
      await batch.commit();
    }

    // ─── Descontar de caja ─────────────────────────────────────────────────
    // ✅ NOMINA-CXP-001: una línea por forma de pago. Si no hay pagos (todo a
    // CxP), no se toca ninguna caja — que era justamente lo que antes impedía
    // crear el comprobante.
    if (pagosNorm.length > 0) {
      const batchCajas = db.batch();
      for (const id of Object.keys(cajasPorId)) {
        batchCajas.update(cajasPorId[id].ref, {
          saldo: admin.firestore.FieldValue.increment(-cajasPorId[id].aDescontar),
          updatedAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
      await batchCajas.commit();

      for (const lp of pagosNorm) {
        await db.collection('movimientos').add({
          userId: adminId, cajaId: lp.cajaId, tipo: 'egreso',
          monto: lp.monto,
          concepto: `Nómina ${emp.nombre}` + (pagosNorm.length > 1 ? ` (${lp.formaPago || 'pago'})` : ''),
          referencia: numero,
          formaPago: lp.formaPago || '',
          egresoId: ref.id,
          creadoPor: req.user.email,
          createdAt: admin.firestore.FieldValue.serverTimestamp()
        });
      }
    }

    await registrarAuditoria({
      accion: 'COMPROBANTE_NOMINA_CREADO', modulo: 'empleados',
      descripcion: `Nómina ${numero} · ${emp.nombre} · devengado ${fmt(liq.totalDevengado)} · neto ${fmt(liq.netoAPagar)}` +
                   ` · pagado ${fmt(montoPagado)}` + (saldoPendiente > 0 ? ` · queda en CxP ${fmt(saldoPendiente)}` : '') +
                   (anticipos.length ? ` · ${anticipos.length} anticipo(s) cruzado(s) por ${fmt(liq.totalAnticipos)}` : ''),
      usuarioId: adminId, usuarioNombre: req.user.email, documento: numero,
      datos: {
        egresoId: ref.id, empleadoId: emp.id, periodo: { desde, hasta },
        totalDevengado: liq.totalDevengado, netoAPagar: liq.netoAPagar,
        anticiposCruzados: anticipos.map(a => ({ numero: a.numero, valor: a.valor })),
        costoTotalEmpleador: liq.costoTotalEmpleador
      }
    });

    res.status(201).json({
      ok: true, id: ref.id, numero,
      liquidacion: liq,
      anticiposCruzados: anticipos.length,
      totalAnticiposCruzados: liq.totalAnticipos,
      // ✅ NOMINA-CXP-001
      montoPagado,
      saldoPendiente,
      estado: saldoPendiente > 0 ? 'PENDIENTE' : 'PAGADO',
      pagos: abonosIniciales.map(a => ({ cajaNombre: a.cajaNombre, formaPago: a.formaPago, monto: a.monto }))
    });
  } catch (e) {
    console.error('POST nomina/comprobante:', e);
    res.status(500).json({ error: 'Error al generar el comprobante de nómina' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/empleados/nomina/comprobantes?anio&mes&empleadoId
// ─────────────────────────────────────────────────────────────────────────────
// ✅ NOMINA-COLILLA-REIMPRESION-001
//
// Comprobantes de nómina ya emitidos, con el desglose listo para volver a
// imprimir la colilla.
//
// El comprobante guardaba todo el detalle desde el principio, pero no había
// pantalla que lo mostrara: para reimprimir una colilla había que volver a
// digitarla en Excel. Ahí fue donde alguien cambió el valor de la prima por el
// de las vacaciones.
// ═════════════════════════════════════════════════════════════════════════════
router.get('/nomina/comprobantes', async (req, res) => {
  try {
    const adminId = resolverAdminId(req);
    const anio = req.query.anio ? Number(req.query.anio) : null;
    const mes = req.query.mes ? Number(req.query.mes) : null;

    const [egSnap, empSnap] = await Promise.all([
      db.collection('egresos').where('userId', '==', adminId).get(),
      db.collection('empleados').where('userId', '==', adminId).get()
    ]);
    const empleados = {};
    empSnap.forEach(d => { empleados[d.id] = { id: d.id, ...d.data() }; });

    const lista = [];
    egSnap.forEach(d => {
      const e = d.data();
      if (e.esComprobanteNomina !== true || e.anulado === true) return;
      if (req.query.empleadoId && e.empleadoId !== req.query.empleadoId) return;
      const pn = e.periodoNomina || {};
      if (anio && Number(pn.anio) !== anio) return;
      if (mes && Number(pn.mes) !== mes) return;

      const L = e.liquidacion || {};
      const emp = empleados[e.empleadoId] || {};

      lista.push({
        id: d.id,
        numero: e.numero || '',
        fecha: e.fecha || '',
        empleadoId: e.empleadoId || null,
        empleadoNombre: e.empleadoNombre || '',
        periodo: pn,
        netoAPagar: Number(L.netoAPagar) || Number(e.monto) || 0,
        totalDevengado: Number(L.totalDevengado) || 0,
        // Bloque con el shape que espera la colilla — así el frontend no tiene
        // que saber cómo quedó guardado el documento.
        colilla: {
          nombre: e.empleadoNombre || '',
          documento: e.empleadoDocumento || '',
          cargo: emp.cargo || '',
          tipoContrato: e.tipoContrato || '',
          tipoContratoEtiqueta: N.TIPOS_CONTRATO[e.tipoContrato]?.etiqueta || e.tipoContrato || '',
          periodo: {
            desde: pn.desde || null, hasta: pn.hasta || null,
            anio: pn.anio ?? null, mes: pn.mes ?? null,
            diasTrabajados: pn.diasTrabajados ?? null,
          },
          devengados: L.devengados || [],
          totalDevengado: Number(L.totalDevengado) || 0,
          deducciones: L.deducciones || [],
          totalDeducciones: Number(L.totalDeducciones) || 0,
          totalAnticipos: Number(L.totalAnticipos) || 0,
          netoAPagar: Number(L.netoAPagar) || 0,
          horasExtras: L.horasExtras || null,
          provision: {
            totalPrestaciones: Number(L.prestacionesProvisionadas) || 0,
            totalSeguridadSocial: Number(L.seguridadSocialPatronal) || 0,
          },
          costoTotalEmpleador: Number(L.costoTotalEmpleador) || 0,
        }
      });
    });

    lista.sort((a, b) => String(b.fecha).localeCompare(String(a.fecha)));
    res.json({ total: lista.length, comprobantes: lista });
  } catch (e) {
    console.error('GET nomina/comprobantes:', e);
    res.status(500).json({ error: 'Error al cargar los comprobantes de nómina' });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// GET /api/empleados/buscar?q=
// ─────────────────────────────────────────────────────────────────────────────
// Búsqueda por nombre o documento. La usa el módulo de Egresos para detectar
// si el proveedor que se está digitando es en realidad un empleado — y en ese
// caso preguntar si el egreso es un anticipo de nómina.
// ═════════════════════════════════════════════════════════════════════════════
router.get('/buscar', async (req, res) => {
  try {
    const adminId = resolverAdminId(req);
    const q = norm(req.query.q || '');
    if (q.length < 3) return res.json([]);

    const snap = await db.collection('empleados').where('userId', '==', adminId).get();
    const hits = [];
    snap.forEach(d => {
      const e = d.data();
      if (e.activo === false) return;
      const nombreN = e.nombreNorm || norm(e.nombre);
      const docN = String(e.documento || '');
      // Coincidencia si el texto contiene el nombre del empleado o viceversa,
      // o si coincide el documento.
      if (nombreN.includes(q) || q.includes(nombreN) || docN === req.query.q?.trim()) {
        hits.push({
          id: d.id, nombre: e.nombre, documento: e.documento,
          cargo: e.cargo || '', tipoContrato: e.tipoContrato, salario: e.salario
        });
      }
    });
    res.json(hits.slice(0, 10));
  } catch (e) {
    console.error('GET empleados/buscar:', e);
    res.status(500).json({ error: 'Error en la búsqueda' });
  }
});

module.exports = router;
