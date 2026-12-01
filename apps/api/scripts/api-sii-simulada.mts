// API_SII simulada para probar la facturación en desarrollo sin levantar API_SII (que necesita su propio PostgreSQL).
// Asigna folios, responde estados y entrega un PDF de mentira. Es la misma que usan las pruebas automáticas.
// Uso: npm run api-sii:simulada   y en apps/api/.env:
//   API_SII_URL=http://127.0.0.1:3200
//   API_SII_PLATAFORMA_KEY=plataforma-de-prueba
import { crearApiSiiFalsa } from '../test/api-sii-falsa.ts';

const puerto = Number(process.env.PUERTO ?? 3200);
const falsa = await crearApiSiiFalsa({ puerto });
console.log(`API_SII simulada en ${falsa.url}/v1 (key de plataforma: plataforma-de-prueba)`);
