import type { Q } from '../comun/db.service';

/** Lo que comparten las solicitudes, las cotizaciones y su PDF. */
export const UNIDAD_LINEA = `l.*, p.sku, p.nombre AS producto_nombre, p.unidad`;

export const productoDe = (l: Record<string, any>) =>
  l.producto_id ? { id: l.producto_id as string, sku: l.sku as string, nombre: l.producto_nombre as string, unidad: l.unidad as string } : null;

/** Lo que se le pide cotizar a un proveedor: sin los demás invitados ni precios de nadie. */
export async function datosParaProveedor(q: Q, cotizacionId: string, proveedorId: string) {
  const [c] = await q<Record<string, any>>(
    `SELECT c.numero, c.estado, c.limite::text AS limite, c.nota, c.creada_en, su.nombre AS sucursal, su.direccion AS sucursal_direccion,
            p.id AS proveedor_id, p.razon_social, p.rut, p.dv, p.email, p.giro, p.direccion, p.comuna, p.contacto
       FROM cotizaciones_compra c JOIN sucursales su ON su.id = c.sucursal_id
       JOIN cotizacion_compra_proveedores i ON i.cotizacion_id = c.id AND i.proveedor_id = $2 JOIN proveedores p ON p.id = i.proveedor_id
      WHERE c.id = $1`,
    [cotizacionId, proveedorId],
  );
  if (!c) return null;
  const lineas = await q<Record<string, any>>(
    `SELECT ${UNIDAD_LINEA} FROM cotizacion_compra_lineas l LEFT JOIN productos p ON p.id = l.producto_id WHERE l.cotizacion_id = $1 ORDER BY l.linea`,
    [cotizacionId],
  );
  return { ...c, lineas: lineas.map((l) => ({ sku: (l.sku as string | null) ?? '', descripcion: l.descripcion as string, unidad: (l.unidad as string | null) ?? '', cantidad: Number(l.cantidad) })) } as Record<string, any> & {
    lineas: { sku: string; descripcion: string; unidad: string; cantidad: number }[];
  };
}
export type ParaProveedor = NonNullable<Awaited<ReturnType<typeof datosParaProveedor>>>;
