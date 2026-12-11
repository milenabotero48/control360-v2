# Manual: Órdenes de servicio
La orden de servicio es el documento central: de ella salen la venta, la caja, la cartera, el taller, los vencimientos y el ERI.
Dónde está: menú → Órdenes. Quién la usa: Admin, Tesorería y Comercial crean y cobran; el Mensajero avanza sus órdenes desde el celular; el Taller las trabaja en Taller.

## Crear una orden
1. Entra a Órdenes y toca "+ Nueva Orden".
2. En "Empresa que factura", elige la empresa (con IVA o sin IVA).
3. En "Cliente", escribe nombre, NIT o celular. Si no aparece, toca "+ Crear cliente" (nombre en MAYÚSCULAS, NIT o cédula, celular de 10 dígitos, correo y dirección).
4. Si tiene varias sedes, elige la "Sede". Si no, queda "Sede principal".
5. Elige el "Tipo de servicio" (ver tabla). Define por dónde pasa la orden.
6. Pon la "Fecha programada" y, si sale a la calle, el "Mensajero". Si dejas un extintor de préstamo, escribe su número en "Extintor préstamo" (#001…).
7. Agrega productos con "Buscar por nombre o código". Revisa cantidad y escribe en "NOTAS" el detalle que sale en la factura.
8. Si el cliente se lleva un extintor ya listo en lugar de dejar el suyo, marca "Es cambio" en esa línea. Así no pasa por taller.
9. Elige la "Forma de pago": Efectivo, Transferencia, Nequi, Daviplata, Datáfono o "A crédito (CxC)". Con efectivo puedes usar la "Calculadora de vuelto".
10. Si el pago es electrónico, sube la foto o PDF del comprobante; queda pendiente de validación.
11. Si la empresa factura con IVA, digita el "N° de factura". Sin él la orden queda en "Por facturar".
12. Revisa el TOTAL y guarda. Puedes imprimir en "Carta / Media carta" o "POS", o enviar por "WhatsApp".

Avisos al crear:
- "Extintor irá al taller": tienes una recarga sin marcar como cambio. "Sí, el extintor va al taller" o "Volver y marcar como cambio".
- "Cliente bloqueado por cartera vencida": solo Admin o Tesorería autoriza con su PIN (botón "Autorizar").
- "Este cliente no existe todavía en el sistema": créalo antes de seguir.

## Tipos de servicio y recorrido
- Oficina: cliente en el local. Sin factura nace Completada. Con factura: Por facturar → Completada. Si deja extintor: En Taller → Completada.
- Domicilio: Programada → En Ruta Recogida → En Taller → (Por facturar) → En Ruta Entrega → Entrega Cobranza → Completada.
- Domicilio solo venta: Programada → En Ruta Entrega → Entrega Cobranza → Completada.
- Taller (cliente deja el equipo en el local): En Taller → (Por facturar) → Listo para Entregar → Completada.
- Despacho: Despacho → (Por facturar) → En Ruta Entrega → Entrega Cobranza → Completada.
- Cobranza: Programada → En Ruta Recogida → Entrega Cobranza → Completada.
- Interna (vueltas de la empresa, sin cliente ni factura, no suma ventas): Programada → En Proceso → Completada.
- Producción (equipos de cambio para inventario): Programada → En Taller → Completada.
"Por facturar" solo aparece si la empresa factura; la orden no sale de ahí sin número de factura DIAN.

## Ver y avanzar una orden
1. Busca por número o cliente; filtra por empresa, estado, tipo y fechas.
2. "Ver" abre el detalle.
3. En "Estado de la orden", toca el siguiente paso. Solo el Admin avanza estados desde esta pantalla.
4. El mensajero avanza desde el celular: Logística → Mi ruta del día → Gestionar.
5. El taller avanza desde el módulo Taller.
Una orden con días en el mismo estado casi siempre es una orden que alguien olvidó avanzar.

## Registrar un pago
1. Abre la orden con "Ver". 2. En "Pago", toca "+ Registrar pago" (Admin, Tesorería o Comercial). 3. Elige forma de pago y "Caja donde entra el dinero" (Automática = la configurada en Mi Empresa). 4. Escribe el "Monto recibido"; si es menor, el saldo queda en CxC. 5. Guarda.

## Validar pagos electrónicos
Validar = quien tiene acceso al banco confirma que la plata entró. Si el Admin registró el pago, no hay que validarlo.
1. En Órdenes, "Validar pagos" (o "Validar en lote"). 2. Revisa el comprobante o el banco. 3. Confirma forma de pago y caja. 4. "Aprobar" o "Rechazar" con PIN de Admin o Tesorería; si rechazas, escribe el motivo y la orden pasa a CxC.

## Registrar la factura DIAN
Abre la orden; si dice "Falta el N° de factura DIAN", toca "Registrar Factura DIAN", digita el número, adjunta el PDF si quieres y guarda. La orden avanza sola.

## Certificado de mantenimiento
Las órdenes con recarga, mantenimiento o prueba hidrostática generan el "Certificado de Mantenimiento" (NTC 2885) al completar el cuadre. Se imprime o envía por WhatsApp desde el detalle.

## El cliente no pagó
1. Abre la orden → "¿El cliente no pagó?" → "Reportar no pago". 2. Elige el motivo. La orden queda debiendo con fecha de hoy; los cierres de caja anteriores no se tocan. Solo Admin o Tesorería reversan un cobro; el mensajero avisa pero no reversa.

## Anular una orden
1. "Anular". 2. Motivo de la anulación. 3. PIN de administrador. No se puede deshacer; devuelve el inventario y queda en auditoría.

## Errores frecuentes
- Orden atascada en Por facturar: falta el número de factura DIAN.
- La recarga se fue a taller y el cliente solo recogía: faltó marcar "Es cambio".
- Orden con días en En Ruta o En Taller: nadie la avanzó.
- Venta registrada como Interna: las internas no suman ventas.
