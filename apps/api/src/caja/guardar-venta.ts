import type { ImpuestoLinea } from '@erpia/dominio';
import { Q } from '../comun/db.service';
import type { Pago } from './pagos';

/** Una línea vendida, con lo que se cobró por ella. */
export interface LineaVendida {
  productoId: string;
  descripcion: string;
  cantidad: number;
  precio: number;
  descuentoPorcentaje: number;
  descuento: number;
  total: number;
  exento: boolean;
  modificadores: { id: string; nombre: string; precioExtra: number }[];
  nota: string | null;
  precioBase: number;
  listaId: string | null;
  promocion: { id: string; nombre: string } | null;
  descuentoPromocion: number;
  /** Los números de serie entregados. */
  series: string[];
  /** Impuesto adicional que se cobró, solo en una factura. */
  impuesto?: ImpuestoLinea | null;
  contratoLineaId?: string | null;
}

export async function guardarLineas(q: Q, tenantId: string, ventaId: string, lineas: LineaVendida[]) {
  await q(
    `INSERT INTO venta_lineas (tenant_id, venta_id, linea, producto_id, descripcion, cantidad, precio_unitario, descuento_porcentaje, descuento, total, exento, modificadores, nota,
                               precio_base, lista_precio_id, promocion_id, promocion_nombre, descuento_promocion, series, codigo_impuesto, tasa_impuesto, contrato_linea_id)
     SELECT $1, $2, x.linea, x.producto_id, x.descripcion, x.cantidad, x.precio, x.pct, x.descuento, x.total, x.exento, x.modificadores, x.nota,
            x.precio_base, x.lista_id, x.promocion_id, x.promocion_nombre, x.descuento_promocion, ARRAY(SELECT jsonb_array_elements_text(x.series)), x.codigo_impuesto, x.tasa_impuesto, x.contrato_linea_id
       FROM jsonb_to_recordset($3::jsonb)
         AS x(linea int, producto_id uuid, descripcion text, cantidad numeric, precio bigint, pct numeric, descuento bigint, total bigint, exento boolean,
              modificadores jsonb, nota text, precio_base bigint, lista_id uuid, promocion_id uuid, promocion_nombre text, descuento_promocion bigint, series jsonb,
              codigo_impuesto int, tasa_impuesto numeric, contrato_linea_id uuid)`,
    [
      tenantId, ventaId,
      JSON.stringify(
        lineas.map((l, i) => ({
          contrato_linea_id: l.contratoLineaId ?? null,
          linea: i + 1, producto_id: l.productoId, descripcion: l.descripcion, cantidad: l.cantidad, precio: l.precio, pct: l.descuentoPorcentaje, descuento: l.descuento,
          total: l.total, exento: l.exento, modificadores: l.modificadores, nota: l.nota, precio_base: l.precioBase, lista_id: l.listaId,
          promocion_id: l.promocion?.id ?? null, promocion_nombre: l.promocion?.nombre ?? null, descuento_promocion: l.descuentoPromocion, series: l.series,
          codigo_impuesto: l.impuesto?.codigo ?? null, tasa_impuesto: l.impuesto?.tasa ?? null,
        })),
      ),
    ],
  );
}

export async function guardarPagos(q: Q, tenantId: string, ventaId: string, pagos: Pago[]) {
  for (const p of pagos) {
    const recibido = p.medio === 'efectivo' ? (p.recibido ?? p.monto) : null;
    await q(`INSERT INTO pagos (tenant_id, venta_id, medio, monto, recibido, vuelto, referencia) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
      tenantId, ventaId, p.medio, p.monto, recibido, recibido === null ? null : recibido - p.monto, p.referencia ?? null,
    ]);
  }
}
