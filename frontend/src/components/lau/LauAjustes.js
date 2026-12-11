// ============================================================
// Control360 — Lau · ajustes de alertas (solo Admin)
// Ubicación: frontend/src/components/lau/LauAjustes.js
// ✅ LAU-002 (Fase 2)
// ------------------------------------------------------------
// Activar o apagar cada alerta y cambiar su umbral. El backend
// valida todo de nuevo (solo claves del catálogo, números ≥ 0).
// ============================================================
import React, { useEffect, useState } from 'react';
import { lauApi, NOMBRE_ALERTA } from './lauApi';

const ROL = { admin: 'Gerente', tesoreria: 'Tesorería', comercial: 'Comercial', taller: 'Taller', mensajero: 'Mensajero' };
const MOMENTO = { manana: '7:00 a. m.', mediodia: '12:00 m.', cierre: '5:45 p. m.' };

export default function LauAjustes({ onCerrar }) {
  const [alertas, setAlertas] = useState(null);
  const [cambios, setCambios] = useState({});
  const [guardando, setGuardando] = useState(false);
  const [mensaje, setMensaje] = useState('');

  useEffect(() => {
    lauApi.config()
      .then(d => setAlertas(d.alertas || {}))
      .catch(e => setMensaje(e?.response?.data?.error || 'No se pudo cargar la configuración'));
  }, []);

  const valor = (tipo, campo) => (cambios[tipo] && cambios[tipo][campo] !== undefined ? cambios[tipo][campo] : alertas[tipo][campo]);
  const cambiar = (tipo, campo, v) => setCambios(c => ({ ...c, [tipo]: { ...(c[tipo] || {}), [campo]: v } }));

  const guardar = async () => {
    setGuardando(true); setMensaje('');
    try {
      const limpio = {};
      Object.entries(cambios).forEach(([t, v]) => {
        limpio[t] = { ...v };
        if (limpio[t].umbral !== undefined) limpio[t].umbral = Number(String(limpio[t].umbral).replace(/\./g, '').replace(',', '.'));
      });
      const d = await lauApi.guardarConfig(limpio);
      setAlertas(d.alertas); setCambios({});
      setMensaje('Guardado ✅ Se aplica desde el próximo resumen.');
    } catch (e) {
      setMensaje(e?.response?.data?.error || 'No se pudo guardar');
    }
    setGuardando(false);
  };

  return (
    <div onClick={onCerrar} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 1400, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 12 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 18, width: '100%', maxWidth: 620, maxHeight: '88vh', display: 'flex', flexDirection: 'column', overflow: 'hidden', boxShadow: '0 24px 60px rgba(30,27,75,.3)' }}>
        <div style={{ padding: '16px 18px', borderBottom: '1px solid #eef2f7', display: 'flex', alignItems: 'center', gap: 10 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontWeight: 800, fontSize: 17, color: '#1e1b4b' }}>Ajustes de Lau</div>
            <div style={{ fontSize: 12.5, color: '#64748b' }}>Qué alertas recibe tu equipo y desde qué número avisa Lau.</div>
          </div>
          <button onClick={onCerrar} style={{ border: 'none', background: '#f1f5f9', borderRadius: 8, width: 32, height: 32, cursor: 'pointer' }}>✕</button>
        </div>

        <div style={{ overflowY: 'auto', padding: 14 }}>
          {!alertas && <div style={{ color: '#64748b', fontSize: 14 }}>{mensaje || 'Cargando…'}</div>}
          {alertas && Object.keys(alertas).map(tipo => {
            const a = alertas[tipo];
            const activa = valor(tipo, 'activa');
            return (
              <div key={tipo} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 4px', borderBottom: '1px solid #f1f5f9', opacity: activa ? 1 : 0.55 }}>
                <input type="checkbox" checked={!!activa} onChange={e => cambiar(tipo, 'activa', e.target.checked)} style={{ width: 18, height: 18, accentColor: '#7c3aed', flexShrink: 0 }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 14, color: '#1e1b4b' }}>{NOMBRE_ALERTA[tipo] || tipo}</div>
                  <div style={{ fontSize: 12, color: '#64748b' }}>
                    {(a.roles || []).map(r => ROL[r] || r).join(', ')} · {MOMENTO[a.momento] || ''}
                  </div>
                </div>
                {a.umbral !== null && a.umbral !== undefined && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                    <input
                      type="number" min="0" inputMode="numeric"
                      value={valor(tipo, 'umbral')}
                      disabled={!activa}
                      onChange={e => cambiar(tipo, 'umbral', e.target.value)}
                      style={{ width: 110, padding: '7px 8px', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 14, textAlign: 'right', background: '#fefce8' }}
                    />
                    <span style={{ fontSize: 11.5, color: '#64748b', width: 92, lineHeight: 1.2 }}>{a.unidad}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        <div style={{ padding: '12px 18px', borderTop: '1px solid #eef2f7', display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ flex: 1, fontSize: 12.5, color: '#475569' }}>{mensaje}</span>
          <button onClick={onCerrar} style={{ border: '1px solid #e2e8f0', background: '#fff', borderRadius: 10, padding: '9px 14px', cursor: 'pointer', fontWeight: 600 }}>Cerrar</button>
          <button onClick={guardar} disabled={guardando || Object.keys(cambios).length === 0} style={{
            border: 'none', borderRadius: 10, padding: '9px 16px', cursor: 'pointer', fontWeight: 700, color: '#fff',
            background: Object.keys(cambios).length ? 'linear-gradient(135deg,#7c3aed,#4f46e5)' : '#cbd5e1',
          }}>{guardando ? 'Guardando…' : 'Guardar'}</button>
        </div>
      </div>
    </div>
  );
}
