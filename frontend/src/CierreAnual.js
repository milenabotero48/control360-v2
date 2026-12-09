// ============================================================
// Control360 — Cierre de año
// Ubicación: frontend/src/CierreAnual.js
// ✅ CIERRE-ANUAL-001 (2026-12-08)
// ============================================================
// Tres pasos, en el orden en que se trabajan:
//   1. Regularización → qué falta digitar o corregir (esta pantalla)
//   2. Informes       → CxC, CxP, cajas/bancos, inventario y ERI al corte
//   3. Cierre         → foto congelada al 31-dic + candado del período
// Datos: GET /api/cierre/diagnostico (se calcula a pedido, caché 10 min).
// ============================================================
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import axios from 'axios';

const API = process.env.REACT_APP_API_URL || 'http://localhost:5000/api';

const fmtCop = (n) => `$${Math.round(Number(n) || 0).toLocaleString('es-CO')}`;
const fmtN = (n) => (Number(n) || 0).toLocaleString('es-CO');
const MESES = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const NIVEL = {
  critico:     { bg: '#fef2f2', borde: '#fca5a5', texto: '#b91c1c', punto: '#dc2626', etiqueta: 'Crítico' },
  advertencia: { bg: '#fffbeb', borde: '#fcd34d', texto: '#b45309', punto: '#f59e0b', etiqueta: 'Revisar' },
};
const MODULO_LABEL = {
  ordenes: 'Órdenes', vencimientos: 'Vencimientos', egresos: 'Egresos', proveedores: 'Proveedores',
  caja: 'Caja', productos: 'Productos', cxc: 'CxC',
};
const haceCuanto = (iso) => {
  if (!iso) return '';
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (min < 1) return 'hace un momento';
  if (min < 60) return `hace ${min} min`;
  return `hace ${Math.floor(min / 60)} h ${min % 60} min`;
};

const useIsMobile = () => {
  const [m, setM] = useState(typeof window !== 'undefined' && window.innerWidth < 768);
  useEffect(() => {
    const f = () => setM(window.innerWidth < 768);
    window.addEventListener('resize', f);
    return () => window.removeEventListener('resize', f);
  }, []);
  return m;
};

// ─── Tarjeta de resumen ──────────────────────────────────────────────────────
const Kpi = ({ titulo, valor, sub, color }) => (
  <div style={{ background: '#fff', borderRadius: 14, padding: '14px 16px', boxShadow: '0 1px 3px rgba(15,23,42,.08)', borderTop: `3px solid ${color}` }}>
    <div style={{ fontSize: 12, color: '#64748b', fontWeight: 600 }}>{titulo}</div>
    <div style={{ fontSize: 26, fontWeight: 800, color, lineHeight: 1.2, marginTop: 4 }}>{valor}</div>
    {sub && <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 2 }}>{sub}</div>}
  </div>
);

// ─── Una alerta con su detalle ──────────────────────────────────────────────
function TarjetaAlerta({ a, empresaSel, empresas, onNavegar, isMobile }) {
  const [abierta, setAbierta] = useState(false);
  const c = NIVEL[a.nivel] || NIVEL.advertencia;
  const dato = empresaSel === 'todas' ? { cantidad: a.cantidad, monto: a.monto } : (a.porEmpresa[empresaSel] || { cantidad: 0, monto: 0 });
  if (!dato.cantidad) return null;
  // CIERRE-ANUAL-002: las filas de cartera traen `empresas` (un cliente puede deberle a varias)
  const deEmpresa = (f) => Array.isArray(f.empresas) ? f.empresas.includes(empresaSel) : (f.empresaId || '_sin_empresa') === empresaSel;
  const filas = empresaSel === 'todas' ? a.muestra : a.muestra.filter(deEmpresa);
  const nombreEmpresa = (f) => {
    if (Array.isArray(f.empresas) && f.empresas.length > 1) return 'Varias';
    const id = f.empresaId;
    return (empresas.find(e => e.id === id) || {}).nombre || (id ? '' : 'Sin empresa');
  };
  const columnas = filas[0]
    ? Object.keys(filas[0]).filter(k => !['id', 'empresaId', 'empresas', 'sinCliente'].includes(k))
    : [];
  const encabezado = { numeroOrden: 'Orden', cliente: 'Cliente', fecha: 'Fecha', total: 'Valor', estado: 'Estado', formaPago: 'Forma de pago',
    numero: 'N°', proveedor: 'Proveedor', concepto: 'Concepto', nombre: 'Nombre', tipo: 'Tipo', banco: 'Banco', saldo: 'Saldo', stock: 'Existencias', precioCosto: 'Costo',
    nit: 'NIT', diasVencido: 'Días', ordenes: 'Órdenes' };
  const celda = (k, v) => (['total', 'saldo', 'precioCosto'].includes(k) ? fmtCop(v) : (v ?? '—'));

  return (
    <div style={{ background: '#fff', border: `1px solid ${c.borde}`, borderLeft: `5px solid ${c.punto}`, borderRadius: 12, marginBottom: 10, overflow: 'hidden' }}>
      <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', gap: 10, padding: '12px 14px', alignItems: isMobile ? 'stretch' : 'center' }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <span style={{ fontSize: 11, fontWeight: 700, color: c.texto, background: c.bg, borderRadius: 20, padding: '2px 8px' }}>{c.etiqueta}</span>
            <span style={{ fontWeight: 700, color: '#0f172a', fontSize: 14 }}>{fmtN(dato.cantidad)} · {a.titulo}</span>
            {dato.monto > 0 && <span style={{ fontSize: 13, color: '#475569', fontWeight: 600 }}>{fmtCop(dato.monto)}</span>}
          </div>
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 4 }}>{a.detalle}</div>
          {a.porEstado && empresaSel === 'todas' && (
            <div style={{ fontSize: 11, color: '#64748b', marginTop: 4 }}>
              {Object.entries(a.porEstado).map(([k, n]) => `${k.replace(/_/g, ' ')}: ${n}`).join(' · ')}
            </div>
          )}
          {a.error && <div style={{ fontSize: 11, color: '#b91c1c', marginTop: 4 }}>{a.error}</div>}
        </div>
        <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
          {filas.length > 0 && (
            <button onClick={() => setAbierta(v => !v)} style={{ padding: '7px 12px', borderRadius: 8, border: '1px solid #e2e8f0', background: '#fff', fontSize: 12, fontWeight: 600, cursor: 'pointer', color: '#334155' }}>
              {abierta ? 'Ocultar' : 'Ver detalle'}
            </button>
          )}
          {onNavegar && a.modulo && (
            <button onClick={() => onNavegar(a.modulo)} style={{ padding: '7px 12px', borderRadius: 8, border: 'none', background: c.punto, color: '#fff', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
              {a.accion || 'Corregir'} → {MODULO_LABEL[a.modulo] || a.modulo}
            </button>
          )}
        </div>
      </div>
      {abierta && (
        <div style={{ borderTop: '1px solid #f1f5f9', overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ background: '#f8fafc' }}>
                {columnas.map(k => <th key={k} style={{ textAlign: 'left', padding: '8px 10px', color: '#475569', fontWeight: 700, whiteSpace: 'nowrap' }}>{encabezado[k] || k}</th>)}
                {empresas.length > 1 && <th style={{ textAlign: 'left', padding: '8px 10px', color: '#475569' }}>Empresa</th>}
              </tr>
            </thead>
            <tbody>
              {filas.map(f => (
                <tr key={f.id} style={{ borderTop: '1px solid #f1f5f9' }}>
                  {columnas.map(k => <td key={k} style={{ padding: '7px 10px', color: '#0f172a', whiteSpace: 'nowrap' }}>{celda(k, f[k])}</td>)}
                  {empresas.length > 1 && <td style={{ padding: '7px 10px', color: '#64748b', whiteSpace: 'nowrap' }}>{nombreEmpresa(f)}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          {dato.cantidad > filas.length && (
            <div style={{ padding: '8px 12px', fontSize: 11, color: '#64748b' }}>Se muestran {filas.length} de {fmtN(dato.cantidad)}. Corrige estos y actualiza el diagnóstico.</div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Paso 1: Regularización ─────────────────────────────────────────────────
function Regularizacion({ data, empresaSel, onNavegar, onMarcar, marcando, isMobile }) {
  const alertas = useMemo(() => {
    const peso = { critico: 0, advertencia: 1 };
    return [...data.alertas].sort((a, b) => (peso[a.nivel] - peso[b.nivel]) || (b.cantidad - a.cantidad));
  }, [data.alertas]);
  const visibles = alertas.filter(a => (empresaSel === 'todas' ? a.cantidad : (a.porEmpresa[empresaSel]?.cantidad || 0)) > 0);
  const datoMes = (m) => empresaSel === 'todas' ? m : (m.porEmpresa[empresaSel] || { ordenes: 0, ventas: 0, egresos: 0, nomina: 0 });

  return (
    <>
      {/* Pendientes */}
      <h3 style={{ fontSize: 16, fontWeight: 800, color: '#0f172a', margin: '8px 0 10px' }}>Pendientes por corregir</h3>
      {visibles.length === 0 ? (
        <div style={{ background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 12, padding: 16, color: '#166534', fontWeight: 600, marginBottom: 20 }}>
          ✓ Sin pendientes para esta empresa. Revisa los meses y la lista de verificación.
        </div>
      ) : (
        <div style={{ marginBottom: 22 }}>
          {visibles.map(a => <TarjetaAlerta key={a.id} a={a} empresaSel={empresaSel} empresas={data.empresas} onNavegar={onNavegar} isMobile={isMobile} />)}
        </div>
      )}

      {/* Mes a mes */}
      <h3 style={{ fontSize: 16, fontWeight: 800, color: '#0f172a', margin: '8px 0 4px' }}>El año mes a mes</h3>
      <p style={{ fontSize: 12, color: '#64748b', margin: '0 0 10px' }}>
        Ventas por fecha de elaboración y egresos por fecha de causación (mismas reglas del ERI). Un mes sin registros casi siempre es información sin digitar.
        {empresaSel !== 'todas' && ' Los egresos sin empresa asignada no aparecen al filtrar por empresa.'}
      </p>
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10, marginBottom: 22 }}>
        {data.meses.map((m, i) => {
          const d = datoMes(m);
          const critico = m.alertas.some(x => x.nivel === 'critico');
          const adv = !critico && m.alertas.length > 0;
          return (
            <div key={m.mes} style={{
              background: m.futuro ? '#f8fafc' : '#fff', borderRadius: 12, padding: 12,
              border: `1px solid ${critico ? '#fca5a5' : adv ? '#fcd34d' : '#e2e8f0'}`, opacity: m.futuro ? 0.55 : 1
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontWeight: 800, color: '#0f172a' }}>{MESES[i]}</span>
                {!m.futuro && <span style={{ width: 9, height: 9, borderRadius: '50%', background: critico ? '#dc2626' : adv ? '#f59e0b' : '#16a34a' }} />}
              </div>
              <div style={{ fontSize: 11, color: '#64748b', marginTop: 6, lineHeight: 1.7 }}>
                <div>Órdenes <b style={{ color: '#0f172a' }}>{fmtN(d.ordenes)}</b></div>
                <div>Ventas <b style={{ color: '#0f172a' }}>{fmtCop(d.ventas)}</b></div>
                <div>Egresos <b style={{ color: '#0f172a' }}>{fmtCop(d.egresos)}</b></div>
                <div>Nómina <b style={{ color: '#0f172a' }}>{fmtCop(d.nomina)}</b></div>
              </div>
              {empresaSel === 'todas' && m.alertas.map((x, j) => (
                <div key={j} style={{ fontSize: 10.5, marginTop: 6, color: NIVEL[x.nivel]?.texto || '#b45309', fontWeight: 600 }}>• {x.texto}</div>
              ))}
            </div>
          );
        })}
      </div>

      {/* Verificación manual */}
      <h3 style={{ fontSize: 16, fontWeight: 800, color: '#0f172a', margin: '8px 0 10px' }}>Verificación antes del cierre</h3>
      <div style={{ background: '#fff', borderRadius: 12, boxShadow: '0 1px 3px rgba(15,23,42,.08)' }}>
        {data.checklist.map((c, i) => (
          <label key={c.id} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '12px 14px', borderTop: i ? '1px solid #f1f5f9' : 'none', cursor: data.estadoCierre === 'cerrado' ? 'default' : 'pointer' }}>
            <input type="checkbox" checked={c.hecho} disabled={marcando === c.id || data.estadoCierre === 'cerrado'}
              onChange={e => onMarcar(c.id, e.target.checked)} style={{ width: 18, height: 18, marginTop: 1 }} />
            <span style={{ flex: 1 }}>
              <span style={{ fontSize: 13, color: '#0f172a', fontWeight: 600, textDecoration: c.hecho ? 'line-through' : 'none' }}>{c.texto}</span>
              {c.hecho && c.por && <span style={{ display: 'block', fontSize: 11, color: '#64748b' }}>Marcado por {c.por}{c.en ? ` · ${new Date(c.en).toLocaleString('es-CO', { timeZone: 'America/Bogota' })}` : ''}</span>}
            </span>
          </label>
        ))}
      </div>
    </>
  );
}

// ─── Pantalla principal ─────────────────────────────────────────────────────
export default function CierreAnual({ user, onNavegar }) {
  const isMobile = useIsMobile();
  const anio = Number(new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 4));
  const [tab, setTab] = useState('regularizacion');
  const [data, setData] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [error, setError] = useState('');
  const [empresaSel, setEmpresaSel] = useState('todas');
  const [marcando, setMarcando] = useState(null);
  const headers = useMemo(() => ({ Authorization: `Bearer ${localStorage.getItem('token')}` }), []);

  const cargar = useCallback(async (forzar = false) => {
    setCargando(true); setError('');
    try {
      const r = await axios.get(`${API}/cierre/diagnostico`, { params: forzar ? { anio, refrescar: 1 } : { anio }, headers });
      setData(r.data);
    } catch (e) {
      setError(e.response?.data?.error || 'No se pudo calcular el diagnóstico del cierre');
    } finally { setCargando(false); }
  }, [anio, headers]);

  useEffect(() => { cargar(); }, [cargar]);

  const marcar = async (itemId, hecho) => {
    setMarcando(itemId);
    try {
      const r = await axios.put(`${API}/cierre/checklist/${itemId}`, { anio, hecho }, { headers });
      setData(d => ({ ...d, checklist: d.checklist.map(c => c.id === itemId ? { ...c, hecho: r.data.hecho, por: r.data.por, en: r.data.en } : c) }));
    } catch (e) {
      alert(e.response?.data?.error || 'No se pudo guardar');
    } finally { setMarcando(null); }
  };

  if (user?.role !== 'admin') {
    return <div style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>El cierre de año lo gestiona el administrador.</div>;
  }

  const r = data?.resumen;
  const totalPend = r ? r.criticas + r.advertencias : 0;
  const pasos = [
    { k: 'regularizacion', n: 1, t: 'Regularización', s: 'Hasta el 30 de diciembre' },
    { k: 'informes', n: 2, t: 'Informes', s: 'CxC · CxP · Bancos · Inventario · ERI' },
    { k: 'cierre', n: 3, t: 'Cierre', s: '31 de diciembre' },
  ];

  return (
    <div style={{ padding: isMobile ? '16px 12px' : '24px 28px', maxWidth: 1300, margin: '0 auto', fontFamily: "'Segoe UI', sans-serif" }}>
      {/* Encabezado */}
      <div style={{ display: 'flex', flexDirection: isMobile ? 'column' : 'row', justifyContent: 'space-between', gap: 12, marginBottom: 18 }}>
        <div>
          <h2 style={{ fontSize: isMobile ? 21 : 26, fontWeight: 800, margin: 0, color: '#0f172a' }}>🗓️ Cierre {anio}</h2>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#64748b' }}>
            Pon al día la información del año, revisa los informes y cierra el período.
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
          {data?.generadoEn && <span style={{ fontSize: 12, color: '#64748b' }}>Diagnóstico {haceCuanto(data.generadoEn)}</span>}
          <button onClick={() => cargar(true)} disabled={cargando}
            style={{ padding: '9px 14px', borderRadius: 8, border: '1px solid #c7d2fe', background: '#fff', color: '#4f46e5', fontWeight: 700, fontSize: 13, cursor: cargando ? 'wait' : 'pointer' }}>
            {cargando ? 'Revisando…' : '↻ Actualizar diagnóstico'}
          </button>
        </div>
      </div>

      {/* Pasos */}
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : 'repeat(3, 1fr)', gap: 10, marginBottom: 18 }}>
        {pasos.map(p => {
          const activo = tab === p.k;
          return (
            <button key={p.k} onClick={() => setTab(p.k)} style={{
              textAlign: 'left', padding: '12px 14px', borderRadius: 12, cursor: 'pointer',
              border: activo ? '2px solid #4f46e5' : '1px solid #e2e8f0', background: activo ? '#eef2ff' : '#fff'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{ width: 26, height: 26, borderRadius: '50%', background: activo ? '#4f46e5' : '#e2e8f0', color: activo ? '#fff' : '#475569', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: 13 }}>{p.n}</span>
                <span>
                  <span style={{ display: 'block', fontWeight: 800, color: '#0f172a', fontSize: 14 }}>{p.t}</span>
                  <span style={{ display: 'block', fontSize: 11, color: '#64748b' }}>{p.s}</span>
                </span>
              </div>
            </button>
          );
        })}
      </div>

      {error && <div style={{ background: '#fef2f2', color: '#b91c1c', padding: 12, borderRadius: 10, marginBottom: 14 }}>{error}</div>}
      {cargando && !data && <div style={{ padding: 50, textAlign: 'center', color: '#64748b' }}>Revisando el año… puede tardar unos segundos.</div>}

      {/* ✅ CIERRE-ANUAL-002: recordatorio permanente de cartera (pedido de Milena) */}
      {data && (() => {
        const cxc = data.alertas.find(x => x.id === 'CXC_POR_CONCILIAR');
        const fin = new Date(`${anio}-12-31T23:59:59-05:00`).getTime();
        const dias = Math.max(0, Math.ceil((fin - Date.now()) / 86400000));
        return (
          <div style={{ background: 'linear-gradient(135deg,#1e1b4b,#4338ca)', color: '#fff', borderRadius: 14, padding: isMobile ? 14 : '16px 20px', marginBottom: 16, display: 'flex', flexDirection: isMobile ? 'column' : 'row', gap: 12, alignItems: isMobile ? 'stretch' : 'center' }}>
            <div style={{ textAlign: 'center', minWidth: 90 }}>
              <div style={{ fontSize: 30, fontWeight: 900, lineHeight: 1 }}>{dias}</div>
              <div style={{ fontSize: 11, opacity: 0.85 }}>{dias === 1 ? 'día para el cierre' : 'días para el cierre'}</div>
            </div>
            <div style={{ flex: 1 }}>
              <div style={{ fontWeight: 800, fontSize: 15 }}>Revisa las CxC antes de terminar el período contable</div>
              <div style={{ fontSize: 12.5, opacity: 0.9, marginTop: 3 }}>
                Registra los abonos recibidos y ajusta los saldos de los clientes. Factura todo lo pendiente: lo que quede en cartera al 31 de diciembre es lo que se reporta.
                {cxc && cxc.cantidad > 0 && <> Hoy: <b>{fmtN(cxc.cantidad)} cliente(s)</b> con saldo por <b>{fmtCop(cxc.monto)}</b>{cxc.resumen?.mas90 ? <>, {fmtN(cxc.resumen.mas90)} con más de 90 días</> : null}.</>}
              </div>
            </div>
            {onNavegar && (
              <button onClick={() => onNavegar('cxc')} style={{ padding: '9px 14px', borderRadius: 8, border: 'none', background: '#fff', color: '#3730a3', fontWeight: 800, fontSize: 13, cursor: 'pointer', whiteSpace: 'nowrap' }}>
                Ir a CxC →
              </button>
            )}
          </div>
        );
      })()}

      {data && tab === 'regularizacion' && (
        <>
          {/* Resumen */}
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)', gap: 10, marginBottom: 16 }}>
            <Kpi titulo="Pendientes críticos" valor={r.criticas} sub="Impiden un cierre limpio" color={r.criticas ? '#dc2626' : '#16a34a'} />
            <Kpi titulo="Por revisar" valor={r.advertencias} sub="Conviene corregir" color={r.advertencias ? '#f59e0b' : '#16a34a'} />
            <Kpi titulo="Meses con huecos" valor={r.mesesConAlerta} sub="Sin órdenes o sin egresos" color={r.mesesConAlerta ? '#dc2626' : '#16a34a'} />
            <Kpi titulo="Verificación" valor={`${r.checklistHecho}/${r.checklistTotal}`} sub="Conciliación, arqueo, conteo…" color={r.checklistHecho === r.checklistTotal ? '#16a34a' : '#4f46e5'} />
          </div>

          {totalPend === 0 && r.mesesConAlerta === 0 && r.checklistHecho === r.checklistTotal && (
            <div style={{ background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 12, padding: 14, color: '#166534', fontWeight: 700, marginBottom: 16 }}>
              ✓ Todo al día. Revisa los informes y procede con el cierre.
            </div>
          )}

          {/* Filtro por empresa */}
          {data.empresas.length > 1 && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
              {[{ id: 'todas', nombre: 'Todas las empresas' }, ...data.empresas, { id: '_sin_empresa', nombre: 'Sin empresa' }].map(e => (
                <button key={e.id} onClick={() => setEmpresaSel(e.id)} style={{
                  padding: '7px 12px', borderRadius: 20, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                  border: empresaSel === e.id ? '1px solid #4f46e5' : '1px solid #e2e8f0',
                  background: empresaSel === e.id ? '#4f46e5' : '#fff', color: empresaSel === e.id ? '#fff' : '#334155'
                }}>{e.nombre}{e.nit ? ` · ${e.nit}` : ''}</button>
              ))}
            </div>
          )}

          <Regularizacion data={data} empresaSel={empresaSel} onNavegar={onNavegar} onMarcar={marcar} marcando={marcando} isMobile={isMobile} />
        </>
      )}

      {data && tab !== 'regularizacion' && (
        <div style={{ background: '#fff', borderRadius: 14, padding: 28, textAlign: 'center', boxShadow: '0 1px 3px rgba(15,23,42,.08)' }}>
          <div style={{ fontSize: 34 }}>{tab === 'informes' ? '📊' : '🔒'}</div>
          <h3 style={{ margin: '8px 0 6px', color: '#0f172a' }}>{tab === 'informes' ? 'Informes al corte' : 'Cierre del período'}</h3>
          <p style={{ margin: 0, color: '#64748b', fontSize: 13 }}>
            {tab === 'informes'
              ? 'CxC y CxP por tercero, saldos de cajas y bancos, inventario valorizado y ERI mes a mes, por empresa y exportables a Excel. Disponible en la próxima actualización.'
              : 'Foto congelada de saldos al 31 de diciembre y bloqueo de fechas del año. Disponible en la próxima actualización.'}
          </p>
        </div>
      )}
    </div>
  );
}
