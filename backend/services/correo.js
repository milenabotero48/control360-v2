// ═════════════════════════════════════════════════════════════════════════════
// ✅ AUTH-RESET-001 — Servicio único de correo (Resend)
// ─────────────────────────────────────────────────────────────────────────────
// Resend NO lanza excepción cuando rechaza un envío: devuelve { data, error }.
// Los `await resend.emails.send(...)` sueltos que no revisan `error` fallan en
// silencio (caso real: recuperación de contraseña, dic 2026).
//
// Este servicio siempre revisa la respuesta, registra el fallo en los logs de
// Railway con una etiqueta buscable y devuelve { ok, id, error }.
// Los demás envíos (bienvenida, suscripción, Lau, novedades) deben migrar aquí.
// ═════════════════════════════════════════════════════════════════════════════
const { Resend } = require('resend');

const REMITENTE_DEFAULT = 'Control360 <noreply@tucontrol360.com>';
let cliente = null;

async function enviarCorreo({ to, subject, html, from, etiqueta = 'CORREO' }) {
  if (!process.env.RESEND_API_KEY) {
    console.error(`[${etiqueta}] RESEND_API_KEY no está configurada: no se envió "${subject}" a ${to}`);
    return { ok: false, error: 'RESEND_API_KEY no configurada' };
  }
  if (!cliente) cliente = new Resend(process.env.RESEND_API_KEY);
  try {
    const { data, error } = await cliente.emails.send({ from: from || REMITENTE_DEFAULT, to, subject, html });
    if (error) {
      console.error(`[${etiqueta}] Resend rechazó "${subject}" a ${to}:`, error.name || '', error.message || JSON.stringify(error));
      return { ok: false, error: error.message || String(error) };
    }
    console.log(`[${etiqueta}] Enviado "${subject}" a ${to} (id ${data?.id || '—'})`);
    return { ok: true, id: data?.id || null };
  } catch (e) {
    console.error(`[${etiqueta}] Error enviando "${subject}" a ${to}:`, e.message);
    return { ok: false, error: e.message };
  }
}

module.exports = { enviarCorreo, REMITENTE_DEFAULT };
