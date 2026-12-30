// Recibir los webhooks de ERP-IA (Node.js 18 o superior, sin dependencias), también mientras se rota el secreto.
// Uso: ERPIA_SECRETO=whsec_… PUERTO=8080 node recibir-webhook.mjs
// Pon la dirección pública de este servidor (https) en Configuración › Integraciones › Webhooks y presiona «Probar».
import { createHmac, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';

const VENTANA_SEGUNDOS = 300;

/**
 * Durante las 24 horas siguientes a rotar el secreto, X-Integracion-Firma trae dos firmas separadas por coma: la del secreto
 * nuevo y la del anterior. Basta con que una calce con el que tienes: cámbialo cuando quieras dentro de ese plazo.
 *
 * @param {string} secreto
 * @param {Record<string, string>} encabezados  En minúscula.
 * @param {Buffer|string} cuerpoCrudo  El cuerpo tal como llegó, ANTES de parsear el JSON.
 * @param {number} [ahora]  Segundos Unix (para probar).
 */
export function firmaValida(secreto, encabezados, cuerpoCrudo, ahora = Math.floor(Date.now() / 1000)) {
  const timestamp = encabezados['x-integracion-timestamp'] ?? '';
  if (!/^\d{1,12}$/.test(timestamp) || Math.abs(ahora - Number(timestamp)) > VENTANA_SEGUNDOS) return false;
  const esperada = Buffer.from('v1=' + createHmac('sha256', secreto).update(`${timestamp}.`).update(cuerpoCrudo).digest('hex'));
  return (encabezados['x-integracion-firma'] ?? '').split(',').some((f) => {
    const recibida = Buffer.from(f.trim());
    return recibida.length === esperada.length && timingSafeEqual(recibida, esperada);
  });
}

/** Los id ya recibidos. En tu sistema guárdalos en la base de datos, en la misma transacción que lo que hagas con el aviso. */
const recibidos = new Set();

/** Aquí va lo tuyo: por ejemplo, actualizar el stock de la tienda. */
export function procesar(aviso) {
  switch (aviso.evento) {
    case 'stock.cambiado':
      return aviso.datos.productos.map((p) => `El producto ${p.productoId} quedó con ${p.disponible} disponibles`);
    case 'pedido.confirmado':
      return [`El pedido N° ${aviso.datos.numero} se confirmó por $${aviso.datos.totales.total}`];
    default:
      // ERP-IA puede agregar eventos: los que no conoces se aceptan y se ignoran.
      return [];
  }
}

export const servidor = (secreto, alRecibir = (lineas) => lineas.forEach((l) => console.log(l))) =>
  createServer((req, res) => {
    const partes = [];
    req.on('data', (p) => partes.push(p));
    req.on('end', () => {
      const crudo = Buffer.concat(partes);
      if (req.method !== 'POST' || !firmaValida(secreto, req.headers, crudo)) return res.writeHead(401).end();
      const aviso = JSON.parse(crudo.toString('utf8'));
      // Un reintento trae el mismo id: se responde bien, sin volver a aplicarlo.
      if (!recibidos.has(aviso.id)) {
        recibidos.add(aviso.id);
        alRecibir(procesar(aviso), aviso);
      }
      res.writeHead(204).end();
    });
  });

if (process.argv[1]?.endsWith('recibir-webhook.mjs')) {
  const secreto = process.env.ERPIA_SECRETO;
  if (!secreto) throw new Error('Falta ERPIA_SECRETO');
  const puerto = Number(process.env.PUERTO ?? 8080);
  servidor(secreto).listen(puerto, () => console.log(`Esperando avisos de ERP-IA en el puerto ${puerto}`));
}
