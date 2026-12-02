// ============================================================
// Control360 — Refresco automático económico para pantallas
// Ubicación: frontend/src/utils/refrescoAuto.js
// ------------------------------------------------------------
// ✅ LECTURAS-001 (2026-12-02)
// Firestore cobra por documento leído. Un temporizador agresivo en una
// pestaña olvidada era el mayor gasto de la plataforma. Esta utilidad:
//   · llama fn({ auto: true }) cada `ms` SOLO si la pestaña está visible
//     (el backend responde con caché a las peticiones ?auto=1);
//   · al volver a la pestaña, refresca una vez si el dato ya venció;
//   · devuelve la función de limpieza para el useEffect.
// Mismo patrón que PanelOperacion.js.
// ============================================================
export function iniciarRefrescoAuto(fn, ms) {
  let ultima = Date.now();
  const tick = () => {
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
    ultima = Date.now();
    fn({ auto: true });
  };
  const t = setInterval(tick, ms);
  const alVolver = () => {
    if (document.visibilityState === 'visible' && Date.now() - ultima >= ms) tick();
  };
  document.addEventListener('visibilitychange', alVolver);
  return () => { clearInterval(t); document.removeEventListener('visibilitychange', alVolver); };
}

/** Sufijo de URL para peticiones del temporizador. */
export const sufijoAuto = (opts, hayQuery = false) => (opts && opts.auto ? `${hayQuery ? '&' : '?'}auto=1` : '');
