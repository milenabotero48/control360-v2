// ============================================================
// Control360 — Historial de gestión de un cliente
// Ubicación: frontend/src/HistorialGestionCliente.js
// ------------------------------------------------------------
// ✅ TELEVENC-HISTORIAL-001 (2026-12-10)
// Cuando un cliente dice "no me avisaron", aquí se ve cada gestión: llamadas
// de Lucy, llamadas de los asesores, WhatsApp, cambios de fecha y servicios.
// Consume GET /api/vencimientos/historial/:clienteId (solo lee).
// ============================================================
import React, { useEffect, useMemo, useState } from 'react';

const API = process.env.REACT_APP_API_URL || 'http://localhost:5000/api';
const authHeaders = () => ({
  'Content-Type': 'application/json',
  Authorization: `Bearer ${localStorage.getItem('token')}`,
});

const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const MESES_LARGOS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

const fechaCorta = (f) => {
  if (!/^\d{4}-\d{2}-\d{2}/.test(f || '')) return f || 's/f';
  const [y, m, d] = f.slice(0, 10).split('-').map(Number);
  return `${d} ${MESES[m - 1]} ${y}`;
};
const mesLargo = (f) => {
  if (!/^\d{4}-\d{2}/.test(f || '')) return f || 's/f';
  const [y, m] = f.slice(0, 7).split('-').map(Number);
  return `${MESES_LARGOS[m - 1]} ${y}`;
};

const CANALES = {
  lucy:     { icono: '🤖', color: '#7c3aed', bg: '#f5f3ff', nombre: 'Lucy' },
  asesor:   { icono: '📞', color: '#0369a1', bg: '#f0f9ff', nombre: 'Asesor' },
  whatsapp: { icono: '💬', color: '#15803d', bg: '#f0fdf4', nombre: 'WhatsApp' },
  sistema:  { icono: '🧾', color: '#475569', bg: '#f8fafc', nombre: 'Sistema' },
};

// Resultados que conviene resaltar al leer rápido el historial
const RESALTE = {
  no_interesa: '#b91c1c', no_interesado: '#b91c1c', inactivo_cliente: '#b91c1c',
  acepta: '#15803d', cerrada: '#15803d', servicio: '#15803d',
  ya_recargo: '#0e7490', nueva_fecha: '#0e7490', recuperacion_ya_recargo: '#0e7490',
};

export default function HistorialGestionCliente({ clienteId, nombre, onCerrar }) {
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState(null);
  const [filtro, setFiltro] = useState('');
  const [abierto, setAbierto] = useState(null); // id del evento con notas desplegadas

  useEffect(() => {
    let vigente = true;
    (async () => {
      try {
        const r = await fetch(`${API}/vencimientos/historial/${clienteId}`, { headers: authHeaders() });
        const j = await r.json();
        if (!r.ok) throw new Error(j.error || 'No se pudo cargar el historial');
        if (vigente) setDatos(j);
      } catch (e) {
        if (vigente) setError(e.message);
      }
    })();
    return () => { vigente = false; };
  }, [clienteId]);

  const eventos = useMemo(
    () => (datos?.eventos || []).filter(e => !filtro || e.canal === filtro),
    [datos, filtro]
  );

  const conteo = useMemo(() => {
    const c = { lucy: 0, asesor: 0, whatsapp: 0, sistema: 0 };
    (datos?.eventos || []).forEach(e => { c[e.canal] = (c[e.canal] || 0) + 1; });
    return c;
  }, [datos]);

  const chip = (valor, texto) => (
    <button key={valor || 'todos'} onClick={() => setFiltro(valor)} style={{
      border: filtro === valor ? '1.5px solid #1a1a2e' : '1px solid #e5e7eb',
      background: filtro === valor ? '#1a1a2e' : '#fff',
      color: filtro === valor ? '#fff' : '#374151',
      borderRadius: 20, padding: '5px 11px', fontSize: 11.5, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
    }}>{texto}</button>
  );

  return (
    <div onClick={onCerrar} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 450, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 560, maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}>

        <div style={{ padding: '16px 18px 10px', borderBottom: '1px solid #f1f5f9' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <div style={{ fontSize: 10.5, fontWeight: 800, color: '#7c3aed', letterSpacing: 0.5 }}>🕑 HISTORIAL DE GESTIÓN</div>
              <div style={{ fontWeight: 800, fontSize: 16, color: '#1a1a2e' }}>{datos?.cliente?.nombre || nombre}</div>
            </div>
            <button onClick={onCerrar} style={{ border: 'none', background: '#f3f4f6', borderRadius: 8, width: 32, height: 32, cursor: 'pointer', fontSize: 14 }}>✕</button>
          </div>

          {datos?.cliente?.noInteresa && (
            <div style={{ background: '#fee2e2', color: '#991b1b', borderRadius: 8, padding: '7px 10px', fontSize: 11.5, fontWeight: 700, marginTop: 8 }}>
              ⛔ Pidió no ser llamado el {fechaCorta(datos.cliente.noInteresa.fecha)}
              {datos.cliente.noInteresa.motivo ? ` · ${datos.cliente.noInteresa.motivo}` : ''}
              {datos.cliente.noInteresa.hasta ? ` · fuera de campañas hasta ${fechaCorta(datos.cliente.noInteresa.hasta)}` : ''}
            </div>
          )}

          {datos?.equipos?.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <div style={{ fontSize: 11, fontWeight: 800, color: '#374151', marginBottom: 4 }}>Próximos vencimientos</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {datos.equipos.slice(0, 8).map(eq => (
                  <span key={eq.id} title={eq.fechaVencimientoOriginal ? `Venía en ${mesLargo(eq.fechaVencimientoOriginal)}` : ''}
                    style={{ background: '#f1f5f9', color: '#334155', borderRadius: 8, padding: '4px 8px', fontSize: 11, fontWeight: 600 }}>
                    {eq.cantidad > 1 ? `${eq.cantidad}× ` : ''}{eq.descripcionEquipo} · <strong>{mesLargo(eq.fechaVencimiento)}</strong>
                    {eq.fechaVencimientoOriginal && eq.fechaVencimientoOriginal.slice(0, 7) !== String(eq.fechaVencimiento || '').slice(0, 7) ? ' 📆' : ''}
                  </span>
                ))}
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 6, overflowX: 'auto', marginTop: 10, paddingBottom: 2 }}>
            {chip('', `Todo (${datos?.eventos?.length || 0})`)}
            {chip('lucy', `🤖 Lucy (${conteo.lucy})`)}
            {chip('asesor', `📞 Asesores (${conteo.asesor})`)}
            {chip('whatsapp', `💬 WhatsApp (${conteo.whatsapp})`)}
            {chip('sistema', `🧾 Sistema (${conteo.sistema})`)}
          </div>
        </div>

        <div style={{ overflowY: 'auto', padding: '12px 18px 24px' }}>
          {!datos && !error && <div style={{ color: '#9ca3af', textAlign: 'center', padding: 20, fontSize: 13 }}>Cargando historial…</div>}
          {error && <div style={{ background: '#fee2e2', color: '#b91c1c', borderRadius: 8, padding: '10px 12px', fontSize: 12.5, fontWeight: 600 }}>❌ {error}</div>}
          {datos && !eventos.length && (
            <div style={{ color: '#9ca3af', textAlign: 'center', padding: 20, fontSize: 13 }}>
              {filtro ? 'Sin gestiones de este tipo.' : 'Este cliente todavía no tiene gestiones registradas.'}
            </div>
          )}

          {eventos.map(e => {
            const c = CANALES[e.canal] || CANALES.sistema;
            const colorTexto = RESALTE[e.resultado] || '#1a1a2e';
            const conNotas = !!e.notas;
            return (
              <div key={e.id} style={{ display: 'flex', gap: 10, padding: '9px 0', borderBottom: '1px solid #f1f5f9' }}>
                <div style={{ width: 34, height: 34, borderRadius: 10, background: c.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16, flexShrink: 0 }}>{c.icono}</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 11.5, fontWeight: 800, color: c.color }}>{e.quien}</span>
                    <span style={{ fontSize: 11, color: '#94a3b8', whiteSpace: 'nowrap' }}>{fechaCorta(e.fecha)}{e.hora ? ` · ${e.hora}` : ''}</span>
                  </div>
                  <div style={{ fontSize: 13, fontWeight: 700, color: colorTexto }}>{e.texto}</div>
                  {e.detalle && <div style={{ fontSize: 11.5, color: '#475569', marginTop: 1 }}>{e.detalle}</div>}
                  {conNotas && (
                    <div onClick={() => setAbierto(abierto === e.id ? null : e.id)} style={{
                      fontSize: 11.5, color: '#64748b', marginTop: 3, cursor: 'pointer', whiteSpace: abierto === e.id ? 'pre-wrap' : 'nowrap',
                      overflow: 'hidden', textOverflow: 'ellipsis',
                    }}>
                      📝 {e.notas}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
          {datos && datos.totalEventos > (datos.eventos || []).length && (
            <div style={{ fontSize: 11, color: '#94a3b8', textAlign: 'center', marginTop: 10 }}>
              Se muestran las {datos.eventos.length} gestiones más recientes de {datos.totalEventos}.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
