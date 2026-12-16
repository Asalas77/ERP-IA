import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { calcularTotales, unidadAdmiteDecimales } from '@erpia/dominio';
import { z } from 'zod';
import { Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { tienePermiso } from '../permisos/catalogo';
import { OpcionElegida, resolverModificadores } from '../restaurante/restaurante';

export const LineaSchema = z.object({
  productoId: z.string().uuid(),
  cantidad: z.number().positive().max(1_000_000),
  descuentoPorcentaje: z.number().min(0).max(100).default(0),
  /** Opciones de los grupos de modificadores del producto (restaurante). */
  modificadores: z.array(z.string().uuid()).max(20).default([]),
  /** Nota para la cocina ("bien cocido"). */
  nota: z.string().trim().max(140).optional(),
});
export type LineaEntrada = z.infer<typeof LineaSchema>;

interface FilaProductoLinea {
  id: string;
  nombre: string;
  tipo: string;
  unidad: string;
  precio: string;
  exento: boolean;
  activo: boolean;
  estacion: 'cocina' | 'bar' | null;
}

export interface LineaPreparada extends LineaEntrada {
  producto: FilaProductoLinea;
  /** Precio unitario con IVA, con los extras de los modificadores (o el de la cotización). */
  precio: number;
  descripcion: string;
  opciones: OpcionElegida[];
}

/** Precio y descuento ofrecidos en una cotización, por producto: se respetan al venderla. */
export type PreciosCotizados = Map<string, { precio: number; descuentoPorcentaje: number }>;

/**
 * Prepara las líneas de una venta o cotización con los precios de la base (nunca con los del POS), los
 * modificadores validados y la regla de unidades enteras, y revisa los permisos de descuento.
 */
export async function prepararLineas(q: Q, s: Sesion, entrada: LineaEntrada[], cotizados?: PreciosCotizados): Promise<LineaPreparada[]> {
  const ids = [...new Set(entrada.map((l) => l.productoId))];
  const productos = new Map(
    (
      await q<FilaProductoLinea>(
        `SELECT p.id, p.nombre, p.tipo, p.unidad, p.precio, p.exento, p.activo, c.estacion
           FROM productos p LEFT JOIN categorias c ON c.id = p.categoria_id WHERE p.id = ANY($1::uuid[])`,
        [ids],
      )
    ).map((p) => [p.id, p]),
  );
  const lineas: LineaPreparada[] = [];
  for (const l of entrada) {
    const p = productos.get(l.productoId);
    if (!p) throw new BadRequestException('Uno de los productos no existe');
    if (!p.activo) throw new BadRequestException(`${p.nombre} está inactivo`);
    if (!unidadAdmiteDecimales(p.unidad) && !Number.isInteger(l.cantidad)) {
      throw new BadRequestException(`${p.nombre} se vende por unidades: la cantidad debe ser entera`);
    }
    const opciones = await resolverModificadores(q, p, l.modificadores);
    const cotizado = cotizados?.get(p.id);
    const precio = cotizado && !opciones.length ? cotizado.precio : Number(p.precio) + opciones.reduce((t, o) => t + o.precioExtra, 0);
    const descripcion = opciones.length ? `${p.nombre} (${opciones.map((o) => o.nombre).join(', ')})` : p.nombre;
    lineas.push({ ...l, producto: p, precio, descripcion: descripcion.slice(0, 200), opciones });
  }

  const [empresa] = await q<{ tope_descuento: string }>(`SELECT tope_descuento FROM tenants WHERE id = $1`, [s.tenantId]);
  const tope = Number(empresa.tope_descuento);
  // El descuento ofrecido en una cotización vigente ya lo autorizó quien la hizo.
  const propios = lineas.filter((l) => l.descuentoPorcentaje > (cotizados?.get(l.productoId)?.descuentoPorcentaje ?? 0));
  const maximo = Math.max(0, ...propios.map((l) => l.descuentoPorcentaje));
  if (maximo > 0 && !tienePermiso(s, 'descuentos.aplicar')) throw new ForbiddenException('No tienes permiso para aplicar descuentos');
  if (maximo > tope && !tienePermiso(s, 'descuentos.sobre_tope')) {
    throw new ForbiddenException(`El descuento supera el tope de ${tope} %: debe aplicarlo un encargado`);
  }
  return lineas;
}

export const totalesDe = (lineas: LineaPreparada[], modo: 'boleta' | 'factura') =>
  calcularTotales(
    lineas.map((l) => ({ cantidad: l.cantidad, precioUnitario: l.precio, descuentoPorcentaje: l.descuentoPorcentaje, exento: l.producto.exento })),
    modo,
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
