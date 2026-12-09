// ============================================================
// Control360 — Cierre de año · Paso 2: Informes al corte
// Ubicación: frontend/src/CierreInformes.js
// ✅ CIERRE-ANUAL-003 (2026-12-08)
// ============================================================
// CxC y CxP por tercero, saldos de cajas y bancos, inventario valorizado y
// ERI mes a mes. Por empresa (NIT) y descargables en Excel (CSV con ';').
// Datos: GET /api/cierre/informes/:tipo — mientras el año esté abierto las
// cifras son a hoy; al cerrar (Fase B) saldrán de la foto al 31-dic.
// ============================================================
import React, { useState, useEffect, useCallback, useMemo } from 'react';
import axios from 'axios';
import { exportarExcel } from './exportExcel';

const API = process.env.REACT_APP_API_URL || 'http://localhost:5000/api';
const fmtCop = (n) => `$${Math.round(Number(n) || 0).toLocaleString('es-CO')}`;
const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

const TERCERO = [
  { key: 'tipoDocumento', label: 'Tipo doc.' },
  { key: 'numeroDocumento', label: 'Número' },
  { key: 'dv', label: 'DV' },
  { key: 'razonSocial', label: 'Razón social / Nombre' },
  { key: 'direccion', label: 'Dirección' },
  { key: 'departamento', label: 'Departamento' },
  { key: 'ciudad', label: 'Ciudad' },
  { key: 'pais', label: 'País' },
  { key: 'telefono', label: 'Teléfono' },
  { key: 'correo', label: 'Correo' },
];
const INFORMES = {
  cxc: {
    titulo: 'Cuentas por cobrar', corto: 'CxC', icono: '💳', porEmpresa: true,
    desc: 'Saldo por cliente con la regla de cartera de CxC: lo facturado o entregado menos los abonos.',
    columnas: [...TERCERO, { key: 'documentos', label: 'Documentos' }, { key: 'fechaMasAntigua', label: 'Más antiguo' }, { key: 'saldo', label: 'Saldo', dinero: true }],
  },
  cxp: {
    titulo: 'Cuentas por pagar', corto: 'CxP', icono: '🧾', porEmpresa: true,
    desc: 'Saldo por proveedor: egresos pendientes de pago menos abonos (misma regla del ERI).',
    columnas: [...TERCERO, { key: 'documentos', label: 'Documentos' }, { key: 'saldo', label: 'Saldo', dinero: true }],
  },
  cajas: {
    titulo: 'Cajas y bancos', corto: 'Cajas y bancos', icono: '🏦', porEmpresa: true,
    desc: 'Saldo de cada caja y cuenta bancaria según su empresa titular.',
    columnas: [{ key: 'nombre', label: 'Caja / cuenta' }, { key: 'tipo', label: 'Tipo' }, { key: 'banco', label: 'Banco' }, { key: 'numeroCuenta', label: 'N° cuenta' }, { key: 'estado', label: 'Estado' }, { key: 'saldo', label: 'Saldo', dinero: true }],
  },
  inventario: {
    titulo: 'Inventario valorizado', corto: 'Inventario', icono: '📦', porEmpresa: false,
    desc: 'Existencias × precio de costo. El inventario es compartido: se reporta en la empresa principal.',
    columnas: [{ key: 'codigo', label: 'Código' }, { key: 'nombre', label: 'Producto' }, { key: 'categoria', label: 'Categoría' }, { key: 'existencias', label: 'Existencias' }, { key: 'costoUnitario', label: 'Costo unitario', dinero: true }, { key: 'total', label: 'Total', dinero: true }],
  },
  eri: {
    titulo: 'ERI mes a mes', corto: 'ERI', icono: '📈', porEmpresa: true, pesado: true,
    desc: 'Estado de resultados de cada mes, con el mismo cálculo de Finanzas.',
    columnas: [{ key: 'mesNombre', label: 'Mes' }, { key: 'ingresos', label: 'Ingresos', dinero: true }, { key: 'costoVentas', label: 'Costo de ventas', dinero: true }, { key: 'utilidadBruta', label: 'Utilidad bruta', dinero: true }, { key: 'gastos', label: 'Gastos', dinero: true }, { key: 'utilidadOperativa', label: 'Utilidad operativa', dinero: true }, { key: 'utilidadNeta', label: 'Utilidad neta', dinero: true }],
  },
};

const haceCuanto = (iso) => {
  if (!iso) return '';
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (min < 1) return 'hace un momento';
  if (min < 60) return `hace ${min} min`;
  return `hace ${Math.floor(min / 60)} h ${min % 60} min`;
};

export default function CierreInformes({ anio, isMobile }) {
  const [tipo, setTipo] = useState('cxc');
  const [empresaSel, setEmpresaSel] = useState('todas');
  const [data, setData] = useState(null);
  const [cargando, setCargando] = useState(false);
  const [error, setError] = useState('');
  const [guardandoInv, setGuardandoInv] = useState(false);
  const headers = useMemo(() => ({ Authorization: `Bearer ${localStorage.getItem('token')}` }), []);
  const cfg = INFORMES[tipo];

  const cargar = useCallback(async (forzar = false) => {
    setCargando(true); setError('');
    try {
      const params = { anio, empresaId: cfg.porEmpresa ? empresaSel : 'todas' };
      if (forzar) params.refrescar = 1;
      const r = await axios.get(`${API}/cierre/informes/${tipo}`, { params, headers });
      setData(r.data);
    } catch (e) {
      setData(null);
      setError(e.response?.data?.error || 'No se pudo generar el informe');
    } finally { setCargando(false); }
  }, [anio, tipo, empresaSel, cfg.porEmpresa, headers]);

  useEffect(() => { cargar(); }, [cargar]);

  const empresas = data?.empresas || [];
  const empresaNombre = (id) => {
    if (id === 'todas') return 'Todas las empresas';
    if (id === '_sin_empresa') return 'Sin empresa';
    const e = empresas.find(x => x.id === id);
    return e ? `${e.nombre}${e.nit ? ` · NIT ${e.nit}` : ''}` : '';
  };
  const filas = useMemo(() => (data?.filas || []).map(f => (
    tipo === 'eri' ? { ...f, mesNombre: MESES[Number(f.mes.slice(5, 7)) - 1] } : f
  )), [data, tipo]);

  const guardarEmpresaInventario = async (empresaInventarioId) => {
    setGuardandoInv(true);
    try {
      await axios.put(`${API}/cierre/config`, { anio, empresaInventarioId: empresaInventarioId || null }, { headers });
      setData(d => d ? { ...d, empresaInventarioId: empresaInventarioId || null } : d);
    } catch (e) {
      alert(e.response?.data?.error || 'No se pudo guardar');
    } finally { setGuardandoInv(false); }
  };

  const descargar = () => {
    if (!filas.length) return;
    const empresaTxt = cfg.porEmpresa ? empresaNombre(empresaSel) : empresaNombre(data?.empresaInventarioId || 'todas');
    const totalFila = tipo === 'eri'
      ? { mesNombre: 'TOTAL AÑO', ...data.totales }
      : Object.fromEntries(cfg.columnas.map((c, i) => [c.key, i === 0 ? 'TOTAL' : (c.key === (tipo === 'inventario' ? 'total' : 'saldo') ? data.total : '')]));
    const nombre = `${cfg.corto.replace(/\s+/g, '_')}_${anio}_${empresaTxt.split(' · ')[0].replace(/[^A-Za-z0-9]+/g, '_')}`;
    exportarExcel([...filas, totalFila], cfg.columnas.map(c => ({ key: c.key, label: c.label })), nombre);
  };

  const chip = (activo) => ({
    padding: '7px 12px', borderRadius: 20, fontSize: 12, fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap',
    border: activo ? '1px solid #4f46e5' : '1px solid #e2e8f0', background: activo ? '#4f46e5' : '#fff', color: activo ? '#fff' : '#334155'
  });

  return (
    <div>
      {/* Selector de informe */}
      <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2, 1fr)' : 'repeat(5, 1fr)', gap: 8, marginBottom: 14 }}>
        {Object.entries(INFORMES).map(([k, inf]) => (
          <button key={k} onClick={() => { setTipo(k); setData(null); }} style={{
            textAlign: 'left', padding: '10px 12px', borderRadius: 12, cursor: 'pointer',
            border: tipo === k ? '2px solid #4f46e5' : '1px solid #e2e8f0', background: tipo === k ? '#eef2ff' : '#fff'
          }}>
            <div style={{ fontSize: 18 }}>{inf.icono}</div>
            <div style={{ fontWeight: 800, fontSize: 13, color: '#0f172a' }}>{inf.titulo}</div>
          </button>
        ))}
      </div>

      {/* Empresa */}
      {cfg.porEmpresa ? (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
          {['todas', ...empresas.map(e => e.id), ...(tipo !== 'eri' ? ['_sin_empresa'] : [])].map(id => (
            <button key={id} onClick={() => setEmpresaSel(id)} style={chip(empresaSel === id)}>{empresaNombre(id) || '…'}</button>
          ))}
        </div>
      ) : (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 12, fontSize: 13, color: '#334155' }}>
          <span style={{ fontWeight: 700 }}>Se reporta en:</span>
          <select value={data?.empresaInventarioId || ''} disabled={guardandoInv || !data}
            onChange={e => guardarEmpresaInventario(e.target.value)}
            style={{ padding: '7px 10px', borderRadius: 8, border: '1px solid #cbd5e1', fontSize: 13, minWidth: 220 }}>
            <option value="">— Elige la empresa principal —</option>
            {empresas.map(e => <option key={e.id} value={e.id}>{e.nombre}{e.nit ? ` · NIT ${e.nit}` : ''}</option>)}
          </select>
          {guardandoInv && <span style={{ fontSize: 12, color: '#64748b' }}>Guardando…</span>}
        </div>
      )}

      {/* Encabezado del informe */}
      <div style={{ background: '#fff', borderRadius: 14, boxShadow: '0 1px 3px rgba(15,23,42,.08)', overflow: 'hidden' }}>
        <div style={{ padding: isMobile ? 14 : '16px 18px', display: 'flex', flexDirection: isMobile ? 'column' : 'row', gap: 12, justifyContent: 'space-between', alignItems: isMobile ? 'stretch' : 'center', borderBottom: '1px solid #f1f5f9' }}>
          <div>
            <div style={{ fontWeight: 800, fontSize: 16, color: '#0f172a' }}>{cfg.icono} {cfg.titulo} · {anio}</div>
            <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>{cfg.desc}</div>
            <div style={{ fontSize: 11, color: '#b45309', marginTop: 4, fontWeight: 600 }}>
              {data?.corte === 'foto'
                ? 'Cifras al 31 de diciembre, tomadas al cerrar el año.'
                : 'Cifras a hoy. Después del cierre saldrán de la foto al 31 de diciembre.'}
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {data && (
              <div style={{ textAlign: isMobile ? 'left' : 'right' }}>
                <div style={{ fontSize: 11, color: '#64748b' }}>{tipo === 'eri' ? 'Utilidad neta del año' : 'Total'}</div>
                <div style={{ fontSize: 22, fontWeight: 900, color: '#0f172a' }}>{fmtCop(data.total)}</div>
              </div>
            )}
            <button onClick={() => cargar(true)} disabled={cargando}
              style={{ padding: '8px 12px', borderRadius: 8, border: '1px solid #c7d2fe', background: '#fff', color: '#4f46e5', fontWeight: 700, fontSize: 12, cursor: cargando ? 'wait' : 'pointer' }}>
              {cargando ? 'Calculando…' : '↻ Actualizar'}
            </button>
            <button onClick={descargar} disabled={!filas.length}
              style={{ padding: '8px 12px', borderRadius: 8, border: 'none', background: filas.length ? '#16a34a' : '#cbd5e1', color: '#fff', fontWeight: 800, fontSize: 12, cursor: filas.length ? 'pointer' : 'default' }}>
              ⬇ Descargar Excel
            </button>
          </div>
        </div>

        {data?.avisos?.length > 0 && (
          <div style={{ padding: '10px 18px', background: '#fffbeb', borderBottom: '1px solid #fde68a' }}>
            {data.avisos.map((a, i) => <div key={i} style={{ fontSize: 12, color: '#92400e' }}>• {a}</div>)}
          </div>
        )}
        {data?.subtotales && (
          <div style={{ padding: '8px 18px', fontSize: 12, color: '#475569', borderBottom: '1px solid #f1f5f9' }}>
            Bancos: <b>{fmtCop(data.subtotales.bancos)}</b> · Efectivo y otros: <b>{fmtCop(data.subtotales.otros)}</b>
          </div>
        )}
        {error && <div style={{ padding: 16, color: '#b91c1c', fontSize: 13 }}>{error}</div>}
        {cargando && !data && (
          <div style={{ padding: 40, textAlign: 'center', color: '#64748b', fontSize: 13 }}>
            {cfg.pesado ? 'Calculando el ERI de cada mes… puede tardar hasta un minuto.' : 'Generando informe…'}
          </div>
        )}
        {data && !filas.length && !cargando && (
          <div style={{ padding: 30, textAlign: 'center', color: '#64748b', fontSize: 13 }}>Sin saldos para esta selección.</div>
        )}

        {filas.length > 0 && (
          <div style={{ overflowX: 'auto', maxHeight: 560, overflowY: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead style={{ position: 'sticky', top: 0, zIndex: 1 }}>
                <tr style={{ background: '#f8fafc' }}>
                  {cfg.columnas.map(c => (
                    <th key={c.key} style={{ textAlign: c.dinero || c.key === 'existencias' ? 'right' : 'left', padding: '9px 10px', color: '#475569', fontWeight: 700, whiteSpace: 'nowrap', borderBottom: '1px solid #e2e8f0' }}>{c.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {filas.map((f, i) => (
                  <tr key={i} style={{ borderTop: '1px solid #f1f5f9' }}>
                    {cfg.columnas.map(c => {
                      const v = f[c.key];
                      const vacio = (v === '' || v == null) && ['numeroDocumento', 'razonSocial', 'numeroCuenta'].includes(c.key);
                      return (
                        <td key={c.key} style={{
                          padding: '7px 10px', whiteSpace: c.key === 'documentos' ? 'normal' : 'nowrap', maxWidth: c.key === 'documentos' ? 260 : undefined,
                          textAlign: c.dinero || c.key === 'existencias' ? 'right' : 'left',
                          color: (typeof v === 'number' && v < 0) ? '#b91c1c' : vacio ? '#dc2626' : '#0f172a',
                          background: vacio ? '#fef2f2' : undefined, fontWeight: c.key === 'saldo' || c.key === 'total' || c.key === 'utilidadNeta' ? 700 : 400
                        }}>
                          {c.dinero ? fmtCop(v) : (vacio ? 'Falta' : (v ?? ''))}
                        </td>
                      );
                    })}
                  </tr>
                ))}
                {tipo === 'eri' && data.totales && (
                  <tr style={{ background: '#eef2ff', fontWeight: 800 }}>
                    {cfg.columnas.map(c => (
                      <td key={c.key} style={{ padding: '9px 10px', textAlign: c.dinero ? 'right' : 'left', whiteSpace: 'nowrap' }}>
                        {c.key === 'mesNombre' ? 'Total año' : fmtCop(data.totales[c.key])}
                      </td>
                    ))}
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
        {data && (
          <div style={{ padding: '8px 18px', fontSize: 11, color: '#94a3b8', borderTop: '1px solid #f1f5f9' }}>
            {filas.length} registro(s) · generado {haceCuanto(data.generadoEn)}
            {(tipo === 'cxc' || tipo === 'cxp') && ' · DV calculado con el algoritmo de la DIAN: verifícalo contra el RUT del tercero.'}
          </div>
        )}
      </div>
    </div>
  );
}
