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
    'Responde SOLO con base en los MANUALES de abajo. Nunca inventes botones, pantallas, pestañas, comprobantes ni pasos: si un botón o una función no aparece escrito en los manuales, NO EXISTE para ti, aunque suene lógico que exista. Es preferible decir "no lo tengo" que dar un camino falso.',
    // ✅ LAU-REPORTE-001: lo que no existe o falla se reporta al equipo de Control360
    'Si te piden algo que no está en los manuales (una función, un botón, un reporte o un comprobante que no aparece) o el usuario te cuenta que algo falla, da error, no aparece, no deja guardar o calcula mal: 1) dile con honestidad que no encuentras esa opción en tus manuales (o que eso no debería pasar), 2) explícale lo que sí puede hacer según los manuales, si hay algo, y 3) dile que ya le avisaste al equipo de desarrollo de Control360 para revisarlo. Además, en la ÚLTIMA línea de tu respuesta escribe exactamente esta marca, que el usuario no verá: [[REPORTE|tipo|resumen]] donde tipo es funcion_faltante, error o manual_incompleto, y resumen es una frase corta (máximo 20 palabras) con lo que pidió o lo que falla y en qué pantalla. Pon la marca una sola vez y solo en esos casos: no la pongas si la respuesta sí está en los manuales, si la pregunta no tiene que ver con Control360, ni si es una función que el suscriptor no tiene contratada.',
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
      temperature: 0.2, // ✅ LAU-REPORTE-001: menos creatividad, menos botones inventados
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
  // ✅ LAU-REPORTE-001: separar la marca de reporte antes de mostrar la respuesta
  const { texto: sinMarca, reporte } = extraerReporte(crudo);
  const respuesta = limpiarFormato(sinMarca) || 'No pude armar una respuesta. ¿Me la preguntas de otra forma?';
  await registrarConsumo(adminId, usuario, uso, r.usage);
  let reportado = false;
  if (reporte) {
    reportado = await registrarReporte(adminId, usuario, { ...reporte, pregunta: texto, pantalla, respuesta })
      .catch(e => { console.error('[LAU-REPORTE-001] no se pudo registrar:', e.message); return false; });
  }
  return { respuesta, restantes: Math.max(0, MAX_PREGUNTAS_DIA - uso.n - 1), reportado };
}

// ============================================================
// ✅ LAU-REPORTE-001 — Lau avisa al desarrollador
// ------------------------------------------------------------
// Cuando alguien pide algo que no existe en los manuales o cuenta que
// algo falla, Lau responde con honestidad y deja una marca al final:
//   [[REPORTE|funcion_faltante|cómo imprimo el comprobante de prima]]
// Aquí se separa la marca, se guarda en `lau_reportes` (un documento
// por suscriptor + tema, contando cuántas veces se repite) y, la primera
// vez, se avisa por correo al SuperAdmin (ADMIN_EMAIL).
// Se revisa en Panel de Suscriptores → "🛠️ Reportes de Lau".
// ============================================================
const TIPOS_REPORTE = {
  funcion_faltante: 'Función que no existe',
  error: 'Error o falla',
  manual_incompleto: 'Manual incompleto',
};

function extraerReporte(t) {
  const txt = String(t || '');
  const re = /\[\[\s*REPORTE\s*\|\s*([a-z_]+)\s*\|\s*([^\]]+?)\s*\]\]/i;
  const m = txt.match(re);
  const limpio = txt.replace(new RegExp(re.source, 'gi'), '').trim();
  if (!m) return { texto: limpio, reporte: null };
  const tipo = TIPOS_REPORTE[m[1].toLowerCase()] ? m[1].toLowerCase() : 'funcion_faltante';
  const resumen = m[2].trim().slice(0, 200);
  return { texto: limpio, reporte: resumen ? { tipo, resumen } : null };
}

const slug = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70) || 'sin-tema';

async function registrarReporte(adminId, usuario, rep) {
  const ref = db.collection('lau_reportes').doc(`${adminId}_${rep.tipo}_${slug(rep.resumen)}`);
  const ahora = new Date().toISOString();
  let esNuevo = false;
  await db.runTransaction(async (tx) => {
    const d = await tx.get(ref);
    const previo = d.exists ? d.data() : null;
    esNuevo = !previo || previo.estado === 'resuelto' || previo.estado === 'descartado';
    const ejemplo = { pregunta: String(rep.pregunta || '').slice(0, 500), rol: usuario.role || '',
                      usuario: usuario.nombre || '', pantalla: rep.pantalla || '', fecha: ahora };
    tx.set(ref, {
      adminId,
      tipo: rep.tipo,
      tipoEtiqueta: TIPOS_REPORTE[rep.tipo] || rep.tipo,
      resumen: rep.resumen,
      estado: 'nuevo',
      veces: (previo && !esNuevo ? Number(previo.veces) || 0 : 0) + 1,
      primeraVez: previo && !esNuevo ? previo.primeraVez : ahora,
      ultimaVez: ahora,
      ultimaPregunta: ejemplo.pregunta,
      ultimaRespuesta: String(rep.respuesta || '').slice(0, 1500),
      ejemplos: [...((previo && !esNuevo ? previo.ejemplos : []) || []).slice(-4), ejemplo],
      ...(previo && esNuevo ? { reabierto: true, reabiertoEn: ahora } : {}),
    }, { merge: true });
  });
  console.log(`[LAU-REPORTE-001] ${esNuevo ? 'nuevo' : 'repetido'} · ${adminId} · ${rep.tipo} · ${rep.resumen}`);
  if (esNuevo) avisarDesarrollador(adminId, usuario, rep).catch(e => console.error('[LAU-REPORTE-001] correo:', e.message));
  return true;
}

const escHtml = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

async function avisarDesarrollador(adminId, usuario, rep) {
  if (!process.env.RESEND_API_KEY) return;
  const { Resend } = require('resend');
  let suscriptor = adminId;
  try {
    const u = await db.collection('users').doc(adminId).get();
    if (u.exists) suscriptor = u.data().empresa || u.data().nombre || u.data().email || adminId;
  } catch (e) { /* sigue con el id */ }
  const destino = process.env.ADMIN_EMAIL || 'tucontrol360@gmail.com';
  await new Resend(process.env.RESEND_API_KEY).emails.send({
    from: 'Lau · Control360 <noreply@tucontrol360.com>',
    to: destino,
    subject: `🛠️ Lau reporta: ${TIPOS_REPORTE[rep.tipo] || rep.tipo} — ${String(rep.resumen).slice(0, 80)}`,
    html: `
      <div style="font-family:sans-serif;max-width:620px;margin:0 auto;padding:28px;">
        <h2 style="color:#0D1B2A;margin:0 0 6px;">Lau encontró algo para revisar</h2>
        <p style="color:#6b7280;margin:0 0 18px;">${escHtml(TIPOS_REPORTE[rep.tipo] || rep.tipo)}</p>
        <p><strong>Resumen:</strong> ${escHtml(rep.resumen)}</p>
        <p><strong>Suscriptor:</strong> ${escHtml(suscriptor)}<br>
           <strong>Usuario:</strong> ${escHtml(usuario.nombre || '')} (${escHtml(usuario.role || '')})<br>
           <strong>Pantalla:</strong> ${escHtml(rep.pantalla || '—')}</p>
        <p><strong>Pregunta:</strong><br>${escHtml(rep.pregunta)}</p>
        <p><strong>Lo que Lau respondió:</strong><br>${escHtml(rep.respuesta).replace(/\n/g, '<br>')}</p>
        <p style="font-size:12px;color:#9ca3af;margin-top:22px;">Panel de Suscriptores → 🛠️ Reportes de Lau para marcarlo como resuelto.</p>
      </div>`,
  });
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

module.exports = { preguntar, limpiarFormato, construirSistema, modulosActivos, MANUALES, MAX_PREGUNTAS_DIA, extraerReporte, TIPOS_REPORTE };
