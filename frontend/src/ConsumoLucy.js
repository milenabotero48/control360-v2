// ============================================================
// Control360 — Panel "Consumo del mes" de Lucy
// Ubicación: frontend/src/ConsumoLucy.js
// ------------------------------------------------------------
// ✅ LUCY-CONSUMO-001 (2026-12-02)
// Soporte de cobro de la gestión de Lucy. El mes es el MES EN QUE SE HIZO
// LA LLAMADA (no el mes de vencimiento). Unidad de cobro = llamada realizada:
// un cliente llamado 3 veces cuenta 3, conteste o no.
// Componente aparte para no seguir creciendo LlamadasIA.js.
// ============================================================
import React, { useState, useEffect, useCallback, useMemo } from 'react';

const API = process.env.REACT_APP_API_URL || 'http://localhost:5000/api';
const authHeaders = () => ({
  'Content-Type': 'application/json',
  Authorization: `Bearer ${localStorage.getItem('token')}`,
});

const NOMBRE_MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const MES_CORTO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const mesActualCO = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 7);
const mesBonito = (m) => { const [y, mm] = m.split('-').map(Number); return `${NOMBRE_MES[mm - 1]} ${y}`; };
const moverMes = (m, d) => { const [y, mm] = m.split('-').map(Number); const f = new Date(Date.UTC(y, mm - 1 + d, 1)); return f.toISOString().slice(0, 7); };
const diaCorto = (dia) => { if (!dia) return ''; const [, m, d] = dia.split('-'); return `${d}-${MES_CORTO[Number(m) - 1]}`; };
const fmt = (n) => Number(n || 0).toLocaleString('es-CO');

const RES = {
  cerrada:          { label: 'Cierre',        color: '#15803d', bg: '#dcfce7' },
  reagendada:       { label: 'Reagendada',    color: '#0369a1', bg: '#e0f2fe' },
  escalado_asesor:  { label: 'Escalada',      color: '#b45309', bg: '#fff8e6' },
  no_interesado:    { label: 'No interesado', color: '#b91c1c', bg: '#fee2e2' },
  inactivo_cliente: { label: 'Inactivo',      color: '#6b7280', bg: '#f3f4f6' },
  sin_respuesta:    { label: 'No contestó',   color: '#6b7280', bg: '#f3f4f6' },
  en_curso:         { label: 'En curso',      color: '#7c3aed', bg: '#ede9fe' },
};

const Tarjeta = ({ titulo, valor, sub, color = '#1a1a2e', bg = '#f9fafb', destacada }) => (
  <div style={{ background: bg, borderRadius: 12, padding: '10px 12px', border: destacada ? `2px solid ${color}` : '1px solid transparent' }}>
    <div style={{ fontSize: 11, color: destacada ? color : '#6b7280', fontWeight: destacada ? 700 : 500 }}>{titulo}</div>
    <div style={{ fontSize: 22, fontWeight: 800, color }}>{valor}</div>
    {sub && <div style={{ fontSize: 10.5, color: '#6b7280' }}>{sub}</div>}
  </div>
);

export default function ConsumoLucy({ refrescar = 0 }) {
  const [mes, setMes] = useState(mesActualCO());
  const [data, setData] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [abierto, setAbierto] = useState(true);
  const [verDetalle, setVerDetalle] = useState(false);
  const [buscar, setBuscar] = useState('');
  const [expandido, setExpandido] = useState(null);

  const cargar = useCallback(async () => {
    setCargando(true); setError('');
    try {
      const r = await fetch(`${API}/llamadas-ia/consumo?mes=${mes}`, { headers: authHeaders() });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'No se pudo cargar el consumo');
      setData(j);
    } catch (e) { setError(e.message); }
    setCargando(false);
  }, [mes]);

  // LUCY-LECTURAS-008: se recarga al cambiar de mes o cuando el padre avisa (fin de corrida)
  useEffect(() => { cargar(); }, [cargar, refrescar]);

  const clientes = useMemo(() => {
    const lista = data?.clientes || [];
    const q = buscar.trim().toLowerCase();
    if (!q) return lista;
    return lista.filter(c => (c.nombre || '').toLowerCase().includes(q) || (c.telefono || '').includes(q));
  }, [data, buscar]);

  // Exporta CSV con ';' y BOM para que Excel en español lo abra con tildes y columnas.
  const exportar = () => {
    if (!data) return;
    const r = data.resumen;
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const filas = [
      ['Consumo Lucy', mesBonito(data.mes)],
      ['Llamadas realizadas (cobrables)', r.llamadasRealizadas],
      ['Contestaron', r.contestaron],
      ['No contestaron', r.noContestaron],
      ['   de ellas sin reporte del proveedor', r.sinReporte],
      ['En curso (menos de 30 min)', r.enCurso],
      ['Clientes llamados', r.clientesLlamados],
      ['Clientes que contestaron', r.clientesQueContestaron],
      ['Minutos', r.minutos],
      ['Cierres', r.resultados.cerrada],
      ['Fallidas sin marcar (no se cobran)', r.fallidasSinMarcar],
      [],
      ['Fecha', 'Hora', 'Cliente', 'Teléfono', 'Intento', 'Ronda', 'Resultado', 'Contestó', 'Duración (seg)', 'Mes vencimiento', 'Total llamadas del cliente en el mes'],
    ];
    (data.clientes || []).forEach(c => c.llamadas.forEach(l => filas.push([
      l.dia, l.hora, c.nombre, c.telefono, l.intento || '', l.ronda || 0,
      (RES[l.resultado] || {}).label || l.resultado, l.contesto ? 'Sí' : 'No', l.duracionSegundos,
      (l.mesVencimiento || '').slice(0, 7), c.totalLlamadas,
    ])));
    const csv = '﻿' + filas.map(f => f.map(esc).join(';')).join('\r\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = `consumo-lucy-${data.mes}.csv`; a.click();
    URL.revokeObjectURL(url);
  };

  const r = data?.resumen;
  const enMesActual = mes >= mesActualCO();

  return (
    <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 14, padding: 14, marginBottom: 14 }}>
      {/* Encabezado */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        <button onClick={() => setAbierto(!abierto)} style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', textAlign: 'left' }}>
          <div style={{ fontWeight: 800, fontSize: 14, color: '#1a1a2e' }}>📞 Consumo del mes {abierto ? '▾' : '▸'}</div>
          <div style={{ fontSize: 11, color: '#6b7280' }}>Por fecha en que se hizo la llamada · base para cobrar la gestión</div>
        </button>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <button onClick={() => setMes(moverMes(mes, -1))} style={btnNav}>‹</button>
          <div style={{ fontWeight: 800, fontSize: 13, minWidth: 120, textAlign: 'center', textTransform: 'capitalize' }}>{mesBonito(mes)}</div>
          <button onClick={() => setMes(moverMes(mes, 1))} disabled={enMesActual} style={{ ...btnNav, opacity: enMesActual ? 0.35 : 1, cursor: enMesActual ? 'default' : 'pointer' }}>›</button>
        </div>
      </div>

      {abierto && (
        <div style={{ marginTop: 12, opacity: cargando && data ? 0.55 : 1 }}>
          {error && <div style={{ background: '#fee2e2', color: '#b91c1c', borderRadius: 8, padding: 8, fontSize: 12, marginBottom: 8 }}>{error}</div>}
          {!data && cargando && <div style={{ fontSize: 12, color: '#6b7280' }}>Calculando consumo…</div>}

          {r && (
            <>
              <div style={{ background: '#f8fafc', borderRadius: 10, padding: '8px 12px', fontSize: 12.5, color: '#1f2937', marginBottom: 10 }}>
                En <b>{mesBonito(data.mes)}</b>{data.esMesEnCurso ? ' (en curso)' : ''} se realizaron <b>{fmt(r.llamadasRealizadas)} llamadas</b>:
                {' '}<b>{fmt(r.contestaron)}</b> contestaron ({r.pctContestaron}%) y <b>{fmt(r.noContestaron)}</b> no contestaron
                {r.enCurso ? <> · {fmt(r.enCurso)} en curso</> : null}.
                {' '}Se llamaron <b>{fmt(r.clientesLlamados)} clientes</b> ({r.promedioLlamadasPorCliente} llamadas por cliente en promedio).
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(125px,1fr))', gap: 8 }}>
                <Tarjeta titulo="Llamadas realizadas" valor={fmt(r.llamadasRealizadas)} sub="base del cobro" color="#1e3a8a" bg="#eff6ff" destacada />
                <Tarjeta titulo="Clientes llamados" valor={fmt(r.clientesLlamados)} sub={`${fmt(r.clientesQueContestaron)} contestaron`} />
                <Tarjeta titulo="Contestaron" valor={fmt(r.contestaron)} sub={`${r.pctContestaron}% de las llamadas`} color="#15803d" bg="#f0fdf4" />
                <Tarjeta titulo="No contestaron" valor={fmt(r.noContestaron)} sub={r.sinReporte ? `incluye ${fmt(r.sinReporte)} sin reporte del proveedor` : null} color="#6b7280" bg="#f3f4f6" />
                <Tarjeta titulo="Cierres" valor={fmt(r.resultados.cerrada)} sub={`${fmt(r.resultados.reagendada)} reagendadas · ${fmt(r.resultados.escalado_asesor)} escaladas`} color="#15803d" bg="#dcfce7" />
                <Tarjeta titulo="Minutos" valor={fmt(r.minutos)} sub="duración real" color="#7c3aed" bg="#f5f3ff" />
              </div>

              {(r.fallidasSinMarcar > 0) && (
                <div style={{ fontSize: 11, color: '#6b7280', marginTop: 6 }}>
                  {fmt(r.fallidasSinMarcar)} llamada(s) fallaron antes de marcar (número inválido o rechazo del proveedor) y no se cuentan en el total.
                </div>
              )}

              <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                <button onClick={() => setVerDetalle(!verDetalle)} style={btnSec}>{verDetalle ? 'Ocultar detalle' : `Ver detalle por cliente (${fmt(r.clientesLlamados)})`}</button>
                <button onClick={exportar} disabled={!r.llamadasRealizadas} style={{ ...btnPri, opacity: r.llamadasRealizadas ? 1 : 0.5 }}>⬇ Exportar Excel (CSV)</button>
              </div>

              {verDetalle && (
                <div style={{ marginTop: 10 }}>
                  <input value={buscar} onChange={e => setBuscar(e.target.value)} placeholder="Buscar cliente o teléfono…"
                    style={{ width: '100%', boxSizing: 'border-box', border: '1px solid #d1d5db', borderRadius: 8, padding: '7px 10px', fontSize: 12.5, marginBottom: 8 }} />
                  <div style={{ maxHeight: 420, overflowY: 'auto', border: '1px solid #f1f5f9', borderRadius: 10 }}>
                    {clientes.map((c, i) => {
                      const key = c.clienteId || c.telefono || i;
                      const res = RES[c.ultimoResultado] || {};
                      return (
                        <div key={key} style={{ borderBottom: '1px solid #f1f5f9', padding: '8px 10px', fontSize: 12.5 }}>
                          <div onClick={() => setExpandido(expandido === key ? null : key)} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', cursor: 'pointer' }}>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 700, color: '#1a1a2e' }}>{c.nombre}</div>
                              <div style={{ color: '#6b7280', fontSize: 11.5 }}>
                                {c.telefono} · llamado {c.dias.map(diaCorto).join(', ')}
                              </div>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                              <span style={{ background: res.bg || '#f3f4f6', color: res.color || '#374151', borderRadius: 99, padding: '2px 8px', fontSize: 10.5, fontWeight: 700 }}>{res.label || c.ultimoResultado}</span>
                              <span style={{ fontWeight: 800, color: '#1e3a8a', whiteSpace: 'nowrap' }}>{c.totalLlamadas} llamada{c.totalLlamadas === 1 ? '' : 's'}</span>
                            </div>
                          </div>
                          {expandido === key && (
                            <div style={{ marginTop: 6, paddingLeft: 8, borderLeft: '3px solid #e0e7ff' }}>
                              {c.llamadas.map(l => (
                                <div key={l.id} style={{ fontSize: 11.5, color: '#374151', padding: '2px 0' }}>
                                  {diaCorto(l.dia)} {l.hora} · intento {l.intento || '-'}{l.ronda ? ` · ronda ${l.ronda}` : ''} · {(RES[l.resultado] || {}).label || l.resultado}{l.duracionSegundos ? ` · ${l.duracionSegundos}s` : ''}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {!clientes.length && <div style={{ padding: 12, fontSize: 12, color: '#6b7280' }}>Sin llamadas en este mes.</div>}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

const btnNav = { border: '1px solid #e5e7eb', background: '#fff', borderRadius: 8, width: 30, height: 30, fontWeight: 800, fontSize: 16, cursor: 'pointer' };
const btnSec = { border: '1px solid #c7d2fe', background: '#eef2ff', color: '#3730a3', borderRadius: 8, padding: '7px 12px', fontWeight: 700, fontSize: 12, cursor: 'pointer' };
const btnPri = { border: 'none', background: '#1e3a8a', color: '#fff', borderRadius: 8, padding: '7px 12px', fontWeight: 700, fontSize: 12, cursor: 'pointer' };
