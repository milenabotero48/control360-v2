// ═══════════════════════════════════════════════════════════════════════════════
// ModalPrepararPeriodoPILA.js — marca un mes causado como pasivo de la PILA
// ─────────────────────────────────────────────────────────────────────────────
// PILA-CAUSACION-002
//
// Un mes causado por la ruta retroactiva vieja (o con el interruptor apagado)
// tiene los aportes patronales calculados pero SIN la marca de seguridad
// social: por eso el panel mostraba solo la retención al trabajador.
//
// Primero muestra la vista previa (qué provisiones, por cuánto y si hay
// egresos que parecen la PILA digitada como gasto — marcarlo con esos egresos
// vivos contaría el gasto dos veces). Luego aplica con PIN y motivo.
// ═══════════════════════════════════════════════════════════════════════════════
import React, { useState, useEffect } from 'react';
import { S, Aviso, CampoPin, api, fmt, errorDe } from './nominaUI';
import { nombrePeriodo } from './pilaUI';

const ModalPrepararPeriodoPILA = ({ periodo, onListo, onCerrar }) => {
  const [preview, setPreview] = useState(null);
  const [cargando, setCargando] = useState(true);
  const [motivo, setMotivo] = useState('');
  const [pin, setPin] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    (async () => {
      try {
        const r = await api.post(`/prestaciones/pila/periodo/${periodo}/marcar`, { preview: true });
        setPreview(r.data);
      } catch (e) { setError(errorDe(e, 'No se pudo cargar la vista previa')); }
      setCargando(false);
    })();
  }, [periodo]);

  const aplicar = async () => {
    setError('');
    if (motivo.trim().length < 10) return setError('Escribí el motivo (mínimo 10 caracteres)');
    if (pin.length !== 4) return setError('El PIN debe tener 4 dígitos');
    setGuardando(true);
    try {
      const r = await api.post(`/prestaciones/pila/periodo/${periodo}/marcar`, { pin, motivo });
      onListo(r.data);
    } catch (e) { setError(errorDe(e, 'No se pudo preparar el período')); }
    setGuardando(false);
  };

  return (
    <div style={S.overlay} onClick={e => e.target === e.currentTarget && onCerrar()}>
      <div style={S.modal(620)}>
        <div style={S.modalHeader}>
          <div>
            <h3 style={S.modalTitle}>Preparar {nombrePeriodo(periodo)} para la PILA</h3>
            <p style={S.cardSub}>
              Deja los aportes patronales del mes como deuda de la planilla, para que el pago real los descargue.
            </p>
          </div>
          <button onClick={onCerrar} style={S.closeBtn}>×</button>
        </div>
        <div style={S.modalBody}>
          {cargando && <div style={{ color: '#64748b', padding: 20 }}>⏳ Calculando…</div>}

          {preview && (
            <>
              {preview.provisiones.length === 0 ? (
                <Aviso nivel="info">Este mes no tiene provisiones sin marcar.</Aviso>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: 14 }}>
                  <thead>
                    <tr><th style={S.th}>Empleado</th><th style={S.th}>Días</th><th style={{ ...S.th, textAlign: 'right' }}>Aportes patronales</th></tr>
                  </thead>
                  <tbody>
                    {preview.provisiones.map(p => (
                      <tr key={p.id}>
                        <td style={S.td}>{p.empleadoNombre}{p.retroactiva ? ' · retroactiva' : ''}</td>
                        <td style={S.td}>{p.diasTrabajados}</td>
                        <td style={S.tdNum}>{fmt(p.totalSeguridadSocial)}</td>
                      </tr>
                    ))}
                    <tr>
                      <td style={{ ...S.td, fontWeight: 800 }} colSpan={2}>Total que queda como deuda de la PILA</td>
                      <td style={{ ...S.tdNum, fontWeight: 800 }}>{fmt(preview.totalAportes)}</td>
                    </tr>
                  </tbody>
                </table>
              )}

              {preview.egresosComoGasto?.length > 0 && (
                <Aviso nivel="grave" style={{ marginBottom: 14 }}>
                  <strong>Ojo, posible gasto doble.</strong> {preview.aviso}
                  <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>
                    {preview.egresosComoGasto.map(e => (
                      <li key={e.id}>{e.numero} · {e.fecha} · {e.categoria} · {fmt(e.monto)} — {e.concepto}</li>
                    ))}
                  </ul>
                </Aviso>
              )}

              {preview.provisiones.length > 0 && (
                <>
                  <div style={S.field}>
                    <label style={S.label}>Motivo *</label>
                    <input style={S.input} value={motivo} onChange={e => setMotivo(e.target.value)}
                      placeholder="Ej: mes causado sin marca, se paga la PILA real del 5 de noviembre" />
                  </div>
                  <CampoPin value={pin} onChange={setPin} accion="La preparación del período" />
                </>
              )}
            </>
          )}

          {error && <Aviso nivel="grave" style={{ marginTop: 4 }}>{error}</Aviso>}

          <div style={S.modalFooter}>
            <button onClick={onCerrar} style={S.btnSecondary} disabled={guardando}>Cancelar</button>
            {preview?.provisiones?.length > 0 && (
              <button onClick={aplicar} style={{ ...S.btnPrimary, opacity: guardando ? 0.6 : 1 }} disabled={guardando}>
                {guardando ? 'Preparando…' : `Preparar ${nombrePeriodo(periodo)}`}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ModalPrepararPeriodoPILA;
