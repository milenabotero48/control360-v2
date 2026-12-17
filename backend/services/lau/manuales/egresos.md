# Manual: Egresos
Registra todo lo que la empresa gasta o paga. Cada egreso alimenta la caja y el ERI; un gasto sin digitar infla la utilidad.
Dónde está: menú → Egresos. Quién lo usa: Admin y Tesorería.
Reglas: Pendiente → Pagado. Un egreso pagado solo se edita con PIN de administrador y motivo. No se borran, se anulan. La caja dice de dónde salió la plata; la empresa dice de quién es el gasto. Anular es solo para un gasto que no ocurrió. La nómina va en Empleados → Nómina. Un traslado entre cajas no es egreso.

## Registrar un egreso
1. "+ Nuevo egreso". 2. Concepto. 3. Tercero / Proveedor. 4. Categoría (Insumos taller, Transporte / Combustible, Arriendo, Servicios públicos, Papelería, Mantenimiento, Marketing, Impuestos, Compra de Mercancía u Otros); decide el renglón del ERI. 5. Fecha del pago. 6. Si el gasto es de otro mes, marca "Este gasto corresponde a otro mes" y elige la "Fecha de causación". 7. Si es de un vehículo, elige el "Vehículo". 8. Monto base, IVA del proveedor y retención (2,5 % compras, 4 % servicios). 9. Revisa el Total a pagar. 10. "Pagar ahora (registrar en caja)" con su forma de pago, o "Cuenta por Pagar". 11. Si la cuenta tiene dos o más empresas, elige en "¿A qué empresa pertenece este gasto?" la empresa dueña del gasto (por defecto sale la empresa de la caja; si es otra, la pantalla avisa que la plata sale de una caja de otra empresa, y está bien así). 12. Adjunta la factura y guarda.

## Comprar mercancía
Categoría "Compra de Mercancía" → "Productos comprados" → "+ Agregar producto" con cantidad y costo. Si el costo subió, la pantalla avisa con el precio de venta. El inventario sube solo.

## Pagar un egreso pendiente
Busca el "Pendiente pago" → "Pagar" → "Registrar Pago", forma de pago y confirma. Si dice "Sin caja asignada", configurar la caja de esa forma de pago en Mi Empresa.

## Anticipo de nómina
Al registrar plata entregada a un empleado, la pantalla pregunta "¿Este pago es un anticipo de nómina?": toca "Sí, es un anticipo de nómina" y elige el empleado. No cuenta como gasto y se descuenta en el siguiente comprobante.

## Egreso provisional (plata para un mandado)
"Egreso provisional": mensajero, concepto, monto y caja de donde sale. La plata sale de caja pero aún no es gasto. Al volver con la factura: "Legalizar con factura" (o "Cuadre rápido" sin IVA ni retención), valor real gastado, proveedor, categoría y factura. Si sobró, "Vuelto a caja"; si gastó más, "Gasto adicional". Confirma con PIN de Admin o Tesorería. Un provisional sin legalizar es plata que salió y no aparece en ningún gasto.

## Editar un egreso pagado
"Editar" → motivo de edición y PIN de administrador. Queda en "Ver historial de cambios".

## Cambiar la empresa de un egreso pagado
Cuando el gasto sí ocurrió pero quedó en la empresa equivocada (ej.: una compra de la SAS pagada con el efectivo de la sala de ventas). Solo para Admin y solo si la cuenta tiene dos o más empresas.
1. En el egreso pagado toca el botón 🏢 ("Cambiar empresa del gasto"). 2. En "Pasar el gasto a" elige la empresa correcta. 3. Escribe el motivo y el PIN de administrador. 4. "Cambiar empresa".
La caja, el monto y la fecha no cambian: la plata ya salió. El cambio queda en la auditoría y el comprobante se imprime a nombre de la nueva empresa.
No anules para cambiar de empresa: anular devuelve la plata a la caja y la caja queda con plata que no está.

## Anular un egreso
Solo si el gasto NO ocurrió (se digitó por error, se duplicó, la compra se canceló). "Anular" → motivo (mínimo 10 caracteres) y PIN de administrador. La plata vuelve a la caja: en Caja → Movimientos el egreso original sigue apareciendo y aparece además un ingreso "Anulación EGR-…" por el mismo valor; los dos se cancelan. Si el gasto sí ocurrió y solo va a otra empresa, en la ventana de anular toca "Cambiar empresa en vez de anular".
Si ya se anuló un gasto que sí ocurrió: no lo desanules; registra el egreso otra vez desde la misma caja, con la empresa correcta y en Notas internas "Reemplaza EGR-… anulado por error".

## Reclasificar varios egresos
Filtra y selecciona (o "Seleccionar todos los filtrados") → "Reclasificar en lote" → categoría destino, motivo y PIN. Solo cambia la categoría; se puede revertir el lote en "Reclasificaciones".

## Análisis e impuestos
"Análisis" señala errores probables. Tarjetas "IVA descontable" y "Retenciones practicadas" del período. "Exportar Excel".

## Errores frecuentes
Utilidad muy alta: faltan gastos o hay provisionales sin legalizar. Arriendo en el mes equivocado: faltó la fecha de causación. Todo en Otros: reclasificar en lote. Nómina duplicada: registrarla solo en Empleados. La caja tiene plata de más después de anular un egreso: el gasto sí ocurrió; regístralo de nuevo desde la misma caja con la empresa correcta. Un gasto quedó en la empresa equivocada: botón 🏢, no "Anular".
