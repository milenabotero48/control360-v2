// ============================================================
// Control360 — Cierre de período (año)
// Ubicación: backend/routes/cierre.js   · montado en /api/cierre
// ✅ CIERRE-ANUAL-001 (2026-12-08)
// ============================================================
// Fase A · Regularización  → GET  /diagnostico, PUT /checklist/:itemId
// Fase C · Informes        → GET  /informes/:tipo, PUT /config   (CIERRE-ANUAL-003)
// Fase B · Cierre/candado  → (CIERRE-ANUAL-004)
//
// Solo el admin del tenant. El documento del cierre vive en
// cierres_periodo/{adminId}_{anio}: checklist manual, estado y, al cerrar,
// la foto congelada de saldos.
// ============================================================
const express = require('express');
const router = express.Router();
const { db, admin } = require('../config/firebase');
const { diagnosticoCierre, invalidarDiagnostico } = require('../services/cierre/diagnostico');
const { generarInforme, invalidarInformes } = require('../services/cierre/informes');   // CIERRE-ANUAL-003

const soloAdmin = (req, res, next) => {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Solo el administrador gestiona el cierre' });
  next();
};
router.use(soloAdmin);

const tenantDe = (req) => req.adminId || req.user.uid || req.user.id;
const anioDe = (req) => {
  const a = Number(req.query.anio || req.body?.anio);
  const actual = Number(new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 4));
  return Number.isInteger(a) && a >= 2024 && a <= actual ? a : actual;
};

const CHECKLIST_IDS = ['conciliacion_bancaria', 'arqueo_efectivo', 'conteo_inventario', 'nomina_diciembre', 'facturacion_completa'];

// GET /api/cierre/diagnostico?anio=2026&refrescar=1
router.get('/diagnostico', async (req, res) => {
  try {
    const data = await diagnosticoCierre(tenantDe(req), anioDe(req), { forzar: req.query.refrescar === '1' });
    res.json(data);
  } catch (e) {
    console.error('[CIERRE-ANUAL] diagnóstico:', e);
    res.status(500).json({ error: e.message });
  }
});

// PUT /api/cierre/checklist/:itemId  { anio, hecho }
router.put('/checklist/:itemId', async (req, res) => {
  try {
    const { itemId } = req.params;
    if (!CHECKLIST_IDS.includes(itemId)) return res.status(400).json({ error: 'Ítem no válido' });
    const adminId = tenantDe(req);
    const anio = anioDe(req);
    const ref = db.collection('cierres_periodo').doc(`${adminId}_${anio}`);
    const actual = await ref.get();
    if (actual.exists && actual.data().estado === 'cerrado') {
      return res.status(409).json({ error: `El año ${anio} ya está cerrado` });
    }
    const marca = {
      hecho: req.body?.hecho === true,
      por: req.user.nombre || req.user.email || null,
      en: new Date().toISOString(),
    };
    await ref.set({
      adminId, anio,
      estado: actual.exists ? (actual.data().estado || 'abierto') : 'abierto',
      checklist: { [itemId]: marca },
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    invalidarDiagnostico(adminId);
    res.json({ ok: true, itemId, ...marca });
  } catch (e) {
    console.error('[CIERRE-ANUAL] checklist:', e);
    res.status(500).json({ error: e.message });
  }
});

// ✅ CIERRE-ANUAL-003 ─ Fase C: informes al corte ─────────────────────────────
// GET /api/cierre/informes/:tipo?anio=2026&empresaId=<id|todas|_sin_empresa>&refrescar=1
// tipo: cxc | cxp | cajas | inventario | eri
router.get('/informes/:tipo', async (req, res) => {
  try {
    const adminId = tenantDe(req);
    const data = await generarInforme({
      adminId,
      tipo: req.params.tipo,
      empresaId: req.query.empresaId || 'todas',
      anio: anioDe(req),
      reqBase: { user: req.user, adminId },   // para el motor del ERI
      forzar: req.query.refrescar === '1',
    });
    res.json(data);
  } catch (e) {
    console.error('[CIERRE-ANUAL] informe:', e);
    res.status(e.status || 500).json({ error: e.message });
  }
});

// PUT /api/cierre/config  { anio, empresaInventarioId }
// Empresa principal donde se reporta el inventario (decisión de Milena: el
// inventario es compartido y se reporta en la empresa principal).
router.put('/config', async (req, res) => {
  try {
    const adminId = tenantDe(req);
    const anio = anioDe(req);
    const { empresaInventarioId } = req.body || {};
    if (empresaInventarioId) {
      const e = await db.collection('companies').doc(String(empresaInventarioId)).get();
      if (!e.exists || e.data().user_id !== adminId) return res.status(400).json({ error: 'La empresa no pertenece a tu cuenta' });
    }
    const ref = db.collection('cierres_periodo').doc(`${adminId}_${anio}`);
    const actual = await ref.get();
    if (actual.exists && actual.data().estado === 'cerrado') return res.status(409).json({ error: `El año ${anio} ya está cerrado` });
    await ref.set({
      adminId, anio,
      estado: actual.exists ? (actual.data().estado || 'abierto') : 'abierto',
      empresaInventarioId: empresaInventarioId || null,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    }, { merge: true });
    invalidarInformes(adminId);
    res.json({ ok: true, empresaInventarioId: empresaInventarioId || null });
  } catch (e) {
    console.error('[CIERRE-ANUAL] config:', e);
    res.status(500).json({ error: e.message });
  }
});

module.exports = router;
