// ============================================================
// Control360 — Mover un vencimiento a otro mes sin perder su historia
// Ubicación: backend/services/vencimientosReprogramar.js
// ------------------------------------------------------------
// ✅ TELEVENC-NUEVAFECHA-001 (2026-12-10)
//
// PARA QUÉ: no todos los clientes recargan con nosotros ni en el mes que dice
// la base. Cuando el asesor confirma en la llamada cuál es la próxima recarga
// real del cliente, el vencimiento tiene que quedar en ESE mes para que
// Vencimientos, la cola de Telemercadeo y Lucy lo traigan en el momento
// correcto.
//
// REGLAS (definidas por Milena):
//   · Un solo registro por cliente/equipo: la fecha se MUEVE en el mismo
//     documento, no se crea un vencimiento duplicado.
//   · Lo que pasó no se pierde: cada movimiento queda en `reprogramaciones`
//     (de qué mes a qué mes, quién, cuándo, por qué) y la fecha que traía
//     el registro al primer movimiento queda en `fechaVencimientoOriginal`.
//   · "Ya recargó" ya NO saca al cliente: el vencimiento pasa al mes de la
//     próxima recarga y sigue activo. Solo "no interesa / no volver a llamar"
//     deja al cliente inactivo (y aun así queda en la base con su historial).
//
// Módulo puro (sin Firestore): lo usan la llamada de telemercadeo
// (routes/comercial.js) y la recuperación masiva (routes/vencimientos.js),
// para que ambas escriban exactamente lo mismo.
// ============================================================

const MESES_MAX_ADELANTE = 24;

const esMes = (s) => typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);

// 'YYYY-MM' + n meses → 'YYYY-MM' (aritmética entera, sin zonas horarias)
const sumarMesesYM = (ym, n) => {
  const [y, m] = ym.split('-').map(Number);
  const total = y * 12 + (m - 1) + n;
  const yy = Math.floor(total / 12);
  const mm = (total % 12) + 1;
  return `${yy}-${String(mm).padStart(2, '0')}`;
};

// El mes nuevo tiene que estar entre el mes siguiente al actual y 24 meses
// adelante. Dentro del mismo mes se usa "Reprogramar llamada", que ya existe.
const validarMesNuevo = (nuevoMes, mesActual) => {
  if (!esMes(nuevoMes)) return 'Selecciona el mes de la próxima recarga';
  if (nuevoMes <= mesActual) return 'El mes de la próxima recarga debe ser posterior al mes actual';
  if (nuevoMes > sumarMesesYM(mesActual, MESES_MAX_ADELANTE)) {
    return `El mes de la próxima recarga no puede estar a más de ${MESES_MAX_ADELANTE} meses`;
  }
  return null;
};

const MOTIVOS = {
  ya_recargo: 'Ya recargó',
  nueva_fecha: 'Cliente indicó otra fecha de recarga',
  recuperacion_ya_recargo: 'Recuperado: estaba cerrado como "Ya recargó"',
};

/**
 * Arma el update de Firestore para mover un vencimiento a `nuevoMes`.
 * @param {object} v       datos actuales del vencimiento
 * @param {object} p       { nuevoMes, motivo, origen, uid, nombre, hoy, notas, FieldValue, ts }
 * @returns {object}       update listo para batch.update
 */
const armarUpdateReprogramacion = (v, p) => {
  const { nuevoMes, motivo, origen, uid, nombre, hoy, notas, FieldValue, ts } = p;
  const de = (v.fechaVencimiento || '').slice(0, 7) || null;
  const prevT = v.telemercadeo || {};

  const registro = {
    de,
    a: nuevoMes,
    motivo,
    motivoTexto: MOTIVOS[motivo] || motivo,
    origen,                       // 'telemercadeo' | 'recuperacion'
    por: uid || null,
    porNombre: nombre || null,
    fecha: hoy,
    notas: notas || null,
  };
  // Para la recuperación: se deja escrito de cuándo era el "Ya recargó".
  if (p.fechaReferencia) registro.fechaReferencia = p.fechaReferencia;
  if (p.marcadoPor) registro.marcadoPor = p.marcadoPor;

  const update = {
    fechaVencimiento: `${nuevoMes}-01`,
    fechaVencimientoOriginal: v.fechaVencimientoOriginal || v.fechaVencimiento || null,
    reprogramaciones: FieldValue.arrayUnion(registro),
    ultimaReprogramacion: registro,

    // Ciclo nuevo y activo: el estado se vuelve a calcular por la fecha.
    gestionado: false,
    estadoCiclo: FieldValue.delete(),
    yaRecargo: false,            // si no, Lucy y las rondas lo seguirían excluyendo
    motivoPerdido: FieldValue.delete(),

    // Sin arrastres del ciclo anterior: Lucy cuenta intentos por
    // clienteId|fecha|ronda, así que con la fecha nueva arranca de cero.
    escaladoTelemercadeo: false,
    motivoEscalamiento: FieldValue.delete(),
    rondaLucy: 0,

    telemercadeo: {
      totalLlamadas: prevT.totalLlamadas || 0,
      ultimaLlamada: prevT.ultimaLlamada || null,
      notas: notas || prevT.notas || null,
      intentosFallidos: 0,
      proximaLlamada: null,
      sinContacto: false,
    },
    updatedAt: ts,
  };

  // "Ya recargó" en el mes X → la última recarga fue 12 meses antes del
  // próximo vencimiento. Para "otra fecha" no se sabe cuándo recargó.
  if (motivo === 'ya_recargo' || motivo === 'recuperacion_ya_recargo') {
    update.fechaUltimaRecarga = `${sumarMesesYM(nuevoMes, -12)}-01`;
  }
  return update;
};

module.exports = {
  MESES_MAX_ADELANTE,
  MOTIVOS,
  esMes,
  sumarMesesYM,
  validarMesNuevo,
  armarUpdateReprogramacion,
};
