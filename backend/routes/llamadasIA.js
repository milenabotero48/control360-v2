// ============================================================
// Control360 — Rutas de Llamadas IA (Lucy / ElevenLabs)
// Ubicación: backend/routes/llamadasIA.js
// ------------------------------------------------------------
// ✅ FIX LUCY-ELEVEN-002 (2026-07-19):
//   a) Formato de Tools y webhook migrado de Vapi a ElevenLabs:
//      las Tools de ElevenLabs envían el body plano (sin wrapper
//      toolCalls) y esperan un JSON plano de respuesta.
//   b) Secreto compartido nuevo: header 'x-lucy-secret' contra
//      LUCY_WEBHOOK_SECRET (se acepta también ?secret= en la URL
//      porque el webhook post-llamada de ElevenLabs no permite
//      headers personalizados).
//   c) /ejecutar-motor AHORA ES SCOPED: ejecuta SOLO el tenant de
//      la sesión. SuperAdmin puede pasar un adminId explícito.
//      Nunca más una prueba manual dispara llamadas globales.
//   d) Nuevos endpoints (pedido de Sandra — mismo patrón que Anny):
//      POST /programar, GET /programadas, DELETE /programadas/:id,
//      POST /llamada-prueba.
//
// MONTAJE en server.js (sin cambios — mismas dos líneas):
//   app.use('/api/llamadas-ia/publico', llamadasIAPublico);
//   app.use('/api/llamadas-ia', authenticate, llamadasIARouter);
// ============================================================

const express = require('express');
const router = express.Router();          // autenticado
const routerPublico = express.Router();   // público (Tools + webhook ElevenLabs)
const { db, admin } = require('../config/firebase');
const { elegirRecarga } = require('../services/precioRecarga');   // ✅ LUCY-V2-009
const {
  ejecutarMotorLlamadas,
  procesarResultadoLlamada,
  lanzarLlamadaPrueba,
  obtenerConfigTenant,
  guardarCorrida,
  obtenerUltimaCorrida,
  solicitarControlCorrida,
  corridaEstaViva,
  esMesValido,            // ✅ LUCY-MES-004
  mesActualColombia,      // ✅ LUCY-MES-004
  MAX_LLAMADAS_TOPE,      // ✅ LUCY-PAQUETE-005
  SEGUNDOS_TIMBRE_MIN,    // ✅ LUCY-TIMBRE-006
  SEGUNDOS_TIMBRE_MAX,    // ✅ LUCY-TIMBRE-006
  // ✅ LUCY-HORARIO-001 / LUCY-RONDA-001
  ejecutarProgramadasVencidas,
  programarContinuacion,
  cancelarContinuacionesPendientes,
  listarCandidatosRonda,
  abrirRondaLucy,
  programarRondaLucy,
  tenantTieneLucyActiva,
} = require('../services/llamadasIAService');
const horarioCO = require('../services/festivosColombia');   // ✅ LUCY-HORARIO-001
const { obtenerConsumoMes } = require('../services/lucyConsumoService');   // ✅ LUCY-CONSUMO-001

// ✅ LUCY-MES-004 / LUCY-PAQUETE-005 — validación compartida por /ejecutar-motor
// y /programar. Devuelve { error } o { mes, maxLlamadas } ya normalizados.
// `mes` vacío = mes actual (el comportamiento de siempre).
// `maxLlamadas` vacío = sin tope (el comportamiento de siempre).
const leerOpcionesCorrida = (body = {}) => {
  const mesPedido = body.mes ? String(body.mes) : null;
  if (mesPedido && !esMesValido(mesPedido)) {
    return { error: 'El mes debe tener el formato AAAA-MM (por ejemplo 2026-09)' };
  }

  let maxLlamadas = null;
  if (body.maxLlamadas !== undefined && body.maxLlamadas !== null && body.maxLlamadas !== '') {
    const n = Number(body.maxLlamadas);
    if (!Number.isInteger(n) || n < 1 || n > MAX_LLAMADAS_TOPE) {
      return { error: `El paquete debe ser un entero entre 1 y ${MAX_LLAMADAS_TOPE}` };
    }
    maxLlamadas = n;
  }

  return { mes: mesPedido, maxLlamadas };
};

const LUCY_WEBHOOK_SECRET = process.env.LUCY_WEBHOOK_SECRET || process.env.VAPI_WEBHOOK_SECRET;

// ─── HELPER: resolver tenant (patrón estándar del proyecto) ──────────────────
const getAdminId = (req) => req.adminId || req.user?.uid || req.user?.id;

// ═════════════════════════════════════════════════════════════════════════════
// ✅ FIX LUCY-SUPERADMIN-001 (2026-07-26) — BUG BLOQUEANTE
// ─────────────────────────────────────────────────────────────────────────────
// SÍNTOMA: la SuperAdmin abría "Minutos Lucy" en el Panel de Suscriptores y
// recibía 403 "Solo SuperAdmin", con el modal colgado en "Cargando
// configuración…".
//
// CAUSA: estas rutas leían `req.user.superAdmin`, es decir, la marca DENTRO DEL
// JWT. Pero en Control360 la marca `superAdmin` NO viaja en el token: vive
// únicamente en el documento Firestore `users/{uid}`. auth.js la incluye en la
// RESPUESTA del login (para que el frontend pinte el menú Plataforma), no en el
// token firmado. Por eso `req.user.superAdmin` era siempre undefined y TODA
// ruta superadmin de Lucy respondía 403 — para cualquier usuario, incluida ella.
//
// SOLUCIÓN: mismo patrón que superadmin.js, anny.js y orders.js — leer la marca
// desde Firestore. Se cachea en el request para no repetir la lectura.
//
// NOTA DE SEGURIDAD: este cambio es MÁS estricto, no menos. Antes la condición
// era imposible de cumplir; ahora se verifica contra la fuente de verdad. Un
// usuario normal sigue sin poder entrar.
// ═════════════════════════════════════════════════════════════════════════════
const esSuperAdmin = async (req) => {
  if (req._esSuperAdmin !== undefined) return req._esSuperAdmin;
  try {
    const uid = req.user?.uid || req.user?.id;
    if (!uid) { req._esSuperAdmin = false; return false; }
    const doc = await db.collection('users').doc(uid).get();
    req._esSuperAdmin = doc.exists && doc.data().superAdmin === true;
  } catch (e) {
    console.error('[LLAMADAS-IA] Error verificando superAdmin:', e.message);
    req._esSuperAdmin = false; // fail-closed
  }
  return req._esSuperAdmin;
};

// ─── HELPER: auditoría ───────────────────────────────────────────────────────
const auditar = async ({ accion, descripcion, usuarioId, usuarioNombre, datos = {} }) => {
  try {
    await db.collection('audit_logs').add({
      accion, modulo: 'llamadas_ia', descripcion,
      usuarioId, usuarioNombre, datos,
      fecha: new Date().toISOString(),
      timestamp: admin.firestore.FieldValue.serverTimestamp()
    });
  } catch (e) { console.error('Auditoría error:', e); }
};

// ─── Seguridad rutas públicas — ✅ FIX LUCY-ELEVEN-002b ──────────────────────
// Tools: header 'x-lucy-secret'. Webhook post-llamada: ?secret= en la URL
// (ElevenLabs no permite headers personalizados en ese webhook).
const validarSecretoLucy = (req, res, next) => {
  const secreto = req.headers['x-lucy-secret'] || req.query.secret;
  if (!LUCY_WEBHOOK_SECRET || secreto !== LUCY_WEBHOOK_SECRET) {
    console.warn('[LLAMADAS-IA] Intento de acceso público sin secreto válido');
    return res.status(403).json({ error: 'No autorizado' });
  }
  next();
};
routerPublico.use(validarSecretoLucy);

// ═════════════════════════════════════════════════════════════════════════════
// ██████████████████████  RUTAS PÚBLICAS (ElevenLabs)  ████████████████████████
// ═════════════════════════════════════════════════════════════════════════════

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/llamadas-ia/publico/consultar-precio
// Tool que Lucy invoca EN VIVO cuando el cliente pregunta el valor.
// Matching por PALABRAS CLAVE (no substring simple): "Recarga ABC 5 lbs" y
// "Extintor ABC 5 lbs" son productos DISTINTOS — confundirlos sería grave.
// Body (ElevenLabs webhook-tool, plano): { adminId, descripcionEquipo, esRecarga }
// ─────────────────────────────────────────────────────────────────────────────
routerPublico.post('/consultar-precio', async (req, res) => {
  try {
    // ✅ FIX LUCY-ELEVEN-002a: body plano de ElevenLabs; se tolera el formato
    // Vapi legado (message.toolCalls) por si queda alguna prueba vieja apuntando aquí.
    const args = req.body?.message?.toolCalls?.[0]?.function?.arguments || req.body || {};
    const { adminId, descripcionEquipo } = args;   // esRecarga se ignora (LUCY-V2-009)

    if (!adminId || !descripcionEquipo) {
      return res.json({ encontrado: false, mensaje: 'Faltan datos para consultar el precio' });
    }

    // products.js filtra por `creadoPor`, no por `adminId` — mismo patrón aquí
    const prodSnap = await db.collection('products')
      .where('creadoPor', '==', adminId)
      .where('activo', '==', true)
      .limit(500)
      .get();

    // ✅ LUCY-V2-009: Lucy solo cotiza RECARGAS. El parámetro `esRecarga` se
    // ignora a propósito (lo llenaba el modelo y un error daba el precio del
    // equipo nuevo). Ver services/precioRecarga.js.
    const mejorMatch = elegirRecarga(prodSnap.docs.map(d => d.data()), descripcionEquipo);

    if (mejorMatch) {
      return res.json({
        encontrado: true,
        precio: mejorMatch.precioVenta,
        precioTexto: `${Number(mejorMatch.precioVenta).toLocaleString('es-CO')} pesos por unidad`,
        nombreProducto: mejorMatch.nombre,
      });
    }

    return res.json({
      encontrado: false,
      mensaje: 'No se encontró un precio exacto — indica al cliente que un asesor confirma el valor',
    });
  } catch (err) {
    console.error('[LLAMADAS-IA] Error en consultar-precio:', err.message);
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/llamadas-ia/publico/registrar-cierre
// Tool que Lucy invoca SOLO si el cliente aceptó programar el servicio.
// Guarda los datos en `llamadas_ia.datosCierre` para que un humano cree la
// orden — Lucy NUNCA crea la orden directamente (riesgo de negocio).
// ─────────────────────────────────────────────────────────────────────────────
routerPublico.post('/registrar-cierre', async (req, res) => {
  try {
    const args = req.body?.message?.toolCalls?.[0]?.function?.arguments || req.body || {};
    const {
      registroId, nombreCompleto, empresa, nit, direccion, barrio,
      celular, email, horarioAtencion, tipoServicio, diaAcordado, franjaHoraria,
    } = args;

    if (!registroId) {
      return res.json({ ok: false, mensaje: 'Falta registroId' });
    }

    const ref = db.collection('llamadas_ia').doc(registroId);
    const doc = await ref.get();
    if (!doc.exists) {
      return res.json({ ok: false, mensaje: 'Registro no encontrado' });
    }

    // regData.clienteId YA EXISTE desde que el motor creó el registro — Lucy
    // nunca llama a alguien que no esté en `clients` (salvo llamadas de prueba).
    const datosCierre = {
      nombreCompleto: nombreCompleto || null,
      empresa: empresa || null,
      nit: nit || null,
      direccion: direccion || null,
      barrio: barrio || null,
      celular: celular || null,
      email: email || null,
      horarioAtencion: horarioAtencion || null,
      tipoServicio: tipoServicio || null, // 'oficina' | 'domicilio'
      diaAcordado: diaAcordado || null,
      franjaHoraria: franjaHoraria || null,
    };

    await ref.update({
      resultado: 'cerrada',
      estado: 'completada',
      datosCierre,
      fechaAgendada: diaAcordado || null,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    const regData = doc.data();
    if (regData.vencimientoId) {
      await db.collection('vencimientos').doc(regData.vencimientoId).update({
        gestionado: true,
        updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      }).catch(() => {});
    }

    return res.json({ ok: true, mensaje: 'Cierre registrado correctamente' });
  } catch (err) {
    console.error('[LLAMADAS-IA] Error en registrar-cierre:', err.message);
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/llamadas-ia/publico/webhook
// Webhook post-llamada de ElevenLabs (post_call_transcription).
// URL a configurar en ElevenLabs:
//   https://<railway>/api/llamadas-ia/publico/webhook?secret=<LUCY_WEBHOOK_SECRET>
// ─────────────────────────────────────────────────────────────────────────────
routerPublico.post('/webhook', async (req, res) => {
  // Responder rápido primero — mismo patrón que el webhook de WhatsApp
  res.sendStatus(200);
  try {
    await procesarResultadoLlamada(req.body);
  } catch (e) {
    console.error('[LLAMADAS-IA] Error procesando webhook:', e.message);
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// ███████████████████  RUTAS AUTENTICADAS (panel Control360)  █████████████████
// ═════════════════════════════════════════════════════════════════════════════

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/llamadas-ia — Listado para el suscriptor (sus propios registros)
// No expone costos internos del proveedor — solo visibles para SuperAdmin.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  // ✅ LUCY-LECTURAS-008 (2026-12-02): antes leía hasta 1.000 registros CON
  // transcripción en cada refresco (cada 10 s durante una corrida). Ahora trae
  // las últimas N (por defecto 50, máx. 200), ordenadas en Firestore, SIN
  // transcripción ni resumen IA: esos se piden al abrir el detalle.
  // Índices: adminId ASC + createdAt DESC; adminId + resultado + createdAt DESC.
  // Sin índice cae al camino anterior (lee el tenant y filtra en memoria).
  try {
    const adminId = getAdminId(req);
    const { resultado } = req.query;
    const limite = Math.min(Math.max(parseInt(req.query.limite, 10) || 50, 1), 200);

    const liviano = (d) => {
      const data = { id: d.id, ...d.data() };
      delete data.costoVapiUSD;         // legado Vapi
      delete data.costoCreditosEleven;  // costo interno ElevenLabs
      delete data.transcripcion;        // LUCY-LECTURAS-008: se pide en el detalle
      return data;
    };

    let lista;
    try {
      let q = db.collection('llamadas_ia').where('adminId', '==', adminId);
      if (resultado) q = q.where('resultado', '==', resultado);
      const snap = await q.orderBy('createdAt', 'desc').limit(limite).get();
      lista = snap.docs.map(liviano);
    } catch (e) {
      if (!(e.code === 9 || /index/i.test(e.message || ''))) throw e;
      console.warn(`[LUCY-LECTURAS-008] Falta índice llamadas_ia adminId${resultado ? '+resultado' : ''}+createdAt DESC — camino lento. Crear con el enlace de Firestore.`);
      const snap = await db.collection('llamadas_ia').where('adminId', '==', adminId).get();
      lista = snap.docs.map(liviano)
        .filter(l => !resultado || l.resultado === resultado)
        .sort((a, b) => (b.createdAt?._seconds || b.createdAt?.seconds || 0) - (a.createdAt?._seconds || a.createdAt?.seconds || 0))
        .slice(0, limite);
    }
    return res.json(lista);
  } catch (err) {
    console.error('GET /llamadas-ia:', err);
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ✅ LUCY-LECTURAS-008 — GET /api/llamadas-ia/registro/:id
// Detalle de UNA llamada con transcripción (1 lectura, al abrir el modal).
// ─────────────────────────────────────────────────────────────────────────────
router.get('/registro/:id', async (req, res) => {
  try {
    const adminId = getAdminId(req);
    const doc = await db.collection('llamadas_ia').doc(req.params.id).get();
    if (!doc.exists) return res.status(404).json({ error: 'No encontrada' });
    const data = { id: doc.id, ...doc.data() };
    if (data.adminId !== adminId && !(await esSuperAdmin(req))) {
      return res.status(404).json({ error: 'No encontrada' }); // multi-tenant: no se revela que existe
    }
    delete data.costoVapiUSD;
    delete data.costoCreditosEleven;
    return res.json(data);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/llamadas-ia/resumen — Tarjetas del mes (suscriptor)
// ─────────────────────────────────────────────────────────────────────────────
router.get('/resumen', async (req, res) => {
  try {
    const adminId = getAdminId(req);
    // ✅ LUCY-CONSUMO-001: antes .limit(2000) — con 1.995 llamadas el contador
    // estaba a punto de congelarse en 2.000 sin aviso. Se lee todo el tenant,
    // pero solo los 3 campos que se usan (respuesta liviana).
    const snap = await db.collection('llamadas_ia').where('adminId', '==', adminId)
      .select('esPrueba', 'resultado', 'estado').get();

    const resumen = {
      total: 0, cerrada: 0, reagendada: 0, inactivo_cliente: 0,
      escalado_asesor: 0, no_interesado: 0, sin_respuesta: 0, en_curso: 0,
    };
    snap.docs.forEach(d => {
      const data = d.data();
      if (data.esPrueba) return; // las pruebas no contaminan las métricas
      resumen.total++;
      const r = data.resultado || (data.estado === 'en_curso' ? 'en_curso' : null);
      if (r && resumen[r] !== undefined) resumen[r]++;
    });

    return res.json(resumen);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ✅ LUCY-CONSUMO-001 — GET /api/llamadas-ia/consumo?mes=YYYY-MM[&detalle=0]
// Consumo del mes CALENDARIO en que se hicieron las llamadas (hora Colombia),
// no por mes de vencimiento. Unidad de cobro = llamada realizada.
// Devuelve resumen + detalle por cliente (días llamado, total, resultado).
// SuperAdmin puede consultar otro tenant con &adminId=<uid>.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/consumo', async (req, res) => {
  try {
    let adminId = getAdminId(req);
    if (req.query.adminId && req.query.adminId !== adminId) {
      if (!(await esSuperAdmin(req))) return res.status(403).json({ error: 'Solo SuperAdmin' });
      adminId = String(req.query.adminId);
    }
    const conDetalle = req.query.detalle !== '0';
    const data = await obtenerConsumoMes(adminId, req.query.mes, { conDetalle });
    return res.json(data);
  } catch (err) {
    console.error('[LUCY-CONSUMO-001] GET /consumo:', err);
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/llamadas-ia/superadmin/resumen — Vista global (solo Sandra)
// ─────────────────────────────────────────────────────────────────────────────
router.get('/superadmin/resumen', async (req, res) => {
  try {
    if (!(await esSuperAdmin(req))) {
      return res.status(403).json({ error: 'Solo SuperAdmin' });
    }
    const { mes } = req.query; // 'YYYY-MM'
    let snap = await db.collection('llamadas_ia').limit(5000).get();
    let docs = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    if (mes) docs = docs.filter(l => (l.mesVencimiento || '').startsWith(mes));

    const porTenant = {};
    for (const l of docs) {
      if (!porTenant[l.adminId]) {
        porTenant[l.adminId] = {
          adminId: l.adminId, total: 0, cerradas: 0,
          costoCreditosEleven: 0, costoFacturadoCOP: 0,
        };
      }
      const t = porTenant[l.adminId];
      t.total++;
      if (l.resultado === 'cerrada') t.cerradas++;
      t.costoCreditosEleven += Number(l.costoCreditosEleven) || 0;
      t.costoFacturadoCOP += Number(l.costoFacturadoCOP) || 0;
    }

    const resultado = [];
    for (const t of Object.values(porTenant)) {
      const userDoc = await db.collection('users').doc(t.adminId).get();
      resultado.push({
        ...t,
        nombreEmpresa: userDoc.exists ? (userDoc.data().empresa || userDoc.data().nombre) : t.adminId,
      });
    }

    return res.json(resultado);
  } catch (err) {
    console.error('GET /llamadas-ia/superadmin/resumen:', err);
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/llamadas-ia/config — Activación + tope de minutos del tenant
// ─────────────────────────────────────────────────────────────────────────────
router.get('/config', async (req, res) => {
  try {
    const adminId = getAdminId(req);
    const userDoc = await db.collection('users').doc(adminId).get();
    const modulos = userDoc.exists ? (userDoc.data().modulos || []) : [];
    const activo = modulos.includes('llamadas_ia');
    const config = activo ? await obtenerConfigTenant(adminId) : null;
    return res.json({
      activo,
      topeMinutosMes: config?.topeMinutosMes ?? null,
      minutosConsumidosMes: config?.minutosConsumidosMes ?? null,
      maxIntentos: config?.maxIntentos ?? null,
      segundosTimbre: config?.segundosTimbre ?? null,   // ✅ LUCY-TIMBRE-006
      mesActual: mesActualColombia(),                   // ✅ LUCY-MES-004
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/llamadas-ia/superadmin/config/:adminId — ✅ LUCY-MINUTOS-001
// Tope y consumo del mes de UN suscriptor (para el panel de suscriptores).
// ─────────────────────────────────────────────────────────────────────────────
router.get('/superadmin/config/:adminId', async (req, res) => {
  try {
    if (!(await esSuperAdmin(req))) return res.status(403).json({ error: 'Solo SuperAdmin' });
    const { adminId } = req.params;
    const userDoc = await db.collection('users').doc(adminId).get();
    if (!userDoc.exists) return res.status(404).json({ error: 'Suscriptor no encontrado' });

    const config = await obtenerConfigTenant(adminId);
    return res.json({
      adminId,
      activo: (userDoc.data().modulos || []).includes('llamadas_ia'),
      topeMinutosMes: config.topeMinutosMes,
      minutosConsumidosMes: config.minutosConsumidosMes,
      maxIntentos: config.maxIntentos,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// PUT /api/llamadas-ia/superadmin/config/:adminId — ✅ LUCY-MINUTOS-001
// Fija el tope de minutos/mes de Lucy para un suscriptor (plan comercial).
// ANTES el tope solo existía en la variable de entorno (120 min para todos) y
// solo se podía cambiar tocando la base de datos a mano.
// Body: { topeMinutosMes: number }
// ─────────────────────────────────────────────────────────────────────────────
router.put('/superadmin/config/:adminId', async (req, res) => {
  try {
    if (!(await esSuperAdmin(req))) return res.status(403).json({ error: 'Solo SuperAdmin' });
    const { adminId } = req.params;
    const tope = Number(req.body?.topeMinutosMes);

    if (!Number.isFinite(tope) || tope < 0 || tope > 100000) {
      return res.status(400).json({ error: 'topeMinutosMes debe ser un número entre 0 y 100000' });
    }

    const userDoc = await db.collection('users').doc(adminId).get();
    if (!userDoc.exists) return res.status(404).json({ error: 'Suscriptor no encontrado' });

    const cambios = {
      topeMinutosMes: Math.round(tope),
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
      actualizadoPor: req.user?.nombre || req.user?.email || 'superadmin',
    };

    // ✅ LUCY-CAPACIDAD-001: intentos por cliente/mes configurables por plan.
    // Opcional — si no viene en el body, no se toca el valor actual.
    if (req.body?.maxIntentos !== undefined) {
      const intentos = Number(req.body.maxIntentos);
      if (!Number.isInteger(intentos) || intentos < 1 || intentos > 5) {
        return res.status(400).json({ error: 'maxIntentos debe ser un entero entre 1 y 5' });
      }
      cambios.maxIntentos = intentos;
    }

    // ✅ LUCY-TIMBRE-006: segundos de timbre antes de colgar (~6 s por timbre
    // en Colombia, así que 20 s ≈ 3 timbres). Opcional: si no viene, no se toca.
    if (req.body?.segundosTimbre !== undefined) {
      const seg = Number(req.body.segundosTimbre);
      if (!Number.isInteger(seg) || seg < SEGUNDOS_TIMBRE_MIN || seg > SEGUNDOS_TIMBRE_MAX) {
        return res.status(400).json({ error: `segundosTimbre debe ser un entero entre ${SEGUNDOS_TIMBRE_MIN} y ${SEGUNDOS_TIMBRE_MAX}` });
      }
      cambios.segundosTimbre = seg;
    }

    // merge: NUNCA se toca el histórico de consumo del tenant.
    await db.collection('llamadas_ia_config').doc(adminId).set(cambios, { merge: true });

    await auditar({
      accion: 'config_tope_minutos',
      descripcion: `Tope de minutos de Lucy fijado en ${Math.round(tope)} min/mes para el suscriptor ${adminId}`,
      usuarioId: getAdminId(req),
      usuarioNombre: req.user?.nombre || '',
      datos: { adminIdObjetivo: adminId, topeMinutosMes: Math.round(tope), maxIntentos: cambios.maxIntentos, segundosTimbre: cambios.segundosTimbre },
    });

    const config = await obtenerConfigTenant(adminId);
    return res.json({ ok: true, ...config });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/llamadas-ia/ejecutar-motor — Disparo MANUAL "Lanzar llamadas ahora"
// ✅ FIX LUCY-ELEVEN-002c: SCOPED al tenant de la sesión. SuperAdmin puede
// pasar { adminId } en el body para correr otro tenant puntual. NUNCA global.
// ─────────────────────────────────────────────────────────────────────────────
router.post('/ejecutar-motor', async (req, res) => {
  try {
    const superAdmin = await esSuperAdmin(req);
    if (req.user?.role !== 'admin' && !superAdmin) {
      return res.status(403).json({ error: 'Solo el administrador puede lanzar llamadas manualmente' });
    }

    const adminIdSesion = getAdminId(req);
    const adminIdObjetivo = (superAdmin && req.body?.adminId) ? req.body.adminId : adminIdSesion;

    // ✅ LUCY-MES-004 / LUCY-PAQUETE-005
    const opciones = leerOpcionesCorrida(req.body);
    if (opciones.error) return res.status(400).json({ error: opciones.error });
    const mesCorrida = opciones.mes || mesActualColombia();

    await auditar({
      accion: 'lanzar_motor_manual',
      descripcion: `Lanzamiento manual de llamadas IA para tenant ${adminIdObjetivo} — mes ${mesCorrida}${opciones.maxLlamadas ? `, paquete de ${opciones.maxLlamadas}` : ', sin tope'}`,
      usuarioId: adminIdSesion,
      usuarioNombre: req.user?.nombre || '',
      datos: { adminIdObjetivo, mes: mesCorrida, maxLlamadas: opciones.maxLlamadas },
    });

    // ✅ LUCY-ASINCRONO-001: NO se espera al motor. Con el ritmo de llamadas
    // que impone el límite de concurrencia del plan, una base de 120 clientes
    // tarda ~40 minutos — ninguna petición HTTP sobrevive eso. Se responde de
    // inmediato y el avance se sigue por GET /corrida.
    // ✅ LUCY-PARADA-002: solo bloquea si la corrida está VIVA. Antes, un
    // reinicio del backend dejaba el documento en 'en_curso' para siempre y
    // nadie podía volver a lanzar llamadas nunca — sin forma de destrabarlo
    // desde la interfaz.
    const yaCorriendo = await obtenerUltimaCorrida(adminIdObjetivo);
    if (corridaEstaViva(yaCorriendo)) {
      return res.status(409).json({ error: 'Ya hay una corrida en curso. Espera a que termine o púlsala en Pausar.' });
    }

    // ✅ LUCY-HORARIO-001: el horario es fijo para todos. Fuera de la ventana
    // la corrida no se pierde: queda programada para la próxima apertura.
    if (!horarioCO.enVentanaLlamadas()) {
      const fechaHora = horarioCO.siguienteAperturaVentana();
      await db.collection('llamadas_ia_programadas').add({
        adminId: adminIdObjetivo, fechaHora, tipo: 'mes',
        mes: opciones.mes, maxLlamadas: opciones.maxLlamadas,
        estado: 'pendiente', creadaPor: req.user?.nombre || adminIdSesion,
        createdAt: admin.firestore.FieldValue.serverTimestamp(),
      });
      return res.status(202).json({
        iniciado: false, enEsperaHorario: true, fechaHora,
        mensaje: `Fuera del horario de llamadas (${horarioCO.HORARIO_TEXTO}). Lucy arranca sola el ${horarioCO.fechaHoraBonita(fechaHora)}.`,
      });
    }
    await cancelarContinuacionesPendientes(adminIdObjetivo).catch(() => 0);

    await guardarCorrida(adminIdObjetivo, {
      estado: 'en_curso', lanzadas: 0, totalObjetivo: null,
      tipo: 'mes', motivoDetencion: null, reanudaAt: null,   // ✅ LUCY-RONDA-001
      mes: mesCorrida,                      // ✅ LUCY-MES-004
      paquete: opciones.maxLlamadas,        // ✅ LUCY-PAQUETE-005
      llamandoAhora: null, clienteAhora: null,
      iniciadaPor: req.user?.nombre || adminIdSesion,
      iniciadaAt: new Date().toISOString(),
      // ✅ LUCY-PARADA-001: se limpia la señal y la cola de una corrida frenada
      // antes. Si no, una pausa vieja detendría esta corrida en la 1ª llamada.
      senalControl: null,
      pendientes: [],
      pendientesCount: 0,
    });

    ejecutarMotorLlamadas({
      soloAdminId: adminIdObjetivo,
      tipoCorrida: 'mes',
      mes: opciones.mes,                    // ✅ LUCY-MES-004 (null = mes actual)
      maxLlamadas: opciones.maxLlamadas,    // ✅ LUCY-PAQUETE-005 (null = sin tope)
    })
      .catch(async (e) => {
        console.error('[LLAMADAS-IA] Corrida en segundo plano falló:', e.message);
        await guardarCorrida(adminIdObjetivo, { estado: 'error', error: e.message });
      });

    return res.status(202).json({
      iniciado: true,
      mes: mesCorrida,
      maxLlamadas: opciones.maxLlamadas,
      mensaje: `Lucy empezó a llamar los vencimientos de ${mesCorrida}${opciones.maxLlamadas ? ` — paquete de ${opciones.maxLlamadas}` : ''}. El avance se actualiza solo en esta pantalla.`,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/llamadas-ia/corrida — ✅ LUCY-ASINCRONO-001
// Estado de la última corrida del tenant: si está en curso, a quién llama Lucy
// en este momento; si terminó, el resumen con el desglose de omisiones.
// ─────────────────────────────────────────────────────────────────────────────
router.get('/corrida', async (req, res) => {
  try {
    const adminId = getAdminId(req);
    const corrida = await obtenerUltimaCorrida(adminId);
    return res.json(corrida || { estado: 'ninguna' });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/llamadas-ia/corrida/detener — ✅ LUCY-PARADA-001
// Freno de emergencia. Body: { modo: 'pausar' | 'cancelar' } (default 'pausar').
//
// No mata el proceso: deja una señal que el motor lee ANTES de cada llamada.
// Por eso la respuesta es "se detendrá en segundos", no "detenida": puede haber
// una llamada ya marcada en vuelo, y esa no se puede deshacer.
// ─────────────────────────────────────────────────────────────────────────────
router.post('/corrida/detener', async (req, res) => {
  try {
    const superAdmin = await esSuperAdmin(req);
    if (req.user?.role !== 'admin' && !superAdmin) {
      return res.status(403).json({ error: 'Solo el administrador puede detener las llamadas' });
    }

    const adminIdSesion = getAdminId(req);
    // Ownership multi-tenant: solo SuperAdmin puede frenar la corrida de otro.
    const adminIdObjetivo = (superAdmin && req.body?.adminId) ? req.body.adminId : adminIdSesion;

    const modo = req.body?.modo === 'cancelar' ? 'cancelar' : 'pausar';
    const resultado = await solicitarControlCorrida(adminIdObjetivo, modo);
    if (!resultado.ok) return res.status(400).json({ error: resultado.error });

    await auditar({
      accion: modo === 'cancelar' ? 'cancelar_corrida' : 'pausar_corrida',
      descripcion: `Corrida de llamadas IA ${modo === 'cancelar' ? 'cancelada' : 'pausada'} manualmente (tenant ${adminIdObjetivo})`,
      usuarioId: adminIdSesion,
      usuarioNombre: req.user?.nombre || '',
      datos: { adminIdObjetivo, modo },
    });

    // ✅ LUCY-PARADA-002: si el motor ya estaba muerto (reinicio del backend),
    // se cerró el registro al instante — hay que decirlo con claridad, porque
    // "pausada" haría creer que quedan pendientes recuperables y no es así.
    if (resultado.huerfana) {
      return res.json({
        ok: true,
        modo,
        huerfana: true,
        mensaje: 'La corrida ya no estaba activa (el servidor se reinició). Se cerró el registro: Lucy no está llamando y ya puedes lanzar una corrida nueva.',
      });
    }

    return res.json({
      ok: true,
      modo,
      mensaje: modo === 'cancelar'
        ? 'Corrida cancelada. Las llamadas ya marcadas terminan solas; no se marcan más.'
        : 'Corrida pausada. Los pendientes quedan guardados para continuar cuando quieras.',
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/llamadas-ia/corrida/reanudar — ✅ LUCY-PARADA-001
// Retoma una corrida PAUSADA exactamente donde quedó, usando la cola guardada.
// No es lo mismo que "Lanzar ahora": lanzar re-evalúa toda la base del mes y
// volvería a llamar a quien ya recibió llamada (gastando un intento y minutos).
// ─────────────────────────────────────────────────────────────────────────────
router.post('/corrida/reanudar', async (req, res) => {
  try {
    const superAdmin = await esSuperAdmin(req);
    if (req.user?.role !== 'admin' && !superAdmin) {
      return res.status(403).json({ error: 'Solo el administrador puede reanudar las llamadas' });
    }

    const adminIdSesion = getAdminId(req);
    const adminIdObjetivo = (superAdmin && req.body?.adminId) ? req.body.adminId : adminIdSesion;

    const corrida = await obtenerUltimaCorrida(adminIdObjetivo);
    if (!corrida || corrida.estado !== 'pausada') {
      return res.status(400).json({ error: 'No hay ninguna corrida pausada para continuar' });
    }
    const pendientes = Array.isArray(corrida.pendientes) ? corrida.pendientes : [];
    if (!pendientes.length) {
      return res.status(400).json({ error: 'La corrida pausada no tiene llamadas pendientes' });
    }

    // ✅ LUCY-HORARIO-001: fuera del horario no se reanuda; queda para la
    // apertura (si la pausa fue por horario, esa continuación ya existe).
    if (!horarioCO.enVentanaLlamadas()) {
      const fechaHora = horarioCO.siguienteAperturaVentana();
      if (corrida.motivoDetencion !== 'horario') {
        await cancelarContinuacionesPendientes(adminIdObjetivo).catch(() => 0);
        await programarContinuacion(adminIdObjetivo, pendientes, fechaHora, 'continuacion', req.user?.nombre || adminIdSesion);
        await guardarCorrida(adminIdObjetivo, { reanudaAt: fechaHora });
      }
      return res.status(202).json({
        iniciado: false, enEsperaHorario: true, fechaHora,
        mensaje: `Fuera del horario de llamadas. Las ${pendientes.length} pendiente(s) salen solas el ${horarioCO.fechaHoraBonita(fechaHora)}.`,
      });
    }
    await cancelarContinuacionesPendientes(adminIdObjetivo).catch(() => 0);

    await auditar({
      accion: 'reanudar_corrida',
      descripcion: `Corrida de llamadas IA reanudada — ${pendientes.length} pendiente(s) (tenant ${adminIdObjetivo})`,
      usuarioId: adminIdSesion,
      usuarioNombre: req.user?.nombre || '',
      datos: { adminIdObjetivo, pendientes: pendientes.length },
    });

    await guardarCorrida(adminIdObjetivo, {
      estado: 'en_curso',
      lanzadas: 0,
      totalObjetivo: pendientes.length,
      llamandoAhora: null,
      clienteAhora: null,
      senalControl: null,
      motivoDetencion: null, reanudaAt: null,   // ✅ LUCY-HORARIO-001
      reanudadaAt: new Date().toISOString(),
      reanudadaPor: req.user?.nombre || adminIdSesion,
    });

    // Mismo patrón asíncrono que /ejecutar-motor: 202 y el avance por GET /corrida.
    ejecutarMotorLlamadas({
      soloAdminId: adminIdObjetivo,
      soloVencimientoIds: pendientes,
      tipoCorrida: corrida.tipo || 'reanudar',
    }).catch(async (e) => {
      console.error('[LLAMADAS-IA] Corrida reanudada falló:', e.message);
      await guardarCorrida(adminIdObjetivo, { estado: 'error', error: e.message });
    });

    return res.status(202).json({
      iniciado: true,
      pendientes: pendientes.length,
      mensaje: `Lucy retomó la corrida — ${pendientes.length} llamada(s) pendiente(s).`,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/llamadas-ia/llamada-prueba — ✅ FIX LUCY-ELEVEN-002d
// Llamada de prueba a un número puntual (validar guion/voz sin clientes reales)
// Body: { telefono }
// ─────────────────────────────────────────────────────────────────────────────
router.post('/llamada-prueba', async (req, res) => {
  try {
    if (req.user?.role !== 'admin' && !(await esSuperAdmin(req))) {
      return res.status(403).json({ error: 'Solo el administrador puede lanzar llamadas de prueba' });
    }
    const adminId = getAdminId(req);
    const { telefono, tipoUso } = req.body || {};
    if (!telefono) return res.status(400).json({ error: 'Falta el teléfono' });

    // ✅ LUCY-CAPACIDAD-001: permite probar el guion corto (mostrador) o el
    // largo (agendamiento de técnico) por separado, sin tocar clientes reales.
    const tipoValido = ['vehicular', 'empresa'].includes(tipoUso) ? tipoUso : 'empresa';
    const resultado = await lanzarLlamadaPrueba({ adminId, telefono, tipoUso: tipoValido });
    if (!resultado.ok) return res.status(400).json({ error: resultado.error });

    await auditar({
      accion: 'llamada_prueba',
      descripcion: `Llamada de prueba de Lucy a ${telefono}`,
      usuarioId: adminId,
      usuarioNombre: req.user?.nombre || '',
    });

    return res.json(resultado);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/llamadas-ia/programar — ✅ FIX LUCY-ELEVEN-002d (igual que Anny)
// Programa una corrida del motor para el día y hora elegidos (hora Colombia).
// Body: { fecha: 'YYYY-MM-DD', hora: 'HH:mm' }
// ─────────────────────────────────────────────────────────────────────────────
router.post('/programar', async (req, res) => {
  try {
    if (req.user?.role !== 'admin' && !(await esSuperAdmin(req))) {
      return res.status(403).json({ error: 'Solo el administrador puede programar llamadas' });
    }
    const adminId = getAdminId(req);
    const { fecha, hora } = req.body || {};

    if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha || '') || !/^\d{2}:\d{2}$/.test(hora || '')) {
      return res.status(400).json({ error: 'Fecha u hora inválidas (formato AAAA-MM-DD y HH:mm)' });
    }

    // ✅ LUCY-MES-004 / LUCY-PAQUETE-005: la programación conserva la decisión.
    const opciones = leerOpcionesCorrida(req.body);
    if (opciones.error) return res.status(400).json({ error: opciones.error });

    const fechaHoraPedida = `${fecha}T${hora}`;
    const ahoraCO = new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 16);
    if (fechaHoraPedida <= ahoraCO) {
      return res.status(400).json({ error: 'La fecha y hora deben ser futuras' });
    }
    // ✅ LUCY-HORARIO-001: una hora fuera de la ventana fija se corre a la
    // apertura siguiente y se avisa — nunca se programa de noche ni en festivo.
    const fechaHora = horarioCO.siguienteAperturaVentana(horarioCO.msDeFechaHoraCO(fechaHoraPedida));
    const ajustada = fechaHora !== fechaHoraPedida;

    const ref = await db.collection('llamadas_ia_programadas').add({
      adminId,
      fechaHora,
      mes: opciones.mes,                 // ✅ LUCY-MES-004 (null = mes actual al ejecutar)
      maxLlamadas: opciones.maxLlamadas, // ✅ LUCY-PAQUETE-005 (null = sin tope)
      estado: 'pendiente',
      creadaPor: req.user?.nombre || adminId,
      createdAt: admin.firestore.FieldValue.serverTimestamp(),
    });

    await auditar({
      accion: 'programar_llamadas',
      descripcion: `Corrida de llamadas IA programada para ${fecha} ${hora}`,
      usuarioId: adminId,
      usuarioNombre: req.user?.nombre || '',
      datos: { fechaHora, mes: opciones.mes, maxLlamadas: opciones.maxLlamadas },
    });

    return res.json({
      ok: true, id: ref.id, fechaHora, mes: opciones.mes, maxLlamadas: opciones.maxLlamadas,
      ajustada,
      mensaje: ajustada ? `Esa hora está fuera del horario de llamadas; quedó para el ${horarioCO.fechaHoraBonita(fechaHora)}.` : null,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// ✅ LUCY-RONDA-001 — Ronda nueva de Lucy para clientes rezagados
// Solo el administrador del tenant (o el SuperAdmin): cada ronda gasta minutos.
// ═════════════════════════════════════════════════════════════════════════════
const adminObjetivoRonda = async (req) => {
  const superAdmin = await esSuperAdmin(req);
  if (req.user?.role !== 'admin' && !superAdmin) return { error: 'Solo el administrador puede ordenar una ronda de Lucy' };
  const adminIdSesion = getAdminId(req);
  const adminId = (superAdmin && (req.body?.adminId || req.query?.adminId)) ? (req.body?.adminId || req.query?.adminId) : adminIdSesion;
  return { adminId, adminIdSesion };
};

// GET /api/llamadas-ia/ronda/candidatos — rezagados, con el motivo de cada uno
router.get('/ronda/candidatos', async (req, res) => {
  try {
    const t = await adminObjetivoRonda(req);
    if (t.error) return res.status(403).json({ error: t.error });
    const data = await listarCandidatosRonda(t.adminId);
    return res.json({ ...data, enVentana: horarioCO.enVentanaLlamadas(), proximaApertura: horarioCO.siguienteAperturaVentana() });
  } catch (err) {
    console.error('[LUCY-RONDA-001] candidatos:', err.message);
    return res.status(500).json({ error: err.message });
  }
});

// POST /api/llamadas-ia/ronda
// Body: { vencimientoIds: [...], avisarWhatsApp: true|false, fecha?: 'YYYY-MM-DD', hora?: 'HH:mm' }
router.post('/ronda', async (req, res) => {
  try {
    const t = await adminObjetivoRonda(req);
    if (t.error) return res.status(403).json({ error: t.error });
    const { adminId, adminIdSesion } = t;
    const { vencimientoIds, avisarWhatsApp = true, fecha, hora } = req.body || {};

    if (!Array.isArray(vencimientoIds) || !vencimientoIds.length) {
      return res.status(400).json({ error: 'Selecciona al menos un cliente' });
    }
    if (vencimientoIds.length > 400) {
      return res.status(400).json({ error: 'Máximo 400 equipos por ronda. Divide la selección.' });
    }
    if (!(await tenantTieneLucyActiva(adminId))) {
      return res.status(400).json({ error: 'Lucy no está activa para esta empresa' });
    }

    // Inicio: lo pedido (corrido a la ventana) o la próxima apertura
    let inicio;
    if (fecha || hora) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha || '') || !/^\d{2}:\d{2}$/.test(hora || '')) {
        return res.status(400).json({ error: 'Fecha u hora inválidas (AAAA-MM-DD y HH:mm)' });
      }
      const pedida = `${fecha}T${hora}`;
      const ahoraCO = new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 16);
      if (pedida < ahoraCO) return res.status(400).json({ error: 'La fecha y hora deben ser futuras' });
      inicio = horarioCO.siguienteAperturaVentana(horarioCO.msDeFechaHoraCO(pedida));
    } else {
      inicio = horarioCO.siguienteAperturaVentana();
    }

    const usuario = req.user?.nombre || req.user?.email || adminIdSesion;
    const { aceptados, rechazados } = await abrirRondaLucy({ adminId, vencimientoIds, usuario });
    if (!aceptados.length) {
      return res.status(400).json({ error: 'Ningún equipo seleccionado puede recibir ronda nueva', rechazados });
    }

    const ids = aceptados.map(v => v.id);
    const plan = await programarRondaLucy({ adminId, vencimientoIds: ids, inicio, avisoAnny: !!avisarWhatsApp, creadaPor: usuario });
    const clientes = new Set(aceptados.map(v => v.clienteId)).size;

    await auditar({
      accion: 'ronda_lucy',
      descripcion: `Ronda nueva de Lucy: ${clientes} cliente(s), ${ids.length} equipo(s)${avisarWhatsApp ? ', con aviso por WhatsApp' : ''} — desde ${inicio}`,
      usuarioId: adminIdSesion,
      usuarioNombre: req.user?.nombre || '',
      datos: { adminId, vencimientoIds: ids, rechazados: rechazados.length, fechas: plan.fechas, avisarWhatsApp: !!avisarWhatsApp },
    });

    // Si ya estamos en horario, no se espera al cron de 15 min
    const ahoraMismo = horarioCO.enVentanaLlamadas() && inicio <= new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 16);
    if (ahoraMismo) ejecutarProgramadasVencidas().catch(e => console.error('[LUCY-RONDA-001]', e.message));

    const cuando = ahoraMismo
      ? (avisarWhatsApp ? 'Anny avisa ya por WhatsApp y Lucy empieza a llamar en 1 hora' : 'Lucy empieza a llamar ya')
      : `${avisarWhatsApp ? 'Anny avisa y Lucy llama' : 'Lucy empieza'} el ${horarioCO.fechaHoraBonita(inicio)}`;
    return res.json({
      ok: true,
      clientes,
      equipos: ids.length,
      rechazados,
      fechas: plan.fechas,
      mensaje: `Ronda lista para ${clientes} cliente(s). ${cuando}. Un intento por día hábil (${plan.fechas.length} en total).` +
        (rechazados.length ? ` ${rechazados.length} equipo(s) no entraron.` : ''),
    });
  } catch (err) {
    console.error('[LUCY-RONDA-001] crear:', err.message);
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// GET /api/llamadas-ia/programadas — Corridas programadas del tenant
// ─────────────────────────────────────────────────────────────────────────────
router.get('/programadas', async (req, res) => {
  try {
    const adminId = getAdminId(req);
    const snap = await db.collection('llamadas_ia_programadas')
      .where('adminId', '==', adminId)
      .limit(100)
      .get();
    const lista = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    lista.sort((a, b) => (a.fechaHora || '').localeCompare(b.fechaHora || ''));
    return res.json(lista);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// DELETE /api/llamadas-ia/programadas/:id — Cancelar una corrida programada
// Valida ownership del tenant (regla multi-tenant del proyecto).
// ─────────────────────────────────────────────────────────────────────────────
router.delete('/programadas/:id', async (req, res) => {
  try {
    const adminId = getAdminId(req);
    const ref = db.collection('llamadas_ia_programadas').doc(req.params.id);
    const doc = await ref.get();
    if (!doc.exists) return res.status(404).json({ error: 'No encontrada' });
    if (doc.data().adminId !== adminId) {
      return res.status(403).json({ error: 'No autorizado' }); // ownership multi-tenant
    }
    if (doc.data().estado !== 'pendiente') {
      return res.status(400).json({ error: 'Solo se pueden cancelar corridas pendientes' });
    }
    await ref.update({ estado: 'cancelada', updatedAt: admin.firestore.FieldValue.serverTimestamp() });
    return res.json({ ok: true });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

module.exports = { router, routerPublico };
