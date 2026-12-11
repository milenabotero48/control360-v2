// ============================================================
// Control360 — Lau · plan de un suscriptor (solo SuperAdmin)
// Ubicación: frontend/src/components/lau/LauPlanSuscriptor.js
// ✅ LAU-DEMO-001 (Fase 2)
// ------------------------------------------------------------
// Prueba gratis de 15 días o plan pagado. Se usa desde el Panel de
// Suscriptores, en la tarjeta de un suscriptor que ya tiene 'lau_ia'.
// ============================================================
import React, { useEffect, useState } from 'react';
import { lauApi } from './lauApi';

export default function LauPlanSuscriptor({ suscriptor, onCerrar }) {
  const adminId = suscriptor?.adminId;
  const nombre = suscriptor?.empresa || suscriptor?.nombre || suscriptor?.email || '';
  const [estado, setEstado] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const [error, setError] = useState('');

  const cargar = () => lauApi.planDe(adminId).then(setEstado).catch(e => setError(e?.response?.data?.error || e.message));
  useEffect(() => {
    if (adminId) cargar();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [adminId]);

  const accion = async (fn, confirmacion) => {
    if (confirmacion && !window.confirm(confirmacion)) return;
    setOcupado(true); setError('');
    try { const r = await fn(); setEstado(r.estado || r); }
    catch (e) { setError(e?.response?.data?.error || e.message); }
    setOcupado(false);
  };

  let texto = 'Cargando…';
  if (estado) {
    if (estado.activo && estado.plan === 'demo') texto = `En prueba gratis hasta el ${estado.demoHasta} (${estado.diasRestantes === 0 ? 'último día' : `quedan ${estado.diasRestantes} días`}).`;
    else if (estado.activo) texto = 'Activa con plan pagado.';
    else if (estado.motivo === 'demo_vencida') texto = `La prueba terminó el ${estado.demoHasta}. Lau está apagada para este suscriptor.`;
    else if (estado.motivo === 'no_contratado') texto = 'No tiene el módulo "Asistente Lau" marcado en Módulos.';
    else texto = 'Inactiva.';
  }

  const boton = (extra = {}) => ({
    border: 'none', borderRadius: 10, padding: '10px 14px', cursor: 'pointer', fontWeight: 700, fontSize: 13.5, ...extra,
  });

  return (
    <div onClick={onCerrar} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 1400, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 18, width: '100%', maxWidth: 460, padding: 20, boxShadow: '0 24px 60px rgba(30,27,75,.3)' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
          <img src="/lau/principal.png" alt="Lau" width={44} height={44} style={{ borderRadius: '50%' }} />
          <div>
            <div style={{ fontWeight: 800, fontSize: 16, color: '#1e1b4b' }}>Asistente Lau</div>
            <div style={{ fontSize: 12.5, color: '#64748b' }}>{nombre}</div>
          </div>
        </div>
        <div style={{ background: '#f5f3ff', border: '1px solid #ddd6fe', borderRadius: 12, padding: 12, fontSize: 14, color: '#3b2f7a', marginBottom: 14 }}>
          {texto}
        </div>
        {error && <div style={{ color: '#b91c1c', fontSize: 13, marginBottom: 10 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button disabled={ocupado} style={boton({ background: 'linear-gradient(135deg,#7c3aed,#4f46e5)', color: '#fff' })}
            onClick={() => accion(() => lauApi.iniciarDemo(adminId, 15), estado?.plan === 'demo' ? '¿Reiniciar la prueba de 15 días desde hoy?' : null)}>
            🎁 {estado?.plan === 'demo' ? 'Reiniciar prueba de 15 días' : 'Iniciar prueba de 15 días'}
          </button>
          <button disabled={ocupado} style={boton({ background: '#16a34a', color: '#fff' })}
            onClick={() => accion(() => lauApi.marcarPagado(adminId), '¿Pasar a Lau a plan pagado para este suscriptor?')}>
            💳 Marcar como pagado
          </button>
          <button style={boton({ background: '#f1f5f9', color: '#334155', marginLeft: 'auto' })} onClick={onCerrar}>Cerrar</button>
        </div>
      </div>
    </div>
  );
}
