// Publica firestore.rules en Firebase. Lo lanza GitHub Actions cada vez que se sube un firestore.rules nuevo.
import fs from 'node:fs';
import admin from 'firebase-admin';

if (!process.env.FIREBASE_SERVICE_ACCOUNT) { console.error('Falta el secreto FIREBASE_SERVICE_ACCOUNT'); process.exit(1); }
admin.initializeApp({ credential: admin.credential.cert(JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT)) });

const source = fs.readFileSync('firestore.rules', 'utf8');
try {
  const rs = await admin.securityRules().releaseFirestoreRulesetFromSource(source);
  console.log(`✅ Reglas publicadas (${rs.name}, ${source.split('\n').length} líneas)`);
} catch (e) {
  // Si las reglas tienen un error, Firebase no las publica y dice en qué línea está
  console.error('❌ No se han publicado las reglas:', e.message);
  process.exit(1);
}
