// ============================================================
// Control360 — Módulo Comercial (Fase 3) — Frontend
// Ubicación: frontend/src/ModuloComercial.js
// ------------------------------------------------------------
// Vistas:
//   · Mi Día      → cola de llamadas priorizada + meta en vivo (vendedora y admin)
//   · Prospectos  → gestión, importación CSV, asignación (solo admin)
//   · Métricas    → desempeño por vendedora + motivos descarte (solo admin)
//
// ✅ TELEVENC (2026-07-06):
//   · TELEVENC-005: nueva cola 🔥 VENCIDOS del mes en Mi Día (prioridad sobre
//     reintentos y nuevos) + modal de llamada de RETENCIÓN que cuenta en meta
//   · TELEVENC-006: alerta "ya tuvo servicios este mes" con detalle de la
//     orden y sus equipos, para comparar antes de llamar
//   · TELEVENC-003: al capturar fecha de recarga en llamada se pide la
//     empresa facturadora — el prospecto pasa a la base de Vencimientos y
//     deja de salir en la cola de prospectos
//   · TELEVENC-004: si al convertir ya existe un cliente con el mismo
//     teléfono/NIT/nombre, la comercial DECIDE: usar el existente o crear
//     uno nuevo (cliente multiempresa / otra sede)
//
// Sin dependencias nuevas: importación por CSV (consistente con exportExcel.js)
// ============================================================

// ✅ FIX TEL-CO-001: enlaces de llamada con indicativo +57 (antes marcaban a Holanda)
import React, { useState, useEffect, useCallback } from 'react';

const API = process.env.REACT_APP_API_URL || 'http://localhost:5000/api';
// ✅ COMERCIAL-BASE-001: helpers de período de base ('2026-06' → 'JUN-26')
const MESES_ABREV = ['ENE','FEB','MAR','ABR','MAY','JUN','JUL','AGO','SEP','OCT','NOV','DIC'];
const labelPeriodo = (per) => {
  if (!per || per.length < 7) return per || '';
  const m = Number(per.slice(5, 7));
  return `${MESES_ABREV[m - 1] || '?'}-${per.slice(2, 4)}`;
};
const periodoActualCO = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 7);


const MOTIVOS_DESCARTE = [
  { value: 'precio',            label: 'Precio' },
  { value: 'ya_tiene_proveedor',label: 'Ya tiene proveedor' },
  { value: 'cerro',             label: 'Negocio cerró' },
  { value: 'no_aplica',         label: 'No necesita el servicio' },
  { value: 'otro',              label: 'Otro' },
];

const ETIQUETA_ESTADO = {
  NUEVO:          { txt: 'Nuevo',           bg: '#ede9fe', color: '#7c3aed' },
  EN_GESTION:     { txt: 'En gestión',      bg: '#dbeafe', color: '#1d4ed8' },
  REPROGRAMADO:   { txt: 'Reprogramado',    bg: '#fef3c7', color: '#b45309' },
  CONVERTIDO:     { txt: 'Convertido ✓',   bg: '#dcfce7', color: '#15803d' },
  DESCARTADO:     { txt: 'Descartado',      bg: '#fee2e2', color: '#b91c1c' },
  SIN_CONTACTO:   { txt: 'Sin contacto',    bg: '#f3f4f6', color: '#6b7280' },
  NUMERO_ERRADO:  { txt: '📵 Nº errado',   bg: '#fff7ed', color: '#c2410c' },
  // ✅ TELEVENC-003: informó su fecha → ya vive en la base de Vencimientos
  A_VENCIMIENTOS: { txt: '⏳ En vencimientos', bg: '#e0f2fe', color: '#0369a1' },
};

const authHeaders = () => ({
  'Content-Type': 'application/json',
  Authorization: `Bearer ${localStorage.getItem('token')}`,
});

const telBonito = (t) => {
  if (!t) return '';
  const s = String(t).replace(/^57/, '');
  return s.length === 10 ? `${s.slice(0,3)} ${s.slice(3,6)} ${s.slice(6)}` : s;
};

// ✅ TELEVENC-005: 'YYYY-MM-DD' → 'DD/MM/YY' para mostrar fechas vencidas
const fechaBonita = (f) => {
  if (!f || f.length < 10) return f || '';
  return `${f.slice(8, 10)}/${f.slice(5, 7)}/${f.slice(2, 4)}`;
};

export default function ModuloComercial({ user, onNavegar }) {
  const esAdmin = user?.role === 'admin';
  const [tab, setTab] = useState('midia');

  return (
    <div style={{ padding: 16, maxWidth: 1100, margin: '0 auto' }}>
      {/* Encabezado */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 14 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 20, fontWeight: 800, color: '#1a1a2e' }}>📞 Telemercadeo</h1>
          <div style={{ fontSize: 12, color: '#6b7280' }}>Pipeline comercial y gestión de llamadas</div>
        </div>
        {esAdmin && (
          <div style={{ display: 'flex', gap: 6, background: '#fff', padding: 4, borderRadius: 10, border: '1px solid #e5e7eb' }}>
            {[['midia','Mi Día'],['prospectos','Prospectos'],['metricas','Métricas']].map(([k, l]) => (
              <button key={k} onClick={() => setTab(k)} style={{
                border: 'none', borderRadius: 8, padding: '8px 14px', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                background: tab === k ? '#7c3aed' : 'transparent', color: tab === k ? '#fff' : '#6b7280',
              }}>{l}</button>
            ))}
          </div>
        )}
      </div>

      {tab === 'midia'      && <MiDia user={user} onNavegar={onNavegar} />}
      {tab === 'prospectos' && esAdmin && <Prospectos user={user} />}
      {tab === 'metricas'   && esAdmin && <Metricas user={user} />}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// VISTA 1 — MI DÍA (vendedora y admin)
// ════════════════════════════════════════════════════════════════════════════
function MiDia({ user, onNavegar }) {
  const [data, setData] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [prospectoActivo, setProspectoActivo] = useState(null); // abre modal
  // ✅ TELEVENC-005: cliente vencido activo (abre el modal de retención)
  const [vencidoActivo, setVencidoActivo] = useState(null);
  // Clientes que ya recargaron este mes — para mostrar alerta en la cola
  const [clientesRecargados, setClientesRecargados] = useState(new Set());
  // Ola 3: el comercial también crea prospectos (quedan asignados a él)
  const [mostrarNuevoP, setMostrarNuevoP] = useState(false);
  const [nuevoP, setNuevoP] = useState({ nombre: '', empresa: '', telefono: '', sucursal: '', notas: '' });
  const [agendaAbierta, setAgendaAbierta] = useState(false);
  // ✅ TELEVENC-TODOS-001: con Lucy activa la cola solo trae lo que ella
  // escaló. Este interruptor muestra TODOS los vencidos del tenant.
  const [verTodosVencidos, setVerTodosVencidos] = useState(false);
  // ✅ COM-BUSCAR-001: búsqueda contra toda la base, no solo la cola visible.
  // El caso de uso es el cliente que devuelve la llamada después de que se
  // marcó "no contestó" — ese ya salió de la cola y filtrar lo visible no lo
  // encuentra. Por eso la búsqueda va al servidor.
  const [busqueda, setBusqueda] = useState('');
  const [resultadoBusqueda, setResultadoBusqueda] = useState(null);
  const [buscando, setBuscando] = useState(false);

  const crearProspectoMiDia = async () => {
    if (!nuevoP.nombre || !nuevoP.telefono) return alert('Nombre y teléfono son requeridos');
    const res = await fetch(`${API}/comercial/prospectos`, {
      method: 'POST', headers: authHeaders(), body: JSON.stringify(nuevoP),
    });
    const json = await res.json();
    if (!res.ok) return alert(json.error || 'Error creando prospecto');
    setNuevoP({ nombre: '', empresa: '', telefono: '', sucursal: '', notas: '' });
    setMostrarNuevoP(false);
    cargar();
  };

  const cargar = useCallback(async () => {
    try {
      const mesActual = new Date(Date.now() - 5*3600*1000).toISOString().slice(0,7);
      const [res, vencRes] = await Promise.all([
        // ✅ TELEVENC-TODOS-001
        fetch(`${API}/comercial/mi-dia${verTodosVencidos ? '?todos=1' : ''}`, { headers: authHeaders() }),
        fetch(`${API}/vencimientos?mesServicio=${mesActual}`, { headers: authHeaders() }),
      ]);
      const json = await res.json();
      setData(json);
      // Construir set de clienteIds que ya recargaron este mes
      if (vencRes.ok) {
        const venc = await vencRes.json();
        const ids = new Set((Array.isArray(venc) ? venc : [])
          .filter(v => v.origenDato === 'orden' || v.mesServicio === mesActual)
          .map(v => v.clienteId).filter(Boolean));
        setClientesRecargados(ids);
      }
    } catch (e) { console.error(e); }
    setCargando(false);
  }, [verTodosVencidos]); // ✅ TELEVENC-TODOS-001: recarga al cambiar el interruptor

  // ✅ COMERCIAL-BASE-001: filtro por período de base (vista, no borra nada)
  const [filtroPeriodo, setFiltroPeriodo] = useState('todos');

  useEffect(() => { cargar(); }, [cargar]);

  // ✅ COM-BUSCAR-001: se espera 400 ms desde la última tecla antes de consultar.
  // Sin esto, escribir "MISCELANEA" dispara 10 consultas y llegan desordenadas.
  useEffect(() => {
    const q = busqueda.trim();
    if (q.length < 3) { setResultadoBusqueda(null); setBuscando(false); return; }
    setBuscando(true);
    let vigente = true;
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`${API}/comercial/buscar?q=${encodeURIComponent(q)}`, { headers: authHeaders() });
        const json = await res.json();
        if (vigente) setResultadoBusqueda(res.ok ? json : { vencidos: [], prospectos: [], error: json.error });
      } catch (e) {
        if (vigente) setResultadoBusqueda({ vencidos: [], prospectos: [], error: 'No se pudo buscar' });
      }
      if (vigente) setBuscando(false);
    }, 400);
    return () => { vigente = false; clearTimeout(t); };
  }, [busqueda]);

  if (cargando) return <div style={{ padding: 40, textAlign: 'center', color: '#9ca3af' }}>Cargando tu día...</div>;
  if (!data) return <div style={{ padding: 40, textAlign: 'center', color: '#b91c1c' }}>No se pudo cargar. Intenta de nuevo.</div>;

  const { cola = {}, meta = {}, totalPendientes = 0 } = data;

  // ✅ COMERCIAL-BASE-001: períodos presentes en la cola + filtro de vista
  // ✅ TELEVENC-005: la cola de vencidos también aporta sus períodos
  const todosPeriodos = [...new Set(
    [...(cola.reprogramados || []), ...(cola.vencidos || []), ...(cola.reintentos || []), ...(cola.nuevos || [])]
      .map(p => p.basePeriodo).filter(Boolean)
  )].sort();
  const filtrarPeriodo = (lista = []) =>
    filtroPeriodo === 'todos' ? lista : lista.filter(p => p.basePeriodo === filtroPeriodo);

  return (
    <div>
      {/* ✅ COM-MARCADOR-001: cabecera con esfuerzo (llamadas) y resultado
          (órdenes y pesos) juntos. Ver solo llamadas hacía ver como día
          cumplido una jornada de 200 llamadas y cero ventas. */}
      <CabeceraMiDia meta={meta} marcador={data.marcador} nombre={user?.nombre || user?.email} />

      {/* ✅ COM-BUSCAR-001: buscador por nombre o teléfono contra TODA la base */}
      <BuscadorCliente
        valor={busqueda} onCambio={setBusqueda} buscando={buscando}
        resultado={resultadoBusqueda}
        onLlamarVencido={setVencidoActivo} onLlamarProspecto={setProspectoActivo}
      />

      {totalPendientes === 0 && (
        <div style={{ background: '#fff', borderRadius: 14, padding: 40, textAlign: 'center', border: '1px solid #e5e7eb' }}>
          <div style={{ fontSize: 36 }}>✅</div>
          <div style={{ fontWeight: 700, color: '#1a1a2e', marginTop: 6 }}>No tienes llamadas pendientes</div>
          <div style={{ fontSize: 12, color: '#6b7280', marginTop: 4 }}>Pídele al administrador que cargue o te asigne prospectos.</div>
        </div>
      )}

      {/* Ola 3: botón Nuevo prospecto + Ventas de hoy */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 10 }}>
        <button onClick={() => setMostrarNuevoP(true)} style={{ border: 'none', borderRadius: 10, padding: '10px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer', background: '#7c3aed', color: '#fff' }}>
          ➕ Nuevo prospecto
        </button>
      </div>

      {(data.ventasHoy || []).length > 0 && (
        <div style={{ background: '#f0fdf4', border: '1px solid #86efac', borderRadius: 14, padding: '14px 16px', marginBottom: 16 }}>
          <div style={{ fontWeight: 800, fontSize: 14, color: '#15803d', marginBottom: 8 }}>🎉 Ventas de hoy ({data.ventasHoy.length})</div>
          {data.ventasHoy.map(v => (
            <div key={v.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '6px 0', borderBottom: '1px solid #dcfce7', fontSize: 13 }}>
              <span style={{ fontWeight: 700, color: '#1a1a2e' }}>{v.nombre}</span>
              <span style={{ color: '#15803d', fontWeight: 700, fontSize: 12 }}>Cliente creado ✓</span>
            </div>
          ))}
        </div>
      )}

      {/* ✅ COMERCIAL-BASE-001: filtro por mes de base — para trabajar una base a la vez */}
      {todosPeriodos.length > 1 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: '#6b7280' }}>📅 Base:</span>
          {['todos', ...todosPeriodos].map(per => (
            <button key={per} onClick={() => setFiltroPeriodo(per)} style={{
              border: filtroPeriodo === per ? '2px solid #7c3aed' : '1px solid #d1d5db',
              background: filtroPeriodo === per ? '#f5f3ff' : '#fff',
              color: filtroPeriodo === per ? '#5b21b6' : '#374151',
              borderRadius: 99, padding: '5px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer',
            }}>{per === 'todos' ? 'Todas' : labelPeriodo(per)}</button>
          ))}
        </div>
      )}

      <Seccion titulo="⏰ Reprogramadas para hoy" sub="Te pidieron que llamaras — respeta la hora acordada" lista={filtrarPeriodo(cola.reprogramados)} conHora
        onLlamar={setProspectoActivo} clientesRecargados={clientesRecargados} />

      {/* ✅ TELEVENC-005: VENCIDOS del mes — PRIORIDAD sobre reintentos y nuevos.
          Son clientes con recarga vencida: retención, plata casi segura. */}
      <SeccionVencidos lista={filtrarPeriodo(cola.vencidos)} onLlamar={setVencidoActivo} onRefrescar={cargar} esAdmin={user?.role === 'admin'} />

      {/* ✅ TELEVENC-TODOS-001: con Lucy activa la cola de vencidos solo trae
          los que ella escaló. Este interruptor deja ver TODOS — útil cuando la
          cola sale vacía pero sí hay clientes con recarga vencida. */}
      <div style={{ marginBottom: 18, marginTop: (cola.vencidos || []).length ? -6 : 0 }}>
        <button onClick={() => { setCargando(true); setVerTodosVencidos(v => !v); }} style={{
          border: `1px solid ${verTodosVencidos ? '#fca5a5' : '#e2e8f0'}`,
          background: verTodosVencidos ? '#fef2f2' : '#f8fafc',
          color: verTodosVencidos ? '#b91c1c' : '#64748b',
          borderRadius: 9, padding: '7px 13px', fontSize: 12, fontWeight: 700, cursor: 'pointer',
        }}>
          {verTodosVencidos ? '👁️ Viendo TODOS los vencidos — volver a la cola normal' : '👁️ Ver todos los vencidos (no solo los que Lucy escaló)'}
        </button>
        {verTodosVencidos && (
          <div style={{ fontSize: 11, color: '#9ca3af', marginTop: 4 }}>
            Incluye clientes que Lucy todavía está gestionando y los que vencen este mes. Verifica antes de llamar para no duplicar contacto.
          </div>
        )}

        {/* ✅ TELEVENC-DIAG-002 (2026-08-06): antes este recuadro SOLO aparecía
            con la cola vacía. El caso real que se nos escapó es el intermedio:
            el módulo Vencimientos mostraba 103 clientes del mes y Telemercadeo
            16 tarjetas, sin decir en ninguna parte dónde estaban los otros 87.
            Una cola corta sin explicación se lee como "ya no hay a quién
            llamar", que es justo lo contrario de lo que pasa. Ahora se muestra
            siempre que haya pendientes fuera de la cola, con o sin tarjetas. */}
        {data.diagVencidos && data.diagVencidos.totalPendientes > (data.diagVencidos.enCola || 0) && (
          <div style={{
            marginTop: 8, background: '#f8fafc', border: '1px solid #e2e8f0',
            borderRadius: 9, padding: '10px 12px', fontSize: 11.5, color: '#475569',
          }}>
            <div style={{ fontWeight: 800, color: '#334155', marginBottom: 4 }}>
              {/* OJO con los números: `totalPendientes` y `enCola` cuentan
                  EQUIPOS; las tarjetas de arriba son CLIENTES (un cliente puede
                  traer varios equipos). Por eso el texto habla de equipos y no
                  dice "X de Y tarjetas", que sería comparar peras con manzanas. */}
              {(cola.vencidos || []).length
                ? `De ${data.diagVencidos.totalPendientes} equipos pendientes, hoy entraron ${data.diagVencidos.enCola} a la cola. El resto quedó fuera porque:`
                : `Tienes ${data.diagVencidos.totalPendientes} equipo(s) pendiente(s), pero ninguno entró a la cola de hoy:`}
            </div>
            {data.diagVencidos.aunNoVencen > 0 && <div>· {data.diagVencidos.aunNoVencen} todavía no llegan a su fecha de vencimiento</div>}
            {data.diagVencidos.filtradosPorLucy > 0 && <div>· {data.diagVencidos.filtradosPorLucy} los está gestionando Lucy — activa «Ver todos» para llamarlos igual</div>}
            {data.diagVencidos.agendadosAFuturo > 0 && <div>· {data.diagVencidos.agendadosAFuturo} tienen llamada agendada o compromiso de visita a futuro</div>}
            {data.diagVencidos.sinContacto > 0 && <div>· {data.diagVencidos.sinContacto} agotaron los 3 intentos sin lograr contacto</div>}
            {data.diagVencidos.sinFecha > 0 && <div>· {data.diagVencidos.sinFecha} no tienen fecha de vencimiento registrada</div>}
            {data.diagVencidos.rescatados > 0 && <div>· {data.diagVencidos.rescatados} entraron por antigüedad aunque Lucy no los escaló</div>}
          </div>
        )}
      </div>

      <Seccion titulo="🔁 Reintentos" sub="No contestaron antes — nuevo intento hoy" lista={filtrarPeriodo(cola.reintentos)}
        onLlamar={setProspectoActivo} clientesRecargados={clientesRecargados} />
      <Seccion titulo="🆕 Prospectos nuevos" sub="Primera llamada" lista={filtrarPeriodo(cola.nuevos)}
        onLlamar={setProspectoActivo} clientesRecargados={clientesRecargados} />

      {/* Ola 3: agenda de llamadas futuras — para que "el martes 9am" no se
          sienta perdido: vive aquí hasta que llegue su día. */}
      {(data.agendaProxima || []).length > 0 && (
        <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 14, padding: '14px 16px', marginTop: 4 }}>
          <button onClick={() => setAgendaAbierta(a => !a)} style={{ border: 'none', background: 'transparent', cursor: 'pointer', padding: 0, width: '100%', textAlign: 'left' }}>
            <span style={{ fontWeight: 800, fontSize: 14, color: '#1a1a2e' }}>📅 Agenda próxima ({data.agendaProxima.length})</span>
            <span style={{ fontSize: 12, color: '#6b7280', marginLeft: 8 }}>llamadas programadas para los próximos días {agendaAbierta ? '▲' : '▼'}</span>
          </button>
          {agendaAbierta && data.agendaProxima.map(a => (
            <div key={a.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '10px 0', borderBottom: '1px solid #f3f4f6', fontSize: 13, flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <span style={{ fontWeight: 700, color: '#1a1a2e' }}>{a.nombre}</span>
                {a.empresa && <span style={{ color: '#9ca3af', fontSize: 12 }}> · {a.empresa}</span>}
                {a.notas && <div style={{ color: '#9ca3af', fontSize: 11, marginTop: 2 }}>📝 {a.notas}</div>}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                <span style={{ fontWeight: 700, color: '#b45309', fontSize: 12, whiteSpace: 'nowrap' }}>{a.fecha}{a.hora ? ` · ${a.hora}` : ''}</span>
                <button onClick={() => setProspectoActivo(a)} style={{
                  border: 'none', borderRadius: 8, padding: '6px 12px',
                  background: '#7c3aed', color: '#fff', fontWeight: 800, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
                }}>☎ Registrar</button>
              </div>
            </div>
          ))}
        </div>
      )}

      {mostrarNuevoP && (
        <div onClick={() => setMostrarNuevoP(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 400, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 480, padding: '18px 18px 24px' }}>
            <div style={{ fontWeight: 800, fontSize: 16, color: '#1a1a2e', marginBottom: 12 }}>➕ Nuevo prospecto</div>
            {[['nombre', 'Nombre *'], ['empresa', 'Empresa'], ['telefono', 'Teléfono *'], ['sucursal', 'Sucursal'], ['notas', 'Notas']].map(([k, l]) => (
              <input key={k} value={nuevoP[k]} onChange={e => setNuevoP(s => ({ ...s, [k]: e.target.value }))} placeholder={l}
                style={{ width: '100%', padding: '10px 11px', borderRadius: 8, border: '1px solid #d1d5db', fontSize: 13, boxSizing: 'border-box', marginBottom: 8 }} />
            ))}
            <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
              <button onClick={() => setMostrarNuevoP(false)} style={{ flex: 1, border: 'none', borderRadius: 10, padding: '12px', fontWeight: 700, cursor: 'pointer', background: '#f3f4f6', color: '#374151' }}>Cancelar</button>
              <button onClick={crearProspectoMiDia} style={{ flex: 1, border: 'none', borderRadius: 10, padding: '12px', fontWeight: 700, cursor: 'pointer', background: '#7c3aed', color: '#fff' }}>Guardar — queda a mi nombre</button>
            </div>
          </div>
        </div>
      )}

      {prospectoActivo && (
        <ModalLlamada prospecto={prospectoActivo} onCerrar={(huboCambio) => {
          setProspectoActivo(null);
          if (huboCambio) cargar();
        }} onCrearOrden={(cli) => {
          // Cliente recién convertido → orden de servicio sin salir a buscarlo.
          sessionStorage.setItem('c360_orden_prefill', JSON.stringify(cli));
          if (onNavegar) onNavegar('ordenes');
        }} />
      )}

      {/* ✅ TELEVENC-005: modal de llamada de RETENCIÓN (cliente vencido) */}
      {vencidoActivo && (
        <ModalLlamadaVencido vencido={vencidoActivo} onCerrar={(huboCambio) => {
          setVencidoActivo(null);
          if (huboCambio) cargar();
        }} onCrearOrden={(cli) => {
          sessionStorage.setItem('c360_orden_prefill', JSON.stringify(cli));
          if (onNavegar) onNavegar('ordenes');
        }} />
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// ✅ COM-MARCADOR-001 (2026-08-06) — CABECERA DE MI DÍA
// ────────────────────────────────────────────────────────────────────────────
// Tres anillos: llamadas (esfuerzo), órdenes y pesos (resultado). Antes solo
// existía la barra de llamadas, y eso premiaba la actividad sin mirar la venta.
//
// Sobre los mensajes: son de aliento, no de presión. La frase se elige por
// tramo de avance y se rota con una semilla que cambia cada media hora — así
// no es la misma frase toda la mañana, pero tampoco cambia en cada clic (que
// se siente errático y le quita credibilidad). Si no hay metas configuradas la
// cabecera se muestra igual, en modo informativo.
// ════════════════════════════════════════════════════════════════════════════
const FRASES = {
  // < 25 %
  arranque: [
    'Arranca el día. La primera llamada es la que cuesta.',
    'Cada número de esta lista es un cliente que ya te compró antes.',
    'Hoy es una página en blanco. Vamos a llenarla.',
    'No necesitás que te digan que sí todos: con unos pocos alcanza.',
  ],
  // 25 – 59 %
  medio: [
    'Vas tomando ritmo. Seguí así.',
    'Ya tenés medio camino andado.',
    'Buen avance. El que sigue puede ser el que acepte.',
    'Cada llamada te acerca. Vas bien.',
  ],
  // 60 – 99 %
  recta: [
    'Estás en la recta final, falta poquito.',
    'Ya casi. Ese último tramo es el que más pesa y lo estás haciendo.',
    'Falta menos de lo que ya hiciste.',
    'Un empujón más y queda cerrado.',
  ],
  // >= 100 %
  cumplida: [
    '¡Meta cumplida! Todo lo que venga ahora es ganancia.',
    'Lo lograste. Cada llamada extra es tuya.',
    'Meta lista. Gran trabajo hoy.',
    'Cerraste la meta. Que se note en la venta también.',
  ],
};

function fraseDelMomento(pct) {
  const grupo = pct >= 100 ? FRASES.cumplida : pct >= 60 ? FRASES.recta : pct >= 25 ? FRASES.medio : FRASES.arranque;
  // Semilla por media hora: la frase rota sola, pero no baila en cada render.
  const bloque = Math.floor(Date.now() / (30 * 60 * 1000));
  return grupo[bloque % grupo.length];
}

const pesos = (n) => '$' + Math.round(Number(n) || 0).toLocaleString('es-CO');

// Anillo de progreso en SVG puro — sin librerías nuevas en el bundle.
function Anillo({ pct, color, icono, valor, sub, etiqueta }) {
  const p = Math.max(0, Math.min(pct ?? 0, 100));
  const R = 30, C = 2 * Math.PI * R;
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 168 }}>
      <div style={{ position: 'relative', width: 72, height: 72, flexShrink: 0 }}>
        <svg width="72" height="72" style={{ transform: 'rotate(-90deg)' }}>
          <circle cx="36" cy="36" r={R} fill="none" stroke="rgba(255,255,255,0.16)" strokeWidth="7" />
          <circle cx="36" cy="36" r={R} fill="none" stroke={color} strokeWidth="7" strokeLinecap="round"
            strokeDasharray={C} strokeDashoffset={C - (C * p) / 100}
            style={{ transition: 'stroke-dashoffset .6s ease' }} />
        </svg>
        <div style={{
          position: 'absolute', inset: 0, display: 'flex', alignItems: 'center',
          justifyContent: 'center', fontSize: 18,
        }}>{icono}</div>
      </div>
      <div style={{ minWidth: 0 }}>
        <div style={{ fontSize: 10.5, fontWeight: 700, opacity: 0.65, letterSpacing: 0.3, textTransform: 'uppercase' }}>{etiqueta}</div>
        <div style={{ fontSize: 19, fontWeight: 900, lineHeight: 1.15 }}>{valor}</div>
        <div style={{ fontSize: 11, opacity: 0.7 }}>{sub}</div>
      </div>
    </div>
  );
}

function CabeceraMiDia({ meta = {}, marcador, nombre }) {
  const m = marcador || { global: { vendido: 0, ordenes: 0 }, mio: { vendido: 0, ordenes: 0, deTelemercadeo: 0, ordenesTelemercadeo: 0 }, meta: {} };
  const metaOrd = m.meta?.ordenes || 0;
  const metaVta = m.meta?.venta || 0;

  const pctLlam = meta.objetivo > 0 ? Math.round((meta.realizadas / meta.objetivo) * 100) : 0;
  const pctOrd  = metaOrd > 0 ? Math.round((m.mio.ordenes / metaOrd) * 100) : 0;
  const pctVta  = metaVta > 0 ? Math.round((m.mio.vendido / metaVta) * 100) : 0;

  // El avance del día es el promedio de las metas QUE EXISTEN. Si solo hay
  // meta de llamadas, no se castiga por unas metas de venta que nadie configuró.
  const activos = [
    meta.objetivo > 0 ? Math.min(pctLlam, 100) : null,
    metaOrd > 0 ? Math.min(pctOrd, 100) : null,
    metaVta > 0 ? Math.min(pctVta, 100) : null,
  ].filter(v => v !== null);
  const avance = activos.length ? Math.round(activos.reduce((a, b) => a + b, 0) / activos.length) : 0;

  const sinMetas = !meta.objetivo && !metaOrd && !metaVta;

  // Cuánto del total del día puso esta persona — el dato que hace que se sienta
  // parte de un equipo y no una lista de llamadas suelta.
  const pctDelEquipo = m.global.vendido > 0 ? Math.round((m.mio.vendido / m.global.vendido) * 100) : 0;

  return (
    <div style={{
      background: 'linear-gradient(135deg,#1e1b4b 0%,#312e81 55%,#4c1d95 100%)',
      borderRadius: 18, padding: '18px 20px', color: '#fff', marginBottom: 16,
      boxShadow: '0 10px 30px -12px rgba(49,46,129,0.65)',
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', flexWrap: 'wrap', gap: 8, marginBottom: 14 }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 900 }}>
            {nombre ? `Hola, ${String(nombre).split(' ')[0]}` : 'Tu día'}
          </div>
          <div style={{ fontSize: 11.5, opacity: 0.72 }}>{fraseDelMomento(avance)}</div>
        </div>
        {!sinMetas && (
          <div style={{ textAlign: 'right' }}>
            <div style={{ fontSize: 26, fontWeight: 900, lineHeight: 1 }}>{avance}%</div>
            <div style={{ fontSize: 10.5, opacity: 0.7 }}>avance del día</div>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap', marginBottom: 14 }}>
        <Anillo
          etiqueta="Llamadas" icono="☎️" color={pctLlam >= 100 ? '#4ade80' : '#a78bfa'} pct={pctLlam}
          valor={meta.objetivo > 0 ? `${meta.realizadas} / ${meta.objetivo}` : String(meta.realizadas || 0)}
          sub={meta.objetivo > 0
            ? (pctLlam >= 100 ? 'meta cumplida' : `faltan ${Math.max(meta.objetivo - meta.realizadas, 0)}`)
            : 'sin meta configurada'}
        />
        <Anillo
          etiqueta="Órdenes" icono="🧾" color={pctOrd >= 100 ? '#4ade80' : '#38bdf8'} pct={pctOrd}
          valor={metaOrd > 0 ? `${m.mio.ordenes} / ${metaOrd}` : String(m.mio.ordenes)}
          sub={metaOrd > 0
            ? (pctOrd >= 100 ? 'meta cumplida' : `faltan ${Math.max(metaOrd - m.mio.ordenes, 0)}`)
            : 'sin meta configurada'}
        />
        <Anillo
          etiqueta="Vendido hoy" icono="💰" color={pctVta >= 100 ? '#4ade80' : '#fbbf24'} pct={pctVta}
          valor={pesos(m.mio.vendido)}
          sub={metaVta > 0
            ? (pctVta >= 100 ? 'meta cumplida' : `faltan ${pesos(Math.max(metaVta - m.mio.vendido, 0))}`)
            : 'sin meta configurada'}
        />
      </div>

      {/* Burbuja equipo vs persona. Se muestra solo si hubo venta: un "$0 de $0"
          a primera hora desanima sin aportar nada. */}
      {m.global.vendido > 0 && (
        <div style={{
          background: 'rgba(255,255,255,0.1)', border: '1px solid rgba(255,255,255,0.16)',
          borderRadius: 13, padding: '11px 14px',
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <div style={{ fontSize: 12 }}>
              <span style={{ opacity: 0.72 }}>La empresa vendió hoy </span>
              <b>{pesos(m.global.vendido)}</b>
              <span style={{ opacity: 0.72 }}> en {m.global.ordenes} {m.global.ordenes === 1 ? 'orden' : 'órdenes'}</span>
            </div>
            <div style={{ fontSize: 12 }}>
              <span style={{ opacity: 0.72 }}>Tuyo: </span>
              <b style={{ color: '#fbbf24' }}>{pesos(m.mio.vendido)}</b>
              <span style={{ opacity: 0.72 }}> ({pctDelEquipo}% del día · {m.mio.ordenes} {m.mio.ordenes === 1 ? 'orden' : 'órdenes'})</span>
            </div>
          </div>
          <div style={{ background: 'rgba(255,255,255,0.14)', borderRadius: 99, height: 7, overflow: 'hidden', marginTop: 9 }}>
            <div style={{ width: `${Math.min(pctDelEquipo, 100)}%`, height: '100%', borderRadius: 99, background: '#fbbf24', transition: 'width .5s' }} />
          </div>
          {m.mio.deTelemercadeo > 0 && (
            <div style={{ fontSize: 11, opacity: 0.78, marginTop: 7 }}>
              📞 {pesos(m.mio.deTelemercadeo)} salieron de tus llamadas de hoy
              {m.mio.ordenesTelemercadeo > 0 && ` (${m.mio.ordenesTelemercadeo} ${m.mio.ordenesTelemercadeo === 1 ? 'orden' : 'órdenes'})`}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// ✅ COM-BUSCAR-001 — BUSCADOR POR NOMBRE O TELÉFONO
// ────────────────────────────────────────────────────────────────────────────
// Busca contra TODA la base, no contra la cola visible. Es la diferencia entre
// que funcione y que no: el cliente que devuelve la llamada después de un "no
// contestó" ya NO está en la cola, y ese es justamente el que hay que atender.
// Cada resultado dice por qué no estaba en la cola, para no repetir contacto.
// ════════════════════════════════════════════════════════════════════════════
function BuscadorCliente({ valor, onCambio, buscando, resultado, onLlamarVencido, onLlamarProspecto }) {
  const hay = resultado && ((resultado.vencidos || []).length || (resultado.prospectos || []).length);
  const buscoYNoHay = resultado && !hay && valor.trim().length >= 3 && !buscando;

  return (
    <div style={{ marginBottom: 14 }}>
      <div style={{ position: 'relative' }}>
        <input
          value={valor}
          onChange={e => onCambio(e.target.value)}
          placeholder="🔎 Buscar cliente por nombre o teléfono (te devolvió la llamada)"
          style={{
            width: '100%', boxSizing: 'border-box', border: '1px solid #d1d5db',
            borderRadius: 12, padding: '11px 38px 11px 14px', fontSize: 13.5,
            outline: 'none', background: '#fff',
          }}
        />
        {valor && (
          <button onClick={() => onCambio('')} title="Limpiar" style={{
            position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)',
            border: 'none', background: 'transparent', cursor: 'pointer', color: '#9ca3af', fontSize: 16,
          }}>✕</button>
        )}
      </div>

      {valor.trim().length > 0 && valor.trim().length < 3 && (
        <div style={{ fontSize: 11.5, color: '#9ca3af', marginTop: 5 }}>Escribí al menos 3 caracteres.</div>
      )}
      {buscando && <div style={{ fontSize: 11.5, color: '#9ca3af', marginTop: 5 }}>Buscando…</div>}
      {buscoYNoHay && (
        <div style={{ fontSize: 12, color: '#6b7280', marginTop: 6, background: '#f9fafb', border: '1px solid #e5e7eb', borderRadius: 10, padding: '9px 12px' }}>
          Sin resultados para «{valor.trim()}». Probá con menos letras, o con los últimos dígitos del teléfono.
        </div>
      )}

      {hay ? (
        <div style={{ marginTop: 8, background: '#fff', border: '1px solid #e5e7eb', borderRadius: 13, padding: '10px 12px' }}>
          <div style={{ fontSize: 11.5, fontWeight: 800, color: '#6b7280', marginBottom: 7 }}>
            Resultados fuera de la cola — podés registrar la llamada igual
          </div>

          {(resultado.vencidos || []).map(v => (
            <div key={v.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '9px 0', borderBottom: '1px solid #f3f4f6', flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 800, fontSize: 13.5, color: '#1a1a2e' }}>
                  {v.nombre} <span style={{ fontSize: 11, fontWeight: 700, color: '#b91c1c', background: '#fef2f2', borderRadius: 6, padding: '1px 6px', marginLeft: 4 }}>vencimiento</span>
                </div>
                <div style={{ fontSize: 12, color: '#6b7280' }}>
                  {v.telefono || 'sin teléfono'} · {v.totalEquipos} equipo(s) · vence {v.fechaMasAntigua}
                </div>
                {v.fueraDeCola && (
                  <div style={{ fontSize: 11, color: '#b45309', marginTop: 2 }}>⚠️ No está en la cola: {v.fueraDeCola}</div>
                )}
              </div>
              <button onClick={() => onLlamarVencido(v)} style={{
                border: 'none', borderRadius: 9, padding: '8px 14px', background: '#b91c1c',
                color: '#fff', fontWeight: 800, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
              }}>☎ Registrar llamada</button>
            </div>
          ))}

          {(resultado.prospectos || []).map(p => (
            <div key={p.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, padding: '9px 0', borderBottom: '1px solid #f3f4f6', flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <div style={{ fontWeight: 800, fontSize: 13.5, color: '#1a1a2e' }}>
                  {p.nombre} <span style={{ fontSize: 11, fontWeight: 700, color: '#5b21b6', background: '#f5f3ff', borderRadius: 6, padding: '1px 6px', marginLeft: 4 }}>prospecto</span>
                </div>
                <div style={{ fontSize: 12, color: '#6b7280' }}>
                  {p.telefono || 'sin teléfono'}{p.empresa ? ` · ${p.empresa}` : ''} · {p.estado}
                </div>
              </div>
              <button onClick={() => onLlamarProspecto(p)} style={{
                border: 'none', borderRadius: 9, padding: '8px 14px', background: '#7c3aed',
                color: '#fff', fontWeight: 800, fontSize: 12, cursor: 'pointer', whiteSpace: 'nowrap',
              }}>☎ Registrar llamada</button>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Seccion({ titulo, sub, lista = [], conHora, onLlamar, clientesRecargados = new Set() }) {
  if (!lista.length) return null;
  return (
    <div style={{ marginBottom: 18 }}>
      <div style={{ marginBottom: 8 }}>
        <span style={{ fontSize: 14, fontWeight: 800, color: '#1a1a2e' }}>{titulo}</span>
        <span style={{ fontSize: 12, fontWeight: 700, color: '#7c3aed', marginLeft: 8 }}>{lista.length}</span>
        <div style={{ fontSize: 11, color: '#9ca3af' }}>{sub}</div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(280px, 1fr))', gap: 10 }}>
        {lista.map(p => {
          const yaRecargo = p.clienteId && clientesRecargados.has(p.clienteId);
          return (
          <div key={p.id} style={{ background: '#fff', borderRadius: 12, border: `1px solid ${yaRecargo ? '#fbbf24' : '#e5e7eb'}`, padding: '12px 14px' }}>
            {/* Alerta si ya recargó este mes */}
            {yaRecargo && (
              <div style={{ background: '#fef3c7', color: '#92400e', borderRadius: 8, padding: '6px 10px', fontSize: 11.5, fontWeight: 700, marginBottom: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
                ⚠️ Este cliente ya realizó una recarga este mes — verifica antes de llamar
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 14, color: '#1a1a2e', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.nombre}</div>
                {p.empresa && <div style={{ fontSize: 11, color: '#6b7280' }}>{p.empresa}</div>}
              </div>
              <div style={{ display: 'flex', gap: 6, flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                {/* ✅ COMERCIAL-BASE-001: mes de la base — ámbar si es base atrasada */}
                {p.basePeriodo && (
                  <span style={{
                    background: p.basePeriodo < periodoActualCO() ? '#fef3c7' : '#f3f4f6',
                    color: p.basePeriodo < periodoActualCO() ? '#b45309' : '#6b7280',
                    fontWeight: 800, fontSize: 11, padding: '3px 8px', borderRadius: 8,
                  }}>📅 {labelPeriodo(p.basePeriodo)}</span>
                )}
                {conHora && p.proximaLlamada?.hora && (
                  <span style={{ background: '#fef3c7', color: '#b45309', fontWeight: 800, fontSize: 12, padding: '3px 9px', borderRadius: 8 }}>
                    🕒 {p.proximaLlamada.hora}
                  </span>
                )}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              <a href={`tel:+57${String(p.telefono || '').replace(/^57/, '')}`} style={{ fontSize: 13, fontWeight: 700, color: '#7c3aed', textDecoration: 'none' }}>
                📱 {telBonito(p.telefono)}
              </a>
              {p.sucursal && <span style={{ fontSize: 11, color: '#9ca3af' }}>📍 {p.sucursal}</span>}
              {/* ✅ TELEMERCADEO-EQUIPOS: equipo reportado visible sin abrir el prospecto */}
              {(p.equipoReportado || p.equipo) && (
                <span style={{ fontSize: 11, fontWeight: 700, color: '#7c3aed', background: '#f5f3ff', padding: '2px 8px', borderRadius: 8 }}>
                  🧯 {p.equipoReportado || p.equipo}
                </span>
              )}
              {/* ✅ DUP-002: teléfono importado con formato dudoso — a corregir en gestión */}
              {p.telefonoPorVerificar && (
                <span style={{ fontSize: 10, fontWeight: 700, color: '#c2410c', background: '#fff7ed', padding: '2px 8px', borderRadius: 8, border: '1px solid #fed7aa' }}>
                  ☎️ por verificar
                </span>
              )}
              {(p.totalLlamadas || 0) > 0 && <span style={{ fontSize: 10, color: '#9ca3af' }}>({p.totalLlamadas} llamada{p.totalLlamadas > 1 ? 's' : ''} previas)</span>}
            </div>
            {p.notas && <div style={{ fontSize: 11, color: '#6b7280', marginTop: 6, background: '#f9fafb', borderRadius: 6, padding: '5px 8px' }}>📝 {p.notas}</div>}
            {p.notasUltimaLlamada && (
              <div style={{ fontSize: 11, color: '#7c3aed', marginTop: 4, background: '#f5f3ff', borderRadius: 6, padding: '5px 8px', borderLeft: '3px solid #7c3aed' }}>
                💬 Última llamada: {p.notasUltimaLlamada}
              </div>
            )}
            <button onClick={() => onLlamar(p)} style={{
              marginTop: 10, width: '100%', border: 'none', borderRadius: 9, padding: '9px 0',
              background: yaRecargo ? '#f59e0b' : '#7c3aed', color: '#fff', fontWeight: 800, fontSize: 13, cursor: 'pointer',
            }}>
              ☎ Registrar llamada
            </button>
          </div>
          );
        })}
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// ✅ TELEVENC-005 — SECCIÓN VENCIDOS DEL MES (retención)
// Una tarjeta por CLIENTE con sus equipos vencidos. La fuente de verdad es la
// colección `vencimientos` — aquí NO se duplican datos en prospectos.
// ════════════════════════════════════════════════════════════════════════════
// ✅ VENC-CICLO-003 — Acciones rápidas sobre la tarjeta.
// El modal de llamada sigue siendo el camino completo (notas, equipos, fecha),
// pero para los tres casos más frecuentes obligar a abrirlo es fricción pura:
// el asesor ya SABE que el cliente vino, o que no vuelve. Un clic y listo.
// ✅ TELEVENC-NUEVAFECHA-001: meses para "próxima recarga" (hora Colombia)
const MESES_ES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const mesActualCO = () => new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 7);
const sumarMesesYM = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
};
const nombreMesYM = (ym) => {
  if (!/^\d{4}-\d{2}$/.test(ym || '')) return ym || '';
  const [y, m] = ym.split('-').map(Number);
  return `${MESES_ES[m - 1]} ${y}`;
};
// Del mes siguiente al actual hasta 24 meses adelante (mismo tope del servidor)
const opcionesProximaRecarga = () => {
  const base = mesActualCO();
  return Array.from({ length: 24 }, (_, i) => sumarMesesYM(base, i + 1));
};

function AccionesRapidasVencido({ vencido, onHecho }) {
  const [ocupado, setOcupado] = useState(null);
  const [error, setError] = useState(null);

  const ejecutar = async (accion) => {
    const cfg = {
      // ✅ TELEVENC-NUEVAFECHA-001: ya no se pierde el cliente — pasa al mismo mes del año siguiente
      ya_vino:   { resultado: 'ya_recargo', confirm: `¿Marcar que ${vencido.nombre} ya recargó este mes? Su próximo vencimiento queda en ${nombreMesYM(sumarMesesYM(mesActualCO(), 12))}. Si recargó en otro mes, usa "Registrar llamada" para elegirlo.` },
      no_vuelve: { resultado: 'no_interesa', confirm: `¿Marcar que ${vencido.nombre} ya no es cliente? Deja de aparecer en campañas.`, motivo: 'Marcado desde telemercadeo' },
      despues:   { resultado: 'reprogramar', confirm: null },
    }[accion];

    if (cfg.confirm && !window.confirm(cfg.confirm)) return;

    // "Después" aplaza una semana, que es el uso real del botón.
    let proximaLlamada;
    if (accion === 'despues') {
      const d = new Date(Date.now() + 7 * 86400000);
      proximaLlamada = { fecha: d.toISOString().slice(0, 10), hora: null };
    }

    setOcupado(accion); setError(null);
    try {
      const body = {
        resultado: cfg.resultado,
        notas: accion === 'ya_vino' ? 'Ya recargó (marcado desde la tarjeta)' : null,
        motivoDescarte: cfg.motivo,
        proximaLlamada,
        nuevoMes: accion === 'ya_vino' ? sumarMesesYM(mesActualCO(), 12) : undefined, // TELEVENC-NUEVAFECHA-001
        vencimientoIds: (accion === 'despues') ? undefined : vencido.equipos.map(e => e.id),
      };
      const res = await fetch(`${API}/comercial/vencidos/${vencido.clienteId}/llamada`, {
        method: 'POST', headers: authHeaders(), body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo registrar');
      onHecho?.();
    } catch (e) {
      setError(e.message);
    }
    setOcupado(null);
  };

  const btn = (bg, color) => ({
    flex: 1, border: 'none', borderRadius: 8, padding: '7px 0', fontWeight: 800,
    fontSize: 11.5, cursor: ocupado ? 'wait' : 'pointer', background: bg, color,
    opacity: ocupado ? 0.6 : 1,
  });

  return (
    <>
      <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
        <button disabled={!!ocupado} onClick={() => ejecutar('ya_vino')}   style={btn('#dcfce7', '#15803d')}>✓ Ya vino</button>
        <button disabled={!!ocupado} onClick={() => ejecutar('despues')}   style={btn('#fef3c7', '#b45309')}>↻ Después</button>
        <button disabled={!!ocupado} onClick={() => ejecutar('no_vuelve')} style={btn('#fee2e2', '#b91c1c')}>✕ No vuelve</button>
      </div>
      {error && <div style={{ fontSize: 11, color: '#b91c1c', marginTop: 4 }}>{error}</div>}
    </>
  );
}

// ✅ LUCY-RONDA-001 — "Devolver a Lucy": el asesor no logra contacto y el
// admin le pasa el cliente a Lucy para una ronda nueva. Las reglas (7 días,
// máx. 2 rondas, exclusiones) las decide el servidor y aquí se muestra el
// motivo si no se puede.
function DevolverALucy({ vencido, onHecho }) {
  const [ocupado, setOcupado] = useState(false);
  const [msg, setMsg] = useState(null);
  const devolver = async () => {
    if (!window.confirm(`¿Pasar a ${vencido.nombre} a Lucy? Anny le avisa por WhatsApp y Lucy lo llama un intento por día hábil. Sale de tu cola mientras tanto.`)) return;
    setOcupado(true); setMsg(null);
    try {
      const res = await fetch(`${API}/llamadas-ia/ronda`, {
        method: 'POST', headers: authHeaders(),
        body: JSON.stringify({ vencimientoIds: vencido.equipos.map(e => e.id), avisarWhatsApp: true }),
      });
      const json = await res.json();
      if (!res.ok) {
        const r = (json.rechazados || [])[0];
        throw new Error(r ? `${r.motivo}${r.disponibleDesde ? ` (desde ${fechaBonita(r.disponibleDesde)})` : ''}` : (json.error || 'No se pudo'));
      }
      setMsg({ ok: true, t: json.mensaje });
      setTimeout(() => onHecho?.(), 1800);
    } catch (e) { setMsg({ ok: false, t: e.message }); }
    setOcupado(false);
  };
  return (
    <>
      <button onClick={devolver} disabled={ocupado} style={{
        marginTop: 6, width: '100%', border: '1px solid #ddd6fe', borderRadius: 9, padding: '8px 0',
        background: '#f5f3ff', color: '#7c3aed', fontWeight: 800, fontSize: 12.5, cursor: ocupado ? 'wait' : 'pointer', opacity: ocupado ? 0.6 : 1,
      }}>
        🔁 Devolver a Lucy
      </button>
      {msg && <div style={{ fontSize: 11, marginTop: 4, color: msg.ok ? '#15803d' : '#b45309', fontWeight: 700 }}>{msg.t}</div>}
    </>
  );
}

function SeccionVencidos({ lista = [], onLlamar, onRefrescar, esAdmin = false }) {
  // ✅ TELEVENC-WA-001: cliente al que se le está redactando el WhatsApp
  const [waVencido, setWaVencido] = useState(null);
  if (!lista.length) return null;
  const hoyMes = periodoActualCO();
  return (
    <div style={{ marginBottom: 18 }}>
      <div style={{ marginBottom: 8 }}>
        <span style={{ fontSize: 14, fontWeight: 800, color: '#b91c1c' }}>🔥 Vencidos del mes</span>
        <span style={{ fontSize: 12, fontWeight: 700, color: '#b91c1c', marginLeft: 8 }}>{lista.length}</span>
        <div style={{ fontSize: 11, color: '#9ca3af' }}>Clientes con recarga vencida — llámalos ANTES que a los prospectos: es retención</div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', gap: 10 }}>
        {lista.map(v => {
          const tuvoServicios = (v.serviciosMes || []).length > 0;
          return (
          <div key={v.id} style={{ background: '#fff', borderRadius: 12, border: `2px solid ${tuvoServicios ? '#fbbf24' : '#fecaca'}`, padding: '12px 14px' }}>
            {/* ✅ TELEVENC-006: ya tuvo servicios este mes — comparar equipos */}
            {tuvoServicios && (
              <div style={{ background: '#fef3c7', color: '#92400e', borderRadius: 8, padding: '7px 10px', fontSize: 11.5, fontWeight: 700, marginBottom: 8 }}>
                ⚠️ Ya tuvo servicios ESTE MES — verifica si son los mismos equipos:
                {v.serviciosMes.map((s, i) => (
                  <div key={i} style={{ fontWeight: 600, marginTop: 3 }}>
                    🧾 Orden {s.numeroOrden ? `#${s.numeroOrden}` : ''} · {fechaBonita(s.fecha)}{s.resumenItems ? ` · ${s.resumenItems}` : ''}
                  </div>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'flex-start' }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700, fontSize: 14, color: '#1a1a2e', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{v.nombre}</div>
                {v.contacto && <div style={{ fontSize: 11, color: '#6b7280' }}>👤 {v.contacto}</div>}
              </div>
              <div style={{ display: 'flex', gap: 6, flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                <span style={{
                  background: v.basePeriodo < hoyMes ? '#fee2e2' : '#fef3c7',
                  color: v.basePeriodo < hoyMes ? '#b91c1c' : '#b45309',
                  fontWeight: 800, fontSize: 11, padding: '3px 8px', borderRadius: 8,
                }}>⏰ venció {fechaBonita(v.fechaMasAntigua)}</span>
                {v.escaladoPorLucy && (
                  <span style={{ background: '#f5f3ff', color: '#7c3aed', fontWeight: 800, fontSize: 10, padding: '3px 8px', borderRadius: 8 }}>
                    🤖 Lucy no logró contacto
                  </span>
                )}
                {/* ✅ TELEVENC-VISITA-001: prometió pasar por la oficina y se
                    venció el plazo sin orden suya. Es el cliente más caliente
                    de la cola: ya dijo que sí, solo no vino. */}
                {v.compromisoIncumplido && (
                  <span style={{ background: '#fff7ed', color: '#c2410c', fontWeight: 800, fontSize: 10, padding: '3px 8px', borderRadius: 8 }}>
                    🏢 Prometió venir y no vino
                  </span>
                )}
                {/* ✅ CIERRE-POR-EQUIPO-001: vino, pero no trajo estos equipos */}
                {v.vinoParcial && (
                  <span style={{ background: '#ecfeff', color: '#0e7490', fontWeight: 800, fontSize: 10, padding: '3px 8px', borderRadius: 8 }}>
                    🏢 Vino el {fechaBonita(v.vinoParcial.fecha)}{v.vinoParcial.numeroOrden ? ` (orden #${v.vinoParcial.numeroOrden})` : ''} — faltaron estos equipos
                  </span>
                )}
                {/* ✅ LUCY-HUERFANOS-003: Lucy no pudo ni intentarlo */}
                {v.lucyNoPudo && (
                  <span style={{ background: '#fef2f2', color: '#b91c1c', fontWeight: 800, fontSize: 10, padding: '3px 8px', borderRadius: 8 }}>
                    {v.lucyNoPudo === 'sin_telefono' ? '📵 Sin teléfono válido — corrige la ficha' : '⚠️ Lucy no pudo llamarlo'}
                  </span>
                )}
                {/* ✅ TELEVENC-RESCATE-001: entró por antigüedad, no por Lucy */}
                {!v.escaladoPorLucy && v.rescatadoSinLucy && !v.lucyNoPudo && (
                  <span style={{ background: '#fffbeb', color: '#b45309', fontWeight: 800, fontSize: 10, padding: '3px 8px', borderRadius: 8 }}>
                    ⏳ Lucy no alcanzó a llamarlo
                  </span>
                )}
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
              <a href={`tel:+57${String(v.telefono || '').replace(/^57/, '')}`} style={{ fontSize: 13, fontWeight: 700, color: '#7c3aed', textDecoration: 'none' }}>
                📱 {telBonito(v.telefono)}
              </a>
              {v.telefonoPorVerificar && (
                <span style={{ fontSize: 10, fontWeight: 700, color: '#c2410c', background: '#fff7ed', padding: '2px 8px', borderRadius: 8, border: '1px solid #fed7aa' }}>
                  ☎️ por verificar
                </span>
              )}
              {(v.totalLlamadas || 0) > 0 && <span style={{ fontSize: 10, color: '#9ca3af' }}>({v.totalLlamadas} llamada{v.totalLlamadas > 1 ? 's' : ''} previas)</span>}
            </div>
            {/* Equipos vencidos — contexto que un prospecto frío no tiene */}
            <div style={{ marginTop: 8, background: '#fef2f2', borderRadius: 8, padding: '6px 9px' }}>
              {v.equipos.slice(0, 4).map(e => (
                <div key={e.id} style={{ fontSize: 11.5, color: '#7f1d1d', padding: '2px 0' }}>
                  🧯 {e.cantidad > 1 ? `${e.cantidad}x ` : ''}{e.descripcionEquipo}
                  {e.sucursal ? <span style={{ color: '#b91c1c' }}> · 📍 {e.sucursal}</span> : null}
                  <span style={{ fontWeight: 700 }}> · vence {fechaBonita(e.fechaVencimiento)}</span>
                </div>
              ))}
              {v.equipos.length > 4 && <div style={{ fontSize: 10.5, color: '#b91c1c', fontWeight: 700 }}>+ {v.equipos.length - 4} equipos más...</div>}
            </div>
            {v.notasUltimaLlamada && (
              <div style={{ fontSize: 11, color: '#7c3aed', marginTop: 4, background: '#f5f3ff', borderRadius: 6, padding: '5px 8px', borderLeft: '3px solid #7c3aed' }}>
                💬 Última llamada: {v.notasUltimaLlamada}
              </div>
            )}
            <button onClick={() => onLlamar(v)} style={{
              marginTop: 10, width: '100%', border: 'none', borderRadius: 9, padding: '9px 0',
              background: '#b91c1c', color: '#fff', fontWeight: 800, fontSize: 13, cursor: 'pointer',
            }}>
              ☎ Registrar llamada de retención
            </button>
            {/* ✅ TELEVENC-WA-001 — no contestó el teléfono pero sí lee WhatsApp */}
            <button onClick={() => setWaVencido(v)} style={{
              marginTop: 6, width: '100%', border: '1px solid #86efac', borderRadius: 9, padding: '8px 0',
              background: '#f0fdf4', color: '#15803d', fontWeight: 800, fontSize: 12.5, cursor: 'pointer',
            }}>
              💬 Enviar WhatsApp
            </button>
            {/* ✅ LUCY-RONDA-001 — solo el admin ordena rondas (gastan minutos) */}
            {esAdmin && <DevolverALucy vencido={v} onHecho={onRefrescar} />}
            {/* ✅ VENC-CICLO-003 — atajos sin abrir el modal */}
            <AccionesRapidasVencido vencido={v} onHecho={onRefrescar} />
          </div>
          );
        })}
      </div>
      {/* ✅ TELEVENC-WA-001 */}
      {waVencido && (
        <ModalWhatsAppVencido
          vencido={waVencido}
          onCerrar={(huboEnvio) => { setWaVencido(null); if (huboEnvio) onRefrescar?.(); }}
        />
      )}
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// ✅ TELEVENC-WA-001 — MODAL WHATSAPP 1-A-1
// ─────────────────────────────────────────────────────────────────────────────
// El backend sugiere el texto con los datos reales del cliente; el asesor lo
// LEE, lo edita si quiere y lo envía. Nunca se manda nada sin que un humano
// lo haya visto — eso es lo que lo mantiene personalizado y fuera del radar
// de spam de WhatsApp.
// ════════════════════════════════════════════════════════════════════════════
function ModalWhatsAppVencido({ vencido, onCerrar }) {
  const [cargando, setCargando] = useState(true);
  const [texto, setTexto] = useState('');
  const [info, setInfo] = useState(null);
  const [error, setError] = useState(null);
  const [enviando, setEnviando] = useState(false);
  const [exito, setExito] = useState(null);

  useEffect(() => {
    let vivo = true;
    (async () => {
      try {
        const res = await fetch(`${API}/comercial/vencidos/${vencido.clienteId}/mensaje-wa`, { headers: authHeaders() });
        const json = await res.json();
        if (!vivo) return;
        if (!res.ok) throw new Error(json.error || 'No se pudo preparar el mensaje');
        setInfo(json);
        setTexto(json.mensaje || '');
      } catch (e) {
        if (vivo) setError(e.message);
      } finally {
        if (vivo) setCargando(false);
      }
    })();
    return () => { vivo = false; };
  }, [vencido.clienteId]);

  const enviar = async () => {
    setError(null);
    setEnviando(true);
    try {
      const res = await fetch(`${API}/comercial/vencidos/${vencido.clienteId}/whatsapp`, {
        method: 'POST', headers: authHeaders(), body: JSON.stringify({ mensaje: texto }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'No se pudo enviar');
      setExito(`✅ Enviado (${json.enviadosHoy} de ${json.topeDiario} hoy)`);
      setTimeout(() => onCerrar(true), 1300);
    } catch (e) {
      setError(e.message);
      setEnviando(false);
    }
  };

  const marcarOptOut = async () => {
    if (!window.confirm(`¿Marcar que ${vencido.nombre} NO quiere recibir WhatsApp? No se le volverá a escribir.`)) return;
    setEnviando(true);
    try {
      const res = await fetch(`${API}/comercial/vencidos/${vencido.clienteId}/whatsapp`, {
        method: 'POST', headers: authHeaders(), body: JSON.stringify({ optOut: true }),
      });
      if (!res.ok) throw new Error((await res.json()).error || 'No se pudo guardar');
      onCerrar(true);
    } catch (e) {
      setError(e.message);
      setEnviando(false);
    }
  };

  const bloqueado = !!info?.bloqueo;

  return (
    <div style={{
      position: 'fixed', inset: 0, background: 'rgba(15,23,42,.55)', zIndex: 90,
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16,
    }} onClick={() => !enviando && onCerrar(false)}>
      <div onClick={e => e.stopPropagation()} style={{
        background: '#fff', borderRadius: 16, padding: 20, width: '100%', maxWidth: 520,
        maxHeight: '90vh', overflowY: 'auto',
      }}>
        <div style={{ fontSize: 16, fontWeight: 800, color: '#0f172a' }}>💬 WhatsApp a {vencido.nombre}</div>
        <div style={{ fontSize: 12, color: '#64748b', marginTop: 2 }}>
          {telBonito(vencido.telefono)} · sale por la línea de Anny
        </div>

        {cargando && <div style={{ padding: '24px 0', textAlign: 'center', color: '#94a3b8' }}>Preparando mensaje…</div>}

        {!cargando && info && (
          <>
            {bloqueado && (
              <div style={{ marginTop: 12, background: '#fef3c7', color: '#92400e', borderRadius: 8, padding: '9px 11px', fontSize: 12, fontWeight: 700 }}>
                ⚠️ {info.bloqueo}
              </div>
            )}

            <textarea
              value={texto}
              onChange={e => setTexto(e.target.value)}
              disabled={bloqueado || enviando}
              rows={6}
              style={{
                width: '100%', marginTop: 12, padding: '10px 12px', borderRadius: 10,
                border: '1px solid #cbd5e1', fontSize: 13.5, lineHeight: 1.5,
                fontFamily: 'inherit', resize: 'vertical', boxSizing: 'border-box',
                background: bloqueado ? '#f8fafc' : '#fff',
              }}
            />
            <div style={{ fontSize: 11, color: texto.length > 700 ? '#b91c1c' : '#94a3b8', marginTop: 4 }}>
              {texto.length}/700 caracteres · revisa el texto antes de enviar
            </div>

            {error && (
              <div style={{ marginTop: 10, background: '#fee2e2', color: '#b91c1c', borderRadius: 8, padding: '8px 10px', fontSize: 12, fontWeight: 700 }}>
                {error}
              </div>
            )}
            {exito && (
              <div style={{ marginTop: 10, background: '#dcfce7', color: '#15803d', borderRadius: 8, padding: '8px 10px', fontSize: 12, fontWeight: 700 }}>
                {exito}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
              <button onClick={() => onCerrar(false)} disabled={enviando} style={{
                flex: 1, padding: '10px 0', borderRadius: 9, border: '1px solid #e2e8f0',
                background: '#f8fafc', color: '#475569', fontWeight: 700, fontSize: 13, cursor: 'pointer',
              }}>Cancelar</button>
              <button onClick={enviar} disabled={bloqueado || enviando || texto.trim().length < 20 || texto.length > 700} style={{
                flex: 2, padding: '10px 0', borderRadius: 9, border: 'none',
                background: (bloqueado || enviando) ? '#94a3b8' : '#16a34a',
                color: '#fff', fontWeight: 800, fontSize: 13,
                cursor: (bloqueado || enviando) ? 'not-allowed' : 'pointer',
              }}>{enviando ? 'Enviando…' : '💬 Enviar WhatsApp'}</button>
            </div>

            <button onClick={marcarOptOut} disabled={enviando} style={{
              width: '100%', marginTop: 10, padding: '7px 0', borderRadius: 8,
              border: '1px solid #fecaca', background: '#fff', color: '#b91c1c',
              fontWeight: 700, fontSize: 11.5, cursor: 'pointer',
            }}>🚫 No volver a escribirle por WhatsApp</button>

            <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 8, lineHeight: 1.5 }}>
              Un mensaje por cliente al mes · {info.enviadosHoy} de {info.topeDiario} enviados hoy.
              Si responde, Anny continúa la conversación con el contexto de sus equipos vencidos.
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// ✅ TELEVENC-005 — MODAL LLAMADA DE RETENCIÓN (cliente con equipos vencidos)
// Registra en /comercial/vencidos/:clienteId/llamada → cuenta en la meta
// diaria y actualiza los vencimientos (gestionado / reprogramado / intentos).
// ════════════════════════════════════════════════════════════════════════════
function ModalLlamadaVencido({ vencido, onCerrar, onCrearOrden }) {
  const [resultado, setResultado] = useState(null);
  const [notas, setNotas] = useState('');
  const [fecha, setFecha] = useState('');
  const [hora, setHora] = useState('');
  const [motivo, setMotivo] = useState('');
  // ✅ TELEVENC-NUEVAFECHA-001: mes de la próxima recarga ('YYYY-MM')
  const [nuevoMes, setNuevoMes] = useState('');
  // Equipos seleccionados (todos marcados por defecto)
  const [seleccion, setSeleccion] = useState(() => new Set(vencido.equipos.map(e => e.id)));
  const [guardando, setGuardando] = useState(false);
  const [exito, setExito] = useState(null);
  const [error, setError] = useState(null);
  const [clienteListo, setClienteListo] = useState(null);

  const RESULTADOS = [
    { value: 'acepta',      label: '✅ Acepta la recarga',  bg: '#dcfce7', color: '#15803d' },
    { value: 'reprogramar', label: '📅 Llamar después',     bg: '#fef3c7', color: '#b45309' },
    { value: 'no_contesto', label: '📵 No contestó',        bg: '#f3f4f6', color: '#6b7280' },
    { value: 'no_interesa', label: '❌ No le interesa',     bg: '#fee2e2', color: '#b91c1c' },
    { value: 'ya_recargo',  label: '♻️ Ya recargó',         bg: '#e0f2fe', color: '#0369a1' }, // ✅ FIX TELEVENC-YAREC-001
    // ✅ TELEVENC-VISITA-001: compromiso con fecha. Sale de la cola hasta fin
    // de mes; si no hay orden suya para entonces, vuelve marcado.
    { value: 'visita_oficina', label: '🏢 Pasa por la oficina', bg: '#ede9fe', color: '#6d28d9' },
    // ✅ TELEVENC-NUEVAFECHA-001: el cliente dice en qué mes le toca recargar
    { value: 'nueva_fecha', label: '📆 Nueva fecha de recarga', bg: '#ecfeff', color: '#0e7490' },
  ];
  // ✅ TELEVENC-NUEVAFECHA-001: resultados que mueven el vencimiento de mes
  const MUEVE_MES = resultado === 'ya_recargo' || resultado === 'nueva_fecha';
  const elegirResultado = (valor) => {
    setResultado(valor);
    // "Ya recargó" sugiere el mismo mes del año siguiente; "Nueva fecha" obliga a elegir.
    if (valor === 'ya_recargo') setNuevoMes(sumarMesesYM(mesActualCO(), 12));
    else if (valor === 'nueva_fecha') setNuevoMes('');
  };

  const toggleEquipo = (id) => {
    setSeleccion(s => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id); else n.add(id);
      return n;
    });
  };

  const guardar = async () => {
    setError(null);
    if (!resultado) return setError('Selecciona el resultado de la llamada');
    if (resultado === 'reprogramar' && !fecha) return setError('Indica la fecha de la próxima llamada');
    if (resultado === 'no_interesa' && !motivo) return setError('Indica el motivo');
    if (MUEVE_MES && !nuevoMes) return setError('Selecciona el mes de la próxima recarga');
    if ((resultado === 'acepta' || resultado === 'no_interesa' || MUEVE_MES) && !seleccion.size) {
      return setError('Selecciona al menos un equipo');
    }

    setGuardando(true);
    try {
      const body = {
        resultado,
        notas: notas || null,
        proximaLlamada: resultado === 'reprogramar' ? { fecha, hora: hora || null } : undefined,
        motivoDescarte: resultado === 'no_interesa' ? motivo : undefined,
        // Con acepta / no_interesa aplica a los equipos marcados;
        // con reprogramar / no_contesto el seguimiento cubre todos.
        vencimientoIds: (resultado === 'acepta' || resultado === 'no_interesa' || MUEVE_MES) ? [...seleccion] : undefined,
        nuevoMes: MUEVE_MES ? nuevoMes : undefined, // TELEVENC-NUEVAFECHA-001
      };
      const res = await fetch(`${API}/comercial/vencidos/${vencido.clienteId}/llamada`, {
        method: 'POST', headers: authHeaders(), body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Error al registrar');

      if (resultado === 'acepta') {
        setClienteListo(json.cliente || { id: vencido.clienteId, nombre: vencido.nombre, celular: vencido.telefono });
        setExito(`🎉 ¡Recarga aceptada! ${json.actualizados} equipo(s) gestionados. Crea la orden de servicio.`);
        setGuardando(false);
        return; // muestra botones — no se cierra solo
      }
      setExito(
        MUEVE_MES ? `📆 Listo — ${json.actualizados} equipo(s) pasan a vencimientos de ${nombreMesYM(json.nuevoMes || nuevoMes)}. Sale de la cola hasta ese mes.`
        // ✅ TELEVENC-VISITA-001
        : resultado === 'visita_oficina' ? '🏢 Compromiso registrado — sale de la cola. Si no viene antes de fin de mes, vuelve a aparecer.'
        : '✓ Llamada registrada');
      setTimeout(() => onCerrar(true), 1400);
    } catch (e) {
      setError(e.message);
      setGuardando(false);
    }
  };

  const inputStyle = { width: '100%', padding: '9px 10px', borderRadius: 8, border: '1px solid #d1d5db', fontSize: 13, boxSizing: 'border-box' };

  return (
    <div onClick={() => !guardando && onCerrar(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 400, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 520, maxHeight: '92vh', overflowY: 'auto', padding: '18px 18px 24px' }}>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
          <div>
            <div style={{ fontSize: 10.5, fontWeight: 800, color: '#b91c1c', letterSpacing: 0.5 }}>🔥 RETENCIÓN — CLIENTE VENCIDO</div>
            <div style={{ fontWeight: 800, fontSize: 16, color: '#1a1a2e' }}>{vencido.nombre}</div>
            <a href={`tel:+57${String(vencido.telefono || '').replace(/^57/, '')}`} style={{ fontSize: 13, fontWeight: 700, color: '#7c3aed', textDecoration: 'none' }}>📱 {telBonito(vencido.telefono)}</a>
          </div>
          <button onClick={() => onCerrar(false)} style={{ border: 'none', background: '#f3f4f6', borderRadius: 8, width: 32, height: 32, cursor: 'pointer', fontSize: 14 }}>✕</button>
        </div>

        {exito ? (
          <div>
            <div style={{ background: '#dcfce7', color: '#15803d', borderRadius: 10, padding: '16px 14px', fontWeight: 700, fontSize: 14, textAlign: 'center' }}>{exito}</div>
            {clienteListo && (
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button onClick={() => onCerrar(true)} style={{ flex: 1, border: 'none', borderRadius: 10, padding: '13px', fontWeight: 700, cursor: 'pointer', background: '#f3f4f6', color: '#374151', fontSize: 13 }}>
                  Cerrar
                </button>
                <button onClick={() => { onCerrar(true); onCrearOrden && onCrearOrden(clienteListo); }} style={{ flex: 2, border: 'none', borderRadius: 10, padding: '13px', fontWeight: 800, cursor: 'pointer', background: 'linear-gradient(135deg,#15803d,#16a34a)', color: '#fff', fontSize: 13 }}>
                  🧾 Crear orden de servicio ahora
                </button>
              </div>
            )}
          </div>
        ) : (
          <>
            {/* ✅ TELEVENC-006: recordatorio dentro del modal si ya tuvo servicios */}
            {(vencido.serviciosMes || []).length > 0 && (
              <div style={{ background: '#fef3c7', color: '#92400e', borderRadius: 8, padding: '7px 10px', fontSize: 11.5, fontWeight: 700, marginBottom: 10 }}>
                ⚠️ Ya tuvo servicios este mes — confirma que estos equipos NO fueron los atendidos.
              </div>
            )}

            {/* Equipos vencidos con checkbox */}
            <div style={{ fontSize: 12, fontWeight: 700, color: '#374151', marginBottom: 6 }}>Equipos vencidos ({vencido.equipos.length})</div>
            <div style={{ background: '#fef2f2', borderRadius: 10, padding: '8px 10px', marginBottom: 12, maxHeight: 160, overflowY: 'auto' }}>
              {vencido.equipos.map(e => (
                <label key={e.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0', fontSize: 12, color: '#7f1d1d', cursor: 'pointer' }}>
                  <input type="checkbox" checked={seleccion.has(e.id)} onChange={() => toggleEquipo(e.id)} />
                  <span>
                    🧯 {e.cantidad > 1 ? `${e.cantidad}x ` : ''}{e.descripcionEquipo}
                    {e.sucursal ? ` · 📍 ${e.sucursal}` : ''}
                    <strong> · vence {fechaBonita(e.fechaVencimiento)}</strong>
                  </span>
                </label>
              ))}
            </div>

            {/* Resultado */}
            <div style={{ fontSize: 12, fontWeight: 700, color: '#374151', marginBottom: 6 }}>¿Cómo terminó la llamada?</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}>
              {RESULTADOS.map(r => (
                <button key={r.value} onClick={() => elegirResultado(r.value)} style={{
                  border: resultado === r.value ? `2px solid ${r.color}` : '2px solid transparent',
                  background: r.bg, color: r.color, borderRadius: 10, padding: '12px 8px',
                  fontWeight: 800, fontSize: 12.5, cursor: 'pointer',
                }}>{r.label}</button>
              ))}
            </div>

            {/* ✅ TELEVENC-NUEVAFECHA-001: mes de la próxima recarga */}
            {MUEVE_MES && (
              <div style={{ background: '#ecfeff', borderRadius: 10, padding: '10px 12px', marginBottom: 12 }}>
                <div style={{ fontSize: 11.5, fontWeight: 800, color: '#0e7490', marginBottom: 6 }}>
                  📆 {resultado === 'ya_recargo' ? '¿Cuándo le toca la próxima recarga?' : '¿En qué mes le toca recargar?'} *
                </div>
                <select value={nuevoMes} onChange={e => setNuevoMes(e.target.value)} style={inputStyle}>
                  <option value="">— Selecciona el mes —</option>
                  {opcionesProximaRecarga().map(m => <option key={m} value={m}>{nombreMesYM(m)}</option>)}
                </select>
                <div style={{ fontSize: 10.5, color: '#155e75', marginTop: 6 }}>
                  {resultado === 'ya_recargo'
                    ? 'Si recargó este mes, deja el mismo mes del año siguiente. Si recargó en otro mes, elige ese mes del año siguiente.'
                    : 'Los equipos marcados pasan a vencimientos de ese mes y el cliente sigue activo.'}
                  {' '}Todo queda en el historial de gestión del cliente.
                </div>
              </div>
            )}

            {resultado === 'reprogramar' && (
              <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: '#374151', marginBottom: 4 }}>Fecha *</div>
                  <input type="date" value={fecha} onChange={e => setFecha(e.target.value)} style={inputStyle} />
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: '#374151', marginBottom: 4 }}>Hora (si la pidió)</div>
                  <input type="time" value={hora} onChange={e => setHora(e.target.value)} style={inputStyle} />
                </div>
              </div>
            )}

            {resultado === 'no_interesa' && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#374151', marginBottom: 4 }}>Motivo *</div>
                <select value={motivo} onChange={e => setMotivo(e.target.value)} style={inputStyle}>
                  <option value="">— Selecciona —</option>
                  {MOTIVOS_DESCARTE.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select>
                <div style={{ fontSize: 10.5, color: '#9ca3af', marginTop: 4 }}>Los equipos marcados quedarán gestionados — no volverán a salir este ciclo.</div>
              </div>
            )}

            <textarea placeholder="Notas de la llamada (opcional)" value={notas} onChange={e => setNotas(e.target.value)} rows={2}
              style={{ ...inputStyle, resize: 'vertical', marginBottom: 12 }} />

            {error && <div style={{ background: '#fee2e2', color: '#b91c1c', borderRadius: 8, padding: '8px 12px', fontSize: 12, fontWeight: 600, marginBottom: 10 }}>{error}</div>}

            <button onClick={guardar} disabled={guardando} style={{
              width: '100%', border: 'none', borderRadius: 10, padding: '13px 0',
              background: guardando ? '#fca5a5' : '#b91c1c', color: '#fff', fontWeight: 800, fontSize: 14, cursor: 'pointer',
            }}>
              {guardando ? 'Guardando...' : 'Guardar llamada'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// MODAL — REGISTRAR LLAMADA (formulario de 4 toques + captura de equipos)
// ════════════════════════════════════════════════════════════════════════════
function ModalLlamada({ prospecto, onCerrar, onCrearOrden }) {
  const [resultado, setResultado] = useState(null);
  const [notas, setNotas] = useState('');
  const [fecha, setFecha] = useState('');
  const [hora, setHora] = useState('');
  const [motivo, setMotivo] = useState('');
  const [capturar, setCapturar] = useState(false);
  const [equipos, setEquipos] = useState([{ equipo: '', cantidad: 1, sucursal: '', fechaUltimaRecarga: '' }]);
  // Ola 3: al aceptar, se VERIFICAN los datos completos del cliente — nace
  // con el esquema oficial (visible y editable en Clientes) y listo para la
  // orden de servicio.
  const [cliNombre, setCliNombre] = useState(prospecto.nombre || '');
  const [cliNit, setCliNit] = useState(prospecto.nit || '');
  const [emailNuevo, setEmailNuevo] = useState('');
  const [direccionNueva, setDireccionNueva] = useState('');
  const [cliContacto, setCliContacto] = useState('');
  const [telefonoCorregido, setTelefonoCorregido] = useState('');
  const [empresas, setEmpresas] = useState([]);
  const [empresaFac, setEmpresaFac] = useState(null);
  const [clienteCreado, setClienteCreado] = useState(null);
  // ✅ TELEVENC-004: coincidencia de cliente existente pendiente de decisión
  const [dupCoincidencia, setDupCoincidencia] = useState(null);

  // Empresas facturadoras (si hay una sola, queda seleccionada sola)
  useEffect(() => {
    fetch(`${API}/companies`, { headers: authHeaders() })
      .then(r => r.json())
      .then(d => {
        const lista = Array.isArray(d) ? d : [];
        setEmpresas(lista);
        if (lista.length === 1) setEmpresaFac(lista[0]);
      })
      .catch(() => {});
  }, []);
  const [guardando, setGuardando] = useState(false);
  const [exito, setExito] = useState(null);
  const [error, setError] = useState(null);

  const RESULTADOS = [
    { value: 'acepta',         label: '✅ Acepta el servicio', bg: '#dcfce7', color: '#15803d' },
    { value: 'reprogramar',    label: '📅 Llamar después',     bg: '#fef3c7', color: '#b45309' },
    { value: 'no_contesto',    label: '📵 No contestó',        bg: '#f3f4f6', color: '#6b7280' },
    { value: 'no_interesa',    label: '❌ No le interesa',     bg: '#fee2e2', color: '#b91c1c' },
    { value: 'numero_errado',  label: '🚫 Número errado',      bg: '#fff7ed', color: '#c2410c' },
    // ✅ TELEVENC-VISITA-002: mismo compromiso que en vencidos.
    { value: 'visita_oficina', label: '🏢 Pasa por la oficina', bg: '#ede9fe', color: '#6d28d9' },
  ];

  // ✅ TELEVENC-003: ¿la captura trae FECHA de recarga? Entonces el prospecto
  // pasará a la base de Vencimientos — si aún no es cliente, se necesita la
  // empresa facturadora para crearlo con el esquema oficial.
  const capturaConFecha = capturar && equipos.some(e => e.equipo && e.fechaUltimaRecarga);
  const necesitaEmpresa = capturaConFecha && !prospecto.clienteId && resultado !== 'acepta';

  // ✅ TELEVENC-004: convertir con decisión explícita (reintentable desde el
  // recuadro de duplicado). Se separa de guardar() para no repetir la llamada.
  const convertir = async (decisionDuplicado, clienteExistenteId) => {
    const resC = await fetch(`${API}/comercial/prospectos/${prospecto.id}/convertir`, {
      method: 'POST', headers: authHeaders(),
      body: JSON.stringify({
        nombre: cliNombre.trim(),
        nit: cliNit || null,
        email: emailNuevo || null,
        direccion: direccionNueva || null,
        contacto: cliContacto || null,
        empresaId: empresaFac?.id || '',
        empresaNombre: empresaFac?.name || '',
        decisionDuplicado: decisionDuplicado || undefined,
        clienteExistenteId: clienteExistenteId || undefined,
      }),
    });
    const jsonC = await resC.json();
    if (resC.status === 409 && jsonC.requiereDecision) {
      // Cliente parecido encontrado → la comercial decide
      setDupCoincidencia(jsonC.coincidencia);
      setGuardando(false);
      return;
    }
    if (!resC.ok) throw new Error(jsonC.error || 'Llamada registrada, pero falló la conversión');
    setDupCoincidencia(null);
    setClienteCreado(jsonC.cliente || { id: jsonC.clienteId, nombre: cliNombre.trim().toUpperCase() });
    setExito('🎉 ¡Venta! El cliente quedó creado y visible en el módulo Clientes.');
    setGuardando(false);
  };

  const decidirDuplicado = async (decision) => {
    setError(null);
    setGuardando(true);
    try {
      await convertir(decision, decision === 'usar_existente' ? dupCoincidencia?.cliente?.id : undefined);
    } catch (e) {
      setError(e.message);
      setGuardando(false);
    }
  };

  const guardar = async () => {
    setError(null);
    if (!resultado) return setError('Selecciona el resultado de la llamada');
    if (resultado === 'reprogramar' && !fecha) return setError('Indica la fecha de la próxima llamada');
    if (resultado === 'no_interesa' && !motivo) return setError('Indica el motivo');
    // ✅ TELEMERCADEO-EQUIPOS: número errado NO exige el nuevo teléfono. Dejarlo
    // en blanco es válido (el prospecto queda marcado para corregir después).
    // Antes esta validación bloqueaba el guardado si el campo estaba vacío,
    // contradiciendo su propio mensaje ("o déjalo en blanco").
    if (resultado === 'acepta') {
      if (!cliNombre.trim()) return setError('Verifica el nombre / razón social del cliente');
      if (!empresaFac) return setError('Selecciona la empresa que factura');
    }
    // ✅ TELEVENC-003: capturó FECHA de recarga → el cliente nace ya en la
    // base de Vencimientos; se necesita saber quién factura.
    if (necesitaEmpresa && !empresaFac) {
      return setError('Capturaste una fecha de recarga: selecciona la empresa que factura para pasar el cliente a Vencimientos');
    }

    setGuardando(true);
    try {
      const body = {
        resultado, notas: notas || null,
        proximaLlamada: resultado === 'reprogramar' ? { fecha, hora: hora || null } : undefined,
        motivoDescarte: resultado === 'no_interesa' ? motivo : undefined,
        equiposCapturados: capturar ? equipos.filter(e => e.equipo) : undefined,
        telefonoCorregido: resultado === 'numero_errado' && telefonoCorregido.trim() ? telefonoCorregido.trim() : undefined,
        // ✅ TELEVENC-003: empresa facturadora para crear el cliente cuando
        // la llamada captura fechas (el backend la ignora si no la necesita)
        empresaId: capturaConFecha ? (empresaFac?.id || undefined) : undefined,
        empresaNombre: capturaConFecha ? (empresaFac?.name || undefined) : undefined,
      };
      const res = await fetch(`${API}/comercial/prospectos/${prospecto.id}/llamada`, {
        method: 'POST', headers: authHeaders(), body: JSON.stringify(body),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Error al registrar');

      // Si aceptó → convertir a cliente automáticamente
      if (resultado === 'acepta') {
        await convertir(); // ✅ TELEVENC-004: puede pedir decisión de duplicado
        return; // el éxito de venta muestra botones — no se cierra solo
      } else if (json.pasoAVencimientos) {
        // ✅ TELEVENC-003: informó su fecha — sale de la cola de prospectos
        setExito('✓ Fecha registrada — el cliente pasó a la base de Vencimientos y saldrá de esta cola. Volverá solo cuando le toque recarga.');
      } else {
        setExito('✓ Llamada registrada');
      }
      setTimeout(() => onCerrar(true), 1800);
    } catch (e) {
      setError(e.message);
      setGuardando(false);
    }
  };

  const setEq = (i, campo, valor) => {
    setEquipos(eqs => eqs.map((e, idx) => idx === i ? { ...e, [campo]: valor } : e));
  };

  const inputStyle = { width: '100%', padding: '9px 10px', borderRadius: 8, border: '1px solid #d1d5db', fontSize: 13, boxSizing: 'border-box' };

  return (
    <div onClick={() => !guardando && onCerrar(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 400, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: '16px 16px 0 0', width: '100%', maxWidth: 520, maxHeight: '92vh', overflowY: 'auto', padding: '18px 18px 24px' }}>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
          <div>
            <div style={{ fontWeight: 800, fontSize: 16, color: '#1a1a2e' }}>{prospecto.nombre}</div>
            <a href={`tel:+57${String(prospecto.telefono || '').replace(/^57/, '')}`} style={{ fontSize: 13, fontWeight: 700, color: '#7c3aed', textDecoration: 'none' }}>📱 {telBonito(prospecto.telefono)}</a>
          </div>
          <button onClick={() => onCerrar(false)} style={{ border: 'none', background: '#f3f4f6', borderRadius: 8, width: 32, height: 32, cursor: 'pointer', fontSize: 14 }}>✕</button>
        </div>

        {exito ? (
          <div>
            <div style={{ background: '#dcfce7', color: '#15803d', borderRadius: 10, padding: '16px 14px', fontWeight: 700, fontSize: 14, textAlign: 'center' }}>{exito}</div>
            {clienteCreado && (
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <button onClick={() => onCerrar(true)} style={{ flex: 1, border: 'none', borderRadius: 10, padding: '13px', fontWeight: 700, cursor: 'pointer', background: '#f3f4f6', color: '#374151', fontSize: 13 }}>
                  Cerrar
                </button>
                <button onClick={() => { onCerrar(true); onCrearOrden && onCrearOrden(clienteCreado); }} style={{ flex: 2, border: 'none', borderRadius: 10, padding: '13px', fontWeight: 800, cursor: 'pointer', background: 'linear-gradient(135deg,#15803d,#16a34a)', color: '#fff', fontSize: 13 }}>
                  🧾 Crear orden de servicio ahora
                </button>
              </div>
            )}
          </div>
        ) : dupCoincidencia ? (
          /* ✅ TELEVENC-004: decisión de duplicado — informada, nunca silenciosa */
          <div>
            <div style={{ background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: 12, padding: '14px 14px', marginBottom: 12 }}>
              <div style={{ fontWeight: 800, fontSize: 14, color: '#c2410c', marginBottom: 8 }}>
                ⚠️ Este cliente parece ya estar creado
              </div>
              <div style={{ fontSize: 12.5, color: '#78350f', marginBottom: 4 }}>
                Coincidencia por <strong>{dupCoincidencia.tipo === 'telefono' ? 'teléfono' : dupCoincidencia.tipo === 'nit' ? 'NIT' : 'nombre'}</strong>:
              </div>
              <div style={{ background: '#fff', borderRadius: 8, padding: '10px 12px', fontSize: 12.5, color: '#374151' }}>
                <div style={{ fontWeight: 800, color: '#1a1a2e' }}>{dupCoincidencia.cliente?.nombre}</div>
                {dupCoincidencia.cliente?.nit && <div>NIT: {dupCoincidencia.cliente.nit}</div>}
                {dupCoincidencia.cliente?.celular && <div>📱 {telBonito(dupCoincidencia.cliente.celular)}</div>}
                {dupCoincidencia.cliente?.empresaNombre && <div>🏢 Factura con: {dupCoincidencia.cliente.empresaNombre}</div>}
                {dupCoincidencia.cliente?.direccion && <div>📍 {dupCoincidencia.cliente.direccion}</div>}
              </div>
            </div>
            {error && <div style={{ background: '#fee2e2', color: '#b91c1c', borderRadius: 8, padding: '8px 12px', fontSize: 12, fontWeight: 600, marginBottom: 10 }}>{error}</div>}
            <button onClick={() => decidirDuplicado('usar_existente')} disabled={guardando} style={{
              width: '100%', border: 'none', borderRadius: 10, padding: '13px 0', marginBottom: 8,
              background: guardando ? '#86efac' : '#15803d', color: '#fff', fontWeight: 800, fontSize: 13.5, cursor: 'pointer',
            }}>
              ✅ Es el mismo — usar el cliente existente
            </button>
            <button onClick={() => decidirDuplicado('crear_nuevo')} disabled={guardando} style={{
              width: '100%', border: '1px solid #c4b5fd', borderRadius: 10, padding: '13px 0', marginBottom: 8,
              background: '#fff', color: '#7c3aed', fontWeight: 800, fontSize: 13.5, cursor: 'pointer',
            }}>
              🏢 Es otra sede / empresa distinta — crear cliente nuevo
            </button>
            <button onClick={() => setDupCoincidencia(null)} disabled={guardando} style={{
              width: '100%', border: 'none', borderRadius: 10, padding: '11px 0',
              background: '#f3f4f6', color: '#6b7280', fontWeight: 700, fontSize: 12.5, cursor: 'pointer',
            }}>
              ← Volver y corregir datos
            </button>
          </div>
        ) : (
          <>
            {/* Resultado */}
            <div style={{ fontSize: 12, fontWeight: 700, color: '#374151', marginBottom: 6 }}>¿Cómo terminó la llamada?</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, marginBottom: 12 }}>
              {RESULTADOS.map(r => (
                <button key={r.value} onClick={() => setResultado(r.value)} style={{
                  border: resultado === r.value ? `2px solid ${r.color}` : '2px solid transparent',
                  background: r.bg, color: r.color, borderRadius: 10, padding: '12px 8px',
                  fontWeight: 800, fontSize: 12.5, cursor: 'pointer',
                }}>{r.label}</button>
              ))}
            </div>

            {/* Campos condicionales */}
            {resultado === 'reprogramar' && (
              <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: '#374151', marginBottom: 4 }}>Fecha *</div>
                  <input type="date" value={fecha} onChange={e => setFecha(e.target.value)} style={inputStyle} />
                </div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 11, fontWeight: 700, color: '#374151', marginBottom: 4 }}>Hora (si la pidió)</div>
                  <input type="time" value={hora} onChange={e => setHora(e.target.value)} style={inputStyle} />
                </div>
              </div>
            )}

            {resultado === 'no_interesa' && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 11, fontWeight: 700, color: '#374151', marginBottom: 4 }}>Motivo *</div>
                <select value={motivo} onChange={e => setMotivo(e.target.value)} style={inputStyle}>
                  <option value="">— Selecciona —</option>
                  {MOTIVOS_DESCARTE.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
                </select>
              </div>
            )}

            {resultado === 'numero_errado' && (
              <div style={{ background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: 10, padding: '10px 12px', marginBottom: 12 }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: '#c2410c', marginBottom: 6 }}>🚫 El número no pertenece a esta empresa</div>
                <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 8 }}>Si ya tienes el número correcto escríbelo aquí. Si no, déjalo en blanco y búscalo después — el prospecto quedará marcado para corrección.</div>
                <input
                  type="tel"
                  placeholder="Número correcto (si lo tienes)"
                  value={telefonoCorregido}
                  onChange={e => setTelefonoCorregido(e.target.value)}
                  style={inputStyle}
                />
              </div>
            )}

            {resultado === 'acepta' && (
              <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 10, padding: '10px 12px', marginBottom: 12 }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: '#15803d', marginBottom: 8 }}>✅ Se creará como CLIENTE — verifica sus datos:</div>
                <input placeholder="Nombre / Razón social *" value={cliNombre} onChange={e => setCliNombre(e.target.value)} style={{ ...inputStyle, marginBottom: 6, fontWeight: 700 }} />
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginBottom: 6 }}>
                  <input placeholder="NIT / CC" value={cliNit} onChange={e => setCliNit(e.target.value)} style={{ ...inputStyle, marginBottom: 0 }} />
                  <input placeholder="Contacto / Responsable" value={cliContacto} onChange={e => setCliContacto(e.target.value)} style={{ ...inputStyle, marginBottom: 0 }} />
                </div>
                <input placeholder="Dirección" value={direccionNueva} onChange={e => setDireccionNueva(e.target.value)} style={{ ...inputStyle, marginBottom: 6 }} />
                <input placeholder="Correo electrónico" value={emailNuevo} onChange={e => setEmailNuevo(e.target.value)} style={{ ...inputStyle, marginBottom: 8 }} />
                <div style={{ fontSize: 11, fontWeight: 800, color: '#15803d', marginBottom: 5 }}>¿Quién factura? *</div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {empresas.map(e => (
                    <button key={e.id} type="button" onClick={() => setEmpresaFac(e)} style={{
                      border: empresaFac?.id === e.id ? '2px solid #15803d' : '1px solid #d1d5db',
                      background: empresaFac?.id === e.id ? '#dcfce7' : '#fff',
                      color: empresaFac?.id === e.id ? '#15803d' : '#374151',
                      borderRadius: 8, padding: '8px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                    }}>🏢 {e.name}</button>
                  ))}
                  {!empresas.length && <span style={{ fontSize: 12, color: '#9ca3af' }}>Cargando empresas...</span>}
                </div>
              </div>
            )}

            {/* Captura de equipos (enriquecimiento de base) */}
            <button onClick={() => setCapturar(!capturar)} style={{
              width: '100%', border: '1px dashed #c4b5fd', background: capturar ? '#f5f3ff' : '#fff',
              color: '#7c3aed', borderRadius: 10, padding: '9px 0', fontWeight: 700, fontSize: 12, cursor: 'pointer', marginBottom: 10,
            }}>
              {capturar ? '▾' : '▸'} Capturar extintores y fechas de recarga
            </button>
            {capturar && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 11, color: '#6b7280', marginBottom: 6 }}>Pregunta: <em>"¿Cuántos extintores tiene, en qué sedes y cuándo fue la última recarga?"</em></div>
                {equipos.map((e, i) => (
                  <div key={i} style={{ display: 'grid', gridTemplateColumns: '2fr 1fr', gap: 6, marginBottom: 6, background: '#f9fafb', borderRadius: 8, padding: 8 }}>
                    <input placeholder="Equipo (ej: ABC 10 lbs)" value={e.equipo} onChange={ev => setEq(i, 'equipo', ev.target.value)} style={inputStyle} />
                    <input type="number" min="1" placeholder="Cant." value={e.cantidad} onChange={ev => setEq(i, 'cantidad', ev.target.value)} style={inputStyle} />
                    <input placeholder="Sucursal (opcional)" value={e.sucursal} onChange={ev => setEq(i, 'sucursal', ev.target.value)} style={inputStyle} />
                    <input type="date" title="Última recarga" value={e.fechaUltimaRecarga} onChange={ev => setEq(i, 'fechaUltimaRecarga', ev.target.value)} style={inputStyle} />
                  </div>
                ))}
                <button onClick={() => setEquipos([...equipos, { equipo: '', cantidad: 1, sucursal: '', fechaUltimaRecarga: '' }])}
                  style={{ border: 'none', background: '#ede9fe', color: '#7c3aed', borderRadius: 8, padding: '6px 12px', fontWeight: 700, fontSize: 11, cursor: 'pointer' }}>
                  + Otro equipo
                </button>

                {/* ✅ TELEVENC-003: capturó FECHA → pasa a Vencimientos; si aún no
                    es cliente se pide la facturadora (en "acepta" ya se pide). */}
                {necesitaEmpresa && (
                  <div style={{ background: '#e0f2fe', border: '1px solid #7dd3fc', borderRadius: 10, padding: '10px 12px', marginTop: 8 }}>
                    <div style={{ fontSize: 11, fontWeight: 800, color: '#0369a1', marginBottom: 6 }}>
                      ⏳ Capturaste una fecha de recarga: este cliente pasará a la base de VENCIMIENTOS y saldrá de esta cola. ¿Quién factura? *
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {empresas.map(e => (
                        <button key={e.id} type="button" onClick={() => setEmpresaFac(e)} style={{
                          border: empresaFac?.id === e.id ? '2px solid #0369a1' : '1px solid #d1d5db',
                          background: empresaFac?.id === e.id ? '#e0f2fe' : '#fff',
                          color: empresaFac?.id === e.id ? '#0369a1' : '#374151',
                          borderRadius: 8, padding: '8px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer',
                        }}>🏢 {e.name}</button>
                      ))}
                      {!empresas.length && <span style={{ fontSize: 12, color: '#9ca3af' }}>Cargando empresas...</span>}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Notas */}
            <textarea placeholder="Notas de la llamada (opcional)" value={notas} onChange={e => setNotas(e.target.value)} rows={2}
              style={{ ...inputStyle, resize: 'vertical', marginBottom: 12 }} />

            {error && <div style={{ background: '#fee2e2', color: '#b91c1c', borderRadius: 8, padding: '8px 12px', fontSize: 12, fontWeight: 600, marginBottom: 10 }}>{error}</div>}

            <button onClick={guardar} disabled={guardando} style={{
              width: '100%', border: 'none', borderRadius: 10, padding: '13px 0',
              background: guardando ? '#c4b5fd' : '#7c3aed', color: '#fff', fontWeight: 800, fontSize: 14, cursor: 'pointer',
            }}>
              {guardando ? 'Guardando...' : 'Guardar llamada'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// VISTA 2 — PROSPECTOS (solo admin): lista, filtros, importación, asignación
// ════════════════════════════════════════════════════════════════════════════
function Prospectos({ user }) {
  const [lista, setLista] = useState([]);
  const [vendedoras, setVendedoras] = useState([]);
  const [filtroEstado, setFiltroEstado] = useState('');
  const [cargando, setCargando] = useState(true);
  const [importando, setImportando] = useState(false);
  const [msgImport, setMsgImport] = useState(null);
  const [mostrarNuevo, setMostrarNuevo] = useState(false);
  const [nuevo, setNuevo] = useState({ nombre: '', empresa: '', telefono: '', sucursal: '', notas: '' });
  // Ola 3: importador de VENCIMIENTOS — la puerta para cargar TUS clientes
  // con sus fechas de recarga. Con fecha → vencimiento (+1 año, arma la cola
  // del mes solo). Sin fecha → prospecto. Re-importar el mismo archivo
  // ENRIQUECE lo existente (modo actualizar) — nunca duplica ni borra gestión.
  const [empresasFact, setEmpresasFact] = useState([]);
  const [empresaImport, setEmpresaImport] = useState(null);
  const [importandoV, setImportandoV] = useState(false);
  // ✅ COMERCIAL-BASE-001: mes de la base que se va a importar (default: mes actual)
  const [periodoImport, setPeriodoImport] = useState(periodoActualCO());
  const [msgImportV, setMsgImportV] = useState(null);
  const [erroresImportV, setErroresImportV] = useState([]);
  const [erroresImport, setErroresImport] = useState([]);

  useEffect(() => {
    fetch(`${API}/companies`, { headers: authHeaders() })
      .then(r => r.json())
      .then(d => {
        const l = Array.isArray(d) ? d : [];
        setEmpresasFact(l);
        if (l.length === 1) setEmpresaImport(l[0]);
      }).catch(() => {});
  }, []);

  const plantillaVencimientos = () => {
    const csv = '\uFEFFnombre;nit;telefono;sucursal;equipo;cantidad;fechaUltimaRecarga;email;direccion\n' +
      'INVERSIONES EJEMPLO SAS;900123456;3101234567;Sede Norte;Extintor ABC 10 LB;4;2025-08-15;compras@ejemplo.com;Calle 1 # 2-3\n' +
      'TIENDA SIN FECHA;;3209876543;;Extintor CO2;1;;;\n';
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'plantilla_vencimientos.csv'; a.click();
  };

  const importarVencimientos = async (file) => {
    if (!empresaImport) { setMsgImportV('✗ Selecciona primero la empresa que factura'); return; }
    setImportandoV(true); setMsgImportV(null);
    try {
      const texto = (await file.text()).replace(/^\uFEFF/, '');
      const lineas = texto.split(/\r?\n/).filter(l => l.trim());
      if (lineas.length < 2) throw new Error('El archivo está vacío o solo tiene encabezado');
      const sep = lineas[0].includes(';') ? ';' : ',';
      const headers = lineas[0].split(sep).map(h => h.trim().toLowerCase());
      const idx = (n) => headers.findIndex(h => h.includes(n));
      // Acepta tus columnas de siempre: celular o teléfono, razón social o nombre
      const iNom = Math.max(idx('nombre'), idx('razon')), iNit = idx('nit'),
            iTel = Math.max(idx('tel'), idx('celular')), iSuc = idx('sucursal'),
            iEq = idx('equipo'), iCant = idx('cantidad'), iFecha = idx('fecha'),
            iEmail = Math.max(idx('email'), idx('correo')), iDir = idx('direcc');
      if (iNom < 0 || iTel < 0) throw new Error('Se requieren columnas de nombre y teléfono/celular. Descarga la plantilla.');

      const filas = lineas.slice(1).map(l => {
        const c = l.split(sep);
        const v = (i) => (i >= 0 ? (c[i] || '').trim() : '');
        return {
          nombre: v(iNom), nit: v(iNit), telefono: v(iTel), sucursal: v(iSuc) || null,
          equipo: v(iEq) || null, cantidad: v(iCant) || null,
          fechaUltimaRecarga: v(iFecha) || null, email: v(iEmail) || null, direccion: v(iDir) || null,
        };
      }).filter(f => f.nombre || f.telefono);

      const res = await fetch(`${API}/vencimientos/importar`, {
        method: 'POST', headers: authHeaders(),
        body: JSON.stringify({ filas, empresaId: empresaImport.id, empresaNombre: empresaImport.name, basePeriodo: periodoImport }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Error al importar');
      // ✅ TELEFONO-UNIF-001: informar cuántos teléfonos quedaron por verificar
      setMsgImportV(`✓ ${json.vencimientosCreados} vencimientos · ${json.clientesNuevos} clientes nuevos · ${json.prospectosCreados} prospectos nuevos · ${json.prospectosActualizados || 0} actualizados${json.porVerificar ? ` · ☎️ ${json.porVerificar} teléfonos por verificar` : ''}${json.errores?.length ? ` · ${json.errores.length} filas con error` : ''}`);
      setErroresImportV(json.errores || []);
      cargar();
    } catch (e) {
      setMsgImportV(`✗ ${e.message}`);
    }
    setImportandoV(false);
  };

  const cargar = useCallback(async () => {
    try {
      const [resP, resU] = await Promise.all([
        fetch(`${API}/comercial/prospectos`, { headers: authHeaders() }),
        fetch(`${API}/users`, { headers: authHeaders() }),
      ]);
      const ps = await resP.json();
      const us = await resU.json();
      setLista(Array.isArray(ps) ? ps : []);
      const usuarios = Array.isArray(us) ? us : (us.usuarios || []);
      setVendedoras(usuarios.filter(u => u.role === 'comercial' || u.rol === 'comercial'));
    } catch (e) { console.error(e); }
    setCargando(false);
  }, []);

  useEffect(() => { cargar(); }, [cargar]);

  // ─── Importación CSV (Excel → Guardar como CSV) ───
  const importarCSV = async (file) => {
    setImportando(true); setMsgImport(null);
    try {
      const texto = (await file.text()).replace(/^\uFEFF/, '');
      const lineas = texto.split(/\r?\n/).filter(l => l.trim());
      if (lineas.length < 2) throw new Error('El archivo está vacío o solo tiene encabezado');

      const sep = lineas[0].includes(';') ? ';' : ',';
      const headers = lineas[0].split(sep).map(h => h.trim().toLowerCase());
      const idx = (n) => headers.findIndex(h => h.includes(n));
      const iNombre = idx('nombre'), iEmpresa = idx('empresa'), iTel = idx('tel'), iSuc = idx('sucursal'), iNotas = idx('nota');
      if (iNombre < 0 || iTel < 0) throw new Error('El archivo debe tener columnas "nombre" y "telefono". Descarga la plantilla.');

      const filas = lineas.slice(1).map(l => {
        const c = l.split(sep);
        return {
          nombre: c[iNombre]?.trim(),
          empresa: iEmpresa >= 0 ? c[iEmpresa]?.trim() : null,
          telefono: c[iTel]?.trim(),
          sucursal: iSuc >= 0 ? c[iSuc]?.trim() : null,
          notas: iNotas >= 0 ? c[iNotas]?.trim() : null,
        };
      }).filter(f => f.nombre || f.telefono);

      const res = await fetch(`${API}/comercial/prospectos/importar`, {
        method: 'POST', headers: authHeaders(), body: JSON.stringify({ filas, basePeriodo: periodoImport }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Error al importar');
      setMsgImport(`✓ ${json.creados} prospectos creados · ${json.duplicados} duplicados omitidos${json.porVerificar ? ` · ☎️ ${json.porVerificar} con teléfono por verificar` : ''}${json.errores?.length ? ` · ${json.errores.length} filas con error` : ''}`);
      setErroresImport(json.errores || []);
      cargar();
    } catch (e) {
      setMsgImport(`✗ ${e.message}`);
    }
    setImportando(false);
  };

  const descargarPlantilla = () => {
    const csv = '\uFEFFnombre;empresa;telefono;sucursal;notas\nCarlos Pérez;Ferretería El Tornillo;3101234567;Sede Norte;Cliente referido\n';
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
    const a = document.createElement('a');
    a.href = url; a.download = 'plantilla_prospectos.csv'; a.click();
  };

  const asignar = async (prospectoId, vendedoraId) => {
    await fetch(`${API}/comercial/prospectos/${prospectoId}`, {
      method: 'PUT', headers: authHeaders(), body: JSON.stringify({ asignadoA: vendedoraId || null }),
    });
    cargar();
  };

  const crearProspecto = async () => {
    if (!nuevo.nombre || !nuevo.telefono) return alert('Nombre y teléfono son requeridos');
    // Normalizar teléfono: quitar +57, espacios, guiones
    const telNorm = String(nuevo.telefono).replace(/[\s\-\(\)\+\.]/g, '').replace(/^57(\d{10})$/, '$1');
    // Verificar duplicado por teléfono en la lista ya cargada
    const duplicado = lista.find(p => String(p.telefono || '').replace(/[\s\-\(\)\+\.]/g, '').replace(/^57(\d{10})$/, '$1') === telNorm);
    if (duplicado) {
      const confirmar = window.confirm(`⚠️ Ya existe un prospecto con este teléfono:\n"${duplicado.nombre}" (${duplicado.estado})\n\n¿Deseas crear uno nuevo de todas formas?`);
      if (!confirmar) return;
    }
    const res = await fetch(`${API}/comercial/prospectos`, {
      method: 'POST', headers: authHeaders(), body: JSON.stringify({ ...nuevo, telefono: telNorm }),
    });
    const json = await res.json();
    if (!res.ok) return alert(json.error || 'Error');
    setNuevo({ nombre: '', empresa: '', telefono: '', sucursal: '', notas: '' });
    setMostrarNuevo(false);
    cargar();
  };

  const resumen = {};
  lista.forEach(p => { resumen[p.estado] = (resumen[p.estado] || 0) + 1; });
  const visibles = filtroEstado ? lista.filter(p => p.estado === filtroEstado) : lista;
  const inputStyle = { width: '100%', padding: '9px 10px', borderRadius: 8, border: '1px solid #d1d5db', fontSize: 13, boxSizing: 'border-box', marginBottom: 8 };

  if (cargando) return <div style={{ padding: 40, textAlign: 'center', color: '#9ca3af' }}>Cargando prospectos...</div>;

  return (
    <div>
      {/* Chips de resumen + filtro */}
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        <Chip activo={!filtroEstado} onClick={() => setFiltroEstado('')} bg="#1e1b4b" color="#fff">Todos {lista.length}</Chip>
        {Object.entries(ETIQUETA_ESTADO).map(([k, v]) => resumen[k] ? (
          <Chip key={k} activo={filtroEstado === k} onClick={() => setFiltroEstado(filtroEstado === k ? '' : k)} bg={v.bg} color={v.color}>
            {v.txt} {resumen[k]}
          </Chip>
        ) : null)}
      </div>

      {/* ── Ola 3: IMPORTAR VENCIMIENTOS — la puerta para TUS clientes ──
          Con fecha de última recarga → crea el vencimiento y arma la cola del
          mes. Sin fecha → cae como prospecto. Re-importar el mismo archivo
          ACTUALIZA (enriquece NIT/datos) sin duplicar ni borrar gestión. */}
      <div style={{ background: '#fff', border: '2px solid #c4b5fd', borderRadius: 14, padding: '14px 16px', marginBottom: 14 }}>
        <div style={{ fontWeight: 800, fontSize: 14, color: '#1a1a2e' }}>📥 Importar vencimientos (clientes con fecha de recarga)</div>
        <div style={{ fontSize: 12, color: '#6b7280', margin: '4px 0 10px' }}>
          Sube tu base de clientes con la <strong>fecha de última recarga</strong>: el sistema calcula el vencimiento, arma la cola de llamadas del mes y vincula a los clientes existentes. Las filas sin fecha quedan como prospectos. Re-importar <strong>actualiza sin duplicar</strong>.
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          {/* ✅ COMERCIAL-BASE-001: mes al que pertenece la base importada */}
          <span style={{ fontSize: 12, fontWeight: 700, color: '#374151' }}>📅 Mes de la base</span>
          <input type="month" value={periodoImport} onChange={e => setPeriodoImport(e.target.value || periodoActualCO())}
            style={{ border: '1px solid #d1d5db', borderRadius: 8, padding: '6px 10px', fontSize: 12, fontWeight: 700, color: '#374151' }} />
          <span style={{ fontSize: 12, fontWeight: 700, color: '#374151' }}>¿Quién factura?</span>
          {empresasFact.map(e => (
            <button key={e.id} type="button" onClick={() => setEmpresaImport(e)} style={{
              border: empresaImport?.id === e.id ? '2px solid #7c3aed' : '1px solid #d1d5db',
              background: empresaImport?.id === e.id ? '#f5f3ff' : '#fff',
              color: empresaImport?.id === e.id ? '#5b21b6' : '#374151',
              borderRadius: 8, padding: '7px 12px', fontSize: 12, fontWeight: 700, cursor: 'pointer',
            }}>🏢 {e.name}</button>
          ))}
          <label style={{ background: importandoV || !empresaImport ? '#9ca3af' : '#16a34a', color: '#fff', borderRadius: 9, padding: '9px 14px', fontWeight: 700, fontSize: 12, cursor: importandoV || !empresaImport ? 'not-allowed' : 'pointer' }}>
            {importandoV ? 'Importando...' : '⬆ Importar vencimientos'}
            <input type="file" accept=".csv" hidden disabled={importandoV || !empresaImport}
              onChange={e => { if (e.target.files[0]) importarVencimientos(e.target.files[0]); e.target.value = ''; }} />
          </label>
          <button onClick={plantillaVencimientos} style={{ background: '#fff', border: '1px solid #d1d5db', color: '#374151', borderRadius: 9, padding: '9px 14px', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
            ⬇ Plantilla vencimientos
          </button>
        </div>
        {msgImportV && (
          <div style={{ marginTop: 8 }}>
            <div style={{ fontSize: 12, fontWeight: 700, color: msgImportV.startsWith('✓') ? '#15803d' : '#b91c1c' }}>{msgImportV}</div>
            {erroresImportV.length > 0 && (
              <div style={{ marginTop: 6, background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: 8, padding: '10px 12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <span style={{ fontWeight: 700, fontSize: 11, color: '#c2410c' }}>⚠ {erroresImportV.length} filas con error:</span>
                  <button onClick={() => {
                    const csv = '\uFEFFfila;error\n' + erroresImportV.map(e => `${e.fila};"${(e.error||'').replace(/"/g,'""')}"`).join('\n');
                    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
                    const a = document.createElement('a'); a.href = url;
                    a.download = `errores_vencimientos_${new Date().toISOString().slice(0,10)}.csv`; a.click();
                  }} style={{ background: '#fff', border: '1px solid #fed7aa', color: '#92400e', borderRadius: 6, padding: '3px 8px', fontSize: 10, fontWeight: 700, cursor: 'pointer' }}>
                    ⬇ CSV errores
                  </button>
                </div>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', fontSize: 11, borderCollapse: 'collapse' }}>
                    <tbody>
                      {erroresImportV.map((e, i) => (
                        <tr key={i} style={{ borderTop: i > 0 ? '1px solid #fed7aa' : 'none' }}>
                          <td style={{ padding: '3px 6px', color: '#92400e', fontWeight: 700, whiteSpace: 'nowrap' }}>Fila #{e.fila}</td>
                          <td style={{ padding: '3px 6px', color: '#78350f' }}>{e.error}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Acciones */}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12, alignItems: 'center' }}>
        {/* ✅ COMERCIAL-BASE-001: mes de la base para prospectos fríos */}
        <span style={{ fontSize: 12, fontWeight: 700, color: '#374151' }}>📅 Mes de la base</span>
        <input type="month" value={periodoImport} onChange={e => setPeriodoImport(e.target.value || periodoActualCO())}
          style={{ border: '1px solid #d1d5db', borderRadius: 8, padding: '6px 10px', fontSize: 12, fontWeight: 700, color: '#374151' }} />
        <label style={{ background: '#7c3aed', color: '#fff', borderRadius: 9, padding: '9px 14px', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
          {importando ? 'Importando...' : '⬆ Importar prospectos (números fríos)'}
          <input type="file" accept=".csv" hidden disabled={importando}
            onChange={e => { if (e.target.files[0]) importarCSV(e.target.files[0]); e.target.value = ''; }} />
        </label>
        <button onClick={descargarPlantilla} style={{ background: '#fff', border: '1px solid #d1d5db', color: '#374151', borderRadius: 9, padding: '9px 14px', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
          ⬇ Plantilla
        </button>
        <button onClick={() => setMostrarNuevo(!mostrarNuevo)} style={{ background: '#fff', border: '1px solid #c4b5fd', color: '#7c3aed', borderRadius: 9, padding: '9px 14px', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
          + Nuevo prospecto
        </button>
        {user?.role === 'admin' && lista.length > 0 && (
          <button onClick={() => {
            const cols = ['nombre','empresa','telefono','sucursal','estado','asignadoA','notas'];
            const cab = cols.join(';');
            const filas = lista.map(p => cols.map(c => `"${(p[c] || '').toString().replace(/"/g,'""')}"`).join(';'));
            const csv = '\uFEFF' + [cab, ...filas].join('\n');
            const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
            const a = document.createElement('a'); a.href = url;
            a.download = `prospectos_${new Date().toISOString().slice(0,10)}.csv`; a.click();
          }} style={{ background: '#fff', border: '1px solid #d1d5db', color: '#374151', borderRadius: 9, padding: '9px 14px', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>
            ⬇ Exportar prospectos
          </button>
        )}
      </div>

      {msgImport && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ background: msgImport.startsWith('✓') ? '#dcfce7' : '#fee2e2', color: msgImport.startsWith('✓') ? '#15803d' : '#b91c1c', borderRadius: 8, padding: '8px 12px', fontSize: 12, fontWeight: 600 }}>
            {msgImport}
          </div>
          {erroresImport.length > 0 && (
            <div style={{ marginTop: 8, background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: 8, padding: '10px 12px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                <span style={{ fontWeight: 700, fontSize: 12, color: '#c2410c' }}>⚠ {erroresImport.length} filas no importadas — revisa los errores:</span>
                <button onClick={() => {
                  const csv = '\uFEFFfila;error\n' + erroresImport.map(e => `${e.fila};"${(e.error||'').replace(/"/g,'""')}"`).join('\n');
                  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8;' }));
                  const a = document.createElement('a'); a.href = url;
                  a.download = `errores_importacion_${new Date().toISOString().slice(0,10)}.csv`; a.click();
                }} style={{ background: '#fff', border: '1px solid #fed7aa', color: '#92400e', borderRadius: 6, padding: '4px 10px', fontSize: 11, fontWeight: 700, cursor: 'pointer' }}>
                  ⬇ Exportar errores CSV
                </button>
              </div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', fontSize: 11, borderCollapse: 'collapse' }}>
                  <thead>
                    <tr style={{ background: '#fef3c7' }}>
                      <th style={{ padding: '4px 8px', textAlign: 'left', fontWeight: 700, whiteSpace: 'nowrap' }}>Fila</th>
                      <th style={{ padding: '4px 8px', textAlign: 'left', fontWeight: 700 }}>Motivo del error</th>
                    </tr>
                  </thead>
                  <tbody>
                    {erroresImport.map((e, i) => (
                      <tr key={i} style={{ borderTop: '1px solid #fed7aa' }}>
                        <td style={{ padding: '4px 8px', color: '#92400e', fontWeight: 700, whiteSpace: 'nowrap' }}>Fila #{e.fila}</td>
                        <td style={{ padding: '4px 8px', color: '#78350f' }}>{e.error}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {mostrarNuevo && (
        <div style={{ background: '#fff', border: '1px solid #e5e7eb', borderRadius: 12, padding: 14, marginBottom: 12, maxWidth: 420 }}>
          <input placeholder="Nombre *" value={nuevo.nombre} onChange={e => setNuevo({ ...nuevo, nombre: e.target.value })} style={inputStyle} />
          <input placeholder="Empresa" value={nuevo.empresa} onChange={e => setNuevo({ ...nuevo, empresa: e.target.value })} style={inputStyle} />
          <input placeholder="Teléfono *" value={nuevo.telefono} onChange={e => setNuevo({ ...nuevo, telefono: e.target.value })} style={inputStyle} />
          <input placeholder="Sucursal" value={nuevo.sucursal} onChange={e => setNuevo({ ...nuevo, sucursal: e.target.value })} style={inputStyle} />
          <input placeholder="Notas" value={nuevo.notas} onChange={e => setNuevo({ ...nuevo, notas: e.target.value })} style={inputStyle} />
          <button onClick={crearProspecto} style={{ background: '#7c3aed', color: '#fff', border: 'none', borderRadius: 8, padding: '9px 16px', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>Guardar</button>
        </div>
      )}

      {/* Lista */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(290px, 1fr))', gap: 10 }}>
        {visibles.map(p => {
          const et = ETIQUETA_ESTADO[p.estado] || ETIQUETA_ESTADO.NUEVO;
          return (
            <div key={p.id} style={{ background: '#fff', borderRadius: 12, border: '1px solid #e5e7eb', padding: '12px 14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 700, fontSize: 13.5, color: '#1a1a2e', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.nombre}</div>
                  {p.empresa && <div style={{ fontSize: 11, color: '#6b7280' }}>{p.empresa}</div>}
                  <div style={{ fontSize: 12, color: '#7c3aed', fontWeight: 700, marginTop: 2 }}>📱 {telBonito(p.telefono)}</div>
                </div>
                <span style={{ background: et.bg, color: et.color, fontWeight: 800, fontSize: 10, padding: '4px 8px', borderRadius: 8, height: 'fit-content', flexShrink: 0 }}>{et.txt}</span>
              </div>
              {p.motivoDescarte && <div style={{ fontSize: 10.5, color: '#b91c1c', marginTop: 4 }}>Motivo: {MOTIVOS_DESCARTE.find(m => m.value === p.motivoDescarte)?.label || p.motivoDescarte}</div>}
              {!['CONVERTIDO', 'DESCARTADO', 'A_VENCIMIENTOS'].includes(p.estado) && (
                <select value={p.asignadoA || ''} onChange={e => asignar(p.id, e.target.value)} style={{ width: '100%', marginTop: 8, padding: '7px 8px', borderRadius: 8, border: '1px solid #e5e7eb', fontSize: 11.5, color: '#374151' }}>
                  <option value="">— Sin asignar (la ven todas) —</option>
                  {vendedoras.map(v => <option key={v.id || v.uid} value={v.id || v.uid}>{v.nombre || v.email}</option>)}
                </select>
              )}
            </div>
          );
        })}
      </div>
      {!visibles.length && <div style={{ padding: 30, textAlign: 'center', color: '#9ca3af', fontSize: 13 }}>No hay prospectos{filtroEstado ? ' en este estado' : ' — importa tu base con el botón de arriba'}.</div>}
    </div>
  );
}

function Chip({ children, activo, onClick, bg, color }) {
  return (
    <button onClick={onClick} style={{
      border: activo ? `2px solid ${color}` : '2px solid transparent',
      background: bg, color, borderRadius: 99, padding: '5px 12px',
      fontWeight: 800, fontSize: 11, cursor: 'pointer',
    }}>{children}</button>
  );
}

// ════════════════════════════════════════════════════════════════════════════
// VISTA 3 — MÉTRICAS (solo admin) + configuración de meta diaria
// ════════════════════════════════════════════════════════════════════════════
function Metricas({ user }) {
  const hoy = new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
  const [desde, setDesde] = useState(hoy.slice(0, 8) + '01');
  const [hasta, setHasta] = useState(hoy);
  const [data, setData] = useState(null);
  const [vendedoras, setVendedoras] = useState([]);
  const [metasEdit, setMetasEdit] = useState({});

  const cargar = useCallback(async () => {
    try {
      const [resM, resU] = await Promise.all([
        fetch(`${API}/comercial/metricas?desde=${desde}&hasta=${hasta}`, { headers: authHeaders() }),
        fetch(`${API}/users`, { headers: authHeaders() }),
      ]);
      setData(await resM.json());
      const us = await resU.json();
      const usuarios = Array.isArray(us) ? us : (us.usuarios || []);
      setVendedoras(usuarios.filter(u => u.role === 'comercial' || u.rol === 'comercial'));
    } catch (e) { console.error(e); }
  }, [desde, hasta]);

  useEffect(() => { cargar(); }, [cargar]);

  // ✅ COM-METAS-001: tres metas por vendedora. Se envía solo lo que se llenó,
  // así cambiar la de pesos no borra la de llamadas. 0 significa "sin meta".
  const guardarMeta = async (vendedoraId) => {
    const e = metasEdit[vendedoraId] || {};
    const body = {};
    const leer = (campo, clave) => {
      if (e[clave] === undefined || e[clave] === '') return;
      const n = Number(e[clave]);
      if (!Number.isFinite(n) || n < 0) throw new Error('Valor inválido');
      body[campo] = n;
    };
    try {
      leer('metaLlamadasDiarias', 'llamadas');
      leer('metaOrdenesDiarias', 'ordenes');
      leer('metaVentaDiaria', 'venta');
    } catch (err) { return alert(err.message); }

    if (!Object.keys(body).length) return alert('Escribí al menos una meta');

    const res = await fetch(`${API}/comercial/meta/${vendedoraId}`, {
      method: 'PUT', headers: authHeaders(), body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) return alert(json.error || 'No se pudo guardar');
    alert('Metas guardadas ✓');
    setMetasEdit({ ...metasEdit, [vendedoraId]: {} });
    cargar();
  };

  const inputStyle = { padding: '8px 10px', borderRadius: 8, border: '1px solid #d1d5db', fontSize: 12.5 };

  return (
    <div>
      {/* Rango de fechas */}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 12, fontWeight: 700, color: '#374151' }}>Periodo:</span>
        <input type="date" value={desde} onChange={e => setDesde(e.target.value)} style={inputStyle} />
        <span style={{ color: '#9ca3af' }}>→</span>
        <input type="date" value={hasta} onChange={e => setHasta(e.target.value)} style={inputStyle} />
      </div>

      {/* Tarjetas por vendedora */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 12, marginBottom: 18 }}>
        {(data?.vendedoras || []).map(v => (
          <div key={v.vendedoraId} style={{ background: '#fff', borderRadius: 14, border: '1px solid #e5e7eb', padding: 16 }}>
            <div style={{ fontWeight: 800, fontSize: 14, color: '#1a1a2e', marginBottom: 10 }}>👤 {v.nombre}</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <Stat label="Llamadas" valor={v.totalLlamadas} />
              <Stat label="Promedio/día" valor={v.promedioDiario} />
              <Stat label="Tasa contacto" valor={`${v.tasaContacto}%`} />
              <Stat label="Conversiones" valor={v.conversiones} destacado />
              <Stat label="Tasa conversión" valor={`${v.tasaConversion}%`} />
              <Stat label="Cumplim. meta" valor={v.cumplimientoMeta != null ? `${v.cumplimientoMeta}%` : '—'}
                alerta={v.cumplimientoMeta != null && v.cumplimientoMeta < 80} />
              {/* ✅ TELEVENC-002: retención vs captación — dos KPIs distintos */}
              {(v.llamadasRetencion > 0 || v.llamadasCaptacion > 0) && (
                <>
                  <Stat label="🔥 Retención (vencidos)" valor={v.llamadasRetencion ?? 0} />
                  <Stat label="🆕 Captación (prospectos)" valor={v.llamadasCaptacion ?? 0} />
                </>
              )}
            </div>
          </div>
        ))}
        {!data?.vendedoras?.length && (
          <div style={{ gridColumn: '1/-1', padding: 30, textAlign: 'center', color: '#9ca3af', fontSize: 13, background: '#fff', borderRadius: 12, border: '1px solid #e5e7eb' }}>
            Aún no hay llamadas registradas en este periodo.
          </div>
        )}
      </div>

      {/* Motivos de descarte */}
      {data?.motivosDescarte && Object.keys(data.motivosDescarte).length > 0 && (
        <div style={{ background: '#fff', borderRadius: 14, border: '1px solid #e5e7eb', padding: 16, marginBottom: 18, maxWidth: 420 }}>
          <div style={{ fontWeight: 800, fontSize: 13, color: '#1a1a2e', marginBottom: 8 }}>📊 Motivos de descarte (inteligencia de mercado)</div>
          {Object.entries(data.motivosDescarte).map(([m, n]) => (
            <div key={m} style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, padding: '4px 0', borderBottom: '1px solid #f3f4f6' }}>
              <span style={{ color: '#374151' }}>{MOTIVOS_DESCARTE.find(x => x.value === m)?.label || m}</span>
              <span style={{ fontWeight: 800, color: '#b91c1c' }}>{n}</span>
            </div>
          ))}
        </div>
      )}

      {/* Configuración de metas — ✅ COM-METAS-001 */}
      <div style={{ background: '#fff', borderRadius: 14, border: '1px solid #e5e7eb', padding: 16, maxWidth: 620 }}>
        <div style={{ fontWeight: 800, fontSize: 13, color: '#1a1a2e', marginBottom: 4 }}>🎯 Metas diarias por vendedora</div>
        <div style={{ fontSize: 11, color: '#9ca3af', marginBottom: 12 }}>
          Las llamadas miden el esfuerzo; las órdenes y los pesos miden el resultado.
          Se pueden dejar en blanco: la vendedora ve el dato igual, sin semáforo. Progreso en vivo en «Mi Día».
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6, fontSize: 10.5, fontWeight: 800, color: '#9ca3af', textTransform: 'uppercase', letterSpacing: 0.3 }}>
          <div style={{ flex: 1 }} />
          <div style={{ width: 88, textAlign: 'center' }}>☎️ Llamadas</div>
          <div style={{ width: 88, textAlign: 'center' }}>🧾 Órdenes</div>
          <div style={{ width: 110, textAlign: 'center' }}>💰 Pesos</div>
          <div style={{ width: 72 }} />
        </div>
        {vendedoras.map(v => {
          const id = v.id || v.uid;
          const e = metasEdit[id] || {};
          const set = (clave, val) => setMetasEdit({ ...metasEdit, [id]: { ...e, [clave]: val } });
          return (
            <div key={id} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <div style={{ flex: 1, fontSize: 12.5, fontWeight: 600, color: '#374151', minWidth: 0 }}>{v.nombre || v.email}</div>
              <input type="number" min="0" placeholder={v.metaLlamadasDiarias || '200'}
                value={e.llamadas ?? ''} onChange={ev => set('llamadas', ev.target.value)}
                style={{ ...inputStyle, width: 88 }} />
              <input type="number" min="0" placeholder={v.metaOrdenesDiarias || '10'}
                value={e.ordenes ?? ''} onChange={ev => set('ordenes', ev.target.value)}
                style={{ ...inputStyle, width: 88 }} />
              <input type="number" min="0" step="10000" placeholder={v.metaVentaDiaria || '500000'}
                value={e.venta ?? ''} onChange={ev => set('venta', ev.target.value)}
                style={{ ...inputStyle, width: 110 }} />
              <button onClick={() => guardarMeta(id)} style={{ background: '#7c3aed', color: '#fff', border: 'none', borderRadius: 8, padding: '8px 12px', fontWeight: 700, fontSize: 11, cursor: 'pointer', width: 72 }}>Guardar</button>
            </div>
          );
        })}
        {!vendedoras.length && <div style={{ fontSize: 12, color: '#9ca3af' }}>Crea primero el usuario de la vendedora (rol comercial) en Usuarios.</div>}
      </div>
    </div>
  );
}

function Stat({ label, valor, destacado, alerta }) {
  return (
    <div style={{ background: destacado ? '#f0fdf4' : alerta ? '#fef2f2' : '#f9fafb', borderRadius: 10, padding: '8px 10px' }}>
      <div style={{ fontSize: 10, color: '#9ca3af', fontWeight: 700 }}>{label}</div>
      <div style={{ fontSize: 18, fontWeight: 900, color: destacado ? '#15803d' : alerta ? '#b91c1c' : '#1a1a2e' }}>{valor}</div>
    </div>
  );
}
