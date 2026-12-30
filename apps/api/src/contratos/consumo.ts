import { ConflictException } from '@nestjs/common';
import type { Q } from '../comun/db.service';
import { hoyEnChile } from '../comun/fechas';
import { redondear3 } from '../stock/movimientos';

/**
 * Lo reservado y lo consumido de los contratos marco. Todo cambio pasa por aquí: bloquea las líneas (siempre en orden de id),
 * anota el movimiento en `contrato_usos` y mueve los totales de la línea. Lo que se libera nunca pasa de lo que ese mismo
 * documento había tomado, así que una cadena completa de reservar, consumir y deshacer termina en cero.
 */

export interface LineaBloqueada {
  id: string;
  numero: number;
  producto: string;
  cantidad: number | null;
  reservado: number;
  consumido: number;
  alAgotar: 'precio_normal' | 'bloquear';
  vigente: boolean;
}

type DocumentoTipo = 'pedido' | 'venta' | 'orden_compra' | 'recepcion' | 'compra';
interface Uso {
  lineaId: string;
  tipo: DocumentoTipo;
  id: string;
  causaId?: string | null;
  reservado?: number;
  consumido?: number;
}

const disponibleDe = (l: LineaBloqueada) => (l.cantidad === null ? Infinity : Math.max(0, redondear3(l.cantidad - l.reservado - l.consumido)));

/** Bloquea las líneas y los contratos de ellas, y entrega su estado. El FOR UPDATE va en orden de id en todos los caminos. */
export async function bloquearLineas(q: Q, ids: string[]): Promise<Map<string, LineaBloqueada>> {
  if (!ids.length) return new Map();
  await q(`SELECT id FROM contrato_lineas WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [ids]);
  // Otra consulta: ve lo confirmado por quien tenía el bloqueo.
  const filas = await q<Record<string, any>>(
    `SELECT l.id, c.numero, p.nombre AS producto, l.cantidad, l.reservado, l.consumido, c.al_agotar,
            c.estado = 'vigente' AND $2::date BETWEEN c.desde AND c.hasta AS vigente
       FROM contrato_lineas l JOIN contratos c ON c.id = l.contrato_id JOIN productos p ON p.id = l.producto_id WHERE l.id = ANY($1::uuid[])`,
    [ids, hoyEnChile()],
  );
  return new Map(filas.map((f) => [f.id as string, {
    id: f.id, numero: Number(f.numero), producto: f.producto, cantidad: f.cantidad === null ? null : Number(f.cantidad),
    reservado: Number(f.reservado), consumido: Number(f.consumido), alAgotar: f.al_agotar, vigente: f.vigente,
  }]));
}

/** Anota un movimiento (con las líneas ya bloqueadas) y actualiza los totales, también en memoria. */
async function anotar(q: Q, tenantId: string, lineas: Map<string, LineaBloqueada>, u: Uso): Promise<void> {
  const reservado = redondear3(u.reservado ?? 0);
  const consumido = redondear3(u.consumido ?? 0);
  if (!reservado && !consumido) return;
  await q(
    `INSERT INTO contrato_usos (tenant_id, contrato_linea_id, documento_tipo, documento_id, causa_id, reservado, consumido) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [tenantId, u.lineaId, u.tipo, u.id, u.causaId ?? null, reservado, consumido],
  );
  await q(`UPDATE contrato_lineas SET reservado = reservado + $2, consumido = consumido + $3 WHERE id = $1`, [u.lineaId, reservado, consumido]);
  const l = lineas.get(u.lineaId);
  if (l) {
    l.reservado = redondear3(l.reservado + reservado);
    l.consumido = redondear3(l.consumido + consumido);
  }
}

/** Lo que un documento tiene tomado en cada línea de contrato. */
async function tomadoPor(q: Q, tipo: DocumentoTipo, documentoId: string) {
  const filas = await q<{ linea: string; reservado: string; consumido: string }>(
    `SELECT contrato_linea_id AS linea, sum(reservado) AS reservado, sum(consumido) AS consumido FROM contrato_usos
      WHERE documento_tipo = $1 AND documento_id = $2 GROUP BY 1`,
    [tipo, documentoId],
  );
  return new Map(filas.map((f) => [f.linea, { reservado: Number(f.reservado), consumido: Number(f.consumido) }]));
}

const noAlcanza = (l: LineaBloqueada, pedida: number, ayuda: string) =>
  new ConflictException({
    message: `El contrato N° ${l.numero} no alcanza para ${l.producto}: quedan ${disponibleDe(l).toLocaleString('es-CL')} y se necesitan ${pedida.toLocaleString('es-CL')}. ${ayuda}`,
    codigo: 'contrato_agotado',
  });

/**
 * Deja reservado lo que el documento debe tener reservado hoy (`debe`, por línea de contrato). Con `estricto`, lo que no
 * cabe rechaza la operación; sin él, se reserva lo que quede.
 */
async function ajustarReserva(
  q: Q, tenantId: string, tipo: 'pedido' | 'orden_compra', documentoId: string, debe: Map<string, number>,
  estricto: (l: LineaBloqueada) => boolean, exigirVigente: boolean,
): Promise<void> {
  const ids = await q<{ linea: string }>(`SELECT DISTINCT contrato_linea_id AS linea FROM contrato_usos WHERE documento_tipo = $1 AND documento_id = $2`, [tipo, documentoId]);
  const lineas = await bloquearLineas(q, [...new Set([...debe.keys(), ...ids.map((x) => x.linea)])]);
  const tomado = await tomadoPor(q, tipo, documentoId);
  for (const l of [...lineas.values()].sort((a, b) => a.id.localeCompare(b.id))) {
    const quiere = Math.max(0, debe.get(l.id) ?? 0);
    let delta = redondear3(quiere - (tomado.get(l.id)?.reservado ?? 0));
    if (delta > 0) {
      if (exigirVigente && !l.vigente) throw new ConflictException(`El contrato N° ${l.numero} ya no está vigente: guarda de nuevo el documento para recalcular sus precios`);
      if (delta > disponibleDe(l)) {
        if (estricto(l)) throw noAlcanza(l, delta, 'Guarda de nuevo el documento para recalcularlo');
        delta = disponibleDe(l);
      }
    }
    await anotar(q, tenantId, lineas, { lineaId: l.id, tipo, id: documentoId, reservado: delta });
  }
}

/**
 * Un pedido confirmado reserva lo que falta facturar; uno cerrado, lo entregado sin facturar; en borrador o anulado, nada.
 * `confirmando`: al confirmar, todo debe caber y el contrato estar vigente; después se reserva lo que quede.
 */
export async function ajustarPedido(q: Q, tenantId: string, pedidoId: string, confirmando = false): Promise<void> {
  const filas = await q<{ linea: string; debe: string }>(
    `SELECT l.contrato_linea_id AS linea,
            sum(CASE p.estado WHEN 'confirmado' THEN l.cantidad - l.facturada WHEN 'cerrado' THEN GREATEST(l.despachada - l.facturada, 0) ELSE 0 END) AS debe
       FROM pedido_lineas l JOIN pedidos p ON p.id = l.pedido_id WHERE p.id = $1 AND l.contrato_linea_id IS NOT NULL GROUP BY 1`,
    [pedidoId],
  );
  await ajustarReserva(q, tenantId, 'pedido', pedidoId, new Map(filas.map((f) => [f.linea, Number(f.debe)])), () => confirmando, confirmando);
}

/** Una orden aprobada reserva lo que falta recibir. Al aprobar, con `bloquear` todo debe caber. */
export async function ajustarOrden(q: Q, tenantId: string, ordenId: string, aprobando = false): Promise<void> {
  const filas = await q<{ linea: string; debe: string }>(
    `SELECT l.contrato_linea_id AS linea, sum(CASE WHEN o.estado IN ('aprobada', 'recibida_parcial') THEN GREATEST(l.cantidad - l.recibida, 0) ELSE 0 END) AS debe
       FROM orden_compra_lineas l JOIN ordenes_compra o ON o.id = l.orden_compra_id WHERE o.id = $1 AND l.contrato_linea_id IS NOT NULL GROUP BY 1`,
    [ordenId],
  );
  await ajustarReserva(q, tenantId, 'orden_compra', ordenId, new Map(filas.map((f) => [f.linea, Number(f.debe)])), (l) => aprobando && l.alAgotar === 'bloquear', false);
}

/**
 * Lo vendido a precio de contrato. Lo que viene de un pedido libera su reserva y pasa a consumido; lo demás (la caja) se toma
 * ahora. Nunca pasa del tope, salvo `sinTope` (una venta sin conexión, que ya ocurrió): entonces devuelve true si se pasó.
 */
export async function consumirVenta(q: Q, tenantId: string, ventaId: string, o: { sinTope?: (lineaId: string) => boolean } = {}): Promise<boolean> {
  const filas = await q<{ linea: string; pedido_id: string | null; cantidad: string }>(
    `SELECT contrato_linea_id AS linea, pedido_id, sum(cantidad) AS cantidad FROM venta_lineas
      WHERE venta_id = $1 AND contrato_linea_id IS NOT NULL GROUP BY 1, 2 ORDER BY 1, 2`,
    [ventaId],
  );
  if (!filas.length) return false;
  const lineas = await bloquearLineas(q, filas.map((f) => f.linea));
  let pasada = false;
  for (const f of filas) {
    const l = lineas.get(f.linea)!;
    let cantidad = Number(f.cantidad);
    const reservado = f.pedido_id ? ((await tomadoPor(q, 'pedido', f.pedido_id)).get(f.linea)?.reservado ?? 0) : 0;
    const libera = Math.max(0, Math.min(cantidad, reservado));
    if (libera) await anotar(q, tenantId, lineas, { lineaId: f.linea, tipo: 'pedido', id: f.pedido_id!, causaId: ventaId, reservado: -libera });
    const sinReserva = redondear3(cantidad - libera);
    // Sin pedido (la caja), el contrato tiene que seguir vigente.
    if (!f.pedido_id && !o.sinTope && !l.vigente) throw new ConflictException(`El contrato N° ${l.numero} ya no está vigente: vuelve a armar la venta`);
    // Ya cuenta lo que se acaba de liberar.
    const libre = disponibleDe(l);
    if (cantidad > libre + 1e-9 && sinReserva > 0) {
      if (!o.sinTope) throw noAlcanza(l, sinReserva, f.pedido_id ? 'Otro documento usó lo que quedaba' : 'Vuelve a armar la venta');
      // La venta ya ocurrió: con precio igual al normal se cuenta hasta el tope; a precio de contrato, todo, y queda por revisar.
      if (o.sinTope(f.linea)) pasada = true;
      else cantidad = libre;
    }
    await anotar(q, tenantId, lineas, { lineaId: f.linea, tipo: 'venta', id: ventaId, consumido: cantidad });
  }
  return pasada;
}

/** Una devolución (nota de crédito) libera lo consumido por las líneas que vuelven. */
export async function devolverVenta(q: Q, tenantId: string, ventaId: string, devolucionId: string, devueltas: { lineaId: string | null; cantidad: number }[]): Promise<void> {
  const porLinea = new Map<string, number>();
  for (const d of devueltas) if (d.lineaId) porLinea.set(d.lineaId, redondear3((porLinea.get(d.lineaId) ?? 0) + d.cantidad));
  if (!porLinea.size) return;
  const lineas = await bloquearLineas(q, [...porLinea.keys()]);
  const tomado = await tomadoPor(q, 'venta', ventaId);
  for (const [lineaId, cantidad] of [...porLinea].sort(([a], [b]) => a.localeCompare(b))) {
    const libera = Math.max(0, Math.min(cantidad, tomado.get(lineaId)?.consumido ?? 0));
    await anotar(q, tenantId, lineas, { lineaId, tipo: 'venta', id: ventaId, causaId: devolucionId, consumido: -libera });
  }
}

/**
 * Lo recibido de una orden, por una recepción o por la factura que la ingresa: libera la reserva de la orden y lo consume.
 * La mercadería ya llegó, así que no se rechaza: lo que pase del tope no se cuenta. Va antes de `ajustarOrden`.
 */
export async function recibirDeOrden(q: Q, tenantId: string, ordenId: string, documento: { tipo: 'recepcion' | 'compra'; id: string }, recibido: { productoId: string; cantidad: number }[]): Promise<void> {
  const deOrden = await q<{ linea: string; producto_id: string }>(
    `SELECT DISTINCT contrato_linea_id AS linea, producto_id FROM orden_compra_lineas WHERE orden_compra_id = $1 AND contrato_linea_id IS NOT NULL`,
    [ordenId],
  );
  if (!deOrden.length) return;
  const lineas = await bloquearLineas(q, deOrden.map((x) => x.linea));
  const reserva = await tomadoPor(q, 'orden_compra', ordenId);
  for (const x of [...deOrden].sort((a, b) => a.linea.localeCompare(b.linea))) {
    const cantidad = redondear3(recibido.filter((r) => r.productoId === x.producto_id).reduce((t, r) => t + r.cantidad, 0));
    if (!cantidad) continue;
    const libera = Math.max(0, Math.min(cantidad, reserva.get(x.linea)?.reservado ?? 0));
    await anotar(q, tenantId, lineas, { lineaId: x.linea, tipo: 'orden_compra', id: ordenId, causaId: documento.id, reservado: -libera });
    await anotar(q, tenantId, lineas, { lineaId: x.linea, tipo: documento.tipo, id: documento.id, consumido: Math.min(cantidad, disponibleDe(lineas.get(x.linea)!)) });
  }
}

/** Anular una compra libera lo que ella consumió. */
export async function anularCompraDeContrato(q: Q, tenantId: string, compraId: string): Promise<void> {
  const ids = await q<{ linea: string }>(`SELECT DISTINCT contrato_linea_id AS linea FROM contrato_usos WHERE documento_tipo = 'compra' AND documento_id = $1`, [compraId]);
  if (!ids.length) return;
  const lineas = await bloquearLineas(q, ids.map((x) => x.linea));
  const tomado = await tomadoPor(q, 'compra', compraId);
  for (const [lineaId, t] of [...tomado].sort(([a], [b]) => a.localeCompare(b))) {
    await anotar(q, tenantId, lineas, { lineaId, tipo: 'compra', id: compraId, causaId: compraId, consumido: -t.consumido });
  }
}

/**
 * Lo que se devuelve a un proveedor deja de contar. Con la compra de origen, se libera de ella (o de las recepciones de su
 * orden); sin ella, de lo más reciente que ese proveedor entregó con contrato.
 */
export async function devolverAProveedor(
  q: Q, tenantId: string, devolucionId: string, proveedorId: string, compraId: string | null, devueltas: { productoId: string; cantidad: number }[],
): Promise<void> {
  const usos = await q<{ linea: string; tipo: 'recepcion' | 'compra'; id: string; producto_id: string }>(
    `SELECT u.contrato_linea_id AS linea, u.documento_tipo AS tipo, u.documento_id AS id, l.producto_id
       FROM contrato_usos u JOIN contrato_lineas l ON l.id = u.contrato_linea_id JOIN contratos c ON c.id = l.contrato_id
      WHERE c.tipo = 'compra' AND c.proveedor_id = $1 AND l.producto_id = ANY($2::uuid[]) AND u.documento_tipo IN ('recepcion', 'compra')
        AND ($3::uuid IS NULL OR (u.documento_tipo = 'compra' AND u.documento_id = $3)
             OR (u.documento_tipo = 'recepcion' AND u.documento_id IN
                   (SELECT r.id FROM recepciones r JOIN compras co ON co.orden_compra_id = r.orden_compra_id WHERE co.id = $3)))
      GROUP BY 1, 2, 3, 4 HAVING sum(u.consumido) > 0 ORDER BY max(u.id) DESC`,
    [proveedorId, devueltas.map((d) => d.productoId), compraId],
  );
  if (!usos.length) return;
  const lineas = await bloquearLineas(q, [...new Set(usos.map((u) => u.linea))]);
  const falta = new Map<string, number>();
  for (const d of devueltas) falta.set(d.productoId, redondear3((falta.get(d.productoId) ?? 0) + d.cantidad));
  for (const u of usos) {
    const queda = falta.get(u.producto_id) ?? 0;
    if (queda <= 0) continue;
    const libera = Math.min(queda, (await tomadoPor(q, u.tipo, u.id)).get(u.linea)?.consumido ?? 0);
    if (libera <= 0) continue;
    await anotar(q, tenantId, lineas, { lineaId: u.linea, tipo: u.tipo, id: u.id, causaId: devolucionId, consumido: -libera });
    falta.set(u.producto_id, redondear3(queda - libera));
  }
}

/** La mercadería no se devolvió al final: vuelve a contar lo que la devolución había liberado. */
export async function anularDevolucionProveedor(q: Q, tenantId: string, devolucionId: string): Promise<void> {
  const usos = await q<{ linea: string; tipo: 'recepcion' | 'compra'; id: string; consumido: string }>(
    `SELECT contrato_linea_id AS linea, documento_tipo AS tipo, documento_id AS id, sum(consumido) AS consumido FROM contrato_usos
      WHERE causa_id = $1 GROUP BY 1, 2, 3 ORDER BY 1, 3`,
    [devolucionId],
  );
  if (!usos.length) return;
  const lineas = await bloquearLineas(q, [...new Set(usos.map((u) => u.linea))]);
  for (const u of usos) {
    await anotar(q, tenantId, lineas, {
      lineaId: u.linea, tipo: u.tipo, id: u.id, causaId: devolucionId, consumido: Math.min(-Number(u.consumido), disponibleDe(lineas.get(u.linea)!)),
    });
  }
}
