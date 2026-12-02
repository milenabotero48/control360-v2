// ============================================================
// Control360 — Consumo mensual de Lucy (soporte de cobro)
// Ubicación: backend/services/lucyConsumoService.js
// ------------------------------------------------------------
// ✅ LUCY-CONSUMO-001 (2026-12-02)
//
// POR QUÉ EXISTE
// El KPI "Total llamadas" sumaba intentos de TODO el histórico y la pantalla
// de Lucy se mueve por MES DE VENCIMIENTO. Milena no podía saber cuántas
// llamadas se hicieron en noviembre para cobrar la gestión.
//
// REGLAS DE NEGOCIO (Milena)
// - Unidad de cobro = LLAMADA REALIZADA. Un cliente llamado 3 veces cuenta 3,
//   conteste o no: la gestión se hizo y el proveedor cobra el mes igual.
// - El mes es el MES CALENDARIO EN QUE SE HIZO LA LLAMADA (hora Colombia),
//   NO mesVencimiento. En diciembre se llaman vencimientos de agosto: cortar
//   por vencimiento haría que el cobro no cuadre con la factura del proveedor.
// - Las llamadas de prueba NO cuentan.
// - Las que el proveedor rechazó antes de marcar (estado 'fallida') se
//   muestran aparte y NO entran al total cobrable: nunca sonó un teléfono.
//
// SOLO LECTURA: no toca motor, paquetes, rondas, webhook ni vencimientos.
// ============================================================

const { db, admin } = require('../config/firebase');

const OFFSET_CO_MS = 5 * 3600 * 1000; // Colombia UTC-5, sin horario de verano

// Resultados en los que una persona SÍ atendió la llamada.
const CONTESTADAS = ['cerrada', 'reagendada', 'inactivo_cliente', 'escalado_asesor', 'no_interesado'];

// ✅ LUCY-CONSUMO-002: una llamada lanzada que a los 30 min no tiene reporte
// del proveedor no fue atendida. ElevenLabs solo envía el webhook cuando la
// llamada conecta; si nadie contesta, el registro queda 'en_curso' para
// siempre. Si alguien hubiera atendido, el webhook o la herramienta de cierre
// ya habrían fijado el resultado.
const MIN_SIN_REPORTE = 30;

const mesActualCO = () => new Date(Date.now() - OFFSET_CO_MS).toISOString().slice(0, 7);

/** 'YYYY-MM' válido o el mes en curso. */
const normalizarMes = (mes) =>
  (typeof mes === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) ? mes : mesActualCO();

/** Límites UTC [desde, hasta) del mes calendario en hora Colombia. */
const rangoMes = (mes) => {
  const [y, m] = mes.split('-').map(Number);
  const desde = new Date(Date.UTC(y, m - 1, 1) + OFFSET_CO_MS);
  const hasta = new Date(Date.UTC(y, m, 1) + OFFSET_CO_MS);
  return { desde, hasta };
};

const aFecha = (ts) => {
  if (!ts) return null;
  if (typeof ts.toDate === 'function') return ts.toDate();
  if (ts._seconds !== undefined) return new Date(ts._seconds * 1000);
  if (ts.seconds !== undefined) return new Date(ts.seconds * 1000);
  const d = new Date(ts);
  return isNaN(d) ? null : d;
};

/** Fecha y hora en Colombia: { dia: 'YYYY-MM-DD', hora: 'HH:MM' } */
const fechaCO = (d) => {
  const iso = new Date(d.getTime() - OFFSET_CO_MS).toISOString();
  return { dia: iso.slice(0, 10), hora: iso.slice(11, 16) };
};

/**
 * Llamadas del tenant creadas en el rango. Intenta la consulta con índice
 * (adminId + createdAt); si el índice aún no existe, cae a leer el tenant y
 * filtrar en memoria — mismo repliegue defensivo de LUCY-LECTURAS-007:
 * el panel funciona igual, solo gasta más lecturas.
 */
async function leerLlamadasDelMes(adminId, desde, hasta) {
  try {
    const snap = await db.collection('llamadas_ia')
      .where('adminId', '==', adminId)
      .where('createdAt', '>=', admin.firestore.Timestamp.fromDate(desde))
      .where('createdAt', '<', admin.firestore.Timestamp.fromDate(hasta))
      .orderBy('createdAt', 'desc')   // LUCY-LECTURAS-008: mismo índice que la lista (adminId + createdAt DESC)
      .get();
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  } catch (e) {
    const sinIndice = e.code === 9 || /index/i.test(e.message || '');
    if (!sinIndice) throw e;
    console.warn('[LUCY-CONSUMO-001] Falta índice llamadas_ia adminId+createdAt DESC — se filtra en memoria. Crear el índice con el enlace que imprime Firestore.');
    const snap = await db.collection('llamadas_ia').where('adminId', '==', adminId).get();
    return snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(l => { const f = aFecha(l.createdAt); return f && f >= desde && f < hasta; });
  }
}

/** Nombres de los clientes, en bloques (getAll admite muchos ids por llamada). */
async function nombresClientes(clienteIds) {
  const mapa = new Map();
  const ids = [...new Set(clienteIds.filter(Boolean))];
  for (let i = 0; i < ids.length; i += 300) {
    const refs = ids.slice(i, i + 300).map(id => db.collection('clients').doc(id));
    const docs = await db.getAll(...refs);
    docs.forEach(doc => {
      if (doc.exists) {
        const c = doc.data();
        mapa.set(doc.id, c.nombre || c.name || c.razonSocial || '');
      }
    });
  }
  return mapa;
}

/**
 * Consumo del mes: resumen para el panel + detalle por cliente y por llamada.
 * @param {string} adminId
 * @param {string} mes 'YYYY-MM'
 * @param {object} opciones { conDetalle: bool }
 */
async function obtenerConsumoMes(adminId, mesEntrada, { conDetalle = true } = {}) {
  const mes = normalizarMes(mesEntrada);
  const { desde, hasta } = rangoMes(mes);
  const todas = await leerLlamadasDelMes(adminId, desde, hasta);

  const reales = todas.filter(l => !l.esPrueba);
  const fallidas = reales.filter(l => l.estado === 'fallida');
  const realizadas = reales.filter(l => l.estado !== 'fallida');

  const resumen = {
    llamadasRealizadas: realizadas.length,   // ← base del cobro
    contestaron: 0,
    noContestaron: 0,
    enCurso: 0,                              // lanzadas hace < 30 min, aún sin reporte
    sinReporte: 0,                           // LUCY-CONSUMO-002: incluidas en noContestaron
    clientesLlamados: 0,
    clientesQueContestaron: 0,
    minutos: 0,
    fallidasSinMarcar: fallidas.length,      // informativo, NO se cobra
    pruebas: todas.length - reales.length,   // informativo, NO se cobra
    resultados: { cerrada: 0, reagendada: 0, escalado_asesor: 0, no_interesado: 0, inactivo_cliente: 0, sin_respuesta: 0 },
  };

  const porCliente = new Map();
  let segundos = 0;

  const limiteReporte = Date.now() - MIN_SIN_REPORTE * 60 * 1000;
  for (const l of realizadas) {
    const contesto = CONTESTADAS.includes(l.resultado);
    // LUCY-CONSUMO-002: sin resultado y vieja → no contestó (sin reporte)
    if (!l.resultado) {
      const f = aFecha(l.createdAt);
      if (f && f.getTime() < limiteReporte) { l.resultado = 'sin_respuesta'; l._sinReporte = true; }
    }
    if (contesto) resumen.contestaron++;
    else if (l.resultado === 'sin_respuesta') { resumen.noContestaron++; if (l._sinReporte) resumen.sinReporte++; }
    else resumen.enCurso++;
    if (l.resultado && resumen.resultados[l.resultado] !== undefined) resumen.resultados[l.resultado]++;
    segundos += Number(l.duracionSegundos) || 0;

    // Clave del cliente: clienteId; si faltara, el teléfono (nunca se pierde una llamada).
    const clave = l.clienteId || `tel:${l.telefono || l.id}`;
    if (!porCliente.has(clave)) {
      porCliente.set(clave, { clienteId: l.clienteId || null, telefono: l.telefono || '', llamadas: [], contesto: false });
    }
    const c = porCliente.get(clave);
    const f = aFecha(l.createdAt);
    c.llamadas.push({
      id: l.id,
      fecha: f ? f.toISOString() : null,
      ...(f ? fechaCO(f) : { dia: '', hora: '' }),
      resultado: l.resultado || (l.estado === 'en_curso' ? 'en_curso' : ''),
      sinReporte: !!l._sinReporte,   // LUCY-CONSUMO-002
      contesto,
      duracionSegundos: Number(l.duracionSegundos) || 0,
      intento: l.intento || null,
      ronda: l.ronda || 0,
      mesVencimiento: l.mesVencimiento || '',
    });
    if (contesto) c.contesto = true;
  }

  resumen.minutos = Math.round((segundos / 60) * 10) / 10;
  resumen.clientesLlamados = porCliente.size;
  resumen.clientesQueContestaron = [...porCliente.values()].filter(c => c.contesto).length;
  resumen.pctContestaron = realizadas.length ? Math.round((resumen.contestaron / realizadas.length) * 1000) / 10 : 0;
  resumen.promedioLlamadasPorCliente = porCliente.size ? Math.round((realizadas.length / porCliente.size) * 10) / 10 : 0;

  const respuesta = { mes, mesEnCurso: mesActualCO(), esMesEnCurso: mes === mesActualCO(), resumen };
  if (!conDetalle) return respuesta;

  const nombres = await nombresClientes([...porCliente.values()].map(c => c.clienteId));
  respuesta.clientes = [...porCliente.values()]
    .map(c => {
      c.llamadas.sort((a, b) => (a.fecha || '').localeCompare(b.fecha || ''));
      const ultima = c.llamadas[c.llamadas.length - 1];
      return {
        clienteId: c.clienteId,
        nombre: (c.clienteId && nombres.get(c.clienteId)) || '(cliente sin ficha)',
        telefono: c.telefono,
        totalLlamadas: c.llamadas.length,
        dias: [...new Set(c.llamadas.map(x => x.dia))],
        contesto: c.contesto,
        ultimoResultado: ultima ? ultima.resultado : '',
        minutos: Math.round((c.llamadas.reduce((s, x) => s + x.duracionSegundos, 0) / 60) * 10) / 10,
        llamadas: c.llamadas,
      };
    })
    .sort((a, b) => b.totalLlamadas - a.totalLlamadas || a.nombre.localeCompare(b.nombre));

  return respuesta;
}

module.exports = { obtenerConsumoMes, normalizarMes, rangoMes, CONTESTADAS };
