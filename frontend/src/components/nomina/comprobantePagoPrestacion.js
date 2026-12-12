// ═══════════════════════════════════════════════════════════════════════════════
// comprobantePagoPrestacion.js — Comprobante de pago de prestaciones para firmar
// ─────────────────────────────────────────────────────────────────────────────
// ✅ PRIMA-LEGAL-001
//
// Antes el pago de prima, intereses o vacaciones registraba el egreso y
// descargaba el pasivo, pero no dejaba ningún papel. Este comprobante es la
// prueba de pago que firma el trabajador (la que pide la UGPP o un juez si
// después reclama). Para la prima muestra de dónde sale la cifra: semestre,
// días, base (salario + auxilio) y lo ya pagado. Un pago anulado se imprime
// con la marca ANULADO.
//
// Los pagos registrados antes de este cambio no guardaron base ni días: el
// comprobante lo dice en vez de inventar el cálculo.
// ═══════════════════════════════════════════════════════════════════════════════

const money = (n) => new Intl.NumberFormat('es-CO', {
  style: 'currency', currency: 'COP', maximumFractionDigits: 0
}).format(Number(n) || 0);

const fecha = (iso) => {
  const f = String(iso || '').slice(0, 10);
  if (f.length !== 10) return '—';
  return new Date(f + 'T12:00:00').toLocaleDateString('es-CO',
    { day: '2-digit', month: 'long', year: 'numeric' });
};

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const TITULO = {
  prima: 'Comprobante de pago de prima de servicios',
  interesesCesantias: 'Comprobante de pago de intereses a las cesantías',
  cesantias: 'Comprobante de pago de cesantías',
  vacaciones: 'Comprobante de pago de vacaciones',
};

const FUNDAMENTO = {
  prima: 'Art. 306 del Código Sustantivo del Trabajo: un salario mensual por año, pagado en dos partes (30 de junio y 20 de diciembre), sobre salario más auxilio de transporte.',
  interesesCesantias: 'Ley 52 de 1975: 12 % anual sobre el saldo de cesantías, pagado al trabajador a más tardar el 31 de enero.',
  cesantias: 'Ley 50 de 1990 y art. 249 del Código Sustantivo del Trabajo.',
  vacaciones: 'Arts. 186 y 192 del Código Sustantivo del Trabajo.',
};

/**
 * Abre el comprobante en una ventana para imprimir o guardar en PDF.
 * @param {object} p el pago tal como lo devuelve GET /api/prestaciones/pagos
 */
export function imprimirComprobantePagoPrestacion({ pago: p }) {
  if (!p) return;
  const anulado = p.anulado === true;
  const empresa = p.empresaNombre || 'LA EMPRESA';
  const tipoDoc = p.empleadoTipoDocumento || 'CC';
  const titulo = TITULO[p.concepto] || `Comprobante de pago · ${p.conceptoEtiqueta || 'prestaciones'}`;
  const d = p.detalleLegal;
  const esPrima = p.concepto === 'prima';
  const restante = d ? Math.max(0, Number(d.pendienteLegal) - Number(p.monto)) : 0;

  const filasPrima = esPrima && d ? `
  <tr><td class="k">Semestre</td><td>${esc(d.etiquetaSemestre)}</td></tr>
  <tr><td class="k">Tiempo liquidado</td><td>${fecha(d.desde)} a ${fecha(d.hasta)} · <b>${esc(d.dias)} días</b></td></tr>
  <tr><td class="k">Salario base</td><td>${money(d.salarioBase)}${d.metodoBase === 'promedio_semestre' ? ' (promedio del semestre: el salario cambió)' : ''}</td></tr>
  <tr><td class="k">Auxilio de transporte</td><td>${money(d.auxilio)}</td></tr>
  <tr><td class="k">Base de la prima</td><td><b>${money(d.base)}</b> × ${esc(d.dias)} / 360</td></tr>
  <tr><td class="k">Prima del semestre (ley)</td><td><b>${money(d.valorLegal)}</b></td></tr>
  ${Number(d.pagadoAntes) > 0 ? `<tr><td class="k">Pagado antes en el semestre</td><td>${money(d.pagadoAntes)}</td></tr>` : ''}
  <tr><td class="k">Este pago</td><td><b>${money(p.monto)}</b></td></tr>
  <tr><td class="k">Queda por pagar</td><td>${restante > 0 ? `<b style="color:#b45309">${money(restante)}</b>` : 'Nada: la prima del semestre queda completa'}</td></tr>` : '';

  const avisoSinDetalle = esPrima && !d ? `
<div class="nota">Este pago se registró antes de que Control360 guardara el cálculo de la prima, por eso no muestra
días ni base. ${p.semestrePrima ? `Corresponde al semestre ${esc(p.semestrePrima.endsWith('-1') ? 'enero–junio' : 'julio–diciembre')} de ${esc(p.semestrePrima.slice(0, 4))}.` : ''}</div>` : '';

  const html = `<!doctype html>
<html lang="es"><head><meta charset="utf-8">
<title>${esc(titulo)} ${esc(p.numero)}</title>
<style>
  @page { size: A4; margin: 18mm 16mm; }
  * { box-sizing: border-box; }
  body { font-family: 'Segoe UI', Arial, sans-serif; color: #0f172a; font-size: 12.5px; line-height: 1.55; margin: 0; padding: 0; position: relative; }
  .encabezado { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 3px solid #0f172a; padding-bottom: 12px; margin-bottom: 18px; gap: 12px; }
  .empresa { font-size: 17px; font-weight: 800; }
  .nit { font-size: 11.5px; color: #475569; margin-top: 2px; }
  .titulo { text-align: right; }
  .titulo h1 { margin: 0; font-size: 14px; letter-spacing: .03em; text-transform: uppercase; max-width: 330px; }
  .numero { font-size: 22px; font-weight: 800; color: #15803d; margin-top: 3px; }
  table.datos { width: 100%; border-collapse: collapse; margin-bottom: 14px; }
  table.datos td { padding: 7px 10px; border: 1px solid #cbd5e1; vertical-align: top; }
  table.datos td.k { background: #f1f5f9; font-weight: 700; width: 34%; color: #334155; }
  .valor { text-align: center; border: 2px solid #0f172a; border-radius: 8px; padding: 12px; margin: 16px 0; }
  .valor .monto { font-size: 26px; font-weight: 800; }
  .valor .letras { font-size: 12.5px; color: #475569; margin-top: 2px; }
  .bloque { margin: 14px 0; text-align: justify; }
  .fundamento { font-size: 11px; color: #64748b; margin-top: 4px; }
  .nota { background: #fffbeb; border: 1px solid #fde68a; color: #92400e; padding: 8px 12px; border-radius: 6px; margin-bottom: 14px; font-size: 11.5px; }
  .firmas { display: flex; gap: 40px; margin-top: 64px; }
  .firma { flex: 1; text-align: center; }
  .firma-linea { border-top: 1.5px solid #0f172a; padding-top: 6px; font-size: 11.5px; }
  .firma-linea b { display: block; font-size: 12.5px; }
  .huella { font-size: 10.5px; color: #64748b; margin-top: 3px; }
  .pie { margin-top: 34px; font-size: 10.5px; color: #94a3b8; text-align: center; border-top: 1px solid #e2e8f0; padding-top: 8px; }
  .marca { position: fixed; top: 38%; left: 8%; right: 8%; text-align: center; font-size: 110px; font-weight: 900; color: rgba(220,38,38,0.16); transform: rotate(-24deg); letter-spacing: 8px; pointer-events: none; }
  .anulado-info { background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; padding: 8px 12px; border-radius: 6px; margin-bottom: 14px; font-size: 11.5px; }
  @media print { .no-print { display: none; } }
  .no-print { text-align: center; margin-bottom: 14px; }
  .no-print button { padding: 9px 22px; font-size: 13px; font-weight: 700; border: none; border-radius: 8px; background: #16a34a; color: #fff; cursor: pointer; }
</style></head><body>
${anulado ? '<div class="marca">ANULADO</div>' : ''}
<div class="no-print"><button onclick="window.print()">🖨️ Imprimir</button></div>

<div class="encabezado">
  <div>
    <div class="empresa">${esc(empresa)}</div>
    <div class="nit">NIT ${esc(p.empresaNit || '—')}</div>
  </div>
  <div class="titulo">
    <h1>${esc(titulo)}</h1>
    <div class="numero">No. ${esc(p.numero)}</div>
  </div>
</div>

${anulado ? `<div class="anulado-info"><b>Documento anulado</b>${p.motivoAnulacion ? ` · ${esc(p.motivoAnulacion)}` : ''}. No tiene validez como prueba de pago.</div>` : ''}
${avisoSinDetalle}

<table class="datos">
  <tr><td class="k">Fecha de pago</td><td>${fecha(p.fecha)}</td></tr>
  <tr><td class="k">Trabajador</td><td><b>${esc(p.empleadoNombre || p.beneficiario)}</b></td></tr>
  <tr><td class="k">Documento de identidad</td><td>${esc(tipoDoc)} ${esc(p.empleadoDocumento || '—')}</td></tr>
  <tr><td class="k">Cargo</td><td>${esc(p.empleadoCargo || '—')}</td></tr>
  <tr><td class="k">Concepto</td><td>${esc(p.conceptoEtiqueta)}</td></tr>
  ${filasPrima}
  <tr><td class="k">Forma de pago</td><td>${esc(p.formaPago || '—')}</td></tr>
  ${p.notas ? `<tr><td class="k">Notas</td><td>${esc(p.notas)}</td></tr>` : ''}
</table>

<div class="valor">
  <div class="monto">${money(p.monto)}</div>
  ${p.montoEnLetras ? `<div class="letras">(${esc(p.montoEnLetras)})</div>` : ''}
</div>

<div class="bloque">
  Yo, <b>${esc(p.empleadoNombre || p.beneficiario)}</b>, identificado(a) con ${esc(tipoDoc)} No. <b>${esc(p.empleadoDocumento || '__________')}</b>,
  declaro que recibí de <b>${esc(empresa)}</b> la suma de <b>${money(p.monto)}</b>${p.montoEnLetras ? ` (${esc(p.montoEnLetras)})` : ''}
  por concepto de <b>${esc(String(p.conceptoEtiqueta || '').toLowerCase())}</b>${esc(esPrima && d ? ` del semestre ${d.etiquetaSemestre}` : '')},
  liquidada según la ley laboral colombiana, y que recibo copia de este documento.
  <div class="fundamento">${esc(FUNDAMENTO[p.concepto] || '')}</div>
</div>

<div class="firmas">
  <div class="firma">
    <div class="firma-linea">
      <b>${esc(p.empleadoNombre || p.beneficiario)}</b>
      ${esc(tipoDoc)} ${esc(p.empleadoDocumento || '')} · Trabajador
    </div>
    <div class="huella">Firma y fecha de recibido</div>
  </div>
  <div class="firma">
    <div class="firma-linea">
      <b>${esc(empresa)}</b>
      NIT ${esc(p.empresaNit || '—')} · Quien paga
    </div>
    <div class="huella">Firma</div>
  </div>
</div>

<div class="pie">Documento generado por Control360 · ${esc(p.numero)}</div>
</body></html>`;

  const w = window.open('', '_blank', 'width=900,height=1000');
  if (!w) {
    alert('El navegador bloqueó la ventana emergente. Permítela para poder imprimir el comprobante.');
    return;
  }
  w.document.write(html);
  w.document.close();
}

export default imprimirComprobantePagoPrestacion;
