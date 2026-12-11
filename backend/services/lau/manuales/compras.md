# Manual: Compras
Registra facturas de proveedores de mercancía e insumos y sube el inventario automáticamente; lo más rápido es cargar el XML de la factura electrónica DIAN.
Dónde está: menú → Compras. Quién lo usa: Admin y Tesorería.
Registrar (pasos Cabecera, Mapeo, Retenciones, Confirmar): "+ Nueva Compra" → subir XML (DIAN UBL 2.1) o digitarla → revisar proveedor, NIT, N° factura y fecha → asignar cada línea con "Asignar" a "Catálogo de ventas" o "Insumo de taller" (o "No está en la lista — Crear nuevo") → retenciones (Retefuente, ReteIVA, ReteICA) si aplican → revisar "Neto a pagar" y elegir "Contado (pago inmediato)" con su caja o "A crédito (queda como CxP)" → "Confirmar compra". "Imprimir orden de compra" desde el detalle.
Anular: "Anular" → contraseña de administrador y motivo; el stock se revierte y no se puede deshacer.
Compras o Egresos: Compras para facturas de proveedor con productos (sobre todo con XML); gastos que no son mercancía van en Egresos.
Errores: líneas mal asignadas; registrar la misma factura en Compras y en Egresos (queda duplicado).
