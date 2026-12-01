// ═══════════════════════════════════════════════════════════════════════════════
// ModalPagosPILA.js — pagos de PILA registrados y su anulación
// ─────────────────────────────────────────────────────────────────────────────
// PILA-CAUSACION-002
//
// Para corregir un mes cruzado: se anula el pago mal aplicado (vuelve la plata
// a la caja/banco y el pendiente queda como antes) y se registra de nuevo
// eligiendo el período correcto. Nada se borra: queda anulado con motivo.
// ═══════════════════════════════════════════════════════════════════════════════
import React, { useState, useEffect, useCallback } from 'react';
import { S, Aviso, CampoPin, api, fmt, errorDe } from './nominaUI';
import { nombrePeriodo } from './pilaUI';

const ModalPagosPILA = ({ onListo, onCerrar }) => {
  const [pagos, setPagos] = useState(null);
  const [error, setError] = useState('');
  const [anulando, setAnulando] = useState(null);
  const [motivo, setMotivo] = useState('');
  const [pin, setPin] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [hubo, setHubo] = useState(false);

  const cargar = useCallback(async () => {
    try {
      const r = await api.get('/prestaciones/pila/pagos');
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
      await api.post(`/prestaciones/pila/pagos/${anulando.egresoId}/anular`, { motivo, pin });
      setAnulando(null); setMotivo(''); setPin(''); setHubo(true);
      await cargar();
    } catch (e) { setError(errorDe(e, 'No se pudo anular el pago')); }
    setGuardando(false);
  };

  const cerrar = () => (hubo ? onListo({ mensaje: 'Pago de PILA anulado. Registralo de nuevo con el período correcto.' }) : onCerrar());

  return (
    <div style={S.overlay} onClick={e => e.target === e.currentTarget && cerrar()}>
      <div style={S.modal(760)}>
        <div style={S.modalHeader}>
          <div>
            <h3 style={S.modalTitle}>Pagos de PILA registrados</h3>
            <p style={S.cardSub}>
              Si un pago quedó aplicado al mes equivocado, anulalo y volvé a registrarlo eligiendo el período.
            </p>
          </div>
          <button onClick={cerrar} style={S.closeBtn}>×</button>
        </div>
        <div style={S.modalBody}>
          {!pagos && !error && <div style={{ color: '#64748b', padding: 20 }}>⏳ Cargando…</div>}
          {pagos && pagos.length === 0 && <Aviso nivel="info">No hay pagos de PILA registrados desde el panel.</Aviso>}

          {pagos && pagos.length > 0 && (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={S.th}>Pago</th>
                    <th style={S.th}>Período pagado</th>
                    <th style={S.th}>A qué se aplicó</th>
                    <th style={{ ...S.th, textAlign: 'right' }}>Monto</th>
                    <th style={S.th}></th>
                  </tr>
                </thead>
                <tbody>
                  {pagos.map(p => (
                    <tr key={p.id} style={{ opacity: p.anulado ? 0.45 : 1 }}>
                      <td style={S.td}><strong>{p.numero}</strong><br /><span style={{ color: '#94a3b8' }}>{p.fecha}</span></td>
                      <td style={S.td}>{p.periodoPILA ? nombrePeriodo(p.periodoPILA) : <span style={{ color: '#94a3b8' }}>sin indicar</span>}</td>
                      <td style={{ ...S.td, fontSize: 11.5, lineHeight: 1.55 }}>
                        {Object.entries(p.porPeriodo).map(([per, v]) => (
                          <div key={per}>{nombrePeriodo(per)}: retención {fmt(v.retencion)} · aportes {fmt(v.patronal)}</div>
                        ))}
                        {p.excedenteGasto > 0 && <div style={{ color: '#b45309' }}>A gasto: {fmt(p.excedenteGasto)}</div>}
                      </td>
                      <td style={S.tdNum}>{fmt(p.monto)}</td>
                      <td style={S.td}>
                        {p.anulado ? <span style={{ fontSize: 11, color: '#991b1b' }}>Anulado</span> : (
                          <button style={S.btnMini} onClick={() => { setAnulando(p); setError(''); }}>Anular</button>
                        )}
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
                Anular {anulando.numero} por {fmt(anulando.monto)}
              </div>
              <div style={{ fontSize: 12, color: '#7f1d1d', marginBottom: 12, lineHeight: 1.55 }}>
                El dinero vuelve a la caja/banco de donde salió, y la retención y los aportes que descargó
                quedan otra vez pendientes. Después registrás el pago real eligiendo el período correcto.
              </div>
              <div style={S.field}>
                <label style={S.label}>Motivo *</label>
                <input style={S.input} value={motivo} onChange={e => setMotivo(e.target.value)}
                  placeholder="Ej: se aplicó a septiembre, era la PILA de agosto" />
              </div>
              <CampoPin value={pin} onChange={setPin} accion="La anulación" />
              <div style={{ display: 'flex', gap: 8 }}>
                <button style={S.btnSecondary} onClick={() => setAnulando(null)} disabled={guardando}>Cancelar</button>
                <button style={{ ...S.btnPeligro, opacity: guardando ? 0.6 : 1 }} onClick={anular} disabled={guardando}>
                  {guardando ? 'Anulando…' : 'Anular pago'}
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

export default ModalPagosPILA;
