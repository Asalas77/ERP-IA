// Sincronización incremental de clientes desde ERP-IA (Node.js 18 o superior, sin dependencias).
// Uso: ERPIA_URL=https://erp.ejemplo.cl/api ERPIA_LLAVE=erpia_live_… node sincronizar-clientes.mjs [desde-ISO]
// Guarda en tu sistema la marca `actualizadoEn` del último cliente procesado y úsala como `desde` la próxima vez.

const URL_API = process.env.ERPIA_URL ?? 'http://localhost:3110/api';
const LLAVE = process.env.ERPIA_LLAVE;
if (!LLAVE) throw new Error('Falta ERPIA_LLAVE');

async function pedir(ruta) {
  for (let intento = 1; ; intento++) {
    const res = await fetch(`${URL_API}/integracion/v1${ruta}`, { headers: { Authorization: `Bearer ${LLAVE}` } });
    if (res.status === 429 && intento <= 5) {
      // Límite por minuto de la llave: esperar lo que indica Retry-After.
      await new Promise((r) => setTimeout(r, Number(res.headers.get('retry-after') ?? 10) * 1000));
      continue;
    }
    const cuerpo = await res.json();
    if (!res.ok) throw new Error(`${res.status}: ${cuerpo.mensaje}`);
    return cuerpo;
  }
}

const desde = process.argv[2];
let cursor = null;
let total = 0;
let ultimaMarca = desde ?? null;
do {
  const params = new URLSearchParams({ limite: '100' });
  if (desde) params.set('desde', desde);
  if (cursor) params.set('cursor', cursor);
  const pagina = await pedir(`/clientes?${params}`);
  for (const c of pagina.datos) {
    // Aquí: crear o actualizar el cliente en tu sistema, buscándolo por c.id (o por c.rut la primera vez).
    total++;
    ultimaMarca = c.actualizadoEn;
  }
  cursor = pagina.siguiente;
} while (cursor);

const ping = await pedir('/ping');
console.log(`${ping.empresa.razonSocial}: ${total} clientes leídos. Próxima vez usa desde=${ultimaMarca ?? '(sin cambios)'}`);
