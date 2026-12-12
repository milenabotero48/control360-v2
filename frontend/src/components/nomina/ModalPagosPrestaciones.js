// ═══════════════════════════════════════════════════════════════════════════════
// ModalPagosPrestaciones.js — pagos de prima, intereses, cesantías y vacaciones
// ─────────────────────────────────────────────────────────────────────────────
// ✅ PRIMA-LEGAL-001
//
// Imprimir de nuevo el comprobante, anular, o "Corregir" (anula y abre el
// formulario de pago con el mismo trabajador y concepto). Nada se borra:
// el pago queda ANULADO con motivo, la plata vuelve a la caja/banco y lo
// que descargó del pasivo queda otra vez pendiente.
// ═══════════════════════════════════════════════════════════════════════════════
import React, { useState, useEffect, useCallback } from 'react';
import { S, Aviso, CampoPin, api, fmt, errorDe, COLOR_CONCEPTO } from './nominaUI';
import { imprimirComprobantePagoPrestacion } from './comprobantePagoPrestacion';

const nombreSemestre = (clave) => {
  const [a, s] = String(clave || '').split('-');
  if (!a) return '';
  return `${s === '1' ? 'ene–jun' : 'jul–dic'} ${a}`;
};

const ModalPagosPrestaciones = ({ onListo, onCerrar, onCorregir }) => {
  const [pagos, setPagos] = useState(null);
  const [filtro, setFiltro] = useState('prima');
  const [error, setError] = useState('');
  const [anulando, setAnulando] = useState(null); // { pago, corregir: bool }
  const [motivo, setMotivo] = useState('');
  const [pin, setPin] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [hubo, setHubo] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const r = await api.get('/prestaciones/pagos');
      setPagos(r.data.pagos || []);
    } catch (e) { setError(errorDe(e, 'No se pudieron cargar los pagos')); }
  }, []);
  useEffect(() => { cargar(); }, [cargar]);

  const anular = async () => {
    setError('');
    if (motivo.trim().length < 10) return setError('Escribí el motivo (mínimo 10 caracteres)');
    if (pin.length !== 4) return setError('El PIN debe tener 4 dígitos');
    setGuardando(true);
    try {
      await api.post(`/prestaciones/pagos/${anulando.pago.egresoId}/anular`, { motivo, pin });
      const { pago, corregir } = anulando;
      setAnulando(null); setMotivo(''); setPin(''); setHubo(true);
      if (corregir && onCorregir) {
        onCorregir({ concepto: pago.concepto, empleadoId: pago.empleadoId, semestrePrima: pago.semestrePrima });
        setGuardando(false);
        return;
      }
      await cargar();
    } catch (e) { setError(errorDe(e, 'No se pudo anular el pago')); }
    setGuardando(false);
  };

  const cerrar = () => (hubo
    ? onListo({ mensaje: 'Pago anulado. La plata volvió a la caja/banco y el pasivo quedó como antes del pago.' })
    : onCerrar());

  const visibles = (pagos || []).filter(p => filtro === 'todos' || p.concepto === filtro);
  const FILTROS = [
    { id: 'prima', txt: 'Prima' }, { id: 'interesesCesantias', txt: 'Intereses' },
    { id: 'cesantias', txt: 'Cesantías' }, { id: 'vacaciones', txt: 'Vacaciones' }, { id: 'todos', txt: 'Todos' },
  ];

  return (
    <div style={S.overlay} onClick={e => e.target === e.currentTarget && cerrar()}>
      <div style={S.modal(820)}>
        <div style={S.modalHeader}>
          <div>
            <h3 style={S.modalTitle}>Pagos de prestaciones registrados</h3>
            <p style={S.cardSub}>
              Imprimí el comprobante para firma, o corregí un pago: se anula con motivo y lo registrás de nuevo.
            </p>
          </div>
          <button onClick={cerrar} style={S.closeBtn}>×</button>
        </div>
        <div style={S.modalBody}>
          <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', marginBottom: 12 }}>
            {FILTROS.map(f => (
              <button key={f.id} onClick={() => setFiltro(f.id)} style={{
                padding: '7px 13px', borderRadius: 20, fontSize: 12, fontWeight: 700, cursor: 'pointer',
                border: filtro === f.id ? '2px solid #0f172a' : '2px solid #e2e8f0',
                background: filtro === f.id ? '#0f172a' : '#fff', color: filtro === f.id ? '#fff' : '#334155',
              }}>{f.txt}</button>
            ))}
          </div>

          {!pagos && !error && <div style={{ color: '#64748b', padding: 20 }}>⏳ Cargando…</div>}
          {pagos && visibles.length === 0 && <Aviso nivel="info">No hay pagos registrados en esta lista.</Aviso>}

          {visibles.length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 620 }}>
                <thead>
                  <tr>
                    <th style={S.th}>Pago</th>
                    <th style={S.th}>Trabajador</th>
                    <th style={S.th}>Concepto</th>
                    <th style={{ ...S.th, textAlign: 'right' }}>Monto</th>
                    <th style={S.th}></th>
                  </tr>
                </thead>
                <tbody>
                  {visibles.map(p => (
                    <tr key={p.id} style={{ opacity: p.anulado ? 0.5 : 1 }}>
                      <td style={S.td}>
                        <strong style={{ textDecoration: p.anulado ? 'line-through' : 'none' }}>{p.numero}</strong>
                        <br /><span style={{ color: '#94a3b8' }}>{p.fecha}</span>
                      </td>
                      <td style={S.td}>{p.empleadoNombre || p.beneficiario || '—'}</td>
                      <td style={{ ...S.td, fontSize: 12 }}>
                        <span style={{ color: COLOR_CONCEPTO[p.concepto] || '#334155', fontWeight: 700 }}>{p.conceptoEtiqueta}</span>
                        {p.semestrePrima && <div style={{ color: '#64748b' }}>Semestre {nombreSemestre(p.semestrePrima)}</div>}
                        {p.concepto === 'prima' && !p.detalleLegal && !p.anulado && (
                          <div style={{ color: '#b45309', fontSize: 11 }}>Registrado sin cálculo legal</div>
                        )}
                        {p.anticipoPrima?.valor > 0 && !p.anulado && (
                          <div style={{ color: '#1e40af', fontSize: 11 }}>
                            Anticipo {fmt(p.anticipoPrima.valor)}{p.anticipoPrima.pendiente > 0 ? ` · por cruzar ${fmt(p.anticipoPrima.pendiente)}` : ' · cruzado'}
                          </div>
                        )}
                        {p.anulado && <div style={{ color: '#991b1b', fontSize: 11 }}>Anulado{p.motivoAnulacion ? `: ${p.motivoAnulacion}` : ''}</div>}
                      </td>
                      <td style={S.tdNum}>{fmt(p.monto)}</td>
                      <td style={{ ...S.td, whiteSpace: 'nowrap' }}>
                        <div style={{ display: 'flex', gap: 5, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
                          <button style={S.btnMini} onClick={() => imprimirComprobantePagoPrestacion({ pago: p })}>Imprimir</button>
                          {!p.anulado && (
                            <>
                              <button style={S.btnMini} onClick={() => { setAnulando({ pago: p, corregir: true }); setError(''); }}>Corregir</button>
                              <button style={{ ...S.btnMini, color: '#b91c1c' }} onClick={() => { setAnulando({ pago: p, corregir: false }); setError(''); }}>Anular</button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {anulando && (
            <div style={{ marginTop: 16, padding: 15, borderRadius: 11, background: '#fef2f2', border: '1px solid #fecaca' }}>
              <div style={{ fontWeight: 800, color: '#991b1b', marginBottom: 6 }}>
                {anulando.corregir ? 'Corregir' : 'Anular'} {anulando.pago.numero} · {anulando.pago.empleadoNombre} · {fmt(anulando.pago.monto)}
              </div>
              <div style={{ fontSize: 12, color: '#7f1d1d', marginBottom: 12, lineHeight: 1.55 }}>
                El pago queda anulado (no se borra), el dinero vuelve a la caja/banco de donde salió y lo que descargó del
                pasivo queda otra vez pendiente.
                {anulando.corregir && ' Enseguida se abre el formulario para registrarlo con el valor correcto.'}
              </div>
              <div style={S.field}>
                <label style={S.label}>Motivo *</label>
                <input style={S.input} value={motivo} onChange={e => setMotivo(e.target.value)}
                  placeholder="Ej: se pagó con el saldo provisionado y no con la prima legal" />
              </div>
              <CampoPin value={pin} onChange={setPin} accion="La anulación" />
              <div style={{ display: 'flex', gap: 8 }}>
                <button style={S.btnSecondary} onClick={() => setAnulando(null)} disabled={guardando}>Cancelar</button>
                <button style={{ ...S.btnPeligro, opacity: guardando ? 0.6 : 1 }} onClick={anular} disabled={guardando}>
                  {guardando ? 'Anulando…' : (anulando.corregir ? 'Anular y registrar de nuevo' : 'Anular pago')}
                </button>
              </div>
            </div>
          )}

          {error && <Aviso nivel="grave" style={{ marginTop: 12 }}>{error}</Aviso>}
        </div>
      </div>
    </div>
  );
};

export default ModalPagosPrestaciones;
