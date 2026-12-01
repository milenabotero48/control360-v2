// ═══════════════════════════════════════════════════════════════════════════════
// pilaUI.js — piezas compartidas de la planilla PILA por período
// PILA-CAUSACION-002
// ═══════════════════════════════════════════════════════════════════════════════
import React from 'react';

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
  'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

/** '2026-10' → 'octubre 2026' */
export const nombrePeriodo = (p) => {
  const [a, m] = String(p || '').split('-').map(Number);
  return a && m ? `${MESES[m - 1]} ${a}` : String(p || '');
};

export const ESTADOS_PILA = {
  listo:             { texto: 'Listo para pagar',      color: '#166534', bg: '#dcfce7' },
  en_curso:          { texto: 'Mes en curso',          color: '#475569', bg: '#f1f5f9' },
  sin_causar:        { texto: 'Falta causar el mes',   color: '#991b1b', bg: '#fee2e2' },
  causado_sin_marca: { texto: 'Falta preparar el mes', color: '#92400e', bg: '#fef3c7' },
};

export const EstadoPila = ({ estado }) => {
  const e = ESTADOS_PILA[estado] || ESTADOS_PILA.sin_causar;
  return (
    <span style={{ fontSize: 10.5, fontWeight: 700, padding: '3px 9px', borderRadius: 20,
      background: e.bg, color: e.color, whiteSpace: 'nowrap' }}>
      {e.texto}
    </span>
  );
};
