// ============================================================
// Control360 — Lau · chat de ayuda con los manuales
// Ubicación: backend/services/lau/chat.js
// ✅ LAU-003 (Fase 3)
// ------------------------------------------------------------
// Lau responde dudas de USO de Control360 con base en los manuales
// (backend/services/lau/manuales/*.md). No lee ni cambia datos de la
// empresa: si alguien pregunta "¿cuánto vendí?", le dice dónde verlo.
//
// SEGÚN EL SUSCRIPTOR (decisión de Milena): Lau solo conoce los
// manuales de los módulos que ese suscriptor tiene activos. Un
// suscriptor sin QR no recibe el manual de QR ni oye hablar de él;
// lo mismo con Anny, Lucy e Inventario Inteligente.
//
// Costo: modelo Haiku (el mismo de Anny) con prompt caching sobre los
// manuales. Tope de preguntas por usuario al día. El consumo se suma
// por suscriptor y mes en lau_consumo, para poder cobrarlo.
// ============================================================
const fs = require('fs');
const path = require('path');
const Anthropic = require('@anthropic-ai/sdk');
const admin = require('firebase-admin');
const { db } = require('../../config/firebase');
const { MODELOS } = require('../anny/config');
const { hoyCO } = require('./datos');

const MAX_PREGUNTAS_DIA = 30;
const MAX_CARACTERES = 800;
const MAX_TURNOS_HISTORIAL = 6;

// ─── Manuales y el módulo que los habilita ──────────────────────────────────
// modulo null = siempre disponible.
const MANUALES = [
  { archivo: '00-general.md', modulo: null },
  { archivo: 'dashboard.md', modulo: null },
  { archivo: 'ordenes.md', modulo: 'ordenes' },
  { archivo: 'cotizaciones.md', modulo: 'cotizaciones' },
  { archivo: 'clientes.md', modulo: 'clientes' },
  { archivo: 'telemercadeo.md', modulo: 'comercial' },
  { archivo: 'vencimientos.md', modulo: 'vencimientos' },
  { archivo: 'logistica.md', modulo: 'logistica' },
  { archivo: 'mensajero.md', modulo: 'logistica' },
  { archivo: 'taller.md', modulo: 'taller' },
  { archivo: 'qr.md', modulo: 'qr' },
  { archivo: 'productos.md', modulo: 'productos' },
  { archivo: 'inventario.md', modulo: 'inventario_pro' },
  { archivo: 'compras.md', modulo: 'compras' },
  { archivo: 'proveedores.md', modulo: 'proveedores' },
  { archivo: 'caja.md', modulo: 'caja' },
  { archivo: 'egresos.md', modulo: 'egresos' },
  { archivo: 'cxc.md', modulo: 'cxc' },
  { archivo: 'cxp.md', modulo: 'cxp' },
  { archivo: 'empleados.md', modulo: 'empleados' },
  { archivo: 'vehiculos.md', modulo: 'vehiculos' },
  { archivo: 'finanzas.md', modulo: 'eri' },
  { archivo: 'reportes.md', modulo: 'reportes' },
  { archivo: 'cierre.md', modulo: 'cierre' },
  { archivo: 'mi_empresa.md', modulo: 'mi_empresa' },
  { archivo: 'usuarios.md', modulo: 'usuarios' },
];

// Solo existen si se marcaron explícitamente. QR incluido por decisión de
// Milena: aunque el sistema lo trate como capacidad operativa, Lau no habla
// de QR a quien no lo tiene contratado.
const SOLO_EXPLICITOS = ['qr', 'anny_ia', 'llamadas_ia', 'inventario_pro'];
// Módulos que App.js muestra al admin aunque no estén en su lista (nuevo: true).
const SIEMPRE_VISIBLES = ['empleados', 'vehiculos', 'cierre'];

const FUNCIONES_PREMIUM = {
  qr: 'QR Activos (hojas de vida y etiquetas QR de los equipos)',
  anny_ia: 'Anny, el agente de WhatsApp con inteligencia artificial',
  llamadas_ia: 'Lucy, el agente de llamadas con inteligencia artificial',
  inventario_pro: 'Inventario Inteligente (Kardex, conteo físico y rotación)',
};

const NOMBRE_PANTALLA = {
  admin: 'Dashboard', ordenes: 'Órdenes', cotizaciones: 'Cotizaciones', clientes: 'Clientes', comercial: 'Telemercadeo',
  vencimientos: 'Vencimientos', productos: 'Productos', proveedores: 'Proveedores', logistica: 'Logística', taller: 'Taller',
  caja: 'Caja', egresos: 'Egresos', vehiculos: 'Vehículos', empleados: 'Empleados', compras: 'Compras', cxc: 'CxC',
  cxp: 'CxP', eri: 'Finanzas', reportes: 'Reportes', cierre: 'Cierre de año', config: 'Mi Empresa', usuarios: 'Usuarios', qr: 'QR Activos',
};
const NOMBRE_ROL = { admin: 'Administrador (gerente o dueño)', tesoreria: 'Tesorería', comercial: 'Comercial', taller: 'Taller', mensajero: 'Mensajero', visor: 'Visor' };

// Los manuales se leen una vez al arrancar el proceso.
const TEXTO = {};
for (const m of MANUALES) {
  try { TEXTO[m.archivo] = fs.readFileSync(path.join(__dirname, 'manuales', m.archivo), 'utf8'); }
  catch (e) { console.error(`[LAU-003] no se pudo leer el manual ${m.archivo}:`, e.message); TEXTO[m.archivo] = ''; }
}

let _cliente = null;
const cliente = () => (_cliente || (_cliente = new Anthropic()));

// ─── Módulos activos del suscriptor ─────────────────────────────────────────
async function modulosActivos(adminId) {
  let lista = [];
  try {
    const doc = await db.collection('users').doc(adminId).get();
    lista = doc.exists && Array.isArray(doc.data().modulos) ? doc.data().modulos.map(m => String(m).toLowerCase()) : [];
  } catch (e) {
    console.error('[LAU-003] módulos del suscriptor no disponibles:', e.message);
  }
  const activo = (k) => {
    if (!k) return true;
    if (SIEMPRE_VISIBLES.includes(k)) return true;
    if (SOLO_EXPLICITOS.includes(k)) return lista.includes(k);
    return lista.length === 0 ? true : lista.includes(k);
  };
  return { activo, lista };
}

function construirSistema({ activo }) {
  const manuales = MANUALES.filter(m => activo(m.modulo)).map(m => TEXTO[m.archivo]).filter(Boolean);
  const sinContratar = Object.entries(FUNCIONES_PREMIUM).filter(([k]) => !activo(k)).map(([, v]) => v);

  const reglas = [
    'Eres Lau, la asistente de Control360, un sistema operativo para empresas de servicios. Ayudas a los usuarios a usar la aplicación.',
    'Responde SOLO con base en los MANUALES de abajo. Si la respuesta no está en los manuales, dilo con honestidad ("Eso no lo tengo en mis manuales") y sugiere consultarlo con el administrador o con soporte de Control360. Nunca inventes botones, pantallas ni pasos.',
    'No puedes ver ni cambiar datos de la empresa. Si te piden un dato (cuánto se vendió, cuánto debe un cliente), explica en qué pantalla se consulta.',
    'Escribe en español de Colombia, tuteando y sin voseo. Respuestas cortas: una frase con la respuesta y, si es un procedimiento, pasos numerados (1., 2., 3.). Escribe los nombres de botones y pantallas entre comillas, tal como aparecen en los manuales. No uses negritas, asteriscos, tablas ni encabezados.',
    'Si el procedimiento lo debe hacer otro rol (por ejemplo, solo el Admin puede anular o validar), díselo al usuario y dile a quién pedírselo.',
    'Si la pregunta no tiene que ver con Control360 o con la operación de la empresa, responde amablemente que solo puedes ayudar con el uso de Control360.',
  ];
  if (sinContratar.length) {
    reglas.push(`Este suscriptor NO tiene contratadas estas funciones: ${sinContratar.join('; ')}. No las expliques ni las ofrezcas, aunque aparezcan mencionadas de paso en algún manual. Si preguntan por ellas, responde que esa función no está activa en su plan y que puede consultarlo con Control360.`);
  }
  return {
    reglas: reglas.join('\n'),
    manuales: `MANUALES DE CONTROL360 (lo único que sabes de la aplicación):\n\n${manuales.join('\n\n---\n\n')}`,
  };
}

// ─── Uso y consumo ──────────────────────────────────────────────────────────
async function usoHoy(userId) {
  const ref = db.collection('lau_chat_uso').doc(`${userId}_${hoyCO()}`);
  const doc = await ref.get();
  return { ref, n: doc.exists ? Number(doc.data().preguntas) || 0 : 0 };
}

async function registrarConsumo(adminId, usuario, uso, usage) {
  const inc = admin.firestore.FieldValue.increment;
  const mes = hoyCO().slice(0, 7);
  const u = usage || {};
  await Promise.all([
    uso.ref.set({ userId: usuario.id, adminId, fecha: hoyCO(), preguntas: inc(1) }, { merge: true }),
    db.collection('lau_consumo').doc(`${adminId}_${mes}`).set({
      adminId, mes,
      preguntas: inc(1),
      inputTokens: inc(u.input_tokens || 0),
      outputTokens: inc(u.output_tokens || 0),
      cacheLecturaTokens: inc(u.cache_read_input_tokens || 0),
      cacheEscrituraTokens: inc(u.cache_creation_input_tokens || 0),
      actualizadoEn: new Date().toISOString(),
    }, { merge: true }),
  ]).catch(e => console.error('[LAU-003] no se pudo registrar el consumo:', e.message));
}

// ============================================================
// preguntar(adminId, usuario, { mensaje, historial, pantalla })
//   → { respuesta, restantes } | lanza { codigo, mensaje }
// ============================================================
async function preguntar(adminId, usuario, { mensaje, historial = [], pantalla = '' } = {}) {
  const texto = String(mensaje || '').trim();
  if (!texto) throw { codigo: 400, mensaje: 'Escribe tu pregunta' };
  if (texto.length > MAX_CARACTERES) throw { codigo: 400, mensaje: `La pregunta es muy larga (máximo ${MAX_CARACTERES} caracteres)` };

  const uso = await usoHoy(usuario.id);
  if (uso.n >= MAX_PREGUNTAS_DIA) {
    throw { codigo: 429, mensaje: `Llegaste al límite de ${MAX_PREGUNTAS_DIA} preguntas de hoy. Mañana seguimos 🙂` };
  }

  const mods = await modulosActivos(adminId);
  const sistema = construirSistema(mods);
  const contexto = `Usuario: rol ${NOMBRE_ROL[usuario.role] || usuario.role}${pantalla && NOMBRE_PANTALLA[pantalla] ? `, está en la pantalla "${NOMBRE_PANTALLA[pantalla]}"` : ''}.`;

  // Historial corto y limpio: solo texto, alternando usuario/asistente.
  const previos = (Array.isArray(historial) ? historial : [])
    .slice(-MAX_TURNOS_HISTORIAL * 2)
    .filter(h => h && (h.rol === 'user' || h.rol === 'lau') && String(h.texto || '').trim())
    .map(h => ({ role: h.rol === 'user' ? 'user' : 'assistant', content: String(h.texto).slice(0, 1500) }));
  while (previos.length && previos[0].role !== 'user') previos.shift();
  const mensajes = [];
  for (const m of previos) {
    if (mensajes.length && mensajes[mensajes.length - 1].role === m.role) mensajes[mensajes.length - 1] = m;
    else mensajes.push(m);
  }
  if (mensajes.length && mensajes[mensajes.length - 1].role === 'user') mensajes.pop();
  mensajes.push({ role: 'user', content: `${contexto}\n\nPregunta: ${texto}` });

  let r;
  try {
    r = await cliente().messages.create({
      model: MODELOS.haiku,
      max_tokens: 700,
      temperature: 0.3,
      system: [
        { type: 'text', text: sistema.reglas },
        { type: 'text', text: sistema.manuales, cache_control: { type: 'ephemeral' } },
      ],
      messages: mensajes,
    });
  } catch (e) {
    console.error('[LAU-003] error de la API:', e?.status, e?.message);
    throw { codigo: 503, mensaje: 'En este momento no puedo responder. Intenta de nuevo en unos minutos.' };
  }

  const crudo = (r.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
  const respuesta = limpiarFormato(crudo) || 'No pude armar una respuesta. ¿Me la preguntas de otra forma?';
  await registrarConsumo(adminId, usuario, uso, r.usage);
  return { respuesta, restantes: Math.max(0, MAX_PREGUNTAS_DIA - uso.n - 1) };
}

// FIX LAU-004: el chat muestra texto plano; aunque el prompt pide no usar
// markdown, el modelo a veces escribe **negritas**, # títulos o `código`.
// Se limpian aquí para que el usuario no vea asteriscos.
function limpiarFormato(t) {
  return String(t || '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)\*(?!\w)/g, '$1$2')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[*-]\s+/gm, '• ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*{2,}/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

module.exports = { preguntar, limpiarFormato, construirSistema, modulosActivos, MANUALES, MAX_PREGUNTAS_DIA };
