// ============================================================
// Control360 — Lau · rutas
// Ubicación: backend/routes/lau.js  (montado en /api/lau con authenticate)
// ✅ LAU-001 (Fase 1) · LAU-DEMO-001
// ------------------------------------------------------------
//   GET  /api/lau/estado              ¿Lau está activa para mi empresa? (plan/prueba)
//   GET  /api/lau/hoy                 mis resúmenes de hoy + bienvenida si estuve ausente
//   GET  /api/lau/config              umbrales de las alertas (solo Admin)
//   PUT  /api/lau/config              guardar umbrales (solo Admin)
//   POST /api/lau/generar             generar ya un resumen, para pruebas (solo Admin)
//   POST /api/lau/chat                pregunta de uso, respondida con los manuales (LAU-003)
//   GET  /api/lau/superadmin/:adminId          plan de Lau de un suscriptor
//   POST /api/lau/superadmin/:adminId/demo     iniciar prueba de 15 días
//   POST /api/lau/superadmin/:adminId/pagado   pasar a plan pagado
//
// El adminId SIEMPRE sale de la sesión (req.adminId), nunca del cuerpo.
// Las rutas de SuperAdmin son las únicas que reciben un adminId, y
// verifican superAdmin === true antes de hacer nada.
// ============================================================
const express = require('express');
const router = express.Router();
const { db } = require('../config/firebase');
const { esSuperAdmin } = require('../middleware/auth');
const { estadoLau, iniciarDemo, marcarPagado, DIAS_DEMO } = require('../services/lau/acceso');
const { obtenerConfig, guardarConfig, CATALOGO } = require('../services/lau/config');
const { generarResumenesTenant, resumenesDelDia, bienvenida, MOMENTOS } = require('../services/lau/resumenes');
const { hoyCO } = require('../services/lau/datos');
const { preguntar } = require('../services/lau/chat'); // ✅ LAU-003

const adminDe = (req) => req.adminId || req.user?.uid || req.user?.id;
const usuarioDe = (req) => ({
  id: req.user?.uid || req.user?.id,
  role: req.user?.role || 'admin',
  nombre: req.user?.nombre || req.user?.email || '',
});
const soloAdmin = (req, res, next) => (req.user?.role === 'admin'
  ? next()
  : res.status(403).json({ error: 'Solo el administrador puede hacer esto' }));

// Lau apagada (sin módulo o prueba vencida) → 403 con el motivo, para que
// la burbuja sepa si no mostrarse o mostrar "tu prueba terminó".
async function requiereLau(req, res, next) {
  try {
    const estado = await estadoLau(adminDe(req));
    if (!estado.activo) return res.status(403).json({ error: 'LAU_INACTIVA', ...estado });
    req.estadoLau = estado;
    next();
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
}

router.get('/estado', async (req, res) => {
  try {
    res.json(await estadoLau(adminDe(req)));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

const ultimaAutoGeneracion = new Map();
router.get('/hoy', requiereLau, async (req, res) => {
  try {
    const adminId = adminDe(req);
    const usuario = usuarioDe(req);
    const fecha = hoyCO();
    // ✅ LAU-003: si Lau se activó hoy después de la hora del resumen (o el
    // usuario es nuevo), no hay nada que mostrar hasta el día siguiente. En
    // ese caso se genera YA el resumen que corresponde a esta hora. El
    // candado de lau_corridas evita duplicados si varios abren a la vez.
    let delDia = await resumenesDelDia(adminId, usuario.id, fecha);
    if (!Object.keys(delDia).length) {
      const co = new Date(Date.now() - 5 * 3600 * 1000);
      const min = co.getUTCHours() * 60 + co.getUTCMinutes();
      const momento = min >= 17 * 60 + 45 ? 'cierre' : 'manana';
      try {
        const g = await generarResumenesTenant(adminId, momento, { fecha });
        // Ya se había generado (usuario nuevo o creado después): se rehace solo
        // si es el primer uso del día y no hay documento para esta persona.
        if (!g.generado && ultimaAutoGeneracion.get(`${adminId}_${fecha}_${momento}`) !== true) {
          ultimaAutoGeneracion.set(`${adminId}_${fecha}_${momento}`, true);
          await generarResumenesTenant(adminId, momento, { fecha, forzar: true });
        }
        delDia = await resumenesDelDia(adminId, usuario.id, fecha);
      } catch (e) {
        console.error('[LAU-003] generación al abrir falló:', e.message);
      }
    }
    const [resumenes, bienv] = await Promise.all([
      Promise.resolve(delDia),
      bienvenida(adminId, usuario).catch(e => {
        console.error('[LAU-001] bienvenida:', e.message);
        return null;
      }),
    ]);
    res.json({ fecha, estado: req.estadoLau, bienvenida: bienv, resumenes });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.get('/config', requiereLau, soloAdmin, async (req, res) => {
  try {
    const cfg = await obtenerConfig(adminDe(req));
    res.json({ alertas: cfg, catalogo: Object.keys(CATALOGO) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.put('/config', requiereLau, soloAdmin, async (req, res) => {
  try {
    const cfg = await guardarConfig(adminDe(req), req.body?.alertas || {}, req.user || {});
    await db.collection('audit_logs').add({
      adminId: adminDe(req), modulo: 'lau', accion: 'LAU_CONFIG',
      descripcion: `${usuarioDe(req).nombre} actualizó los umbrales de Lau`,
      usuarioId: usuarioDe(req).id, fecha: new Date().toISOString(),
    }).catch(() => {});
    res.json({ alertas: cfg });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// Para el piloto: generar ya el resumen de un momento, sin esperar la hora.
// Máximo una vez cada 2 minutos por empresa.
const ultimaGeneracion = new Map();
router.post('/generar', requiereLau, soloAdmin, async (req, res) => {
  try {
    const adminId = adminDe(req);
    const momento = String(req.body?.momento || 'manana');
    if (!MOMENTOS.includes(momento)) return res.status(400).json({ error: `Momento inválido. Usa: ${MOMENTOS.join(', ')}` });
    const ultima = ultimaGeneracion.get(adminId) || 0;
    if (Date.now() - ultima < 2 * 60 * 1000) return res.status(429).json({ error: 'Espera 2 minutos antes de generar otro resumen' });
    ultimaGeneracion.set(adminId, Date.now());
    const r = await generarResumenesTenant(adminId, momento, { forzar: true });
    const propios = await resumenesDelDia(adminId, usuarioDe(req).id);
    res.json({ ...r, resumen: propios[momento] || null });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ✅ LAU-003: chat de ayuda con los manuales (según los módulos del suscriptor)
router.post('/chat', requiereLau, async (req, res) => {
  try {
    const r = await preguntar(adminDe(req), usuarioDe(req), {
      mensaje: req.body?.mensaje,
      historial: req.body?.historial,
      pantalla: String(req.body?.pantalla || '').slice(0, 40),
    });
    res.json(r);
  } catch (e) {
    if (e && e.codigo) return res.status(e.codigo).json({ error: e.mensaje });
    console.error('[LAU-003] chat:', e?.message || e);
    res.status(500).json({ error: 'No pude responder en este momento' });
  }
});

// ─── SuperAdmin: plan y prueba de 15 días ───────────────────────────────────
async function soloSuperAdmin(req, res, next) {
  try {
    if (await esSuperAdmin(req.user?.uid || req.user?.id)) return next();
    return res.status(403).json({ error: 'Solo SuperAdmin' });
  } catch (e) {
    return res.status(403).json({ error: 'Solo SuperAdmin' });
  }
}

router.get('/superadmin/:adminId', soloSuperAdmin, async (req, res) => {
  try {
    res.json(await estadoLau(req.params.adminId));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.post('/superadmin/:adminId/demo', soloSuperAdmin, async (req, res) => {
  try {
    const r = await iniciarDemo(req.params.adminId, req.body?.dias || DIAS_DEMO, req.user?.email || '');
    res.json({ ...r, estado: await estadoLau(req.params.adminId) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

router.post('/superadmin/:adminId/pagado', soloSuperAdmin, async (req, res) => {
  try {
    const r = await marcarPagado(req.params.adminId, req.user?.email || '');
    res.json({ ...r, estado: await estadoLau(req.params.adminId) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ─── ✅ LAU-REPORTE-001: lo que Lau no encontró o le reportaron como falla ──
// GET  /api/lau/reportes-superadmin?estado=nuevo|resuelto|descartado|todos
// POST /api/lau/reportes-superadmin/:id   { estado, nota }
router.get('/reportes-superadmin', soloSuperAdmin, async (req, res) => {
  try {
    const estado = String(req.query.estado || 'nuevo');
    let q = db.collection('lau_reportes');
    if (estado !== 'todos') q = q.where('estado', '==', estado);
    const snap = await q.limit(300).get();
    const ids = new Set();
    const lista = snap.docs.map(d => { ids.add(d.data().adminId); return { id: d.id, ...d.data() }; });
    // Nombre del suscriptor para que el panel no muestre solo el id
    const nombres = {};
    await Promise.all([...ids].filter(Boolean).slice(0, 60).map(async (a) => {
      try {
        const u = await db.collection('users').doc(a).get();
        nombres[a] = u.exists ? (u.data().empresa || u.data().nombre || u.data().email || a) : a;
      } catch (e) { nombres[a] = a; }
    }));
    lista.forEach(r => { r.suscriptor = nombres[r.adminId] || r.adminId; });
    lista.sort((a, b) => String(b.ultimaVez || '').localeCompare(String(a.ultimaVez || '')));
    res.json({ reportes: lista });
  } catch (e) {
    console.error('[LAU-REPORTE-001] listar:', e.message);
    res.status(500).json({ error: e.message });
  }
});

router.post('/reportes-superadmin/:id', soloSuperAdmin, async (req, res) => {
  try {
    const estado = String(req.body?.estado || '');
    if (!['nuevo', 'resuelto', 'descartado'].includes(estado)) return res.status(400).json({ error: 'Estado inválido' });
    const ref = db.collection('lau_reportes').doc(req.params.id);
    const d = await ref.get();
    if (!d.exists) return res.status(404).json({ error: 'Reporte no encontrado' });
    await ref.update({
      estado,
      nota: String(req.body?.nota || '').slice(0, 500),
      cerradoPor: estado === 'nuevo' ? null : (req.user?.email || ''),
      cerradoEn: estado === 'nuevo' ? null : new Date().toISOString(),
    });
    res.json({ ok: true });
  } catch (e) {
    console.error('[LAU-REPORTE-001] actualizar:', e.message);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
