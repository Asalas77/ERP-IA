import { Q } from '../comun/db.service';
import { SIN_CIERRES } from '../contabilidad/estados.service';
import type { ClaveDeterminacion } from '../contabilidad/plan';
import { montoDe } from '../impuestos/f29';
import type { LineaF29 } from '../impuestos/f29';
import { tasaEn } from '@erpia/dominio';
import { parametrosTributarios } from '../impuestos/parametros';
import type { AjusteRenta, Determinacion, EntradaRenta, Regimen, SaldosRegistros, Socio, TablaIpc } from './calculo';

/** Aplica `fn` a cada elemento uno tras otro (las consultas de una transacción comparten cliente). */
async function enSerie<T, R>(elementos: T[], fn: (e: T) => Promise<R>): Promise<R[]> {
  const resultados: R[] = [];
  for (const e of elementos) resultados.push(await fn(e));
  return resultados;
}

/**
 * Lectura de los datos de la renta anual desde el libro (hito C9.1). Los saldos son del libro indicado, sin los asientos
 * de cierre ni de apertura anual (SIN_CIERRES), como los estados financieros. Las reglas están por validar con el contador.
 */

/** Fila de determinaciones_renta, con el nombre de quien la aprobó. */
export interface FilaDeterminacion {
  id: string;
  anio: number;
  regimen: Regimen;
  estado: 'borrador' | 'aprobada' | 'contabilizada';
  tasa: string | null;
  perdida_arrastre_inicial: string;
  ajustes: AjusteRenta[];
  saldos_iniciales_registros: Partial<SaldosRegistros>;
  resultado: Determinacion | null;
  asiento_provision_id: string | null;
  asiento_cm_id: string | null;
  aprobada_por: string | null;
  aprobada_en: Date | string | null;
}

export const COLUMNAS_DETERMINACION = `d.id, d.anio, d.regimen, d.estado, d.tasa, d.perdida_arrastre_inicial, d.ajustes, d.saldos_iniciales_registros, d.resultado,
  d.asiento_provision_id, d.asiento_cm_id, u.nombre AS aprobada_por, d.aprobada_en`;

export async function filaDeterminacion(q: Q, anio: number, bloquear = false): Promise<FilaDeterminacion | undefined> {
  const [f] = await q<FilaDeterminacion>(
    `SELECT ${COLUMNAS_DETERMINACION} FROM determinaciones_renta d LEFT JOIN usuarios u ON u.id = d.aprobada_por WHERE d.anio = $1${bloquear ? ' FOR UPDATE OF d' : ''}`,
    [anio],
  );
  return f ? { ...f, anio: Number(f.anio) } : undefined;
}

/** Cuentas de una clave de la determinación (todas sus filas, con y sin referencia). */
export async function cuentasDeClave(q: Q, clave: ClaveDeterminacion): Promise<string[]> {
  const filas = await q<{ cuenta_id: string }>(`SELECT DISTINCT cuenta_id FROM determinacion_cuentas WHERE clave = $1`, [clave]);
  return filas.map((f) => f.cuenta_id);
}

/** La cuenta por defecto de una clave, o null si no está configurada. */
export async function cuentaDeClave(q: Q, clave: ClaveDeterminacion): Promise<string | null> {
  const [f] = await q<{ cuenta_id: string }>(`SELECT cuenta_id FROM determinacion_cuentas WHERE clave = $1 AND referencia_id IS NULL LIMIT 1`, [clave]);
  return f?.cuenta_id ?? null;
}

/** Saldo deudor (debe − haber) de cada cuenta en un libro, entre dos fechas (desde null: desde el origen). */
export async function saldosLibro(q: Q, libro: 'ifrs' | 'tributario', desde: string | null, hasta: string): Promise<Map<string, number>> {
  const filas = await q<{ cuenta_id: string; saldo: string }>(
    `SELECT l.cuenta_id, sum(l.debe - l.haber) AS saldo FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
      WHERE l.libro IN ('ambos', $1) AND ($2::date IS NULL OR a.fecha >= $2::date) AND a.fecha <= $3::date AND ${SIN_CIERRES}
      GROUP BY l.cuenta_id`,
    [libro, desde, hasta],
  );
  return new Map(filas.map((f) => [f.cuenta_id, Number(f.saldo)]));
}

/** Movimiento neto (debe − haber) de una cuenta en el libro tributario, por mes del año. */
async function movimientosPorMes(q: Q, cuentaId: string | null, anio: number): Promise<{ periodo: string; neto: number }[]> {
  if (!cuentaId) return [];
  const filas = await q<{ periodo: string; neto: string }>(
    `SELECT to_char(a.fecha, 'YYYY-MM') AS periodo, sum(l.debe - l.haber) AS neto FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
      WHERE l.cuenta_id = $1 AND l.libro IN ('ambos', 'tributario') AND a.fecha BETWEEN $2::date AND $3::date AND ${SIN_CIERRES}
      GROUP BY 1 ORDER BY 1`,
    [cuentaId, `${anio}-01-01`, `${anio}-12-31`],
  );
  return filas.map((f) => ({ periodo: f.periodo, neto: Number(f.neto) })).filter((f) => f.neto !== 0);
}

export interface CuentaInfo {
  id: string;
  codigo: string;
  nombre: string;
  tipo: string;
}

export async function cuentasPorId(q: Q): Promise<Map<string, CuentaInfo>> {
  const filas = await q<CuentaInfo>(`SELECT id, codigo, nombre, tipo FROM cuentas ORDER BY codigo`);
  return new Map(filas.map((c) => [c.id, c]));
}

const RESULTADO = ['ingreso', 'costo', 'gasto'];
const BALANCE = ['activo', 'pasivo'];
const sumaDe = (saldos: Map<string, number>, cuentas: Map<string, CuentaInfo>, filtro: (c: CuentaInfo) => boolean) => {
  let t = 0;
  for (const [id, s] of saldos) {
    const c = cuentas.get(id);
    if (c && filtro(c)) t += s;
  }
  return t;
};
const sumaIds = (saldos: Map<string, number>, ids: string[]) => ids.reduce((t, id) => t + (saldos.get(id) ?? 0), 0);

export async function socios(q: Q): Promise<Socio[]> {
  const filas = await q<{ id: string; rut: string; nombre: string; porcentaje: string }>(`SELECT id, rut, nombre, porcentaje FROM socios ORDER BY porcentaje DESC, nombre`);
  return filas.map((s) => ({ id: s.id, rut: s.rut, nombre: s.nombre, porcentaje: Number(s.porcentaje) }));
}

/** IPC guardado, por período. */
export async function tablaIpc(q: Q, desde: string, hasta: string): Promise<TablaIpc> {
  const filas = await q<{ periodo: string; indice: string }>(`SELECT periodo, indice FROM ipc_empresa WHERE periodo BETWEEN $1 AND $2`, [desde, hasta]);
  return Object.fromEntries(filas.map((f) => [f.periodo, Number(f.indice)]));
}

/** Determinación aprobada o contabilizada de un año, si existe. */
export async function determinacionCerrada(q: Q, anio: number): Promise<{ estado: string; resultado: Determinacion } | undefined> {
  const [f] = await q<{ estado: string; resultado: Determinacion }>(
    `SELECT estado, resultado FROM determinaciones_renta WHERE anio = $1 AND estado IN ('aprobada', 'contabilizada')`,
    [anio],
  );
  return f;
}

/** Saldos finales de los registros de un año (si se escribieron). */
export async function registrosDelAnio(q: Q, anio: number): Promise<SaldosRegistros | null> {
  const filas = await q<{ registro: string; saldo_final: string }>(`SELECT registro, saldo_final FROM registros_tributarios WHERE anio = $1`, [anio]);
  if (!filas.length) return null;
  const s: SaldosRegistros = { rai: 0, rex: 0, sac: 0, ddan: 0 };
  for (const f of filas) s[f.registro.toLowerCase() as keyof SaldosRegistros] = Number(f.saldo_final);
  return s;
}

/** Datos auxiliares que el servicio usa además de la entrada del cálculo. */
export interface DatosRenta {
  entrada: EntradaRenta;
  perdidaDesdeAnterior: boolean;
  /** Saldo deudor de la cuenta PPM en el libro tributario al 31-12. */
  saldoPpm: number;
}

/**
 * Lee todo lo que necesita el cálculo de la renta del año: resultado tributario y financiero, tratamientos, saldos de
 * clientes, proveedores e inventario, capital propio, activo fijo, PPM, socios, saldos de registros y pérdida anterior.
 */
export async function leerDatos(
  q: Q,
  o: { anio: number; regimen: Regimen; tasa: number; fila: FilaDeterminacion | undefined },
): Promise<DatosRenta> {
  const { anio, regimen, fila } = o;
  const inicio = `${anio}-01-01`;
  const fin = `${anio}-12-31`;
  const finAnterior = `${anio - 1}-12-31`;
  const cuentas = await cuentasPorId(q);
  // En serie: todas usan el mismo cliente de la transacción (pg no admite consultas simultáneas en un cliente).
  const [impuestoRenta, correccion, impuestoDiferido, capital, retiros, ppmCuenta] = await enSerie(
    ['impuesto_renta', 'correccion_monetaria', 'impuesto_diferido', 'capital_pagado', 'retiros_socios', 'ppm'] as ClaveDeterminacion[],
    (c) => cuentaDeClave(q, c),
  );

  // Resultado tributario y financiero del año.
  const tribAnio = await saldosLibro(q, 'tributario', inicio, fin);
  const ifrsAnio = await saldosLibro(q, 'ifrs', inicio, fin);
  const fueraBase = new Set([impuestoRenta, correccion].filter(Boolean) as string[]);
  const fueraIfrs = new Set([impuestoRenta, impuestoDiferido].filter(Boolean) as string[]);
  const resultadoTributario = -sumaDe(tribAnio, cuentas, (c) => RESULTADO.includes(c.tipo) && !fueraBase.has(c.id)) || 0;
  const resultadoIfrs = -sumaDe(ifrsAnio, cuentas, (c) => RESULTADO.includes(c.tipo) && !fueraIfrs.has(c.id)) || 0;
  const excluidas = new Set([...fueraBase, ...fueraIfrs]);
  const diferencias = [...cuentas.values()]
    .filter((c) => RESULTADO.includes(c.tipo) && !excluidas.has(c.id) && (ifrsAnio.get(c.id) ?? 0) !== (tribAnio.get(c.id) ?? 0))
    .map((c) => {
      const ifrs = -(ifrsAnio.get(c.id) ?? 0) || 0;
      const tributario = -(tribAnio.get(c.id) ?? 0) || 0;
      return { cuentaId: c.id, codigo: c.codigo, nombre: c.nombre, ifrs, tributario, diferencia: tributario - ifrs };
    });

  // Tratamientos (agregados y deducciones).
  const filasTrat = await q<{ cuenta_id: string; tratamiento: 'agregado' | 'deduccion' }>(`SELECT cuenta_id, tratamiento FROM tratamientos_tributarios`);
  const tratamientos = filasTrat
    .filter((t) => !fueraBase.has(t.cuenta_id) && cuentas.has(t.cuenta_id))
    .map((t) => {
      const c = cuentas.get(t.cuenta_id)!;
      return { cuentaId: c.id, codigo: c.codigo, nombre: c.nombre, saldo: tribAnio.get(c.id) ?? 0, tratamiento: t.tratamiento };
    })
    .sort((a, b) => a.codigo.localeCompare(b.codigo));

  // Saldos de balance al 31-12 anterior y al 31-12 del año (desde el origen).
  const tribAnterior = await saldosLibro(q, 'tributario', null, finAnterior);
  const tribFinal = await saldosLibro(q, 'tributario', null, fin);
  const [clientes, proveedores, inventario] = await enSerie(['clientes', 'proveedores', 'inventario'] as ClaveDeterminacion[], (c) => cuentasDeClave(q, c));
  const par = (ids: string[]): [number, number] => [sumaIds(tribAnterior, ids), sumaIds(tribFinal, ids)];
  const cptInicial = sumaDe(tribAnterior, cuentas, (c) => BALANCE.includes(c.tipo));
  const patrimonioFinal = sumaDe(tribFinal, cuentas, (c) => BALANCE.includes(c.tipo));

  // Capital y retiros del año, por mes.
  const capitalMeses = (await movimientosPorMes(q, capital, anio)).map((m) => ({ periodo: m.periodo, monto: -m.neto }));
  const retirosMeses = (await movimientosPorMes(q, retiros, anio)).map((m) => ({ periodo: m.periodo, monto: m.neto }));

  // Activo fijo: vigentes al 1-1 (valor neto tributario al 31-12 anterior) y altas del año (costo), sin los dados de baja en el año.
  const activos = await q<{ id: string; codigo: string; descripcion: string; valor_compra: string; fecha_alta: string; depreciado: string }>(
    `SELECT a.id, a.codigo, a.descripcion, a.valor_compra, a.fecha_alta::text AS fecha_alta,
            COALESCE((SELECT sum(d.monto) FROM depreciaciones d WHERE d.activo_id = a.id AND d.libro = 'tributario' AND d.periodo <= $2), 0) AS depreciado
       FROM activos a
      WHERE a.fecha_alta <= $1::date AND (a.fecha_baja IS NULL OR a.fecha_baja > $1::date)
      ORDER BY a.codigo`,
    [fin, `${anio - 1}-12`],
  );
  const activosCm = activos.map((a) => {
    const delAnio = a.fecha_alta >= inicio;
    return {
      activoId: a.id, codigo: a.codigo, descripcion: a.descripcion,
      base: delAnio ? Number(a.valor_compra) : Number(a.valor_compra) - Number(a.depreciado),
      periodoAlta: delAnio ? a.fecha_alta.slice(0, 7) : null,
    };
  });

  // Pérdida de arrastre inicial.
  const anterior = await determinacionCerrada(q, anio - 1);
  const perdidaInicial = anterior ? Number(anterior.resultado.perdidaArrastreFinal ?? 0) : Number(fila?.perdida_arrastre_inicial ?? 0);

  // PPM: los F29 presentados o pagados del año (línea 62); sin ellos, el saldo de la cuenta PPM.
  const f29 = await q<{ periodo: string; lineas: LineaF29[] }>(
    `SELECT periodo, lineas FROM declaraciones WHERE formulario = 'F29' AND estado IN ('presentada', 'pagada') AND periodo BETWEEN $1 AND $2 ORDER BY periodo`,
    [`${anio}-01`, `${anio}-12`],
  );
  const saldoPpm = ppmCuenta ? (tribFinal.get(ppmCuenta) ?? 0) : 0;
  const ppm = f29.length
    ? { fuente: 'f29' as const, meses: f29.map((d) => ({ periodo: d.periodo, nominal: montoDe(d.lineas, 62) })) }
    : { fuente: 'cuenta' as const, meses: [{ periodo: `${anio}-12`, nominal: Math.max(0, saldoPpm) }] };

  // Saldos iniciales de los registros.
  const regAnterior = await registrosDelAnio(q, anio - 1);
  const manual = fila?.saldos_iniciales_registros ?? {};
  const iniciales: SaldosRegistros = regAnterior ?? { rai: Number(manual.rai ?? 0), rex: Number(manual.rex ?? 0), sac: Number(manual.sac ?? 0), ddan: Number(manual.ddan ?? 0) };

  const tributarios = await parametrosTributarios(q);
  const provisionContabilizada = fila?.estado === 'contabilizada' && !!fila.asiento_provision_id;
  const entrada: EntradaRenta = {
    anio, regimen, tasa: o.tasa,
    ipc: await tablaIpc(q, `${anio - 1}-11`, `${anio}-12`),
    resultadoTributario,
    tratamientos,
    tasaIva: tasaEn(tributarios.iva, fin),
    restitucionCredito: tasaEn(tributarios.restitucionCredito, fin),
    percibido: { clientes: par(clientes), proveedores: par(proveedores), inventario: par(inventario) },
    cm: { cptInicial, capital: capitalMeses, retiros: retirosMeses, activos: activosCm },
    perdidaInicial,
    ppm,
    socios: await socios(q),
    registros: { iniciales, desdeAnterior: !!regAnterior, patrimonioFinal, provisionContabilizada, capitalInicial: -(capital ? (tribAnterior.get(capital) ?? 0) : 0) || 0 },
    conciliacion: { resultadoIfrs, diferencias, impuestoDiferido: impuestoDiferido ? (ifrsAnio.get(impuestoDiferido) ?? 0) : 0 },
    ajustes: fila?.ajustes ?? [],
  };
  return { entrada, perdidaDesdeAnterior: !!anterior, saldoPpm };
}

/** Clases de los activos (para el asiento de corrección monetaria). */
export async function clasesDeActivos(q: Q, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const filas = await q<{ id: string; clase_id: string }>(`SELECT id, clase_id FROM activos WHERE id = ANY($1::uuid[])`, [ids]);
  return new Map(filas.map((f) => [f.id, f.clase_id]));
}
