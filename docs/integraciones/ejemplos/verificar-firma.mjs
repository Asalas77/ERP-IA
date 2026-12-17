// Verificar un webhook de ERP-IA en Node.js 18 o superior, sin dependencias.
// Prueba: node verificar-firma.mjs  (usa el vector de prueba de la guía)
import { createHmac, timingSafeEqual } from 'node:crypto';

const VENTANA_SEGUNDOS = 300;

/**
 * @param {string} secreto   Secreto de la conexión (whsec_…). Durante una rotación, prueba también el anterior.
 * @param {Record<string, string>} encabezados  Encabezados en minúscula.
 * @param {Buffer|string} cuerpoCrudo  El cuerpo tal como llegó, ANTES de parsear el JSON.
 * @param {number} [ahora]  Segundos Unix (para probar).
 */
export function verificarWebhook(secreto, encabezados, cuerpoCrudo, ahora = Math.floor(Date.now() / 1000)) {
  const timestamp = encabezados['x-integracion-timestamp'] ?? '';
  const recibida = encabezados['x-integracion-firma'] ?? '';
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(ahora - Number(timestamp)) > VENTANA_SEGUNDOS) return false;
  const esperada = 'v1=' + createHmac('sha256', secreto).update(`${timestamp}.`).update(cuerpoCrudo).digest('hex');
  const a = Buffer.from(esperada);
  const b = Buffer.from(recibida);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Vector de prueba de la guía.
if (process.argv[1]?.endsWith('verificar-firma.mjs')) {
  const cuerpo =
    '{"id":"evt_ejemplo_1","evento":"cliente.guardado","empresa":{"rut":"76.123.456-0"},"creadoEn":"2025-12-10T21:33:20.000Z","datos":{"rut":"12.345.678-5","razonSocial":"Comercial Ejemplo SpA"}}';
  const encabezados = {
    'x-integracion-timestamp': '1765400000',
    'x-integracion-firma': 'v1=d44e6fcf87b218c511e8138e4b1e21c9df47a1ab4f9dc1d6a678d4b167845733',
  };
  const ok = verificarWebhook('whsec_ejemplo_no_usar', encabezados, cuerpo, 1765400000);
  console.log(ok ? 'Firma válida' : 'Firma inválida');
  process.exit(ok ? 0 : 1);
}
