import type { Q } from '../comun/db.service';
import { diasEntre, hoyEnChile, instanteEnChile, sumarDias } from '../comun/fechas';
import { cantidadSinLote, lotesEnStock } from '../stock/lotes';
import { estimarSobrantes } from './calculo';
import { parametros } from '../parametros/parametros';

const clave = (productoId: string, sucursalId: string) => `${productoId}:${sucursalId}`;

/**
 * Lo que se vendió o se consumió de cada producto en cada sucursal en los últimos días (los que fija la empresa), descontando las
 * devoluciones. Ni las mermas ni los traslados son demanda.
 */
export async function salidasRecientes(q: Q, productoIds?: string[]) {
  const { salidasDias: historico } = await parametros(q);
  const filas = await q<{ producto_id: string; sucursal_id: string; salidas: string }>(
    `SELECT producto_id, sucursal_id, -sum(cantidad) AS salidas FROM movimientos_stock
      WHERE creado_en >= $1 AND tipo IN ('venta', 'devolucion', 'produccion_consumo') AND ($2::uuid[] IS NULL OR producto_id = ANY($2::uuid[]))
      GROUP BY producto_id, sucursal_id HAVING -sum(cantidad) > 0`,
    [instanteEnChile(sumarDias(hoyEnChile(), 1 - historico), 0), productoIds ?? null],
  );
  const salidas = new Map(filas.map((f) => [clave(f.producto_id, f.sucursal_id), Number(f.salidas)]));
  return { filas, historico, de: (productoId: string, sucursalId: string) => salidas.get(clave(productoId, sucursalId)) ?? 0 };
}

export interface LoteConVencimiento {
  id: string;
  codigo: string;
  vencimiento: string;
  /** Días que faltan; negativo si ya venció. Vence hoy: 0, y todavía se puede vender. */
  dias: number;
  /** Con cuántos días de anticipación avisa su producto. */
  diasAviso: number;
  producto: { id: string; sku: string; nombre: string; unidad: string };
  sucursal: { id: string; nombre: string };
  cantidad: number;
  salidaDiaria: number;
  /** Lo que no se alcanzará a vender antes de que venza. */
  sobrante: number;
  costo: number;
}

/** Los lotes con vencimiento que aún tienen stock, uno por sucursal, del que vence antes al que vence después. */
export async function lotesConVencimiento(q: Q, hoy: string, f: { sucursalId?: string; categoriaId?: string } = {}): Promise<LoteConVencimiento[]> {
  const filas = await q<{
    id: string; codigo: string; vencimiento: string; cantidad: string; producto_id: string; sku: string; producto: string; unidad: string; costo_promedio: string;
    dias_aviso_vencimiento: number; sucursal_id: string; sucursal: string; sin_lote: string;
  }>(
    `SELECT l.id, l.codigo, l.vencimiento::text AS vencimiento, s.cantidad, p.id AS producto_id, p.sku, p.nombre AS producto, p.unidad, p.costo_promedio,
            p.dias_aviso_vencimiento, su.id AS sucursal_id, su.nombre AS sucursal,
            st.cantidad - (SELECT sum(x.cantidad) FROM stock_lotes x WHERE x.producto_id = s.producto_id AND x.sucursal_id = s.sucursal_id) AS sin_lote
       FROM stock_lotes s
       JOIN lotes l ON l.tenant_id = s.tenant_id AND l.id = s.lote_id
       JOIN productos p ON p.id = s.producto_id
       JOIN sucursales su ON su.id = s.sucursal_id
       JOIN stock st ON st.producto_id = s.producto_id AND st.sucursal_id = s.sucursal_id
      WHERE s.cantidad > 0 AND l.vencimiento IS NOT NULL
        AND ($1::uuid IS NULL OR s.sucursal_id = $1) AND ($2::uuid IS NULL OR p.categoria_id = $2)
      ORDER BY l.vencimiento, p.nombre, l.codigo, su.nombre`,
    [f.sucursalId ?? null, f.categoriaId ?? null],
  );
  if (!filas.length) return [];
  const salidas = await salidasRecientes(q, [...new Set(filas.map((x) => x.producto_id))]);
  const lotes = filas.map((x) => ({
    id: x.id, codigo: x.codigo, vencimiento: x.vencimiento, dias: diasEntre(hoy, x.vencimiento), diasAviso: Number(x.dias_aviso_vencimiento),
    producto: { id: x.producto_id, sku: x.sku, nombre: x.producto, unidad: x.unidad }, sucursal: { id: x.sucursal_id, nombre: x.sucursal },
    cantidad: Number(x.cantidad), salidaDiaria: salidas.de(x.producto_id, x.sucursal_id) / salidas.historico, sobrante: 0, costo: Number(x.costo_promedio),
    sinLote: Number(x.sin_lote),
  }));
  const estantes = new Map<string, typeof lotes>();
  for (const l of lotes) {
    const k = clave(l.producto.id, l.sucursal.id);
    estantes.set(k, [...(estantes.get(k) ?? []), l]);
  }
  for (const juntos of estantes.values()) {
    const sobrantes = estimarSobrantes(juntos, juntos[0].sinLote, juntos[0].salidaDiaria, juntos[0].producto.unidad);
    juntos.forEach((l, i) => (l.sobrante = sobrantes[i]));
  }
  return lotes.map(({ sinLote: _, ...l }) => l);
}

/** Existencia de un producto por sucursal, separada en sus lotes (en el orden en que salen) y lo que está sin lote. */
export async function lotesPorSucursal(q: Q, productoId: string) {
  const hoy = hoyEnChile();
  const sucursales = await q<{ id: string; nombre: string; stock: string }>(
    `SELECT su.id, su.nombre, COALESCE(st.cantidad, 0) AS stock
       FROM sucursales su LEFT JOIN stock st ON st.sucursal_id = su.id AND st.producto_id = $1
      WHERE su.activa OR st.cantidad <> 0 ORDER BY su.activa DESC, su.creado_en`,
    [productoId],
  );
  const lotes = await lotesEnStock(q, { productoId });
  return sucursales.map((su) => {
    const suyos = lotes.filter((l) => l.sucursalId === su.id);
    const stock = Number(su.stock);
    return {
      id: su.id, nombre: su.nombre, stock, sinLote: cantidadSinLote(stock, suyos),
      lotes: suyos.map(({ id, codigo, vencimiento, cantidad }) => ({ id, codigo, vencimiento, cantidad, dias: vencimiento === null ? null : diasEntre(hoy, vencimiento) })),
    };
  });
}
