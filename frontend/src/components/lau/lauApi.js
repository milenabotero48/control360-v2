// ============================================================
// Control360 — Lau · cliente de la API y catálogos de pantalla
// Ubicación: frontend/src/components/lau/lauApi.js
// ✅ LAU-002 (Fase 2)
// ============================================================
import axios from 'axios';

const API = process.env.REACT_APP_API_URL || 'http://localhost:5000/api';
const headers = () => ({ Authorization: `Bearer ${localStorage.getItem('token')}` });

export const lauApi = {
  estado: () => axios.get(`${API}/lau/estado`, { headers: headers() }).then(r => r.data),
  hoy: () => axios.get(`${API}/lau/hoy`, { headers: headers() }).then(r => r.data),
  config: () => axios.get(`${API}/lau/config`, { headers: headers() }).then(r => r.data),
  guardarConfig: (alertas) => axios.put(`${API}/lau/config`, { alertas }, { headers: headers() }).then(r => r.data),
  // ✅ LAU-003
  chat: (mensaje, historial, pantalla) => axios.post(`${API}/lau/chat`, { mensaje, historial, pantalla }, { headers: headers() }).then(r => r.data),
  // SuperAdmin
  planDe: (adminId) => axios.get(`${API}/lau/superadmin/${adminId}`, { headers: headers() }).then(r => r.data),
  iniciarDemo: (adminId, dias = 15) => axios.post(`${API}/lau/superadmin/${adminId}/demo`, { dias }, { headers: headers() }).then(r => r.data),
  marcarPagado: (adminId) => axios.post(`${API}/lau/superadmin/${adminId}/pagado`, {}, { headers: headers() }).then(r => r.data),
  // ✅ LAU-REPORTE-001
  reportes: (estado = 'nuevo') => axios.get(`${API}/lau/reportes-superadmin`, { params: { estado }, headers: headers() }).then(r => r.data),
  actualizarReporte: (id, estado, nota = '') => axios.post(`${API}/lau/reportes-superadmin/${encodeURIComponent(id)}`, { estado, nota }, { headers: headers() }).then(r => r.data),
};

// Módulo del item → clave de página de App.js
export const PAGINA_DE_MODULO = {
  dashboard: 'admin', ordenes: 'ordenes', cxc: 'cxc', caja: 'caja', egresos: 'egresos',
  empleados: 'empleados', comercial: 'comercial', taller: 'taller', logistica: 'logistica',
  vencimientos: 'vencimientos', cotizaciones: 'cotizaciones',
};

export const NOMBRE_ALERTA = {
  VENTAS_DIA: 'Ventas del día y del mes',
  VENTAS_CREDITO: 'Ventas a crédito',
  SALDOS_CAJAS: 'Saldos de cajas',
  CARTERA_VENCIDA: 'Clientes con cartera vencida',
  CARTERA_REPRESADA: 'Cartera represada (lunes)',
  COBRANZA_SIN_GESTION: 'Cobranza sin gestionar',
  GASTOS_MES: 'Gastos del mes (lunes)',
  ORDENES_SIN_FACTURAR: 'Órdenes sin número de factura',
  RECORDATORIOS_NOMINA: 'Recordatorios de nómina',
  LLAMADAS_BAJO_META: 'Llamadas de telemercadeo',
  EQUIPOS_SIN_RECIBIR: 'Taller: equipos sin recibir',
  ORDENES_REPRESADAS: 'Comercial: órdenes represadas',
  RUTA_DEL_DIA: 'Mensajero: ruta del día',
  RUTA_SIN_GESTIONAR: 'Mensajero: ruta sin gestionar',
  PROVISIONALES: 'Egresos provisionales sin legalizar',
};

// ✅ LAU-003: preguntas de ejemplo según el rol, para arrancar el chat.
export const SUGERENCIAS = {
  admin: ['¿Cómo pago la prima?', '¿Cómo anulo una orden?', '¿Por qué la utilidad no coincide con la caja?'],
  tesoreria: ['¿Cómo valido un pago por transferencia?', '¿Cómo registro un abono de un cliente?', '¿Cómo legalizo un egreso provisional?'],
  comercial: ['¿Cómo creo una orden de servicio?', '¿Cómo reviso si un cliente ya fue llamado?', '¿Qué hago si el cliente pide otra fecha de recarga?'],
  taller: ['¿Cómo doy recibido a los equipos?', '¿Cómo registro un defecto?', '¿Qué hago si falta un extintor?'],
  mensajero: ['¿Cómo entrego y cobro una orden?', '¿Qué hago si el cliente no pagó?', '¿Cómo subo la foto de la entrega?'],
};

export const NOMBRE_MOMENTO = { manana: 'Resumen de la mañana', mediodia: 'Aviso de mediodía', cierre: 'Cierre del día' };

export const COLOR_NIVEL = {
  rojo:     { fondo: '#fef2f2', borde: '#fecaca', texto: '#991b1b', punto: '#dc2626' },
  amarillo: { fondo: '#fffbeb', borde: '#fde68a', texto: '#92400e', punto: '#f59e0b' },
  verde:    { fondo: '#f0fdf4', borde: '#bbf7d0', texto: '#166534', punto: '#16a34a' },
  info:     { fondo: '#f5f3ff', borde: '#ddd6fe', texto: '#3b2f7a', punto: '#7c3aed' },
};

// Lectura segura de localStorage: en algunos navegadores falla y no
// debe tumbar la app.
export const guardado = {
  leer: (k, def = null) => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : def; } catch (e) { return def; } },
  escribir: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* sin almacenamiento */ } },
};
