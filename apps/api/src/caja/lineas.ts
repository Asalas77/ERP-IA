import { exigirPermiso } from '../autorizaciones/exigir';
import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { calcularTotales, ImpuestoLinea, ModoPrecio, preciar, redondear, unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { tienePermiso } from '../permisos/catalogo';
import { cargarContextoPrecios } from '../precios/contexto';
import { SeriesSchema } from '../stock/series';
import { OpcionElegida, resolverModificadores } from '../restaurante/restaurante';

export const LineaSchema = z.object({
  productoId: z.string().uuid(),
  cantidad: z.number().positive().max(1_000_000),
  /** Descuento manual. No se suma a una promoción: en cada línea queda el que más rebaja. */
  descuentoPorcentaje: z.number().min(0).max(100).default(0),
  /** Opciones de los grupos de modificadores del producto (restaurante). */
  modificadores: z.array(z.string().uuid()).max(20).default([]),
  /** Nota para la cocina ("bien cocido"). */
  nota: z.string().trim().max(140).optional(),
  /** Un número por unidad, si el producto los lleva. Solo se usan al vender. */
  series: SeriesSchema.default([]),
});
export type LineaEntrada = Omit<z.infer<typeof LineaSchema>, 'series'> & {
  series?: string[];
  /** Precio unitario con IVA ya acordado fuera de la app (una tienda en línea, por la API): reemplaza a la lista y a las promociones. */
  precioAcordado?: number;
};

interface FilaProductoLinea {
  id: string;
  nombre: string;
  tipo: string;
  unidad: string;
  categoria_id: string | null;
  precio: string;
  exento: boolean;
  activo: boolean;
  estacion: 'cocina' | 'bar' | null;
  garantia: boolean;
}

export interface LineaPreparada extends LineaEntrada {
  producto: FilaProductoLinea;
  /** Precio unitario con IVA que se cobra: lista, tramo por cantidad y extras (o el de la cotización), antes del descuento. */
  precio: number;
  /** Precio de góndola con los extras, para saber cuánto cambió la lista. */
  precioBase: number;
  listaId: string | null;
  promocion: { id: string; nombre: string } | null;
  /** Descuento de la promoción en pesos, para toda la línea. Si es mayor que cero, `descuentoPorcentaje` es cero. */
  descuentoPromocion: number;
  descripcion: string;
  opciones: OpcionElegida[];
  /** Impuesto adicional, si el cliente compra para revender: solo se cobra en una factura. */
  impuesto: ImpuestoLinea | null;
}

/** Lo ofrecido en una cotización, por producto: se respeta al venderla. */
export type PreciosCotizados = Map<string, { precio: number; descuentoPorcentaje: number; listaId?: string | null; promocion?: { id: string; nombre: string } | null }>;

export interface OpcionesLineas {
  /** Sucursal donde se vende: decide la lista de precios y las promociones. */
  sucursalId: string;
  clienteId?: string | null;
  cotizados?: PreciosCotizados;
  /** 'unitario' en cotizaciones y pedidos: la promoción queda dentro del precio o del porcentaje de cada línea. */
  modo?: ModoPrecio;
  /** La operación, si ya tiene identificador: una autorización de descuento vale solo para ella. */
  referencia?: string;
}

/**
 * Prepara las líneas de una venta, cotización o pedido con los precios de la base (nunca con los del POS): lista de
 * precios, precio por cantidad y promociones. Valida los modificadores y la regla de unidades enteras, y revisa los
 * permisos del descuento manual (el de una promoción no los necesita).
 */
export async function prepararLineas(q: Q, s: Sesion, entrada: LineaEntrada[], o: OpcionesLineas): Promise<LineaPreparada[]> {
  const ids = [...new Set(entrada.map((l) => l.productoId))];
  const productos = new Map(
    (
      await q<FilaProductoLinea>(
        `SELECT p.id, p.nombre, p.tipo, p.unidad, p.categoria_id, p.precio, p.exento, p.activo, c.estacion, p.es_envase AND t.garantia_envases AS garantia
           FROM productos p JOIN tenants t ON t.id = p.tenant_id LEFT JOIN categorias c ON c.id = p.categoria_id WHERE p.id = ANY($1::uuid[])`,
        [ids],
      )
    ).map((p) => [p.id, p]),
  );
  const validadas: { entrada: LineaEntrada; producto: FilaProductoLinea; opciones: OpcionElegida[]; descripcion: string }[] = [];
  for (const l of entrada) {
    const p = productos.get(l.productoId);
    if (!p) throw new BadRequestException('Uno de los productos no existe');
    if (!p.activo) throw new BadRequestException(`${p.nombre} está inactivo`);
    // La venta ya separó los suyos: aquí llega solo desde una cotización o un pedido.
    if (p.garantia) throw new BadRequestException(`${p.nombre} es un envase en garantía: se cobra en la caja al vender, no en una cotización ni un pedido`);
    if (!unidadAdmiteDecimales(p.unidad) && !Number.isInteger(l.cantidad)) {
      throw new BadRequestException(`${p.nombre} se vende por unidades: la cantidad debe ser entera`);
    }
    const opciones = await resolverModificadores(q, p, l.modificadores);
    const descripcion = opciones.length ? `${p.nombre} (${opciones.map((x) => x.nombre).join(', ')})` : p.nombre;
    validadas.push({ entrada: l, producto: p, opciones, descripcion: descripcion.slice(0, 200) });
  }

  const cotizada = (v: (typeof validadas)[number]) => (v.opciones.length ? undefined : o.cotizados?.get(v.producto.id));
  const contexto = await cargarContextoPrecios(q, { sucursalId: o.sucursalId, clienteId: o.clienteId, productoIds: ids });
  const porPreciar = validadas.map((v) => ({
    productoId: v.producto.id, categoriaId: v.producto.categoria_id, precio: Number(v.producto.precio),
    extras: v.opciones.reduce((t, x) => t + x.precioExtra, 0), cantidad: v.entrada.cantidad, porUnidad: !unidadAdmiteDecimales(v.producto.unidad),
    descuentoPorcentaje: v.entrada.descuentoPorcentaje, precioOfrecido: cotizada(v)?.precio,
  }));
  const acordado = (i: number) => validadas[i].entrada.precioAcordado;
  const precios = preciar(porPreciar.map((l, i) => ({ ...l, precioOfrecido: acordado(i) ?? l.precioOfrecido })), contexto, o.modo);
  const lineas = validadas.map((v, i): LineaPreparada => {
    const { precioUnitario, precioBase, listaId, promocion, descuentoPromocion, descuentoPorcentaje } = precios[i];
    const ofrecida = acordado(i) === undefined ? cotizada(v) : undefined;
    return {
      ...v.entrada, producto: v.producto, opciones: v.opciones, descripcion: v.descripcion, precio: precioUnitario, precioBase, descuentoPromocion, descuentoPorcentaje,
      impuesto: contexto.impuestos?.[v.producto.id] ?? null,
      // Una venta de cotización conserva de qué lista y promoción salió el precio ofrecido.
      listaId: ofrecida ? (ofrecida.listaId ?? null) : listaId,
      promocion: ofrecida ? (ofrecida.promocion ?? null) : promocion,
    };
  });

  const [empresa] = await q<{ tope_descuento: string }>(`SELECT tope_descuento FROM tenants WHERE id = $1`, [s.tenantId]);
  const tope = Number(empresa.tope_descuento);
  // El descuento manual que se pidió, aunque una promoción mejor lo haya reemplazado. El ofrecido en una cotización vigente
  // ya lo autorizó quien la hizo.
  const propios = entrada.filter((l) => l.precioAcordado === undefined && l.descuentoPorcentaje > (o.cotizados?.get(l.productoId)?.descuentoPorcentaje ?? 0));
  let maximo = Math.max(0, ...propios.map((l) => l.descuentoPorcentaje));
  if (entrada.some((l) => l.precioAcordado !== undefined)) {
    // Un precio acordado bajo el que rige es un descuento, con las mismas reglas.
    const vigentes = preciar(porPreciar.map((l, i) => (acordado(i) === undefined ? l : { ...l, descuentoPorcentaje: 0 })), contexto, o.modo);
    const pagan = (p: (typeof vigentes)[number], cantidad: number) => redondear(cantidad * p.precioUnitario) * (1 - p.descuentoPorcentaje / 100) - p.descuentoPromocion;
    entrada.forEach((l, i) => {
      if (l.precioAcordado === undefined) return;
      const [cobrado, vigente] = [pagan(precios[i], l.cantidad), pagan(vigentes[i], l.cantidad)];
      if (vigente > 0 && cobrado < vigente) maximo = Math.max(maximo, Math.round((1 - cobrado / vigente) * 10_000) / 100);
    });
  }
  if (maximo > 0 && !tienePermiso(s, 'descuentos.aplicar')) throw new ForbiddenException('No tienes permiso para aplicar descuentos');
  if (maximo > tope) {
    await exigirPermiso(q, s, 'descuentos.sobre_tope', {
      valor: maximo, referencia: o.referencia ?? null, mensaje: `El descuento supera el tope de ${tope} %: debe autorizarlo un encargado`,
    });
  }
  return lineas;
}

export const totalesDe = (lineas: LineaPreparada[], modo: 'boleta' | 'factura', iva: number) =>
  calcularTotales(
    lineas.map((l) => ({
      cantidad: l.cantidad, precioUnitario: l.precio, descuentoPorcentaje: l.descuentoPorcentaje, descuentoMonto: l.descuentoPromocion, exento: l.producto.exento, impuesto: l.impuesto,
    })),
    modo,
    iva,
  );

/** Revisa que el cliente exista y, para facturar, que tenga giro, dirección y comuna. */
export async function validarCliente(q: Q, tipoDocumento: 'boleta' | 'factura', clienteId: string | undefined | null) {
  if (tipoDocumento === 'factura' && !clienteId) throw new BadRequestException('Para emitir una factura, elige el cliente');
  if (!clienteId) return;
  const [cliente] = await q<{ giro: string | null; direccion: string | null; comuna: string | null; extranjero: boolean }>(
    `SELECT giro, direccion, comuna, extranjero FROM clientes WHERE id = $1`,
    [clienteId],
  );
  if (!cliente) throw new BadRequestException('El cliente no existe');
  // Hito C7.2: un cliente extranjero no tiene RUT: se le factura con una factura de exportación.
  if (tipoDocumento === 'factura' && cliente.extranjero) throw new BadRequestException('Un cliente extranjero no recibe facturas chilenas: emite una factura de exportación');
  if (tipoDocumento === 'factura' && !(cliente.giro && cliente.direccion && cliente.comuna)) {
    throw new BadRequestException('Para facturar, el cliente necesita giro, dirección y comuna');
  }
}

/** Siguiente valor de un correlativo de la empresa, en la misma transacción. */
export async function siguiente(q: Q, tenantId: string, nombre: string): Promise<number> {
  const [{ valor }] = await q<{ valor: string }>(
    `INSERT INTO correlativos (tenant_id, nombre, valor) VALUES ($1, $2, 1)
     ON CONFLICT (tenant_id, nombre) DO UPDATE SET valor = correlativos.valor + 1 RETURNING valor`,
    [tenantId, nombre],
  );
  return Number(valor);
}
