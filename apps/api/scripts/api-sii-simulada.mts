// API_SII simulada para probar la facturación en desarrollo sin levantar API_SII (que necesita su propio PostgreSQL).
// Asigna folios, responde estados, entrega un PDF de mentira, simula facturas de proveedores (compras) y genera los libros
// electrónicos de compras y ventas (POST /v1/empresas/{rut}/libros/compras y /ventas). Es la misma que usan las pruebas automáticas.
// Guarda su estado en apps/api/.api-sii-simulada.json, así un reinicio no invalida las keys ni repite folios.
// Uso: npm run api-sii:simulada   y en apps/api/.env:
//   API_SII_URL=http://127.0.0.1:3210
//   API_SII_PLATAFORMA_KEY=plataforma-de-prueba
import { fileURLToPath } from 'node:url';
import { crearApiSiiFalsa } from '../test/api-sii-falsa.ts';

const puerto = Number(process.env.PUERTO ?? 3210);
const archivo = fileURLToPath(new URL('../.api-sii-simulada.json', import.meta.url));
const falsa = await crearApiSiiFalsa({ puerto, archivo, ejemplosRecibidos: true, recrearEmpresas: true });
console.log(`API_SII simulada en ${falsa.url}/v1 (key de plataforma: plataforma-de-prueba)`);
