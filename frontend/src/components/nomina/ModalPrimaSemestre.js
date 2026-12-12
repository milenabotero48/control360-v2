// ═══════════════════════════════════════════════════════════════════════════════
// ModalPrimaSemestre.js — "Pagar prima del semestre"
// ─────────────────────────────────────────────────────────────────────────────
// ✅ PRIMA-LEGAL-001
//
// La prima que exige la ley a cada trabajador (salario + auxilio, días del
// semestre / 360), lo ya pagado y lo que falta. El botón "Pagar" abre el
// formulario de pago con lo que falta por pagar — NO con el saldo
// provisionado, que el 20 de diciembre todavía no incluye diciembre.
// ═══════════════════════════════════════════════════════════════════════════════
import React, { useState, useEffect, useCallback } from 'react';
import { S, Aviso, api, fmt, hoyISO, errorDe } from './nominaUI';

const semestreActual = () => {
  const h = hoyISO();
  return `${h.slice(0, 4)}-${Number(h.slice(5, 7)) <= 6 ? 1 : 2}`;
};
const semestreAnterior = (clave) => {
  const [a, s] = clave.split('-').map(Number);
  return s === 2 ? `${a}-1` : `${a - 1}-2`;
};
const etiqueta = (clave) => {
  const [a, s] = clave.split('-');
  return `${s === '1' ? 'Enero – junio' : 'Julio – diciembre'} ${a}`;
};

const ModalPrimaSemestre = ({ onPagar, onCerrar }) => {
  const actual = semestreActual();
  const opciones = [actual, semestreAnterior(actual)];
  const [semestre, setSemestre] = useState(actual);
  const [datos, setDatos] = useState(null);
  const [error, setError] = useState('');

  const cargar = useCallback(async () => {
    setDatos(null); setError('');
    try {
      const r = await api.get('/prestaciones/prima', { params: { semestre } });
      setDatos(r.data);
    } catch (e) { setError(errorDe(e, 'No se pudo calcular la prima')); }
  }, [semestre]);
  useEffect(() => { cargar(); }, [cargar]);

  return (
    <div style={S.overlay} onClick={e => e.target === e.currentTarget && onCerrar()}>
      <div style={S.modal(860)}>
        <div style={S.modalHeader}>
          <div>
            <h3 style={S.modalTitle}>Pagar prima del semestre</h3>
            <p style={S.cardSub}>
              Prima legal por trabajador: salario + auxilio de transporte, por los días trabajados en el semestre / 360 (art. 306 CST).
            </p>
          </div>
          <button onClick={onCerrar} style={S.closeBtn}>×</button>
        </div>
        <div style={S.modalBody}>
          <div style={{ display: 'flex', gap: 7, flexWrap: 'wrap', marginBottom: 14 }}>
            {opciones.map(o => (
              <button key={o} onClick={() => setSemestre(o)} style={{
                padding: '8px 14px', borderRadius: 20, fontSize: 12.5, fontWeight: 700, cursor: 'pointer',
                border: semestre === o ? '2px solid #16a34a' : '2px solid #e2e8f0',
                background: semestre === o ? '#f0fdf4' : '#fff', color: semestre === o ? '#15803d' : '#334155',
              }}>{etiqueta(o)}</button>
            ))}
          </div>

          {!datos && !error && <div style={{ color: '#64748b', padding: 20 }}>⏳ Calculando…</div>}

          {datos && (
            <>
              <div style={{ display: 'flex', gap: 22, flexWrap: 'wrap', marginBottom: 12 }}>
                <div><div style={S.kpiLabel}>Prima legal</div><div style={{ fontSize: 19, fontWeight: 800 }}>{fmt(datos.totalLegal)}</div></div>
                <div><div style={S.kpiLabel}>Ya pagado</div><div style={{ fontSize: 19, fontWeight: 800, color: '#16a34a' }}>{fmt(datos.totalPagado)}</div></div>
                <div><div style={S.kpiLabel}>Falta por pagar</div><div style={{ fontSize: 19, fontWeight: 800, color: datos.totalPendiente > 0 ? '#dc2626' : '#16a34a' }}>{fmt(datos.totalPendiente)}</div></div>
                <div><div style={S.kpiLabel}>Vence</div><div style={{ fontSize: 19, fontWeight: 800 }}>{datos.vence}</div></div>
              </div>

              {datos.empleados.length === 0 && <Aviso nivel="info">No hay trabajadores con prima en este semestre.</Aviso>}

              {datos.empleados.length > 0 && (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 680 }}>
                    <thead>
                      <tr>
                        <th style={S.th}>Trabajador</th>
                        <th style={{ ...S.th, textAlign: 'center' }}>Días</th>
                        <th style={{ ...S.th, textAlign: 'right' }}>Base</th>
                        <th style={{ ...S.th, textAlign: 'right' }}>Prima legal</th>
                        <th style={{ ...S.th, textAlign: 'right' }}>Ya pagado</th>
                        <th style={{ ...S.th, textAlign: 'right' }}>Falta por pagar</th>
                        <th style={S.th}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {datos.empleados.map(f => (
                        <tr key={f.empleadoId}>
                          <td style={S.td}>
                            <strong>{f.nombre}</strong>
                            <div style={{ fontSize: 11, color: '#94a3b8' }}>{f.legal.desde} a {f.legal.hasta}</div>
                            {!f.legal.aplica && <div style={{ fontSize: 11, color: '#b91c1c' }}>{f.legal.motivoNoAplica}</div>}
                            {f.legal.metodoBase === 'promedio_semestre' && <div style={{ fontSize: 11, color: '#b45309' }}>Base promedio: el salario cambió</div>}
                          </td>
                          <td style={{ ...S.td, textAlign: 'center' }}>{f.legal.dias}</td>
                          <td style={S.tdNum} title={`Salario ${fmt(f.legal.salarioBase)} + auxilio ${fmt(f.legal.auxilio)}`}>{fmt(f.legal.base)}</td>
                          <td style={S.tdNum}><strong>{fmt(f.legal.valor)}</strong></td>
                          <td style={S.tdNum}>{f.pagado > 0 ? fmt(f.pagado) : '—'}</td>
                          <td style={{ ...S.tdNum, color: f.pendiente > 0 ? '#dc2626' : '#16a34a', fontWeight: 800 }}>
                            {f.pendiente > 0 ? fmt(f.pendiente) : 'Pagada'}
                          </td>
                          <td style={S.td}>
                            {f.pendiente > 0 && f.legal.aplica && (
                              <button style={S.btnMini} onClick={() => onPagar({
                                empleadoId: f.empleadoId, monto: f.pendiente, semestrePrima: semestre,
                              })}>Pagar</button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {datos.empleados.some(f => f.pagos.some(p => !p.conDetalle)) && (
                <Aviso nivel="media" style={{ marginTop: 12 }}>
                  Hay pagos de prima registrados antes de esta corrección (el sistema proponía el saldo provisionado, sin el último mes).
                  Para completarlos, pagá lo que dice "Falta por pagar", o en "Pagos registrados" usá "Corregir" para anularlo y registrarlo completo.
                </Aviso>
              )}
              <Aviso nivel="info" style={{ marginTop: 10 }}>
                Los días que aún no se han causado (normalmente el último mes) quedan como prima pagada por anticipado y se cruzan
                solos cuando causes ese mes. No se cuenta dos veces el gasto. No se descuentan licencias no remuneradas: si las hubo, ajustá el monto.
              </Aviso>
            </>
          )}

          {error && <Aviso nivel="grave" style={{ marginTop: 12 }}>{error}</Aviso>}
        </div>
      </div>
    </div>
  );
};

export default ModalPrimaSemestre;
