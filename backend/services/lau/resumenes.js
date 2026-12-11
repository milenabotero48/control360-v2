// ============================================================
// Control360 — Lau · resúmenes por usuario y bienvenida
// Ubicación: backend/services/lau/resumenes.js
// ✅ LAU-001 (Fase 1)
// ------------------------------------------------------------
// Momentos del día:
//   manana   · 7:00 a. m.  — lo que hay que revisar hoy
//   mediodia · 12:00 m.    — solo avisos (llamadas bajo meta); si no
//                            hay nada que decir, no se guarda nada
//   cierre   · 5:45 p. m.  — cómo cerró el día
//
// Un resumen se guarda en lau_resumenes/{adminId}_{userId}_{fecha}_{momento}.
// La burbuja de Lau (Fase 2) solo LEE ese documento: no recalcula nada.
//
// La corrida de un suscriptor se protege con un candado en Firestore
// (lau_corridas/{adminId}_{fecha}_{momento}) creado con create(): si
// Railway reinicia o hay dos instancias, la segunda corrida se detiene.
// ============================================================
const { db } = require('../../config/firebase');
const alertasService = require('../alertasService');
const { CATALOGO, EXISTENTES, ROLES_LAU, obtenerConfig } = require('./config');
const { crearContexto, hoyCO } = require('./datos');
const { DETECTORES } = require('./detectores');

const MOMENTOS = ['manana', 'mediodia', 'cierre'];

// ─── Presentación ───────────────────────────────────────────────────────────
const SECCION = {
  VENTAS_DIA: 'Plata', VENTAS_CREDITO: 'Plata', SALDOS_CAJAS: 'Plata',
  CARTERA_VENCIDA: 'Cartera', CARTERA_REPRESADA: 'Cartera', COBRANZA_SIN_GESTION: 'Cartera',
  GASTOS_MES: 'Plata',
  ORDENES_SIN_FACTURAR: 'Operación', PROVISIONALES: 'Operación', PAGO_PENDIENTE: 'Operación',
  PRESTAMO_VIEJO: 'Operación', CLIENTE_FUGANDOSE: 'Clientes',
  EQUIPOS_SIN_RECIBIR: 'Equipo', TALLER_ATORADO: 'Equipo', DEFECTO_RESPONDIDO: 'Equipo',
  FOTOS_FALTANTES: 'Equipo', LLAMADAS_BAJO_META: 'Equipo', ORDENES_REPRESADAS: 'Tus pendientes',
  RUTA_DEL_DIA: 'Tu ruta', RUTA_SIN_GESTIONAR: 'Tu ruta',
  RECORDATORIOS_NOMINA: 'Recordatorios',
};
const ORDEN_SECCIONES = ['Tu ruta', 'Tus pendientes', 'Plata', 'Cartera', 'Operación', 'Equipo', 'Clientes', 'Recordatorios'];
const PESO_NIVEL = { rojo: 0, amarillo: 1, verde: 2, info: 3 };

const NIVEL_DE_PRIORIDAD = { critica: 'rojo', importante: 'amarillo', informativa: 'info' };
const MODULO_EXISTENTE = {
  TALLER_ATORADO: 'taller', DEFECTO_RESPONDIDO: 'taller', PAGO_PENDIENTE: 'ordenes',
  PRESTAMO_VIEJO: 'logistica', FOTOS_FALTANTES: 'logistica', CLIENTE_FUGANDOSE: 'vencimientos',
};

// ✅ LAU-001: si el usuario se llama como la empresa ("Extintores del Valle
// SAS"), saludar con "Extintores" suena raro: en ese caso no se usa nombre.
const PALABRAS_EMPRESA = /\b(s\.?\s?a\.?\s?s\.?|ltda|s\.?a\.?|sas|cia|extintores|empresa|seguridad|industrial|comercializadora|distribuidora)\b/i;
const primerNombre = (n) => {
  const t = String(n || '').trim();
  if (!t || PALABRAS_EMPRESA.test(t) || t.includes('@')) return '';
  return t.split(/\s+/)[0] || '';
};

function saludo(momento, usuario) {
  const nombre = primerNombre(usuario.nombre);
  if (momento === 'manana') return `Buenos días${nombre ? ', ' + nombre : ''}. Esto es lo que hay que revisar hoy:`;
  if (momento === 'mediodia') return `Aviso de mediodía${nombre ? ' para ' + nombre : ''}:`;
  return 'Así cerró hoy:';
}

// ─── Alertas del motor existente → items de Lau ─────────────────────────────
async function itemsExistentes(adminId, momento, esLunes) {
  const tipos = Object.entries(EXISTENTES)
    .filter(([, d]) => d.momento === momento && (!d.soloLunes || esLunes))
    .map(([t]) => t);
  if (!tipos.length) return [];

  let alertas = [];
  try {
    alertas = await alertasService.obtenerAlertas(adminId);
  } catch (e) {
    console.error('[LAU-001] alertas existentes no disponibles:', e.message);
    return [];
  }
  // Lo que alguien ya marcó como resuelto no se vuelve a decir.
  const resueltas = new Set();
  try {
    const snap = await db.collection('alertas_resueltas').where('adminId', '==', adminId).get();
    snap.docs.forEach(d => { const r = d.data(); resueltas.add(`${r.tipo}_${r.referenciaId}`); });
  } catch (e) { /* sin resueltas: se muestran todas */ }

  const items = [];
  for (const a of alertas) {
    if (!tipos.includes(a.tipo) || resueltas.has(`${a.tipo}_${a.referenciaId}`)) continue;
    const base = {
      tipo: a.tipo, nivel: NIVEL_DE_PRIORIDAD[a.prioridad] || 'info',
      modulo: MODULO_EXISTENTE[a.tipo] || 'dashboard', cantidad: a.cantidad || 1,
    };
    if (a.tipo === 'FOTOS_FALTANTES') {
      const n = a.datos?.cantidadOrdenes || 0;
      items.push({ ...base, usuarioRol: 'admin', texto: `${a.titulo}.` });
      if (a.datos?.mensajeroId) {
        items.push({ ...base, nivel: 'amarillo', usuarioId: a.datos.mensajeroId,
          texto: `Tienes ${n} entregas sin foto. Súbelas desde Mi ruta del día.` });
      }
      continue;
    }
    items.push({ ...base, texto: `${a.titulo}.` });
  }
  return items;
}

// ─── ¿El item le corresponde a este usuario? ────────────────────────────────
function rolesDe(tipo) {
  return CATALOGO[tipo]?.roles || EXISTENTES[tipo]?.roles || [];
}
function corresponde(item, usuario) {
  if (item.usuarioId) return item.usuarioId === usuario.id;
  if (item.usuarioRol) return item.usuarioRol === usuario.role;
  return rolesDe(item.tipo).includes(usuario.role);
}

function armarDocumento({ adminId, usuario, fecha, momento, items }) {
  const propios = items
    .filter(i => corresponde(i, usuario))
    .sort((a, b) => (PESO_NIVEL[a.nivel] ?? 9) - (PESO_NIVEL[b.nivel] ?? 9));

  const porSeccion = {};
  for (const i of propios) {
    const s = SECCION[i.tipo] || 'Otros';
    (porSeccion[s] = porSeccion[s] || []).push({
      tipo: i.tipo, nivel: i.nivel, texto: i.texto, modulo: i.modulo || null,
      cantidad: i.cantidad ?? null, valor: i.valor ?? null,
    });
  }
  const secciones = [...ORDEN_SECCIONES, 'Otros']
    .filter(s => porSeccion[s])
    .map(s => ({ titulo: s, items: porSeccion[s] }));

  const pendientes = propios.filter(i => i.nivel === 'rojo' || i.nivel === 'amarillo').length;
  const encabezado = saludo(momento, usuario);
  let texto;
  if (!propios.length) {
    texto = momento === 'cierre' ? 'Todo en orden hoy ✅' : `${encabezado}\nTodo en orden hoy ✅`;
  } else {
    const lineas = secciones.map(s => `${s.titulo}\n` + s.items.map(i => `• ${i.texto}`).join('\n'));
    texto = `${encabezado}\n${pendientes === 0 && momento !== 'cierre' ? 'Todo en orden ✅\n' : ''}\n${lineas.join('\n\n')}`;
  }

  return {
    adminId,
    userId: usuario.id,
    usuarioNombre: usuario.nombre,
    rol: usuario.role,
    fecha,
    momento,
    pendientes,
    sinPendientes: pendientes === 0,
    secciones,
    texto,
    tiposPendientes: propios.filter(i => i.nivel === 'rojo' || i.nivel === 'amarillo').map(i => i.tipo),
    generadoEn: new Date().toISOString(),
  };
}

// ============================================================
// generarResumenesTenant(adminId, momento, { fecha, forzar })
//   → { generado, motivo?, usuarios, guardados }
// ============================================================
async function generarResumenesTenant(adminId, momento, opciones = {}) {
  if (!MOMENTOS.includes(momento)) throw new Error(`Momento inválido: ${momento}`);
  const fecha = opciones.fecha || hoyCO();
  const candadoRef = db.collection('lau_corridas').doc(`${adminId}_${fecha}_${momento}`);

  if (!opciones.forzar) {
    try {
      await candadoRef.create({ adminId, fecha, momento, iniciadoEn: new Date().toISOString(), estado: 'en_curso' });
    } catch (e) {
      if (e?.code === 6 || /already exists/i.test(String(e?.message))) {
        return { generado: false, motivo: 'ya_generado', usuarios: 0, guardados: 0 };
      }
      throw e;
    }
  }

  const inicio = Date.now();
  const ctx = crearContexto(adminId, { fecha });
  const cfg = await obtenerConfig(adminId);

  // Detectores de este momento (activos, y los de lunes solo los lunes).
  const tipos = Object.entries(cfg)
    .filter(([, c]) => c.activa && c.momento === momento && (!c.soloLunes || ctx.esLunes))
    .map(([t]) => t);

  const tareas = tipos.map(t => DETECTORES[t](ctx, cfg[t], cfg).catch(e => {
    console.error(`[LAU-001] detector ${t} falló para ${adminId}:`, e.message);
    return [];
  }));
  // En el cierre, el gerente y cada vendedora ven el resultado de llamadas del día.
  if (momento === 'cierre' && cfg.LLAMADAS_BAJO_META?.activa) {
    tareas.push(DETECTORES.LLAMADAS_BAJO_META(ctx, cfg.LLAMADAS_BAJO_META, cfg, 'cierre').catch(() => []));
  }
  tareas.push(itemsExistentes(adminId, momento, ctx.esLunes));

  const items = (await Promise.all(tareas)).flat();
  const usuarios = ((await ctx.usuarios()) || []).filter(u => ROLES_LAU.includes(u.role));

  const lote = db.batch();
  let guardados = 0;
  for (const u of usuarios) {
    const doc = armarDocumento({ adminId, usuario: u, fecha, momento, items });
    // A mediodía solo se escribe si hay algo que avisar.
    if (momento === 'mediodia' && !doc.secciones.length) continue;
    lote.set(db.collection('lau_resumenes').doc(`${adminId}_${u.id}_${fecha}_${momento}`), doc);
    guardados++;
  }
  if (guardados) await lote.commit();

  await candadoRef.set({
    adminId, fecha, momento, estado: 'completo', usuarios: usuarios.length, guardados,
    detectores: tipos, items: items.length, duracionMs: Date.now() - inicio,
    terminadoEn: new Date().toISOString(), forzado: !!opciones.forzar,
  }, { merge: true });

  console.log(`[LAU-001] ${momento} ${fecha} · ${adminId}: ${guardados} resúmenes, ${items.length} items, ${Date.now() - inicio} ms`);
  return { generado: true, usuarios: usuarios.length, guardados, items: items.length };
}

// ============================================================
// Lectura para la burbuja
// ============================================================
const idResumen = (adminId, userId, fecha, momento) => `${adminId}_${userId}_${fecha}_${momento}`;

async function resumenesDelDia(adminId, userId, fecha = hoyCO()) {
  const refs = MOMENTOS.map(m => db.collection('lau_resumenes').doc(idResumen(adminId, userId, fecha, m)));
  const docs = await db.getAll(...refs);
  const out = {};
  docs.forEach((d, i) => { if (d.exists) out[MOMENTOS[i]] = d.data(); });
  return out;
}

const restarDias = (fecha, n) => {
  const d = new Date(`${fecha}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
};

// ============================================================
// bienvenida(adminId, usuario) → null | { dias, texto, ... }
// ------------------------------------------------------------
// Si el usuario no entró ayer (o más), arma un solo mensaje con
// los días que se perdió (máximo 7): primero lo que SIGUE
// pendiente (según el resumen de hoy) y después lo que se
// resolvió mientras no estaba. Registra el acceso de hoy.
// ============================================================
async function bienvenida(adminId, usuario) {
  const hoy = hoyCO();
  const ayer = restarDias(hoy, 1);
  const estadoRef = db.collection('lau_estado').doc(usuario.id);
  const estadoDoc = await estadoRef.get();
  const ultimo = estadoDoc.exists ? estadoDoc.data().ultimoDia : null;

  if (ultimo !== hoy) {
    await estadoRef.set({ adminId, ultimoDia: hoy, actualizadoEn: new Date().toISOString() }, { merge: true });
  }
  // Primer uso de Lau, o ya entró hoy, o entró ayer: no hay bienvenida.
  if (!ultimo || ultimo >= ayer) return null;

  // Días perdidos: desde el siguiente a su último acceso hasta ayer (máx. 7).
  const dias = [];
  for (let f = ayer; f > ultimo && dias.length < 7; f = restarDias(f, 1)) dias.unshift(f);

  const refs = [];
  dias.forEach(f => ['manana', 'cierre'].forEach(m => refs.push(db.collection('lau_resumenes').doc(idResumen(adminId, usuario.id, f, m)))));
  const docs = refs.length ? await db.getAll(...refs) : [];
  const pasados = docs.filter(d => d.exists).map(d => d.data());

  const hoyManana = (await resumenesDelDia(adminId, usuario.id, hoy)).manana || null;
  const siguen = new Set(hoyManana?.tiposPendientes || []);
  const antes = new Set(pasados.flatMap(r => r.tiposPendientes || []));
  const resueltos = [...antes].filter(t => !siguen.has(t)).length;

  let ventas = 0;
  pasados.filter(r => r.momento === 'cierre').forEach(r => {
    r.secciones.forEach(s => s.items.forEach(i => { if (i.tipo === 'VENTAS_DIA') ventas += Number(i.valor) || 0; }));
  });

  const nombre = primerNombre(usuario.nombre);
  const saludoTxt = dias.length === 1
    ? `👋 Hola${nombre ? ', ' + nombre : ''}, te extrañamos ayer.`
    : `👋 ¡Qué bueno verte de nuevo${nombre ? ', ' + nombre : ''}! Esto pasó en los últimos ${dias.length} días.`;
  const lineas = [saludoTxt];
  if (ventas > 0 && usuario.role === 'admin') {
    lineas.push(`• Ventas mientras no estabas: $${Math.round(ventas).toLocaleString('es-CO')}.`);
  }
  if (hoyManana?.pendientes) lineas.push(`• Sigue pendiente: ${hoyManana.pendientes} ${hoyManana.pendientes === 1 ? 'tema' : 'temas'} (los ves abajo, en el resumen de hoy).`);
  if (resueltos) lineas.push(`• Se resolvieron mientras no estabas: ${resueltos} ${resueltos === 1 ? 'alerta' : 'alertas'}.`);
  if (lineas.length === 1) lineas.push('• Todo quedó en orden ✅');

  return { dias, ventas, siguenPendientes: hoyManana?.pendientes || 0, resueltos, texto: lineas.join('\n') };
}

module.exports = { MOMENTOS, generarResumenesTenant, resumenesDelDia, bienvenida };
