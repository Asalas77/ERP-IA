import { BadRequestException, Injectable } from '@nestjs/common';
import { normalizarRut } from '@erpia/dominio';
import { z } from 'zod';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile, sumarDias } from '../comun/fechas';
import { OrdenesService } from '../compras/ordenes.service';
import { EN_TRANSITO } from '../inventario/en-transito';
import { comprometidoDe } from '../pedidos/comprometido';
import { agruparPorProveedor, redondear2, redondear3, sugerirCompra } from './calculo';
import { parametros } from '../parametros/parametros';
import { verTodo } from '../permisos/sucursales';
import { categoriasConSuperiores } from '../precios/contexto';
import { costosDeCompra } from '../recurrentes/costos';
import {
  cuandoPedir, demandaDelDia, DiaStock, diasSinStock, extraPronostico, Pronostico, pronosticosDe, seAgotaEl, Segmento, ventaDiaria,
} from '../reposicion/calculo';

export const ComprasSugeridasSchema = z.object({
  sucursalId: z.string().uuid().optional(),
  dias: z.coerce.number().int().min(1).max(120).optional(),
  historico: z.coerce.number().int().min(7).max(365).optional(),
});

export const CrearOrdenesSugeridasSchema = z.object({
  sucursalId: z.string().uuid(),
  lineas: z
    .array(z.object({ productoId: z.string().uuid(), proveedorId: z.string().uuid(), cantidad: z.number().positive().max(1e9), costoUnitario: z.number().min(0).max(1e10) }))
    .min(1)
    .max(300),
});

interface Propuesta {
  proveedor_id: string;
  razon_social: string;
  rut: number | null;
  dv: string | null;
  costo_unitario: string;
}
type Pactado = Omit<Propuesta, 'costo_unitario'> & { producto_id: string; precio: string };
type Condicion = Omit<Propuesta, 'costo_unitario'> & {
  producto_id: string; preferido: boolean; plazo_dias: number | null; compra_minima: string | null; multiplo: string | null; costo_pactado: string | null;
};

/**
 * A quién comprar y a cuánto: el proveedor preferido; si no hay, el del contrato o el de la última compra. El precio del
 * contrato manda sobre el pactado en la ficha, y ese sobre el de la última compra.
 */
async function elegirProveedores(
  q: Q, sucursal: string | null, ids: string[], ultimas: Map<string, Propuesta>, pactados: Pactado[], condiciones: Condicion[],
): Promise<Map<string, Propuesta>> {
  const elegidos = new Map<string, Propuesta>();
  /** Preferidos sin precio conocido: se les busca el de su última orden. */
  const sinPrecio = new Map<string, string[]>();
  for (const id of ids) {
    const preferido = condiciones.find((x) => x.producto_id === id && x.preferido);
    const contratos = pactados.filter((x) => x.producto_id === id);
    const ultima = ultimas.get(id);
    const proveedor = preferido ?? contratos.find((x) => x.proveedor_id === ultima?.proveedor_id) ?? contratos[0] ?? ultima;
    if (!proveedor) continue;
    const contrato = contratos.find((x) => x.proveedor_id === proveedor.proveedor_id);
    const ficha = condiciones.find((x) => x.producto_id === id && x.proveedor_id === proveedor.proveedor_id)?.costo_pactado;
    const costo = contrato?.precio ?? ficha ?? (ultima?.proveedor_id === proveedor.proveedor_id ? ultima.costo_unitario : undefined);
    const { proveedor_id, razon_social, rut, dv } = proveedor;
    elegidos.set(id, { proveedor_id, razon_social, rut, dv, costo_unitario: costo ?? '0' });
    if (costo === undefined) sinPrecio.set(proveedor_id, [...(sinPrecio.get(proveedor_id) ?? []), id]);
  }
  for (const [proveedorId, productos] of sinPrecio) {
    const costos = await costosDeCompra(q, proveedorId, productos, sucursal ?? undefined);
    for (const id of productos) elegidos.get(id)!.costo_unitario = String(costos.get(id) ?? 0);
  }
  return elegidos;
}

/** Días sin stock de cada producto entre dos fechas, desde el kardex y en una sola consulta. */
async function quiebres(q: Q, sucursal: string | null, ids: string[], desde: string, hasta: string): Promise<Map<string, number>> {
  const filas = await q<{ producto_id: string; dia: string; maximo: string; cierre: string; salida: boolean }>(
    `WITH m AS (
       SELECT producto_id, id, creado_en, tipo, cantidad, (creado_en AT TIME ZONE 'America/Santiago')::date AS dia,
              sum(cantidad) OVER (PARTITION BY producto_id ORDER BY creado_en, id) AS saldo
         FROM movimientos_stock WHERE ($1::uuid IS NULL OR sucursal_id = $1) AND producto_id = ANY($2::uuid[])),
     d AS (
       SELECT producto_id, dia, max(saldo) AS maximo, (array_agg(saldo ORDER BY creado_en DESC, id DESC))[1] AS cierre,
              bool_or(cantidad < 0 AND tipo IN ('venta', 'produccion_consumo', 'merma')) AS salida
         FROM m WHERE dia <= $4::date GROUP BY producto_id, dia)
     SELECT producto_id, dia::text AS dia, maximo, cierre, salida FROM d WHERE dia >= $3::date
     UNION ALL
     (SELECT DISTINCT ON (producto_id) producto_id, dia::text, maximo, cierre, salida FROM d WHERE dia < $3::date ORDER BY producto_id, d.dia DESC)`,
    [sucursal, ids, desde, hasta],
  );
  const porProducto = new Map<string, { apertura: number | null; dias: Map<string, DiaStock> }>();
  for (const f of filas) {
    let x = porProducto.get(f.producto_id);
    if (!x) porProducto.set(f.producto_id, (x = { apertura: null, dias: new Map() }));
    if (f.dia < desde) x.apertura = Number(f.cierre);
    else x.dias.set(f.dia, { maximo: Number(f.maximo), cierre: Number(f.cierre), salida: f.salida });
  }
  return new Map([...porProducto].map(([id, x]) => [id, diasSinStock(x.apertura, x.dias, desde, hasta)]));
}

async function pronosticosDesde(q: Q, hoy: string): Promise<Pronostico[]> {
  const filas = await q<Record<string, any>>(
    `SELECT producto_id, categoria_id, sucursal_id, desde::text AS desde, hasta::text AS hasta, tipo, valor FROM pronosticos WHERE hasta >= $1::date`,
    [hoy],
  );
  return filas.map((f) => ({
    productoId: f.producto_id, categoriaId: f.categoria_id, sucursalId: f.sucursal_id, desde: f.desde, hasta: f.hasta, tipo: f.tipo, valor: Number(f.valor),
  }));
}

/** Parte la venta diaria de un producto entre las sucursales que se están mirando, según lo que vendió cada una. */
async function repartoPorSucursal(q: Q, s: Sesion, sucursal: string | null, hoy: string, historico: number) {
  // El peso de cada una se mide contra toda la empresa, aunque la persona no vea las demás.
  const { sucursales, salidas } = await verTodo(q, async () => ({
    sucursales: (await q<{ id: string }>(`SELECT id FROM sucursales WHERE activa`)).map((x) => x.id),
    salidas: await q<{ producto_id: string; sucursal_id: string; cantidad: string }>(
      `SELECT producto_id, sucursal_id, greatest(sum(-cantidad), 0) AS cantidad FROM movimientos_stock
        WHERE tipo IN ('venta', 'devolucion', 'produccion_consumo', 'merma') AND (creado_en AT TIME ZONE 'America/Santiago')::date > $1::date - $2::int
        GROUP BY 1, 2`,
      [hoy, historico],
    ),
  }));
  const vistas = sucursal ? [sucursal] : sucursales.filter((id) => !s.sucursales || s.sucursales.includes(id));
  const porProducto = new Map<string, Map<string, number>>();
  for (const x of salidas) {
    if (!porProducto.has(x.producto_id)) porProducto.set(x.producto_id, new Map());
    porProducto.get(x.producto_id)!.set(x.sucursal_id, Number(x.cantidad));
  }
  return (productoId: string, venta: number): Segmento[] => {
    const suyas = porProducto.get(productoId) ?? new Map<string, number>();
    const empresa = [...suyas.values()].reduce((t, n) => t + n, 0);
    const miradas = vistas.reduce((t, id) => t + (suyas.get(id) ?? 0), 0);
    return vistas.map((id) => ({
      sucursalId: id,
      base: venta * (miradas > 0 ? (suyas.get(id) ?? 0) / miradas : 1 / vistas.length),
      peso: empresa > 0 ? (suyas.get(id) ?? 0) / empresa : 1 / sucursales.length,
    }));
  };
}

/** Cantidad en la unidad del producto base: una línea de un pack cuenta sus unidades. */
const EN_BASE = `CASE WHEN lp.tipo = 'pack' THEN lp.pack_cantidad ELSE 1 END`;

/**
 * Compras sugeridas desde el consumo (MRP simple, hito C8.2): por cada producto comprable, el consumo diario del
 * histórico, lo comprometido en producción y en pedidos por entregar, lo que viene en camino (de proveedores o de otra
 * sucursal) y el stock mínimo dan la necesidad para los días de cobertura pedidos. Las órdenes se crean como cualquier
 * orden de compra (aprobación y presupuesto de C8.1).
 */
@Injectable()
export class ComprasSugeridasService {
  constructor(
    private readonly db: DbService,
    private readonly ordenes: OrdenesService,
  ) {}

  sugerir(s: Sesion, f: z.infer<typeof ComprasSugeridasSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const sucursal = f.sucursalId ?? null;
      const p = await parametros(q);
      const dias = f.dias ?? p.coberturaDias, historico = f.historico ?? p.salidasDias;
      const filas = await q<{
        id: string; categoria_id: string | null; sku: string; nombre: string; unidad: string; tipo: string; stock_minimo: string; costo_promedio: string; stock: string; salidas: string;
        comprometido: string; en_camino: string;
      }>(
        `SELECT p.id, p.categoria_id, p.sku, p.nombre, p.unidad, p.tipo, p.stock_minimo, p.costo_promedio,
                COALESCE((SELECT sum(st.cantidad) FROM stock st WHERE st.producto_id = p.id AND ($1::uuid IS NULL OR st.sucursal_id = $1)), 0) AS stock,
                COALESCE((SELECT sum(-m.cantidad) FROM movimientos_stock m
                           WHERE m.producto_id = p.id AND m.tipo IN ('venta', 'devolucion', 'produccion_consumo', 'merma') AND ($1::uuid IS NULL OR m.sucursal_id = $1)
                             AND (m.creado_en AT TIME ZONE 'America/Santiago')::date > $2::date - $3::int), 0) AS salidas,
                COALESCE((SELECT sum(c.cantidad_teorica * ${EN_BASE}) FROM orden_produccion_consumos c JOIN ordenes_produccion o ON o.id = c.orden_id
                            JOIN productos lp ON lp.id = c.producto_id
                           WHERE (c.producto_id = p.id OR lp.pack_de = p.id) AND o.estado IN ('planificada', 'en_proceso') AND ($1::uuid IS NULL OR o.sucursal_id = $1)), 0) AS comprometido,
                COALESCE((SELECT sum(greatest(l.cantidad - l.recibida, 0) * ${EN_BASE}) FROM orden_compra_lineas l JOIN ordenes_compra o ON o.id = l.orden_compra_id
                            JOIN productos lp ON lp.id = l.producto_id
                           WHERE (l.producto_id = p.id OR lp.pack_de = p.id) AND o.estado IN ('aprobada', 'recibida_parcial') AND ($1::uuid IS NULL OR o.sucursal_id = $1)), 0)
                  + COALESCE(t.cantidad, 0) AS en_camino
           FROM productos p
           LEFT JOIN (SELECT producto_id, sum(cantidad) AS cantidad FROM ${EN_TRANSITO} x WHERE $1::uuid IS NULL OR x.destino_id = $1 GROUP BY producto_id) t ON t.producto_id = p.id
          WHERE p.activo AND p.tipo IN ('simple', 'pesable') AND NOT EXISTS (SELECT 1 FROM recetas r WHERE r.producto_id = p.id AND r.vigente)`,
        [sucursal, hoyEnChile(), historico],
      );
      const enPedidos = new Map<string, number>();
      for (const c of await comprometidoDe(q)) if (!sucursal || c.sucursalId === sucursal) enPedidos.set(c.productoId, (enPedidos.get(c.productoId) ?? 0) + c.cantidad);
      // Proveedor y costo de la última recepción o compra de cada producto (el kardex ya está en la unidad base). El kardex
      // incluye el impuesto a las bebidas; la orden de compra lleva el costo neto, así que se descuenta aquí.
      const ultimas = new Map(
        (
          await q<{ producto_id: string; costo_unitario: string; proveedor_id: string; razon_social: string; rut: number | null; dv: string | null }>(
            `SELECT DISTINCT ON (m.producto_id) m.producto_id, pr.id AS proveedor_id, pr.razon_social, pr.rut, pr.dv,
                    m.costo_unitario * COALESCE(
                      (SELECT sum(l.total)::numeric / NULLIF(sum(l.total + l.impuesto), 0) FROM compra_lineas l JOIN productos lp ON lp.id = l.producto_id
                        WHERE l.compra_id = c.id AND (l.producto_id = m.producto_id OR lp.pack_de = m.producto_id)),
                      (SELECT sum(l.cantidad * (l.costo_unitario - l.impuesto_unitario)) / NULLIF(sum(l.cantidad * l.costo_unitario), 0)
                         FROM recepcion_lineas l JOIN productos lp ON lp.id = l.producto_id
                        WHERE l.recepcion_id = r.id AND (l.producto_id = m.producto_id OR lp.pack_de = m.producto_id)),
                      1) AS costo_unitario
               FROM movimientos_stock m
               LEFT JOIN recepciones r ON m.origen_tipo = 'recepcion' AND r.id = m.origen_id
               LEFT JOIN compras c ON m.origen_tipo = 'compra' AND c.id = m.origen_id
               JOIN proveedores pr ON pr.id = COALESCE(r.proveedor_id, c.proveedor_id)
              WHERE m.tipo = 'ingreso' AND m.origen_tipo IN ('recepcion', 'compra') AND m.producto_id = ANY($1::uuid[])
              ORDER BY m.producto_id, m.id DESC`,
            [filas.map((p) => p.id)],
          )
        ).map((u) => [u.producto_id, u]),
      );
      // Un contrato de compra vigente propone su proveedor y su precio (prefiere el de la última compra).
      const pactados = await q<{ producto_id: string; proveedor_id: string; precio: string; razon_social: string; rut: number | null; dv: string | null }>(
        `SELECT l.producto_id, pr.id AS proveedor_id, l.precio, pr.razon_social, pr.rut, pr.dv
           FROM contrato_lineas l JOIN contratos c ON c.id = l.contrato_id JOIN proveedores pr ON pr.id = c.proveedor_id
          WHERE c.tipo = 'compra' AND c.estado = 'vigente' AND pr.activo AND $1::date BETWEEN c.desde AND c.hasta AND l.producto_id = ANY($2::uuid[])
            AND (cardinality(c.sucursal_ids) = 0 OR $3::uuid = ANY(c.sucursal_ids)) AND (l.cantidad IS NULL OR l.cantidad > l.reservado + l.consumido)
          ORDER BY c.numero`,
        [hoyEnChile(), filas.map((p) => p.id), sucursal],
      );
      const condiciones = await q<Condicion>(
        `SELECT c.producto_id, c.proveedor_id, c.preferido, c.plazo_dias, c.compra_minima, c.multiplo, c.costo_pactado, pr.razon_social, pr.rut, pr.dv
           FROM producto_proveedores c JOIN proveedores pr ON pr.id = c.proveedor_id WHERE pr.activo AND c.producto_id = ANY($1::uuid[])`,
        [filas.map((p) => p.id)],
      );
      const elegidos = await elegirProveedores(q, sucursal, filas.map((p) => p.id), ultimas, pactados, condiciones);
      const plazos = new Map(
        (await q<{ id: string; plazo_dias: number | null }>(`SELECT id, plazo_dias FROM proveedores WHERE plazo_dias IS NOT NULL`)).map((x) => [x.id, x.plazo_dias!]),
      );
      const hoy = hoyEnChile();
      const sinStock = p.reposicionIgnorarQuiebres ? await quiebres(q, sucursal, filas.map((x) => x.id), sumarDias(hoy, 1 - historico), hoy) : new Map<string, number>();
      const pronosticos = await pronosticosDesde(q, hoy);
      const segmentosDe = pronosticos.length ? await repartoPorSucursal(q, s, sucursal, hoy, historico) : null;
      const categorias = pronosticos.length ? await categoriasConSuperiores(q) : new Map<string, string[]>();
      const sugeridas = filas
        .map((p) => {
          const u = elegidos.get(p.id);
          const costoUnitario = redondear2(Number(u?.costo_unitario ?? p.costo_promedio));
          const datos = {
            unidad: p.unidad, stock: Number(p.stock), stockMinimo: Number(p.stock_minimo), salidas: Number(p.salidas),
            comprometido: redondear3(Number(p.comprometido) + (enPedidos.get(p.id) ?? 0)),
            enCamino: redondear3(Number(p.en_camino)), costoUnitario,
          };
          const c = condiciones.find((x) => x.producto_id === p.id && x.proveedor_id === u?.proveedor_id);
          const plazoDias = c?.plazo_dias ?? (u ? plazos.get(u.proveedor_id) : undefined) ?? 0;
          const diasQuiebre = sinStock.get(p.id) ?? 0;
          const venta = ventaDiaria(datos.salidas, historico, diasQuiebre);
          const suyos = pronosticosDe(pronosticos, p.id, (p.categoria_id && categorias.get(p.categoria_id)) || []);
          const segmentos = suyos.length ? segmentosDe!(p.id, venta) : [];
          const pronostico = extraPronostico(hoy, dias + plazoDias, venta, segmentos, suyos);
          const compraMinima = c?.compra_minima ? Number(c.compra_minima) : null, multiplo = c?.multiplo ? Number(c.multiplo) : null;
          const r = sugerirCompra({ ...datos, diasSinStock: diasQuiebre, pronostico, compraMinima, multiplo }, dias + plazoDias, historico);
          const agota = r.sugerido > 0
            ? seAgotaEl(hoy, datos.stock + datos.enCamino - datos.comprometido, suyos.length ? (f) => demandaDelDia(f, segmentos, suyos) : () => venta)
            : null;
          return {
            plazoDias, minimo: compraMinima, multiplo, preferido: Boolean(c?.preferido), pronostico: redondear3(pronostico), seAgotaEl: agota,
            ...cuandoPedir(hoy, agota, plazoDias),
            producto: { id: p.id, sku: p.sku, nombre: p.nombre, unidad: p.unidad, tipo: p.tipo },
            nombre: p.nombre,
            stock: redondear3(datos.stock), stockMinimo: datos.stockMinimo, consumoDiario: r.consumoDiario, diasCobertura: r.diasCobertura,
            comprometido: datos.comprometido, enCamino: datos.enCamino, necesidad: r.necesidad, sugerido: r.sugerido,
            proveedor: u ? { id: u.proveedor_id, razonSocial: u.razon_social, rut: u.rut === null ? null : normalizarRut({ cuerpo: u.rut, dv: u.dv! }) } : null,
            costoUnitario, costoEstimado: r.costoEstimado,
          };
        })
        .filter((x) => x.sugerido > 0);
      const grupos = agruparPorProveedor(sugeridas).map((g) => ({ ...g, filas: g.filas.map(({ nombre: _n, ...fila }) => fila) }));
      return { sucursalId: sucursal, dias, historico, grupos, total: grupos.reduce((t, g) => t + g.total, 0) };
    });
  }

  /** Una orden de compra por proveedor, en una transacción: si una falla, no se crea ninguna. */
  crearOrdenes(s: Sesion, d: z.infer<typeof CrearOrdenesSugeridasSchema>) {
    const porProveedor = new Map<string, z.infer<typeof CrearOrdenesSugeridasSchema>['lineas']>();
    for (const l of d.lineas) {
      const lineas = porProveedor.get(l.proveedorId) ?? [];
      if (lineas.some((x) => x.productoId === l.productoId)) throw new BadRequestException('Hay un producto repetido para el mismo proveedor');
      lineas.push(l);
      porProveedor.set(l.proveedorId, lineas);
    }
    return this.db.tx(s.tenantId, async (q) => {
      const ordenes = [];
      for (const [proveedorId, lineas] of porProveedor) {
        ordenes.push(
          await this.ordenes.crearEn(q, s, {
            proveedorId, sucursalId: d.sucursalId, nota: 'Compra sugerida desde el consumo',
            lineas: lineas.map((l) => ({ productoId: l.productoId, cantidad: l.cantidad, costoUnitario: l.costoUnitario })),
          }),
        );
      }
      return { ordenes };
    });
  }
}
