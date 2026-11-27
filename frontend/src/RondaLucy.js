// ============================================================
// Control360 — Rezagados: ronda nueva de Lucy
// Ubicación: frontend/src/RondaLucy.js
// ------------------------------------------------------------
// ✅ LUCY-RONDA-001 (2026-11-26)
// Lista los clientes que se quedaron sin contacto (Lucy no logró
// hablar con ellos, el asesor tampoco, o quedaron PERDIDOS por
// falta de contacto) y permite ordenarle a Lucy una ronda nueva.
//
// Las reglas las aplica el SERVIDOR (esta pantalla solo las
// muestra): máx. 2 rondas extra, 7 días desde el último intento,
// horario fijo, y nunca a quien dijo que no, ya recargó, renovó
// o tiene cita agendada.
// ============================================================
import React, { useState, useEffect, useMemo, useCallback } from 'react';

const API = process.env.REACT_APP_API_URL || 'http://localhost:5000/api';
const authHeaders = () => ({
  'Content-Type': 'application/json',
  Authorization: `Bearer ${localStorage.getItem('token')}`,
});

const MORADO = '#7c3aed';

const fechaCorta = (f) => {
  if (!f || String(f).length < 10) return f || '—';
  const s = String(f);
  return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(2, 4)}`;
};
const telBonito = (t) => {
  const s = String(t || '').replace(/\D/g, '').replace(/^57/, '');
  return s.length === 10 ? `${s.slice(0, 3)} ${s.slice(3, 6)} ${s.slice(6)}` : (t || '');
};
const fechaHoraBonita = (fh) => {
  if (!fh) return '';
  const [f, h] = String(fh).split('T');
  return `${fechaCorta(f)} ${h || ''}`.trim();
};

const ESTADO_TXT = {
  EN_TELEMERCADEO: 'En telemercadeo',
  PERDIDO: 'Perdido sin contacto',
  EN_LUCY_RONDA: 'En ronda de Lucy',
};

export default function RondaLucy({ user }) {
  const esAdmin = user?.role === 'admin';
  const [data, setData] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState(null);
  const [filtro, setFiltro] = useState('listos'); // listos | no | todos
  const [busqueda, setBusqueda] = useState('');
  const [sel, setSel] = useState(() => new Set()); // clienteIds
  const [avisar, setAvisar] = useState(true);
  const [programar, setProgramar] = useState(false);
  const [fecha, setFecha] = useState('');
  const [hora, setHora] = useState('08:00');
  const [enviando, setEnviando] = useState(false);
  const [resultado, setResultado] = useState(null);

  const cargar = useCallback(async () => {
    setCargando(true); setError(null);
    try {
      const r = await fetch(`${API}/llamadas-ia/ronda/candidatos`, { headers: authHeaders() });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'No se pudo cargar la lista');
      setData(j);
      setSel(new Set());
    } catch (e) { setError(e.message); }
    setCargando(false);
  }, []);

  useEffect(() => { if (esAdmin) cargar(); }, [esAdmin, cargar]);

  const clientes = data?.clientes || [];
  const visibles = useMemo(() => {
    const q = busqueda.trim().toLowerCase();
    return clientes.filter(c => {
      if (filtro === 'listos' && !c.elegible) return false;
      if (filtro === 'no' && c.elegible) return false;
      if (!q) return true;
      return String(c.nombre || '').toLowerCase().includes(q) || String(c.telefono || '').includes(q.replace(/\D/g, '') || '§');
    });
  }, [clientes, filtro, busqueda]);

  const elegiblesVisibles = visibles.filter(c => c.elegible);
  const todosMarcados = elegiblesVisibles.length > 0 && elegiblesVisibles.every(c => sel.has(c.clienteId));

  const alternar = (id) => setSel(prev => {
    const n = new Set(prev);
    if (n.has(id)) n.delete(id); else n.add(id);
    return n;
  });
  const alternarTodos = () => setSel(prev => {
    const n = new Set(prev);
    if (todosMarcados) elegiblesVisibles.forEach(c => n.delete(c.clienteId));
    else elegiblesVisibles.forEach(c => n.add(c.clienteId));
    return n;
  });

  const seleccionados = clientes.filter(c => sel.has(c.clienteId));
  const idsVenc = seleccionados.flatMap(c => c.equipos.filter(e => e.elegible).map(e => e.id));

  const lanzar = async () => {
    if (!idsVenc.length) return;
    if (programar && !fecha) { setResultado({ tipo: 'error', texto: 'Elige la fecha de inicio' }); return; }
    const txt = `Lucy va a volver a llamar a ${seleccionados.length} cliente(s), un intento por día hábil` +
      `${avisar ? ', con aviso previo de Anny por WhatsApp' : ''}. ¿Continuar?`;
    if (!window.confirm(txt)) return;
    setEnviando(true); setResultado(null);
    try {
      const body = { vencimientoIds: idsVenc, avisarWhatsApp: avisar };
      if (programar) { body.fecha = fecha; body.hora = hora; }
      const r = await fetch(`${API}/llamadas-ia/ronda`, { method: 'POST', headers: authHeaders(), body: JSON.stringify(body) });
      const j = await r.json();
      if (!r.ok) {
        const det = (j.rechazados || []).slice(0, 3).map(x => x.motivo).filter(Boolean).join(' · ');
        throw new Error(`${j.error || 'No se pudo crear la ronda'}${det ? ` — ${det}` : ''}`);
      }
      setResultado({ tipo: 'ok', texto: j.mensaje, rechazados: j.rechazados || [] });
      await cargar();
    } catch (e) {
      setResultado({ tipo: 'error', texto: e.message });
    }
    setEnviando(false);
  };

  if (!esAdmin) {
    return (
      <div style={caja('#f9fafb', '#e5e7eb')}>
        <div style={{ fontSize: 13, color: '#374151' }}>Solo el administrador puede ordenar una ronda nueva de Lucy.</div>
      </div>
    );
  }

  const res = data?.resumen;
  const porMotivo = Object.entries(res?.porMotivo || {}).sort((a, b) => b[1] - a[1]);
  const MOTIVO_CORTO = {
    en_ronda: 'ya en ronda', ya_recargo: 'ya recargaron', renovado: 'renovaron', no_interesa: 'no les interesa',
    inactivo: 'inactivos', cerrado: 'cerrados', agendado: 'con llamada agendada', visita_agendada: 'con visita',
    agendado_lucy: 'agendados por Lucy', sin_telefono: 'sin teléfono', rondas_agotadas: 'rondas agotadas',
    espera: 'esperando 7 días',
  };

  return (
    <div style={{ paddingBottom: sel.size ? 150 : 0 }}>
      {/* Encabezado */}
      <div style={{ ...caja('linear-gradient(135deg,#f5f3ff,#eef2ff)', '#ddd6fe'), marginBottom: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 800, color: '#1a1a2e' }}>🔁 Rezagados · ronda nueva de Lucy</div>
            <div style={{ fontSize: 12, color: '#6b7280', marginTop: 2 }}>
              Clientes que no contestaron ni a Lucy ni al asesor. Elige a quién vuelve a llamar.
            </div>
          </div>
          <button onClick={cargar} disabled={cargando} style={btnSec}>{cargando ? 'Cargando…' : '↻ Actualizar'}</button>
        </div>
        {data?.reglas && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 10 }}>
            <span style={chip('#fff', MORADO)}>Máx. {data.reglas.rondasExtraMax} rondas extra</span>
            <span style={chip('#fff', MORADO)}>{data.reglas.diasEntreRondas} días desde el último intento</span>
            <span style={chip('#fff', '#374151')}>🕗 {data.reglas.horario}</span>
            {!data.enVentana && data.proximaApertura && (
              <span style={chip('#fffbeb', '#b45309')}>Ahora fuera de horario · arranca {fechaHoraBonita(data.proximaApertura)}</span>
            )}
          </div>
        )}
      </div>

      {error && <div style={{ ...caja('#fef2f2', '#fecaca'), color: '#b91c1c', fontSize: 13, marginBottom: 12 }}>{error}</div>}
      {resultado && (
        <div style={{ ...caja(resultado.tipo === 'ok' ? '#f0fdf4' : '#fef2f2', resultado.tipo === 'ok' ? '#86efac' : '#fecaca'), marginBottom: 12 }}>
          <div style={{ fontSize: 13, fontWeight: 700, color: resultado.tipo === 'ok' ? '#15803d' : '#b91c1c' }}>{resultado.texto}</div>
          {resultado.rechazados?.length > 0 && (
            <div style={{ fontSize: 11.5, color: '#6b7280', marginTop: 4 }}>
              No entraron: {resultado.rechazados.slice(0, 5).map(x => x.motivo).join(' · ')}{resultado.rechazados.length > 5 ? '…' : ''}
            </div>
          )}
        </div>
      )}

      {/* Indicadores */}
      {res && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(130px,1fr))', gap: 8, marginBottom: 12 }}>
          <Kpi titulo="Rezagados" valor={res.clientes} color="#1a1a2e" fondo="#f9fafb" />
          <Kpi titulo="Listos para Lucy" valor={res.elegibles} color="#15803d" fondo="#dcfce7" />
          <Kpi titulo="No se pueden llamar" valor={res.clientes - res.elegibles} color="#b45309" fondo="#fef3c7" />
        </div>
      )}
      {porMotivo.length > 0 && (
        <div style={{ fontSize: 11.5, color: '#6b7280', marginBottom: 10 }}>
          Equipos fuera: {porMotivo.map(([k, n]) => `${n} ${MOTIVO_CORTO[k] || k}`).join(' · ')}
        </div>
      )}

      {/* Filtros */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
        <div style={{ display: 'flex', gap: 4, background: '#fff', padding: 4, borderRadius: 10, border: '1px solid #e5e7eb' }}>
          {[['listos', 'Listos'], ['no', 'No elegibles'], ['todos', 'Todos']].map(([k, l]) => (
            <button key={k} onClick={() => setFiltro(k)} style={{
              border: 'none', borderRadius: 8, padding: '7px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer',
              background: filtro === k ? MORADO : 'transparent', color: filtro === k ? '#fff' : '#6b7280',
            }}>{l}</button>
          ))}
        </div>
        <input value={busqueda} onChange={e => setBusqueda(e.target.value)} placeholder="Buscar cliente o teléfono"
          style={{ flex: '1 1 200px', border: '1px solid #e5e7eb', borderRadius: 10, padding: '9px 12px', fontSize: 13 }} />
        {elegiblesVisibles.length > 0 && (
          <button onClick={alternarTodos} style={btnSec}>{todosMarcados ? 'Quitar selección' : `Seleccionar ${elegiblesVisibles.length}`}</button>
        )}
      </div>

      {/* Lista */}
      {cargando && !data ? (
        <div style={{ fontSize: 13, color: '#6b7280', padding: 20, textAlign: 'center' }}>Buscando rezagados…</div>
      ) : visibles.length === 0 ? (
        <div style={{ ...caja('#f9fafb', '#e5e7eb'), fontSize: 13, color: '#6b7280', textAlign: 'center' }}>
          {filtro === 'listos' ? 'No hay clientes listos para una ronda nueva.' : 'No hay clientes en esta vista.'}
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(290px,1fr))', gap: 10 }}>
          {visibles.map(c => {
            const marcado = sel.has(c.clienteId);
            const ronda = Math.max(0, ...c.equipos.map(e => e.ronda || 0));
            const estado = c.equipos[0]?.estadoCiclo;
            return (
              <div key={c.clienteId}
                onClick={() => c.elegible && alternar(c.clienteId)}
                style={{
                  background: '#fff', borderRadius: 12, padding: '12px 14px', cursor: c.elegible ? 'pointer' : 'default',
                  border: `2px solid ${marcado ? MORADO : c.elegible ? '#e5e7eb' : '#f3f4f6'}`,
                  opacity: c.elegible ? 1 : 0.75, boxShadow: marcado ? '0 0 0 3px #ede9fe' : 'none',
                }}>
                <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                  <input type="checkbox" checked={marcado} disabled={!c.elegible} readOnly
                    style={{ width: 18, height: 18, marginTop: 2, accentColor: MORADO, flexShrink: 0 }} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontWeight: 700, fontSize: 14, color: '#1a1a2e', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{c.nombre}</div>
                    <div style={{ fontSize: 12, color: MORADO, fontWeight: 700 }}>📱 {telBonito(c.telefono)}</div>
                  </div>
                  <span style={chip('#fef2f2', '#b91c1c')}>venció {fechaCorta(c.fechaMasAntigua)}</span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 }}>
                  {estado && <span style={chip('#f3f4f6', '#374151')}>{ESTADO_TXT[estado] || estado}</span>}
                  <span style={chip('#f5f3ff', MORADO)}>{ronda ? `Ronda ${ronda + 1} de ${(data?.reglas?.rondasExtraMax || 2) + 1}` : 'Primera ronda extra'}</span>
                  <span style={chip('#f9fafb', '#6b7280')}>🧯 {c.equipos.length} equipo{c.equipos.length > 1 ? 's' : ''}</span>
                </div>
                {!c.elegible && (
                  <div style={{ marginTop: 8, fontSize: 11.5, fontWeight: 700, color: '#b45309', background: '#fffbeb', borderRadius: 8, padding: '6px 9px' }}>
                    {c.motivo}{c.disponibleDesde ? ` · disponible desde ${fechaCorta(c.disponibleDesde)}` : ''}
                  </div>
                )}
                {c.elegible && c.equipos.some(e => e.reabre) && (
                  <div style={{ marginTop: 8, fontSize: 11, color: '#6b7280' }}>Estaba perdido sin contacto: se reabre.</div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Barra de acción */}
      {sel.size > 0 && (
        <div style={{
          position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 50, background: '#fff',
          borderTop: '1px solid #e5e7eb', boxShadow: '0 -6px 20px rgba(0,0,0,.08)', padding: '12px 16px',
        }}>
          <div style={{ maxWidth: 1100, margin: '0 auto', display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
            <div style={{ fontSize: 13, fontWeight: 800, color: '#1a1a2e' }}>
              {sel.size} cliente{sel.size > 1 ? 's' : ''} · {idsVenc.length} equipo{idsVenc.length > 1 ? 's' : ''}
            </div>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5, color: '#374151', cursor: 'pointer' }}>
              <input type="checkbox" checked={avisar} onChange={e => setAvisar(e.target.checked)} style={{ accentColor: '#16a34a' }} />
              Avisar antes por WhatsApp (Anny)
            </label>
            <label style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12.5, color: '#374151', cursor: 'pointer' }}>
              <input type="checkbox" checked={programar} onChange={e => setProgramar(e.target.checked)} style={{ accentColor: MORADO }} />
              Programar inicio
            </label>
            {programar && (
              <div style={{ display: 'flex', gap: 6 }}>
                <input type="date" value={fecha} onChange={e => setFecha(e.target.value)} style={inputS} />
                <input type="time" value={hora} onChange={e => setHora(e.target.value)} style={inputS} />
              </div>
            )}
            <button onClick={lanzar} disabled={enviando} style={{
              border: 'none', borderRadius: 10, padding: '11px 18px', background: MORADO, color: '#fff',
              fontWeight: 800, fontSize: 13.5, cursor: enviando ? 'wait' : 'pointer', opacity: enviando ? 0.6 : 1,
            }}>
              {enviando ? 'Programando…' : '📞 Que Lucy los vuelva a llamar'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Kpi({ titulo, valor, color, fondo }) {
  return (
    <div style={{ background: fondo, borderRadius: 10, padding: '10px 12px' }}>
      <div style={{ fontSize: 11, color }}>{titulo}</div>
      <div style={{ fontSize: 22, fontWeight: 800, color }}>{valor ?? '—'}</div>
    </div>
  );
}

const caja = (bg, borde) => ({ background: bg, border: `1.5px solid ${borde}`, borderRadius: 12, padding: '14px 16px' });
const chip = (bg, color) => ({ background: bg, color, fontWeight: 800, fontSize: 10.5, padding: '3px 8px', borderRadius: 8, whiteSpace: 'nowrap' });
const btnSec = { border: '1px solid #e5e7eb', background: '#fff', borderRadius: 10, padding: '8px 12px', fontSize: 12, fontWeight: 700, color: '#374151', cursor: 'pointer' };
const inputS = { border: '1px solid #e5e7eb', borderRadius: 8, padding: '7px 8px', fontSize: 12.5 };
