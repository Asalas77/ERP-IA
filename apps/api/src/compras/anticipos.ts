import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { type AuditoriaService } from '../auditoria/auditoria.service';
import { siguiente } from '../caja/lineas';
import { notaDeUso, repartirAnticipos } from '../comun/anticipos';
import type { Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { pesos } from '../comun/pesos';
import { contabilizar } from '../contabilidad/automaticos';

/**
 * Anticipos a proveedores, el espejo del saldo a favor de los clientes: lo que se pagó sin documento
 * (`pagos_proveedores.anticipo`). Un «uso» lo gasta, aplicándolo a documentos por pagar o recibiendo el dinero de vuelta.
 */

/** Lo que queda por usar del anticipo de un pago `px`. */
export const DISPONIBLE_PAGO_SQL = `
  CASE WHEN px.anticipo = 0 OR px.estado <> 'vigente' THEN 0
       ELSE px.anticipo - COALESCE((SELECT sum(ul.monto) FROM usos_anticipo_proveedor_lineas ul JOIN usos_anticipo_proveedor u ON u.id = ul.uso_id
                                     WHERE ul.pago_id = px.id AND u.estado = 'vigente'), 0) END`;

/** Lo que los anticipos ya pagaron de un documento. Se resta de su saldo junto con sus pagos directos. */
export const PAGADO_CON_ANTICIPOS_SQL = (compra: string) =>
  `COALESCE((SELECT sum(ul.monto) FROM usos_anticipo_proveedor_lineas ul JOIN usos_anticipo_proveedor u ON u.id = ul.uso_id
              WHERE ul.compra_id = ${compra} AND u.estado = 'vigente'), 0)`;

export interface UsoAnticipoProveedor {
  id: string;
  numero: number;
  tipo: 'aplicacion' | 'devolucion';
  fecha: string;
  monto: number;
  estado: 'vigente' | 'anulado';
  medio: 'transferencia' | 'efectivo' | null;
  cuentaTesoreria: { id: string; nombre: string } | null;
  nota: string | null;
  lineas: { pagoId: string; pagoNumero: number; compraId: string | null; folio: number | null; tipo: string | null; monto: number }[];
  asientoId: string | null;
  creadoEn: string;
}

/** Usos completos, en el orden de los ids. */
export async function usosProveedorPorId(q: Q, ids: string[]): Promise<UsoAnticipoProveedor[]> {
  if (!ids.length) return [];
  const filas = await q<Record<string, any>>(
    `SELECT u.*, u.fecha::text AS fecha_texto, ct.nombre AS cuenta_nombre,
            (SELECT a.id FROM asientos a WHERE a.origen = 'uso_anticipo_proveedor' AND a.origen_id = u.id::text AND a.vigente AND a.tipo <> 'reversa' LIMIT 1) AS asiento_id
       FROM usos_anticipo_proveedor u LEFT JOIN cuentas_tesoreria ct ON ct.id = u.cuenta_tesoreria_id WHERE u.id = ANY($1::uuid[])`,
    [ids],
  );
  const lineas = await q<Record<string, any>>(
    `SELECT l.uso_id, l.pago_id, l.compra_id, l.monto, p.numero AS pago_numero, c.folio, c.tipo
       FROM usos_anticipo_proveedor_lineas l JOIN pagos_proveedores p ON p.id = l.pago_id LEFT JOIN compras c ON c.id = l.compra_id
      WHERE l.uso_id = ANY($1::uuid[]) ORDER BY l.linea`,
    [ids],
  );
  const porId = new Map(filas.map((u) => [u.id as string, u]));
  return ids.flatMap((id) => porId.get(id) ?? []).map((u) => ({
    id: u.id,
    numero: Number(u.numero),
    tipo: u.tipo,
    fecha: u.fecha_texto,
    monto: Number(u.monto),
    estado: u.estado,
    medio: u.medio ?? null,
    cuentaTesoreria: u.cuenta_tesoreria_id ? { id: u.cuenta_tesoreria_id, nombre: u.cuenta_nombre } : null,
    nota: notaDeUso(u as never),
    lineas: lineas.filter((l) => l.uso_id === u.id).map((l) => ({
      pagoId: l.pago_id, pagoNumero: Number(l.pago_numero), compraId: l.compra_id ?? null, folio: l.folio === null ? null : Number(l.folio), tipo: l.tipo ?? null, monto: Number(l.monto),
    })),
    asientoId: u.asiento_id ?? null,
    creadoEn: u.creado_en,
  }));
}

/** Los usos que salieron de cada pago, del más antiguo al más nuevo. */
export async function usosDePagos(q: Q, pagoIds: string[]): Promise<Map<string, UsoAnticipoProveedor[]>> {
  if (!pagoIds.length) return new Map();
  const pares = await q<{ pago_id: string; uso_id: string }>(
    `SELECT DISTINCT l.pago_id, l.uso_id, u.numero FROM usos_anticipo_proveedor_lineas l JOIN usos_anticipo_proveedor u ON u.id = l.uso_id
      WHERE l.pago_id = ANY($1::uuid[]) ORDER BY u.numero`,
    [pagoIds],
  );
  const usos = new Map((await usosProveedorPorId(q, [...new Set(pares.map((p) => p.uso_id))])).map((u) => [u.id, u]));
  const mapa = new Map<string, UsoAnticipoProveedor[]>();
  for (const p of pares) mapa.set(p.pago_id, [...(mapa.get(p.pago_id) ?? []), usos.get(p.uso_id)!]);
  return mapa;
}

export interface PagoConAnticipo {
  id: string;
  numero: number;
  fecha: string;
  medio: string;
  proveedorId: string;
  anticipo: number;
  disponible: number;
  ordenCompra: { id: string; numero: number } | null;
}

/** Pagos vigentes con anticipo, del más antiguo al más nuevo, con lo que queda de cada uno. */
export async function pagosConAnticipo(q: Q, f: { proveedorId?: string; ordenCompraId?: string }): Promise<PagoConAnticipo[]> {
  const filas = await q<Record<string, any>>(
    `SELECT px.id, px.numero, px.fecha::text AS fecha, px.medio, px.proveedor_id, px.anticipo, px.orden_compra_id, o.numero AS orden_numero, ${DISPONIBLE_PAGO_SQL} AS disponible
       FROM pagos_proveedores px LEFT JOIN ordenes_compra o ON o.id = px.orden_compra_id
      WHERE px.estado = 'vigente' AND px.anticipo > 0 AND ($1::uuid IS NULL OR px.proveedor_id = $1) AND ($2::uuid IS NULL OR px.orden_compra_id = $2)
      ORDER BY px.fecha, px.numero`,
    [f.proveedorId ?? null, f.ordenCompraId ?? null],
  );
  return filas.map((p) => ({
    id: p.id, numero: Number(p.numero), fecha: p.fecha, medio: p.medio, proveedorId: p.proveedor_id, anticipo: Number(p.anticipo), disponible: Number(p.disponible),
    ordenCompra: p.orden_compra_id ? { id: p.orden_compra_id, numero: Number(p.orden_numero) } : null,
  }));
}

/** Los anticipos de un proveedor con algo disponible, bloqueados: dos usos a la vez no gastan el mismo dinero. */
export async function bloquearAnticipos(q: Q, proveedorId: string): Promise<{ razonSocial: string; pagos: PagoConAnticipo[] }> {
  const [p] = await q<{ razon_social: string }>(`SELECT razon_social FROM proveedores WHERE id = $1`, [proveedorId]);
  if (!p) throw new NotFoundException('El proveedor no existe');
  await q(`SELECT id FROM pagos_proveedores WHERE proveedor_id = $1 AND estado = 'vigente' AND anticipo > 0 ORDER BY fecha, numero FOR UPDATE`, [proveedorId]);
  // En otra sentencia: así ve los usos que se confirmaron mientras esperaba el bloqueo.
  return { razonSocial: p.razon_social, pagos: (await pagosConAnticipo(q, { proveedorId })).filter((x) => x.disponible > 0) };
}

/** Los pagos que pueden cubrir `monto` en esa fecha; si no alcanzan, dice por qué. */
export function exigirAnticipos(a: { razonSocial: string; pagos: PagoConAnticipo[] }, monto: number, fecha: string): PagoConAnticipo[] {
  const total = (xs: PagoConAnticipo[]) => xs.reduce((t, x) => t + x.disponible, 0);
  const deEsaFecha = a.pagos.filter((x) => x.fecha <= fecha);
  if (total(deEsaFecha) >= monto) return deEsaFecha;
  if (total(a.pagos) >= monto) throw new BadRequestException(`A esa fecha había ${pesos(total(deEsaFecha))} de anticipos a ${a.razonSocial}: usa una fecha igual o posterior a la de sus pagos`);
  throw new ConflictException({
    message: `Los anticipos a ${a.razonSocial} sin usar suman ${pesos(total(a.pagos))} y se piden ${pesos(monto)}`, codigo: 'saldo_a_favor_insuficiente', disponible: total(a.pagos),
  });
}

/** Guarda un uso ya validado y lo contabiliza. El saldo de los documentos se calcula con sus usos (SALDOS_SQL). Devuelve su id. */
export async function registrarUsoProveedor(
  q: Q, s: Sesion, auditoria: AuditoriaService,
  u: {
    proveedorId: string; fecha: string; pagos: PagoConAnticipo[];
    aplicaciones: { compraId: string; monto: number }[] | null;
    dinero?: { monto: number; medio: 'transferencia' | 'efectivo'; cuentaTesoreriaId: string | null; nota?: string };
  },
): Promise<string> {
  const pedidos = u.aplicaciones ? u.aplicaciones.map((a) => ({ a: a.compraId as string | null, monto: a.monto })) : [{ a: null, monto: u.dinero!.monto }];
  const partes = repartirAnticipos(u.pagos, pedidos);
  const monto = pedidos.reduce((t, p) => t + p.monto, 0);
  const tipo = u.aplicaciones ? 'aplicacion' : 'devolucion';
  const numero = await siguiente(q, s.tenantId, 'uso_anticipo_proveedor');
  const [uso] = await q<{ id: string }>(
    `INSERT INTO usos_anticipo_proveedor (tenant_id, numero, proveedor_id, tipo, fecha, monto, medio, cuenta_tesoreria_id, nota, creado_por)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [s.tenantId, numero, u.proveedorId, tipo, u.fecha, monto, u.dinero?.medio ?? null, u.dinero?.cuentaTesoreriaId ?? null, u.dinero?.nota || null, s.usuarioId],
  );
  await q(
    `INSERT INTO usos_anticipo_proveedor_lineas (tenant_id, uso_id, linea, pago_id, compra_id, monto)
     SELECT $1, $2, x.linea, x.de, x.a, x.monto FROM jsonb_to_recordset($3::jsonb) AS x(linea int, de uuid, a uuid, monto bigint)`,
    [s.tenantId, uso.id, JSON.stringify(partes.map((p, i) => ({ ...p, linea: i + 1 })))],
  );
  await contabilizar(q, s.tenantId, { tipo: 'uso_anticipo_proveedor', id: uso.id }, s.usuarioId);
  await auditoria.registrar(q, {
    tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'uso_anticipo_proveedor', entidadId: uso.id, accion: u.aplicaciones ? 'aplicar' : 'devolver',
    cambios: { numero, monto, proveedorId: u.proveedorId, ...(u.aplicaciones ? { documentos: u.aplicaciones.length } : { medio: u.dinero!.medio }) }, ip: s.ip,
  });
  return uso.id;
}
