// ═════════════════════════════════════════════════════════════════════════════
// ✅ LUCY-HORARIO-001 (2026-11-26) — Festivos de Colombia y ventana de llamadas
// ─────────────────────────────────────────────────────────────────────────────
// Calcula los festivos de CUALQUIER año (Ley 51 de 1983, "Ley Emiliani") en vez
// de una lista quemada por año. Sirve a Lucy y a cualquier módulo que necesite
// saber si un día es hábil.
//
// Ventana de llamadas de Lucy — FIJA, no configurable por tenant ni por el
// SuperAdmin (decisión de Milena):
//   · Lunes a viernes 8:00 a 18:00
//   · Sábados 9:00 a 12:00
//   · Nunca domingos ni festivos
// Está dentro de lo que permite la Ley 2300 de 2023.
//
// Hora Colombia = UTC-5 todo el año (sin horario de verano), por eso se trabaja
// con Date.now() - 5h y getters UTC, igual que el resto del backend.
// ═════════════════════════════════════════════════════════════════════════════

const OFFSET_MS = 5 * 3600 * 1000;
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
const utc = (y, m, d) => new Date(Date.UTC(y, m - 1, d));
const sumarDias = (d, n) => new Date(d.getTime() + n * 86400000);

// Domingo de Pascua (algoritmo anónimo gregoriano)
const domingoPascua = (y) => {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mes = Math.floor((h + l - 7 * m + 114) / 31);
  const dia = ((h + l - 7 * m + 114) % 31) + 1;
  return utc(y, mes, dia);
};

// Traslada al lunes siguiente si no cae en lunes (Ley Emiliani)
const alLunes = (d) => {
  const dow = d.getUTCDay();
  return dow === 1 ? d : sumarDias(d, (8 - dow) % 7);
};

const cache = new Map();
const festivosDelAnio = (y) => {
  if (cache.has(y)) return cache.get(y);
  const p = domingoPascua(y);
  const lista = [
    utc(y, 1, 1), utc(y, 5, 1), utc(y, 7, 20), utc(y, 8, 7), utc(y, 12, 8), utc(y, 12, 25),
    alLunes(utc(y, 1, 6)), alLunes(utc(y, 3, 19)), alLunes(utc(y, 6, 29)), alLunes(utc(y, 8, 15)),
    alLunes(utc(y, 10, 12)), alLunes(utc(y, 11, 1)), alLunes(utc(y, 11, 11)),
    sumarDias(p, -3), sumarDias(p, -2),                 // Jueves y Viernes Santo
    alLunes(sumarDias(p, 39)), alLunes(sumarDias(p, 60)), alLunes(sumarDias(p, 68)), // Ascensión, Corpus, Sagrado Corazón
  ];
  const set = new Set(lista.map(ymd));
  cache.set(y, set);
  return set;
};

const esFestivo = (fechaStr) => festivosDelAnio(Number(String(fechaStr).slice(0, 4))).has(String(fechaStr).slice(0, 10));

// 'YYYY-MM-DD' → lunes a viernes y no festivo
const esDiaHabil = (fechaStr) => {
  const [y, m, d] = String(fechaStr).slice(0, 10).split('-').map(Number);
  const dow = utc(y, m, d).getUTCDay();
  return dow >= 1 && dow <= 5 && !esFestivo(fechaStr);
};

// Ventana del día: { abre, cierra } en horas, o null si ese día no se llama
const ventanaDelDia = (fechaStr) => {
  const [y, m, d] = String(fechaStr).slice(0, 10).split('-').map(Number);
  const dow = utc(y, m, d).getUTCDay();
  if (dow === 0 || esFestivo(fechaStr)) return null;
  if (dow === 6) return { abre: 9, cierra: 12 };
  return { abre: 8, cierra: 18 };
};

// ¿Se puede llamar en este instante? (ms epoch; por defecto ahora)
const enVentanaLlamadas = (ahoraMs = Date.now()) => {
  const co = new Date(ahoraMs - OFFSET_MS);
  const v = ventanaDelDia(ymd(co));
  if (!v) return false;
  const h = co.getUTCHours();
  return h >= v.abre && h < v.cierra;
};

// Próxima apertura de la ventana, como 'YYYY-MM-DDTHH:mm' hora Colombia.
// Si ya estamos dentro de la ventana devuelve el minuto actual.
// `minimoMs`: no antes de ese instante (p. ej. ahora + 1 hora tras un aviso).
const siguienteAperturaVentana = (desdeMs = Date.now()) => {
  const co = new Date(desdeMs - OFFSET_MS);
  const hoy = ymd(co);
  const v = ventanaDelDia(hoy);
  const h = co.getUTCHours();
  if (v && h >= v.abre && h < v.cierra) {
    return `${hoy}T${pad(h)}:${pad(co.getUTCMinutes())}`;
  }
  if (v && h < v.abre) return `${hoy}T${pad(v.abre)}:00`;
  let dia = sumarDias(utc(co.getUTCFullYear(), co.getUTCMonth() + 1, co.getUTCDate()), 1);
  for (let i = 0; i < 15; i++) {
    const vd = ventanaDelDia(ymd(dia));
    if (vd) return `${ymd(dia)}T${pad(vd.abre)}:00`;
    dia = sumarDias(dia, 1);
  }
  return `${ymd(dia)}T08:00`; // inalcanzable: nunca hay 15 días seguidos sin ventana
};

// 'YYYY-MM-DDTHH:mm' (Colombia) → ms epoch
const msDeFechaHoraCO = (fh) => new Date(`${fh}:00-05:00`).getTime();

// 'YYYY-MM-DDTHH:mm' → "lunes 30 de noviembre, 8:00 a. m."
const DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const fechaHoraBonita = (fh) => {
  const [f, hm] = String(fh).split('T');
  const [y, m, d] = f.split('-').map(Number);
  const [hh, mm] = (hm || '00:00').split(':').map(Number);
  const h12 = hh % 12 === 0 ? 12 : hh % 12;
  return `${DIAS[utc(y, m, d).getUTCDay()]} ${d} de ${MESES[m - 1]}, ${h12}:${pad(mm)} ${hh < 12 ? 'a. m.' : 'p. m.'}`;
};

const HORARIO_TEXTO = 'lunes a viernes de 8:00 a. m. a 6:00 p. m. y sábados de 9:00 a. m. a 12:00 m., sin domingos ni festivos';

module.exports = {
  festivosDelAnio,
  esFestivo,
  esDiaHabil,
  ventanaDelDia,
  enVentanaLlamadas,
  siguienteAperturaVentana,
  msDeFechaHoraCO,
  fechaHoraBonita,
  HORARIO_TEXTO,
};
