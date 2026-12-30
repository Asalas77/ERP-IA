// Pasar a ERP-IA un pedido de una tienda en línea (Node.js 18 o superior, sin dependencias).
// Uso: ERPIA_URL=https://erp.ejemplo.cl/api ERPIA_LLAVE=erpia_live_… node pedido-tienda.mjs
// La llave necesita clientes.escribir y pedidos.escribir. Repetir el mismo pedido no lo duplica.

const URL_API = process.env.ERPIA_URL ?? 'http://localhost:3110/api';
const LLAVE = process.env.ERPIA_LLAVE;

async function enviar(metodo, ruta, cuerpo, clave) {
  for (let intento = 1; ; intento++) {
    const res = await fetch(`${URL_API}/integracion/v1${ruta}`, {
      method: metodo,
      headers: { Authorization: `Bearer ${LLAVE}`, 'Content-Type': 'application/json', ...(clave ? { 'Idempotency-Key': clave } : {}) },
      body: JSON.stringify(cuerpo),
    });
    // Con la misma Idempotency-Key se puede repetir sin miedo: si el primer intento sí llegó, responde lo mismo.
    if ((res.status === 429 || res.status >= 500) && intento <= 5) {
      await new Promise((r) => setTimeout(r, Number(res.headers.get('retry-after') ?? 2 ** intento) * 1000));
      continue;
    }
    const respuesta = await res.json();
    if (!res.ok) throw Object.assign(new Error(respuesta.mensaje), { estado: res.status, respuesta });
    return respuesta;
  }
}

/** El cliente y el pedido van en un lote: o quedan los dos, o ninguno. */
export async function pasarPedido(orden) {
  const { resultados } = await enviar(
    'POST',
    '/lote',
    {
      operaciones: [
        { id: 'cliente', ruta: `PUT /clientes/por-rut/${orden.cliente.rut}`, cuerpo: { externoId: orden.cliente.id, razonSocial: orden.cliente.nombre, giro: orden.cliente.giro, direccion: orden.cliente.direccion, comuna: orden.cliente.comuna } },
        {
          id: 'pedido',
          ruta: 'POST /pedidos',
          cuerpo: {
            cliente: { rut: orden.cliente.rut },
            condicion: 'contado',
            ordenCliente: orden.numero,
            nota: `Tienda en línea, orden ${orden.numero}`,
            // Sin `precio` se cobra el que rige en ERP-IA.
            lineas: orden.lineas.map((l) => ({ sku: l.sku, cantidad: l.cantidad, ...(l.precio === undefined ? {} : { precio: l.precio }) })),
            confirmar: true,
          },
        },
      ],
    },
    `tienda:orden:${orden.numero}`,
  );
  return resultados.find((r) => r.id === 'pedido').resultado;
}

/** Antes de cobrar en la tienda: el precio que rige y lo que hay disponible. */
export const revisar = (orden) =>
  enviar('POST', '/pedidos/simular', { cliente: { rut: orden.cliente.rut }, condicion: 'contado', lineas: orden.lineas.map((l) => ({ sku: l.sku, cantidad: l.cantidad })) });

if (process.argv[1]?.endsWith('pedido-tienda.mjs')) {
  if (!LLAVE) throw new Error('Falta ERPIA_LLAVE');
  const orden = {
    numero: process.env.ORDEN ?? 'WEB-1001',
    cliente: { id: 'cli-77', rut: process.env.CLIENTE_RUT ?? '11.111.111-1', nombre: 'Compradora de prueba', giro: 'Particular', direccion: 'Av. Providencia 1234', comuna: 'Providencia' },
    lineas: [{ sku: process.env.SKU ?? 'P00001', cantidad: Number(process.env.CANTIDAD ?? 1) }],
  };
  const pedido = await pasarPedido(orden);
  console.log(`Pedido N° ${pedido.numero} ${pedido.estado} por $${pedido.totales.total}`);
  const { lineas } = await revisar(orden);
  for (const l of lineas) console.log(`${l.sku}: $${l.precio} (${l.origen.tipo}), quedan ${l.disponible ?? 'sin control de stock'} disponibles`);
}
