import { HttpException, Injectable, Logger } from '@nestjs/common';
import { finDeMes } from '../activos/depreciacion';
import { calcularEsperado } from '../caja/turnos.service';
import { veCostos } from '../catalogo/productos.service';
import { partidasPorCobrar } from '../cobranza/antiguedad';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { diasEntre, hoyEnChile, sumarDias } from '../comun/fechas';
import { ComprasService, SALDOS_SQL } from '../compras/compras.service';
import { EstadosService } from '../contabilidad/estados.service';
import { asegurarPlan } from '../contabilidad/plan';
import { ACREDITADO_SQL } from '../devoluciones-proveedor/automaticos-devolucion';
import { FacturacionService } from '../facturacion/facturacion.service';
import { entradaF29, manualDe } from '../impuestos/datos';
import { calcularF29, LineaF29, montoDe, periodoAnterior } from '../impuestos/f29';
import { alertasInventario } from '../inventario/alertas';
import { alertasPedidos } from '../pedidos/alertas';
import { alertasContratos } from '../contratos/alertas';
import { StockService } from '../stock/stock.service';
import { asegurarCuentasTesoreria } from '../tesoreria/cuentas';
import { flujoDiario, TesoreriaService } from '../tesoreria/tesoreria.service';
import {
  Alerta, alertaCaidaVentas, alertaCajaNegativa, alertaDevolucionesSinNota, alertaF29, alertaFacturasVencidas, alertaMargenNegativo, alertaPlazoReclamo, alertasDocumentos,
  alertasGastoInusual, alertaPresupuesto, alertaStockBajo, GastoProveedor, ordenarAlertas,
} from './alertas';
import { cuentasSobrePresupuesto } from '../presupuestos/datos';
import { baseDesdeEstados } from './indicadores';
import { lineasVendidas, margenPct } from './margen';
import { margenEn, MargenProducto } from './reportes.service';
import { parametros } from '../parametros/parametros';

export type Bloque<T> = T | { error: string };
const esError = (b: unknown): b is { error: string } => typeof b === 'object' && b !== null && 'error' in b;

/** El mismo período del mes anterior: del 1 al mismo día (o al último día, si el mes anterior es más corto). */
export function mismoPeriodoMesAnterior(hoy: string): { desde: string; hasta: string } {
  const periodo = periodoAnterior(hoy.slice(0, 7));
  const fin = finDeMes(periodo);
  const dia = `${periodo}-${hoy.slice(8, 10)}`;
  return { desde: `${periodo}-01`, hasta: dia < fin ? dia : fin };
}

const variacion = (actual: number, anterior: number): number | null => (anterior > 0 ? Math.round(((actual - anterior) / anterior) * 1000) / 10 : null);

/**
 * Panel del dueño (hito C5.3): un solo GET con bloques independientes. Cada bloque corre en su propia transacción y,
 * si falla, devuelve `{ error }` sin romper los demás. Reutiliza tesorería (cuentas y flujo), la cobranza, las cuentas
 * por pagar, el F29, los estados y el margen por producto.
 */
@Injectable()
export class PanelService {
  private readonly log = new Logger('Panel');

  constructor(
    private readonly db: DbService,
    private readonly estados: EstadosService,
    private readonly tesoreria: TesoreriaService,
    private readonly facturacion: FacturacionService,
    private readonly stock: StockService,
    private readonly compras: ComprasService,
  ) {}

  /** Corre un bloque y convierte su error en `{ error }`. */
  private async intentar<T>(nombre: string, fn: () => Promise<T>): Promise<Bloque<T>> {
    try {
      return await fn();
    } catch (e) {
      this.log.warn(`El bloque ${nombre} del panel falló: ${(e as Error).message}`);
      const mensaje = e instanceof HttpException ? e.message : 'No se pudo calcular este bloque';
      return { error: mensaje };
    }
  }

  async panel(s: Sesion) {
    const hoy = hoyEnChile();
    const costos = veCostos(s);
    // La tesorería, el IVA y la contabilidad son de toda la empresa: quien está limitado a algunas sucursales no los ve.
    const empresa = !s.sucursales;
    const [caja, semana, ventas, margen, iva, resultado] = await Promise.all([
      empresa ? this.intentar('caja', () => this.caja(s)) : Promise.resolve(null),
      this.intentar('semana', () => this.semana(s, hoy)),
      this.intentar('ventas', () => this.ventas(s, hoy)),
      costos ? this.intentar('margen', () => this.margen(s, hoy)) : Promise.resolve(null),
      empresa ? this.intentar('iva', () => this.iva(s, hoy)) : Promise.resolve(null),
      empresa ? this.intentar('resultado', () => this.resultado(s, hoy)) : Promise.resolve(null),
    ]);
    const alertas = await this.intentar('alertas', () =>
      this.alertas(s, hoy, {
        minimoCaja: esError(semana) ? undefined : semana.proyeccion?.minimo,
        ventas: esError(ventas) ? undefined : ventas,
        negativos: !margen || esError(margen) ? undefined : margen.negativos,
      }),
    );
    return {
      generadoEn: new Date().toISOString(),
      hoy,
      veCostos: costos,
      caja,
      semana,
      ventas,
      margen: margen === null ? null : esError(margen) ? margen : margen.panel,
      iva,
      resultado,
      alertas,
    };
  }

  /* ------------------------------------------------------------------ caja */

  /** Saldo disponible hoy por cuenta de tesorería (banco, caja chica e inversión, como el flujo) y el efectivo de los turnos abiertos. */
  caja(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarCuentasTesoreria(q, s.tenantId);
      const ids = await q<{ id: string }>(`SELECT id FROM cuentas_tesoreria WHERE activa AND tipo IN ('banco', 'caja_chica', 'inversion') ORDER BY tipo, creada_en`);
      const cuentas = (await this.tesoreria.variasCuentas(q, ids.map((c) => c.id))).map((c) => ({ id: c.id, nombre: c.nombre, tipo: c.tipo, disponible: c.disponible }));
      const abiertos = await q<{ id: string; fondo_inicial: string; abierto_en: Date; caja: string; sucursal: string }>(
        `SELECT t.id, t.fondo_inicial, t.abierto_en, c.nombre AS caja, su.nombre AS sucursal
           FROM turnos_caja t JOIN cajas c ON c.id = t.caja_id JOIN sucursales su ON su.id = c.sucursal_id
          WHERE t.estado = 'abierto' ORDER BY su.nombre, c.nombre`,
      );
      const turnos = [];
      for (const t of abiertos) {
        const { esperado } = await calcularEsperado(q, t);
        turnos.push({ turnoId: t.id, caja: t.caja, sucursal: t.sucursal, abiertoEn: new Date(t.abierto_en).toISOString(), efectivo: esperado.efectivo });
      }
      const totalCuentas = cuentas.reduce((t, c) => t + c.disponible, 0);
      const totalTurnos = turnos.reduce((t, x) => t + x.efectivo, 0);
      return { cuentas, totalCuentas, turnos, totalTurnos, total: totalCuentas + totalTurnos };
    });
  }

  /* ------------------------------------------------------------------ semana */

  /** Vencimientos de los próximos 7 días (por pagar y por cobrar) y la proyección de caja a 30 días del flujo de tesorería. */
  semana(s: Sesion, hoy: string) {
    const hasta = sumarDias(hoy, 6);
    return this.db.tx(s.tenantId, async (q) => {
      const pagar = await q<{ saldo: string; vencimiento: string }>(
        `WITH saldos AS (${SALDOS_SQL})
         SELECT sa.saldo, c.fecha_vencimiento::text AS vencimiento FROM compras c JOIN saldos sa ON sa.id = c.id
          WHERE c.tipo <> 'nota_credito' AND sa.saldo > 0 AND c.fecha_vencimiento <= $1::date`,
        [hasta],
      );
      const cobrar = (await partidasPorCobrar(q)).filter((p) => p.desde <= hasta);
      const resumir = (xs: { monto: number; fecha: string }[]) => {
        const semana = xs.filter((x) => x.fecha >= hoy);
        const vencidos = xs.filter((x) => x.fecha < hoy);
        return {
          monto: semana.reduce((t, x) => t + x.monto, 0), cantidad: semana.length,
          vencido: vencidos.reduce((t, x) => t + x.monto, 0), cantidadVencida: vencidos.length,
        };
      };
      const porPagar = resumir(pagar.map((p) => ({ monto: Number(p.saldo), fecha: p.vencimiento })));
      const porCobrar = resumir(cobrar.map((p) => ({ monto: p.saldo, fecha: p.desde })));
      const semana = { desde: hoy, hasta, porPagar, porCobrar, neto: porCobrar.monto - porPagar.monto };
      if (s.sucursales) return { ...semana, proyeccion: null };
      const flujo = await flujoDiario(q, s.tenantId, 30);
      const serie = flujo.dias.map((d) => ({ fecha: d.fecha, saldo: d.saldo }));
      const minimo = serie.reduce((m, d) => (d.saldo < m.saldo ? d : m), serie[0]);
      return { ...semana, proyeccion: { dias: 30 as const, saldoInicial: flujo.saldoInicial, serie, minimo } };
    });
  }

  /* ------------------------------------------------------------------ ventas */

  /** Ventas netas (sin IVA, menos devoluciones) de hoy, del mes y del mismo período del mes anterior, y las de los últimos 30 días. */
  ventas(s: Sesion, hoy: string) {
    const desde = `${hoy.slice(0, 7)}-01`;
    const anterior = mismoPeriodoMesAnterior(hoy);
    const inicioSerie = sumarDias(hoy, -29);
    return this.db.tx(s.tenantId, async (q) => {
      const lineas = await lineasVendidas(q, inicioSerie < anterior.desde ? inicioSerie : anterior.desde, hoy);
      const entre = (a: string, b: string) => lineas.filter((l) => l.fecha >= a && l.fecha <= b).reduce((t, l) => t + l.venta, 0);
      const porDia = new Map<string, number>();
      for (const l of lineas) porDia.set(l.fecha, (porDia.get(l.fecha) ?? 0) + l.venta);
      const serie: { fecha: string; venta: number }[] = [];
      for (let f = inicioSerie; f <= hoy; f = sumarDias(f, 1)) serie.push({ fecha: f, venta: porDia.get(f) ?? 0 });
      const [n] = await q<{ cantidad: number; venta: string }>(
        `SELECT count(*)::int AS cantidad, COALESCE(sum(neto + exento), 0) AS venta FROM ventas
          WHERE estado = 'pagada' AND tipo_documento IN ('boleta', 'factura', 'factura_exportacion') AND (creada_en AT TIME ZONE 'America/Santiago')::date BETWEEN $1::date AND $2::date`,
        [desde, hoy],
      );
      const mes = entre(desde, hoy);
      const mesAnterior = entre(anterior.desde, anterior.hasta);
      const meses = await ventasPorMes(q, hoy);
      // El mes en curso sale de la misma suma que la cifra de arriba: las dos dicen lo mismo, peso a peso.
      meses[meses.length - 1].venta = mes;
      return {
        hoy: entre(hoy, hoy), mes, mesAnterior, variacionPct: variacion(mes, mesAnterior),
        numeroVentas: n.cantidad, ticketPromedio: n.cantidad ? Math.round(Number(n.venta) / n.cantidad) : null,
        desde, hasta: hoy, anteriorDesde: anterior.desde, anteriorHasta: anterior.hasta, serie, meses,
      };
    });
  }

  /* ------------------------------------------------------------------ margen */

  /** Margen bruto del mes (misma fuente que el margen por producto) contra el mismo período del mes anterior. */
  margen(s: Sesion, hoy: string) {
    const desde = `${hoy.slice(0, 7)}-01`;
    const anterior = mismoPeriodoMesAnterior(hoy);
    return this.db.tx(s.tenantId, async (q) => {
      const actual = await margenEn(q, desde, hoy);
      const previo = await margenEn(q, anterior.desde, anterior.hasta);
      const mejores = actual.productos.slice(0, 5);
      const enMejores = new Set(mejores.filter((p) => p.margen >= 0).map((p) => p.productoId));
      const peores: MargenProducto[] = [...actual.productos].reverse().filter((p) => !enMejores.has(p.productoId)).slice(0, 5);
      const t = actual.totales, a = previo.totales;
      const panel = {
        desde, hasta: hoy, venta: t.venta, costo: t.costo, margen: t.margen, margenPct: t.margenPct,
        anterior: { desde: anterior.desde, hasta: anterior.hasta, venta: a.venta, costo: a.costo, margen: a.margen, margenPct: margenPct(a.margen, a.venta) },
        variacionPuntos: t.margenPct !== null && a.margenPct !== null ? Math.round((t.margenPct - a.margenPct) * 10) / 10 : null,
        mejores,
        peores,
      };
      return { panel, negativos: actual.productos.filter((p) => p.margen < 0).sort((x, y) => x.margen - y.margen).map((p) => ({ nombre: p.nombre, margen: p.margen })) };
    });
  }

  /* ------------------------------------------------------------------ IVA */

  /** IVA estimado del mes en curso con el cálculo del F29 (`f29.ts`), sin guardar nada. */
  iva(s: Sesion, hoy: string) {
    const periodo = hoy.slice(0, 7);
    return this.db.tx(s.tenantId, async (q) => {
      // Lo ingresado a mano en el borrador del mes, si lo hay, gana como en la propuesta.
      const [borrador] = await q<{ lineas: LineaF29[] }>(`SELECT lineas FROM declaraciones WHERE formulario = 'F29' AND periodo = $1 AND estado = 'borrador'`, [periodo]);
      const r = calcularF29(await entradaF29(q, s.tenantId, periodo, manualDe(borrador?.lineas)));
      const remanenteAnterior = montoDe(r.lineas, 504);
      return {
        periodo, debito: montoDe(r.lineas, 538), credito: montoDe(r.lineas, 537) - remanenteAnterior, remanenteAnterior,
        ivaEstimado: montoDe(r.lineas, 89) - montoDe(r.lineas, 598), remanente: montoDe(r.lineas, 77), advertencias: r.advertencias,
      };
    });
  }

  /* ------------------------------------------------------------------ resultado */

  /** Resultado del mes y del año en el libro IFRS, desde los estados financieros. */
  resultado(s: Sesion, hoy: string) {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      const resultadoAl = async (hasta: string) => baseDesdeEstados(await this.estados.estadosEn(q, s.tenantId, { hasta, libro: 'ifrs', comparativo: 'no' })).resultado;
      const anio = await resultadoAl(hoy);
      // Hasta el fin del mes anterior, si es del mismo año (en enero, el resultado del mes es el del año).
      const mes = hoy.slice(5, 7) === '01' ? anio : anio - (await resultadoAl(finDeMes(periodoAnterior(hoy.slice(0, 7)))));
      return { libro: 'ifrs' as const, hasta: hoy, mes, anio };
    });
  }

  /* ------------------------------------------------------------------ alertas */

  /**
   * Alertas ordenadas por gravedad. Cada fuente se revisa por separado: si una falla, se omite y las demás siguen.
   * Las reglas están en reportes/alertas.ts.
   */
  async alertas(
    s: Sesion,
    hoy: string,
    previos: { minimoCaja?: { fecha: string; saldo: number }; ventas?: { mes: number; mesAnterior: number }; negativos?: { nombre: string; margen: number }[] },
  ) {
    const p = await this.db.tx(s.tenantId, (q) => parametros(q));
    const alertas: Alerta[] = [];
    const revisar = async (nombre: string, fn: () => Promise<Alerta[]>) => {
      try {
        alertas.push(...(await fn()));
      } catch (e) {
        this.log.warn(`La alerta ${nombre} del panel falló: ${(e as Error).message}`);
      }
    };
    await revisar('documentos', async () => alertasDocumentos(await this.facturacion.alertas(s)));
    await revisar('compras', async () => alertaPlazoReclamo((await this.compras.resumen(s)).plazoPronto, p.avisoReclamoDias));
    await revisar('f29', () =>
      this.db.tx(s.tenantId, async (q) => {
        if (s.sucursales) return [];
        const periodo = periodoAnterior(hoy.slice(0, 7));
        const [d] = await q<{ estado: 'borrador' | 'presentada' | 'pagada'; lineas: LineaF29[] }>(
          `SELECT estado, lineas FROM declaraciones WHERE formulario = 'F29' AND periodo = $1 AND estado <> 'rectificada'
            ORDER BY CASE estado WHEN 'borrador' THEN 1 ELSE 0 END LIMIT 1`,
          [periodo],
        );
        return alertaF29({ periodo, diaDelMes: Number(hoy.slice(8, 10)), estado: d?.estado ?? null, totalAPagar: d ? montoDe(d.lineas, 91) : 0, diaAviso: p.avisoF29Dia });
      }),
    );
    await revisar('cobranza', () =>
      this.db.tx(s.tenantId, async (q) => alertaFacturasVencidas((await partidasPorCobrar(q)).map((x) => ({ saldo: x.saldo, diasVencida: diasEntre(x.desde, hoy) })), p.avisoCobranzaDias)),
    );
    await revisar('devoluciones', () =>
      this.db.tx(s.tenantId, async (q) => {
        const [d] = await q<{ cantidad: number; pendiente: string }>(
          `SELECT count(*)::int AS cantidad, COALESCE(sum(dp.costo - ${ACREDITADO_SQL('dp.id')}), 0) AS pendiente FROM devoluciones_proveedor dp WHERE dp.estado = 'emitida' AND dp.fecha < $1::date - $2::int`,
          [hoy, p.devolucionProveedorDias],
        );
        return alertaDevolucionesSinNota({ cantidad: d.cantidad, pendiente: Number(d.pendiente) }, p.devolucionProveedorDias);
      }),
    );
    if (previos.negativos) alertas.push(...alertaMargenNegativo(previos.negativos));
    await revisar('stock', async () => alertaStockBajo((await this.stock.alertas(s)).length));
    if (previos.minimoCaja) alertas.push(...alertaCajaNegativa(previos.minimoCaja));
    if (previos.ventas) alertas.push(...alertaCaidaVentas(previos.ventas.mes, previos.ventas.mesAnterior, p.avisoCaidaVentas));
    await revisar('gastos', () => this.db.tx(s.tenantId, async (q) => alertasGastoInusual(await gastosPorProveedor(q, hoy), p.avisoGastoVeces, p.avisoGastoMinimo)));
    if (!s.sucursales) await revisar('presupuesto', () => this.db.tx(s.tenantId, async (q) => alertaPresupuesto(await cuentasSobrePresupuesto(q, hoy))));
    await revisar('inventario', () => this.db.tx(s.tenantId, (q) => alertasInventario(q, hoy)));
    await revisar('pedidos', () => this.db.tx(s.tenantId, (q) => alertasPedidos(q, hoy)));
    await revisar('contratos', () => this.db.tx(s.tenantId, (q) => alertasContratos(q, hoy)));
    return ordenarAlertas(alertas);
  }
}

/** Venta neta (sin IVA, menos devoluciones) de los últimos 12 meses, con el mes en curso al final. */
async function ventasPorMes(q: Q, hoy: string): Promise<{ periodo: string; venta: number }[]> {
  const periodos = [hoy.slice(0, 7)];
  while (periodos.length < 12) periodos.unshift(periodoAnterior(periodos[0]));
  // De una devolución se guarda el total: su parte neta es la proporción que tuvo la venta.
  const filas = await q<{ periodo: string; venta: string }>(
    `SELECT periodo, sum(monto) AS venta FROM (
       SELECT to_char(v.creada_en AT TIME ZONE 'America/Santiago', 'YYYY-MM') AS periodo, v.neto + v.exento AS monto
         FROM ventas v WHERE v.estado = 'pagada' AND v.tipo_documento IN ('boleta', 'factura', 'factura_exportacion')
          AND v.creada_en >= ($1::date::timestamp AT TIME ZONE 'America/Santiago')
       UNION ALL
       SELECT to_char(d.creada_en AT TIME ZONE 'America/Santiago', 'YYYY-MM'),
              -round(d.total * (v.neto + v.exento)::numeric / NULLIF(v.neto + v.exento + v.iva + v.impuesto_adicional, 0))
         FROM devoluciones d JOIN ventas v ON v.id = d.venta_id
        WHERE v.tipo_documento IN ('boleta', 'factura') AND d.creada_en >= ($1::date::timestamp AT TIME ZONE 'America/Santiago')) x
      GROUP BY periodo`,
    [`${periodos[0]}-01`],
  );
  const venta = new Map(filas.map((f) => [f.periodo, Number(f.venta)]));
  return periodos.map((periodo) => ({ periodo, venta: venta.get(periodo) ?? 0 }));
}

/**
 * Gasto neto (neto + exento) por proveedor del mes en curso y de cada uno de los 6 meses anteriores, por la fecha de
 * emisión de los documentos aceptados (las notas de crédito restan).
 */
export async function gastosPorProveedor(q: Q, hoy: string): Promise<GastoProveedor[]> {
  const periodos = [hoy.slice(0, 7)];
  while (periodos.length < 7) periodos.push(periodoAnterior(periodos[periodos.length - 1]));
  const filas = await q<{ proveedor_id: string; nombre: string; periodo: string; monto: string }>(
    `SELECT c.proveedor_id, p.razon_social AS nombre, to_char(c.fecha_emision, 'YYYY-MM') AS periodo,
            sum(CASE WHEN c.tipo = 'nota_credito' THEN -(c.neto + c.exento) ELSE c.neto + c.exento END) AS monto
       FROM compras c JOIN proveedores p ON p.id = c.proveedor_id
      WHERE c.estado = 'aceptada' AND c.fecha_emision BETWEEN $1::date AND $2::date
      GROUP BY c.proveedor_id, p.razon_social, 3`,
    [`${periodos[6]}-01`, hoy],
  );
  const porProveedor = new Map<string, GastoProveedor>();
  for (const f of filas) {
    const g = porProveedor.get(f.proveedor_id) ?? { proveedorId: f.proveedor_id, nombre: f.nombre, mes: 0, anteriores: [0, 0, 0, 0, 0, 0] };
    const i = periodos.indexOf(f.periodo);
    if (i === 0) g.mes += Number(f.monto);
    else if (i > 0) g.anteriores[i - 1] += Number(f.monto);
    porProveedor.set(f.proveedor_id, g);
  }
  return [...porProveedor.values()].filter((g) => g.mes > 0);
}
