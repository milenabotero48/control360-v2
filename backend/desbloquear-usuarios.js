/**
 * desbloquear-usuarios.js
 * ------------------------------------------------------------------
 * Limpia los bloqueos por intentos fallidos de TODOS los usuarios.
 *
 * Qué hace:  pone intentosFallidos = 0 y borra el campo bloqueadoHasta.
 * Qué NO hace: no toca contraseñas, ni roles, ni datos del tenant.
 *              Es 100% reversible en el sentido de que no borra nada
 *              que no sea el contador de bloqueo.
 *
 * Cómo se usa:
 *   1. Guardá este archivo dentro de la carpeta  backend/
 *   2. Abrí una terminal ahí:   cd C:\Users\milen\control360-v2\backend
 *   3. Ejecutá:                 node desbloquear-usuarios.js
 *
 * Primero corrélo en modo simulación (no escribe nada):
 *   node desbloquear-usuarios.js --simular
 * ------------------------------------------------------------------
 */

const admin = require('firebase-admin');
const serviceAccount = require('./serviceAccountKey.json');

const SIMULAR = process.argv.includes('--simular');

if (!admin.apps.length) {
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });
}

const db = admin.firestore();

(async () => {
  console.log(SIMULAR ? '=== MODO SIMULACIÓN (no escribe nada) ===\n' : '=== APLICANDO CAMBIOS ===\n');

  const snap = await db.collection('users').get();

  const afectados = [];
  snap.docs.forEach((doc) => {
    const d = doc.data();
    const tieneIntentos = Number(d.intentosFallidos || 0) > 0;
    const tieneBloqueo  = !!d.bloqueadoHasta;
    if (tieneIntentos || tieneBloqueo) {
      afectados.push({
        ref: doc.ref,
        email: d.email || '(sin email)',
        intentos: d.intentosFallidos || 0,
        bloqueado: tieneBloqueo,
      });
    }
  });

  console.log(`Usuarios totales revisados : ${snap.size}`);
  console.log(`Usuarios con bloqueo/intentos: ${afectados.length}\n`);

  afectados.forEach((u) => {
    console.log(`  - ${u.email.padEnd(40)} intentos=${u.intentos}  bloqueado=${u.bloqueado ? 'SÍ' : 'no'}`);
  });

  if (afectados.length === 0) {
    console.log('\nNo hay ningún usuario bloqueado. El problema de ingreso NO es el bloqueo por intentos.');
    process.exit(0);
  }

  if (SIMULAR) {
    console.log('\nSimulación terminada. Para aplicar de verdad, corré el mismo comando SIN --simular');
    process.exit(0);
  }

  // Firestore permite máximo 500 operaciones por lote
  let batch = db.batch();
  let enLote = 0;
  let escritos = 0;

  for (const u of afectados) {
    batch.update(u.ref, {
      intentosFallidos: 0,
      bloqueadoHasta: admin.firestore.FieldValue.delete(),
    });
    enLote++;
    escritos++;
    if (enLote === 400) {
      await batch.commit();
      batch = db.batch();
      enLote = 0;
    }
  }
  if (enLote > 0) await batch.commit();

  console.log(`\n✅ Listo. Usuarios desbloqueados: ${escritos}`);
  process.exit(0);
})().catch((err) => {
  console.error('\n❌ Error ejecutando el script:');
  console.error(err);
  process.exit(1);
});
