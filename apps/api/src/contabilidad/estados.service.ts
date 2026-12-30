import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { tasaRenta } from '../impuestos/parametros';
import { DbService, enOrden, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import {
  CuentaMapeable, esDeResultado, EstadoEeff, LINEAS_EEFF, LineaEeff, lineaEeff, Mapeo, mapeoPorDefecto, NOMBRE_ESTADO, revisarLinea, SECCIONES_SITUACION,
} from './eeff-lineas';
import { prorratear } from './motor';
import { asegurarPlan } from './plan';
import { presupuestoAcumuladoPorCuenta } from '../presupuestos/datos';
import { pesos } from '../comun/pesos';

const Fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  .refine((f) => !Number.isNaN(Date.parse(`${f}T00:00:00Z`)), 'La fecha no es válida');

export const PoliticaSchema = z.object({
  vigenteDesde: Fecha,
  norma: z.enum(['niif_pymes', 'niif_completas']).default('niif_pymes'),
  monedaFuncional: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'Usa el código de tres letras de la moneda, como CLP').default('CLP'),
  presentacionGastos: z.enum(['funcion', 'naturaleza']).default('funcion'),
  metodoFlujo: z.enum(['indirecto', 'directo']).default('indirecto'),
  modeloPpe: z.enum(['costo', 'revaluacion']).default('costo'),
  formulaInventario: z.enum(['promedio_ponderado']).default('promedio_ponderado'),
  /** Porcentaje (25 = 25 %). Sin indicar: la del régimen tributario de la empresa. */
  tasaImpuestoRenta: z.number().min(0).max(100).optional(),
});
export const PoliticasConsultaSchema = z.object({ fecha: Fecha.optional() });

const LineaMapeo = z.string().trim().max(60).nullable().optional();
export const MapeoSchema = z.object({ lineaSituacion: LineaMapeo, lineaFuncion: LineaMapeo, lineaNaturaleza: LineaMapeo });

export const EstadosSchema = z.object({
  hasta: Fecha.optional(),
  libro: z.enum(['ifrs', 'tributario']).default('ifrs'),
  comparativo: z.enum(['si', 'no']).default('si'),
  /** Hito C8.1: con 'presupuesto', el estado de resultados se compara con el presupuesto vigente acumulado al período. */
  comparar: z.enum(['anterior', 'presupuesto']).default('anterior'),
});

/** Filtro de los estados; `comparar` es opcional para quienes los usan desde el código (por defecto, el año anterior). */
export type FiltroEstados = Omit<z.infer<typeof EstadosSchema>, 'comparar'> & { comparar?: 'anterior' | 'presupuesto' };

const NO_IMPLEMENTADO = 'Aún no implementado: los estados usan el método indirecto';

/** Los estados no cuentan el cierre anual: calculan los saldos desde el origen del libro. */
export const SIN_CIERRES = `a.tipo <> 'cierre' AND COALESCE(a.origen, '') NOT IN ('cierre_anual', 'apertura_anual')`;

export interface Politica {
  id: string | null;
  vigenteDesde: string | null;
  norma: 'niif_pymes' | 'niif_completas';
  monedaFuncional: string;
  presentacionGastos: 'funcion' | 'naturaleza';
  metodoFlujo: 'indirecto' | 'directo';
  modeloPpe: 'costo' | 'revaluacion';
  formulaInventario: 'promedio_ponderado';
  tasaImpuestoRenta: number;
  creadoPor: string | null;
  creadoEn: string | null;
  porDefecto: boolean;
}

function aPolitica(f: Record<string, any>): Politica {
  return {
    id: f.id, vigenteDesde: fechaIso(f.vigente_desde), norma: f.norma, monedaFuncional: f.moneda_funcional, presentacionGastos: f.presentacion_gastos,
    metodoFlujo: f.metodo_flujo, modeloPpe: f.modelo_ppe, formulaInventario: f.formula_inventario, tasaImpuestoRenta: Number(f.tasa_impuesto_renta),
    creadoPor: f.creado_por_nombre ?? null, creadoEn: f.creado_en ? new Date(f.creado_en).toISOString() : null, porDefecto: false,
  };
}

const advertenciasPolitica = (p: Politica) => [
  ...(p.metodoFlujo === 'directo' ? [NO_IMPLEMENTADO] : []),
  ...(p.monedaFuncional !== 'CLP' ? ['Aún no implementado: los estados se presentan en pesos chilenos (CLP)'] : []),
];

async function politicaPorDefecto(q: Q, tenantId: string, fecha: string): Promise<Politica> {
  const [t] = await q<{ regimen_tributario: string }>(`SELECT regimen_tributario FROM tenants WHERE id = $1`, [tenantId]);
  return {
    id: null, vigenteDesde: null, norma: 'niif_pymes', monedaFuncional: 'CLP', presentacionGastos: 'funcion', metodoFlujo: 'indirecto', modeloPpe: 'costo',
    formulaInventario: 'promedio_ponderado', tasaImpuestoRenta: await tasaRenta(q, t.regimen_tributario, fecha), creadoPor: null, creadoEn: null, porDefecto: true,
  };
}

/** La política vigente en una fecha: la de mayor vigente_desde que no la supere (o la por defecto). */
export async function politicaVigente(q: Q, tenantId: string, fecha: string): Promise<Politica> {
  const [f] = await q(
    `SELECT p.*, u.nombre AS creado_por_nombre FROM politicas_contables p LEFT JOIN usuarios u ON u.id = p.creado_por
      WHERE p.vigente_desde <= $1 ORDER BY p.vigente_desde DESC, p.creado_en DESC, p.id DESC LIMIT 1`,
    [fecha],
  );
  return f ? aPolitica(f) : politicaPorDefecto(q, tenantId, fecha);
}

interface CuentaPlan extends CuentaMapeable {
  id: string;
  activa: boolean;
}

/** Actual y año anterior. */
interface Par {
  actual: number;
  anterior: number;
}

/** Valores de los estados por código de línea en un corte (hito C9.2). */
export interface ValoresLineas {
  /** Situación financiera al corte (`sf_*`, con su signo de presentación), incluida la calculada `sf_resultado_periodo`. */
  situacion: Record<string, number>;
  /** Resultados por función del 1-1 del año del corte hasta el corte (`rf_*` que reciben cuentas; ingresos positivos). */
  funcion: Record<string, number>;
}

/**
 * Hito C9.2: los valores por código de línea de la situación financiera y de los resultados por función de la empresa
 * de la transacción al `hasta`, con el mismo mapeo y las mismas reglas que `estadosEn` (sin los cierres anuales; los
 * resultados de años anteriores van en resultados acumulados). Siempre por función, sea cual sea la presentación de la
 * política. No cambia la respuesta de los estados de una empresa: la usa la consolidación.
 */
export async function valoresLineasAl(q: Q, hasta: string, libro: 'ifrs' | 'tributario' = 'ifrs'): Promise<ValoresLineas> {
  const anio = Number(hasta.slice(0, 4));
  const saldosAl = async (fecha: string) => {
    const filas = await q<{ cuenta_id: string; saldo: string }>(
      `SELECT l.cuenta_id, sum(l.debe - l.haber) AS saldo FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
        WHERE l.libro IN ('ambos', $1) AND a.fecha <= $2::date AND ${SIN_CIERRES}
        GROUP BY l.cuenta_id`,
      [libro, fecha],
    );
    return new Map(filas.map((f) => [f.cuenta_id, Number(f.saldo)]));
  };
  const [B, B0] = [await saldosAl(hasta), await saldosAl(`${anio - 1}-12-31`)];
  const cuentas = await q<CuentaPlan>(`SELECT id, codigo, nombre, tipo, activa FROM cuentas WHERE imputable ORDER BY codigo`);
  const filas = await q<{ cuenta_id: string; linea_situacion: string | null; linea_funcion: string | null; linea_naturaleza: string | null }>(
    `SELECT cuenta_id, linea_situacion, linea_funcion, linea_naturaleza FROM mapeo_eeff`,
  );
  const propios = new Map(filas.map((f) => [f.cuenta_id, f]));
  const saldo = (m: Map<string, number>, id: string) => m.get(id) ?? 0;
  const situacion: Record<string, number> = {};
  const funcion: Record<string, number> = {};
  for (const l of LINEAS_EEFF) {
    if (l.calculada) continue;
    if (l.estado === 'situacion') situacion[l.codigo] = 0;
    if (l.estado === 'funcion') funcion[l.codigo] = 0;
  }
  let resultadoB = 0, resultadoB0 = 0;
  for (const c of cuentas) {
    const def = mapeoPorDefecto(c);
    const propio = propios.get(c.id);
    if (esDeResultado(c.tipo)) {
      resultadoB -= saldo(B, c.id);
      resultadoB0 -= saldo(B0, c.id);
      const linea = propio?.linea_funcion ?? def.funcion;
      if (linea && linea in funcion) funcion[linea] += -(saldo(B, c.id) - saldo(B0, c.id));
    } else {
      const linea = propio?.linea_situacion ?? def.situacion;
      const l = linea ? lineaEeff(linea) : undefined;
      if (l && linea! in situacion) situacion[linea!] += l.signo * saldo(B, c.id);
    }
  }
  situacion.sf_resultados_acumulados = (situacion.sf_resultados_acumulados ?? 0) + resultadoB0;
  situacion.sf_resultado_periodo = resultadoB - resultadoB0;
  return { situacion, funcion };
}

/** El mismo día del año anterior (el 29 de febrero pasa al 28). */
export function haceUnAnio(fecha: string): string {
  const anio = Number(fecha.slice(0, 4)) - 1;
  const md = fecha.slice(5);
  return md === '02-29' ? `${anio}-02-28` : `${anio}-${md}`;
}

/**
 * Políticas contables, mapeo de las cuentas a las líneas de los estados y los estados financieros IFRS (situación,
 * resultados, cambios en el patrimonio y flujo de efectivo indirecto), con su exportación a CSV.
 */
@Injectable()
export class EstadosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  private tx<T>(s: Sesion, fn: (q: Q) => Promise<T>): Promise<T> {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      return fn(q);
    });
  }

  /* ------------------------------------------------------------------ políticas */

  private politicaPorDefecto(q: Q, tenantId: string, fecha: string): Promise<Politica> {
    return politicaPorDefecto(q, tenantId, fecha);
  }

  /** La política vigente en una fecha: la de mayor vigente_desde que no la supere (o la por defecto). */
  politicaEn(q: Q, tenantId: string, fecha: string): Promise<Politica> {
    return politicaVigente(q, tenantId, fecha);
  }

  politicas(s: Sesion, f: z.infer<typeof PoliticasConsultaSchema>) {
    return this.tx(s, async (q) => {
      const vigente = await this.politicaEn(q, s.tenantId, f.fecha ?? hoyEnChile());
      const historial = (
        await q(
          `SELECT p.*, u.nombre AS creado_por_nombre FROM politicas_contables p LEFT JOIN usuarios u ON u.id = p.creado_por
            ORDER BY p.vigente_desde DESC, p.creado_en DESC, p.id DESC`,
        )
      ).map(aPolitica);
      return { vigente: { ...vigente, advertencias: advertenciasPolitica(vigente) }, historial, porDefecto: vigente.porDefecto };
    });
  }

  guardarPolitica(s: Sesion, d: z.infer<typeof PoliticaSchema>) {
    return this.tx(s, async (q) => {
      const tasa = d.tasaImpuestoRenta ?? (await this.politicaPorDefecto(q, s.tenantId, d.vigenteDesde)).tasaImpuestoRenta;
      const [p] = await q<{ id: string }>(
        `INSERT INTO politicas_contables (tenant_id, vigente_desde, norma, moneda_funcional, presentacion_gastos, metodo_flujo, modelo_ppe, formula_inventario,
                                          tasa_impuesto_renta, creado_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [s.tenantId, d.vigenteDesde, d.norma, d.monedaFuncional, d.presentacionGastos, d.metodoFlujo, d.modeloPpe, d.formulaInventario, tasa, s.usuarioId],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'politica_contable', entidadId: p.id, accion: 'crear', cambios: { ...d, tasaImpuestoRenta: tasa }, ip: s.ip });
      const vigente = await this.politicaEn(q, s.tenantId, hoyEnChile());
      return { ...vigente, advertencias: advertenciasPolitica(vigente) };
    });
  }

  /* ------------------------------------------------------------------ mapeo */

  private async cuentasPlan(q: Q): Promise<CuentaPlan[]> {
    return q<CuentaPlan>(`SELECT id, codigo, nombre, tipo, activa FROM cuentas WHERE imputable ORDER BY codigo`);
  }

  private async mapeos(q: Q): Promise<Map<string, Mapeo>> {
    const filas = await q<{ cuenta_id: string; linea_situacion: string | null; linea_funcion: string | null; linea_naturaleza: string | null }>(
      `SELECT cuenta_id, linea_situacion, linea_funcion, linea_naturaleza FROM mapeo_eeff`,
    );
    return new Map(filas.map((f) => [f.cuenta_id, { situacion: f.linea_situacion, funcion: f.linea_funcion, naturaleza: f.linea_naturaleza }]));
  }

  /** Línea efectiva de cada cuenta en cada estado: la personalizada o la por defecto. */
  private efectivo(c: CuentaMapeable, propio: Mapeo | undefined): Mapeo {
    const def = mapeoPorDefecto(c);
    return { situacion: propio?.situacion ?? def.situacion, funcion: propio?.funcion ?? def.funcion, naturaleza: propio?.naturaleza ?? def.naturaleza };
  }

  /** Saldo deudor (debe − haber) de cada cuenta hasta una fecha, desde el origen del libro y sin los cierres anuales. */
  private async saldosAl(q: Q, libro: 'ifrs' | 'tributario', hasta: string): Promise<Map<string, number>> {
    const filas = await q<{ cuenta_id: string; saldo: string }>(
      `SELECT l.cuenta_id, sum(l.debe - l.haber) AS saldo FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
        WHERE l.libro IN ('ambos', $1) AND a.fecha <= $2::date AND ${SIN_CIERRES}
        GROUP BY l.cuenta_id`,
      [libro, hasta],
    );
    return new Map(filas.map((f) => [f.cuenta_id, Number(f.saldo)]));
  }

  private filaMapeo(c: CuentaPlan, propio: Mapeo | undefined, saldo: number) {
    const def = mapeoPorDefecto(c);
    const uno = (estado: EstadoEeff) => {
      if (!def[estado]) return null;
      const personal = propio?.[estado] ?? null;
      return { linea: personal ?? def[estado]!, porDefecto: def[estado]!, personalizada: personal !== null && personal !== def[estado] };
    };
    return { id: c.id, codigo: c.codigo, nombre: c.nombre, tipo: c.tipo, activa: c.activa, saldoIfrs: saldo, situacion: uno('situacion'), funcion: uno('funcion'), naturaleza: uno('naturaleza') };
  }

  mapeo(s: Sesion) {
    return this.tx(s, async (q) => {
      const cuentas = await this.cuentasPlan(q);
      const propios = await this.mapeos(q);
      const saldos = await this.saldosAl(q, 'ifrs', hoyEnChile());
      return {
        estados: (Object.keys(NOMBRE_ESTADO) as EstadoEeff[]).map((clave) => ({ clave, nombre: `Estado ${NOMBRE_ESTADO[clave]}` })),
        secciones: SECCIONES_SITUACION.map((x) => ({ clave: x.clave, nombre: x.nombre })),
        lineas: LINEAS_EEFF,
        cuentas: cuentas.filter((c) => c.activa || saldos.get(c.id)).map((c) => this.filaMapeo(c, propios.get(c.id), saldos.get(c.id) ?? 0)),
      };
    });
  }

  guardarMapeo(s: Sesion, cuentaId: string, d: z.infer<typeof MapeoSchema>) {
    return this.tx(s, async (q) => {
      const [c] = await q<CuentaPlan & { imputable: boolean }>(`SELECT id, codigo, nombre, tipo, activa, imputable FROM cuentas WHERE id = $1`, [cuentaId]);
      if (!c) throw new NotFoundException('La cuenta no existe');
      if (!c.imputable) throw new BadRequestException(`La cuenta ${c.codigo} agrupa otras cuentas: el mapeo es de las cuentas imputables`);
      const saldo = (await this.saldosAl(q, 'ifrs', hoyEnChile())).get(c.id) ?? 0;
      // Complementaria: de activo con saldo acreedor (como la depreciación acumulada) o de pasivo con saldo deudor.
      const complementaria = /acumulad|deterioro|estimaci/i.test(c.nombre) || (c.tipo === 'activo' && saldo < 0) || (c.tipo === 'pasivo' && saldo > 0);
      const campos: [EstadoEeff, string | null | undefined][] = [['situacion', d.lineaSituacion], ['funcion', d.lineaFuncion], ['naturaleza', d.lineaNaturaleza]];
      for (const [estado, linea] of campos) {
        if (!linea) continue;
        const motivo = revisarLinea({ ...c, complementaria }, estado, linea);
        if (motivo) throw new BadRequestException(motivo);
      }
      const antes = (await this.mapeos(q)).get(c.id);
      const nuevo: Mapeo = {
        situacion: d.lineaSituacion === undefined ? (antes?.situacion ?? null) : d.lineaSituacion,
        funcion: d.lineaFuncion === undefined ? (antes?.funcion ?? null) : d.lineaFuncion,
        naturaleza: d.lineaNaturaleza === undefined ? (antes?.naturaleza ?? null) : d.lineaNaturaleza,
      };
      if (!nuevo.situacion && !nuevo.funcion && !nuevo.naturaleza) {
        await q(`DELETE FROM mapeo_eeff WHERE cuenta_id = $1`, [c.id]);
      } else {
        await q(
          `INSERT INTO mapeo_eeff (tenant_id, cuenta_id, linea_situacion, linea_funcion, linea_naturaleza, actualizado_por) VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (tenant_id, cuenta_id) DO UPDATE SET linea_situacion = EXCLUDED.linea_situacion, linea_funcion = EXCLUDED.linea_funcion,
             linea_naturaleza = EXCLUDED.linea_naturaleza, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
          [s.tenantId, c.id, nuevo.situacion, nuevo.funcion, nuevo.naturaleza, s.usuarioId],
        );
      }
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'mapeo_eeff', entidadId: c.id, accion: 'editar', cambios: { cuenta: c.codigo, antes: antes ?? null, despues: nuevo }, ip: s.ip,
      });
      return this.filaMapeo(c, nuevo, saldo);
    });
  }

  /* ------------------------------------------------------------------ estados financieros */

  estados(s: Sesion, f: FiltroEstados) {
    return this.tx(s, (q) => this.estadosEn(q, s.tenantId, f));
  }

  /** Los estados en una transacción ya abierta (los usan también las notas). */
  async estadosEn(q: Q, tenantId: string, f: FiltroEstados) {
    const hasta = f.hasta ?? hoyEnChile();
    const comparativo = f.comparativo === 'si';
    const anio = Number(hasta.slice(0, 4));
    const politica = await this.politicaEn(q, tenantId, hasta);
    const advertencias = advertenciasPolitica(politica);

    // Fechas: cierre del año anterior (inicio del período actual), el mismo día del año anterior y el cierre de hace dos años.
    const finAnterior = `${anio - 1}-12-31`;
    const hastaAnterior = haceUnAnio(hasta);
    const finAnterior2 = `${anio - 2}-12-31`;
    const [B, B0, Ba, Ba0] = await enOrden([hasta, finAnterior, hastaAnterior, finAnterior2], (d) => this.saldosAl(q, f.libro, d));

    const cuentas = await this.cuentasPlan(q);
    const propios = await this.mapeos(q);
    const lineaDe = new Map(cuentas.map((c) => [c.id, this.efectivo(c, propios.get(c.id))]));
    const saldo = (m: Map<string, number>, id: string) => m.get(id) ?? 0;
    const resultadoAl = (m: Map<string, number>) => -cuentas.filter((c) => esDeResultado(c.tipo)).reduce((t, c) => t + saldo(m, c.id), 0);
    const anterior = (n: number) => (comparativo ? n : 0);
    const ningunaCero = (x: Par) => x.actual !== 0 || x.anterior !== 0;

    /* -------------------------------------------- situación financiera */
    const signoSituacion = (l: LineaEeff) => l.signo;
    const valorLinea = (codigo: string, m: Map<string, number>) => {
      const l = lineaEeff(codigo)!;
      return cuentas.filter((c) => lineaDe.get(c.id)!.situacion === codigo).reduce((t, c) => t + signoSituacion(l) * saldo(m, c.id), 0);
    };
    // Resultados de los años anteriores al de la fecha, y resultado del año hasta la fecha.
    const previosActual = resultadoAl(B0), previosAnterior = resultadoAl(Ba0);
    const periodoActual = resultadoAl(B) - previosActual, periodoAnterior = resultadoAl(B0) - previosAnterior;
    const secciones = SECCIONES_SITUACION.map((sec) => {
      const lineas = LINEAS_EEFF.filter((l) => l.estado === 'situacion' && l.seccion === sec.clave).map((l) => {
        if (l.codigo === 'sf_resultado_periodo') {
          return { codigo: l.codigo, nombre: l.nombre, calculada: true, actual: periodoActual, anterior: anterior(periodoAnterior), cuentas: [] as unknown[] };
        }
        const deLinea = cuentas
          .filter((c) => lineaDe.get(c.id)!.situacion === l.codigo)
          .map((c) => ({ id: c.id as string | null, codigo: c.codigo, nombre: c.nombre, actual: l.signo * saldo(B, c.id), anterior: anterior(l.signo * saldo(B0, c.id)) }))
          .filter(ningunaCero);
        if (l.codigo === 'sf_resultados_acumulados') {
          const previos = { id: null, codigo: '', nombre: 'Resultados de ejercicios anteriores', actual: previosActual, anterior: anterior(previosAnterior) };
          if (ningunaCero(previos)) deLinea.push(previos);
        }
        return {
          codigo: l.codigo, nombre: l.nombre, actual: deLinea.reduce((t, c) => t + c.actual, 0), anterior: deLinea.reduce((t, c) => t + c.anterior, 0), cuentas: deLinea,
        };
      });
      return {
        clave: sec.clave, nombre: sec.nombre, lineas,
        total: { actual: lineas.reduce((t, l) => t + l.actual, 0), anterior: lineas.reduce((t, l) => t + l.anterior, 0) },
      };
    });
    const sumaSecciones = (claves: string[]): Par => {
      const xs = secciones.filter((x) => claves.includes(x.clave));
      return { actual: xs.reduce((t, x) => t + x.total.actual, 0), anterior: xs.reduce((t, x) => t + x.total.anterior, 0) };
    };
    const totalActivos = sumaSecciones(['activo_corriente', 'activo_no_corriente']);
    const totalPasivosPatrimonio = sumaSecciones(['pasivo_corriente', 'pasivo_no_corriente', 'patrimonio']);
    for (const k of ['actual', 'anterior'] as const) {
      if (totalActivos[k] !== totalPasivosPatrimonio[k]) {
        const al = k === 'actual' ? hasta : finAnterior;
        advertencias.push(
          `La situación financiera al ${al} no cuadra: activos ${pesos(totalActivos[k])}, pasivos y patrimonio ${pesos(totalPasivosPatrimonio[k])} (diferencia ${pesos(totalActivos[k] - totalPasivosPatrimonio[k])}). Revisa el mapeo de las cuentas`,
        );
      }
    }

    /* -------------------------------------------- resultados */
    const presentacion = politica.presentacionGastos;
    const mov = (fin: Map<string, number>, inicio: Map<string, number>, id: string) => saldo(fin, id) - saldo(inicio, id);
    // Hito C8.1: contra el presupuesto, la columna comparada es el presupuesto vigente del año acumulado al mes de `hasta`,
    // con el signo de los estados (ingresos positivos; costos y gastos negativos).
    const contraPresupuesto = f.comparar === 'presupuesto';
    const comparar = contraPresupuesto ? 'presupuesto' : 'anterior';
    const hastaMes = Number(hasta.slice(5, 7));
    const ppto = contraPresupuesto ? await presupuestoAcumuladoPorCuenta(q, anio, hastaMes) : null;
    if (contraPresupuesto && !ppto) advertencias.push(`No hay un presupuesto vigente para ${anio}: la columna del presupuesto queda en 0`);
    const comparada = (c: CuentaPlan) => {
      if (!contraPresupuesto) return anterior(-mov(Ba, Ba0, c.id));
      const monto = ppto?.porCuenta.get(c.id) ?? 0;
      return c.tipo === 'ingreso' ? monto : -monto;
    };
    const lineasRes = LINEAS_EEFF.filter((l) => l.estado === presentacion);
    const valores = new Map<string, Par>();
    const resultados = lineasRes.map((l) => {
      if (l.calculada) return { codigo: l.codigo, nombre: l.nombre, calculada: true, actual: 0, anterior: 0, cuentas: [] as unknown[] };
      const deLinea = cuentas
        .filter((c) => esDeResultado(c.tipo) && lineaDe.get(c.id)![presentacion] === l.codigo)
        .map((c) => ({ id: c.id, codigo: c.codigo, nombre: c.nombre, actual: -mov(B, B0, c.id), anterior: comparada(c) }))
        .filter(ningunaCero);
      const par = { actual: deLinea.reduce((t, c) => t + c.actual, 0), anterior: deLinea.reduce((t, c) => t + c.anterior, 0) };
      valores.set(l.codigo, par);
      return { codigo: l.codigo, nombre: l.nombre, ...par, cuentas: deLinea };
    });
    // Las calculadas suman todas las líneas anteriores a ellas.
    for (const r of resultados) {
      if (!r.calculada) continue;
      const orden = lineaEeff(r.codigo)!.orden;
      const previas = lineasRes.filter((l) => !l.calculada && l.orden < orden).map((l) => valores.get(l.codigo)!);
      r.actual = previas.reduce((t, p) => t + p.actual, 0);
      r.anterior = previas.reduce((t, p) => t + p.anterior, 0);
    }

    /* -------------------------------------------- cambios en el patrimonio */
    const capital = (m: Map<string, number>) => valorLinea('sf_capital', m);
    const acumulados = (m: Map<string, number>) => valorLinea('sf_resultados_acumulados', m);
    const reservas = (m: Map<string, number>) => valorLinea('sf_otras_reservas', m);
    // Saldo inicial: al 31-12 del año anterior, con el resultado de ese año ya en resultados acumulados.
    const ini = { capital: capital(B0), resultados_acumulados: acumulados(B0) + resultadoAl(B0), otras_reservas: reservas(B0) };
    const fin = { capital: capital(B), resultados_acumulados: acumulados(B) + resultadoAl(B), otras_reservas: reservas(B) };
    const fila = (concepto: string, x: { capital: number; resultados_acumulados: number; otras_reservas: number }) => ({
      concepto, ...x, total: x.capital + x.resultados_acumulados + x.otras_reservas,
    });
    const patrimonio = {
      componentes: ['capital', 'resultados_acumulados', 'otras_reservas', 'total'],
      filas: [
        fila('Saldo inicial', ini),
        fila('Resultado del período', { capital: 0, resultados_acumulados: periodoActual, otras_reservas: 0 }),
        fila('Aportes y retiros de capital', { capital: fin.capital - ini.capital, resultados_acumulados: 0, otras_reservas: 0 }),
        fila('Otros movimientos', { capital: 0, resultados_acumulados: fin.resultados_acumulados - ini.resultados_acumulados - periodoActual, otras_reservas: fin.otras_reservas - ini.otras_reservas }),
        fila('Saldo final', fin),
      ],
    };

    /* -------------------------------------------- flujo de efectivo (indirecto) */
    // Las transacciones que no usaron efectivo salen de la inversión y del financiamiento (NIIF para las pymes 7.18):
    // el flujo se calcula con los saldos finales sin ellas y se revelan aparte.
    const sinEf = await this.sinEfectivo(q, f.libro, `${anio}-01-01`, hasta, cuentas, lineaDe);
    const sinEfAnterior = comparativo ? await this.sinEfectivo(q, f.libro, `${anio - 1}-01-01`, hastaAnterior, cuentas, lineaDe) : null;
    const sinMovimientos = (m: Map<string, number>, ajuste: Map<string, number>) => {
      const r = new Map(m);
      for (const [cuenta, monto] of ajuste) r.set(cuenta, (r.get(cuenta) ?? 0) - monto);
      return r;
    };
    const flujo = {
      ...this.flujo(cuentas, lineaDe, { B: sinMovimientos(B, sinEf.ajuste), B0, Ba: sinEfAnterior ? sinMovimientos(Ba, sinEfAnterior.ajuste) : Ba, Ba0 }, comparativo),
      sinEfectivo: sinEf.items,
    };
    if (flujo.diferencia !== 0) {
      advertencias.push(`El flujo de efectivo no cuadra con la variación del efectivo por ${pesos(flujo.diferencia)}: revisa el mapeo de las cuentas`);
    }

    return {
      hasta, libro: f.libro, comparativo, desde: `${anio}-01-01`,
      comparar,
      presupuesto: ppto ? { id: ppto.presupuesto.id, anio, version: ppto.presupuesto.version, nombre: ppto.presupuesto.nombre, hastaMes } : null,
      anterior: comparativo ? { situacionAl: finAnterior, desde: `${anio - 1}-01-01`, hasta: hastaAnterior } : null,
      politica,
      situacion: { secciones, totalActivos, totalPasivosPatrimonio },
      resultados: { presentacion, lineas: resultados },
      patrimonio,
      flujo,
      advertencias,
    };
  }

  /**
   * Flujo indirecto: resultado del período, más la depreciación y las pérdidas en bajas, más o menos la variación del
   * capital de trabajo (operación); compras de activo fijo y otros activos no corrientes (inversión); obligaciones
   * financieras, capital, retiros y otras reservas (financiamiento). Cada línea de la situación financiera que no es
   * efectivo cae en una de las tres, así la variación cuadra con el efectivo.
   */
  private flujo(
    cuentas: CuentaPlan[],
    lineaDe: Map<string, Mapeo>,
    b: { B: Map<string, number>; B0: Map<string, number>; Ba: Map<string, number>; Ba0: Map<string, number> },
    comparativo: boolean,
  ) {
    const saldo = (m: Map<string, number>, id: string) => m.get(id) ?? 0;
    /** Valor de la línea (con su signo de presentación) en un corte. */
    const valor = (codigo: string, m: Map<string, number>) =>
      cuentas.filter((c) => lineaDe.get(c.id)!.situacion === codigo).reduce((t, c) => t + lineaEeff(codigo)!.signo * saldo(m, c.id), 0);
    const delta = (codigo: string, fin: Map<string, number>, inicio: Map<string, number>) => valor(codigo, fin) - valor(codigo, inicio);
    const resultado = (fin: Map<string, number>, inicio: Map<string, number>) =>
      -cuentas.filter((c) => esDeResultado(c.tipo)).reduce((t, c) => t + saldo(fin, c.id) - saldo(inicio, c.id), 0);
    // Depreciación y pérdidas en bajas: las cuentas 6.1.04 (gasto que no es salida de efectivo).
    const depreciacion = (fin: Map<string, number>, inicio: Map<string, number>) =>
      cuentas.filter((c) => c.codigo === '6.1.04' || c.codigo.startsWith('6.1.04.')).reduce((t, c) => t + saldo(fin, c.id) - saldo(inicio, c.id), 0);

    type Item = { concepto: string; calcular: (fin: Map<string, number>, inicio: Map<string, number>) => number; siempre?: boolean };
    const variacion = (codigo: string, lado: 1 | -1): Item => ({
      concepto: `Variación de ${lineaEeff(codigo)!.nombre.toLowerCase()}`,
      calcular: (fin, inicio) => lado * delta(codigo, fin, inicio),
    });
    const operacion: Item[] = [
      { concepto: 'Resultado del período', calcular: resultado, siempre: true },
      { concepto: 'Depreciación y pérdidas en bajas de activo fijo', calcular: depreciacion, siempre: true },
      ...['sf_deudores', 'sf_inventarios', 'sf_impuestos_corrientes_activo', 'sf_otros_activos_corrientes', 'sf_impuestos_diferidos_activo'].map((c) => variacion(c, -1)),
      ...['sf_acreedores', 'sf_impuestos_corrientes_pasivo', 'sf_beneficios_empleados', 'sf_otros_pasivos_corrientes', 'sf_impuestos_diferidos_pasivo', 'sf_otras_provisiones_no_corrientes'].map(
        (c) => variacion(c, 1),
      ),
    ];
    const inversion: Item[] = [
      {
        // La variación del valor neto sin la depreciación del período ni las pérdidas en bajas (ya sumadas en la
        // operación): sin bajas, es la variación bruta del costo.
        concepto: 'Compras de propiedades, planta y equipo',
        calcular: (fin, inicio) => -delta('sf_ppe', fin, inicio) - depreciacion(fin, inicio),
        siempre: true,
      },
      { concepto: 'Activos intangibles', calcular: (fin, inicio) => -delta('sf_intangibles', fin, inicio) },
      { concepto: 'Otros activos no corrientes', calcular: (fin, inicio) => -delta('sf_otros_activos_no_corrientes', fin, inicio) },
    ];
    const financiamiento: Item[] = [
      { concepto: 'Obligaciones financieras', calcular: (fin, inicio) => delta('sf_obligaciones_corrientes', fin, inicio) + delta('sf_obligaciones_no_corrientes', fin, inicio) },
      { concepto: 'Aportes y retiros de capital', calcular: (fin, inicio) => delta('sf_capital', fin, inicio) },
      // Dividendos o retiros: movimientos de resultados acumulados que no vienen del cierre anual.
      { concepto: 'Dividendos y retiros', calcular: (fin, inicio) => delta('sf_resultados_acumulados', fin, inicio) },
      { concepto: 'Otras reservas', calcular: (fin, inicio) => delta('sf_otras_reservas', fin, inicio) },
    ];
    const armar = (items: Item[]) =>
      items
        .map((i) => ({ concepto: i.concepto, actual: i.calcular(b.B, b.B0), anterior: comparativo ? i.calcular(b.Ba, b.Ba0) : 0, siempre: i.siempre }))
        .filter((i) => i.siempre || i.actual !== 0 || i.anterior !== 0)
        .map(({ siempre: _, ...i }) => i);
    const op = armar(operacion), inv = armar(inversion), fin = armar(financiamiento);
    const total = (xs: { actual: number; anterior: number }[]): Par => ({ actual: xs.reduce((t, x) => t + x.actual, 0), anterior: xs.reduce((t, x) => t + x.anterior, 0) });
    const totalOperacion = total(op), totalInversion = total(inv), totalFinanciamiento = total(fin);
    const variacionTotal = totalOperacion.actual + totalInversion.actual + totalFinanciamiento.actual;
    const efectivoInicial = valor('sf_efectivo', b.B0);
    const efectivoFinal = valor('sf_efectivo', b.B);
    const variacionAnterior = totalOperacion.anterior + totalInversion.anterior + totalFinanciamiento.anterior;
    return {
      metodo: 'indirecto' as const,
      operacion: op,
      inversion: inv,
      financiamiento: fin,
      totalOperacion,
      totalInversion,
      totalFinanciamiento,
      variacion: variacionTotal,
      efectivoInicial,
      efectivoFinal,
      diferencia: variacionTotal - (efectivoFinal - efectivoInicial),
      anterior: comparativo
        ? {
            variacion: variacionAnterior,
            efectivoInicial: valor('sf_efectivo', b.Ba0),
            efectivoFinal: valor('sf_efectivo', b.Ba),
            diferencia: variacionAnterior - (valor('sf_efectivo', b.Ba) - valor('sf_efectivo', b.Ba0)),
          }
        : null,
    };
  }

  /**
   * Transacciones del rango que no usaron efectivo:
   * - Altas de activo fijo sin efectivo: asientos de origen alta_activo (un activo aportado como capital, por ejemplo) o
   *   de compra con líneas de propiedades, planta y equipo, que no tocan cuentas de efectivo. Su adición sale de la
   *   inversión y su contrapartida (capital, proveedores) sale de la línea donde cayó.
   * - La compra a crédito es sin efectivo hasta que se paga: la parte de activo fijo de cada pago a esos documentos
   *   pasa de la operación (acreedores) a la inversión.
   * Devuelve lo que hay que restar al saldo final (deudor) de cada cuenta para calcular el flujo y la revelación.
   */
  private async sinEfectivo(q: Q, libro: 'ifrs' | 'tributario', desde: string, hasta: string, cuentas: CuentaPlan[], lineaDe: Map<string, Mapeo>) {
    const ajuste = new Map<string, number>();
    const items: { concepto: string; monto: number }[] = [];
    const sumar = (cuenta: string, monto: number) => ajuste.set(cuenta, (ajuste.get(cuenta) ?? 0) + monto);
    const situacion = (cuenta: string) => lineaDe.get(cuenta)?.situacion ?? null;
    const tipoDe = new Map(cuentas.map((c) => [c.id, c.tipo]));

    const lineas = await q<{ id: string; origen: string; glosa: string; cuenta_id: string; neto: string }>(
      `SELECT a.id, a.origen, a.glosa, l.cuenta_id, sum(l.debe - l.haber) AS neto FROM asientos a JOIN asiento_lineas l ON l.asiento_id = a.id
        WHERE a.origen IN ('alta_activo', 'compra') AND a.fecha BETWEEN $1::date AND $2::date AND l.libro IN ('ambos', $3)
        GROUP BY a.id, a.origen, a.glosa, a.numero, l.cuenta_id ORDER BY a.fecha, a.numero, l.cuenta_id`,
      [desde, hasta, libro],
    );
    const porAsiento = new Map<string, typeof lineas>();
    for (const l of lineas) porAsiento.set(l.id, [...(porAsiento.get(l.id) ?? []), l]);
    for (const ls of porAsiento.values()) {
      const ppe = ls.filter((l) => situacion(l.cuenta_id) === 'sf_ppe');
      const adicion = ppe.reduce((t, l) => t + Number(l.neto), 0);
      if (!adicion || ls.some((l) => situacion(l.cuenta_id) === 'sf_efectivo')) continue;
      // Contrapartida: las líneas del otro lado (capital, proveedores); deben ser de balance para sacarlas del flujo.
      const contra = ls.filter((l) => situacion(l.cuenta_id) !== 'sf_ppe' && Math.sign(Number(l.neto)) === -Math.sign(adicion));
      if (!contra.length || contra.some((l) => esDeResultado(tipoDe.get(l.cuenta_id) ?? 'gasto'))) continue;
      for (const l of ppe) sumar(l.cuenta_id, Number(l.neto));
      const partes = prorratear(adicion, contra.map((l) => Math.abs(Number(l.neto))));
      contra.forEach((l, i) => sumar(l.cuenta_id, -partes[i]));
      items.push({ concepto: ls[0].origen === 'compra' ? `Compra a crédito de activo fijo: ${ls[0].glosa}` : ls[0].glosa, monto: adicion });
    }

    // Pagos de documentos con activo fijo: la parte del activo (neto sobre el total del documento) es inversión.
    const pagos = await q<{ tipo: string; monto: string; total: string; base: string; activo: string; lineas: string }>(
      `SELECT a.tipo, pa.monto, c.total, c.neto + c.exento AS base,
              (SELECT COALESCE(sum(cl.total), 0) FROM compra_lineas cl WHERE cl.compra_id = c.id AND cl.clase_activo_id IS NOT NULL) AS activo,
              (SELECT COALESCE(sum(cl.total), 0) FROM compra_lineas cl WHERE cl.compra_id = c.id) AS lineas
         FROM asientos a JOIN (SELECT 'pago_proveedor' AS origen, pago_id::text AS origen_id, compra_id, monto FROM pago_aplicaciones
                               -- Un anticipo salió antes como operación: al aplicarlo a un activo pasa a inversión.
                               UNION ALL SELECT 'uso_anticipo_proveedor', uso_id::text, compra_id, monto FROM usos_anticipo_proveedor_lineas WHERE compra_id IS NOT NULL) pa
                ON pa.origen = a.origen AND pa.origen_id = a.origen_id JOIN compras c ON c.id = pa.compra_id
        WHERE a.origen IN ('pago_proveedor', 'uso_anticipo_proveedor') AND a.fecha BETWEEN $1::date AND $2::date
          AND EXISTS (SELECT 1 FROM compra_lineas cl WHERE cl.compra_id = c.id AND cl.clase_activo_id IS NOT NULL)`,
      [desde, hasta],
    );
    let pagado = 0;
    for (const p of pagos) {
      if (!Number(p.total) || !Number(p.lineas)) continue;
      const parte = Math.round((Number(p.monto) * Number(p.base) * (Number(p.activo) / Number(p.lineas))) / Number(p.total));
      pagado += p.tipo === 'reversa' ? -parte : parte;
    }
    if (pagado) {
      const ppe = cuentas.find((c) => situacion(c.id) === 'sf_ppe' && c.tipo === 'activo');
      const acreedores = cuentas.find((c) => situacion(c.id) === 'sf_acreedores');
      if (ppe && acreedores) {
        sumar(ppe.id, -pagado);
        sumar(acreedores.id, pagado);
      }
    }
    return { ajuste, items };
  }

  /** Los cuatro estados en un CSV (separado por punto y coma, con BOM), un estado por bloque. */
  async estadosCsv(s: Sesion, f: z.infer<typeof EstadosSchema>) {
    const e = await this.estados(s, f);
    const filas: (string | number | null)[][] = [];
    const libro = e.libro === 'ifrs' ? 'IFRS' : 'tributario';
    filas.push([`Estado de situación financiera al ${e.hasta} (libro ${libro})`], ['Sección', 'Línea', 'Cuenta', 'Actual', 'Anterior']);
    for (const sec of e.situacion.secciones) {
      for (const l of sec.lineas) {
        filas.push([sec.nombre, l.nombre, null, l.actual, l.anterior]);
        for (const c of l.cuentas as { codigo: string; nombre: string; actual: number; anterior: number }[]) {
          filas.push([sec.nombre, l.nombre, `${c.codigo} ${c.nombre}`.trim(), c.actual, c.anterior]);
        }
      }
      filas.push([`Total ${sec.nombre.toLowerCase()}`, null, null, sec.total.actual, sec.total.anterior]);
    }
    filas.push(['Total activos', null, null, e.situacion.totalActivos.actual, e.situacion.totalActivos.anterior]);
    filas.push(['Total pasivos y patrimonio', null, null, e.situacion.totalPasivosPatrimonio.actual, e.situacion.totalPasivosPatrimonio.anterior]);
    filas.push([], [`Estado de resultados por ${e.resultados.presentacion === 'funcion' ? 'función' : 'naturaleza'}, ${e.desde} a ${e.hasta}`], ['Línea', 'Cuenta', 'Actual', e.comparar === 'presupuesto' ? 'Presupuesto' : 'Anterior']);
    for (const l of e.resultados.lineas) {
      filas.push([l.nombre, null, l.actual, l.anterior]);
      for (const c of l.cuentas as { codigo: string; nombre: string; actual: number; anterior: number }[]) filas.push([l.nombre, `${c.codigo} ${c.nombre}`, c.actual, c.anterior]);
    }
    filas.push([], ['Estado de cambios en el patrimonio'], ['Concepto', 'Capital', 'Resultados acumulados', 'Otras reservas', 'Total']);
    for (const p of e.patrimonio.filas) filas.push([p.concepto, p.capital, p.resultados_acumulados, p.otras_reservas, p.total]);
    filas.push([], ['Estado de flujos de efectivo (método indirecto)'], ['Actividad', 'Concepto', 'Actual', 'Anterior']);
    for (const [nombre, items] of [['Operación', e.flujo.operacion], ['Inversión', e.flujo.inversion], ['Financiamiento', e.flujo.financiamiento]] as const) {
      for (const i of items) filas.push([nombre, i.concepto, i.actual, i.anterior]);
    }
    filas.push(['Variación del efectivo', null, e.flujo.variacion, null], ['Efectivo inicial', null, e.flujo.efectivoInicial, null], ['Efectivo final', null, e.flujo.efectivoFinal, null]);
    if (e.flujo.sinEfectivo.length) {
      filas.push([], ['Transacciones que no usaron efectivo'], ['Concepto', 'Monto']);
      for (const i of e.flujo.sinEfectivo) filas.push([i.concepto, i.monto]);
    }
    if (e.advertencias.length) {
      filas.push([], ['Advertencias']);
      for (const a of e.advertencias) filas.push([a]);
    }
    const celda = (v: string | number | null) => {
      if (v === null || v === undefined) return '';
      const t = String(v);
      return /[";\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    };
    return { contenido: `\uFEFF${filas.map((f) => f.map(celda).join(';')).join('\r\n')}\r\n`, nombre: `estados-financieros-${e.hasta}-${e.libro}.csv` };
  }
}
