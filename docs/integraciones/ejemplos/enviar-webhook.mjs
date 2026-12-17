// Enviar un evento firmado a ERP-IA (Node.js 18 o superior, sin dependencias).
// Uso: ERPIA_URL=https://erp.ejemplo.cl/api ERPIA_SECRETO=whsec_… EMPRESA_RUT=76.123.456-0 node enviar-webhook.mjs
// El secreto es el de la conexión de tu sistema en ERP-IA (Configuración › Integraciones). Envía un cliente de prueba
// como lo haría CRMV; repítelo con el mismo id y verás "repetido": true.
import { createHmac, randomUUID } from 'node:crypto';

const URL_API = process.env.ERPIA_URL ?? 'http://localhost:3110/api';
const SECRETO = process.env.ERPIA_SECRETO;
const EMPRESA = process.env.EMPRESA_RUT;
const SISTEMA = process.env.SISTEMA ?? 'crmv';
if (!SECRETO || !EMPRESA) throw new Error('Faltan ERPIA_SECRETO y EMPRESA_RUT');

export async function enviarEvento(evento, datos, id = randomUUID()) {
  // El cuerpo se firma tal cual se envía: serializa una vez y manda ese mismo texto.
  const cuerpo = JSON.stringify({ id, evento, empresa: { rut: EMPRESA }, creadoEn: new Date().toISOString(), datos });
  const timestamp = Math.floor(Date.now() / 1000);
  const firma = 'v1=' + createHmac('sha256', SECRETO).update(`${timestamp}.`).update(cuerpo).digest('hex');
  const res = await fetch(`${URL_API}/integracion/v1/webhooks`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Integracion-Sistema': SISTEMA,
      'X-Integracion-Empresa': EMPRESA,
      'X-Integracion-Id': id,
      'X-Integracion-Evento': evento,
      'X-Integracion-Timestamp': String(timestamp),
      'X-Integracion-Firma': firma,
    },
    body: cuerpo,
  });
  return { estado: res.status, cuerpo: await res.json() };
}

if (process.argv[1]?.endsWith('enviar-webhook.mjs')) {
  const id = process.env.EVENTO_ID ?? `org-prueba-${Date.now()}`;
  const datos = {
    id: 'org-1001',
    rut: process.env.CLIENTE_RUT ?? '11.111.111-1',
    razonSocial: 'Cliente de prueba desde integración',
    comuna: 'Providencia',
    actualizadoEn: new Date().toISOString(),
  };
  console.log(await enviarEvento('cliente.guardado', datos, id));
  console.log('Repetido:', await enviarEvento('cliente.guardado', datos, id));
}
