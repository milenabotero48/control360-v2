// ============================================================
// Control360 — Lau · ¿el suscriptor tiene Lau activa?
// Ubicación: backend/services/lau/acceso.js
// ✅ LAU-001 (Fase 1) · LAU-DEMO-001
// ------------------------------------------------------------
// Dos condiciones, las dos decididas por Milena:
//   1. Lau es un módulo premium que SOLO la SuperAdmin activa por
//      suscriptor (clave 'lau_ia' en users/{adminId}.modulos), igual
//      que Anny y Lucy. Opt-in: sin la clave, Lau no existe.
//   2. Se cobra aparte, con prueba gratis de 15 días. La prueba vive en
//      lau_config/{adminId}: { planLau: 'demo'|'pagado', demoHasta }.
//      Vencida la prueba sin pasar a 'pagado', Lau se apaga sola: ni
//      resúmenes ni burbuja. Los datos ya generados se conservan.
//
// Sin documento de plan (activado antes de LAU-DEMO-001, o activado
// directamente como pagado) → se trata como pagado.
// ============================================================
const { db } = require('../../config/firebase');
const { tieneModuloPremium } = require('../capacidadesTenant');
const { hoyCO } = require('./datos');

const DIAS_DEMO = 15;

const sumarDias = (fecha, n) => {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

async function estadoLau(adminId) {
  if (!adminId) return { activo: false, motivo: 'sin_tenant' };
  const contratado = await tieneModuloPremium(adminId, 'lau_ia');
  if (!contratado) return { activo: false, motivo: 'no_contratado' };

  let plan = {};
  try {
    const doc = await db.collection('lau_config').doc(adminId).get();
    plan = doc.exists ? doc.data() : {};
  } catch (e) {
    console.error('[LAU-DEMO-001] lectura de plan falló, se asume activo:', e.message);
    return { activo: true, plan: 'desconocido' };
  }

  if (plan.planLau === 'demo' && plan.demoHasta) {
    const hoy = hoyCO();
    if (hoy > plan.demoHasta) {
      return { activo: false, motivo: 'demo_vencida', plan: 'demo', demoHasta: plan.demoHasta };
    }
    const diasRestantes = Math.round((new Date(`${plan.demoHasta}T12:00:00Z`) - new Date(`${hoy}T12:00:00Z`)) / 86400000);
    return { activo: true, plan: 'demo', demoHasta: plan.demoHasta, diasRestantes };
  }
  return { activo: true, plan: 'pagado' };
}

// Solo SuperAdmin (validado en la ruta).
async function iniciarDemo(adminId, dias = DIAS_DEMO, quien = '') {
  const n = Number.isFinite(Number(dias)) && Number(dias) > 0 && Number(dias) <= 60 ? Number(dias) : DIAS_DEMO;
  const desde = hoyCO();
  const demoHasta = sumarDias(desde, n - 1); // 15 días contando hoy
  await db.collection('lau_config').doc(adminId).set({
    planLau: 'demo', demoDesde: desde, demoHasta, demoDias: n,
    planActualizadoPor: quien, planActualizadoEn: new Date().toISOString(),
  }, { merge: true });
  return { planLau: 'demo', demoDesde: desde, demoHasta };
}

async function marcarPagado(adminId, quien = '') {
  await db.collection('lau_config').doc(adminId).set({
    planLau: 'pagado', demoHasta: null,
    planActualizadoPor: quien, planActualizadoEn: new Date().toISOString(),
  }, { merge: true });
  return { planLau: 'pagado' };
}

module.exports = { DIAS_DEMO, estadoLau, iniciarDemo, marcarPagado };
