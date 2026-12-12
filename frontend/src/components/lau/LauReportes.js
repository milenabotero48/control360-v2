// ============================================================
// Control360 — Lau · reportes para el desarrollador (solo SuperAdmin)
// Ubicación: frontend/src/components/lau/LauReportes.js
// ✅ LAU-REPORTE-001
// ------------------------------------------------------------
// Cuando un usuario le pide a Lau algo que no está en los manuales, o le
// cuenta que algo falla, Lau responde con honestidad y deja el reporte
// aquí (y por correo la primera vez). Un mismo tema se agrupa y cuenta
// cuántas veces se repitió: lo que más se repite es lo primero a corregir.
// ============================================================
import React, { useCallback, useEffect, useState } from 'react';
import { lauApi } from './lauApi';

const ESTADOS = [
  { id: 'nuevo', txt: 'Nuevos' },
  { id: 'resuelto', txt: 'Resueltos' },
  { id: 'descartado', txt: 'Descartados' },
  { id: 'todos', txt: 'Todos' },
];
const COLOR_TIPO = {
  funcion_faltante: { bg: '#eef2ff', col: '#4338ca' },
  error: { bg: '#fde8e8', col: '#b91c1c' },
  manual_incompleto: { bg: '#fff8e6', col: '#b45309' },
};

const st = {
  overlay: { position: 'fixed', inset: 0, background: 'rgba(20,20,43,.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100, padding: 16 },
  modal: { background: '#fff', borderRadius: 16, padding: 22, width: '100%', maxWidth: 820, maxHeight: '90vh', overflowY: 'auto' },
  chip: (activo) => ({ padding: '7px 13px', borderRadius: 20, border: '1.5px solid ' + (activo ? '#14142b' : '#e8e8f4'), background: activo ? '#14142b' : '#fff', color: activo ? '#fff' : '#14142b', fontSize: 12.5, fontWeight: 600, cursor: 'pointer' }),
  card: { border: '1.5px solid #ececf6', borderRadius: 12, padding: '13px 15px', marginTop: 10 },
  btn: { background: '#fff', color: '#14142b', border: '1.5px solid #e8e8f4', borderRadius: 9, padding: '6px 12px', fontWeight: 600, fontSize: 12, cursor: 'pointer' },
  btnOk: { background: '#16a34a', color: '#fff', border: 'none', borderRadius: 9, padding: '7px 13px', fontWeight: 700, fontSize: 12, cursor: 'pointer' },
};

export default function LauReportes({ onCerrar }) {
  const [estado, setEstado] = useState('nuevo');
  const [reportes, setReportes] = useState(null);
  const [error, setError] = useState('');
  const [abierto, setAbierto] = useState(null);
  const [ocupado, setOcupado] = useState(false);

  const cargar = useCallback(() => {
    setReportes(null); setError('');
    lauApi.reportes(estado).then(r => setReportes(r.reportes || []))
      .catch(e => setError(e?.response?.data?.error || e.message));
  }, [estado]);
  useEffect(() => { cargar(); }, [cargar]);

  const cambiar = async (r, nuevo) => {
    const nota = nuevo === 'nuevo' ? '' : (window.prompt(nuevo === 'resuelto' ? '¿Qué se corrigió? (opcional)' : '¿Por qué se descarta? (opcional)') || '');
    setOcupado(true);
    try { await lauApi.actualizarReporte(r.id, nuevo, nota); cargar(); }
    catch (e) { setError(e?.response?.data?.error || e.message); }
    setOcupado(false);
  };

  return (
    <div style={st.overlay} onClick={e => e.target === e.currentTarget && onCerrar()}>
      <div style={st.modal}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 19, color: '#14142b' }}>🛠️ Reportes de Lau</h2>
            <p style={{ margin: '5px 0 0', color: '#6b6b85', fontSize: 13, lineHeight: 1.5 }}>
              Lo que los usuarios le pidieron a Lau y no está en los manuales, o lo que le contaron que falla.
              Los temas repetidos se agrupan: el número indica cuántas veces se preguntó.
            </p>
          </div>
          <button onClick={onCerrar} style={{ ...st.btn, fontSize: 16, padding: '4px 11px' }}>×</button>
        </div>

        <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', marginTop: 14 }}>
          {ESTADOS.map(e => <button key={e.id} style={st.chip(estado === e.id)} onClick={() => setEstado(e.id)}>{e.txt}</button>)}
        </div>

        {error && <div style={{ marginTop: 12, color: '#b91c1c', fontSize: 13 }}>{error}</div>}
        {!reportes && !error && <div style={{ marginTop: 16, color: '#6b6b85' }}>Cargando…</div>}
        {reportes && reportes.length === 0 && (
          <div style={{ marginTop: 16, color: '#16a34a', fontSize: 13.5 }}>No hay reportes en esta lista. 🎉</div>
        )}

        {(reportes || []).map(r => {
          const c = COLOR_TIPO[r.tipo] || COLOR_TIPO.funcion_faltante;
          const ver = abierto === r.id;
          return (
            <div key={r.id} style={{ ...st.card, opacity: r.estado === 'nuevo' ? 1 : 0.7 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                <div style={{ flex: 1, minWidth: 240 }}>
                  <div style={{ display: 'flex', gap: 7, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 11, fontWeight: 700, padding: '3px 9px', borderRadius: 20, background: c.bg, color: c.col }}>{r.tipoEtiqueta || r.tipo}</span>
                    {r.veces > 1 && <span style={{ fontSize: 11, fontWeight: 800, color: '#b91c1c' }}>×{r.veces}</span>}
                    {r.reabierto && <span style={{ fontSize: 11, color: '#b45309' }}>reabierto</span>}
                  </div>
                  <div style={{ fontWeight: 700, color: '#14142b', marginTop: 6, fontSize: 14 }}>{r.resumen}</div>
                  <div style={{ fontSize: 12, color: '#6b6b85', marginTop: 3 }}>
                    {r.suscriptor} · última vez {String(r.ultimaVez || '').slice(0, 16).replace('T', ' ')}
                  </div>
                  {r.nota && <div style={{ fontSize: 12, color: '#16a34a', marginTop: 4 }}>Nota: {r.nota}</div>}
                </div>
                <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start', flexWrap: 'wrap' }}>
                  <button style={st.btn} onClick={() => setAbierto(ver ? null : r.id)}>{ver ? 'Ocultar' : 'Ver detalle'}</button>
                  {r.estado === 'nuevo' ? (
                    <>
                      <button style={st.btnOk} disabled={ocupado} onClick={() => cambiar(r, 'resuelto')}>Resuelto</button>
                      <button style={st.btn} disabled={ocupado} onClick={() => cambiar(r, 'descartado')}>Descartar</button>
                    </>
                  ) : (
                    <button style={st.btn} disabled={ocupado} onClick={() => cambiar(r, 'nuevo')}>Reabrir</button>
                  )}
                </div>
              </div>
              {ver && (
                <div style={{ marginTop: 11, fontSize: 12.5, color: '#374151', lineHeight: 1.55, background: '#f8f8fc', borderRadius: 9, padding: 11 }}>
                  {(r.ejemplos || []).slice().reverse().map((e, i) => (
                    <div key={i} style={{ marginBottom: 8 }}>
                      <strong>{e.usuario || 'Usuario'}</strong> ({e.rol}{e.pantalla ? ` · ${e.pantalla}` : ''}) · {String(e.fecha || '').slice(0, 16).replace('T', ' ')}
                      <div>“{e.pregunta}”</div>
                    </div>
                  ))}
                  {r.ultimaRespuesta && (
                    <div style={{ marginTop: 6, borderTop: '1px solid #e8e8f4', paddingTop: 8 }}>
                      <strong>Lau respondió:</strong>
                      <div style={{ whiteSpace: 'pre-wrap' }}>{r.ultimaRespuesta}</div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
