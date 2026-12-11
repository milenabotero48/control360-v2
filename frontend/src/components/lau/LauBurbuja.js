// ============================================================
// Control360 — Lau · burbuja y panel
// Ubicación: frontend/src/components/lau/LauBurbuja.js
// ✅ LAU-002 (Fase 2)
// ------------------------------------------------------------
// · Solo aparece si el suscriptor tiene Lau activa (GET /lau/estado).
//   Si la prueba de 15 días venció, el Admin ve a Lau en gris con el
//   aviso; los demás usuarios no ven nada.
// · Se arrastra a cualquier borde y se queda donde el usuario la deja
//   (posición guardada por usuario en el navegador).
// · Se puede minimizar a una pestaña pequeña: en el celular nunca debe
//   tapar los botones del mensajero (Gestionar, cámara, cobrar).
// · Lee los resúmenes ya calculados por el servidor (lau_resumenes):
//   abrir la burbuja NO recalcula nada. Refresca cada 15 minutos.
// ============================================================
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { lauApi, PAGINA_DE_MODULO, NOMBRE_MOMENTO, COLOR_NIVEL, SUGERENCIAS, guardado } from './lauApi';
import LauAjustes from './LauAjustes';

const IMG = { principal: '/lau/principal.png', preocupada: '/lau/preocupada.png', celebrando: '/lau/celebrando.png' };
const ORDEN_MOMENTOS = ['cierre', 'mediodia', 'manana']; // el más reciente primero
const TAM = 60;
const REFRESCO_MS = 15 * 60 * 1000;

const esMovil = () => typeof window !== 'undefined' && window.innerWidth < 768;
const pendientesDe = (r) => (r ? Number(r.pendientes) || 0 : 0);
const hora = (iso) => {
  try { return new Date(iso).toLocaleTimeString('es-CO', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Bogota' }); }
  catch (e) { return ''; }
};

export default function LauBurbuja({ user, onNavegar, pantalla }) {
  const uid = user?.uid || user?.id || user?._id || user?.email || 'yo';
  const claveRes = `lau_pos_${uid}`;
  const [estado, setEstado] = useState(null);
  const [datos, setDatos] = useState(null);
  const [abierto, setAbierto] = useState(false);
  const [ajustes, setAjustes] = useState(false);
  const [momento, setMomento] = useState(null);
  const [movil, setMovil] = useState(esMovil());
  const [pos, setPos] = useState(() => guardado.leer(claveRes, null));
  const [minimizada, setMinimizada] = useState(() => !!guardado.leer(`${claveRes}_min`, false));
  const [arrastre, setArrastre] = useState(null);
  const [globo, setGlobo] = useState(false);
  const movido = useRef(false);
  // ✅ LAU-003: chat con los manuales
  const [vista, setVista] = useState('resumen');
  const [chat, setChat] = useState([]);
  const [pregunta, setPregunta] = useState('');
  const [pensando, setPensando] = useState(false);
  const finChat = useRef(null);
  useEffect(() => { if (finChat.current) finChat.current.scrollIntoView({ block: 'end' }); }, [chat, pensando]);

  const enviar = async (texto) => {
    const t = String(texto || '').trim();
    if (!t || pensando) return;
    const historial = chat.slice(-12);
    setChat(c => [...c, { rol: 'user', texto: t }]);
    setPregunta('');
    setPensando(true);
    try {
      const r = await lauApi.chat(t, historial, pantalla);
      setChat(c => [...c, { rol: 'lau', texto: r.respuesta }]);
    } catch (e) {
      setChat(c => [...c, { rol: 'lau', texto: e?.response?.data?.error || 'No pude responder en este momento. Intenta de nuevo.', error: true }]);
    }
    setPensando(false);
  };

  // ─── Datos ─────────────────────────────────────────────────────────────
  const cargar = useCallback(async () => {
    try {
      const est = await lauApi.estado();
      setEstado(est);
      if (!est.activo) return;
      const d = await lauApi.hoy();
      setDatos(d);
    } catch (e) {
      // Lau nunca rompe la app: si falla, simplemente no se muestra.
      console.warn('[Lau] no disponible:', e?.response?.data?.error || e.message);
    }
  }, []);

  useEffect(() => {
    cargar();
    const t = setInterval(cargar, REFRESCO_MS);
    const onResize = () => setMovil(esMovil());
    window.addEventListener('resize', onResize);
    return () => { clearInterval(t); window.removeEventListener('resize', onResize); };
  }, [cargar]);

  const fecha = datos?.fecha;
  const claveVisto = `lau_visto_${uid}_${fecha}`;
  const [vistos, setVistos] = useState([]);
  useEffect(() => { if (fecha) setVistos(guardado.leer(claveVisto, [])); }, [fecha, claveVisto]);

  const resumenes = datos?.resumenes || {};
  const disponibles = ORDEN_MOMENTOS.filter(m => resumenes[m]);
  const actual = momento && resumenes[momento] ? momento : disponibles[0] || null;
  const noVistos = disponibles.filter(m => !vistos.includes(m));
  const badge = noVistos.reduce((s, m) => s + pendientesDe(resumenes[m]), 0) + (datos?.bienvenida && !vistos.includes('bienvenida') ? 1 : 0);
  const hayRojo = disponibles.some(m => (resumenes[m].secciones || []).some(s => s.items.some(i => i.nivel === 'rojo')));
  const todoBien = disponibles.length > 0 && disponibles.every(m => pendientesDe(resumenes[m]) === 0);
  const cara = estado && !estado.activo ? 'principal' : hayRojo ? 'preocupada' : todoBien ? 'celebrando' : 'principal';

  // Globo de saludo (solo escritorio) cuando hay algo nuevo sin ver.
  useEffect(() => {
    if (movil || !datos || abierto || badge === 0) return;
    setGlobo(true);
    const t = setTimeout(() => setGlobo(false), 7000);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [datos?.fecha, disponibles.length]);

  const abrir = () => {
    setGlobo(false);
    setAbierto(true);
    cargar();
    const nuevos = Array.from(new Set([...vistos, ...disponibles, ...(datos?.bienvenida ? ['bienvenida'] : [])]));
    setVistos(nuevos);
    guardado.escribir(claveVisto, nuevos);
  };

  // ─── Posición y arrastre ───────────────────────────────────────────────
  const posActual = () => {
    const alto = window.innerHeight;
    const yDef = alto - (movil ? 150 : 110);
    const p = pos || { lado: 'izq', y: yDef };
    return { lado: p.lado === 'der' ? 'der' : 'izq', y: Math.min(Math.max(p.y, 70), alto - (movil ? 140 : 90)) };
  };

  const alPresionar = (e) => {
    movido.current = false;
    const p = e.touches ? e.touches[0] : e;
    setArrastre({ x0: p.clientX, y0: p.clientY, x: p.clientX, y: p.clientY });
  };

  useEffect(() => {
    if (!arrastre) return undefined;
    const mover = (e) => {
      const p = e.touches ? e.touches[0] : e;
      if (Math.abs(p.clientX - arrastre.x0) + Math.abs(p.clientY - arrastre.y0) > 8) movido.current = true;
      if (movido.current && e.cancelable) e.preventDefault();
      setArrastre(a => (a ? { ...a, x: p.clientX, y: p.clientY } : a));
    };
    const soltar = () => {
      if (movido.current) {
        const nueva = { lado: arrastre.x < window.innerWidth / 2 ? 'izq' : 'der', y: arrastre.y - TAM / 2 };
        setPos(nueva);
        guardado.escribir(claveRes, nueva);
      } else {
        abrir();
      }
      setArrastre(null);
    };
    window.addEventListener('mousemove', mover);
    window.addEventListener('mouseup', soltar);
    window.addEventListener('touchmove', mover, { passive: false });
    window.addEventListener('touchend', soltar);
    return () => {
      window.removeEventListener('mousemove', mover);
      window.removeEventListener('mouseup', soltar);
      window.removeEventListener('touchmove', mover);
      window.removeEventListener('touchend', soltar);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrastre]);

  const minimizar = (v) => {
    setMinimizada(v);
    guardado.escribir(`${claveRes}_min`, v);
    if (v) setAbierto(false);
  };

  // ─── ¿Se muestra? ──────────────────────────────────────────────────────
  if (!estado) return null;
  const pruebaVencida = !estado.activo && estado.motivo === 'demo_vencida' && user?.role === 'admin';
  if (!estado.activo && !pruebaVencida) return null;

  const p = posActual();
  const estiloLado = p.lado === 'der' ? { right: 12 } : { left: 12 };
  const durante = arrastre && movido.current
    ? { left: arrastre.x - TAM / 2, top: arrastre.y - TAM / 2, right: 'auto', transition: 'none' }
    : { top: p.y, ...estiloLado };

  const irA = (modulo) => {
    const pagina = PAGINA_DE_MODULO[modulo];
    if (pagina && onNavegar) { onNavegar(pagina); setAbierto(false); }
  };

  // ─── Pestaña minimizada ────────────────────────────────────────────────
  if (minimizada) {
    return (
      <button
        onClick={() => minimizar(false)}
        title="Mostrar a Lau"
        style={{
          position: 'fixed', top: p.y + 8, [p.lado === 'der' ? 'right' : 'left']: 0, zIndex: 1300,
          width: 26, height: 44, border: 'none', cursor: 'pointer', padding: 0,
          background: 'linear-gradient(180deg,#7c3aed,#4f46e5)',
          borderRadius: p.lado === 'der' ? '10px 0 0 10px' : '0 10px 10px 0',
          boxShadow: '0 4px 12px rgba(79,70,229,.35)', display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
        <span style={{ color: '#fff', fontSize: 13, fontWeight: 800 }}>L</span>
        {badge > 0 && <span style={{ position: 'absolute', top: -4, [p.lado === 'der' ? 'left' : 'right']: -4, width: 10, height: 10, borderRadius: '50%', background: '#dc2626', border: '2px solid #fff' }} />}
      </button>
    );
  }

  // ─── Panel ─────────────────────────────────────────────────────────────
  const r = actual ? resumenes[actual] : null;
  const panelEstilo = movil
    ? { left: 0, right: 0, bottom: 0, width: '100%', maxHeight: '78vh', borderRadius: '20px 20px 0 0' }
    : { [p.lado === 'der' ? 'right' : 'left']: 84, bottom: 24, width: 390, maxHeight: '78vh', borderRadius: 18 };

  const panel = abierto && (
    <>
      {movil && <div onClick={() => setAbierto(false)} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.35)', zIndex: 1299 }} />}
      <div role="dialog" aria-label="Lau, tu asistente" style={{
        position: 'fixed', zIndex: 1300, background: '#fff', boxShadow: '0 24px 60px rgba(30,27,75,.28)',
        display: 'flex', flexDirection: 'column', overflow: 'hidden', fontFamily: 'inherit', ...panelEstilo,
      }}>
        {/* Encabezado */}
        <div style={{ background: 'linear-gradient(135deg,#1e1b4b 0%,#4338ca 60%,#7c3aed 100%)', padding: '14px 16px', display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0 }}>
          <img src={IMG[cara]} alt="Lau" width={46} height={46} style={{ borderRadius: '50%', border: '2px solid rgba(255,255,255,.7)', filter: pruebaVencida ? 'grayscale(1)' : 'none' }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ color: '#fff', fontWeight: 800, fontSize: 16 }}>Lau</div>
            <div style={{ color: '#c7d2fe', fontSize: 12 }}>Tu asistente de Control360</div>
          </div>
          {estado.plan === 'demo' && estado.activo && (
            <span style={{ background: 'rgba(255,255,255,.15)', color: '#fff', fontSize: 11, fontWeight: 700, padding: '4px 8px', borderRadius: 999 }}>
              Prueba · {estado.diasRestantes === 0 ? 'último día' : `${estado.diasRestantes} días`}
            </span>
          )}
          {user?.role === 'admin' && estado.activo && (
            <button onClick={() => setAjustes(true)} title="Ajustes de Lau" style={btnIcono}>⚙️</button>
          )}
          <button onClick={() => minimizar(true)} title="Ocultar burbuja" style={btnIcono}>—</button>
          <button onClick={() => setAbierto(false)} title="Cerrar" style={btnIcono}>✕</button>
        </div>

        {estado.activo && (
          <div style={{ display: 'flex', background: '#fff', borderBottom: '1px solid #eef2f7', flexShrink: 0 }}>
            {[['resumen', 'Resumen del día'], ['chat', 'Pregúntame']].map(([k, t]) => (
              <button key={k} onClick={() => setVista(k)} style={{
                flex: 1, border: 'none', background: 'transparent', cursor: 'pointer', padding: '10px 0', fontSize: 13, fontWeight: 800,
                color: vista === k ? '#4f46e5' : '#94a3b8', borderBottom: vista === k ? '3px solid #4f46e5' : '3px solid transparent',
              }}>{t}</button>
            ))}
          </div>
        )}

        {estado.activo && vista === 'chat' && (
          <>
            {/* FIX LAU-004: minHeight 0 para que la caja de texto no quede oculta en pantallas bajas */}
            <div style={{ overflowY: 'auto', padding: 14, background: '#f8fafc', flex: 1, minHeight: 0 }}>
              {chat.length === 0 && (
                <>
                  <div style={{ fontSize: 13.5, color: '#334155', lineHeight: 1.5, marginBottom: 10 }}>
                    Hola, soy Lau 👋 Pregúntame cómo hacer algo en Control360 y te explico paso a paso.
                  </div>
                  {(SUGERENCIAS[user?.role] || SUGERENCIAS.admin).map(s => (
                    <button key={s} onClick={() => enviar(s)} style={{
                      display: 'block', width: '100%', textAlign: 'left', border: '1px solid #ddd6fe', background: '#fff', color: '#4338ca',
                      borderRadius: 12, padding: '9px 12px', marginBottom: 6, cursor: 'pointer', fontSize: 13, fontWeight: 600,
                    }}>{s}</button>
                  ))}
                </>
              )}
              {chat.map((m, i) => (
                <div key={i} style={{ display: 'flex', justifyContent: m.rol === 'user' ? 'flex-end' : 'flex-start', marginBottom: 8 }}>
                  <div style={{
                    maxWidth: '86%', padding: '9px 12px', borderRadius: 14, fontSize: 13.5, lineHeight: 1.5, whiteSpace: 'pre-line',
                    background: m.rol === 'user' ? 'linear-gradient(135deg,#7c3aed,#4f46e5)' : (m.error ? '#fef2f2' : '#fff'),
                    color: m.rol === 'user' ? '#fff' : (m.error ? '#991b1b' : '#1e293b'),
                    border: m.rol === 'user' ? 'none' : '1px solid #e2e8f0',
                    borderBottomRightRadius: m.rol === 'user' ? 4 : 14, borderBottomLeftRadius: m.rol === 'user' ? 14 : 4,
                  }}>{m.texto}</div>
                </div>
              ))}
              {pensando && <div style={{ fontSize: 13, color: '#64748b', padding: '4px 2px' }}>Lau está escribiendo…</div>}
              <div ref={finChat} />
            </div>
            <form onSubmit={(e) => { e.preventDefault(); enviar(pregunta); }} style={{ display: 'flex', gap: 8, padding: 10, borderTop: '1px solid #eef2f7', background: '#fff', flexShrink: 0 }}>
              <input value={pregunta} onChange={e => setPregunta(e.target.value)} maxLength={800} placeholder="Escribe tu pregunta…"
                style={{ flex: 1, border: '1px solid #e2e8f0', borderRadius: 12, padding: '10px 12px', fontSize: 14, outline: 'none', minWidth: 0 }} />
              <button type="submit" disabled={pensando || !pregunta.trim()} style={{
                border: 'none', borderRadius: 12, padding: '0 16px', fontWeight: 800, color: '#fff', cursor: 'pointer',
                background: pensando || !pregunta.trim() ? '#cbd5e1' : 'linear-gradient(135deg,#7c3aed,#4f46e5)',
              }}>Enviar</button>
            </form>
          </>
        )}

        {(vista === 'resumen' || !estado.activo) && (<>
        <div style={{ overflowY: 'auto', padding: 14, background: '#f8fafc', flex: 1 }}>
          {pruebaVencida && (
            <Tarjeta nivel="info">
              <b>Tu prueba de Lau terminó</b> el {estado.demoHasta}. Para seguir recibiendo los resúmenes del día y las alertas de tu equipo, comunícate con Control360 para activarla.
            </Tarjeta>
          )}

          {datos?.bienvenida && (
            <div style={{ background: 'linear-gradient(135deg,#ede9fe,#e0e7ff)', border: '1px solid #c4b5fd', borderRadius: 14, padding: 12, marginBottom: 12, whiteSpace: 'pre-line', fontSize: 13.5, color: '#312e81', lineHeight: 1.5 }}>
              {datos.bienvenida.texto}
            </div>
          )}

          {estado.activo && disponibles.length > 1 && (
            <div style={{ display: 'flex', gap: 6, marginBottom: 12, flexWrap: 'wrap' }}>
              {disponibles.map(m => (
                <button key={m} onClick={() => setMomento(m)} style={{
                  border: 'none', cursor: 'pointer', borderRadius: 999, padding: '6px 12px', fontSize: 12, fontWeight: 700,
                  background: m === actual ? '#4f46e5' : '#e0e7ff', color: m === actual ? '#fff' : '#3730a3',
                }}>{NOMBRE_MOMENTO[m]}</button>
              ))}
            </div>
          )}

          {estado.activo && !r && (
            <Tarjeta nivel="info">
              Todavía no hay resumen de hoy. Lau lo prepara a las <b>7:00 a. m.</b>, avisa a las <b>12:00 m.</b> si hace falta y cierra el día a las <b>5:45 p. m.</b>
            </Tarjeta>
          )}

          {r && (
            <>
              <div style={{ fontSize: 13, color: '#475569', marginBottom: 10 }}>
                <b style={{ color: '#1e1b4b' }}>{NOMBRE_MOMENTO[actual]}</b> · {hora(r.generadoEn)}
              </div>
              {(!r.secciones || r.secciones.length === 0) && <Tarjeta nivel="verde">Todo en orden hoy ✅</Tarjeta>}
              {(r.secciones || []).map(s => (
                <div key={s.titulo} style={{ marginBottom: 12 }}>
                  <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.06em', textTransform: 'uppercase', color: '#64748b', margin: '4px 2px 6px' }}>{s.titulo}</div>
                  {s.items.map((i, k) => (
                    <Tarjeta key={k} nivel={i.nivel}>
                      <div>{i.texto}</div>
                      {PAGINA_DE_MODULO[i.modulo] && onNavegar && (
                        <button onClick={() => irA(i.modulo)} style={{ marginTop: 8, border: 'none', background: 'transparent', color: COLOR_NIVEL[i.nivel]?.texto || '#4f46e5', fontWeight: 800, fontSize: 12.5, cursor: 'pointer', padding: 0 }}>
                          Ir a revisarlo →
                        </button>
                      )}
                    </Tarjeta>
                  ))}
                </div>
              ))}
            </>
          )}
        </div>

        <div style={{ padding: '8px 14px', borderTop: '1px solid #eef2f7', fontSize: 11, color: '#94a3b8', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#fff' }}>
          <span>Arrastra la burbuja para moverla</span>
          <button onClick={cargar} style={{ border: 'none', background: 'transparent', color: '#4f46e5', fontWeight: 700, fontSize: 12, cursor: 'pointer' }}>↻ Actualizar</button>
        </div>
        </>)}
      </div>
    </>
  );

  return (
    <>
      {panel}
      {ajustes && <LauAjustes onCerrar={() => setAjustes(false)} />}

      {/* Globo de saludo */}
      {globo && !abierto && (
        <div onClick={abrir} style={{
          position: 'fixed', zIndex: 1300, top: p.y + 6, [p.lado === 'der' ? 'right' : 'left']: 84,
          background: '#fff', color: '#1e1b4b', borderRadius: 14, padding: '10px 14px', fontSize: 13, fontWeight: 600,
          boxShadow: '0 10px 30px rgba(30,27,75,.18)', cursor: 'pointer', maxWidth: 240, border: '1px solid #e0e7ff',
        }}>
          {badge > 0 ? `Tienes ${badge} ${badge === 1 ? 'tema' : 'temas'} por revisar hoy 👀` : 'Tu resumen del día está listo'}
        </div>
      )}

      {/* Burbuja */}
      <div
        onMouseDown={alPresionar}
        onTouchStart={alPresionar}
        title="Lau, tu asistente"
        style={{
          position: 'fixed', zIndex: 1300, width: TAM, height: TAM, borderRadius: '50%', cursor: arrastre ? 'grabbing' : 'pointer',
          padding: 3, background: 'linear-gradient(135deg,#7c3aed,#4f46e5)', boxShadow: '0 10px 28px rgba(79,70,229,.45)',
          userSelect: 'none', touchAction: 'none', transition: 'top .2s, left .2s, right .2s', ...durante,
        }}>
        <img src={IMG[cara]} alt="Lau" draggable={false} width={TAM - 6} height={TAM - 6}
          style={{ borderRadius: '50%', display: 'block', background: '#fff', filter: pruebaVencida ? 'grayscale(1)' : 'none', pointerEvents: 'none' }} />
        {badge > 0 && (
          <span style={{
            position: 'absolute', top: -4, right: -4, minWidth: 22, height: 22, padding: '0 6px', borderRadius: 999,
            background: '#dc2626', color: '#fff', fontSize: 12, fontWeight: 800, display: 'flex', alignItems: 'center',
            justifyContent: 'center', border: '2px solid #fff', boxSizing: 'border-box',
          }}>{badge > 99 ? '99+' : badge}</span>
        )}
      </div>
    </>
  );
}

const btnIcono = {
  width: 30, height: 30, borderRadius: 8, border: 'none', cursor: 'pointer', flexShrink: 0,
  background: 'rgba(255,255,255,.14)', color: '#fff', fontSize: 14, fontWeight: 700,
};

function Tarjeta({ nivel = 'info', children }) {
  const c = COLOR_NIVEL[nivel] || COLOR_NIVEL.info;
  return (
    <div style={{
      background: c.fondo, border: `1px solid ${c.borde}`, borderLeft: `4px solid ${c.punto}`, borderRadius: 12,
      padding: '10px 12px', marginBottom: 8, fontSize: 13.5, lineHeight: 1.5, color: c.texto,
    }}>
      {children}
    </div>
  );
}
