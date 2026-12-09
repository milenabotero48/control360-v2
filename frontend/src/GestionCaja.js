import React, { useState, useEffect } from 'react';
import axios from 'axios';
// Ola 3: plantilla ejecutiva del cuadre diario (documento de cierre del día).
import { abrirImpresionCuadreDiario } from './printCuadreDiario';
import { exportarExcel } from './exportExcel';
// ✅ CAJA-REDISENO-001: gráficas SVG puras (dona + flujo mensual), livianas
// ✅ FIX CAJA-FLUJO-001: fechaMovISO normaliza Timestamps de Firestore
import { DonaDistribucion, FlujoMensual, colorPorIndice, fechaMovISO } from './CajaGraficas';
// ✅ MOVIMIENTOS-SIGNO-001: fuente única de verdad del signo de un movimiento.
// Antes cada pantalla reinventaba la regla y no coincidían entre sí (caso real
// OS-0759: un traslado recibido se pintaba negativo en la caja destino).
import {
  esEntrada, esTraslado, signoDe, colorDe, iconoDe, etiquetaDe,
  montoAbs, montoConSigno, COLOR_TRASLADO
} from './utils/movimientos';

const API = process.env.REACT_APP_API_URL || 'http://localhost:5000/api';

const fmt = (n) => new Intl.NumberFormat('es-CO', { style: 'currency', currency: 'COP', maximumFractionDigits: 0 }).format(n || 0);
// Ola 3: el saldo de cuentas bancarias viaja en null para no-admins (reservado).
// Helpers a nivel de módulo: los usan tanto los modales como el componente.
const fmtSaldo = (v) => (v === null || v === undefined) ? '🔒 Reservado' : fmt(v);
const labelCajaSelector = (c) => (c.saldo === null || c.saldo === undefined) ? c.nombre : `${c.nombre} (${fmt(c.saldo)})`;
const fmtDate = (ts) => {
  if (!ts) return '—';
  let d;
  if (ts?.toDate) d = ts.toDate();
  else if (ts?._seconds) d = new Date(ts._seconds * 1000);
  else d = new Date(ts);
  return isNaN(d) ? '—' : d.toLocaleDateString('es-CO', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

const TIPOS_CAJA = ['Efectivo', 'Banco', 'Nequi/Daviplata', 'Datafono', 'Mensajero', 'Otro'];

// ─── Modal Crear/Editar Caja ─────────────────────────────────────────────────
function ModalCaja({ caja, empresas, onSave, onClose }) {
  const [form, setForm] = useState({
    nombre: '', tipo: 'Efectivo', saldo: 0, empresaId: empresas[0]?.id || '',
    responsable: '', numeroCuenta: '', banco: '', notas: '', activa: true,
    ...(caja || {})
  });
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const handleSave = async () => {
    if (!form.nombre.trim()) return alert('El nombre de la caja es requerido');
    // empresaId es opcional
    setSaving(true);
    await onSave(form);
    setSaving(false);
  };

  return (
    <div style={S.overlay}>
      <div style={{ ...S.modal, maxWidth: 520 }}>
        <div style={S.modalHeader}>
          <h3 style={S.modalTitle}>{caja ? '✏️ Editar Caja' : '➕ Nueva Caja'}</h3>
          <button onClick={onClose} style={S.closeBtn}>✕</button>
        </div>
        <div style={S.modalBody}>
          <div style={S.field}>
            <label style={S.label}>Nombre de la caja *</label>
            <input style={S.input} value={form.nombre} onChange={e => set('nombre', e.target.value)} placeholder="Ej: Efectivo Oficina, Banco Bancolombia Corriente..." />
          </div>
          <div style={S.field}>
              <label style={S.label}>Tipo *</label>
              <select style={S.select} value={form.tipo} onChange={e => set('tipo', e.target.value)}>
                {TIPOS_CAJA.map(t => <option key={t} value={t}>{t}</option>)}
              </select>
            </div>

          {empresas && empresas.length > 0 && (
            <div style={S.field}>
              {/* ✅ CIERRE-ANUAL-001: es la empresa titular (NIT) para los informes de saldos de cajas y bancos */}
              <label style={S.label}>Empresa titular (NIT) — para informes de cierre</label>
              <select style={S.select} value={form.empresaId || ''} onChange={e => set('empresaId', e.target.value)}>
                <option value="">— Seleccionar empresa —</option>
                {empresas.map(e => <option key={e.id} value={e.id}>{e.name || e.nombre}</option>)}
              </select>
            </div>
          )}

          {form.tipo === 'Banco' && (
            <div style={S.row2}>
              <div style={S.field}>
                <label style={S.label}>Banco</label>
                <input style={S.input} value={form.banco || ''} onChange={e => set('banco', e.target.value)} placeholder="Bancolombia, Davivienda..." />
              </div>
              <div style={S.field}>
                <label style={S.label}>N° Cuenta</label>
                <input style={S.input} value={form.numeroCuenta || ''} onChange={e => set('numeroCuenta', e.target.value)} placeholder="000-000000-00" />
              </div>
            </div>
          )}

          <div style={S.row2}>
            <div style={S.field}>
              <label style={S.label}>Responsable</label>
              <input style={S.input} value={form.responsable || ''} onChange={e => set('responsable', e.target.value)} placeholder="Nombre del responsable" />
            </div>
            <div style={S.field}>
              <label style={S.label}>Saldo inicial {caja ? '(⚠️ edita con cuidado)' : ''}</label>
              <input type="number" style={S.input} value={form.saldo} onChange={e => set('saldo', e.target.value)} min="0" />
            </div>
          </div>

          <div style={S.field}>
            <label style={S.label}>Notas internas</label>
            <textarea style={{ ...S.input, height: 56, resize: 'vertical' }} value={form.notas || ''} onChange={e => set('notas', e.target.value)} />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <input type="checkbox" id="activa" checked={form.activa} onChange={e => set('activa', e.target.checked)} style={{ width: 16, height: 16 }} />
            <label htmlFor="activa" style={{ fontSize: 13, fontWeight: 600, color: '#374151', cursor: 'pointer' }}>Caja activa</label>
          </div>
        </div>
        <div style={S.modalFooter}>
          <button onClick={onClose} style={S.btnSecondary}>Cancelar</button>
          <button onClick={handleSave} disabled={saving} style={S.btnPrimary}>
            {saving ? 'Guardando...' : caja ? 'Guardar cambios' : 'Crear caja'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Modal Traslado entre Cajas ──────────────────────────────────────────────
// ✅ CAJA-REDISENO-001: modal para registrar otros ingresos no operacionales.
// Recuperación de cartera, venta de chatarra, etc. Solo mueve la caja y deja
// huella — NO suma al ERI (ese ingreso ya se reconoció, o es esporádico).
function ModalOtroIngreso({ cajas, onSave, onClose }) {
  const [cajaId, setCajaId] = useState('');
  const [concepto, setConcepto] = useState('Recuperación de cartera');
  const [monto, setMonto] = useState('');
  const [nota, setNota] = useState('');
  const [fecha, setFecha] = useState(() => new Date().toISOString().slice(0, 10));
  const [saving, setSaving] = useState(false);

  // Conceptos base (el suscriptor puede tener más configurados en el futuro)
  const conceptos = ['Recuperación de cartera', 'Venta de chatarra', 'Reintegro', 'Ajuste de saldo', 'Otro ingreso'];

  const guardar = async () => {
    if (!cajaId) return alert('Selecciona la caja');
    if (!monto || Number(monto) <= 0) return alert('El valor debe ser mayor a cero');
    if (!concepto.trim()) return alert('El concepto es obligatorio');
    setSaving(true);
    await onSave({ cajaId, concepto, monto, nota, fecha });
    setSaving(false);
  };

  return (
    <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.5)', zIndex: 1100, display: 'flex', justifyContent: 'center', alignItems: 'center', padding: 20 }} onClick={onClose}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 18, width: '100%', maxWidth: 460, overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.3)' }}>
        <div style={{ background: 'linear-gradient(135deg,#0891b2,#0e7490)', padding: '18px 22px', color: '#fff' }}>
          <div style={{ fontSize: 18, fontWeight: 800 }}>➕ Otro ingreso / Ajuste</div>
          <div style={{ fontSize: 12, opacity: 0.85, marginTop: 2 }}>Ingresa dinero a una caja con su concepto y huella</div>
        </div>
        <div style={{ padding: '20px 22px', display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ background: '#ecfeff', border: '1px solid #a5f3fc', borderRadius: 10, padding: '10px 12px', fontSize: 12, color: '#0e7490' }}>
            💡 Esto suma a la caja y queda registrado con auditoría. No afecta la utilidad del ERI (es un movimiento de tesorería, no una venta).
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 700, color: '#475569' }}>Caja destino *</label>
            <select value={cajaId} onChange={e => setCajaId(e.target.value)} style={{ width: '100%', padding: '10px 12px', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 14, marginTop: 4 }}>
              <option value="">— Selecciona —</option>
              {cajas.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
            </select>
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 700, color: '#475569' }}>Concepto *</label>
            <select value={concepto} onChange={e => setConcepto(e.target.value)} style={{ width: '100%', padding: '10px 12px', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 14, marginTop: 4 }}>
              {conceptos.map(c => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 700, color: '#475569' }}>Valor *</label>
            <input type="number" value={monto} onChange={e => setMonto(e.target.value)} placeholder="0"
              style={{ width: '100%', padding: '10px 12px', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 16, fontWeight: 700, marginTop: 4 }} />
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 700, color: '#475569' }}>Nota / descripción</label>
            <input value={nota} onChange={e => setNota(e.target.value)} placeholder="Ej: abono cliente Pérez, factura vieja..."
              style={{ width: '100%', padding: '10px 12px', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 14, marginTop: 4 }} />
          </div>
          <div>
            <label style={{ fontSize: 12, fontWeight: 700, color: '#475569' }}>Fecha</label>
            <input type="date" value={fecha} onChange={e => setFecha(e.target.value)}
              style={{ width: '100%', padding: '10px 12px', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 14, marginTop: 4 }} />
          </div>
          <div style={{ display: 'flex', gap: 10, marginTop: 4 }}>
            <button onClick={onClose} style={{ flex: 1, padding: '12px', background: '#f1f5f9', color: '#475569', border: 'none', borderRadius: 10, fontWeight: 700, cursor: 'pointer' }}>Cancelar</button>
            <button onClick={guardar} disabled={saving} style={{ flex: 2, padding: '12px', background: 'linear-gradient(135deg,#0891b2,#0e7490)', color: '#fff', border: 'none', borderRadius: 10, fontWeight: 700, cursor: 'pointer' }}>
              {saving ? '⏳ Guardando...' : '✅ Registrar ingreso'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function ModalTraslado({ cajas, onTraslado, onClose }) {
  const [cajaOrigenId, setCajaOrigenId] = useState('');
  const [cajaDestinoId, setCajaDestinoId] = useState('');
  const [monto, setMonto] = useState('');
  const [concepto, setConcepto] = useState('');
  const [saving, setSaving] = useState(false);

  const cajaOrigen = cajas.find(c => c.id === cajaOrigenId);
  const cajaDestino = cajas.find(c => c.id === cajaDestinoId);

  const handleTraslado = async () => {
    if (!cajaOrigenId || !cajaDestinoId) return alert('Selecciona origen y destino');
    if (cajaOrigenId === cajaDestinoId) return alert('Origen y destino no pueden ser iguales');
    if (!monto || Number(monto) <= 0) return alert('Ingresa un monto válido');
    if (cajaOrigen && cajaOrigen.saldo !== null && cajaOrigen.saldo !== undefined && Number(monto) > cajaOrigen.saldo) return alert(`Saldo insuficiente. Disponible: ${fmt(cajaOrigen.saldo)}`);
    setSaving(true);
    await onTraslado({ cajaOrigenId, cajaDestinoId, monto: Number(monto), concepto: concepto || `Traslado de ${cajaOrigen?.nombre} a ${cajaDestino?.nombre}` });
    setSaving(false);
  };

  return (
    <div style={S.overlay}>
      <div style={{ ...S.modal, maxWidth: 480 }}>
        <div style={S.modalHeader}>
          <h3 style={S.modalTitle}>🔄 Traslado entre Cajas</h3>
          <button onClick={onClose} style={S.closeBtn}>✕</button>
        </div>
        <div style={S.modalBody}>
          <div style={{ background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: 8, padding: 12, marginBottom: 14, fontSize: 12, color: '#0369a1' }}>
            💡 Un traslado mueve dinero entre tus cajas. <strong>No es un ingreso ni un egreso</strong> — no afecta el resultado de la empresa.
          </div>
          <div style={S.field}>
            <label style={S.label}>Sale de (caja origen) *</label>
            <select style={S.select} value={cajaOrigenId} onChange={e => setCajaOrigenId(e.target.value)}>
              <option value="">— Seleccionar —</option>
              {cajas.filter(c => c.activa).map(c => <option key={c.id} value={c.id}>{labelCajaSelector(c)}</option>)}
            </select>
            {cajaOrigen && cajaOrigen.saldo !== null && cajaOrigen.saldo !== undefined && <div style={{ fontSize: 11, color: '#16a34a', marginTop: 4 }}>Disponible: {fmt(cajaOrigen.saldo)}</div>}
          </div>
          <div style={{ textAlign: 'center', fontSize: 22, color: '#94a3b8', margin: '2px 0' }}>⬇️</div>
          <div style={S.field}>
            <label style={S.label}>Entra a (caja destino) *</label>
            <select style={S.select} value={cajaDestinoId} onChange={e => setCajaDestinoId(e.target.value)}>
              <option value="">— Seleccionar —</option>
              {cajas.filter(c => c.activa && c.id !== cajaOrigenId).map(c => <option key={c.id} value={c.id}>{labelCajaSelector(c)}</option>)}
            </select>
          </div>
          <div style={S.field}>
            <label style={S.label}>Monto *</label>
            <input type="number" style={S.input} value={monto} onChange={e => setMonto(e.target.value)} placeholder="0" min="0" />
          </div>
          <div style={S.field}>
            <label style={S.label}>Concepto (opcional)</label>
            <input style={S.input} value={concepto} onChange={e => setConcepto(e.target.value)} placeholder="Ej: Depósito a banco, Fondo para mensajero..." />
          </div>
          {cajaOrigen && cajaDestino && monto && (
            <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 10, padding: 14, fontSize: 13 }}>
              <div style={{ fontWeight: 700, color: '#166534', marginBottom: 6 }}>Resumen del traslado:</div>
              <div style={{ color: '#dc2626' }}>📤 Sale de: <strong>{cajaOrigen.nombre}</strong></div>
              <div style={{ color: '#16a34a', marginTop: 4 }}>📥 Entra a: <strong>{cajaDestino.nombre}</strong></div>
              <div style={{ fontWeight: 800, fontSize: 18, color: '#1e293b', marginTop: 8 }}>{fmt(monto)}</div>
            </div>
          )}
        </div>
        <div style={S.modalFooter}>
          <button onClick={onClose} style={S.btnSecondary}>Cancelar</button>
          <button onClick={handleTraslado} disabled={saving} style={{ ...S.btnPrimary, background: 'linear-gradient(135deg,#0284c7,#0369a1)' }}>
            {saving ? 'Procesando...' : '🔄 Confirmar traslado'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// ✅ CAJA-TRASLADO-001 — Corregir / eliminar un traslado ya registrado
// ─────────────────────────────────────────────────────────────────────────────
// Caso real: se digitó $6.200 donde iban $620. Antes el traslado quedaba fijo y
// tocaba "arreglarlo" con un movimiento manual de ajuste, que ensucia el
// consolidado. Ahora se corrige el traslado mismo: el backend revierte el
// efecto viejo y aplica el nuevo en una sola transacción sobre las dos cajas.
//
// CORREGIR es lo que se usa para un error de digitación (el traslado sí existió).
// ELIMINAR es para un traslado que nunca debió existir. Los movimientos se
// borran, pero el traslado completo queda en audit_logs.
// ═════════════════════════════════════════════════════════════════════════════
function ModalTrasladoEditar({ traslado, cajas, onGuardar, onEliminar, onClose }) {
  const [monto, setMonto] = useState(String(traslado?.monto ?? ''));
  const [concepto, setConcepto] = useState(traslado?.concepto || '');
  const [cajaOrigenId, setCajaOrigenId] = useState(traslado?.cajaId || '');
  const [cajaDestinoId, setCajaDestinoId] = useState(traslado?.cajaDestinoId || '');
  const [pin, setPin] = useState('');
  const [motivo, setMotivo] = useState('');
  const [modo, setModo] = useState('editar'); // 'editar' | 'eliminar'
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const montoOriginal = Number(traslado?.monto) || 0;
  const montoNum = Number(monto) || 0;
  const diferencia = montoNum - montoOriginal;
  const origen = cajas.find(c => c.id === cajaOrigenId);
  const destino = cajas.find(c => c.id === cajaDestinoId);

  const ejecutar = async () => {
    if (!/^\d{4}$/.test(pin)) { setError('El PIN es de 4 dígitos'); return; }
    setSaving(true); setError('');
    try {
      if (modo === 'eliminar') {
        await onEliminar({ grupoId: traslado.grupoTraslado, pin, motivo });
      } else {
        if (!(montoNum > 0)) { setError('Monto inválido'); setSaving(false); return; }
        if (cajaOrigenId === cajaDestinoId) { setError('Origen y destino no pueden ser la misma caja'); setSaving(false); return; }
        await onGuardar({ grupoId: traslado.grupoTraslado, monto: montoNum, concepto, cajaOrigenId, cajaDestinoId, pin });
      }
    } catch (e) {
      setError(e?.response?.data?.error || 'No se pudo aplicar el cambio');
      setSaving(false);
    }
  };

  return (
    <div style={S.overlay}>
      <div style={{ ...S.modal, maxWidth: 520 }}>
        <div style={S.modalHeader}>
          <h3 style={S.modalTitle}>{modo === 'eliminar' ? '🗑️ Eliminar traslado' : '✏️ Corregir traslado'}</h3>
          <button onClick={onClose} style={S.closeBtn}>✕</button>
        </div>
        <div style={S.modalBody}>

          {/* Selector de acción */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
            {[{ k: 'editar', t: '✏️ Corregir' }, { k: 'eliminar', t: '🗑️ Eliminar' }].map(o => (
              <button key={o.k} onClick={() => { setModo(o.k); setError(''); }}
                style={{
                  flex: 1, padding: '9px 12px', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer',
                  border: modo === o.k ? '2px solid #4f46e5' : '1.5px solid #e2e8f0',
                  background: modo === o.k ? '#eef2ff' : '#fff',
                  color: modo === o.k ? '#4338ca' : '#64748b'
                }}>{o.t}</button>
            ))}
          </div>

          <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: 12, marginBottom: 14, fontSize: 12.5, color: '#475569' }}>
            <div style={{ fontWeight: 700, color: '#1e293b', marginBottom: 4 }}>Traslado original</div>
            <div>{fmt(montoOriginal)} · {traslado?.concepto || 'Sin concepto'}</div>
            <div style={{ fontSize: 11, color: '#94a3b8', marginTop: 3 }}>{traslado?.grupoTraslado}</div>
          </div>

          {modo === 'editar' ? (
            <>
              <div style={S.field}>
                <label style={S.label}>Monto correcto *</label>
                <input type="number" style={S.input} value={monto} onChange={e => setMonto(e.target.value)} min="0" />
                {montoNum > 0 && diferencia !== 0 && (
                  <div style={{ fontSize: 11.5, marginTop: 4, color: diferencia < 0 ? '#16a34a' : '#dc2626' }}>
                    {diferencia < 0
                      ? `Vuelven ${fmt(Math.abs(diferencia))} a "${origen?.nombre || 'origen'}"`
                      : `Salen ${fmt(diferencia)} más de "${origen?.nombre || 'origen'}"`}
                  </div>
                )}
              </div>
              <div style={S.field}>
                <label style={S.label}>Concepto</label>
                <input style={S.input} value={concepto} onChange={e => setConcepto(e.target.value)} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div style={S.field}>
                  <label style={S.label}>Sale de</label>
                  <select style={S.select} value={cajaOrigenId} onChange={e => setCajaOrigenId(e.target.value)}>
                    {cajas.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                  </select>
                </div>
                <div style={S.field}>
                  <label style={S.label}>Entra a</label>
                  <select style={S.select} value={cajaDestinoId} onChange={e => setCajaDestinoId(e.target.value)}>
                    {cajas.filter(c => c.id !== cajaOrigenId).map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                  </select>
                </div>
              </div>
              {origen && destino && montoNum > 0 && (
                <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 10, padding: 12, fontSize: 12.5, color: '#166534', marginBottom: 14 }}>
                  Queda: <strong>{fmt(montoNum)}</strong> · 📤 {origen.nombre} → 📥 {destino.nombre}
                </div>
              )}
            </>
          ) : (
            <>
              <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: 10, padding: 12, marginBottom: 14, fontSize: 12.5, color: '#991b1b', lineHeight: 1.6 }}>
                Se borran los dos movimientos y los saldos vuelven como estaban.
                El traslado queda registrado en <strong>auditoría</strong>.
                <div style={{ marginTop: 6 }}>
                  Si el traslado sí existió y solo está mal el monto, usá <strong>Corregir</strong>.
                </div>
              </div>
              <div style={S.field}>
                <label style={S.label}>Motivo (queda en auditoría)</label>
                <input style={S.input} value={motivo} onChange={e => setMotivo(e.target.value)}
                  placeholder="Ej: traslado digitado dos veces" />
              </div>
            </>
          )}

          <div style={S.field}>
            <label style={S.label}>PIN (4 dígitos) *</label>
            <input type="password" inputMode="numeric" maxLength={4}
              style={{ ...S.input, textAlign: 'center', letterSpacing: 10, fontWeight: 800, fontSize: 18 }}
              value={pin} onChange={e => { setPin(e.target.value.replace(/\D/g, '').slice(0, 4)); setError(''); }}
              placeholder="••••" onKeyDown={e => e.key === 'Enter' && ejecutar()} />
          </div>

          {error && (
            <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: 8, padding: '10px 13px', fontSize: 12.5, color: '#991b1b' }}>{error}</div>
          )}
        </div>
        <div style={S.modalFooter}>
          <button onClick={onClose} style={S.btnSecondary}>Cancelar</button>
          <button onClick={ejecutar} disabled={saving}
            style={{ ...S.btnPrimary, background: modo === 'eliminar' ? 'linear-gradient(135deg,#dc2626,#b91c1c)' : 'linear-gradient(135deg,#6366f1,#4f46e5)' }}>
            {saving ? 'Aplicando...' : (modo === 'eliminar' ? '🗑️ Eliminar traslado' : '✏️ Guardar corrección')}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Modal Movimiento Manual — CTRL-005 ──────────────────────────────────────
function ModalMovimiento({ cajas, onSave, onClose, ordenesPendientes = [] }) {
  const [form, setForm] = useState({ 
    cajaId: '', 
    tipo: 'ingreso', 
    monto: '', 
    concepto: '', 
    notas: '',
    metodoPago: 'EFECTIVO',
    ordenIds: [],
    comprobante: null,
    mensajeroId: ''
  });
  const [saving, setSaving] = useState(false);
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));

  const handleOrdenesChange = (selectedIds) => {
    set('ordenIds', selectedIds);
    if (selectedIds.length > 0) {
      const total = ordenesPendientes
        .filter(o => selectedIds.includes(o.id))
        .reduce((sum, o) => sum + (Number(o.cxcSaldo) || 0), 0);
      set('monto', total.toString());
    }
  };

  return (
    <div style={S.overlay}>
      <div style={{ ...S.modal, maxWidth: 500 }}>
        <div style={S.modalHeader}>
          <h3 style={S.modalTitle}>💰 Movimiento de Caja</h3>
          <button onClick={onClose} style={S.closeBtn}>✕</button>
        </div>
        <div style={S.modalBody}>
          
          {/* TIPO: Ingreso/Egreso */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginBottom: 14 }}>
            {[{ v: 'ingreso', label: '📥 Ingreso', color: '#16a34a', bg: '#dcfce7' }, { v: 'egreso', label: '📤 Egreso', color: '#dc2626', bg: '#fee2e2' }].map(op => (
              <button key={op.v} onClick={() => set('tipo', op.v)} style={{
                padding: 14, borderRadius: 10, border: `2px solid ${form.tipo === op.v ? op.color : '#e2e8f0'}`,
                background: form.tipo === op.v ? op.bg : '#f8fafc', color: form.tipo === op.v ? op.color : '#64748b',
                fontWeight: 700, fontSize: 14, cursor: 'pointer'
              }}>{op.label}</button>
            ))}
          </div>

          {/* CAJA */}
          <div style={S.field}>
            <label style={S.label}>Caja *</label>
            <select style={S.select} value={form.cajaId} onChange={e => set('cajaId', e.target.value)}>
              <option value="">— Seleccionar —</option>
              {cajas.filter(c => c.activa).map(c => <option key={c.id} value={c.id}>{labelCajaSelector(c)}</option>)}
            </select>
          </div>

          {/* MONTO */}
          <div style={S.row2}>
            <div style={S.field}>
              <label style={S.label}>Monto *</label>
              <input type="number" style={S.input} value={form.monto} onChange={e => set('monto', e.target.value)} placeholder="0" min="0" />
            </div>
            
            {/* MÉTODO PAGO (solo si es ingreso) */}
            {form.tipo === 'ingreso' && (
              <div style={S.field}>
                <label style={S.label}>Método de pago *</label>
                <select style={S.select} value={form.metodoPago} onChange={e => set('metodoPago', e.target.value)}>
                  <option value="EFECTIVO">💵 Efectivo</option>
                  <option value="TRANSFERENCIA">🏦 Transferencia</option>
                  <option value="CHEQUE">📄 Cheque</option>
                  <option value="DATAFONO">💳 Datáfono</option>
                </select>
              </div>
            )}
          </div>

          {/* CONCEPTO */}
          <div style={S.field}>
            <label style={S.label}>Concepto *</label>
            <input style={S.input} value={form.concepto} onChange={e => set('concepto', e.target.value)} placeholder="Descripción del movimiento" />
          </div>

          {/* ÓRDENES PENDIENTES (si es ingreso) */}
          {form.tipo === 'ingreso' && ordenesPendientes.length > 0 && (
            <div style={S.field}>
              <label style={S.label}>Órdenes a pagar (opcional)</label>
              <div style={{ 
                maxHeight: 120, 
                overflowY: 'auto', 
                border: '1px solid #e2e8f0', 
                borderRadius: 8, 
                padding: 8,
                backgroundColor: '#f8fafc'
              }}>
                {ordenesPendientes.map(o => (
                  <label key={o.id} style={{ display: 'flex', alignItems: 'center', padding: 8, cursor: 'pointer' }}>
                    <input 
                      type="checkbox" 
                      checked={form.ordenIds.includes(o.id)}
                      onChange={e => {
                        const newIds = e.target.checked 
                          ? [...form.ordenIds, o.id]
                          : form.ordenIds.filter(id => id !== o.id);
                        handleOrdenesChange(newIds);
                      }}
                      style={{ marginRight: 8, width: 18, height: 18, cursor: 'pointer' }}
                    />
                    <span style={{ fontSize: 13, color: '#475569' }}>
                      Orden #{o.numero} - {o.cliente} - {fmt(o.cxcSaldo)}
                    </span>
                  </label>
                ))}
              </div>
              {form.ordenIds.length > 0 && (
                <span style={{ fontSize: 12, color: '#16a34a', marginTop: 6, display: 'block' }}>
                  ✅ {form.ordenIds.length} orden(es) se marcarán como PAGADA
                </span>
              )}
            </div>
          )}

          {/* COMPROBANTE (si es TRANSFERENCIA) */}
          {form.tipo === 'ingreso' && form.metodoPago === 'TRANSFERENCIA' && (
            <div style={S.field}>
              <label style={S.label}>Comprobante de transferencia (foto)</label>
              <input 
                type="file" 
                accept="image/*" 
                style={S.input}
                onChange={e => set('comprobante', e.target.files?.[0] || null)}
              />
              {form.comprobante && <span style={{ fontSize: 12, color: '#16a34a' }}>✅ Archivo seleccionado</span>}
            </div>
          )}

          {/* MENSAJERO (si hay ordenIds) */}
          {form.ordenIds.length > 0 && (
            <div style={S.field}>
              <label style={S.label}>Mensajero que entrega dinero (opcional)</label>
              <input 
                style={S.input} 
                value={form.mensajeroId} 
                onChange={e => set('mensajeroId', e.target.value)} 
                placeholder="Nombre del mensajero (ej: Maykol)"
              />
            </div>
          )}

          {/* NOTAS */}
          <div style={S.field}>
            <label style={S.label}>Notas</label>
            <textarea style={{ ...S.input, height: 56, resize: 'vertical' }} value={form.notas} onChange={e => set('notas', e.target.value)} />
          </div>

        </div>

        <div style={S.modalFooter}>
          <button onClick={onClose} style={S.btnSecondary}>Cancelar</button>
          <button onClick={async () => {
            if (!form.cajaId || !form.monto || !form.concepto.trim()) {
              return alert('Caja, monto y concepto son requeridos');
            }
            if (form.tipo === 'ingreso' && !form.metodoPago) {
              return alert('Método de pago es requerido para ingresos');
            }
            setSaving(true);
            await onSave(form);
            setSaving(false);
          }} disabled={saving} style={S.btnPrimary}>{saving ? 'Guardando...' : 'Registrar movimiento'}</button>
        </div>
      </div>
    </div>
  );
}

// ─── Principal ───────────────────────────────────────────────────────────────
export default function GestionCaja({ user }) {
  const [tab, setTab] = useState('cajas');
  const [cajas, setCajas] = useState([]);
  const [movimientos, setMovimientos] = useState([]);
  const [ordenesPendientes, setOrdenesPendientes] = useState([]);
  const [empresas, setEmpresas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [modal, setModal] = useState(null);
  const [selected, setSelected] = useState(null);
  const [filtroCaja, setFiltroCaja] = useState('todas');
  const [filtroDesde, setFiltroDesde] = useState('');
  const [filtroHasta, setFiltroHasta] = useState('');
  const [busquedaMov, setBusquedaMov] = useState(''); // ✅ BUSCAR-CAJA-001
  // ✅ CAJA-REDISENO-001: vista de detalle por caja, búsqueda por número, mes
  const [cajaDetalle, setCajaDetalle] = useState(null);
  const [buscarMov, setBuscarMov] = useState('');
  const [mesGrafica, setMesGrafica] = useState(() => new Date().toISOString().slice(0, 7));
  // ✅ FIX CAJA-002: movimientos huérfanos (dinero registrado sin caja destino)
  const [huerfanos, setHuerfanos] = useState([]);
  // ✅ PAGO-CUADRE-005: pagos electrónicos virtuales aún sin validar (dinero
  // real ya recibido en banco que todavía no aparece en ningún cuadre).
  const [pagosVirtualesPendientes, setPagosVirtualesPendientes] = useState([]);
  const [huerfanoCaja, setHuerfanoCaja] = useState({}); // movId → cajaId elegida
  // ✅ CAJA-TRASLADO-001: traslado seleccionado para corregir o eliminar
  const [trasladoSel, setTrasladoSel] = useState(null);
  const puedeEditarTraslados = ['admin', 'tesoreria'].includes(user?.role);

  useEffect(() => { 
    cargarDatos();
    cargarOrdenesPendientes();
  }, []);

  const getHeaders = () => ({ Authorization: `Bearer ${localStorage.getItem('token')}` });

  // ✅ LECTURAS-006: esta llamada leía TODO el histórico de órdenes en cada
  // apertura de Caja y después de cada movimiento. El backend no conoce el
  // filtro cxcEstado y la respuesta llegaba en un formato que el modal no
  // usa, así que la lista de "órdenes pendientes" nunca se mostró. Se deja
  // vacía (mismo resultado en pantalla) hasta rehacerla con la cartera real.
  const cargarOrdenesPendientes = async () => {
    setOrdenesPendientes([]);
  };

  // ── Ola 3: cuadre diario imprimible ─────────────────────────────────────
  const hoyCO = () => new Date(Date.now() - 5 * 3600000).toISOString().split('T')[0];
  const [fechaCuadre, setFechaCuadre] = useState(hoyCO());
  const [cajaCuadre, setCajaCuadre] = useState(''); // '' = consolidado (solo admin)
  const [generandoCuadre, setGenerandoCuadre] = useState(false);

  const imprimirCuadreDiario = async () => {
    // No-admin debe cuadrar una caja específica; si solo tiene una, se usa esa.
    let cajaSeleccion = cajaCuadre;
    if (!esAdminUser && !cajaSeleccion) {
      if (cajasVisibles.length === 1) { cajaSeleccion = cajasVisibles[0].id; setCajaCuadre(cajaSeleccion); }
      else return alert('Selecciona la caja que vas a cuadrar.');
    }
    setGenerandoCuadre(true);
    try {
      const h = getHeaders();
      const [cierreRes, empRes] = await Promise.all([
        axios.get(`${API}/cajas/cierre-diario`, { params: { fecha: fechaCuadre, cajaId: cajaSeleccion || undefined }, headers: h }),
        axios.get(`${API}/companies`, { headers: h }),
      ]);
      const empresasList = empRes.data || [];
      const ok = abrirImpresionCuadreDiario(cierreRes.data, empresasList[0] || {}, empresasList);
      if (!ok) alert('El navegador bloqueó la ventana de impresión. Permite ventanas emergentes.');
    } catch (e) {
      alert(e.response?.data?.error || 'Error generando el cuadre diario');
    }
    setGenerandoCuadre(false);
  };

  const cargarDatos = async () => {
    setLoading(true);
    try {
      const h = getHeaders();
      const [cRes, mRes, empRes] = await Promise.all([
        axios.get(`${API}/cajas`, { headers: h }),
        axios.get(`${API}/cajas/movimientos/todos`, { headers: h }),
        axios.get(`${API}/companies`, { headers: h }),
      ]);
      setCajas(cRes.data || []);
      setMovimientos(mRes.data || []);
      setEmpresas(empRes.data || []);
    } catch (e) {
      console.error('Error cargando caja:', e);
    }
    // ✅ FIX CAJA-002: cargar movimientos huérfanos (dinero sin caja asignada).
    // Va aparte para que un fallo aquí no tumbe la carga principal del módulo.
    try {
      const { data } = await axios.get(`${API}/cajas/movimientos/sin-asignar`, { headers: getHeaders() });
      setHuerfanos(data || []);
    } catch { setHuerfanos([]); }
    // ✅ PAGO-CUADRE-005: pagos electrónicos pendientes de validar, tomados del
    // cuadre consolidado de hoy. Solo admin puede pedir el consolidado; para
    // los demás roles se omite (evita un 403 esperado en consola).
    if (user?.role === 'admin') {
      try {
        const { data } = await axios.get(`${API}/cajas/cierre-diario`,
          { params: { fecha: hoyCO() }, headers: getHeaders() });
        setPagosVirtualesPendientes(data?.pagosVirtualesPendientes || []);
      } catch { setPagosVirtualesPendientes([]); }
    }
    setLoading(false);
  };

  // ✅ FIX CAJA-002: asignar un movimiento huérfano a una caja real
  const asignarHuerfano = async (movId, cajaId) => {
    if (!cajaId) return alert('Selecciona la caja destino.');
    try {
      const { data } = await axios.put(`${API}/cajas/movimientos/${movId}/asignar`,
        { cajaId }, { headers: getHeaders() });
      if (data.duplicado) {
        alert('El dinero de esa orden ya estaba en caja — el movimiento se archivó sin sumar dos veces.');
      }
      await cargarDatos();
    } catch (e) {
      alert(e.response?.data?.error || 'Error al asignar el movimiento');
    }
  };

  const guardarCaja = async (form) => {
    const data = { ...form, saldo: Number(form.saldo) };
    if (selected) {
      try { await axios.put(`${API}/cajas/${selected.id}`, data, { headers: getHeaders() }); } catch { }
      setCajas(p => p.map(c => c.id === selected.id ? { ...c, ...data } : c));
    } else {
      try {
        const res = await axios.post(`${API}/cajas`, data, { headers: getHeaders() });
        setCajas(p => [...p, res.data]);
      } catch {
        setCajas(p => [...p, { id: 'local-' + Date.now(), ...data }]);
      }
    }
    setModal(null); setSelected(null);
  };

  const toggleActiva = async (caja) => {
    const update = { activa: !caja.activa };
    try { await axios.put(`${API}/cajas/${caja.id}`, update, { headers: getHeaders() }); } catch { }
    setCajas(p => p.map(c => c.id === caja.id ? { ...c, ...update } : c));
  };

  const hacerTraslado = async ({ cajaOrigenId, cajaDestinoId, monto, concepto }) => {
    const origen = cajas.find(c => c.id === cajaOrigenId);
    const destino = cajas.find(c => c.id === cajaDestinoId);
    try {
      await axios.post(`${API}/cajas/traslado`, { cajaOrigenId, cajaDestinoId, monto, concepto }, { headers: getHeaders() });
    } catch { }
    setCajas(p => p.map(c => {
      if (c.id === cajaOrigenId) return { ...c, saldo: (c.saldo || 0) - monto };
      if (c.id === cajaDestinoId) return { ...c, saldo: (c.saldo || 0) + monto };
      return c;
    }));
    const now = new Date().toISOString();
    setMovimientos(p => [
      { id: 'ts-' + Date.now(), tipo: 'traslado_salida', cajaId: cajaOrigenId, cajaDestinoId, monto, concepto, createdAt: now },
      { id: 'te-' + Date.now(), tipo: 'traslado_entrada', cajaId: cajaDestinoId, cajaOrigenId, monto, concepto, createdAt: now },
      ...p
    ]);
    setModal(null);
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // ✅ CAJA-TRASLADO-001 — corregir / eliminar un traslado ya registrado
  // Se recarga desde el servidor (no optimista): estas operaciones tocan hasta
  // cuatro saldos a la vez y lo que importa es ver la verdad de la base.
  // ═══════════════════════════════════════════════════════════════════════════
  const corregirTraslado = async ({ grupoId, monto, concepto, cajaOrigenId, cajaDestinoId, pin }) => {
    await axios.put(`${API}/cajas/traslado/${grupoId}`,
      { monto, concepto, cajaOrigenId, cajaDestinoId, pin }, { headers: getHeaders() });
    setTrasladoSel(null);
    await cargarDatos();
    alert('✅ Traslado corregido. Los saldos de las cajas ya quedaron ajustados.');
  };

  const eliminarTraslado = async ({ grupoId, pin, motivo }) => {
    await axios.delete(`${API}/cajas/traslado/${grupoId}`,
      { headers: getHeaders(), data: { pin, motivo } });
    setTrasladoSel(null);
    await cargarDatos();
    alert('✅ Traslado eliminado. Los saldos volvieron como estaban y quedó constancia en auditoría.');
  };

  // ✅ CAJA-REDISENO-001: registrar otro ingreso (recuperación de cartera,
  // chatarra...). Llama al endpoint /cajas/otro-ingreso ya construido. Solo
  // mueve caja + huella; NO afecta el ERI (decisión contable de Sandra).
  const registrarOtroIngreso = async ({ cajaId, concepto, monto, nota, fecha }) => {
    try {
      await axios.post(`${API}/cajas/otro-ingreso`,
        { cajaId, concepto, monto: Number(monto), nota, fecha },
        { headers: getHeaders() });
      setModal(null);
      await cargarDatos();
    } catch (e) {
      alert(e.response?.data?.error || 'Error al registrar el ingreso');
    }
  };

 const registrarMovimiento = async (form) => {
  try {
    // ✅ VALIDACIONES OBLIGATORIAS
    if (!form.cajaId || !form.monto || !form.concepto.trim()) {
      return alert('Caja, monto y concepto son requeridos');
    }
    if (form.tipo === 'ingreso' && !form.metodoPago) {
      return alert('Método de pago es requerido para ingresos');
    }

    // Si es ingreso, envía a /ingresos (CTRL-005)
    if (form.tipo === 'ingreso') {
      await axios.post(`${API}/cajas/ingresos`, {
        cajaId: form.cajaId,
        monto: form.monto,
        concepto: form.concepto,
        metodoPago: form.metodoPago,
        ordenIds: form.ordenIds,
        mensajeroId: form.mensajeroId,
        comprobante: form.comprobante
      }, { headers: getHeaders() });
    } else {
      
        // Si es egreso, POST a /egresos (ruta existente)
        await axios.post(`${API}/cajas/egresos`, {
          cajaId: form.cajaId,
          monto: form.monto,
          concepto: form.concepto,
          notas: form.notas
        }, { headers: getHeaders() });
      }
      
      // Recargar cajas y órdenes
      await cargarDatos();
      await cargarOrdenesPendientes();
      setModal(null);
      alert('Movimiento registrado correctamente');
    } catch (e) {
      console.error('Error registrando movimiento:', e);
      alert('Error: ' + (e.response?.data?.error || e.message || 'Error desconocido'));
    }
  };

  const movFiltrados = movimientos.filter(m => {
    if (filtroCaja !== 'todas' && m.cajaId !== filtroCaja) return false;
    if (filtroDesde && m.createdAt && new Date(m.createdAt) < new Date(filtroDesde)) return false;
    if (filtroHasta && m.createdAt && new Date(m.createdAt) > new Date(filtroHasta + 'T23:59:59')) return false;
    // ✅ BUSCAR-CAJA-001: buscar en el consolidado por orden, concepto o quien
    // lo creó — para saber a qué caja entró el dinero de una orden sin
    // recorrer caja por caja.
    if (busquedaMov.trim()) {
      const q = busquedaMov.trim().toLowerCase();
      const cajaNombre = (cajas.find(c => c.id === m.cajaId)?.nombre || '').toLowerCase();
      const coincide = (m.concepto || '').toLowerCase().includes(q) ||
        (m.referencia || '').toLowerCase().includes(q) ||
        cajaNombre.includes(q) ||
        (m.creadoPor || '').toLowerCase().includes(q) ||
        String(m.monto || '').includes(q.replace(/[.$\s]/g, ''));
      if (!coincide) return false;
    }
    return true;
  });
  // ── Opción A (regla de negocio): un no-admin SOLO ve sus cajas de
  // efectivo (donde es responsable). Las demás existen para los selectores
  // de operación (egresos por banco, traslados) pero no se muestran aquí.
  const esAdminUser = user?.role === 'admin';
  const cajasVisibles = cajas.filter(c => c.activa && (esAdminUser || c.propia));
  const totalSaldo = cajasVisibles.filter(c => c.saldo !== null && c.saldo !== undefined).reduce((a, c) => a + Number(c.saldo || 0), 0);
  const hayReservadas = !esAdminUser;

  // ✅ MOVIMIENTOS-SIGNO-001: estos helpers ahora delegan en utils/movimientos.
  // Se conservan los nombres locales para no tocar los puntos de uso existentes.
  const iconTipo = iconoDe;
  const colorTipo = colorDe;
  const esPositivo = esEntrada;

  if (loading) return <div style={{ padding: 40, textAlign: 'center', color: '#64748b' }}>⏳ Cargando cajas...</div>;

  return (
    <div style={S.page}>
      <div style={S.pageHeader}>
        <div>
          <h2 style={S.pageTitle}>🏦 Caja</h2>
          <p style={S.pageSubtitle}>Saldos · Movimientos · Traslados entre cajas</p>
        </div>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {/* Ola 3: cuadre diario — se selecciona QUÉ caja se cuadra.
              Admin puede además generar el consolidado de todo el negocio. */}
          {(esAdminUser || cajasVisibles.length > 0) && (
            <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
              <select value={cajaCuadre} onChange={e => setCajaCuadre(e.target.value)}
                style={{ padding: '9px 10px', border: '1px solid #e2e8f0', borderRadius: 9, fontSize: 13, maxWidth: 190 }}>
                {esAdminUser && <option value="">📊 Todas (consolidado)</option>}
                {cajasVisibles.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
              </select>
              <input type="date" value={fechaCuadre} onChange={e => setFechaCuadre(e.target.value)}
                style={{ padding: '9px 10px', border: '1px solid #e2e8f0', borderRadius: 9, fontSize: 13 }} />
              <button onClick={imprimirCuadreDiario} disabled={generandoCuadre}
                style={{ ...S.btnPrimary, background: generandoCuadre ? '#9ca3af' : 'linear-gradient(135deg,#16a34a,#15803d)' }}>
                {generandoCuadre ? '⏳ Generando...' : '🖨️ Cuadre del día'}
              </button>
            </div>
          )}
          {tab === 'movimientos' && (
            <>
              <button onClick={async () => {
                try {
                  if (!filtroDesde || !filtroHasta) {
                    return alert('Selecciona rango de fechas para exportar');
                  }
                  
                  const h = getHeaders();
                  const { data } = await axios.get(`${API}/cajas/movimientos/exportar`, {
                    params: {
                      fechaDesde: filtroDesde,
                      fechaHasta: filtroHasta,
                      cajaId: filtroCaja !== 'todas' ? filtroCaja : null
                    },
                    headers: h
                  });
                  
                  if (!data.movimientos || data.movimientos.length === 0) {
                    return alert('No hay movimientos en ese periodo para exportar.');
                  }
                  // ✅ FIX EXPORTAR-CAJA-001: exportarExcel exige (datos, columnas,
                  // nombre) — se llamaba sin columnas y "columnas.map" reventaba
                  // ("t.map is not a function"). Además la caja se exporta con su
                  // NOMBRE legible, no con el id.
                  const columnasExport = [
                    { label: 'Fecha', key: 'FECHA' },
                    { label: 'Concepto', key: 'CONCEPTO' },
                    { label: 'Caja', getValue: (f) => cajas.find(c => c.id === f.CAJA)?.nombre || f.CAJA || '' },
                    { label: 'Tipo', key: 'TIPO' },
                    { label: 'Monto', key: 'MONTO' },
                    { label: 'Referencia', key: 'REFERENCIA' },
                    { label: 'Método pago', key: 'MÉTODO PAGO' },
                    { label: 'Creado por', key: 'CREADO POR' }
                  ];
                  const nombreCaja = filtroCaja !== 'todas'
                    ? (cajas.find(c => c.id === filtroCaja)?.nombre || 'Caja').replace(/\s+/g, '_')
                    : 'Todas';
                  exportarExcel(data.movimientos, columnasExport, `Movimientos_${nombreCaja}_${filtroDesde}_a_${filtroHasta}`);
                  alert(`✅ Exportados ${data.totalRegistros} movimientos`);
                } catch (e) {
                  console.error('Error exportando:', e);
                  alert('Error al exportar: ' + e.message);
                }
              }} style={{ ...S.actionBtn, fontSize: 12, padding: '8px 14px' }}>
                📥 Exportar
              </button>
              <button onClick={() => setModal('otro-ingreso')} style={{ ...S.btnPrimary, background: 'linear-gradient(135deg,#0891b2,#0e7490)' }}>➕ Otro ingreso</button>
              <button onClick={() => setModal('movimiento')} style={S.btnPrimary}>+ Movimiento manual</button>
            </>
          )}
          {tab === 'traslados' && (
            <button onClick={() => setModal('traslado')} style={{ ...S.btnPrimary, background: 'linear-gradient(135deg,#0284c7,#0369a1)' }}>🔄 Nuevo traslado</button>
          )}
        </div>
      </div>

      {/* ✅ PAGO-CUADRE-005: pagos electrónicos ya recibidos en banco pero aún
          sin validar — mientras no se validan, ese dinero real no aparece en
          ningún cuadre de caja. Solo informativa por ahora (la validación se
          hace desde Órdenes / Tesorería). */}
      {esAdminUser && pagosVirtualesPendientes.length > 0 && (
        <div style={{ background: '#fffbeb', border: '2px solid #f59e0b', borderRadius: 14, padding: '16px 20px', marginBottom: 18 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: '#92400e', marginBottom: 4 }}>
            🕓 Pagos electrónicos pendientes de validar ({pagosVirtualesPendientes.length}) · {fmt(pagosVirtualesPendientes.reduce((a, p) => a + (Number(p.monto) || 0), 0))}
          </div>
          <div style={{ fontSize: 12, color: '#a16207', marginBottom: 12 }}>
            Estos pagos ya se recibieron por banco pero siguen sin validar — hasta que se validen, no aparecen en el cuadre de caja. Valídalos desde Órdenes o Tesorería.
          </div>
          {pagosVirtualesPendientes.map(p => (
            <div key={p.ordenId} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', background: '#fff', borderRadius: 10, padding: '10px 14px', marginBottom: 8, border: '1px solid #fde68a' }}>
              <div style={{ flex: 1, minWidth: 180 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#334155' }}>{p.clienteNombre || 'Cliente'} · {p.numeroOrden || ''}</div>
                <div style={{ fontSize: 11, color: '#94a3b8' }}>{p.formaPago || ''}</div>
              </div>
              <div style={{ fontSize: 13, fontWeight: 800, color: '#b45309' }}>{fmt(p.monto)}</div>
            </div>
          ))}
        </div>
      )}

      {/* ✅ FIX CAJA-002: ALERTA DE DINERO SIN CAJA — antes estos movimientos
          eran invisibles y el dinero "desaparecía" del sistema (caso OS-0187).
          El admin los ve aquí y los asigna a la caja correcta. */}
      {esAdminUser && huerfanos.length > 0 && (
        <div style={{ background: '#fffbeb', border: '2px solid #f59e0b', borderRadius: 14, padding: '16px 20px', marginBottom: 18 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: '#92400e', marginBottom: 4 }}>
            ⚠️ Dinero registrado SIN caja asignada ({huerfanos.length})
          </div>
          <div style={{ fontSize: 12, color: '#a16207', marginBottom: 12 }}>
            Estos pagos se registraron pero no entraron a ninguna caja. Asigna cada uno a su caja para que el saldo quede correcto.
          </div>
          {huerfanos.map(m => (
            <div key={m.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap', background: '#fff', borderRadius: 10, padding: '10px 14px', marginBottom: 8, border: '1px solid #fde68a' }}>
              <div style={{ flex: 1, minWidth: 180 }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: '#334155' }}>{m.concepto || 'Movimiento'}</div>
                <div style={{ fontSize: 11, color: '#94a3b8' }}>
                  {fechaMovISO(m) || '—'}{m.referencia ? ` · ${m.referencia}` : ''}{m.formaPago ? ` · ${m.formaPago}` : ''}
                </div>
              </div>
              <div style={{ fontWeight: 800, fontSize: 15, color: colorDe(m.tipo) }}>
                {m.tipo === 'egreso' ? '-' : '+'}{fmt(Math.abs(Number(m.monto) || 0))}
              </div>
              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <select value={huerfanoCaja[m.id] || ''} onChange={e => setHuerfanoCaja(p => ({ ...p, [m.id]: e.target.value }))}
                  style={{ padding: '7px 10px', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 12, maxWidth: 180 }}>
                  <option value="">— Caja destino —</option>
                  {cajasVisibles.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
                </select>
                <button onClick={() => asignarHuerfano(m.id, huerfanoCaja[m.id])}
                  style={{ padding: '7px 14px', background: 'linear-gradient(135deg,#16a34a,#15803d)', color: '#fff', border: 'none', borderRadius: 8, cursor: 'pointer', fontWeight: 700, fontSize: 12 }}>
                  Asignar
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* ✅ CAJA-REDISENO-001: HERO de saldo total — una sola tarjeta destacada
          en vez de la fila de KPIs que duplicaba los saldos de "Mis Cajas". */}
      <div style={{
        background: 'linear-gradient(135deg, #1e293b 0%, #4f46e5 100%)',
        borderRadius: 18, padding: '22px 26px', marginBottom: 18, color: '#fff',
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        flexWrap: 'wrap', gap: 16, boxShadow: '0 10px 30px rgba(79,70,229,0.25)'
      }}>
        <div>
          <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: 1, color: '#c7d2fe', textTransform: 'uppercase' }}>
            Control360 · {esAdminUser ? 'Saldo total consolidado' : 'Total a tu cargo'}
          </div>
          <div style={{ fontSize: 34, fontWeight: 800, marginTop: 4, letterSpacing: -0.5 }}>{fmt(totalSaldo)}</div>
          <div style={{ fontSize: 13, color: '#a5b4fc', marginTop: 2 }}>
            {cajasVisibles.length} {cajasVisibles.length === 1 ? 'caja activa' : 'cajas activas'}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
          {(() => {
            const efectivo = cajasVisibles.filter(c => (c.nombre || '').toLowerCase().includes('efectivo') || c.tipo === 'Efectivo').reduce((a, c) => a + Number(c.saldo || 0), 0);
            const bancos = cajasVisibles.filter(c => c.tipo === 'Banco' || c.tipo === 'Nequi/Daviplata').reduce((a, c) => a + Number(c.saldo || 0), 0);
            const Pill = ({ label, valor, icon }) => (
              <div style={{ background: 'rgba(255,255,255,0.12)', borderRadius: 12, padding: '10px 16px', minWidth: 120 }}>
                <div style={{ fontSize: 11, color: '#c7d2fe' }}>{icon} {label}</div>
                <div style={{ fontSize: 17, fontWeight: 800, marginTop: 2 }}>{fmt(valor)}</div>
              </div>
            );
            return <>
              <Pill label="Efectivo" valor={efectivo} icon="💵" />
              <Pill label="Bancos / Digital" valor={bancos} icon="🏦" />
            </>;
          })()}
        </div>
      </div>

      {/* Filtros — solo en movimientos */}
      {tab === 'movimientos' && (
        <div style={{ display: 'flex', gap: 10, marginBottom: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <select style={{ ...S.select, maxWidth: 220 }} value={filtroCaja} onChange={e => setFiltroCaja(e.target.value)}>
            <option value="todas">Todas las cajas</option>
            {cajas.map(c => <option key={c.id} value={c.id}>{c.nombre}</option>)}
          </select>
          <input type="date" style={{ ...S.input, maxWidth: 160 }} value={filtroDesde} onChange={e => setFiltroDesde(e.target.value)} title="Desde" />
          <input type="date" style={{ ...S.input, maxWidth: 160 }} value={filtroHasta} onChange={e => setFiltroHasta(e.target.value)} title="Hasta" />
          {/* ✅ BUSCAR-CAJA-001: buscador del consolidado de movimientos */}
          <input style={{ ...S.input, flex: '1 1 200px', minWidth: 170 }}
            placeholder="🔍 Buscar orden, concepto, caja o monto..."
            value={busquedaMov} onChange={e => setBusquedaMov(e.target.value)} />
          {(filtroDesde || filtroHasta || filtroCaja !== 'todas' || busquedaMov) && (
            <button onClick={() => { setFiltroDesde(''); setFiltroHasta(''); setFiltroCaja('todas'); setBusquedaMov(''); }} style={{ padding: '8px 14px', background: '#fee2e2', color: '#991b1b', border: 'none', borderRadius: 7, cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>✕ Limpiar</button>
          )}
        </div>
      )}

      {/* Tabs */}
      <div style={S.tabs}>
        {[{ key: 'cajas', label: '🏦 Mis Cajas' }, { key: 'movimientos', label: '📋 Movimientos' }, { key: 'traslados', label: '🔄 Traslados entre cajas' }].map(t => (
          <button key={t.key} onClick={() => setTab(t.key)} style={{
            ...S.tabBtn,
            background: tab === t.key ? '#fff' : 'transparent',
            color: tab === t.key ? '#4f46e5' : '#64748b',
            borderBottom: tab === t.key ? '2px solid #4f46e5' : '2px solid transparent',
            fontWeight: tab === t.key ? 700 : 500,
          }}>{t.label}</button>
        ))}
      </div>

      {tab === 'cajas' && (
        <div>
          {cajasVisibles.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '60px 20px', color: '#94a3b8' }}>
              <div style={{ fontSize: 48, marginBottom: 12 }}>🏦</div>
              <div style={{ fontWeight: 700, fontSize: 16, marginBottom: 8 }}>No hay cajas configuradas</div>
              <div style={{ fontSize: 13 }}>Ve a <strong>Mi Empresa → Cajas</strong> para crear tus cajas</div>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 300px', gap: 20, marginTop: 16, alignItems: 'start' }}>
              {/* Tarjetas premium translúcidas — clic para ver detalle */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 14 }}>
                {cajasVisibles.map((caja, i) => {
                  const col = colorPorIndice(i);
                  const esEfectivo = (caja.nombre || '').toLowerCase().includes('efectivo') || caja.tipo === 'Efectivo';
                  return (
                    <div key={caja.id} onClick={() => { setCajaDetalle(caja); }} style={{
                      background: col.soft, borderRadius: 16, padding: '18px 20px',
                      border: `1px solid ${col.solid}33`, cursor: 'pointer',
                      transition: 'transform 0.15s, box-shadow 0.15s', position: 'relative', overflow: 'hidden',
                    }}
                    onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-3px)'; e.currentTarget.style.boxShadow = `0 8px 20px ${col.solid}22`; }}
                    onMouseLeave={e => { e.currentTarget.style.transform = 'none'; e.currentTarget.style.boxShadow = 'none'; }}>
                      {/* Acento de color */}
                      <div style={{ position: 'absolute', top: 0, left: 0, width: 4, height: '100%', background: col.solid }} />
                      <div style={{ fontSize: 11, color: col.solid, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: 4 }}>
                        {caja.tipo === 'Banco' ? '🏦' : caja.tipo === 'Mensajero' ? '🚚' : caja.tipo === 'Nequi/Daviplata' ? '📱' : '💵'} {caja.tipo}
                      </div>
                      <div style={{ fontSize: 15, fontWeight: 800, color: '#1e293b', marginBottom: 2 }}>{caja.nombre}</div>
                      {caja.banco && <div style={{ fontSize: 11, color: '#64748b', marginBottom: 6 }}>{caja.banco}{caja.numeroCuenta ? ` · ${caja.numeroCuenta}` : ''}</div>}
                      <div style={{ fontSize: caja.saldo === null ? 18 : 26, fontWeight: 900, color: Number(caja.saldo) < 0 ? '#dc2626' : '#0f172a', margin: '8px 0 6px' }}>
                        {fmtSaldo(caja.saldo)}
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span style={{ fontSize: 11, color: '#94a3b8' }}>{caja.responsable || '—'}</span>
                        <span style={{ fontSize: 11, color: col.solid, fontWeight: 700 }}>Ver movimientos →</span>
                      </div>
                    </div>
                  );
                })}
              </div>
              {/* Dona de distribución */}
              <div style={{ background: '#fff', borderRadius: 16, padding: '20px', border: '1px solid #e2e8f0', boxShadow: '0 1px 4px rgba(0,0,0,0.05)' }}>
                <div style={{ fontSize: 13, fontWeight: 800, color: '#334155', marginBottom: 4 }}>📊 Distribución de saldos</div>
                <div style={{ fontSize: 11, color: '#94a3b8', marginBottom: 12 }}>Qué caja concentra más efectivo</div>
                <DonaDistribucion datos={cajasVisibles.filter(c => Number(c.saldo) > 0).map((c, i) => ({
                  nombre: c.nombre, valor: Number(c.saldo || 0), color: colorPorIndice(i).solid
                }))} />
              </div>
            </div>
          )}
        </div>
      )}

      {/* Tab Movimientos */}
      {tab === 'movimientos' && (
        <div style={{ ...S.tableWrap, marginTop: 16 }}>
          <table style={S.table}>
            <thead>
              <tr style={S.thead}>
                <th style={S.th}>Fecha</th>
                <th style={S.th}>Concepto</th>
                <th style={S.th}>Caja</th>
                <th style={S.th}>Tipo</th>
                <th style={S.th}>Monto</th>
                <th style={S.th}>Referencia</th>
              </tr>
            </thead>
            <tbody>
              {movFiltrados.filter(m => !['traslado_salida', 'traslado_entrada'].includes(m.tipo)).length === 0 && (
                <tr><td colSpan={6} style={{ textAlign: 'center', padding: 32, color: '#94a3b8' }}>Sin movimientos registrados</td></tr>
              )}
              {movFiltrados.filter(m => !['traslado_salida', 'traslado_entrada'].includes(m.tipo)).map(mv => {
                const caja = cajas.find(c => c.id === mv.cajaId);
                return (
                  <tr key={mv.id} style={S.tr}>
                    <td style={S.td}><span style={{ fontSize: 12, color: '#64748b' }}>{fmtDate(mv.createdAt)}</span></td>
                    <td style={S.td}><span style={{ fontWeight: 600, fontSize: 13, color: '#1e293b' }}>{mv.concepto}</span></td>
                    <td style={S.td}><span style={{ fontSize: 12, color: '#475569' }}>{caja?.nombre || '—'}</span></td>
                    <td style={S.td}><span style={{ fontSize: 12, color: colorTipo(mv.tipo) }}>{iconTipo(mv.tipo)} {etiquetaDe(mv.tipo)}</span></td>
                    <td style={{ ...S.td, fontWeight: 700, color: colorDe(mv.tipo), fontSize: 14 }}>
                      {signoDe(mv.tipo)}{fmt(montoAbs(mv))}
                    </td>
                    <td style={S.td}><span style={{ fontSize: 11, color: '#94a3b8' }}>{mv.referencia || '—'}</span></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab Traslados */}
      {tab === 'traslados' && (
        <div style={{ ...S.tableWrap, marginTop: 16 }}>
          <div style={{ padding: '12px 16px', background: '#f0f9ff', borderBottom: '1px solid #e0f2fe', fontSize: 12, color: '#0369a1' }}>
            💡 Los traslados mueven dinero entre cajas. <strong>No suman ni restan al resultado de la empresa</strong> — solo cambian de bolsillo.
          </div>
          <table style={S.table}>
            <thead>
              <tr style={S.thead}>
                <th style={S.th}>Fecha</th>
                <th style={S.th}>Concepto</th>
                <th style={S.th}>Sale de</th>
                <th style={S.th}>Entra a</th>
                <th style={S.th}>Monto</th>
                {/* ✅ CAJA-TRASLADO-001 */}
                {puedeEditarTraslados && <th style={{ ...S.th, textAlign: 'right' }}>Acciones</th>}
              </tr>
            </thead>
            <tbody>
              {movimientos.filter(m => m.tipo === 'traslado_salida').length === 0 && (
                <tr><td colSpan={puedeEditarTraslados ? 6 : 5} style={{ textAlign: 'center', padding: 32, color: '#94a3b8' }}>Sin traslados registrados</td></tr>
              )}
              {movimientos.filter(m => m.tipo === 'traslado_salida').map(mv => {
                const origen = cajas.find(c => c.id === mv.cajaId);
                const destino = cajas.find(c => c.id === mv.cajaDestinoId);
                return (
                  <tr key={mv.id} style={S.tr}>
                    <td style={S.td}><span style={{ fontSize: 12, color: '#64748b' }}>{fmtDate(mv.createdAt)}</span></td>
                    <td style={S.td}><span style={{ fontWeight: 600, fontSize: 13, color: '#1e293b' }}>{mv.concepto}</span></td>
                    <td style={S.td}><span style={{ fontSize: 12, color: '#dc2626' }}>📤 {origen?.nombre || '—'}</span></td>
                    <td style={S.td}><span style={{ fontSize: 12, color: '#16a34a' }}>📥 {destino?.nombre || '—'}</span></td>
                    <td style={{ ...S.td, fontWeight: 700, color: '#1e293b', fontSize: 14 }}>
                      {fmt(mv.monto)}
                      {/* ✅ CAJA-TRASLADO-001: deja ver que este traslado fue corregido */}
                      {mv.editado && (
                        <span title={`Corregido ${(mv.historialEdiciones || []).length} vez(ces)`}
                          style={{ marginLeft: 6, fontSize: 10, fontWeight: 700, color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 6, padding: '1px 6px' }}>
                          ✏️ corregido
                        </span>
                      )}
                    </td>
                    {/* ✅ CAJA-TRASLADO-001 */}
                    {puedeEditarTraslados && (
                      <td style={{ ...S.td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                        <button
                          onClick={() => setTrasladoSel({ ...mv, cajaDestinoId: mv.cajaDestinoId })}
                          disabled={!mv.grupoTraslado}
                          title={mv.grupoTraslado ? 'Corregir o eliminar este traslado' : 'Traslado antiguo sin identificador de grupo'}
                          style={{
                            padding: '5px 11px', borderRadius: 7, fontSize: 12, fontWeight: 700,
                            border: '1px solid #e2e8f0', background: '#f8fafc',
                            color: mv.grupoTraslado ? '#4338ca' : '#cbd5e1',
                            cursor: mv.grupoTraslado ? 'pointer' : 'not-allowed'
                          }}>
                          ✏️ Corregir
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Modales */}
      {modal === 'traslado' && <ModalTraslado cajas={cajas} onTraslado={hacerTraslado} onClose={() => setModal(null)} />}
      {/* ✅ CAJA-TRASLADO-001 */}
      {trasladoSel && (
        <ModalTrasladoEditar
          traslado={trasladoSel}
          cajas={cajas}
          onGuardar={corregirTraslado}
          onEliminar={eliminarTraslado}
          onClose={() => setTrasladoSel(null)}
        />
      )}
      {(modal === 'nueva-caja' || modal === 'editar-caja') && (
        <ModalCaja
          caja={modal === 'editar-caja' ? selected : null}
          empresas={empresas}
          onSave={guardarCaja}
          onClose={() => { setModal(null); setSelected(null); }}
        />
      )}
      {modal === 'movimiento' && (
        <ModalMovimiento 
          cajas={cajas} 
          ordenesPendientes={ordenesPendientes || []}
          onSave={registrarMovimiento} 
          onClose={() => setModal(null)} 
        />
      )}

      {/* ✅ CAJA-REDISENO-001: modal Otro Ingreso (recuperación de cartera,
          venta de chatarra...). Solo mueve caja + huella. NO toca el ERI. */}
      {modal === 'otro-ingreso' && (
        <ModalOtroIngreso
          cajas={cajasVisibles}
          onSave={registrarOtroIngreso}
          onClose={() => setModal(null)}
        />
      )}

      {/* ✅ CAJA-REDISENO-001: vista de DETALLE de una caja — saldo + gráfica de
          flujo del mes + movimientos con búsqueda por número de orden/egreso. */}
      {cajaDetalle && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.5)', zIndex: 1000, display: 'flex', justifyContent: 'center', alignItems: 'flex-start', padding: 20, overflowY: 'auto' }}
          onClick={() => setCajaDetalle(null)}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#f8fafc', borderRadius: 20, width: '100%', maxWidth: 720, marginTop: 20, overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,0.3)' }}>
            {/* Encabezado de la caja */}
            {(() => {
              const col = colorPorIndice(cajasVisibles.findIndex(c => c.id === cajaDetalle.id));
              const movsCaja = movimientos.filter(m => m.cajaId === cajaDetalle.id);
              const movsFiltrados = movsCaja.filter(m => {
                if (!buscarMov.trim()) return true;
                const q = buscarMov.toLowerCase();
                return (m.concepto || '').toLowerCase().includes(q) ||
                       (m.referencia || '').toLowerCase().includes(q);
              });
              return (
                <>
                  <div style={{ background: `linear-gradient(135deg, ${col.solid} 0%, ${col.solid}cc 100%)`, padding: '22px 26px', color: '#fff' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <div>
                        <div style={{ fontSize: 12, fontWeight: 700, opacity: 0.85, textTransform: 'uppercase', letterSpacing: 1 }}>
                          {cajaDetalle.tipo === 'Banco' ? '🏦' : cajaDetalle.tipo === 'Mensajero' ? '🚚' : cajaDetalle.tipo === 'Nequi/Daviplata' ? '📱' : '💵'} {cajaDetalle.tipo}
                        </div>
                        <div style={{ fontSize: 22, fontWeight: 800, marginTop: 4 }}>{cajaDetalle.nombre}</div>
                        <div style={{ fontSize: 13, opacity: 0.85, marginTop: 2 }}>Responsable: {cajaDetalle.responsable || '—'}</div>
                      </div>
                      <button onClick={() => setCajaDetalle(null)} style={{ background: 'rgba(255,255,255,0.2)', border: 'none', color: '#fff', width: 32, height: 32, borderRadius: 8, cursor: 'pointer', fontSize: 16 }}>✕</button>
                    </div>
                    <div style={{ fontSize: 34, fontWeight: 900, marginTop: 14 }}>{fmtSaldo(cajaDetalle.saldo)}</div>
                    <div style={{ fontSize: 12, opacity: 0.8 }}>Saldo actual</div>
                  </div>

                  <div style={{ padding: '20px 26px' }}>
                    {/* Gráfica de flujo del mes */}
                    <div style={{ background: '#fff', borderRadius: 14, padding: '16px 18px', border: '1px solid #e2e8f0', marginBottom: 16 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
                        <div style={{ fontSize: 13, fontWeight: 800, color: '#334155' }}>📈 Flujo del mes</div>
                        <input type="month" value={mesGrafica} onChange={e => setMesGrafica(e.target.value)}
                          style={{ padding: '5px 8px', border: '1px solid #e2e8f0', borderRadius: 7, fontSize: 12 }} />
                      </div>
                      <FlujoMensual movimientos={movsCaja} mes={mesGrafica} />
                    </div>

                    {/* Búsqueda + movimientos */}
                    <div style={{ background: '#fff', borderRadius: 14, padding: '16px 18px', border: '1px solid #e2e8f0' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 10, flexWrap: 'wrap' }}>
                        <div style={{ fontSize: 13, fontWeight: 800, color: '#334155' }}>📋 Movimientos ({movsFiltrados.length})</div>
                        <input value={buscarMov} onChange={e => setBuscarMov(e.target.value)}
                          placeholder="🔍 Buscar por N° orden o egreso..."
                          style={{ padding: '7px 12px', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 12, minWidth: 220 }} />
                      </div>
                      <div style={{ maxHeight: 320, overflowY: 'auto' }}>
                        {movsFiltrados.length === 0 ? (
                          <div style={{ textAlign: 'center', padding: 30, color: '#94a3b8', fontSize: 13 }}>Sin movimientos</div>
                        ) : movsFiltrados.map((m, i) => {
                          // ✅ MOVIMIENTOS-SIGNO-001: el signo sale del helper compartido.
                          // ANTES: `m.tipo === 'ingreso' ? '+' : '-'` pintaba en ROJO los
                          // 'traslado_entrada' — plata que ENTRA a esta caja (caso OS-0759).
                          const traslado = esTraslado(m.tipo);
                          const contraparte = traslado
                            ? cajas.find(c => c.id === (m.cajaDestinoId || m.cajaOrigenId))?.nombre
                            : null;
                          return (
                            <div key={m.id || i} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '10px 0', borderBottom: '1px solid #f1f5f9' }}>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: 13, color: '#334155', fontWeight: 600 }}>
                                  {/* Un traslado se marca explícitamente: su concepto es texto
                                      libre y puede parecer el pago de una orden. */}
                                  {traslado && (
                                    <span style={{ fontSize: 10, fontWeight: 800, color: COLOR_TRASLADO, background: '#f1f5f9', border: '1px solid #e2e8f0', borderRadius: 5, padding: '1px 6px', marginRight: 6, whiteSpace: 'nowrap' }}>
                                      {iconoDe(m.tipo)} TRASLADO
                                    </span>
                                  )}
                                  {m.concepto}
                                </div>
                                <div style={{ fontSize: 11, color: '#94a3b8' }}>
                                  {fechaMovISO(m) || '—'}
                                  {m.referencia ? ` · ${m.referencia}` : ''}
                                  {contraparte ? ` · ${esEntrada(m.tipo) ? 'desde' : 'hacia'} ${contraparte}` : ''}
                                  {m.creadoPor ? ` · ${m.creadoPor}` : ''}
                                </div>
                              </div>
                              <div style={{ fontWeight: 800, fontSize: 14, color: colorDe(m.tipo), whiteSpace: 'nowrap', paddingLeft: 10 }}>
                                {signoDe(m.tipo)}{fmt(montoAbs(m))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}
    </div>
  );
}

const S = {
  page: { padding: '24px 32px', maxWidth: 1300, margin: '0 auto' },
  pageHeader: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 24 },
  pageTitle: { margin: 0, fontSize: 26, fontWeight: 800, color: '#1e293b' },
  pageSubtitle: { margin: '4px 0 0', fontSize: 13, color: '#64748b' },
  kpiRow: { display: 'flex', gap: 14, marginBottom: 20, flexWrap: 'wrap' },
  kpiCard: { background: '#fff', borderRadius: 12, padding: '16px 20px', boxShadow: '0 1px 4px rgba(0,0,0,0.07)', minWidth: 150, flex: '1 1 150px' },
  kpiLabel: { fontSize: 12, color: '#64748b', fontWeight: 600, marginBottom: 6 },
  kpiValue: { fontSize: 20, fontWeight: 800 },
  kpiSub: { fontSize: 11, color: '#94a3b8', marginTop: 4 },
  tabs: { display: 'flex', borderBottom: '1px solid #e2e8f0', marginBottom: 0 },
  tabBtn: { padding: '10px 20px', border: 'none', cursor: 'pointer', fontSize: 13, transition: 'all 0.15s', background: 'transparent' },
  tableWrap: { background: '#fff', borderRadius: 14, boxShadow: '0 1px 4px rgba(0,0,0,0.08)', overflow: 'hidden' },
  table: { width: '100%', borderCollapse: 'collapse' },
  thead: { background: '#f8fafc' },
  th: { padding: '12px 14px', textAlign: 'left', fontSize: 11, fontWeight: 700, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.05em', borderBottom: '1px solid #e2e8f0' },
  tr: { borderBottom: '1px solid #f1f5f9' },
  td: { padding: '12px 14px', verticalAlign: 'middle' },
  actionBtn: { padding: '6px 12px', borderRadius: 7, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600, background: '#f1f5f9', color: '#475569', marginRight: 6 },
  overlay: { position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 16 },
  modal: { background: '#fff', borderRadius: 16, maxWidth: 580, width: '100%', boxShadow: '0 20px 60px rgba(0,0,0,0.2)', maxHeight: '90vh', overflowY: 'auto' },
  modalHeader: { padding: '20px 24px 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' },
  modalTitle: { margin: 0, fontSize: 18, fontWeight: 800, color: '#1e293b' },
  closeBtn: { background: 'none', border: 'none', fontSize: 20, cursor: 'pointer', color: '#94a3b8', padding: 4 },
  modalBody: { padding: '20px 24px' },
  modalFooter: { padding: '0 24px 20px', display: 'flex', justifyContent: 'flex-end', gap: 10, marginTop: 12 },
  row2: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 14 },
  field: { display: 'flex', flexDirection: 'column', gap: 5, marginBottom: 14 },
  label: { fontSize: 12, fontWeight: 700, color: '#374151' },
  input: { padding: '9px 12px', border: '1.5px solid #e2e8f0', borderRadius: 8, fontSize: 13, outline: 'none', color: '#1e293b', background: '#fff' },
  select: { padding: '9px 12px', border: '1.5px solid #e2e8f0', borderRadius: 8, fontSize: 13, outline: 'none', color: '#1e293b', background: '#fff' },
  btnPrimary: { padding: '10px 20px', background: 'linear-gradient(135deg,#6366f1,#4f46e5)', color: '#fff', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 700, cursor: 'pointer' },
  btnSecondary: { padding: '10px 20px', background: '#f1f5f9', color: '#475569', border: '1px solid #e2e8f0', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' },
};
