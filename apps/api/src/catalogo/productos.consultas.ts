import { ConflictException } from '@nestjs/common';
import { Q } from '../comun/db.service';

export interface FilaProducto {
  id: string;
  sku: string;
  nombre: string;
  descripcion: string | null;
  categoria_id: string | null;
  tipo: 'simple' | 'pesable' | 'servicio' | 'pack';
  unidad: 'UN' | 'KG' | 'MT' | 'LT';
  precio: string;
  costo_promedio: string;
  exento: boolean;
  codigo_impuesto_adicional: number | null;
  es_alcohol: boolean;
  envase_id: string | null;
  es_envase: boolean;
  pack_de: string | null;
  pack_cantidad: string | null;
  stock_minimo: string;
  ubicacion: string | null;
  activo: boolean;
  control_lotes: boolean;
  dias_aviso_vencimiento: number;
  vida_util_dias: number | null;
  control_series: boolean;
  garantia_meses: number | null;
  foto_id: string | null;
}

export const CODIGO_BARRA = /^[0-9A-Za-z.-]{1,40}$/;

/** Siguiente SKU automático de la empresa: P00001, P00002... */
export async function siguienteSku(q: Q): Promise<number> {
  const [{ n }] = await q<{ n: number }>(
    `SELECT COALESCE(max(substring(sku from '^P(\\d{1,9})$')::int), 0) + 1 AS n FROM productos WHERE sku ~ '^P\\d{1,9}$'`,
  );
  return Number(n);
}

export const formatearSku = (n: number) => `P${String(n).padStart(5, '0')}`;

/** Falla si algún código ya pertenece a otro producto. */
export async function verificarCodigosLibres(q: Q, codigos: string[], productoId: string | null): Promise<void> {
  if (!codigos.length) return;
  const ocupados = await q<{ codigo: string; nombre: string }>(
    `SELECT cb.codigo, p.nombre FROM codigos_barra cb JOIN productos p ON p.id = cb.producto_id
      WHERE cb.codigo = ANY($1::text[]) AND ($2::uuid IS NULL OR cb.producto_id <> $2::uuid)`,
    [codigos, productoId],
  );
  if (ocupados.length) {
    throw new ConflictException(`El código ${ocupados[0].codigo} ya es del producto "${ocupados[0].nombre}"`);
  }
}

export async function agregarCodigos(q: Q, tenantId: string, productoId: string, codigos: string[]): Promise<void> {
  if (!codigos.length) return;
  await q(
    `INSERT INTO codigos_barra (tenant_id, codigo, producto_id)
     SELECT $1, c, $2 FROM unnest($3::text[]) AS c
     ON CONFLICT (tenant_id, codigo) DO NOTHING`,
    [tenantId, productoId, codigos],
  );
}
