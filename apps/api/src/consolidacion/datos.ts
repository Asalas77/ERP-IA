import { Q } from '../comun/db.service';
import { fechaIso } from '../comun/fechas';
import { esDeResultado, lineaEeff, mapeoPorDefecto } from '../contabilidad/eeff-lineas';
import { SIN_CIERRES, valoresLineasAl } from '../contabilidad/estados.service';
import type { TipoCuenta } from '../contabilidad/plan';
import { ventasDelPeriodo } from '../impuestos/datos';
import { vigenteEn } from '../monedas/tipos-cambio';
import type { MonedaGrupo, Valores } from './calculo';

/**
 * Lecturas de la consolidación (hito C9.2). Todas corren dentro de la transacción de UNA empresa (con su RLS): el
 * servicio abre una por empresa.
 */

/** Cierre del año anterior al de una fecha. */
export const finAnioAnterior = (fecha: string) => `${Number(fecha.slice(0, 4)) - 1}-12-31`;

/** Valores por línea (situación y resultados por función) de la empresa de la transacción al corte, libro IFRS. */
export async function valoresEmpresa(q: Q, hasta: string): Promise<Valores> {
  const v = await valoresLineasAl(q, hasta, 'ifrs');
  return { ...v.situacion, ...v.funcion };
}

/** Patrimonio al cierre del año anterior al corte (los resultados de ese año, ya en resultados acumulados). */
export async function patrimonioInicio(q: Q, hasta: string) {
  const v = await valoresLineasAl(q, finAnioAnterior(hasta), 'ifrs');
  return {
    capital: v.situacion.sf_capital ?? 0,
    resultadosAcumulados: (v.situacion.sf_resultados_acumulados ?? 0) + (v.situacion.sf_resultado_periodo ?? 0),
    otrasReservas: v.situacion.sf_otras_reservas ?? 0,
  };
}

/**
 * La línea está en la cuenta de anticipos de la determinación. Si la empresa la dejó en la misma cuenta que sus clientes o
 * proveedores, no hay cómo separarlos y van juntos.
 */
const EN_ANTICIPOS = (clave: 'anticipos_clientes' | 'anticipos_proveedores', junto: 'clientes' | 'proveedores') =>
  `(l.cuenta_id IN (SELECT cuenta_id FROM determinacion_cuentas WHERE clave = '${clave}') AND l.cuenta_id NOT IN (SELECT cuenta_id FROM determinacion_cuentas WHERE clave = '${junto}'))`;

export interface SaldosConRuts {
  porCobrar: Map<number, number>;
  porPagar: Map<number, number>;
  /** Lo que la otra empresa pagó por adelantado a esta (un pasivo) y lo que esta le adelantó a la otra (un activo). */
  anticiposRecibidos: Map<number, number>;
  anticiposEntregados: Map<number, number>;
}

/**
 * Saldos al corte con las otras empresas, por su RUT: por cobrar (líneas con auxiliar cliente: debe − haber) y por
 * pagar (auxiliar proveedor: haber − debe), libro IFRS y sin los cierres anuales. Los anticipos van aparte: están en otras
 * líneas de la situación financiera.
 */
export async function saldosConRuts(q: Q, ruts: number[], hasta: string): Promise<SaldosConRuts> {
  const porCobrar = new Map<number, number>(), porPagar = new Map<number, number>();
  const anticiposRecibidos = new Map<number, number>(), anticiposEntregados = new Map<number, number>();
  if (!ruts.length) return { porCobrar, porPagar, anticiposRecibidos, anticiposEntregados };
  const clientes = await q<{ rut: number; saldo: string; anticipos: string }>(
    `SELECT cl.rut, COALESCE(sum(l.debe - l.haber) FILTER (WHERE NOT ${EN_ANTICIPOS('anticipos_clientes', 'clientes')}), 0) AS saldo,
            COALESCE(sum(l.haber - l.debe) FILTER (WHERE ${EN_ANTICIPOS('anticipos_clientes', 'clientes')}), 0) AS anticipos
       FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id JOIN clientes cl ON cl.id = l.auxiliar_id
      WHERE l.auxiliar_tipo = 'cliente' AND l.libro IN ('ambos', 'ifrs') AND a.fecha <= $1::date AND ${SIN_CIERRES} AND cl.rut = ANY($2::int[])
      GROUP BY cl.rut`,
    [hasta, ruts],
  );
  for (const c of clientes) {
    porCobrar.set(Number(c.rut), Number(c.saldo));
    anticiposRecibidos.set(Number(c.rut), Number(c.anticipos));
  }
  const proveedores = await q<{ rut: number; saldo: string; anticipos: string }>(
    `SELECT p.rut, COALESCE(sum(l.haber - l.debe) FILTER (WHERE NOT ${EN_ANTICIPOS('anticipos_proveedores', 'proveedores')}), 0) AS saldo,
            COALESCE(sum(l.debe - l.haber) FILTER (WHERE ${EN_ANTICIPOS('anticipos_proveedores', 'proveedores')}), 0) AS anticipos
       FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id JOIN proveedores p ON p.id = l.auxiliar_id
      WHERE l.auxiliar_tipo = 'proveedor' AND l.libro IN ('ambos', 'ifrs') AND a.fecha <= $1::date AND ${SIN_CIERRES} AND p.rut = ANY($2::int[])
      GROUP BY p.rut`,
    [hasta, ruts],
  );
  for (const p of proveedores) {
    porPagar.set(Number(p.rut), Number(p.saldo));
    anticiposEntregados.set(Number(p.rut), Number(p.anticipos));
  }
  return { porCobrar, porPagar, anticiposRecibidos, anticiposEntregados };
}

/**
 * Ventas y compras netas (sin IVA) del 1-1 del año del corte hasta el corte con las otras empresas, por su RUT.
 * Ventas: los documentos vigentes y las ventas sin documento, como en el F29 (las notas de crédito restan). Compras:
 * los documentos de proveedores aceptados (contabilizados); las notas de crédito restan. `destinos`: cómo se reparten
 * esas compras por línea de resultados por función según dónde las registró la compradora (ver destinosPorCuenta).
 */
export async function transaccionesConRuts(
  q: Q,
  ruts: number[],
  hasta: string,
): Promise<{ ventas: Map<number, number>; compras: Map<number, number>; destinos: Map<number, Record<string, number>> }> {
  const ventas = new Map<number, number>(), compras = new Map<number, number>(), destinos = new Map<number, Record<string, number>>();
  if (!ruts.length) return { ventas, compras, destinos };
  const anio = hasta.slice(0, 4);
  const buscados = new Set(ruts);
  const mesFin = Number(hasta.slice(5, 7));
  for (let mes = 1; mes <= mesFin; mes++) {
    const periodo = `${anio}-${String(mes).padStart(2, '0')}`;
    const v = await ventasDelPeriodo(q, periodo);
    for (const d of [...v.documentos, ...v.sinDocumento]) {
      if (!d.rut || d.fecha > hasta) continue;
      const rut = Number(d.rut.split('-')[0]);
      if (!buscados.has(rut)) continue;
      const neto = (d.neto + d.exento) * (d.tipoDte === 61 ? -1 : 1);
      ventas.set(rut, (ventas.get(rut) ?? 0) + neto);
    }
  }
  const filas = await q<{ id: string; rut: number; tipo: string; neto: string }>(
    `SELECT c.id, p.rut, c.tipo, c.neto + c.exento AS neto
       FROM compras c JOIN proveedores p ON p.id = c.proveedor_id
      WHERE c.estado = 'aceptada' AND c.fecha_emision BETWEEN $1::date AND $2::date AND p.rut = ANY($3::int[])`,
    [`${anio}-01-01`, hasta, ruts],
  );
  if (!filas.length) return { ventas, compras, destinos };
  // Dónde registró cada compra: las líneas de su asiento del lado de la compra (debe; haber en las notas de crédito).
  const lineas = await q<{ origen_id: string; cuenta_id: string; debe: string; haber: string }>(
    `SELECT a.origen_id, l.cuenta_id, sum(l.debe) AS debe, sum(l.haber) AS haber
       FROM asientos a JOIN asiento_lineas l ON l.asiento_id = a.id
      WHERE a.origen = 'compra' AND a.vigente AND a.tipo <> 'reversa' AND a.origen_id = ANY($1::text[]) AND l.libro IN ('ambos', 'ifrs')
      GROUP BY a.origen_id, l.cuenta_id`,
    [filas.map((f) => f.id)],
  );
  const destinoCuenta = await destinosPorCuenta(q);
  for (const f of filas) {
    const rut = Number(f.rut);
    const nc = f.tipo === 'nota_credito';
    const neto = Number(f.neto) * (nc ? -1 : 1);
    compras.set(rut, (compras.get(rut) ?? 0) + neto);
    const pesos: Record<string, number> = {};
    for (const l of lineas.filter((x) => x.origen_id === f.id)) {
      const d = destinoCuenta.get(l.cuenta_id);
      if (d === null) continue; // impuestos por recuperar (IVA crédito): no son parte del neto
      const monto = Number(nc ? l.haber : l.debe);
      if (monto > 0) pesos[d ?? 'rf_costo_ventas'] = (pesos[d ?? 'rf_costo_ventas'] ?? 0) + monto;
    }
    const total = Object.values(pesos).reduce((t, x) => t + x, 0);
    const reparto = total > 0 ? pesos : { rf_costo_ventas: 1 };
    const suma = total > 0 ? total : 1;
    const acumulado = destinos.get(rut) ?? {};
    for (const [linea, peso] of Object.entries(reparto)) acumulado[linea] = (acumulado[linea] ?? 0) + (neto * peso) / suma;
    destinos.set(rut, acumulado);
  }
  return { ventas, compras, destinos };
}

/**
 * Línea de resultados por función donde va lo comprado según la cuenta: las de resultados, a su línea (mapeo propio o
 * por defecto); los impuestos por recuperar, a ninguna (null); lo demás (inventarios, activo fijo...), a costo de ventas.
 */
async function destinosPorCuenta(q: Q): Promise<Map<string, string | null>> {
  const cuentas = await q<{ id: string; codigo: string; nombre: string; tipo: TipoCuenta; linea_funcion: string | null; linea_situacion: string | null }>(
    `SELECT c.id, c.codigo, c.nombre, c.tipo, m.linea_funcion, m.linea_situacion FROM cuentas c LEFT JOIN mapeo_eeff m ON m.cuenta_id = c.id WHERE c.imputable`,
  );
  const mapa = new Map<string, string | null>();
  for (const c of cuentas) {
    const def = mapeoPorDefecto(c);
    if (esDeResultado(c.tipo)) {
      const linea = c.linea_funcion ?? def.funcion;
      const l = linea ? lineaEeff(linea) : undefined;
      mapa.set(c.id, l && l.estado === 'funcion' && !l.calculada ? l.codigo : 'rf_costo_ventas');
    } else {
      mapa.set(c.id, (c.linea_situacion ?? def.situacion) === 'sf_impuestos_corrientes_activo' ? null : 'rf_costo_ventas');
    }
  }
  return mapa;
}

/** Saldo deudor (debe − haber) de una cuenta al corte, libro IFRS y sin los cierres anuales. */
export async function saldoCuentaAl(q: Q, cuentaId: string, hasta: string): Promise<number> {
  const [f] = await q<{ saldo: string | null }>(
    `SELECT sum(l.debe - l.haber) AS saldo FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
      WHERE l.cuenta_id = $1 AND l.libro IN ('ambos', 'ifrs') AND a.fecha <= $2::date AND ${SIN_CIERRES}`,
    [cuentaId, hasta],
  );
  return Number(f?.saldo ?? 0);
}

/** Tipos de cambio de la matriz para un corte. null donde no hay valor. */
export async function tiposCambioCorte(q: Q, moneda: Exclude<MonedaGrupo, 'CLP'>, hasta: string) {
  const cierre = await vigenteEn(q, moneda, hasta);
  const [prom] = await q<{ promedio: string | null; n: number }>(
    `SELECT avg(valor) AS promedio, count(*)::int AS n FROM tipos_cambio WHERE moneda = $1 AND fecha BETWEEN $2::date AND $3::date`,
    [moneda, `${hasta.slice(0, 4)}-01-01`, hasta],
  );
  const cierreAnterior = await vigenteEn(q, moneda, finAnioAnterior(hasta));
  const [primero] = await q<{ fecha: Date | string; valor: string }>(`SELECT fecha, valor FROM tipos_cambio WHERE moneda = $1 ORDER BY fecha LIMIT 1`, [moneda]);
  return {
    cierre: cierre ? { valor: cierre.valor, advertencia: cierre.advertencia } : null,
    promedio: prom?.promedio ? Number(prom.promedio) : null,
    cierreAnterior: cierreAnterior?.valor ?? null,
    primero: primero ? { fecha: fechaIso(primero.fecha)!, valor: Number(primero.valor) } : null,
  };
}

/** Valor vigente de la moneda en una fecha (de la matriz), o null. */
export async function tipoCambioEn(q: Q, moneda: Exclude<MonedaGrupo, 'CLP'>, fecha: string): Promise<number | null> {
  return (await vigenteEn(q, moneda, fecha))?.valor ?? null;
}
