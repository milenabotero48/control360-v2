const express = require('express');
const cors    = require('cors');
require('dotenv').config();

// Firebase se inicializa SOLO en config/firebase.js
require('./config/firebase');

const app = express();

// ═════════════════════════════════════════════════════════════════════════════
// FIX PROXY-001: Railway corre la app detrás de un proxy inverso que agrega
// el header X-Forwarded-For. Sin trust proxy, express-rate-limit no puede
// identificar la IP real del visitante (error ERR_ERL_UNEXPECTED_X_FORWARDED_FOR
// en los logs) y el límite de intentos de login se aplicaría a la IP del
// proxy en vez de la del atacante.
// ═════════════════════════════════════════════════════════════════════════════
app.set('trust proxy', 1);

app.use(cors());
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ limit: '5mb', extended: true }));

const { db }                     = require('./config/firebase');
const { authenticate, validarTenant } = require('./middleware/auth.js');

// ✅ LECTURAS-MEDIDOR-001: cuenta las lecturas de Firestore por ruta y empresa.
// Va ANTES de las rutas para que cada consulta sepa de qué petición viene.
// No cambia ninguna respuesta. Reporte: node scripts/ver-lecturas.js
const medidorLecturas = require('./services/medidorLecturas');
medidorLecturas.instalar(db);
app.use(medidorLecturas.middleware);

// ═════════════════════════════════════════════════════════════════════════════
// RATE LIMITING — solo en el endpoint de login
// ─────────────────────────────────────────────────────────────────────────────
// Máximo 20 intentos por IP en una ventana de 15 minutos.
// ═════════════════════════════════════════════════════════════════════════════
const rateLimit = require('express-rate-limit');

const loginLimiter = rateLimit({
  windowMs:        15 * 60 * 1000,
  max:             20,
  standardHeaders: true,
  legacyHeaders:   false,
  message: {
    error: 'Demasiados intentos de acceso desde esta dirección. Intenta de nuevo en 15 minutos.',
  },
  // Sin keyGenerator personalizado — express-rate-limit maneja IPv6 correctamente por defecto
});

// ─────────────────────────────────────────────────────────────────────────────

app.get('/api/health', (req, res) => {
  res.json({ status: 'Backend running ✅', firebase: 'Connected ✅' });
});

// Routes
// ⚠️ loginLimiter va SOLO en /api/auth — no afecta ninguna otra ruta
// ✅ AUTH-RESET-001: recuperar contraseña (antes el router existía pero no estaba montado).
// Un solo app.use con el limitador una vez: si se monta aparte, el login contaría doble.
app.use('/api/auth',      loginLimiter, require('./routes/password-reset'), require('./routes/auth'));
app.use('/api/orders',    authenticate, require('./routes/orders'));
app.use('/api/clients',   authenticate, require('./routes/clients'));
app.use('/api/products',  require('./routes/products'));
app.use('/api/quotations',authenticate, require('./routes/quotations'));
app.use('/api/cotizaciones', authenticate, require('./routes/cotizaciones.routes'));
app.use('/api/logistics', authenticate, require('./routes/logistics'));
app.use('/api/workshop',  authenticate, require('./routes/workshop'));
// Rutas QR públicas (sin autenticación) deben ir ANTES
app.use('/api/qr/public', require('./routes/qr_public'));
// Rutas QR privadas (con autenticación)
app.use('/api/qr',        authenticate, require('./routes/qr'));
app.use('/api/companies', authenticate, require('./routes/companies'));
app.use('/api/users',     authenticate, require('./routes/users'));
app.use('/api/cajas',     authenticate, require('./routes/cajas'));
app.use('/api/egresos',   authenticate, require('./routes/egresos'));
// ✅ EGRESO-VEHICULO-001: maestro de vehículos + consumo por placa
app.use('/api/vehiculos', authenticate, require('./routes/vehiculos'));
// ✅ NOMINA-PROVISIONES-001: empleados, provisiones de prestaciones y nómina
app.use('/api/empleados', authenticate, require('./routes/empleados'));
// ✅ NOMINA-PASIVO-001 / NOMINA-LIQUIDACION-001: pago del pasivo laboral,
// liquidación de contrato con indemnización y causación retroactiva.
// Va en su propio archivo: empleados.js ya pasaba de 890 líneas.
app.use('/api/prestaciones', authenticate, require('./routes/prestaciones'));
// ✅ NOMINA-PRESTAMO-001: comprobante de préstamo de nómina (descuento en la quincena siguiente)
app.use('/api/prestamos-nomina', authenticate, require('./routes/prestamosNomina'));
// ✅ NOVEDADES-001: anuncios a suscriptores y calendario laboral
app.use('/api/novedades', authenticate, require('./routes/novedades'));
app.use('/api/configuracion', authenticate, require('./routes/configuracion'));
app.use('/api/cxc',       authenticate, require('./routes/cxc'));
app.use('/api/cxp',       authenticate, require('./routes/cxp'));
app.use('/api/proveedores', authenticate, require('./routes/proveedores'));
app.use('/api/logistica', authenticate, require('./routes/logistics'));
app.use('/api/dashboards', authenticate, require('./routes/dashboards'));
app.use('/api/eri',       authenticate, require('./routes/eri'));
// ✅ CIERRE-ANUAL-001: cierre de año (regularización, informes, candado) — solo admin
app.use('/api/cierre',    authenticate, require('./routes/cierre'));
// ✅ FINANZAS-ANALISIS-001: flujo de efectivo, indicadores y diagnóstico
app.use('/api/finanzas',  authenticate, require('./routes/finanzas'));
app.use('/api/reportes',  authenticate, require('./routes/reportes'));
app.use('/api/alertas',   authenticate, require('./routes/alertas'));
// ✅ LAU-001: asistente Lau (resúmenes por rol). Premium 'lau_ia', se valida dentro del router.
app.use('/api/lau',       authenticate, require('./routes/lau'));
app.use('/api/auditoria', authenticate, require('./routes/auditoria'));
app.use('/api/compras',   authenticate, require('./routes/compras'));

// ═════════════════════════════════════════════════════════════════════════════
// FIX INV-KARDEX-001: módulo Inventario (Kardex, rotación, conteo físico).
// El gating premium NO va aquí: vive dentro del router, en el middleware
// requireModuloPremium('inventario_pro'). Un solo lugar donde se decide el
// acceso, no dos que puedan contradecirse.
// ═════════════════════════════════════════════════════════════════════════════
app.use('/api/inventario', authenticate, require('./routes/inventario'));

// WhatsApp: el webhook de Meta es público — el authenticate va POR RUTA
app.use('/api/whatsapp', require('./routes/whatsapp'));
// Motor de Vencimientos (Fase 2)
app.use('/api/vencimientos', authenticate, require('./routes/vencimientos'));
// Módulo Comercial — pipeline de telemercadeo (Fase 3)
app.use('/api/comercial', authenticate, require('./routes/comercial'));

// Llamadas IA (Lucy) — extensión de Vencimientos (Fase 2.5)
const { router: llamadasIARouter, routerPublico: llamadasIAPublico } = require('./routes/llamadasIA');
app.use('/api/llamadas-ia/publico', llamadasIAPublico);
app.use('/api/llamadas-ia', authenticate, llamadasIARouter);

// ═════════════════════════════════════════════════════════════════════════════
// FIX ANNY-GATE-002: montar rutas de WhatsApp IA Anny.
// ═════════════════════════════════════════════════════════════════════════════
app.use('/api/anny', require('./routes/anny'));

// Panel de Suscriptores — solo superAdmin
app.use('/api/superadmin', require('./routes/superadmin'));

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`✅ Backend corriendo en http://localhost:${PORT}`);
  // Iniciar cron de recordatorios de suscripción (sin dependencias externas)
  const { iniciarCron, iniciarCronWhatsapp } = require('./services/suscripcionCron');
  iniciarCron();
  iniciarCronWhatsapp();
  const { iniciarCronLlamadasIA } = require('./services/llamadasIAService');
  iniciarCronLlamadasIA();
  // ✅ LAU-001: resúmenes de Lau (7:00 · 12:00 · 17:45, hora Colombia)
  const { iniciarCronLau } = require('./services/lauCron');
  iniciarCronLau();
  // ✅ NOVEDADES-001: avisos del calendario laboral colombiano
  const { iniciarCronNovedades } = require('./services/novedadesCron');
  iniciarCronNovedades();
  // ✅ VENC-CICLO-004: archiva vencimientos con más de 6 meses sin servicio
  const { iniciarCronArchivado } = require('./services/vencimientosService');
  iniciarCronArchivado();

  // ═══════════════════════════════════════════════════════════════════════════
  // FIX ANNY-QR-001: restaurar sesiones Baileys después de cada deploy.
  // ═══════════════════════════════════════════════════════════════════════════
  const { restaurarSesiones } = require('./services/baileysService');
  restaurarSesiones();

  // ═══════════════════════════════════════════════════════════════════════════
  // FIX ANNY-NOTIF-001: cobranza CxC viernes 9 AM Colombia.
  // FIX ANNY-VENC-001: rondas de vencimientos en días configurables.
  // ═══════════════════════════════════════════════════════════════════════════
  // ✅ ANNY-SLA-048: vigilante de casos escalados sin atender.
  const { iniciarCronCobranzaAnny, iniciarCronRondasVencimientos, iniciarCronSLAEscalados } = require('./services/annyNotificaciones');
  iniciarCronCobranzaAnny();
  iniciarCronRondasVencimientos();
  iniciarCronSLAEscalados();
});
// FIN server.js
