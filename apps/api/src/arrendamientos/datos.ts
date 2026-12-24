import { finDeMes } from '../activos/depreciacion';
import type { AjusteCalculado, ContextoAjuste, LineaAjuste } from '../ajustes/calculo';
import {
  acumuladoAl, ContratoArriendo, CuentaArriendo, diferenciaMontos, lineasArriendo, MonedaArriendo, montosEnCero, MontosArriendo, periodoDe, tablaArrendamiento,
  TablaArrendamiento,
} from '../ajustes/arrendamientos';
import { Q } from '../comun/db.service';
import { diasEntre, fechaIso } from '../comun/fechas';
import { parametros } from '../parametros/parametros';

/**
 * Datos de los arrendamientos (hito C9.3): lectura de los contratos, valores de la UF y del USD, lo ya registrado por
 * los ajustes y el ajuste mensual 'arrendamientos' (lo llama ajustes/calculo.ts).
 */

export interface FilaArrendamiento {
  id: string;
  codigo: string;
  descripcion: string;
  tipo: 'local' | 'bodega' | 'vehiculo' | 'equipo' | 'otro';
  proveedor: { id: string; nombre: string } | null;
  sucursal: { id: string; nombre: string } | null;
  centroCosto: { id: string; nombre: string } | null;
  fechaInicio: string;
  plazoMeses: number;
  moneda: MonedaArriendo;
  cuota: number;
  pagoAlInicio: boolean;
  tasaAnual: number;
  costosDirectos: number;
  fechaReconocimiento: string;
  tratamiento: 'derecho_uso' | 'gasto';
  cuentaGasto: { id: string; codigo: string; nombre: string };
  opciones: string | null;
  estado: 'vigente' | 'terminado';
  fechaTermino: string | null;
  motivoTermino: string | null;
  conAsientos: boolean;
}

/** Hay algún ajuste registrado (asiento vigente) del contrato. */
export const CON_ASIENTOS_SQL = `EXISTS (SELECT 1 FROM arrendamiento_ajustes x JOIN asientos ax ON ax.id = x.asiento_id WHERE x.arrendamiento_id = r.id AND ax.vigente)`;

export async function leerArrendamientos(q: Q, filtro: { id?: string; soloDerechoUso?: boolean; hasta?: string } = {}): Promise<FilaArrendamiento[]> {
  const filas = await q<Record<string, any>>(
    `SELECT r.*, r.fecha_inicio::text AS inicio_texto, r.fecha_reconocimiento::text AS reconocimiento_texto, r.fecha_termino::text AS termino_texto,
            p.razon_social AS proveedor_nombre, s.nombre AS sucursal_nombre, cc.nombre AS centro_nombre, k.codigo AS cuenta_codigo, k.nombre AS cuenta_nombre,
            ${CON_ASIENTOS_SQL} AS con_asientos
       FROM arrendamientos r JOIN cuentas k ON k.id = r.cuenta_gasto_id
       LEFT JOIN proveedores p ON p.id = r.proveedor_id LEFT JOIN sucursales s ON s.id = r.sucursal_id LEFT JOIN centros_costo cc ON cc.id = r.centro_costo_id
      WHERE ($1::uuid IS NULL OR r.id = $1::uuid) AND (NOT $2 OR r.tratamiento = 'derecho_uso') AND ($3::date IS NULL OR r.fecha_reconocimiento <= $3::date)
      ORDER BY r.codigo`,
    [filtro.id ?? null, filtro.soloDerechoUso ?? false, filtro.hasta ?? null],
  );
  return filas.map((f) => ({
    id: f.id, codigo: f.codigo, descripcion: f.descripcion, tipo: f.tipo,
    proveedor: f.proveedor_id ? { id: f.proveedor_id, nombre: f.proveedor_nombre } : null,
    sucursal: f.sucursal_id ? { id: f.sucursal_id, nombre: f.sucursal_nombre } : null,
    centroCosto: f.centro_costo_id ? { id: f.centro_costo_id, nombre: f.centro_nombre } : null,
    fechaInicio: f.inicio_texto, plazoMeses: Number(f.plazo_meses), moneda: f.moneda, cuota: Number(f.cuota), pagoAlInicio: f.pago_al_inicio, tasaAnual: Number(f.tasa_anual),
    costosDirectos: Number(f.costos_directos), fechaReconocimiento: f.reconocimiento_texto, tratamiento: f.tratamiento,
    cuentaGasto: { id: f.cuenta_gasto_id, codigo: f.cuenta_codigo, nombre: f.cuenta_nombre }, opciones: f.opciones ?? null, estado: f.estado,
    fechaTermino: f.termino_texto ?? null, motivoTermino: f.motivo_termino ?? null, conAsientos: f.con_asientos,
  }));
}

/* ------------------------------------------------------------------------------------------- valores de la moneda */

/** Código de la moneda en la tabla de tipos de cambio (la UF es CLF). */
const MONEDA_TABLA: Record<Exclude<MonedaArriendo, 'CLP'>, 'CLF' | 'USD'> = { UF: 'CLF', USD: 'USD' };

export interface ValoresMoneda {
  /**
   * Valor a una fecha: el de ese día o el último anterior. Estricto (el ajuste y la tabla): solo si tiene a lo más
   * la antigüedad que fija el parámetro `tipoCambioDias`; si no, null.
   */
  al(moneda: MonedaArriendo, fecha: string, estricto?: boolean): number | null;
}

/** Carga una vez los valores de la UF y del USD. */
export async function valoresMoneda(q: Q): Promise<ValoresMoneda> {
  const filas = await q<{ moneda: string; fecha: Date | string; valor: string }>(
    `SELECT moneda, fecha, valor FROM tipos_cambio WHERE moneda IN ('CLF', 'USD') ORDER BY moneda, fecha`,
  );
  const { tipoCambioDias } = await parametros(q);
  const lista = new Map<string, { fecha: string; valor: number }[]>();
  for (const f of filas) {
    const l = lista.get(f.moneda) ?? [];
    l.push({ fecha: fechaIso(f.fecha)!, valor: Number(f.valor) });
    lista.set(f.moneda, l);
  }
  return {
    al(moneda, fecha, estricto = true) {
      if (moneda === 'CLP') return 1;
      const l = lista.get(MONEDA_TABLA[moneda]) ?? [];
      let elegido: { fecha: string; valor: number } | null = null;
      for (const v of l) {
        if (v.fecha > fecha) break;
        elegido = v;
      }
      if (!elegido) return null;
      if (estricto && diasEntre(elegido.fecha, fecha) > tipoCambioDias) return null;
      return elegido.valor;
    },
  };
}

export const contratoDe = (r: Pick<FilaArrendamiento, keyof ContratoArriendo>): ContratoArriendo => ({
  fechaInicio: r.fechaInicio, plazoMeses: r.plazoMeses, moneda: r.moneda, cuota: r.cuota, pagoAlInicio: r.pagoAlInicio, tasaAnual: r.tasaAnual,
  costosDirectos: r.costosDirectos, fechaReconocimiento: r.fechaReconocimiento, fechaTermino: r.fechaTermino ?? null,
});

/** Tabla de amortización con los valores de la moneda (al fin de cada mes y en la fecha de reconocimiento). */
export function tablaCon(c: ContratoArriendo, v: ValoresMoneda): { tabla: TablaArrendamiento; valorInicial: number | null } {
  const valorInicial = v.al(c.moneda, c.fechaReconocimiento);
  return { tabla: tablaArrendamiento(c, valorInicial, (periodo) => v.al(c.moneda, finDeMes(periodo))), valorInicial };
}

/* ------------------------------------------------------------------------------------------- lo registrado */

/**
 * Lo registrado de cada contrato en asientos vigentes, de los meses anteriores a `antesDe` (o todos), y el último mes
 * registrado de cada uno.
 */
export async function registrados(q: Q, antesDe?: string): Promise<Map<string, { montos: MontosArriendo; ultimoPeriodo: string }>> {
  const filas = await q<Record<string, string>>(
    `SELECT x.arrendamiento_id, max(x.periodo) AS ultimo,
            sum(x.derecho_uso) AS derecho_uso, sum(x.pasivo_inicial) AS pasivo_inicial, sum(x.depreciacion) AS depreciacion, sum(x.interes) AS interes,
            sum(x.reajuste) AS reajuste, sum(x.cuota) AS cuota, sum(x.baja_derecho_uso) AS baja_derecho_uso, sum(x.baja_depreciacion) AS baja_depreciacion,
            sum(x.baja_pasivo) AS baja_pasivo, sum(x.termino) AS termino, sum(x.reclasificacion) AS reclasificacion
       FROM arrendamiento_ajustes x JOIN asientos a ON a.id = x.asiento_id
      WHERE a.vigente AND ($1::text IS NULL OR x.periodo < $1::text)
      GROUP BY x.arrendamiento_id`,
    [antesDe ?? null],
  );
  return new Map(
    filas.map((f) => [
      f.arrendamiento_id,
      {
        ultimoPeriodo: f.ultimo,
        montos: {
          derechoUso: Number(f.derecho_uso), pasivoInicial: Number(f.pasivo_inicial), depreciacion: Number(f.depreciacion), interes: Number(f.interes),
          reajuste: Number(f.reajuste), cuota: Number(f.cuota), bajaDerechoUso: Number(f.baja_derecho_uso), bajaDepreciacion: Number(f.baja_depreciacion),
          bajaPasivo: Number(f.baja_pasivo), termino: Number(f.termino), corriente: Number(f.reclasificacion),
        },
      },
    ]),
  );
}

/** Último mes con un ajuste registrado (vigente) de cada contrato, para avisar si se calcula un mes anterior. */
async function ultimosRegistrados(q: Q): Promise<Map<string, string>> {
  const filas = await q<{ arrendamiento_id: string; ultimo: string }>(
    `SELECT x.arrendamiento_id, max(x.periodo) AS ultimo FROM arrendamiento_ajustes x JOIN asientos a ON a.id = x.asiento_id WHERE a.vigente GROUP BY x.arrendamiento_id`,
  );
  return new Map(filas.map((f) => [f.arrendamiento_id, f.ultimo]));
}

/* ------------------------------------------------------------------------------------------- ajuste mensual */

export interface ContratoAjuste {
  id: string;
  codigo: string;
  descripcion: string;
  inicio: number;
  depreciacion: number;
  interes: number;
  reajuste: number;
  cuota: number;
  termino: number;
  reclasificacion: number;
  pasivoFinal: number;
  advertencia: string | null;
  /** Para guardar lo registrado (no se muestran). */
  pasivoInicial: number;
  bajaDerechoUso: number;
  bajaDepreciacion: number;
  bajaPasivo: number;
}

/**
 * Ajuste del mes (libro IFRS): por cada contrato con derecho de uso, lo acumulado al fin del mes menos lo ya
 * registrado en los meses anteriores (así un mes sin registrar se recoge en el siguiente). Agrupa las líneas de todos
 * los contratos en un asiento. Un contrato sin valor de la moneda de algún mes, o con ajustes registrados en meses
 * posteriores, queda fuera con su advertencia.
 */
export async function ajusteArrendamientos(c: ContextoAjuste, titulo: string): Promise<AjusteCalculado> {
  const periodo = periodoDe(c.fecha);
  const contratos = await leerArrendamientos(c.q, { soloDerechoUso: true, hasta: c.fecha });
  const vacio: AjusteCalculado = {
    tipo: 'arrendamientos', titulo, objetivo: 0, saldoActual: 0, ajuste: 0, conCambios: false, detalle: { tipo: 'arrendamientos', contratos: [] }, advertencias: [], lineas: [],
  };
  if (!contratos.length) return vacio;
  const v = await valoresMoneda(c.q);
  const previos = await registrados(c.q, periodo);
  const ultimos = await ultimosRegistrados(c.q);
  const porCuenta = new Map<string, LineaAjuste>();
  const sumar = (cuenta: LineaAjuste['cuenta'], monto: number) => {
    const llave = typeof cuenta === 'string' ? cuenta : `id:${cuenta.cuentaId}`;
    const l = porCuenta.get(llave);
    if (l) l.monto += monto;
    else porCuenta.set(llave, { cuenta, monto, libro: 'ifrs' });
  };
  const detalle: ContratoAjuste[] = [];
  const advertencias: string[] = [];
  let objetivo = 0;
  let movimientoPasivo = 0;
  for (const r of contratos) {
    const contrato = contratoDe(r);
    const { tabla, valorInicial } = tablaCon(contrato, v);
    const registrado = previos.get(r.id)?.montos ?? montosEnCero();
    const base = { id: r.id, codigo: r.codigo, descripcion: r.descripcion };
    const sinMovimiento = (advertencia: string | null, pasivo: number): ContratoAjuste => ({
      ...base, inicio: 0, depreciacion: 0, interes: 0, reajuste: 0, cuota: 0, termino: 0, reclasificacion: 0, pasivoFinal: pasivo, advertencia,
      pasivoInicial: 0, bajaDerechoUso: 0, bajaDepreciacion: 0, bajaPasivo: 0,
    });
    const pasivoRegistrado = registrado.pasivoInicial + registrado.interes + registrado.reajuste - registrado.cuota - registrado.bajaPasivo;
    const ultimo = ultimos.get(r.id);
    if (ultimo && ultimo > periodo) {
      const aviso = `${r.codigo}: tiene ajustes registrados en meses posteriores; reversa esos asientos para recalcular este mes`;
      advertencias.push(aviso);
      detalle.push(sinMovimiento(aviso, pasivoRegistrado));
      objetivo += pasivoRegistrado;
      continue;
    }
    const acumulado = acumuladoAl(contrato, tabla, valorInicial, periodo);
    if (!acumulado.ok) {
      const aviso = `${r.codigo}: ${acumulado.falta}; ingrésalo en Monedas (el contrato no se registra este mes)`;
      advertencias.push(aviso);
      detalle.push(sinMovimiento(aviso, pasivoRegistrado));
      objetivo += pasivoRegistrado;
      continue;
    }
    const d = diferenciaMontos(acumulado.montos, registrado);
    for (const l of lineasArriendo(d, r.moneda)) {
      sumar(l.cuenta === 'gasto_contrato' ? { cuentaId: r.cuentaGasto.id } : (l.cuenta as Exclude<CuentaArriendo, 'gasto_contrato'>), l.monto);
    }
    objetivo += acumulado.pasivoFinal;
    movimientoPasivo += d.pasivoInicial + d.interes + d.reajuste - d.cuota - d.bajaPasivo;
    detalle.push({
      ...base, inicio: d.derechoUso, depreciacion: d.depreciacion, interes: d.interes, reajuste: d.reajuste, cuota: d.cuota, termino: d.termino, reclasificacion: d.corriente,
      pasivoFinal: acumulado.pasivoFinal, advertencia: tabla.advertencias[0] ?? null,
      pasivoInicial: d.pasivoInicial, bajaDerechoUso: d.bajaDerechoUso, bajaDepreciacion: d.bajaDepreciacion, bajaPasivo: d.bajaPasivo,
    });
  }
  const lineas = [...porCuenta.values()].filter((l) => l.monto !== 0);
  const saldoActual = (await c.saldoIfrs('pasivo_arrendamiento_corriente', true)) + (await c.saldoIfrs('pasivo_arrendamiento_no_corriente', true));
  if (saldoActual + movimientoPasivo !== objetivo) {
    advertencias.push(
      `El saldo IFRS del pasivo por arrendamiento ($${saldoActual.toLocaleString('es-CL')}) no cuadra con lo registrado de los contratos: revisa los asientos manuales en esas cuentas`,
    );
  }
  advertencias.push('Arrendamientos (NIIF 16): reglas por validar con el contador; los cambios del contrato no se remiden (termina el contrato y crea uno nuevo)');
  return {
    tipo: 'arrendamientos', titulo, objetivo, saldoActual, ajuste: objetivo - saldoActual, conCambios: lineas.length > 0,
    detalle: { tipo: 'arrendamientos', contratos: detalle }, advertencias, lineas,
  };
}
