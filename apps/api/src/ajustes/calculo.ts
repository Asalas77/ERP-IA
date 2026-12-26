import { finDeMes } from '../activos/depreciacion';
import { ajusteArrendamientos } from '../arrendamientos/datos';
import { ajusteIndemnizacion } from '../beneficios/datos';
import { partidasPorCobrar } from '../cobranza/antiguedad';
import { Q } from '../comun/db.service';
import { diasEntre, fechaIso, sumarDias } from '../comun/fechas';
import { politicaVigente, SIN_CIERRES } from '../contabilidad/estados.service';
import { Determinacion } from '../contabilidad/motor';
import { ClaveDeterminacion } from '../contabilidad/plan';
import { enTransitoAl } from '../inventario/en-transito';
import {
  calcularDeterioro, HistoriaDeterioro, saldosPorTramo, TasaTramo, tasasAUsar, tasasHistoricas, TramoCalculado, TramoDeterioro,
} from './deterioro-deudores';
import { AVISO_TRANSPARENTE, calcularImpuestosDiferidos, Diferencia, SaldoBalance } from './impuestos-diferidos';
import { calcularIngresosDiferidos, Reconocimiento } from './ingresos-diferidos';
import { BaseVacaciones, calcularVacaciones, elegirBase, TrabajadorVacaciones } from './vacaciones';
import { calcularVnr, ProductoVnr, ProductoVnrCalculado } from './vnr';
import { tasaIva } from '../impuestos/parametros';
import { parametros } from '../parametros/parametros';
import { pesos } from '../comun/pesos';

/**
 * Datos y cálculo de los ajustes IFRS de un mes. Las fórmulas son funciones puras (un archivo por tipo); aquí se leen
 * los datos, se compara el objetivo con el saldo IFRS actual de la cuenta de estimación o provisión y se arman las
 * líneas del asiento. Lo usan el servicio de ajustes, el constructor del asiento automático (que recalcula al
 * registrar), la verificación del cierre de mes y la transición a IFRS.
 */

// Hito C9.3: arrendamientos e indemnización por años de servicio, antes de impuestos diferidos (que recoge sus diferencias).
export const TIPOS_AJUSTE = ['deterioro_deudores', 'vnr', 'vacaciones', 'ingresos_diferidos', 'arrendamientos', 'indemnizacion', 'impuestos_diferidos'] as const;
export type TipoAjuste = (typeof TIPOS_AJUSTE)[number];

export const TITULO_AJUSTE: Record<TipoAjuste, string> = {
  deterioro_deudores: 'Deterioro de deudores',
  vnr: 'Valor neto realizable de inventarios',
  vacaciones: 'Provisión de vacaciones',
  ingresos_diferidos: 'Ingresos diferidos',
  arrendamientos: 'Arrendamientos (derecho de uso)',
  indemnizacion: 'Indemnización por años de servicio',
  impuestos_diferidos: 'Impuestos diferidos',
};

/** Una línea del asiento: monto positivo al debe, negativo al haber. Sin libro: los dos. */
export interface LineaAjuste {
  cuenta: ClaveDeterminacion | { cuentaId: string };
  monto: number;
  libro: 'ifrs' | null;
}

export interface AjusteCalculado {
  tipo: TipoAjuste;
  titulo: string;
  objetivo: number;
  saldoActual: number;
  ajuste: number;
  /** El asiento movería algo (en impuestos diferidos puede haber cambio con un neto 0). */
  conCambios: boolean;
  detalle: Record<string, unknown> & { tipo: TipoAjuste };
  advertencias: string[];
  lineas: LineaAjuste[];
}

const periodoDe = (fecha: string) => fecha.slice(0, 7);
const mesesEntre = (desde: string, hasta: string) =>
  Number(hasta.slice(0, 4)) * 12 + Number(hasta.slice(5, 7)) - (Number(desde.slice(0, 4)) * 12 + Number(desde.slice(5, 7)));
/** El período `n` meses antes. */
function periodoMenos(periodo: string, n: number): string {
  let anio = Number(periodo.slice(0, 4));
  let mes = Number(periodo.slice(5, 7)) - n;
  while (mes < 1) {
    mes += 12;
    anio--;
  }
  return `${anio}-${String(mes).padStart(2, '0')}`;
}

/** Saldos deudores (debe − haber) de cada cuenta en los dos libros, desde el origen hasta la fecha (sin cierres anuales). */
export async function saldosLibros(q: Q, hasta: string): Promise<Map<string, { ifrs: number; tributario: number }>> {
  const filas = await q<{ cuenta_id: string; ifrs: string; tributario: string }>(
    `SELECT l.cuenta_id,
            COALESCE(sum(l.debe - l.haber) FILTER (WHERE l.libro IN ('ambos', 'ifrs')), 0) AS ifrs,
            COALESCE(sum(l.debe - l.haber) FILTER (WHERE l.libro IN ('ambos', 'tributario')), 0) AS tributario
       FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
      WHERE a.fecha <= $1::date AND ${SIN_CIERRES}
      GROUP BY l.cuenta_id`,
    [hasta],
  );
  return new Map(filas.map((f) => [f.cuenta_id, { ifrs: Number(f.ifrs), tributario: Number(f.tributario) }]));
}

/** Contexto de un cálculo: la fecha, la determinación de cuentas y los saldos a esa fecha (leídos una vez). */
export class ContextoAjuste {
  readonly det: Determinacion;
  private saldos?: Map<string, { ifrs: number; tributario: number }>;

  constructor(
    readonly q: Q,
    readonly tenantId: string,
    readonly fecha: string,
  ) {
    this.det = new Determinacion(q);
  }

  async saldosAl() {
    this.saldos ??= await saldosLibros(this.q, this.fecha);
    return this.saldos;
  }

  /** Saldo IFRS de la cuenta de una clave, en positivo para su lado natural (acreedor si `acreedor`). */
  async saldoIfrs(clave: ClaveDeterminacion, acreedor: boolean): Promise<number> {
    const cuenta = await this.det.cuenta(clave);
    const s = (await this.saldosAl()).get(cuenta)?.ifrs ?? 0;
    return acreedor ? -s : s;
  }
}

/* ------------------------------------------------------------------------------------------- deterioro */

/** Historia de ventas a crédito y tasas por tramo a una fecha (la matriz de deterioro). */
export async function tasasDeterioro(q: Q, fecha: string): Promise<{ historiaMeses: number; tasas: TasaTramo[]; advertencias: string[] }> {
  const [primera] = await q<{ fecha: string | null }>(
    `SELECT min((creada_en AT TIME ZONE 'America/Santiago')::date)::text AS fecha FROM ventas WHERE condicion = 'credito' AND estado = 'pagada'`,
  );
  const historiaMeses = primera?.fecha && primera.fecha <= fecha ? mesesEntre(primera.fecha, fecha) : 0;
  let historicas = { al_dia: null, '1_30': null, '31_60': null, '61_90': null, mas_90: null, mas_180: null } as Record<TramoDeterioro, number | null>;
  const { deterioroMeses, deterioroMesesMinimo } = await parametros(q);
  if (historiaMeses >= deterioroMesesMinimo) {
    // Saldos por tramo al cierre de cada mes del plazo (el mes de la fecha cuenta a la fecha).
    const n = Math.min(deterioroMeses, historiaMeses);
    const historia: HistoriaDeterioro = { saldosMensuales: [], castigos: [] };
    for (let i = 0; i < n; i++) {
      const al = i === 0 ? fecha : finDeMes(periodoMenos(periodoDe(fecha), i));
      const partidas = await partidasPorCobrar(q, al);
      historia.saldosMensuales.push(saldosPorTramo(partidas.map((p) => ({ saldo: p.saldo, diasAtraso: diasEntre(p.desde, al) }))));
    }
    const desde = sumarDias(finDeMes(periodoMenos(periodoDe(fecha), deterioroMeses)), 1);
    const castigos = await q<{ monto: string; fecha: string; vencimiento: string }>(
      `SELECT k.monto, k.fecha::text AS fecha, v.vencimiento::text AS vencimiento FROM castigos k JOIN ventas v ON v.id = k.venta_id
        WHERE k.fecha BETWEEN $1::date AND $2::date`,
      [desde, fecha],
    );
    historia.castigos = castigos.map((c) => ({ monto: Number(c.monto), diasAtraso: diasEntre(c.vencimiento, c.fecha) }));
    historicas = tasasHistoricas(historia);
  }
  const manuales = await q<{ tramo: TramoDeterioro; tasa_pct: string }>(`SELECT tramo, tasa_pct FROM matriz_deterioro WHERE origen = 'manual'`);
  const { tasas, advertencias } = tasasAUsar({ historiaMeses, mesesMinimos: deterioroMesesMinimo, historicas, manuales: Object.fromEntries(manuales.map((m) => [m.tramo, Number(m.tasa_pct)])) });
  return { historiaMeses, tasas, advertencias };
}

/** Saldo por tramo de los deudores a una fecha. */
async function saldosDeudores(q: Q, fecha: string) {
  const partidas = await partidasPorCobrar(q, fecha);
  return saldosPorTramo(partidas.map((p) => ({ saldo: p.saldo, diasAtraso: diasEntre(p.desde, fecha) })));
}

async function deterioro(c: ContextoAjuste, o: OpcionesTipo): Promise<AjusteCalculado> {
  const { historiaMeses, tasas, advertencias } = await tasasDeterioro(c.q, c.fecha);
  const r = calcularDeterioro(await saldosDeudores(c.q, c.fecha), tasas);
  const saldoActual = o.saldoCero ? 0 : await c.saldoIfrs('estimacion_deudores', true);
  const ajuste = r.objetivo - saldoActual;
  return {
    tipo: 'deterioro_deudores', titulo: TITULO_AJUSTE.deterioro_deudores, objetivo: r.objetivo, saldoActual, ajuste, conCambios: ajuste !== 0,
    detalle: { tipo: 'deterioro_deudores', historiaMeses, tramos: r.tramos satisfies TramoCalculado[], totalSaldo: r.totalSaldo },
    advertencias,
    lineas: [
      { cuenta: 'perdida_deterioro_deudores', monto: ajuste, libro: 'ifrs' },
      { cuenta: 'estimacion_deudores', monto: -ajuste, libro: 'ifrs' },
    ],
  };
}

/* ------------------------------------------------------------------------------------------- VNR */

export async function parametrosAjustes(q: Q): Promise<{ gastoVentaPct: number; diasSinRotacion: number; porDefecto: boolean }> {
  const [p] = await q<{ gasto_venta_pct: string; dias_sin_rotacion: number }>(`SELECT gasto_venta_pct, dias_sin_rotacion FROM ajustes_parametros LIMIT 1`);
  return p ? { gastoVentaPct: Number(p.gasto_venta_pct), diasSinRotacion: Number(p.dias_sin_rotacion), porDefecto: false } : { gastoVentaPct: 0, diasSinRotacion: 180, porDefecto: true };
}

async function vnr(c: ContextoAjuste, o: OpcionesTipo): Promise<AjusteCalculado> {
  const params = await parametrosAjustes(c.q);
  const desdeRotacion = sumarDias(c.fecha, -params.diasSinRotacion);
  // Stock a la fecha: el saldo del último movimiento del kardex de cada sucursal hasta ese día, más lo que ese día iba en
  // camino entre sucursales. El costo es el promedio vigente del producto (el kardex no guarda el promedio histórico).
  const filas = await c.q<{
    id: string; sku: string; nombre: string; precio: string; costo_promedio: string; exento: boolean; stock: string | null; primero: string | null; vendio: boolean;
    manual_monto: string | null; manual_motivo: string | null;
  }>(
    `WITH ultimos AS (
       SELECT DISTINCT ON (m.producto_id, m.sucursal_id) m.producto_id, m.saldo FROM movimientos_stock m
        WHERE (m.creado_en AT TIME ZONE 'America/Santiago')::date <= $1::date
        ORDER BY m.producto_id, m.sucursal_id, m.id DESC
     ), existencias AS (
       SELECT producto_id, saldo AS cantidad FROM ultimos
       UNION ALL SELECT producto_id, cantidad FROM ${enTransitoAl(`(($1::date + 1)::timestamp AT TIME ZONE 'America/Santiago')`)} t
     ), stock AS (SELECT producto_id, sum(cantidad) AS stock FROM existencias GROUP BY producto_id)
     SELECT p.id, p.sku, p.nombre, p.precio, p.costo_promedio, p.exento, s.stock, vm.monto AS manual_monto, vm.motivo AS manual_motivo,
            (SELECT min((m.creado_en AT TIME ZONE 'America/Santiago')::date)::text FROM movimientos_stock m WHERE m.producto_id = p.id) AS primero,
            EXISTS (SELECT 1 FROM movimientos_stock m WHERE m.producto_id = p.id AND m.tipo = 'venta'
                     AND (m.creado_en AT TIME ZONE 'America/Santiago')::date > $2::date
                     AND (m.creado_en AT TIME ZONE 'America/Santiago')::date <= $1::date) AS vendio
       FROM productos p LEFT JOIN stock s ON s.producto_id = p.id LEFT JOIN vnr_manual vm ON vm.producto_id = p.id
      WHERE p.tipo <> 'servicio' AND (s.stock > 0 OR vm.producto_id IS NOT NULL)
      ORDER BY p.nombre, p.sku`,
    [c.fecha, desdeRotacion],
  );
  const productos: ProductoVnr[] = filas.map((f) => ({
    productoId: f.id, sku: f.sku, nombre: f.nombre, stock: Number(f.stock ?? 0), costo: Number(f.costo_promedio), precio: Number(f.precio), exento: f.exento,
    // Sin rotación: lleva más de N días en el kardex y no se vendió en los últimos N días. Uno recién ingresado aún no.
    sinRotacion: !f.vendio && !!f.primero && f.primero <= desdeRotacion,
    manual: f.manual_monto === null ? null : { monto: Number(f.manual_monto), motivo: f.manual_motivo ?? '' },
  }));
  const r = calcularVnr(productos, params.gastoVentaPct, await tasaIva(c.q, c.fecha));
  const saldoActual = o.saldoCero ? 0 : await c.saldoIfrs('estimacion_vnr', true);
  const ajuste = r.objetivo - saldoActual;
  const sinRotacion = r.productos.filter((p) => p.sinRotacion && !p.manual).length;
  return {
    tipo: 'vnr', titulo: TITULO_AJUSTE.vnr, objetivo: r.objetivo, saldoActual, ajuste, conCambios: ajuste !== 0,
    detalle: {
      tipo: 'vnr', gastoVentaPct: params.gastoVentaPct, diasSinRotacion: params.diasSinRotacion, productos: r.productos satisfies ProductoVnrCalculado[],
      productosRevisados: r.revisados, totalAutomatico: r.totalAutomatico, totalManual: r.totalManual,
    },
    advertencias: sinRotacion
      ? [`${sinRotacion} producto${sinRotacion === 1 ? '' : 's'} sin rotación en ${params.diasSinRotacion} días: revisa si necesitan un ajuste manual`]
      : [],
    lineas: [
      { cuenta: 'perdida_vnr', monto: ajuste, libro: 'ifrs' },
      { cuenta: 'estimacion_vnr', monto: -ajuste, libro: 'ifrs' },
    ],
  };
}

/* ------------------------------------------------------------------------------------------- vacaciones */

export async function basesVacaciones(q: Q): Promise<(BaseVacaciones & { actualizadaEn: string })[]> {
  const filas = await q<{ periodo: string; trabajadores: TrabajadorVacaciones[] | null; monto_total: string | null; nota: string | null; actualizado_en: Date | string }>(
    `SELECT periodo, trabajadores, monto_total, nota, actualizado_en FROM vacaciones_base ORDER BY periodo`,
  );
  return filas.map((f) => ({
    periodo: f.periodo, trabajadores: f.trabajadores, montoTotal: f.monto_total === null ? null : Number(f.monto_total), nota: f.nota,
    actualizadaEn: new Date(f.actualizado_en).toISOString(),
  }));
}

async function vacaciones(c: ContextoAjuste, o: OpcionesTipo): Promise<AjusteCalculado> {
  const { base, advertencias } = elegirBase(await basesVacaciones(c.q), periodoDe(c.fecha), o.saldoCero);
  const r = calcularVacaciones(base);
  const saldoActual = o.saldoCero ? 0 : await c.saldoIfrs('provision_vacaciones', true);
  const ajuste = r.objetivo - saldoActual;
  return {
    tipo: 'vacaciones', titulo: TITULO_AJUSTE.vacaciones, objetivo: r.objetivo, saldoActual, ajuste, conCambios: ajuste !== 0,
    detalle: { tipo: 'vacaciones', periodoBase: base?.periodo ?? null, trabajadores: r.trabajadores, montoTotal: base?.montoTotal ?? null, nota: base?.nota ?? null },
    advertencias,
    lineas: [
      { cuenta: 'gasto_vacaciones', monto: ajuste, libro: 'ifrs' },
      { cuenta: 'provision_vacaciones', monto: -ajuste, libro: 'ifrs' },
    ],
  };
}

/* ------------------------------------------------------------------------------------------- ingresos diferidos */

/** Lo reconocido de cada ingreso en asientos vigentes (si se reversó el ajuste de un mes, deja de contar). */
export const RECONOCIDO_VIGENTE_SQL = `
  COALESCE((SELECT sum((r ->> 'monto')::bigint) FROM jsonb_array_elements(i.reconocimientos) r
             JOIN asientos ar ON ar.id = (r ->> 'asientoId')::uuid WHERE ar.vigente), 0)`;

export interface IngresoDiferidoFila {
  id: string;
  descripcion: string;
  tipo: 'anticipo_cliente' | 'tarjeta_regalo' | 'otro';
  cliente: { id: string; razonSocial: string } | null;
  monto: number;
  fecha: string;
  cuentaCobro: { id: string; codigo: string; nombre: string };
  cuentaIngreso: { id: string; codigo: string; nombre: string };
  reconocimiento: Reconocimiento;
  reconocido: number;
  pendiente: number;
  estado: 'vigente' | 'reconocido' | 'anulado';
  asientoId: string | null;
  creadoEn: string;
}

export async function ingresosDiferidos(q: Q, filtro: { hasta?: string; id?: string; sinAnulados?: boolean } = {}): Promise<IngresoDiferidoFila[]> {
  const filas = await q<Record<string, any>>(
    `SELECT i.*, i.fecha::text AS fecha_texto, ${RECONOCIDO_VIGENTE_SQL} AS reconocido_vigente, cl.razon_social,
            cc.codigo AS cobro_codigo, cc.nombre AS cobro_nombre, ci.codigo AS ingreso_codigo, ci.nombre AS ingreso_nombre
       FROM ingresos_diferidos i JOIN cuentas cc ON cc.id = i.cuenta_cobro_id JOIN cuentas ci ON ci.id = i.cuenta_ingreso_id
       LEFT JOIN clientes cl ON cl.id = i.cliente_id
      WHERE ($1::date IS NULL OR i.fecha <= $1::date) AND ($2::uuid IS NULL OR i.id = $2::uuid) AND (NOT $3 OR i.estado <> 'anulado')
      ORDER BY i.fecha DESC, i.creado_en DESC`,
    [filtro.hasta ?? null, filtro.id ?? null, filtro.sinAnulados ?? false],
  );
  return filas.map((f) => {
    const reconocido = f.estado === 'anulado' ? 0 : Number(f.reconocido_vigente);
    return {
      id: f.id, descripcion: f.descripcion, tipo: f.tipo, cliente: f.cliente_id ? { id: f.cliente_id, razonSocial: f.razon_social } : null, monto: Number(f.monto),
      fecha: f.fecha_texto, cuentaCobro: { id: f.cuenta_cobro_id, codigo: f.cobro_codigo, nombre: f.cobro_nombre },
      cuentaIngreso: { id: f.cuenta_ingreso_id, codigo: f.ingreso_codigo, nombre: f.ingreso_nombre }, reconocimiento: f.reconocimiento, reconocido,
      pendiente: f.estado === 'anulado' ? 0 : Number(f.monto) - reconocido,
      estado: f.estado === 'anulado' ? 'anulado' : reconocido >= Number(f.monto) ? 'reconocido' : 'vigente',
      asientoId: f.asiento_id ?? null, creadoEn: new Date(f.creado_en).toISOString(),
    };
  });
}

/**
 * Reconoce lo devengado en el mes. Es la única excepción a «solo IFRS»: el ingreso se devenga igual en los dos
 * libros, así que el asiento va en ambos (que lo valide el contador).
 */
async function ingresos(c: ContextoAjuste): Promise<AjusteCalculado> {
  const lista = await ingresosDiferidos(c.q, { hasta: c.fecha, sinAnulados: true });
  const r = calcularIngresosDiferidos(lista, periodoDe(c.fecha));
  const saldoActual = await c.saldoIfrs('ingresos_diferidos', true);
  const ajuste = -r.totalReconocer;
  const advertencias: string[] = [];
  if (saldoActual + ajuste !== r.objetivo) {
    advertencias.push(
      `El saldo de la cuenta de ingresos diferidos (${pesos(saldoActual)}) no coincide con lo pendiente de los ingresos registrados (${pesos(r.objetivo - ajuste)}): revisa los asientos manuales en esa cuenta`,
    );
  }
  const lineas: LineaAjuste[] = [{ cuenta: 'ingresos_diferidos', monto: r.totalReconocer, libro: null }];
  r.porIngreso.forEach((x, i) => {
    if (x.reconocerEnPeriodo) lineas.push({ cuenta: { cuentaId: lista[i].cuentaIngreso.id }, monto: -x.reconocerEnPeriodo, libro: null });
  });
  return {
    tipo: 'ingresos_diferidos', titulo: TITULO_AJUSTE.ingresos_diferidos, objetivo: r.objetivo, saldoActual, ajuste, conCambios: r.porIngreso.some((x) => x.reconocerEnPeriodo !== 0),
    detalle: {
      tipo: 'ingresos_diferidos',
      ingresos: lista.map((i, k) => ({ ...i, reconocerHasta: r.porIngreso[k].reconocerHasta, reconocerEnPeriodo: r.porIngreso[k].reconocerEnPeriodo })),
      totalReconocer: r.totalReconocer,
    },
    advertencias,
    lineas,
  };
}

/* ------------------------------------------------------------------------------------------- impuestos diferidos */

/**
 * Diferencias temporarias de las cuentas de activo y pasivo (sin las de impuesto diferido). `simulados` suma al libro
 * IFRS cambios aún no registrados (los otros ajustes pendientes del mes, o la propuesta de la transición).
 */
async function impuestosDiferidos(c: ContextoAjuste, o: OpcionesTipo & { simulados?: Map<string, number> }): Promise<AjusteCalculado> {
  const politica = await politicaVigente(c.q, c.tenantId, c.fecha);
  const tasa = politica.tasaImpuestoRenta;
  const cuentaActivo = await c.det.cuenta('activo_impuesto_diferido');
  const cuentaPasivo = await c.det.cuenta('pasivo_impuesto_diferido');
  const saldos = await c.saldosAl();
  const cuentas = await c.q<{ id: string; codigo: string; nombre: string; tipo: 'activo' | 'pasivo' }>(
    `SELECT id, codigo, nombre, tipo FROM cuentas WHERE imputable AND tipo IN ('activo', 'pasivo') AND id <> ALL($1::uuid[]) ORDER BY codigo`,
    [[cuentaActivo, cuentaPasivo]],
  );
  const balance: SaldoBalance[] = cuentas.map((k) => ({
    cuentaId: k.id, codigo: k.codigo, nombre: k.nombre, tipo: k.tipo,
    ifrs: (saldos.get(k.id)?.ifrs ?? 0) + (o.simulados?.get(k.id) ?? 0), tributario: saldos.get(k.id)?.tributario ?? 0,
  }));
  const r = calcularImpuestosDiferidos(balance, tasa);
  const saldoActivo = saldos.get(cuentaActivo)?.ifrs ?? 0;
  const saldoPasivo = -(saldos.get(cuentaPasivo)?.ifrs ?? 0);
  const advertencias: string[] = [];
  let objetivoActivo = r.objetivoActivo, objetivoPasivo = r.objetivoPasivo;
  if (tasa === 0) {
    advertencias.push(AVISO_TRANSPARENTE);
    objetivoActivo = saldoActivo;
    objetivoPasivo = saldoPasivo;
  }
  const ajusteActivo = objetivoActivo - saldoActivo, ajustePasivo = objetivoPasivo - saldoPasivo;
  const objetivo = objetivoActivo - objetivoPasivo, saldoActual = saldoActivo - saldoPasivo;
  return {
    tipo: 'impuestos_diferidos', titulo: TITULO_AJUSTE.impuestos_diferidos, objetivo, saldoActual, ajuste: objetivo - saldoActual,
    conCambios: ajusteActivo !== 0 || ajustePasivo !== 0,
    detalle: {
      tipo: 'impuestos_diferidos', tasa,
      diferencias: r.diferencias.map((d: Diferencia) => ({
        cuenta: { id: d.cuentaId, codigo: d.codigo, nombre: d.nombre, tipo: d.tipo }, baseIfrs: d.baseIfrs, baseTributaria: d.baseTributaria, diferencia: d.diferencia,
        tasa: d.tasa, activoPasivo: d.activoPasivo, monto: d.monto,
      })),
      objetivoActivo, objetivoPasivo, saldoActivo, saldoPasivo, ajusteActivo, ajustePasivo, incluyePendientes: !!o.simulados?.size,
    },
    advertencias,
    lineas: [
      { cuenta: 'activo_impuesto_diferido', monto: ajusteActivo, libro: 'ifrs' },
      { cuenta: 'pasivo_impuesto_diferido', monto: -ajustePasivo, libro: 'ifrs' },
      // El gasto (o ingreso) neto: más pasivo es gasto, más activo es ingreso.
      { cuenta: 'impuesto_diferido', monto: ajustePasivo - ajusteActivo, libro: 'ifrs' },
    ],
  };
}

/** Conciliación informativa de la tasa efectiva del año hasta la fecha (libro IFRS). El impuesto corriente llega en C9. */
export async function tasaEfectiva(c: ContextoAjuste) {
  const desde = `${c.fecha.slice(0, 4)}-01-01`;
  const politica = await politicaVigente(c.q, c.tenantId, c.fecha);
  const cuentaDiferido = await c.det.cuenta('impuesto_diferido');
  const [r] = await c.q<{ antes: string; diferido: string }>(
    `SELECT COALESCE(sum(l.debe - l.haber) FILTER (WHERE l.cuenta_id <> $3), 0) AS antes, COALESCE(sum(l.debe - l.haber) FILTER (WHERE l.cuenta_id = $3), 0) AS diferido
       FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id JOIN cuentas k ON k.id = l.cuenta_id
      WHERE l.libro IN ('ambos', 'ifrs') AND a.fecha BETWEEN $1::date AND $2::date AND ${SIN_CIERRES} AND k.tipo IN ('ingreso', 'costo', 'gasto')`,
    [desde, c.fecha, cuentaDiferido],
  );
  const resultadoAntesImpuestos = -Number(r.antes);
  const impuestoDiferido = Number(r.diferido);
  const tasa = politica.tasaImpuestoRenta;
  const impuestoTeorico = Math.round((resultadoAntesImpuestos * tasa) / 100);
  return {
    desde, hasta: c.fecha, resultadoAntesImpuestos, tasaLegalPct: tasa, impuestoTeorico, impuestoDiferido, impuestoCorriente: null,
    impuestoCorrienteEstado: 'pendiente (C9)' as const,
    tasaEfectivaPct: resultadoAntesImpuestos ? Math.round((impuestoDiferido / resultadoAntesImpuestos) * 100 * 100) / 100 : null,
    diferencia: impuestoTeorico - impuestoDiferido,
  };
}

/* ------------------------------------------------------------------------------------------- todos */

interface OpcionesTipo {
  /** Transición: las estimaciones y provisiones parten de 0 (y vacaciones usa la base más cercana). */
  saldoCero?: boolean;
}

/** Un tipo a una fecha, con los saldos de los libros tal como están (lo usa el asiento automático). */
export async function calcularTipo(q: Q, tenantId: string, tipo: TipoAjuste, fecha: string, o: OpcionesTipo & { simulados?: Map<string, number> } = {}): Promise<AjusteCalculado> {
  const c = new ContextoAjuste(q, tenantId, fecha);
  switch (tipo) {
    case 'deterioro_deudores':
      return deterioro(c, o);
    case 'vnr':
      return vnr(c, o);
    case 'vacaciones':
      return vacaciones(c, o);
    case 'ingresos_diferidos':
      return ingresos(c);
    case 'arrendamientos':
      return ajusteArrendamientos(c, TITULO_AJUSTE.arrendamientos);
    case 'indemnizacion':
      return ajusteIndemnizacion(c, TITULO_AJUSTE.indemnizacion);
    case 'impuestos_diferidos':
      return impuestosDiferidos(c, o);
  }
}

/**
 * Cambio en el saldo IFRS (deudor) de cada cuenta si se registraran las líneas solo IFRS de esos ajustes: los otros
 * ajustes crean diferencias temporarias, por eso impuestos diferidos se calcula al final.
 */
export async function efectoIfrs(q: Q, ajustes: AjusteCalculado[]): Promise<Map<string, number>> {
  const det = new Determinacion(q);
  const efecto = new Map<string, number>();
  for (const a of ajustes) {
    for (const l of a.lineas) {
      if (l.libro !== 'ifrs' || !l.monto) continue;
      const cuenta = typeof l.cuenta === 'string' ? await det.cuenta(l.cuenta) : l.cuenta.cuentaId;
      efecto.set(cuenta, (efecto.get(cuenta) ?? 0) + l.monto);
    }
  }
  return efecto;
}

export interface AsientoAjuste {
  id: string;
  numero: number;
  anio: number;
  fecha: string;
}

/** Asiento vigente de cada tipo en el período (origen ajuste_ifrs, origen_id «tipo:AAAA-MM»). */
export async function asientosAjuste(q: Q, periodo: string): Promise<Map<TipoAjuste, AsientoAjuste>> {
  const filas = await q<{ id: string; numero: number; anio: number; fecha: Date | string; origen_id: string }>(
    `SELECT id, numero, anio, fecha, origen_id FROM asientos WHERE origen = 'ajuste_ifrs' AND origen_id = ANY($1::text[]) AND vigente AND tipo <> 'reversa'`,
    [TIPOS_AJUSTE.map((t) => `${t}:${periodo}`)],
  );
  return new Map(filas.map((f) => [f.origen_id.split(':')[0] as TipoAjuste, { id: f.id, numero: Number(f.numero), anio: Number(f.anio), fecha: fechaIso(f.fecha)! }]));
}

export interface AjusteRespuesta extends Omit<AjusteCalculado, 'lineas' | 'conCambios'> {
  estado: 'pendiente' | 'registrado' | 'sin_cambios';
  asientoId: string | null;
  asiento: AsientoAjuste | null;
}

/**
 * Los ajustes de un mes, en orden. Impuestos diferidos va al final y, si se pide `simular`, considera como
 * registrados los otros ajustes pendientes (crean diferencias temporarias).
 */
export async function calcularAjustes(q: Q, tenantId: string, periodo: string, o: { simular?: boolean } = {}) {
  const fecha = finDeMes(periodo);
  const registrados = await asientosAjuste(q, periodo);
  const calculados: AjusteCalculado[] = [];
  for (const tipo of TIPOS_AJUSTE) {
    let simulados: Map<string, number> | undefined;
    if (tipo === 'impuestos_diferidos' && o.simular) {
      simulados = await efectoIfrs(q, calculados.filter((a) => a.conCambios && !registrados.has(a.tipo)));
    }
    calculados.push(await calcularTipo(q, tenantId, tipo, fecha, { simulados }));
  }
  const ajustes: AjusteRespuesta[] = calculados.map(({ lineas: _, conCambios, ...a }) => {
    const asiento = registrados.get(a.tipo) ?? null;
    return { ...a, estado: asiento ? 'registrado' : conCambios ? 'pendiente' : 'sin_cambios', asientoId: asiento?.id ?? null, asiento };
  });
  return { periodo, fecha, ajustes, tasaEfectiva: await tasaEfectiva(new ContextoAjuste(q, tenantId, fecha)), calculados };
}

/** Texto de un período para mensajes (MM-AAAA). */
export const periodoTexto = (periodo: string) => `${periodo.slice(5, 7)}-${periodo.slice(0, 4)}`;
