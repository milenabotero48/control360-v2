// ============================================================
// Control360 — Lau · detectores de alertas por rol
// Ubicación: backend/services/lau/detectores.js
// ✅ LAU-001 (Fase 1)
// ------------------------------------------------------------
// Cada detector recibe (ctx, cfg) y devuelve una lista de ITEMS:
//   { tipo, nivel, texto, cantidad?, valor?, modulo, usuarioId? }
//
//   nivel     · rojo | amarillo | verde | info
//   modulo    · a dónde lleva el item en la app (clave del menú)
//   usuarioId · si viene, el item es SOLO para ese usuario
//               (la ruta de un mensajero, las órdenes de una
//               comercial). Sin usuarioId, aplica a todos los
//               usuarios de los roles de la alerta.
//
// Reglas: los detectores NO escriben nada y NO llaman a la IA.
// Si una fuente no se pudo leer (null), el detector devuelve [].
// ============================================================
const { eventosDelDia: calcularEventos } = require('../calendarioColombia');
const { esVentaCausada, aFecha, dentro, rangoDia } = require('./datos');
const PL = require('../pasivoLaboral');

const DIA_MS = 86400000;
const HORA_MS = 3600000;

// ─── Formato de pesos para mensajes: $3,2 M · $850.000 ──────────────────────
function pesos(v) {
  const n = Math.round(Number(v) || 0);
  if (Math.abs(n) >= 1000000) {
    const m = (n / 1000000).toFixed(1).replace('.', ',').replace(',0', '');
    return `$${m} M`;
  }
  return `$${n.toLocaleString('es-CO')}`;
}
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0);
const plural = (n, uno, varios) => `${n} ${n === 1 ? uno : varios}`;
const valorVenta = (o) => Number(o.subtotal) || Number(o.total) || 0;
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const fechaLarga = (f) => `${Number(f.slice(8, 10))} de ${MESES[Number(f.slice(5, 7)) - 1]}`;

// Fecha en que la orden entró al estado actual (o la mejor aproximación).
function entradaAEstado(o) {
  const hist = Array.isArray(o.historialEstados) ? o.historialEstados : [];
  for (let i = hist.length - 1; i >= 0; i--) {
    if (hist[i]?.estado === o.estado) return aFecha(hist[i].fecha);
  }
  if (o.estado === 'en_taller' && o.fechaEnTaller) return aFecha(o.fechaEnTaller);
  return aFecha(o.updatedAt) || aFecha(o.createdAt);
}

// ════════════════════════════════════════════════════════════════════════════
// GERENTE
// ════════════════════════════════════════════════════════════════════════════

async function VENTAS_DIA(ctx) {
  const [mes, anterior] = await Promise.all([ctx.ordenesMes(), ctx.ordenesMesAnioAnterior()]);
  if (!mes) return [];
  const hoy = rangoDia(ctx.fecha);
  const ventasMes = mes.filter(esVentaCausada);
  const ventasHoy = ventasMes.filter(o => dentro(o.createdAt, hoy.inicioISO, hoy.finISO));
  const totalHoy = ventasHoy.reduce((s, o) => s + valorVenta(o), 0);
  const totalMes = ventasMes.reduce((s, o) => s + valorVenta(o), 0);

  let comparacion = '';
  if (anterior && anterior.length) {
    const totalAnt = anterior.filter(esVentaCausada).reduce((s, o) => s + valorVenta(o), 0);
    if (totalAnt > 0) {
      const dif = Math.round(((totalMes - totalAnt) / totalAnt) * 100);
      comparacion = ` (${dif >= 0 ? dif + ' % más' : Math.abs(dif) + ' % menos'} que a esta fecha del año pasado)`;
    }
  }
  return [{
    tipo: 'VENTAS_DIA', nivel: 'info', modulo: 'dashboard',
    texto: `Ventas: ${pesos(totalHoy)} hoy en ${plural(ventasHoy.length, 'orden', 'órdenes')} · ${pesos(totalMes)} en el mes${comparacion}.`,
    valor: totalHoy, datos: { totalHoy, totalMes, ordenesHoy: ventasHoy.length },
  }];
}

async function VENTAS_CREDITO(ctx, cfg) {
  const mes = await ctx.ordenesMes();
  if (!mes) return [];
  const ventas = mes.filter(esVentaCausada);
  const total = ventas.reduce((s, o) => s + (Number(o.total) || 0), 0);
  if (total <= 0) return [];
  // Crédito = lo que se vendió a crédito y sigue sin pagarse. Una orden en
  // curso que aún no se cobra (en ruta, en taller) NO es crédito: todavía no
  // terminó su recorrido. Mismo criterio de forma de pago que logistics.js.
  const esCredito = (o) => o.estado === 'cxc' || /crédito|credito|cxc|fiado/i.test(String(o.formaPago || ''));
  const credito = ventas.filter(esCredito)
    .reduce((s, o) => s + Math.max(0, (Number(o.total) || 0) - (Number(o.montoPagado) || 0)), 0);
  const p = pct(credito, total);
  const alto = p >= cfg.umbral;
  return [{
    tipo: 'VENTAS_CREDITO', nivel: alto ? 'amarillo' : 'verde', modulo: 'cxc',
    texto: alto
      ? `A crédito: el ${p} % de lo vendido en el mes (${pesos(credito)}) sigue por cobrar. Está por encima de tu límite del ${cfg.umbral} %.`
      : `A crédito: el ${p} % de lo vendido en el mes (${pesos(credito)}).`,
    valor: credito, datos: { porcentaje: p, credito, total },
  }];
}

async function SALDOS_CAJAS(ctx) {
  const cajas = await ctx.cajas();
  if (!cajas || !cajas.length) return [];
  const orden = [...cajas].sort((a, b) => (Number(b.saldo) || 0) - (Number(a.saldo) || 0));
  const total = orden.reduce((s, c) => s + (Number(c.saldo) || 0), 0);
  const detalle = orden.slice(0, 5).map(c => `${c.nombre} ${pesos(c.saldo)}`).join(' · ');
  const negativas = orden.filter(c => (Number(c.saldo) || 0) < 0);
  return [{
    tipo: 'SALDOS_CAJAS', nivel: negativas.length ? 'amarillo' : 'info', modulo: 'caja',
    texto: `Cajas: ${pesos(total)} en total · ${detalle}${orden.length > 5 ? ` y ${orden.length - 5} más` : ''}.`
      + (negativas.length ? ` ${plural(negativas.length, 'caja quedó', 'cajas quedaron')} en negativo: revísala.` : ''),
    valor: total, datos: { total, cajas: orden.map(c => ({ nombre: c.nombre, saldo: Number(c.saldo) || 0 })) },
  }];
}

// Clientes con mora exigible ≥ umbral (sin contar facturas aún no emitidas).
function clientesVencidos(cartera, dias) {
  if (!cartera?.clientes) return [];
  return cartera.clientes
    .map(c => {
      const exigibles = c.ordenes.filter(o => !o.facturaPendiente);
      const saldo = exigibles.reduce((s, o) => s + (o.saldoPendiente || 0), 0);
      return { ...c, saldoExigible: saldo };
    })
    .filter(c => c.diasVencido >= dias && c.saldoExigible > 0);
}

async function CARTERA_VENCIDA(ctx, cfg) {
  const cartera = await ctx.cartera();
  const vencidos = clientesVencidos(cartera, cfg.umbral);
  if (!vencidos.length) return [];
  const total = vencidos.reduce((s, c) => s + c.saldoExigible, 0);
  return [{
    tipo: 'CARTERA_VENCIDA', nivel: 'amarillo', modulo: 'cxc', cantidad: vencidos.length, valor: total,
    texto: `${plural(vencidos.length, 'cliente', 'clientes')} con más de ${cfg.umbral} días de mora, por ${pesos(total)}.`,
  }];
}

async function CARTERA_REPRESADA(ctx, cfg, todo) {
  const cartera = await ctx.cartera();
  const vencidos = clientesVencidos(cartera, todo.CARTERA_VENCIDA?.umbral ?? 15);
  const total = vencidos.reduce((s, c) => s + c.saldoExigible, 0);
  if (total < cfg.umbral) return [];
  const top = [...vencidos].sort((a, b) => b.saldoExigible - a.saldoExigible).slice(0, 5);
  const sumaTop = top.reduce((s, c) => s + c.saldoExigible, 0);
  return [{
    tipo: 'CARTERA_REPRESADA', nivel: 'rojo', modulo: 'cxc', valor: total,
    texto: `Cartera represada: ${pesos(total)}, por encima de tu límite de ${pesos(cfg.umbral)}. Los ${top.length} que más deben suman ${pesos(sumaTop)}: `
      + top.map(c => `${c.clienteNombre} ${pesos(c.saldoExigible)}`).join(', ') + '.',
    datos: { top: top.map(c => ({ clienteId: c.clienteId, nombre: c.clienteNombre, saldo: c.saldoExigible, dias: c.diasVencido })) },
  }];
}

async function COBRANZA_SIN_GESTION(ctx, cfg, todo) {
  const [cartera, gestiones] = await Promise.all([ctx.cartera(), ctx.gestionesCobranza()]);
  if (!cartera) return [];
  const limite = Date.now() - cfg.umbral * DIA_MS;
  const vencidos = clientesVencidos(cartera, todo.CARTERA_VENCIDA?.umbral ?? 15);
  const olvidados = vencidos.filter(c => {
    const manual = gestiones?.[c.clienteId];
    const anny = aFecha(c.ultimaCobranzaAnny);
    const ultima = [manual, anny].filter(Boolean).sort((a, b) => b - a)[0];
    return !ultima || ultima.getTime() < limite;
  }).sort((a, b) => b.saldoExigible - a.saldoExigible);
  if (!olvidados.length) return [];
  const total = olvidados.reduce((s, c) => s + c.saldoExigible, 0);
  const nombres = olvidados.slice(0, 5).map(c => `${c.clienteNombre} (${pesos(c.saldoExigible)}, ${c.diasVencido} días)`).join(', ');
  return [{
    tipo: 'COBRANZA_SIN_GESTION', nivel: 'amarillo', modulo: 'cxc', cantidad: olvidados.length, valor: total,
    texto: olvidados.length === vencidos.length
      ? `Cobranza: ninguno ${vencidos.length === 1 ? 'ha' : 'de ellos ha'} recibido llamada ni mensaje en ${cfg.umbral} días. Empieza por: ${nombres}.`
      : `Cobranza: ${plural(olvidados.length, 'cliente en mora no ha', 'clientes en mora no han')} recibido llamada ni mensaje en ${cfg.umbral} días (${pesos(total)}). Empieza por: ${nombres}.`,
  }];
}

async function GASTOS_MES(ctx, cfg) {
  const egresos = await ctx.egresos();
  if (!egresos) return [];
  const dia = ctx.fecha.slice(8, 10);
  const mesAct = ctx.fecha.slice(0, 7);
  const fAnt = new Date(Date.UTC(ctx.anio, ctx.mes - 2, 1));
  const mesAnt = `${fAnt.getUTCFullYear()}-${String(fAnt.getUTCMonth() + 1).padStart(2, '0')}`;
  const actual = {}; const anterior = {};
  let totAct = 0; let totAnt = 0;
  for (const e of egresos) {
    if (e.tipo === 'provisional' || e.estado === 'ANTICIPO') continue;
    const f = String(e.fechaCausacion || e.fecha || '').slice(0, 10);
    if (!f) continue;
    const v = Number(e.totalPagar || e.monto) || 0;
    const cat = e.categoria || 'Otros';
    if (f.slice(0, 7) === mesAct && f.slice(8, 10) <= dia) { actual[cat] = (actual[cat] || 0) + v; totAct += v; }
    if (f.slice(0, 7) === mesAnt && f.slice(8, 10) <= dia) { anterior[cat] = (anterior[cat] || 0) + v; totAnt += v; }
  }
  if (totAnt <= 0) return [];
  const aumento = Math.round(((totAct - totAnt) / totAnt) * 100);
  if (aumento < cfg.umbral) return [];
  const mayor = Object.keys(actual)
    .map(c => ({ c, dif: actual[c] - (anterior[c] || 0) }))
    .sort((a, b) => b.dif - a.dif)[0];
  return [{
    tipo: 'GASTOS_MES', nivel: 'amarillo', modulo: 'egresos', valor: totAct,
    texto: `Gastos: van ${aumento} % arriba del mes pasado a la misma fecha (${pesos(totAct)} contra ${pesos(totAnt)}).`
      + (mayor && mayor.dif > 0 ? ` El mayor aumento es ${mayor.c} (+${pesos(mayor.dif)}).` : ''),
  }];
}

async function ORDENES_SIN_FACTURAR(ctx, cfg) {
  const lista = await ctx.ordenesPorFacturar();
  if (!lista) return [];
  const limite = Date.now() - cfg.umbral * DIA_MS;
  const viejas = lista.filter(o => { const f = aFecha(o.createdAt); return f && f.getTime() < limite; });
  if (!viejas.length) return [];
  const total = viejas.reduce((s, o) => s + (Number(o.total) || 0), 0);
  // ✅ LAU-001: "Por facturar" (estado 'facturado') es lo que muestra la tarjeta
  // de Órdenes. Las demás ya avanzaron SIN número de factura: nadie las ve y
  // son el hallazgo grave para el cierre.
  const enPorFacturar = viejas.filter(o => o.estado === 'facturado').length;
  const avanzaron = viejas.length - enPorFacturar;
  const detalle = avanzaron > 0
    ? `: ${enPorFacturar} en Por facturar y ${avanzaron} que ya ${avanzaron === 1 ? 'avanzó' : 'avanzaron'} de estado sin factura`
    : '';
  return [{
    tipo: 'ORDENES_SIN_FACTURAR', nivel: avanzaron > 0 ? 'rojo' : 'amarillo', modulo: 'ordenes', cantidad: viejas.length, valor: total,
    texto: `${plural(viejas.length, 'orden lleva', 'órdenes llevan')} más de ${cfg.umbral} días sin número de factura DIAN (${pesos(total)})${detalle}.`,
    datos: { enPorFacturar, avanzaron, ordenes: viejas.slice(0, 30).map(o => ({ id: o.id, numeroOrden: o.numeroOrden, estado: o.estado, total: o.total })) },
  }];
}

async function RECORDATORIOS_NOMINA(ctx) {
  const eventos = calcularEventos(ctx.fecha).filter(e => e.tipo === 'obligacion');
  if (!eventos.length) return [];
  let provisiones = null;
  if (eventos.some(e => e.requiere === 'empleados')) provisiones = await ctx.provisiones();
  const tieneNomina = Array.isArray(provisiones) && provisiones.length > 0;
  let pasivo = null;
  if (tieneNomina) {
    try { pasivo = PL.consolidarPasivo(provisiones).porConcepto; } catch (e) { pasivo = null; }
  }
  const items = [];
  for (const ev of eventos) {
    if (ev.requiere === 'empleados' && !tieneNomina) continue;
    const cuando = ev.diasRestantes === 0 ? `hoy, ${fechaLarga(ev.fechaLimite)}` : ev.diasRestantes === 1 ? `mañana, ${fechaLarga(ev.fechaLimite)}` : `${fechaLarga(ev.fechaLimite)} (faltan ${ev.diasRestantes} días)`;
    let extra = '';
    if (pasivo && /^prima/.test(ev.id) && pasivo.prima > 0) extra = ` Pasivo de prima: ${pesos(pasivo.prima)}.`;
    if (pasivo && ev.id === 'cesantias_fondo' && pasivo.cesantias > 0) extra = ` Pasivo de cesantías: ${pesos(pasivo.cesantias)}.`;
    if (pasivo && ev.id === 'intereses_cesantias' && pasivo.interesesCesantias > 0) extra = ` Pasivo de intereses: ${pesos(pasivo.interesesCesantias)}.`;
    items.push({
      tipo: 'RECORDATORIOS_NOMINA', nivel: ev.diasRestantes <= 3 ? 'rojo' : 'amarillo', modulo: 'empleados',
      texto: `${ev.titulo}: ${cuando}.${extra}`,
      datos: { evento: ev.id, fechaLimite: ev.fechaLimite },
    });
  }
  return items;
}

// Mediodía: a cada vendedora bajo meta, su propio aviso; al gerente, uno
// solo con todas. En el cierre (modo 'cierre'), el resultado del día.
async function LLAMADAS_BAJO_META(ctx, cfg, _todo, modo = 'mediodia') {
  const [usuarios, llamadas] = await Promise.all([ctx.usuarios(), ctx.llamadasHoy()]);
  if (!usuarios || !llamadas) return [];
  const vendedoras = usuarios.filter(u => u.role === 'comercial' && u.metaLlamadasDiarias > 0);
  if (!vendedoras.length) return [];
  const items = [];
  const estado = vendedoras.map(v => {
    const hechas = llamadas[v.id] || 0;
    return { ...v, hechas, p: pct(hechas, v.metaLlamadasDiarias) };
  });

  if (modo === 'cierre') {
    const texto = estado.map(v => `${v.nombre} ${v.hechas} de ${v.metaLlamadasDiarias} (${v.p} %)`).join(' · ');
    const cumplieron = estado.filter(v => v.p >= 100).length;
    items.push({
      tipo: 'LLAMADAS_BAJO_META', nivel: cumplieron === estado.length ? 'verde' : 'info', modulo: 'comercial',
      usuarioRol: 'admin', texto: `Llamadas del día: ${texto}.`,
    });
    for (const v of estado) {
      items.push({
        tipo: 'LLAMADAS_BAJO_META', nivel: v.p >= 100 ? 'verde' : 'info', modulo: 'comercial', usuarioId: v.id,
        texto: v.p >= 100
          ? `Cumpliste tu meta: ${v.hechas} llamadas de ${v.metaLlamadasDiarias}. ¡Bien hecho!`
          : `Hoy hiciste ${plural(v.hechas, 'llamada', 'llamadas')} de ${v.metaLlamadasDiarias} (${v.p} %).`,
      });
    }
    return items;
  }

  const bajo = estado.filter(v => v.p < cfg.umbral);
  if (!bajo.length) return [];
  items.push({
    tipo: 'LLAMADAS_BAJO_META', nivel: 'amarillo', modulo: 'comercial', usuarioRol: 'admin', cantidad: bajo.length,
    texto: `Telemercadeo al mediodía: ${bajo.map(v => `${v.nombre} lleva ${v.hechas} de ${v.metaLlamadasDiarias} llamadas (${v.p} %)`).join(' · ')}.`,
  });
  for (const v of bajo) {
    items.push({
      tipo: 'LLAMADAS_BAJO_META', nivel: 'amarillo', modulo: 'comercial', usuarioId: v.id,
      texto: `Llevas ${plural(v.hechas, 'llamada', 'llamadas')} de ${v.metaLlamadasDiarias}. Te faltan ${v.metaLlamadasDiarias - v.hechas} para la meta de hoy.`,
    });
  }
  return items;
}

// ════════════════════════════════════════════════════════════════════════════
// TALLER
// ════════════════════════════════════════════════════════════════════════════

// ✅ LAU-001: mismos filtros de la pantalla de Taller (routes/workshop.js,
// GET /ordenes). Si cambian allá, cambiar aquí: Lau debe ver lo mismo que Pedro.
const CATEGORIAS_TALLER = ['recarga', 'mantenimiento', 'prueba hidrostatica', 'prueba hidrostática',
  'hidrostatica', 'hidrostática', 'extintor', 'extintores'];
const esItemTaller = (item = {}) => CATEGORIAS_TALLER.some(c => String(item.categoria || '').toLowerCase().includes(c));
const visibleEnTaller = (o) => o.tallerCompletado !== true
  && (o.items || []).some(i => esItemTaller(i) && !i.esCambio);

async function EQUIPOS_SIN_RECIBIR(ctx, cfg) {
  const abiertas = await ctx.ordenesAbiertas();
  if (!abiertas) return [];
  const items = [];
  // Órdenes en estado "En Taller" que la pantalla de Taller NO muestra (ya
  // marcadas como terminadas o sin equipos de taller). Nadie las ve y quedan
  // atascadas para siempre: solo el gerente puede avanzarlas o anularlas.
  const invisibles = abiertas.filter(o => o.estado === 'en_taller' && o.tipoOrden !== 'produccion' && !visibleEnTaller(o));
  if (invisibles.length) {
    items.push({
      tipo: 'EQUIPOS_SIN_RECIBIR', nivel: 'rojo', modulo: 'ordenes', usuarioRol: 'admin', cantidad: invisibles.length,
      texto: `${plural(invisibles.length, 'orden figura', 'órdenes figuran')} "En Taller" pero no ${invisibles.length === 1 ? 'aparece' : 'aparecen'} en la pantalla del taller, así que nadie ${invisibles.length === 1 ? 'la' : 'las'} va a avanzar: `
        + invisibles.slice(0, 5).map(o => `${o.numeroOrden || o.id} (${o.clienteNombre || ''})`).join(', ')
        + '. Ábrelas en Órdenes y avánzalas o anúlalas.',
      datos: { ordenes: invisibles.slice(0, 20).map(o => ({ id: o.id, numeroOrden: o.numeroOrden, clienteNombre: o.clienteNombre })) },
    });
  }
  // ✅ LAU-001: misma señal que la pantalla de Taller — el botón "Recibir
  // equipos" aparece mientras la orden NO tiene `tallerRecepcion`.
  const enTaller = abiertas.filter(o => o.estado === 'en_taller' && o.tipoOrden !== 'produccion' && visibleEnTaller(o));
  if (!enTaller.length) return items;
  const limite = Date.now() - cfg.umbral * HORA_MS;
  const pendientes = enTaller
    .filter(o => !o.tallerRecepcion)
    .map(o => ({ ...o, desde: entradaAEstado(o) }))
    .filter(o => o.desde && o.desde.getTime() < limite)
    .sort((a, b) => a.desde - b.desde);
  if (!pendientes.length) return items;
  const masVieja = pendientes[0];
  const horas = Math.floor((Date.now() - masVieja.desde.getTime()) / HORA_MS);
  const hace = horas >= 48 ? `${Math.floor(horas / 24)} días` : `${horas} horas`;
  return [...items, {
    tipo: 'EQUIPOS_SIN_RECIBIR', nivel: 'rojo', modulo: 'taller', cantidad: pendientes.length,
    texto: `${plural(pendientes.length, 'orden llegó', 'órdenes llegaron')} al taller sin que se diera "Recibir equipos". `
      + `La más antigua es la ${masVieja.numeroOrden || ''} (${masVieja.clienteNombre || ''}), hace ${hace}.`,
    datos: { ordenes: pendientes.slice(0, 10).map(o => ({ id: o.id, numeroOrden: o.numeroOrden, clienteNombre: o.clienteNombre })) },
  }];
}

// ════════════════════════════════════════════════════════════════════════════
// COMERCIAL
// ════════════════════════════════════════════════════════════════════════════

async function ORDENES_REPRESADAS(ctx, cfg) {
  const [abiertas, usuarios] = await Promise.all([ctx.ordenesAbiertas(), ctx.usuarios()]);
  if (!abiertas || !usuarios) return [];
  const limite = Date.now() - cfg.umbral * DIA_MS;
  const items = [];
  for (const u of usuarios.filter(x => x.role === 'comercial')) {
    const suyas = abiertas.filter(o => {
      if (o.creadoPor !== u.id) return false;
      if (o.estado === 'programada' && String(o.fechaProgramada || '').slice(0, 10) > ctx.fecha) return false;
      const f = entradaAEstado(o);
      return f && f.getTime() < limite;
    });
    if (!suyas.length) continue;
    const vieja = suyas.map(o => entradaAEstado(o)).sort((a, b) => a - b)[0];
    const dias = Math.floor((Date.now() - vieja.getTime()) / DIA_MS);
    items.push({
      tipo: 'ORDENES_REPRESADAS', nivel: 'amarillo', modulo: 'ordenes', usuarioId: u.id, cantidad: suyas.length,
      texto: `Tienes ${plural(suyas.length, 'orden de servicio represada', 'órdenes de servicio represadas')}. La más antigua lleva ${dias} días sin avanzar.`,
    });
  }
  return items;
}

// ════════════════════════════════════════════════════════════════════════════
// MENSAJERO
// ════════════════════════════════════════════════════════════════════════════
const ESTADOS_RUTA = ['programada', 'en_ruta_recogida', 'despacho', 'en_ruta_entrega', 'entrega_cobranza'];

async function rutaPorMensajero(ctx) {
  const abiertas = await ctx.ordenesAbiertas();
  if (!abiertas) return null;
  const porM = {};
  for (const o of abiertas) {
    if (!o.mensajeroId || !ESTADOS_RUTA.includes(o.estado)) continue;
    const prog = String(o.fechaProgramada || '').slice(0, 10);
    if (prog && prog > ctx.fecha) continue; // programada para otro día
    (porM[o.mensajeroId] = porM[o.mensajeroId] || []).push(o);
  }
  return porM;
}

async function RUTA_DEL_DIA(ctx) {
  const porM = await rutaPorMensajero(ctx);
  if (!porM) return [];
  return Object.entries(porM).map(([id, ords]) => ({
    tipo: 'RUTA_DEL_DIA', nivel: 'info', modulo: 'logistica', usuarioId: id, cantidad: ords.length,
    texto: `Hoy tienes ${plural(ords.length, 'orden', 'órdenes')} en tu ruta. Recuerda tomar la foto en cada entrega.`,
  }));
}

async function RUTA_SIN_GESTIONAR(ctx, cfg) {
  const porM = await rutaPorMensajero(ctx);
  if (!porM) return [];
  return Object.entries(porM)
    .filter(([, ords]) => ords.length >= cfg.umbral)
    .map(([id, ords]) => ({
      tipo: 'RUTA_SIN_GESTIONAR', nivel: 'amarillo', modulo: 'logistica', usuarioId: id, cantidad: ords.length,
      texto: ords.length === 1
        ? 'Te queda 1 orden de la ruta sin gestionar. Si ya la hiciste, márcala en Gestionar antes de cuadrar.'
        : `Te quedan ${ords.length} órdenes de la ruta sin gestionar. Si ya las hiciste, márcalas en Gestionar antes de cuadrar.`,
    }));
}

// ════════════════════════════════════════════════════════════════════════════
// TESORERÍA
// ════════════════════════════════════════════════════════════════════════════

async function PROVISIONALES(ctx, cfg) {
  const egresos = await ctx.egresos();
  if (!egresos) return [];
  const limite = Date.now() - cfg.umbral * DIA_MS;
  const abiertos = egresos.filter(e => e.tipo === 'provisional' && e.legalizado !== true && e.cuadrado !== true)
    .filter(e => { const f = aFecha(e.createdAt) || aFecha(e.fecha); return f && f.getTime() < limite; });
  if (!abiertos.length) return [];
  const total = abiertos.reduce((s, e) => s + (Number(e.monto || e.totalPagar) || 0), 0);
  return [{
    tipo: 'PROVISIONALES', nivel: 'amarillo', modulo: 'egresos', cantidad: abiertos.length, valor: total,
    texto: `${plural(abiertos.length, 'egreso provisional lleva', 'egresos provisionales llevan')} más de ${cfg.umbral} días sin legalizar (${pesos(total)}).`,
  }];
}

const DETECTORES = {
  VENTAS_DIA, VENTAS_CREDITO, SALDOS_CAJAS, CARTERA_VENCIDA, CARTERA_REPRESADA,
  COBRANZA_SIN_GESTION, GASTOS_MES, ORDENES_SIN_FACTURAR, RECORDATORIOS_NOMINA,
  LLAMADAS_BAJO_META, EQUIPOS_SIN_RECIBIR, ORDENES_REPRESADAS, RUTA_DEL_DIA,
  RUTA_SIN_GESTIONAR, PROVISIONALES,
};

module.exports = { DETECTORES, pesos };
