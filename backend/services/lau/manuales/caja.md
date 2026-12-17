# Manual: Caja
Muestra cuánta plata hay en cada caja y cuenta bancaria, y por qué se movió. Es el único lugar donde se ven los saldos.
Dónde está: menú → Caja. Quién la usa: Admin y Tesorería; el Comercial registra los cobros de oficina desde las órdenes.
Reglas: la plata entra a caja desde la orden o desde un egreso (no se digita dos veces). Un traslado mueve plata entre cajas: no es ingreso ni gasto. La caja del mensajero es una caja aparte; pasar plata oficina↔mensajero es traslado. Un cuadre cerrado nunca se modifica: las correcciones van como ajuste con fecha de hoy.

## Crear las cajas (Mi Empresa → Cajas)
Nombre, Tipo (efectivo o banco), Empresa titular (obligatoria para el cierre), Banco y N° Cuenta si es banco, Responsable, Caja activa. En Mi Empresa → Formas de pago se asigna a qué caja entra cada forma de pago.

## Consultar saldos y movimientos
"Mis Cajas" muestra el Saldo actual. "Ver movimientos" o la pestaña "Movimientos" con filtros Desde/Hasta y búsqueda por orden, concepto o monto. "Todas (consolidado)" suma todas. "Exportar" descarga a Excel.

## Otro ingreso o ajuste
Para plata que entra sin orden (abono de factura vieja, aporte del dueño, ajuste). Toca "Otro ingreso", Caja destino, Concepto, Valor, Fecha, guarda. No lo uses para cobrar una orden: eso se registra en la orden o en CxC para que baje la cartera.

## Movimiento manual
"+ Movimiento manual": Ingreso o Egreso, Caja, Método de pago, órdenes si corresponde, foto del comprobante si fue transferencia, mensajero que entrega el dinero, descripción. Los gastos van en Egresos.

## Trasladar plata entre cajas
"Nuevo traslado": Sale de (origen), Entra a (destino), Monto, concepto. Revisa el resumen y confirma. Se ven en "Traslados entre cajas".

## Corregir un traslado
En "Traslados entre cajas" → "Corregir": Monto correcto, Motivo (queda en auditoría) y PIN de 4 dígitos.

## Cuadre del mensajero
Logística → busca al mensajero → "Cuadrar". Revisa cobros, CxC y "Total a entregar", cuenta la plata (descuadre en rojo) y "Confirmar cuadre". El mensajero ve el suyo en "Ver mi cuadre del día".

## Arqueo y cuadre del día impreso
En Caja, arriba a la derecha: elige la caja (el Admin puede elegir "Todas (consolidado)"), la fecha y toca "Cuadre del día". Sale un documento carta con saldo inicial, ingresos, egresos, CxC y CxP del día, movimientos y firmas. Cuenta el efectivo, compáralo, imprímelo y fírmalo. Si no cuadra, revisa los movimientos antes de hacer un ajuste.

## Errores frecuentes
Saldo no cuadra: cobro en la caja equivocada, traslado sin digitar, o un egreso anulado cuyo gasto sí ocurrió (el ingreso "Anulación EGR-…" devolvió plata que no está; se corrige registrando el egreso otra vez en Egresos). Un egreso anulado no se borra de Movimientos: aparece el egreso y su "Anulación EGR-…", y juntos dan cero. Traslado como gasto en el ERI: se registró como egreso. No aparecen cajas: crearlas en Mi Empresa → Cajas. El cobro entra a otra caja: revisar la caja de esa forma de pago.
