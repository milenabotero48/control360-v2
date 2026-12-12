# Manual: Empleados y nómina
Lleva contratos, calcula el costo real de cada trabajador, causa prestaciones cada mes y genera el comprobante de pago.
Dónde está: menú → Empleados. Quién lo usa: el Admin; lo que mueve dinero pide PIN de administrador.
Pestañas: Empleados, Provisiones, Pasivo laboral, Nómina, Adelantos y Ajustes.

## Registrar un empleado
"+ Nuevo empleado": Nombre completo, Tipo doc., Documento, Cargo, Tipo de contrato, Salario mensual, Fecha de inicio, Clase de riesgo ARL (y tarifa si la sabes). El auxilio de transporte se calcula solo hasta 2 SMMLV. Bonificación no salarial si aplica. Fondo de pensión, cesantías y caja. La pantalla muestra "Lo que este empleado cuesta de verdad" y el "Costo mensual real" (prestaciones 21,83 % + aportes). Si cambia el salario, editar e indicar "¿Desde qué fecha rige?".

## Causar las provisiones del mes
Provisiones → elige el período → revisa la provisión por concepto → botón "Causar" (muestra el valor) y confirma. Queda "Causada" y suma al pasivo. Hacerlo cada mes. Meses atrasados: Pasivo laboral → "Causar los meses faltantes" (Retroactivas).

## Comprobante de nómina
Nómina → "+ Nuevo comprobante de nómina": empleado, Desde/Hasta, días, horas extras y recargos ("+ Agregar"), los adelantos se descuentan solos. Revisa devengado, deducciones y neto. En "Cómo se paga" una o más formas (efectivo y banco) y la caja; lo no pagado queda en CxP. Empresa y PIN. Imprimir la colilla. La nómina se registra solo aquí, no en Egresos.

## Adelantos de nómina
Adelantos → "+ Nuevo adelanto": trabajador, valor, "¿De dónde sale el dinero?". Muestra en qué pago se descuenta (15 o último día del mes) y el tope; si lo superas, motivo. Imprimir el comprobante para firma. Sin intereses; se puede editar o anular con motivo.

## Pagar la prima de servicios (paso a paso)
La prima es un salario por año, pagado en dos partes: la de enero a junio vence el 30 de junio y la de julio a diciembre vence el 20 de diciembre. Se calcula sobre salario + auxilio de transporte (promedio del semestre si el salario cambió), por los días trabajados en el semestre / 360. Ejemplo 2026: salario mínimo $1.750.905 + auxilio $249.095 = $2.000.000; semestre completo = $1.000.000.
1. Empleados → pestaña "Pasivo laboral" → botón "Pagar prima del semestre".
2. Elige el semestre. La tabla muestra por trabajador: días, base, "Prima legal", "Ya pagado" y "Falta por pagar".
3. En el trabajador, botón "Pagar". El monto sugerido es lo que falta por pagar según la ley (no el saldo provisionado: el último mes del semestre normalmente aún no está causado).
4. Revisa "Cómo se va a aplicar": lo provisionado se descarga; los días que aún no se causan quedan como "Prima pagada por anticipado" y se cruzan solos cuando causes ese mes. No es gasto doble.
5. Caja o banco, forma de pago, fecha, PIN y "Registrar pago".
6. Al terminar aparece el botón "Imprimir comprobante": sale el comprobante de pago de prima con días, base y valor, para que el trabajador lo firme. Imprime dos copias.
La prima se paga siempre por trabajador (no "Todos"). No registrar la prima en Egresos.

## Reimprimir, corregir o anular un pago de prestaciones
Pasivo laboral → botón "Pagos registrados" (al lado de "Registrar un pago"). Ahí están los pagos de prima, intereses, cesantías y vacaciones.
- "Imprimir": vuelve a sacar el comprobante para firma.
- "Anular": pide motivo y PIN. El dinero vuelve a la caja o banco, y lo que el pago descargó del pasivo queda otra vez pendiente. Un pago anulado se ve tachado y su comprobante sale con la marca ANULADO.
- "Corregir": anula el pago y abre de una vez el formulario para registrarlo con el valor correcto.
Si ya pagaste una prima por menos de lo legal, no hace falta anular: entra a "Pagar prima del semestre" y paga solo lo que dice "Falta por pagar". Quedarán dos comprobantes.
Pagos de PILA: tienen su propia lista en la tarjeta "Planilla PILA" → "Pagos registrados".

## Pagar cesantías, intereses y PILA (Pasivo laboral)
Cesantías o intereses: "Registrar un pago" → qué pagas, empleado (o "Todos (pago consolidado)" para la consignación al fondo), monto. "Cómo se va a aplicar": lo que descarga pasivo no es gasto nuevo; si algo dice "Va a gasto", faltaron provisiones. Caja o banco, forma de pago, fecha y guardar. Al terminar, "Imprimir comprobante".
Los intereses a las cesantías se le pagan al trabajador a más tardar el 31 de enero; las cesantías se consignan al fondo a más tardar el 14 de febrero.
PILA: "Pagar la planilla" → mes que paga, monto, caja o banco, operador (Aportes en Línea, SOI…).

## Retirar y liquidar
"Retirar" (Empleados) o "Liquidar" (Pasivo laboral): fecha de retiro y motivo (calcula indemnización art. 64 CST si aplica), ajustes de vacaciones y base, "Plata que ya se le entregó" (adelantos no marcados), "¿Alcanza lo provisionado?". Si la prima del semestre ya se le pagó, la liquidación la descuenta sola. Imprimir el "Acta de liquidación" en dos ejemplares. Errores: "Corregir" en Liquidaciones realizadas con motivo.

## Ajustes
Exoneración de aportes (art. 114-1 E.T.) y causación de seguridad social. Consultar con el contador antes de activar.

## Errores frecuentes
Poco gasto de personal en el ERI: provisiones sin causar. Nómina duplicada: registrada en Egresos y como comprobante. Adelanto no descontado: se registró en Egresos sin marcarlo como anticipo. Prima como gasto: se pagó como egreso y no en Pasivo laboral. Prima pagada de menos: se usó el saldo provisionado en vez de la prima legal; se corrige pagando la diferencia desde "Pagar prima del semestre".
