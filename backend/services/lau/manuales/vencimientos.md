# Manual: Vencimientos
Guarda la fecha de próxima recarga de cada equipo de cada cliente. Es la base de la venta repetida y de las llamadas de Telemercadeo.
Dónde está: menú → Vencimientos. Quién lo usa: Admin y Comercial.
Cómo se crean: solos al completar una orden con recarga o mantenimiento (a 12 meses); uno por uno con "Nuevo vencimiento" (cliente existente, equipo, cantidad, sucursal, fecha de última recarga); por archivo con "Importar" (plantilla CSV; obligatorias nombre, telefono y empresaFactura; máximo 2.000 clientes por archivo). "Historial de cargas" muestra las últimas 5 importaciones y permite deshacer una.
Consultar y gestionar: filtrar por Vencido, Por vencer, Vigente o Gestionado; buscar por cliente, equipo o teléfono. "Llamar" registra la gestión; "Historial" muestra todas las llamadas con lo que dijo el cliente. "Editar este vencimiento" pide PIN (al cambiar la última recarga se recalcula a 12 meses). "Borrar" pide PIN y motivo.
Limpieza: "Cerrar ciclos atendidos" cierra los vencimientos de equipos ya recargados en los últimos 6 meses; "Recuperar 'Ya recargó'" devuelve a la base a los marcados "Ya recargó" con su nueva fecha.
Indicadores: clientes que vencen por mes, cuántos volvieron, tasa de retorno, venta disponible y lo dejado de facturar.
Errores: cliente que ya recargó sigue saliendo (usar Cerrar ciclos atendidos o editar); equipos sin descripción; el cierre es por equipo (si trae solo los de noviembre, los de diciembre siguen vencidos).
