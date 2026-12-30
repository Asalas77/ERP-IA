import { calcularTotales, Moneda, redondearEfectivo, redondearTipoCambio } from '@erpia/dominio';
import { FilaLineaGuardada, lineaGuardada } from '../caja/lineas-guardadas';
import { Q } from '../comun/db.service';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { Determinacion, Partida, prorratear, registrarAsiento, reversarAsiento } from './motor';
import { asegurarPlan, ClaveDeterminacion, crearCentrosDeSucursales } from './plan';
import {
  deCastigo, deCesion, deCesionPagada, deCobro, deConciliacion, deCreditoBancario, deCuotaCredito, deDepositoCheque, deInversion, deNotaDebito,
  deProtestoCheque, deRendicion, deRescateInversion, deTraspaso,
} from './automaticos-tesoreria';
import { deIlaCredito, dePagoF29, deIvaProporcional, deReembolsoAnticipo } from './automaticos-impuestos';
import { deAltaActivo, deBajaActivo, deDepreciacion } from './automaticos-activos';
import { deAjusteIfrs, deIngresoDiferido } from './automaticos-ajustes';
import { deUsoAnticipoCliente, deUsoAnticipoProveedor } from './automaticos-anticipos';
import { deDiferenciaCambio } from '../monedas/automaticos-moneda';
import { deCosteoImportacion, dePagoDin } from '../importaciones/automaticos-importacion';
import { deOrdenProduccion } from '../produccion/automaticos-produccion';
import { deTraslado } from '../inventario/automaticos-traslado';
import { agregarCostoGuias, deDespacho } from '../pedidos/automaticos-despacho';
import { dePagoSueldos, deSueldos } from '../sueldos/automaticos-sueldos';
import { ACREDITADO_SQL, deCierreDevolucionProveedor, deDevolucionProveedor } from '../devoluciones-proveedor/automaticos-devolucion';
import { tasaIva } from '../impuestos/parametros';
import { pesos } from '../comun/pesos';

/** Hechos que generan un asiento automático. `origen` del asiento = `tipo` del hecho. */
export const ORIGENES = [
  'venta', 'turno', 'movimiento_caja', 'devolucion', 'movimiento_stock', 'recepcion', 'compra', 'pago_proveedor',
  // Hito C3: tesorería y cobranza.
  'nota_debito', 'cobro', 'deposito_cheque', 'protesto_cheque', 'traspaso', 'rendicion', 'credito_bancario', 'cuota_credito',
  'inversion', 'rescate_inversion', 'castigo', 'cesion', 'cesion_pagada', 'conciliacion',
  // Hito C4: impuestos mensuales.
  'pago_f29', 'reembolso_anticipo', 'iva_proporcional', 'ila_credito',
  // Hito C5.1: activo fijo (depreciacion: id = AAAA-MM).
  'alta_activo', 'baja_activo', 'depreciacion',
  // Hito C5.2: ajustes IFRS (ajuste_ifrs: id = «tipo:AAAA-MM») e ingresos diferidos.
  'ajuste_ifrs', 'ingreso_diferido',
  // Hito C7.1: ajuste mensual de diferencias de cambio no realizadas (id = AAAA-MM).
  'diferencia_cambio',
  // Hito C7.2: pago de la DIN y costeo de una importación (id = el de la importación).
  'pago_din', 'costeo_importacion',
  // Hito C8.2: orden de producción terminada.
  'orden_produccion',
  // Hito M2: traslado recibido entre sucursales. Hito M3: guía de despacho de venta.
  'traslado', 'despacho',
  // Venta hecha sin conexión que subió con su turno ya cerrado (id = el de la venta).
  'venta_tardia',
  // Garantía de envases devuelta al cliente.
  'garantia_devuelta',
  // Propinas entregadas al personal.
  'propina_entregada',
  // Sueldos del mes, y lo que se paga de ellos: líquidos o imposiciones.
  'sueldos', 'pago_sueldos',
  // Saldo a favor de un cliente o con un proveedor: aplicado a sus documentos o devuelto en dinero.
  'uso_anticipo_cliente', 'uso_anticipo_proveedor',
  // Mercadería devuelta a un proveedor, y su cierre sin nota de crédito (los dos con el id de la devolución).
  'devolucion_proveedor', 'cierre_devolucion_proveedor',
] as const;
export type Origen = (typeof ORIGENES)[number];

export interface Hecho {
  tipo: Origen;
  id: string;
}

/** Fecha en Chile de una columna timestamptz, como AAAA-MM-DD. */
const FECHA_CL = (columna: string) => `(${columna} AT TIME ZONE 'America/Santiago')::date::text`;

const CUENTA_MEDIO: Record<string, ClaveDeterminacion> = {
  efectivo: 'caja',
  debito: 'transbank.debito',
  credito: 'transbank.credito',
  transferencia: 'banco',
};

const ETIQUETA_COMPRA: Record<string, string> = {
  factura: 'Factura', factura_exenta: 'Factura exenta', factura_compra: 'Factura de compra', nota_debito: 'Nota de débito',
  nota_credito: 'Nota de crédito', boleta_honorarios: 'Boleta de honorarios', boleta: 'Boleta', sin_documento: 'Gasto sin documento',
  factura_extranjera: 'Factura extranjera',
};

export interface Borrador {
  fecha: string;
  glosa: string;
  partida: Partida;
}

/** Contexto de una contabilización: determinación con caché y centros de costo por sucursal. */
export class Contexto {
  readonly det: Determinacion;
  private readonly centros = new Map<string, string | null>();

  constructor(
    readonly q: Q,
    readonly tenantId: string,
  ) {
    this.det = new Determinacion(q);
  }

  partida() {
    return new Partida(this.det);
  }

  async centroDeSucursal(sucursalId: string | null): Promise<string | null> {
    if (!sucursalId) return null;
    if (this.centros.has(sucursalId)) return this.centros.get(sucursalId)!;
    const buscar = () => this.q<{ id: string }>(`SELECT id FROM centros_costo WHERE sucursal_id = $1 AND activo`, [sucursalId]);
    let [cc] = await buscar();
    if (!cc) {
      await crearCentrosDeSucursales(this.q, this.tenantId);
      [cc] = await buscar();
    }
    this.centros.set(sucursalId, cc?.id ?? null);
    return cc?.id ?? null;
  }
}

/**
 * Contabiliza un hecho en la misma transacción en que se registra. Si ya tiene asiento vigente no hace nada; si no
 * mueve montos (por ejemplo, un turno sin boletas ni diferencias) no genera asiento. Devuelve el id del asiento o null.
 */
export async function contabilizar(q: Q, tenantId: string, hecho: Hecho, usuarioId: string | null): Promise<string | null> {
  await asegurarPlan(q, tenantId);
  const [previo] = await q<{ id: string }>(
    `SELECT id FROM asientos WHERE origen = $1 AND origen_id = $2 AND vigente AND tipo <> 'reversa'`,
    [hecho.tipo, hecho.id],
  );
  if (previo) return previo.id;
  const ctx = new Contexto(q, tenantId);
  const borrador = await CONSTRUCTORES[hecho.tipo](ctx, hecho.id);
  if (!borrador) return null;
  const lineas = borrador.partida.resultado();
  if (!lineas.length) return null;
  for (const libro of ['ifrs', 'tributario'] as const) {
    const diferencia = borrador.partida.diferencia(libro);
    if (diferencia !== 0) throw new Error(`El asiento automático de ${hecho.tipo} ${hecho.id} no cuadra por ${diferencia} en el libro ${libro}`);
  }
  return registrarAsiento(
    q,
    tenantId,
    { fecha: borrador.fecha, tipo: 'automatico', origen: hecho.tipo, origenId: hecho.id, glosa: borrador.glosa, lineas, creadoPor: usuarioId },
    { automatico: true },
  );
}

/**
 * Reversa el asiento vigente de un hecho que se anula (compra anulada, pago anulado). La reversa lleva la fecha de
 * hoy, o la del asiento si es posterior. Si el hecho no tenía asiento (se registró antes de la contabilidad), no hace nada.
 */
export async function anularContabilizacion(q: Q, tenantId: string, hecho: Hecho, o: { glosa: string; usuarioId: string | null }): Promise<string | null> {
  const [a] = await q<{ id: string; fecha: Date | string }>(
    `SELECT id, fecha FROM asientos WHERE origen = $1 AND origen_id = $2 AND vigente AND tipo <> 'reversa'`,
    [hecho.tipo, hecho.id],
  );
  if (!a) return null;
  const hoy = hoyEnChile();
  const original = fechaIso(a.fecha)!;
  return reversarAsiento(q, tenantId, a.id, { fecha: original > hoy ? original : hoy, glosa: o.glosa.slice(0, 300), creadoPor: o.usuarioId });
}

/* ------------------------------------------------------------------------------------------------ ventas */

/**
 * Ventas pagadas en el POS: Debe los medios de pago; Haber ventas afectas (por la cuenta de la categoría de cada
 * producto), exentas, IVA débito y propinas. Con cliente (factura), el total pasa por Clientes con su auxiliar. El
 * redondeo del efectivo va a faltantes o sobrantes. Después, el costo de lo vendido desde el kardex.
 */
async function agregarVentas(ctx: Contexto, p: Partida, ventaIds: string[], centroCostoId: string | null, cliente: string | null, aCredito = 0) {
  const q = ctx.q;
  const [t] = await q<{ neto: string; exento: string; iva: string; adicional: string; propina: string; garantias: string }>(
    `SELECT COALESCE(sum(neto), 0) AS neto, COALESCE(sum(exento), 0) AS exento, COALESCE(sum(iva), 0) AS iva,
            COALESCE(sum(impuesto_adicional), 0) AS adicional, COALESCE(sum(propina), 0) AS propina, COALESCE(sum(garantias), 0) AS garantias
       FROM ventas WHERE id = ANY($1::uuid[])`,
    [ventaIds],
  );
  const afectas = await q<{ categoria_id: string | null; total: string }>(
    `SELECT pr.categoria_id, sum(l.total) AS total FROM venta_lineas l JOIN productos pr ON pr.id = l.producto_id
      WHERE l.venta_id = ANY($1::uuid[]) AND NOT l.exento GROUP BY pr.categoria_id ORDER BY pr.categoria_id NULLS FIRST`,
    [ventaIds],
  );
  await agregarIngresos(ctx, p, Number(t.neto), afectas.map((a) => ({ categoriaId: a.categoria_id, peso: Number(a.total) })), centroCostoId, 1);
  await p.haber('venta.exenta', Number(t.exento), { centroCostoId });
  await p.haber('iva.debito', Number(t.iva));
  await p.haber('ila', Number(t.adicional));
  await p.haber('propinas', Number(t.propina));
  await p.haber('garantias_envases', Number(t.garantias));
  const documento = Number(t.neto) + Number(t.exento) + Number(t.iva) + Number(t.adicional) + Number(t.propina) + Number(t.garantias);
  if (cliente) {
    // La factura se carga al cliente y lo pagado al vender se abona; a crédito, el saldo queda en Clientes.
    await p.debe('clientes', documento, { auxiliarTipo: 'cliente', auxiliarId: cliente });
    await p.haber('clientes', Math.max(0, documento - aCredito), { auxiliarTipo: 'cliente', auxiliarId: cliente });
  }
  const pagos = await q<{ medio: string; monto: string }>(
    `SELECT medio, sum(monto) AS monto FROM pagos WHERE venta_id = ANY($1::uuid[]) GROUP BY medio ORDER BY medio`,
    [ventaIds],
  );
  for (const pago of pagos) await p.debe(CUENTA_MEDIO[pago.medio] ?? 'banco', Number(pago.monto));
  // Lo que queda es el redondeo del efectivo (Ley 20.956).
  const redondeo = p.diferencia();
  if (redondeo > 0) await p.haber('sobrante_caja', redondeo, { centroCostoId });
  if (redondeo < 0) await p.debe('faltante_caja', -redondeo, { centroCostoId });
  await agregarCosto(ctx, p, 'venta', ventaIds, centroCostoId, 1);
  if (Number(t.garantias)) {
    const garantias = await q<{ id: string }>(`SELECT id FROM garantias_envases WHERE venta_id = ANY($1::uuid[])`, [ventaIds]);
    await agregarEnvases(ctx, p, garantias.map((g) => g.id), centroCostoId, 1);
  }
}

/** Los envases en garantía siguen siendo de la empresa: salen del inventario a «en poder de clientes», al costo, y vuelven (signo -1). */
async function agregarEnvases(ctx: Contexto, p: Partida, garantiaIds: string[], centroCostoId: string | null, signo: 1 | -1) {
  const filas = await ctx.q<{ categoria_id: string | null; costo: string }>(
    `SELECT pr.categoria_id, sum(-m.cantidad * m.costo_unitario) AS costo FROM movimientos_stock m JOIN productos pr ON pr.id = m.producto_id
      WHERE m.origen_tipo = 'garantia' AND m.origen_id = ANY($1::uuid[]) GROUP BY pr.categoria_id ORDER BY pr.categoria_id NULLS FIRST`,
    [garantiaIds],
  );
  for (const f of filas) {
    const costo = Math.round(Number(f.costo) * signo);
    if (costo <= 0) continue;
    const ref = { referenciaId: f.categoria_id, centroCostoId };
    if (signo === 1) {
      await p.debe('envases_clientes', costo);
      await p.haber('inventario', costo, ref);
    } else {
      await p.debe('inventario', costo, ref);
      await p.haber('envases_clientes', costo);
    }
  }
}

/** Garantía devuelta: Debe garantías de envases / Haber caja, y los envases vuelven al inventario. */
async function deGarantiaDevuelta(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [g] = await ctx.q<{ total: string; sucursal_id: string; fecha: string }>(
    `SELECT total, sucursal_id, ${FECHA_CL('creada_en')} AS fecha FROM garantias_envases WHERE id = $1 AND tipo = 'devolucion'`,
    [id],
  );
  if (!g) return null;
  const centroCostoId = await ctx.centroDeSucursal(g.sucursal_id);
  const p = ctx.partida();
  await p.debe('garantias_envases', Number(g.total));
  await p.haber('caja', redondearEfectivo(Number(g.total)));
  const redondeo = p.diferencia();
  if (redondeo > 0) await p.haber('sobrante_caja', redondeo, { centroCostoId });
  if (redondeo < 0) await p.debe('faltante_caja', -redondeo, { centroCostoId });
  await agregarEnvases(ctx, p, [id], centroCostoId, -1);
  return { fecha: g.fecha, glosa: 'Garantía de envases devuelta a un cliente', partida: p };
}

/** Propinas entregadas al personal: Debe propinas por pagar / Haber la caja o el banco. */
async function dePropinaEntregada(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [e] = await ctx.q<{ total: string; cuenta_id: string | null; fecha: string }>(
    `SELECT e.total, ct.cuenta_id, ${FECHA_CL('e.creada_en')} AS fecha FROM propinas_entregas e LEFT JOIN cuentas_tesoreria ct ON ct.id = e.cuenta_tesoreria_id WHERE e.id = $1 AND e.estado = 'vigente'`,
    [id],
  );
  if (!e) return null;
  const p = ctx.partida();
  await p.debe('propinas', Number(e.total));
  await p.haber(e.cuenta_id ? { cuentaId: e.cuenta_id } : 'caja', Number(e.total));
  return { fecha: e.fecha, glosa: 'Propinas entregadas al personal', partida: p };
}

/** Ventas afectas netas repartidas entre las cuentas de las categorías, en proporción a lo vendido en cada una. */
async function agregarIngresos(ctx: Contexto, p: Partida, neto: number, porCategoria: { categoriaId: string | null; peso: number }[], centroCostoId: string | null, signo: 1 | -1) {
  if (!neto) return;
  const porCuenta = new Map<string, number>();
  for (const c of porCategoria.length ? porCategoria : [{ categoriaId: null, peso: 1 }]) {
    const cuenta = await ctx.det.cuenta('venta.afecta', c.categoriaId);
    porCuenta.set(cuenta, (porCuenta.get(cuenta) ?? 0) + c.peso);
  }
  const cuentas = [...porCuenta.keys()];
  const montos = prorratear(neto, cuentas.map((c) => porCuenta.get(c)!));
  for (const [i, cuentaId] of cuentas.entries()) await p.haber({ cuentaId }, signo * montos[i], { centroCostoId });
}

/**
 * Costo de lo vendido (o devuelto, con signo -1) desde el kardex: Debe costo de ventas / Haber inventario, por categoría.
 * Hito C8.2: el costo de los insumos de un plato con receta va al costo de ventas de la categoría del plato
 * (`producto_venta_id`), y sale del inventario de la categoría de cada insumo. Sin recetas, las dos son la del producto.
 */
async function agregarCosto(ctx: Contexto, p: Partida, origen: 'venta' | 'devolucion', ids: string[], centroCostoId: string | null, signo: 1 | -1) {
  const filas = await ctx.q<{ categoria_costo: string | null; categoria_inventario: string | null; costo: string }>(
    `SELECT CASE WHEN m.producto_venta_id IS NULL THEN pr.categoria_id ELSE pv.categoria_id END AS categoria_costo, pr.categoria_id AS categoria_inventario,
            sum(-m.cantidad * m.costo_unitario) AS costo
       FROM movimientos_stock m JOIN productos pr ON pr.id = m.producto_id LEFT JOIN productos pv ON pv.id = m.producto_venta_id
      WHERE m.origen_tipo = $1 AND m.origen_id = ANY($2::uuid[])
      GROUP BY 1, 2 ORDER BY 1 NULLS FIRST, 2 NULLS FIRST`,
    [origen, ids],
  );
  for (const f of filas) {
    // En una venta el kardex tiene salidas (cantidad negativa), en una devolución entradas.
    const costo = Math.round(Number(f.costo) * signo);
    if (costo <= 0) continue;
    if (signo === 1) {
      await p.debe('costo_ventas', costo, { referenciaId: f.categoria_costo, centroCostoId });
      await p.haber('inventario', costo, { referenciaId: f.categoria_inventario, centroCostoId });
    } else {
      await p.debe('inventario', costo, { referenciaId: f.categoria_inventario, centroCostoId });
      await p.haber('costo_ventas', costo, { referenciaId: f.categoria_costo, centroCostoId });
    }
  }
}

/** Venta con factura: su propio asiento, con el cliente como auxiliar. Si cobra guías, el costo salió con ellas (hito M3). */
async function deVenta(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [v] = await ctx.q<{
    numero: string; tipo_documento: string; estado: string; sucursal_id: string; cliente_id: string | null; fecha: string; razon_social: string | null;
    condicion: string; a_credito: string;
  }>(
    `SELECT v.numero, v.tipo_documento, v.estado, v.sucursal_id, v.cliente_id, ${FECHA_CL('v.creada_en')} AS fecha, c.razon_social, v.condicion,
            v.total + v.propina - COALESCE((SELECT sum(monto) FROM pagos WHERE venta_id = v.id), 0) AS a_credito
       FROM ventas v LEFT JOIN clientes c ON c.id = v.cliente_id WHERE v.id = $1`,
    [id],
  );
  if (v?.tipo_documento === 'factura_exportacion') return deExportacion(ctx, id);
  if (!v || v.tipo_documento !== 'factura' || v.estado !== 'pagada') return null;
  const p = ctx.partida();
  const credito = v.condicion === 'credito' ? Number(v.a_credito) : 0;
  const centroCostoId = await ctx.centroDeSucursal(v.sucursal_id);
  await agregarVentas(ctx, p, [id], centroCostoId, v.cliente_id, credito);
  await agregarCostoGuias(ctx, p, id, centroCostoId);
  const condicion = v.condicion === 'credito' ? ' a crédito' : '';
  return { fecha: v.fecha, glosa: `Venta N° ${v.numero}${condicion} con factura${v.razon_social ? ` a ${v.razon_social}` : ''}`, partida: p };
}

/**
 * Factura de exportación (hito C7.2): Debe clientes en la moneda de la venta (con su auxiliar y el tipo de cambio del
 * documento) / Haber ventas de exportación en pesos; después, el costo de lo vendido desde el kardex.
 */
async function deExportacion(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [v] = await ctx.q<{ numero: string; estado: string; sucursal_id: string; cliente_id: string; fecha: string; razon_social: string; total: string; moneda: Moneda; total_origen: string; tipo_cambio: string }>(
    `SELECT v.numero, v.estado, v.sucursal_id, v.cliente_id, ${FECHA_CL('v.creada_en')} AS fecha, c.razon_social, v.total, v.moneda, v.total_origen, v.tipo_cambio
       FROM ventas v JOIN clientes c ON c.id = v.cliente_id WHERE v.id = $1`,
    [id],
  );
  if (!v || v.estado !== 'pagada') return null;
  const p = ctx.partida();
  const centroCostoId = await ctx.centroDeSucursal(v.sucursal_id);
  const total = Number(v.total);
  await p.debe('clientes', total, {
    auxiliarTipo: 'cliente', auxiliarId: v.cliente_id, origen: { moneda: v.moneda, monto: Number(v.total_origen), tipoCambio: Number(v.tipo_cambio) },
  });
  await p.haber('ventas_exportacion', total, { centroCostoId });
  await agregarCosto(ctx, p, 'venta', [id], centroCostoId, 1);
  return { fecha: v.fecha, glosa: `Factura de exportación N° ${v.numero} a ${v.razon_social}`, partida: p };
}

/** Ventas que subieron con el turno ya cerrado: no estaban en su cierre, así que tienen su propio asiento. */
const TARDIAS = `SELECT x.venta_id FROM ventas_sin_conexion x WHERE x.cuadre_antes IS NOT NULL`;

/**
 * Cierre de turno: un asiento resumido con las ventas sin factura, su costo y la diferencia de caja, tal como estaban al
 * cerrar. Lo que llegó después se descuenta de lo esperado, para que rehacer este asiento dé lo mismo.
 */
async function deTurno(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [t] = await ctx.q<{ estado: string; sucursal_id: string; caja: string; fecha: string; declarado: Record<string, number> | null; esperado: Record<string, number> | null }>(
    `SELECT t.estado, c.sucursal_id, c.nombre AS caja, ${FECHA_CL('t.cerrado_en')} AS fecha, t.declarado, t.esperado
       FROM turnos_caja t JOIN cajas c ON c.id = t.caja_id WHERE t.id = $1`,
    [id],
  );
  if (!t || t.estado !== 'cerrado') return null;
  const centroCostoId = await ctx.centroDeSucursal(t.sucursal_id);
  const ventas = await ctx.q<{ id: string }>(`SELECT id FROM ventas WHERE turno_id = $1 AND estado = 'pagada' AND tipo_documento <> 'factura' AND id NOT IN (${TARDIAS})`, [id]);
  const despues = await ctx.q<{ medio: string; total: string }>(
    `SELECT p.medio, sum(p.monto) AS total FROM pagos p JOIN ventas v ON v.id = p.venta_id WHERE v.turno_id = $1 AND v.id IN (${TARDIAS}) GROUP BY p.medio`,
    [id],
  );
  const p = ctx.partida();
  if (ventas.length) await agregarVentas(ctx, p, ventas.map((v) => v.id), centroCostoId, null);
  let diferencia = 0;
  for (const medio of Object.keys(CUENTA_MEDIO)) {
    const d = Number(t.declarado?.[medio] ?? 0) - Number(t.esperado?.[medio] ?? 0) + Number(despues.find((x) => x.medio === medio)?.total ?? 0);
    diferencia += d;
    if (d > 0) {
      await p.debe(CUENTA_MEDIO[medio], d);
      await p.haber('sobrante_caja', d, { centroCostoId });
    } else if (d < 0) {
      await p.debe('faltante_caja', -d, { centroCostoId });
      await p.haber(CUENTA_MEDIO[medio], -d);
    }
  }
  const partes = [`${ventas.length} venta${ventas.length === 1 ? '' : 's'} sin factura`];
  if (diferencia) partes.push(`${diferencia > 0 ? 'sobrante' : 'faltante'} de ${pesos(Math.abs(diferencia))}`);
  return { fecha: t.fecha, glosa: `Cierre de turno de ${t.caja}: ${partes.join(', ')}`, partida: p };
}

/**
 * Venta sin conexión que subió con su turno cerrado. La plata ya se contó en el cierre, donde quedó como sobrante (o tapó
 * un faltante): por eso, además de la venta, se corrige esa diferencia por el mismo monto en cada medio de pago.
 */
async function deVentaTardia(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [v] = await ctx.q<{ numero: string; sucursal_id: string; caja: string; fecha: string; antes: Record<string, number> }>(
    `SELECT v.numero, v.sucursal_id, c.nombre AS caja, x.fecha_contable::text AS fecha, x.cuadre_antes AS antes
       FROM ventas_sin_conexion x JOIN ventas v ON v.id = x.venta_id JOIN cajas c ON c.id = v.caja_id
      WHERE v.id = $1 AND x.cuadre_antes IS NOT NULL AND v.estado = 'pagada'`,
    [id],
  );
  if (!v) return null;
  const centroCostoId = await ctx.centroDeSucursal(v.sucursal_id);
  const p = ctx.partida();
  await agregarVentas(ctx, p, [id], centroCostoId, null);
  const pagos = await ctx.q<{ medio: string; monto: string }>(`SELECT medio, sum(monto) AS monto FROM pagos WHERE venta_id = $1 GROUP BY medio ORDER BY medio`, [id]);
  for (const pago of pagos) {
    const monto = Number(pago.monto);
    const sobraba = Math.min(Math.max(Number(v.antes[pago.medio] ?? 0), 0), monto);
    await p.debe('sobrante_caja', sobraba, { centroCostoId });
    await p.debe('faltante_caja', monto - sobraba, { centroCostoId });
    await p.haber(CUENTA_MEDIO[pago.medio] ?? 'banco', monto);
  }
  return { fecha: v.fecha, glosa: `Venta N° ${v.numero} hecha sin conexión en ${v.caja}, recibida con el turno cerrado`, partida: p };
}

/** Retiro de efectivo: Debe efectivo en tránsito / Haber caja. Ingreso: al revés. */
async function deMovimientoCaja(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [m] = await ctx.q<{ tipo: string; monto: string; motivo: string; devolucion_id: string | null; fecha: string }>(
    `SELECT m.tipo, m.monto, m.motivo, COALESCE(m.devolucion_id, m.garantia_id, m.propina_id) AS devolucion_id, ${FECHA_CL('m.creado_en')} AS fecha FROM movimientos_caja m WHERE m.id = $1::bigint`,
    [id],
  );
  // El efectivo de una devolución, de una garantía devuelta o de una entrega de propinas ya está en su asiento.
  if (!m || m.devolucion_id) return null;
  const p = ctx.partida();
  const monto = Number(m.monto);
  if (m.tipo === 'retiro') {
    await p.debe('efectivo_transito', monto);
    await p.haber('caja', monto);
  } else {
    await p.debe('caja', monto);
    await p.haber('efectivo_transito', monto);
  }
  return { fecha: m.fecha, glosa: `${m.tipo === 'retiro' ? 'Retiro' : 'Ingreso'} de caja: ${m.motivo}`, partida: p };
}

/** Devolución: reverso de la venta por lo devuelto (contra el medio de devolución) y del costo de lo que reingresa. */
async function deDevolucion(ctx: Contexto, id: string): Promise<Borrador | null> {
  const q = ctx.q;
  const [d] = await q<{
    venta_id: string; total: string; medio: string; cliente_id: string | null; numero: string; tipo_documento: string; sucursal_id: string; fecha: string;
    fecha_venta: string; con_documento: boolean; aplicado_saldo: string;
  }>(
    `SELECT d.venta_id, d.total, d.medio, d.cliente_id, v.numero, v.tipo_documento, v.sucursal_id, ${FECHA_CL('d.creada_en')} AS fecha, ${FECHA_CL('v.creada_en')}::text AS fecha_venta, d.aplicado_saldo,
            EXISTS (SELECT 1 FROM documentos doc WHERE doc.venta_id = v.id) AS con_documento
       FROM devoluciones d JOIN ventas v ON v.id = d.venta_id WHERE d.id = $1`,
    [id],
  );
  if (!d) return null;
  const lineas = await q<FilaLineaGuardada & { categoria_id: string | null }>(
    `SELECT dl.cantidad, vl.precio_unitario, vl.descuento_porcentaje, dl.descuento_promocion, vl.exento, vl.codigo_impuesto, vl.tasa_impuesto, pr.categoria_id
       FROM devolucion_lineas dl JOIN venta_lineas vl ON vl.venta_id = $2 AND vl.linea = dl.linea JOIN productos pr ON pr.id = vl.producto_id
      WHERE dl.devolucion_id = $1 ORDER BY dl.linea`,
    [id, d.venta_id],
  );
  // Mismo cálculo que hizo la devolución: con documento tributario, la nota de crédito usa precios netos.
  const modo = d.con_documento ? 'factura' : (d.tipo_documento as 'boleta' | 'factura');
  const totales = calcularTotales(lineas.map(lineaGuardada), modo, await tasaIva(q, d.fecha_venta));
  const total = Number(d.total);
  const iva = totales.iva + (total - totales.total);
  const centroCostoId = await ctx.centroDeSucursal(d.sucursal_id);
  const p = ctx.partida();
  await agregarIngresos(
    ctx, p, totales.neto,
    lineas.map((l, i) => ({ categoriaId: l.categoria_id, peso: l.exento ? 0 : totales.lineas[i].total })).filter((x) => x.peso > 0),
    centroCostoId, -1,
  );
  await p.debe('venta.exenta', totales.exento, { centroCostoId });
  await p.debe('iva.debito', iva);
  await p.debe('ila', totales.impuestoAdicional);
  const cliente = d.tipo_documento === 'factura' ? d.cliente_id : null;
  // Venta a crédito: la nota de crédito rebaja primero el saldo pendiente; solo el exceso se devuelve en dinero.
  const aplicado = cliente ? Number(d.aplicado_saldo) : 0;
  const devuelto = total - aplicado;
  if (cliente) {
    await p.haber('clientes', total, { auxiliarTipo: 'cliente', auxiliarId: cliente });
    await p.debe('clientes', devuelto, { auxiliarTipo: 'cliente', auxiliarId: cliente });
  }
  if (devuelto > 0 && d.medio === 'efectivo') {
    // El efectivo sale redondeado a $10; la diferencia es redondeo.
    await p.haber('caja', redondearEfectivo(devuelto));
    const redondeo = p.diferencia();
    if (redondeo > 0) await p.haber('sobrante_caja', redondeo, { centroCostoId });
    if (redondeo < 0) await p.debe('faltante_caja', -redondeo, { centroCostoId });
  } else if (devuelto > 0) {
    await p.haber(CUENTA_MEDIO[d.medio] ?? 'banco', devuelto);
  }
  await agregarCosto(ctx, p, 'devolucion', [id], centroCostoId, -1);
  return { fecha: d.fecha, glosa: `Devolución de la venta N° ${d.numero}`, partida: p };
}

/* ------------------------------------------------------------------------------------------------ stock */

/** Movimiento manual de stock: merma, ajuste o conteo, e ingreso sin compra; valorizado al costo del kardex. */
async function deMovimientoStock(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [m] = await ctx.q<{ tipo: string; cantidad: string; costo_unitario: string; origen_tipo: string | null; motivo: string | null; sucursal_id: string; categoria_id: string | null; producto: string; fecha: string }>(
    `SELECT m.tipo, m.cantidad, m.costo_unitario, m.origen_tipo, m.motivo, m.sucursal_id, pr.categoria_id, pr.nombre AS producto, ${FECHA_CL('m.creado_en')} AS fecha
       FROM movimientos_stock m JOIN productos pr ON pr.id = m.producto_id WHERE m.id = $1::bigint`,
    [id],
  );
  if (!m || m.origen_tipo || !['ingreso', 'ajuste', 'merma'].includes(m.tipo)) return null;
  const cantidad = Number(m.cantidad);
  const valor = Math.round(Math.abs(cantidad) * Number(m.costo_unitario));
  const centroCostoId = await ctx.centroDeSucursal(m.sucursal_id);
  const ref = { referenciaId: m.categoria_id, centroCostoId };
  const p = ctx.partida();
  if (m.tipo === 'merma') {
    await p.debe('merma', valor, { centroCostoId });
    await p.haber('inventario', valor, ref);
  } else if (m.tipo === 'ingreso') {
    // Sin compra que lo respalde no es una ganancia: queda en un pasivo transitorio que el contador regulariza
    // contra el capital (stock inicial) o contra la factura cuando se registra.
    await p.debe('inventario', valor, ref);
    await p.haber('ingreso_sin_documento', valor);
  } else if (cantidad > 0) {
    await p.debe('inventario', valor, ref);
    await p.haber('ajuste_inventario', valor, { centroCostoId });
  } else {
    await p.debe('ajuste_inventario', valor, { centroCostoId });
    await p.haber('inventario', valor, ref);
  }
  const etiqueta = m.tipo === 'merma' ? 'Merma' : m.tipo === 'ingreso' ? 'Ingreso manual' : 'Ajuste de stock';
  return { fecha: m.fecha, glosa: `${etiqueta}: ${m.producto}${m.motivo ? ` (${m.motivo})` : ''}`, partida: p };
}

/* ------------------------------------------------------------------------------------------------ compras */

/** Recepción de una orden de compra: Debe inventario / Haber recepciones por facturar, al costo de la orden. */
async function deRecepcion(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [r] = await ctx.q<{ numero: string; sucursal_id: string; proveedor_id: string; oc: string | null; razon_social: string; fecha: string }>(
    `SELECT r.numero, r.sucursal_id, r.proveedor_id, o.numero AS oc, p.razon_social, ${FECHA_CL('r.recibida_en')} AS fecha
       FROM recepciones r JOIN proveedores p ON p.id = r.proveedor_id LEFT JOIN ordenes_compra o ON o.id = r.orden_compra_id WHERE r.id = $1`,
    [id],
  );
  if (!r) return null;
  const filas = await ctx.q<{ categoria_id: string | null; valor: string }>(
    `SELECT pr.categoria_id, sum(l.cantidad * l.costo_unitario) AS valor FROM recepcion_lineas l JOIN productos pr ON pr.id = l.producto_id
      WHERE l.recepcion_id = $1 GROUP BY pr.categoria_id ORDER BY pr.categoria_id NULLS FIRST`,
    [id],
  );
  const centroCostoId = await ctx.centroDeSucursal(r.sucursal_id);
  const p = ctx.partida();
  for (const f of filas) {
    const valor = Math.round(Number(f.valor));
    await p.debe('inventario', valor, { referenciaId: f.categoria_id, centroCostoId });
    await p.haber('recepciones_por_facturar', valor, { centroCostoId, auxiliarTipo: 'proveedor', auxiliarId: r.proveedor_id });
  }
  return { fecha: r.fecha, glosa: `Recepción N° ${r.numero}${r.oc ? ` (OC N° ${r.oc})` : ''} de ${r.razon_social}`, partida: p };
}

/**
 * Documento de proveedor aceptado. Mercadería: Debe inventario (o recepciones por facturar por lo ya recibido contra la
 * orden, con la diferencia a diferencias de precio); gasto: la cuenta de su categoría; IVA crédito o no recuperable;
 * Haber proveedores (u honorarios por pagar) por lo que se le debe, y la retención (honorarios o IVA retenido de la
 * factura de compra). La nota de crédito es al revés; si acredita una devolución de mercadería, lo que costó lo acreditado
 * sale de la mercadería devuelta y la diferencia con el neto de la nota va a diferencias de precio.
 */
async function deCompra(ctx: Contexto, id: string): Promise<Borrador | null> {
  const q = ctx.q;
  const [c] = await q<Record<string, any>>(
    `SELECT c.*, p.razon_social FROM compras c JOIN proveedores p ON p.id = c.proveedor_id WHERE c.id = $1`,
    [id],
  );
  if (!c || c.estado !== 'aceptada') return null;
  const tipo = c.tipo as string;
  const s = tipo === 'nota_credito' ? -1 : 1;
  const centroCostoId = await ctx.centroDeSucursal(c.sucursal_id);
  const lineas = await q<{ producto_id: string | null; categoria_gasto_id: string | null; clase_activo_id: string | null; cantidad: string; factor: string; total: string; impuesto: string; categoria_id: string | null }>(
    `SELECT l.producto_id, l.categoria_gasto_id, l.clase_activo_id, l.cantidad, l.factor, l.total, l.impuesto, pr.categoria_id
       FROM compra_lineas l LEFT JOIN productos pr ON pr.id = l.producto_id WHERE l.compra_id = $1 ORDER BY l.linea`,
    [id],
  );
  const neto = Number(c.neto), exento = Number(c.exento), iva = Number(c.iva), noRecuperable = Number(c.iva_no_recuperable);
  const total = Number(c.total), retencion = Number(c.retencion);
  // Las líneas de una boleta traen el IVA incluido: se reparten sobre neto + exento. El impuesto al costo de cada
  // línea (como el de las bebidas) es parte de su costo (no se recupera al vender al consumidor final).
  const base = neto + exento;
  const montos = lineas.length ? prorratear(base, lineas.map((l) => Number(l.total))).map((m, i) => m + Number(lineas[i].impuesto)) : [base];
  let costoRecepcion: Map<string, number> | null = null;
  if (!c.ingresa_stock && c.orden_compra_id && !['nota_credito', 'nota_debito'].includes(tipo)) {
    const filas = await q<{ producto_id: string; costo: string }>(
      `SELECT rl.producto_id, sum(rl.cantidad * rl.costo_unitario) / NULLIF(sum(rl.cantidad), 0) AS costo
         FROM recepcion_lineas rl JOIN recepciones r ON r.id = rl.recepcion_id WHERE r.orden_compra_id = $1 GROUP BY rl.producto_id`,
      [c.orden_compra_id],
    );
    if (filas.length) costoRecepcion = new Map(filas.map((f) => [f.producto_id, Number(f.costo)]));
  }
  // Hito C7.2: una compra vinculada a una importación carga mercaderías en tránsito en vez de inventario o gasto (el IVA
  // sigue siendo crédito fiscal); se salda al costear la importación.
  const importacion = Boolean(c.importacion_id) && tipo !== 'nota_credito' && tipo !== 'nota_debito';
  const p = ctx.partida();
  // Cuenta de la primera línea: recibe los otros impuestos del documento y los pesos de redondeo.
  let principal = null as { cuentaId: string } | null;
  const cargar = async (clave: ClaveDeterminacion, monto: number, referenciaId: string | null) => {
    principal ??= { cuentaId: await ctx.det.cuenta(clave, referenciaId) };
    await p.debe(clave, s * monto, { referenciaId, centroCostoId });
  };
  if (c.devolucion_proveedor_id) {
    const [{ costo }] = await q<{ costo: string }>(`SELECT COALESCE(sum(costo), 0) AS costo FROM devolucion_proveedor_creditos WHERE compra_id = $1`, [id]);
    await p.haber('devoluciones_proveedor', Number(costo), { centroCostoId });
    principal = { cuentaId: await ctx.det.cuenta('diferencia_precio') };
    await p.haber(principal, montos.reduce((t, m) => t + m, 0) - Number(costo), { centroCostoId });
  }
  for (const [i, monto] of c.devolucion_proveedor_id ? [] : [...montos.entries()]) {
    const l = lineas[i];
    if (importacion && !l?.clase_activo_id) {
      await cargar('mercaderias_transito', monto, null);
    } else if (!l) {
      await cargar('gasto', monto, null);
    } else if (l.producto_id) {
      if (tipo === 'nota_credito' || tipo === 'nota_debito') {
        await cargar('diferencia_precio', monto, null);
      } else if (costoRecepcion) {
        // Lo recibido contra la orden ya está en el inventario: se salda la recepción por facturar a su costo.
        const recibido = Math.round(Number(l.cantidad) * Number(l.factor) * (costoRecepcion.get(l.producto_id) ?? 0));
        await cargar('recepciones_por_facturar', recibido, null);
        await p.debe('diferencia_precio', s * (monto - recibido), { centroCostoId });
      } else {
        await cargar('inventario', monto, l.categoria_id);
      }
    } else if (l.clase_activo_id) {
      // Activo fijo: la cuenta de su clase en lugar del gasto (el activo se da de alta al aceptar la compra).
      await cargar('activo_fijo', monto, l.clase_activo_id);
    } else {
      await cargar('gasto', monto, l.categoria_gasto_id);
    }
  }
  await p.debe('iva.credito', s * (iva - noRecuperable));
  await p.debe('iva.anticipado', s * Number(c.iva_anticipado));
  await p.debe('iva.no_recuperable', s * noRecuperable, { centroCostoId });
  // En moneda extranjera (hito C7.1) la línea del proveedor lleva el monto de origen y el tipo de cambio del documento.
  const origen = c.moneda && c.moneda !== 'CLP' ? { moneda: c.moneda as Moneda, monto: Number(c.total_origen), tipoCambio: Number(c.tipo_cambio) } : null;
  const proveedor = { auxiliarTipo: 'proveedor' as const, auxiliarId: c.proveedor_id as string, origen };
  const honorarios = tipo === 'boleta_honorarios';
  await p.haber(honorarios ? 'honorarios_por_pagar' : 'proveedores', s * (total - retencion), proveedor);
  if (retencion) await p.haber(tipo === 'factura_compra' ? 'iva.retenido' : 'retencion_honorarios', s * retencion);
  // Otros impuestos (los que no van al costo ni son anticipo de IVA) y pesos de redondeo del documento.
  const resto = p.diferencia();
  if (resto && principal) await p.haber(principal, resto, { centroCostoId });
  const folio = c.folio ? ` N° ${c.folio}` : '';
  return { fecha: fechaIso(c.fecha_emision)!, glosa: `${ETIQUETA_COMPRA[tipo] ?? tipo}${folio} de ${c.razon_social}`, partida: p };
}

/**
 * Pago a proveedor: Debe proveedores (u honorarios por pagar), y anticipos a proveedores por lo que se pagó sin documento /
 * Haber banco o caja (efectivo).
 *
 * En moneda extranjera (hito C7.1): Debe proveedores por lo rebajado de los documentos a su valor registrado (el del
 * documento o el último ajustado), en moneda de origen; Haber la tesorería por lo pagado al tipo de cambio del pago
 * (en origen si la cuenta es de la misma moneda). La diferencia es la diferencia de cambio realizada.
 */
async function dePago(ctx: Contexto, id: string): Promise<Borrador | null> {
  const [pg] = await ctx.q<{
    numero: string; proveedor_id: string; fecha: Date | string; medio: string; estado: string; razon_social: string; cuenta_id: string | null;
    monto: string; anticipo: string; moneda: Moneda; monto_origen: string | null; tipo_cambio: string | null; moneda_cuenta: string | null;
  }>(
    `SELECT p.numero, p.proveedor_id, p.fecha, p.medio, p.estado, pr.razon_social, ct.cuenta_id, p.monto, p.anticipo, p.moneda, p.monto_origen, p.tipo_cambio,
            ct.moneda AS moneda_cuenta
       FROM pagos_proveedores p JOIN proveedores pr ON pr.id = p.proveedor_id LEFT JOIN cuentas_tesoreria ct ON ct.id = p.cuenta_tesoreria_id
      WHERE p.id = $1`,
    [id],
  );
  if (!pg || pg.estado !== 'vigente') return null;
  const aplicaciones = await ctx.q<{ honorarios: boolean; moneda: Moneda; monto: string; monto_origen: string | null }>(
    `SELECT c.tipo = 'boleta_honorarios' AS honorarios, c.moneda, sum(a.monto) AS monto, sum(a.monto_origen) AS monto_origen
       FROM pago_aplicaciones a JOIN compras c ON c.id = a.compra_id
      WHERE a.pago_id = $1 GROUP BY 1, 2 ORDER BY 1, 2`,
    [id],
  );
  const p = ctx.partida();
  let total = 0;
  for (const a of aplicaciones) {
    const monto = Number(a.monto);
    const origen = a.moneda !== 'CLP' && a.monto_origen !== null
      ? { moneda: a.moneda, monto: Number(a.monto_origen), tipoCambio: redondearTipoCambio(monto / Number(a.monto_origen)) }
      : null;
    await p.debe(a.honorarios ? 'honorarios_por_pagar' : 'proveedores', monto, { auxiliarTipo: 'proveedor', auxiliarId: pg.proveedor_id, origen });
    total += monto;
  }
  await p.debe('anticipos_proveedores', Number(pg.anticipo), { auxiliarTipo: 'proveedor', auxiliarId: pg.proveedor_id });
  total += Number(pg.anticipo);
  const tesoreria = pg.medio === 'efectivo' ? 'caja' : pg.cuenta_id ? { cuentaId: pg.cuenta_id } : 'banco';
  if (pg.moneda === 'CLP') {
    await p.haber(tesoreria, total);
  } else {
    const pagado = Number(pg.monto);
    const enOrigen = pg.medio !== 'efectivo' && pg.moneda_cuenta === pg.moneda;
    await p.haber(tesoreria, pagado, enOrigen ? { origen: { moneda: pg.moneda, monto: Number(pg.monto_origen), tipoCambio: Number(pg.tipo_cambio) } } : {});
    // Se pagó más pesos de lo registrado: pérdida; menos: ganancia.
    if (pagado > total) await p.debe('diferencia_cambio_perdida', pagado - total);
    if (pagado < total) await p.haber('diferencia_cambio_ganancia', total - pagado);
  }
  return { fecha: fechaIso(pg.fecha)!, glosa: `Pago N° ${pg.numero} a ${pg.razon_social} (${pg.medio})`, partida: p };
}

const CONSTRUCTORES: Record<Origen, (ctx: Contexto, id: string) => Promise<Borrador | null>> = {
  venta: deVenta,
  turno: deTurno,
  movimiento_caja: deMovimientoCaja,
  devolucion: deDevolucion,
  movimiento_stock: deMovimientoStock,
  recepcion: deRecepcion,
  compra: deCompra,
  pago_proveedor: dePago,
  nota_debito: deNotaDebito,
  cobro: deCobro,
  deposito_cheque: deDepositoCheque,
  protesto_cheque: deProtestoCheque,
  traspaso: deTraspaso,
  rendicion: deRendicion,
  credito_bancario: deCreditoBancario,
  cuota_credito: deCuotaCredito,
  inversion: deInversion,
  rescate_inversion: deRescateInversion,
  castigo: deCastigo,
  cesion: deCesion,
  cesion_pagada: deCesionPagada,
  conciliacion: deConciliacion,
  pago_f29: dePagoF29,
  reembolso_anticipo: deReembolsoAnticipo,
  iva_proporcional: deIvaProporcional,
  ila_credito: deIlaCredito,
  alta_activo: deAltaActivo,
  baja_activo: deBajaActivo,
  depreciacion: deDepreciacion,
  ajuste_ifrs: deAjusteIfrs,
  ingreso_diferido: deIngresoDiferido,
  diferencia_cambio: deDiferenciaCambio,
  pago_din: dePagoDin,
  costeo_importacion: deCosteoImportacion,
  orden_produccion: deOrdenProduccion,
  traslado: deTraslado,
  despacho: deDespacho,
  venta_tardia: deVentaTardia,
  garantia_devuelta: deGarantiaDevuelta,
  propina_entregada: dePropinaEntregada,
  sueldos: deSueldos,
  pago_sueldos: dePagoSueldos,
  uso_anticipo_cliente: deUsoAnticipoCliente,
  uso_anticipo_proveedor: deUsoAnticipoProveedor,
  devolucion_proveedor: deDevolucionProveedor,
  cierre_devolucion_proveedor: deCierreDevolucionProveedor,
};

/* ------------------------------------------------------------------------------------------------ pendientes */

/**
 * Hechos con montos que deberían tener asiento, con su fecha contable. Lo usan el resumen (para contar los que no
 * tienen asiento vigente) y la recontabilización.
 */
export const HECHOS_SQL = `
  SELECT 'venta' AS origen, v.id::text AS id, ${FECHA_CL('v.creada_en')}::date AS fecha FROM ventas v
   WHERE v.tipo_documento IN ('factura', 'factura_exportacion') AND v.estado = 'pagada'
  UNION ALL
  SELECT 'turno', t.id::text, ${FECHA_CL('t.cerrado_en')}::date FROM turnos_caja t
   WHERE t.estado = 'cerrado'
     AND (EXISTS (SELECT 1 FROM ventas v WHERE v.turno_id = t.id AND v.estado = 'pagada' AND v.tipo_documento <> 'factura' AND v.id NOT IN (${TARDIAS}))
          -- ¿Cerró con diferencia? Si después llegaron ventas, lo esperado cambió: vale lo que había antes de la primera.
          OR COALESCE((SELECT EXISTS (SELECT 1 FROM jsonb_each_text(x.cuadre_antes) m WHERE m.value::bigint <> 0)
                         FROM ventas_sin_conexion x JOIN ventas v ON v.id = x.venta_id
                        WHERE v.turno_id = t.id AND x.cuadre_antes IS NOT NULL ORDER BY x.recibida_en LIMIT 1),
                      t.declarado IS DISTINCT FROM t.esperado))
  UNION ALL
  SELECT 'venta_tardia', x.venta_id::text, x.fecha_contable FROM ventas_sin_conexion x WHERE x.cuadre_antes IS NOT NULL
  UNION ALL
  SELECT 'movimiento_caja', m.id::text, ${FECHA_CL('m.creado_en')}::date FROM movimientos_caja m WHERE m.devolucion_id IS NULL AND m.garantia_id IS NULL AND m.propina_id IS NULL
  UNION ALL
  SELECT 'propina_entregada', e.id::text, ${FECHA_CL('e.creada_en')}::date FROM propinas_entregas e WHERE e.estado = 'vigente'
  UNION ALL
  SELECT 'sueldos', x.id::text, x.fecha FROM sueldos x WHERE x.estado = 'vigente'
  UNION ALL
  SELECT 'pago_sueldos', x.id::text, x.fecha FROM sueldos_pagos x WHERE x.estado = 'vigente'
  UNION ALL
  SELECT 'garantia_devuelta', g.id::text, ${FECHA_CL('g.creada_en')}::date FROM garantias_envases g WHERE g.tipo = 'devolucion'
  UNION ALL
  SELECT 'devolucion', d.id::text, ${FECHA_CL('d.creada_en')}::date FROM devoluciones d
  UNION ALL
  SELECT 'movimiento_stock', m.id::text, ${FECHA_CL('m.creado_en')}::date FROM movimientos_stock m
   WHERE m.origen_tipo IS NULL AND m.tipo IN ('ingreso', 'ajuste', 'merma') AND round(abs(m.cantidad * m.costo_unitario)) > 0
  UNION ALL
  SELECT 'recepcion', r.id::text, ${FECHA_CL('r.recibida_en')}::date FROM recepciones r
   WHERE EXISTS (SELECT 1 FROM recepcion_lineas l WHERE l.recepcion_id = r.id AND l.cantidad * l.costo_unitario >= 0.5)
  UNION ALL
  SELECT 'compra', c.id::text, c.fecha_emision FROM compras c WHERE c.estado = 'aceptada' AND c.total > 0
  UNION ALL
  SELECT 'pago_proveedor', p.id::text, p.fecha FROM pagos_proveedores p WHERE p.estado = 'vigente'
  UNION ALL
  SELECT 'nota_debito', v.id::text, ${FECHA_CL('v.creada_en')}::date FROM ventas v WHERE v.tipo_documento = 'nota_debito' AND v.estado = 'pagada'
  UNION ALL
  SELECT 'cobro', c.id::text, c.fecha FROM cobros c WHERE c.estado = 'vigente'
  UNION ALL
  SELECT 'uso_anticipo_cliente', u.id::text, u.fecha FROM usos_anticipo_cliente u WHERE u.estado = 'vigente'
  UNION ALL
  SELECT 'uso_anticipo_proveedor', u.id::text, u.fecha FROM usos_anticipo_proveedor u WHERE u.estado = 'vigente'
  UNION ALL
  SELECT 'devolucion_proveedor', dp.id::text, dp.fecha FROM devoluciones_proveedor dp WHERE dp.estado <> 'anulada' AND dp.costo > 0
  UNION ALL
  SELECT 'cierre_devolucion_proveedor', dp.id::text, ${FECHA_CL('dp.cerrada_en')}::date FROM devoluciones_proveedor dp
   WHERE dp.estado = 'cerrada' AND dp.costo > ${ACREDITADO_SQL('dp.id')}
  UNION ALL
  SELECT 'deposito_cheque', ch.id::text, ch.fecha_deposito FROM cheques ch WHERE ch.tipo = 'recibido' AND ch.fecha_deposito IS NOT NULL
  UNION ALL
  SELECT 'protesto_cheque', ch.id::text, ch.fecha_protesto FROM cheques ch WHERE ch.tipo = 'recibido' AND ch.estado = 'protestado'
  UNION ALL
  SELECT 'traspaso', t.id::text, t.fecha FROM traspasos_tesoreria t
  UNION ALL
  SELECT 'rendicion', r.id::text, r.rendida_en FROM rendiciones r
   WHERE r.rendida_en IS NOT NULL AND EXISTS (SELECT 1 FROM rendicion_gastos g WHERE g.rendicion_id = r.id)
  UNION ALL
  SELECT 'credito_bancario', cb.id::text, cb.fecha_inicio FROM creditos_bancarios cb WHERE cb.estado <> 'anulado'
  UNION ALL
  SELECT 'cuota_credito', cc.credito_id::text || ':' || cc.numero, cc.pagada_en FROM credito_cuotas cc WHERE cc.pagada_en IS NOT NULL
  UNION ALL
  SELECT 'inversion', i.id::text, i.fecha_inicio FROM inversiones i WHERE i.estado <> 'anulada'
  UNION ALL
  SELECT 'rescate_inversion', i.id::text, i.fecha_rescate FROM inversiones i WHERE i.estado = 'rescatada'
  UNION ALL
  SELECT 'castigo', k.id::text, k.fecha FROM castigos k
  UNION ALL
  SELECT 'cesion', ce.id::text, ce.fecha FROM cesiones ce
  UNION ALL
  SELECT 'cesion_pagada', ce.id::text, ce.fecha_pago_deudor FROM cesiones ce WHERE ce.estado = 'pagada_por_deudor' AND ce.con_responsabilidad
  UNION ALL
  SELECT 'conciliacion', co.id::text, mb.fecha FROM conciliaciones co JOIN movimientos_banco mb ON mb.id = co.movimiento_id
   WHERE co.estado = 'confirmada' AND (co.regla IN ('transbank', 'deposito') OR co.cuenta_id IS NOT NULL)
  UNION ALL
  SELECT 'pago_f29', d.id::text, d.pagada_en FROM declaraciones d WHERE d.formulario = 'F29' AND d.pagada_en IS NOT NULL AND d.monto_pagado IS NOT NULL
  UNION ALL
  SELECT 'reembolso_anticipo', ra.id::text, ra.fecha FROM reembolsos_anticipo ra WHERE ra.estado = 'vigente'
  UNION ALL
  SELECT CASE l->>'clave' WHEN 'ila_credito' THEN 'ila_credito' ELSE 'iva_proporcional' END, d.id::text,
         LEAST(d.presentada_en, ((d.periodo || '-01')::date + interval '1 month' - interval '1 day')::date) FROM declaraciones d CROSS JOIN jsonb_array_elements(d.lineas) l
   WHERE d.formulario = 'F29' AND d.estado IN ('presentada', 'pagada') AND l->>'clave' IN ('uso_comun_sin_credito', 'ila_credito') AND (l->>'monto')::numeric <> 0
  UNION ALL
  SELECT 'alta_activo', af.id::text, af.fecha_alta FROM activos af WHERE af.compra_id IS NULL
  UNION ALL
  SELECT 'baja_activo', af.id::text, af.fecha_baja FROM activos af WHERE af.estado = 'dado_de_baja'
  UNION ALL
  SELECT DISTINCT 'depreciacion', dp.periodo::text, ((dp.periodo || '-01')::date + interval '1 month' - interval '1 day')::date
    FROM depreciaciones dp WHERE dp.monto > 0
  UNION ALL
  SELECT 'ingreso_diferido', i.id::text, i.fecha FROM ingresos_diferidos i WHERE i.estado <> 'anulado'
  UNION ALL
  SELECT 'pago_din', im.id::text, im.pago_fecha FROM importaciones im WHERE im.pago_fecha IS NOT NULL AND im.iva + im.derechos + im.otros_impuestos > 0
  UNION ALL
  SELECT 'costeo_importacion', im.id::text, im.costeada_en FROM importaciones im WHERE im.estado = 'costeada' AND im.costo_total > 0
  UNION ALL
  SELECT 'orden_produccion', op.id::text, ${FECHA_CL('op.terminada_en')}::date FROM ordenes_produccion op WHERE op.estado = 'terminada' AND op.costo_real > 0
  UNION ALL
  SELECT 'traslado', tr.id::text, ${FECHA_CL('tr.recibido_en')}::date FROM traslados tr
   WHERE tr.estado = 'recibido' AND EXISTS (SELECT 1 FROM centros_costo cc WHERE cc.sucursal_id IN (tr.origen_id, tr.destino_id) AND cc.activo)
     AND EXISTS (SELECT 1 FROM traslado_lineas l WHERE l.traslado_id = tr.id AND l.cantidad * l.costo_unitario >= 0.5)
  UNION ALL
  SELECT 'despacho', de.id::text, de.fecha FROM despachos de
   WHERE de.tipo = 'venta' AND de.estado <> 'anulado'
     AND EXISTS (SELECT 1 FROM movimientos_stock m WHERE m.origen_tipo = 'despacho' AND m.origen_id = de.id AND -m.cantidad * m.costo_unitario >= 0.5)`;
// Los ajustes IFRS y las diferencias de cambio no son hechos: los decide el contador cada mes (no se recontabilizan solos).


/** Hechos del rango sin asiento vigente, del más antiguo al más nuevo. */
export async function hechosSinAsiento(q: Q, desde: string, hasta: string): Promise<{ origen: Origen; id: string; fecha: string }[]> {
  const filas = await q<{ origen: Origen; id: string; fecha: string }>(
    `SELECT h.origen, h.id, h.fecha::text AS fecha FROM (${HECHOS_SQL}) h
      WHERE h.fecha BETWEEN $1::date AND $2::date
        AND NOT EXISTS (SELECT 1 FROM asientos a WHERE a.origen = h.origen AND a.origen_id = h.id AND a.vigente AND a.tipo <> 'reversa')
      ORDER BY h.fecha, h.origen, h.id`,
    [desde, hasta],
  );
  return filas;
}

export async function contarSinAsiento(q: Q, desde: string, hasta: string): Promise<number> {
  const [{ n }] = await q<{ n: number }>(
    `SELECT count(*)::int AS n FROM (${HECHOS_SQL}) h
      WHERE h.fecha BETWEEN $1::date AND $2::date
        AND NOT EXISTS (SELECT 1 FROM asientos a WHERE a.origen = h.origen AND a.origen_id = h.id AND a.vigente AND a.tipo <> 'reversa')`,
    [desde, hasta],
  );
  return n;
}
