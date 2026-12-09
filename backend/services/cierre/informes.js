// ============================================================
// Control360 — Cierre de período · Fase C: informes al corte
// Ubicación: backend/services/cierre/informes.js
// ✅ CIERRE-ANUAL-003 (2026-12-08)
// ============================================================
// Informes por empresa (NIT) para la exógena y el cierre:
//   · cxc        → saldo por cliente (tercero) — regla única de cartera
//                  (services/carteraService.js), la misma de CxC y Anny
//   · cxp        → saldo por proveedor — misma regla de la cartera CxP del ERI
//                  (egresos PENDIENTE, saldo = (totalPagar||monto) − montoPagado)
//   · cajas      → saldo de cada caja / cuenta bancaria de la empresa titular
//   · inventario → existencias × precio de costo (empresa principal)
//   · eri        → ERI mes a mes, calculado por el MISMO motor de Finanzas
//
// Mientras el año está abierto las cifras son "a hoy". Cuando el año se
// cierre (Fase B) estos informes saldrán de la foto guardada al 31-dic.
//
// Datos del tercero: todo lo que Control360 guarda. El DV del NIT no se
// almacena: se calcula con el algoritmo de la DIAN (módulo 11) y se marca
// como calculado. Revisar siempre contra el RUT del tercero.
// ============================================================

const { db } = require('../../config/firebase');
const { carteraPorCliente } = require('../carteraService');

const TTL_MS = 10 * 60 * 1000;
const TTL_ERI_MS = 30 * 60 * 1000;
const cache = new Map(); // `${adminId}|${tipo}|${empresa}|${anio}` → { data, exp }

const num = (v) => Number(v) || 0;
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();
const soloDigitos = (s) => String(s || '').replace(/\D/g, '');

// DV del NIT — algoritmo DIAN (pesos primos, módulo 11).
const PESOS_DV = [3, 7, 13, 17, 19, 23, 29, 37, 41, 43, 47, 53, 59, 67, 71];
function calcularDV(nit) {
  const d = soloDigitos(nit);
  if (!d || d.length > PESOS_DV.length) return '';
  let suma = 0;
  for (let i = 0; i < d.length; i++) suma += Number(d[d.length - 1 - i]) * PESOS_DV[i];
  const r = suma % 11;
  return String(r > 1 ? 11 - r : r);
}

async function empresasDe(adminId) {
  const snap = await db.collection('companies').where('user_id', '==', adminId).get();
  return snap.docs.map(d => {
    const c = d.data();
    return { id: d.id, nombre: c.name || c.nombre || 'Empresa', nit: c.nit || '', iva: Number(c.iva) || 0 };
  });
}

// Lee documentos por id en lotes (getAll admite muchos, se parte por prudencia).
async function leerPorIds(coleccion, ids) {
  const out = new Map();
  const unicos = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < unicos.length; i += 200) {
    const refs = unicos.slice(i, i + 200).map(id => db.collection(coleccion).doc(id));
    if (!refs.length) continue;
    const docs = await db.getAll(...refs);
    docs.forEach(d => { if (d.exists) out.set(d.id, d.data()); });
  }
  return out;
}

const coincideEmpresa = (empresaId, filtro) =>
  !filtro || filtro === 'todas' ? true : (empresaId || '_sin_empresa') === filtro;

// ─── CxC por tercero ─────────────────────────────────────────────────────────
async function informeCxC(adminId, empresaFiltro) {
  const { clientes } = await carteraPorCliente(adminId);
  const conSaldo = [];
  for (const c of clientes) {
    const ordenes = c.ordenes.filter(o => (o.saldoPendiente || 0) > 0 && coincideEmpresa(o.empresaId, empresaFiltro));
    const saldo = ordenes.reduce((s, o) => s + (o.saldoPendiente || 0), 0);
    if (saldo > 0) conSaldo.push({ c, ordenes, saldo });
  }
  const docs = await leerPorIds('clients', conSaldo.map(x => x.c.clienteId));
  const filas = conSaldo.map(({ c, ordenes, saldo }) => {
    const cli = docs.get(c.clienteId) || {};
    const tipoDoc = cli.tipoDocumento || (c.clienteNit ? 'NIT' : '');
    const nit = soloDigitos(cli.nit || c.clienteNit);
    const fechas = ordenes.map(o => String(o.fechaConciliacion || '').slice(0, 10)).filter(Boolean).sort();
    return {
      tipoDocumento: tipoDoc,
      numeroDocumento: nit,
      dv: tipoDoc === 'NIT' && nit ? calcularDV(nit) : '',
      razonSocial: cli.nombre || c.clienteNombre || '',
      direccion: cli.direccionPrincipal || cli.direccion || '',
      departamento: cli.departamento || '',
      ciudad: cli.ciudad || '',
      pais: 'COLOMBIA',
      telefono: cli.celular || cli.telefono || c.clienteCelular || '',
      correo: cli.emailLegal || cli.email || '',
      documentos: ordenes.map(o => o.numeroFactura ? `FV ${o.numeroFactura}` : o.numeroOrden).filter(Boolean).join(', '),
      fechaMasAntigua: fechas[0] || '',
      sinFacturar: ordenes.filter(o => o.facturaPendiente).length,
      saldo: Math.round(saldo),
    };
  }).sort((a, b) => b.saldo - a.saldo);
  return {
    filas,
    total: filas.reduce((s, f) => s + f.saldo, 0),
    avisos: [
      filas.filter(f => !f.numeroDocumento).length ? `${filas.filter(f => !f.numeroDocumento).length} cliente(s) sin número de documento: complétalo en Clientes.` : null,
      filas.some(f => f.sinFacturar) ? 'Hay saldos de órdenes que aún no tienen factura: facturarlas antes del cierre.' : null,
    ].filter(Boolean),
  };
}

// ─── CxP por tercero ─────────────────────────────────────────────────────────
async function informeCxP(adminId, empresaFiltro) {
  const [snapEgr, snapProv] = await Promise.all([
    db.collection('egresos').where('userId', '==', adminId).where('estado', '==', 'PENDIENTE').get(),
    db.collection('proveedores').where('adminId', '==', adminId).get(),
  ]);
  const proveedores = new Map();
  snapProv.forEach(d => { const p = d.data(); if (p.nombre) proveedores.set(norm(p.nombre), p); });
  const grupos = new Map();
  snapEgr.forEach(d => {
    const e = d.data();
    // Misma regla de la cartera CxP del ERI (routes/eri.js, ERI-CARTERA-001)
    if (e.esProvisional && !e.cuadrado) return;
    if (e.anulado === true) return;
    if (!coincideEmpresa(e.empresaId, empresaFiltro)) return;
    const saldo = num(e.totalPagar || e.monto) - num(e.montoPagado);
    if (!(saldo > 0)) return;
    const k = norm(e.proveedor) || 'SIN PROVEEDOR';
    const g = grupos.get(k) || { nombre: e.proveedor || 'Sin proveedor', saldo: 0, docs: [] };
    g.saldo += saldo;
    g.docs.push(e.numeroFactura ? `FC ${e.numeroFactura}` : (e.numero || ''));
    grupos.set(k, g);
  });
  const filas = [...grupos.entries()].map(([k, g]) => {
    const p = proveedores.get(k) || {};
    const nit = soloDigitos(p.nit);
    return {
      tipoDocumento: nit ? (p.tipoDocumento || 'NIT') : '',
      numeroDocumento: nit,
      dv: nit && (p.tipoDocumento || 'NIT') === 'NIT' ? calcularDV(nit) : '',
      razonSocial: p.nombre || g.nombre,
      direccion: p.direccion || '',
      departamento: p.departamento || '',
      ciudad: p.ciudad || '',
      pais: 'COLOMBIA',
      telefono: p.telefono || '',
      correo: p.email || '',
      documentos: g.docs.filter(Boolean).join(', '),
      saldo: Math.round(g.saldo),
    };
  }).sort((a, b) => b.saldo - a.saldo);
  const sinNit = filas.filter(f => !f.numeroDocumento).length;
  return {
    filas,
    total: filas.reduce((s, f) => s + f.saldo, 0),
    avisos: [
      sinNit ? `${sinNit} proveedor(es) sin NIT o sin crear en Proveedores: complétalos para el informe por tercero.` : null,
      empresaFiltro && !['todas', '_sin_empresa'].includes(empresaFiltro) ? 'Solo incluye egresos con esta empresa asignada. Los que no tienen empresa están en "Sin empresa".' : null,
    ].filter(Boolean),
  };
}

// ─── Cajas y bancos ──────────────────────────────────────────────────────────
async function informeCajas(adminId, empresaFiltro) {
  const snap = await db.collection('cajas').where('userId', '==', adminId).get();
  const filas = [];
  snap.forEach(d => {
    const c = d.data();
    if (c.activa === false && !num(c.saldo)) return;
    if (!coincideEmpresa(c.empresaId, empresaFiltro)) return;
    filas.push({
      nombre: c.nombre || '',
      tipo: c.tipo || '',
      banco: c.banco || '',
      numeroCuenta: c.numeroCuenta || '',
      estado: c.activa === false ? 'Inactiva' : 'Activa',
      saldo: Math.round(num(c.saldo)),
    });
  });
  filas.sort((a, b) => a.tipo.localeCompare(b.tipo) || b.saldo - a.saldo);
  const bancos = filas.filter(f => String(f.tipo).toLowerCase() === 'banco');
  return {
    filas,
    total: filas.reduce((s, f) => s + f.saldo, 0),
    subtotales: {
      bancos: bancos.reduce((s, f) => s + f.saldo, 0),
      otros: filas.filter(f => String(f.tipo).toLowerCase() !== 'banco').reduce((s, f) => s + f.saldo, 0),
    },
    avisos: [
      bancos.some(f => !f.numeroCuenta) ? 'Hay cuentas bancarias sin número de cuenta.' : null,
      'Concilia cada cuenta contra el extracto al 31 de diciembre antes de cerrar.',
    ].filter(Boolean),
  };
}

// ─── Inventario valorizado ───────────────────────────────────────────────────
async function informeInventario(adminId) {
  const snap = await db.collection('products').where('creadoPor', '==', adminId)
    .select('codigo', 'nombre', 'categoria', 'stock', 'precioCosto', 'tipo', 'activo').get();
  const filas = [];
  let negativos = 0, sinCosto = 0;
  snap.forEach(d => {
    const p = d.data();
    if (p.activo === false) return;
    if (String(p.tipo || '').toLowerCase() === 'servicio') return;
    const stock = num(p.stock);
    if (!stock) return;
    const costo = num(p.precioCosto);
    if (stock < 0) negativos += 1;
    if (stock > 0 && !(costo > 0)) sinCosto += 1;
    filas.push({
      codigo: p.codigo || '',
      nombre: p.nombre || '',
      categoria: p.categoria || '',
      existencias: stock,
      costoUnitario: Math.round(costo),
      total: Math.round(stock * costo),
    });
  });
  filas.sort((a, b) => b.total - a.total);
  return {
    filas,
    total: filas.reduce((s, f) => s + f.total, 0),
    avisos: [
      negativos ? `${negativos} producto(s) con existencias negativas restan del total: haz conteo físico y ajusta.` : null,
      sinCosto ? `${sinCosto} producto(s) con existencias y sin precio de costo: valen $0 en este informe.` : null,
    ].filter(Boolean),
  };
}

// ─── ERI mes a mes ───────────────────────────────────────────────────────────
// Reutiliza el motor de routes/eri.js (el mismo de Finanzas) invocando su
// manejador por dentro, un mes a la vez. Así las cifras son EXACTAMENTE las
// que el usuario ve en Finanzas. Deuda técnica conocida: el ERI vive en un
// solo manejador de ~1.000 líneas; cuando se extraiga a un servicio, esta
// función debe llamarlo directo.
let manejadorERI = null;
const obtenerManejadorERI = () => {
  if (manejadorERI) return manejadorERI;
  const router = require('../../routes/eri');
  const capa = router.stack.find(l => l.route && l.route.path === '/' && l.route.methods.get);
  if (!capa) throw new Error('No se encontró el cálculo del ERI');
  manejadorERI = capa.route.stack[capa.route.stack.length - 1].handle;
  return manejadorERI;
};
const ejecutarERI = (reqBase, desde, hasta, empresaId) => new Promise((resolve, reject) => {
  const req = { ...reqBase, query: { desde, hasta, vista: 'completa', ...(empresaId ? { empresaId } : {}) } };
  const res = {
    statusCode: 200,
    status(c) { this.statusCode = c; return this; },
    json(d) { this.statusCode >= 400 ? reject(new Error(d?.error || 'Error en el ERI')) : resolve(d); },
    send(d) { resolve(d); },
    setHeader() {}, set() { return this; },
  };
  Promise.resolve(obtenerManejadorERI()(req, res, (e) => e ? reject(e) : resolve(null))).catch(reject);
});

async function informeERI(reqBase, anio, empresaFiltro) {
  const empresaId = empresaFiltro && !['todas', '_sin_empresa'].includes(empresaFiltro) ? empresaFiltro : null;
  const hoyCO = new Date(Date.now() - 5 * 3600 * 1000).toISOString().slice(0, 10);
  const filas = [];
  for (let m = 1; m <= 12; m++) {
    const mm = String(m).padStart(2, '0');
    const desde = `${anio}-${mm}-01`;
    if (desde > hoyCO) break;
    const ultimo = new Date(Date.UTC(anio, m, 0)).getUTCDate();
    const hasta = `${anio}-${mm}-${String(ultimo).padStart(2, '0')}`;
    const r = await ejecutarERI(reqBase, desde, hasta, empresaId);
    const inf = (r && r.informe) || {};
    filas.push({
      mes: `${anio}-${mm}`,
      ingresos: Math.round(num(inf.ingresos?.total)),
      costoVentas: Math.round(num(inf.costoVentas?.total)),
      utilidadBruta: Math.round(num(inf.utilidadBruta)),
      gastos: Math.round(num(inf.gastos?.total)),
      utilidadOperativa: Math.round(num(inf.utilidadOperativa)),
      utilidadNeta: Math.round(num(inf.utilidadNeta)),
      cuadra: inf.cuadre ? inf.cuadre.ok !== false : true,
    });
  }
  const suma = (k) => filas.reduce((s, f) => s + f[k], 0);
  return {
    filas,
    total: suma('utilidadNeta'),
    totales: {
      ingresos: suma('ingresos'), costoVentas: suma('costoVentas'), utilidadBruta: suma('utilidadBruta'),
      gastos: suma('gastos'), utilidadOperativa: suma('utilidadOperativa'), utilidadNeta: suma('utilidadNeta'),
    },
    avisos: [
      filas.some(f => !f.cuadra) ? 'Algún mes no cuadra internamente: ábrelo en Finanzas y revisa el detalle.' : null,
      'Mismas cifras del ERI de Finanzas, mes por mes.',
    ].filter(Boolean),
  };
}

// ─── Punto de entrada ────────────────────────────────────────────────────────
const TIPOS = ['cxc', 'cxp', 'cajas', 'inventario', 'eri'];

async function generarInforme({ adminId, tipo, empresaId, anio, reqBase, forzar }) {
  if (!TIPOS.includes(tipo)) throw Object.assign(new Error('Informe no válido'), { status: 400 });
  const empresa = empresaId || 'todas';
  const clave = `${adminId}|${tipo}|${empresa}|${anio}`;
  const c = cache.get(clave);
  if (!forzar && c && c.exp > Date.now()) return c.data;

  const [empresas, snapCierre] = await Promise.all([
    empresasDe(adminId),
    db.collection('cierres_periodo').doc(`${adminId}_${anio}`).get(),
  ]);
  const cierre = snapCierre.exists ? snapCierre.data() : {};
  let cuerpo;
  if (tipo === 'cxc') cuerpo = await informeCxC(adminId, empresa);
  else if (tipo === 'cxp') cuerpo = await informeCxP(adminId, empresa);
  else if (tipo === 'cajas') cuerpo = await informeCajas(adminId, empresa);
  else if (tipo === 'inventario') cuerpo = await informeInventario(adminId);
  else cuerpo = await informeERI(reqBase, anio, empresa);

  const data = {
    tipo, anio, empresaId: empresa,
    empresas,
    empresaInventarioId: cierre.empresaInventarioId || null,
    corte: 'hoy',   // CIERRE-ANUAL-004 (Fase B): 'foto' cuando el año esté cerrado
    generadoEn: new Date().toISOString(),
    ...cuerpo,
  };
  cache.set(clave, { data, exp: Date.now() + (tipo === 'eri' ? TTL_ERI_MS : TTL_MS) });
  return data;
}

const invalidarInformes = (adminId) => {
  for (const k of cache.keys()) if (k.startsWith(`${adminId}|`)) cache.delete(k);
};

module.exports = { generarInforme, invalidarInformes, calcularDV, TIPOS };
