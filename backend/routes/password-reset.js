// ═════════════════════════════════════════════════════════════════════════════
// ✅ AUTH-RESET-001 — Recuperar contraseña
// ─────────────────────────────────────────────────────────────────────────────
// Antes este flujo nunca funcionó:
//   1) el router no estaba montado en server.js → /api/auth/forgot-password
//      respondía 404 y no salía ningún correo;
//   2) el error de Resend no se revisaba (falla silenciosa);
//   3) la clave nueva se guardaba en `password`, pero el login lee
//      `password_hash` → aunque llegara el correo, la clave nueva no servía.
//
// Ahora: correo por el servicio único (services/correo.js), el token se guarda
// como hash SHA-256 (nunca en claro), vence en 1 hora y es de un solo uso.
// Al restablecer se actualiza `password_hash` (bcrypt, igual que Gestión de
// Usuarios), Firebase Auth, y se limpia el bloqueo por intentos fallidos.
// La respuesta de /forgot-password es siempre la misma: no revela qué correos
// existen en la plataforma.
// ═════════════════════════════════════════════════════════════════════════════
const express = require('express');
const router = express.Router();
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const { db, admin } = require('../config/firebase');
const { enviarCorreo } = require('../services/correo');

const SALT_ROUNDS = 10;              // mismo valor que routes/users.js
const MIN_LARGO = 8;                 // mismo mínimo que el registro
const VIGENCIA_MS = 60 * 60 * 1000;  // 1 hora
const FRONTEND_URL = process.env.FRONTEND_URL || 'https://app.tucontrol360.com';
const MENSAJE_NEUTRO = 'Si el correo está registrado, recibirás un enlace para restablecer tu contraseña.';

const hashToken = (t) => crypto.createHash('sha256').update(String(t)).digest('hex');

router.post('/forgot-password', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email) return res.status(400).json({ error: 'Email requerido' });

    const snap = await db.collection('users').where('email', '==', email).limit(1).get();
    if (snap.empty) {
      console.log(`[AUTH-RESET-001] Solicitud para un correo no registrado`);
      return res.json({ message: MENSAJE_NEUTRO });
    }

    const userDoc = snap.docs[0];
    const user = userDoc.data();
    if (user.activo === false) {
      console.log(`[AUTH-RESET-001] Usuario desactivado ${userDoc.id}: no se envía enlace`);
      return res.json({ message: MENSAJE_NEUTRO });
    }

    const token = crypto.randomBytes(32).toString('hex');
    await userDoc.ref.update({
      resetTokenHash: hashToken(token),
      resetTokenExpira: new Date(Date.now() + VIGENCIA_MS).toISOString(),
      resetToken: admin.firestore.FieldValue.delete() // limpia tokens viejos en claro
    });

    const link = `${FRONTEND_URL}/reset-password?token=${token}`;
    const nombre = String(user.nombre || '').trim().split(' ')[0];
    const r = await enviarCorreo({
      etiqueta: 'AUTH-RESET-001',
      to: email,
      subject: 'Restablecer contraseña - Control360',
      html: `
        <div style="font-family:sans-serif;max-width:480px;margin:0 auto;padding:32px;">
          <div style="font-size:24px;font-weight:900;color:#0D1B2A;margin-bottom:16px;">Control<span style="color:#7c3aed;">360</span></div>
          <p>Hola${nombre ? ' ' + nombre : ''}, recibimos una solicitud para restablecer tu contraseña.</p>
          <a href="${link}" style="display:inline-block;background:#7c3aed;color:white;padding:12px 24px;border-radius:8px;text-decoration:none;margin:16px 0;font-weight:700;">
            Restablecer contraseña
          </a>
          <p style="color:#666;font-size:13px;">El enlace vence en 1 hora y sirve una sola vez. Si no lo solicitaste, ignora este correo: tu contraseña no cambia.</p>
        </div>`
    });
    if (!r.ok) console.error(`[AUTH-RESET-001] No salió el enlace para el usuario ${userDoc.id}: ${r.error}`);

    res.json({ message: MENSAJE_NEUTRO });
  } catch (e) {
    console.error('[AUTH-RESET-001] forgot-password:', e);
    res.status(500).json({ error: 'Error al procesar la solicitud' });
  }
});

router.post('/reset-password', async (req, res) => {
  try {
    const { token, nuevaPassword } = req.body || {};
    if (!token || !nuevaPassword) return res.status(400).json({ error: 'Token y contraseña requeridos' });
    if (String(nuevaPassword).length < MIN_LARGO) {
      return res.status(400).json({ error: `La contraseña debe tener al menos ${MIN_LARGO} caracteres` });
    }

    const snap = await db.collection('users').where('resetTokenHash', '==', hashToken(token)).limit(1).get();
    if (snap.empty) return res.status(400).json({ error: 'El enlace no es válido o ya se usó. Solicita uno nuevo.' });

    const userDoc = snap.docs[0];
    const data = userDoc.data();
    if (!data.resetTokenExpira || new Date() > new Date(data.resetTokenExpira)) {
      await userDoc.ref.update({ resetTokenHash: null, resetTokenExpira: null });
      return res.status(400).json({ error: 'El enlace venció. Solicita uno nuevo.' });
    }

    const password_hash = await bcrypt.hash(String(nuevaPassword), SALT_ROUNDS);
    await userDoc.ref.update({
      password_hash,
      password: admin.firestore.FieldValue.delete(), // campo viejo que escribía el flujo anterior
      resetTokenHash: null,
      resetTokenExpira: null,
      intentosFallidos: 0,
      bloqueadoHasta: null,
      passwordActualizadaEn: new Date().toISOString()
    });
    try { await admin.auth().updateUser(userDoc.id, { password: String(nuevaPassword) }); }
    catch (e) { console.warn('[AUTH-RESET-001] Firebase Auth no actualizado:', e.message); }

    try {
      await db.collection('audit_logs').add({
        accion: 'PASSWORD_RESTABLECIDA',
        modulo: 'auth',
        descripcion: `Contraseña restablecida por enlace de correo (${data.email})`,
        usuarioId: userDoc.id,
        usuarioNombre: data.email,
        fecha: new Date().toISOString(),
        timestamp: admin.firestore.FieldValue.serverTimestamp()
      });
    } catch (e) { /* la auditoría no debe impedir el cambio */ }

    res.json({ message: 'Contraseña actualizada. Ya puedes iniciar sesión.' });
  } catch (e) {
    console.error('[AUTH-RESET-001] reset-password:', e);
    res.status(500).json({ error: 'Error al restablecer la contraseña' });
  }
});

module.exports = router;
