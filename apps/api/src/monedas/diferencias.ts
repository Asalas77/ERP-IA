import { aPesos, Moneda } from '@erpia/dominio';
import { finDeMes } from '../activos/depreciacion';
import { Q } from '../comun/db.service';
import { fechaIso } from '../comun/fechas';
import { saldosOrigen, saldosPesos, valoresCreditos, valoresDocumentos, valoresVentas } from './saldos';
import { MonedaExtranjera, mensajeFalta, nombreCorto, vigenteEn, Vigente } from './tipos-cambio';

/**
 * Ajuste mensual de las diferencias de cambio no realizadas (hito C7.1). Al último día del mes, con el tipo de cambio
 * vigente a esa fecha, cada partida en moneda extranjera o UF se lleva a saldo en origen × tipo de cambio:
 * - cada cuenta de tesorería en moneda extranjera (contra el saldo en pesos de su cuenta contable);
 * - cada documento de proveedor con saldo pendiente (contra su valor registrado);
 * - cada crédito en UF o dólares (contra el valor registrado de su capital).
 * El saldo en pesos ya incluye los ajustes anteriores: cada mes se registra solo la diferencia.
 */

export type TipoPartida = 'tesoreria' | 'proveedor' | 'credito' | 'cliente';

export interface Saldo {
  tipo: TipoPartida;
  referencia: string;
  nombre: string;
  moneda: MonedaExtranjera;
  saldoOrigen: number;
  /** Saldo registrado en pesos, positivo (el activo de tesorería o el pasivo del documento o crédito). */
  saldoPesos: number;
  /** Para el asiento: la cuenta contable (tesorería) o el proveedor (auxiliar). */
  cuentaId?: string;
  proveedorId?: string;
  /** Hito C7.2: el cliente (auxiliar) de una venta en moneda extranjera. */
  clienteId?: string;
}

export interface PartidaDiferencia extends Omit<Saldo, 'cuentaId' | 'proveedorId' | 'clienteId'> {
  tipoCambio: number;
  fechaTipoCambio: string;
  objetivoPesos: number;
  /** objetivoPesos − saldoPesos: cuánto sube (+) o baja (−) el activo o el pasivo. */
  ajuste: number;
  /** Efecto en resultados: positivo = ganancia, negativo = pérdida. */
  resultado: number;
  enlace: string | null;
}

export interface CalculoDiferencias {
  periodo: string;
  fecha: string;
  partidas: (PartidaDiferencia & { cuentaId?: string; proveedorId?: string; clienteId?: string })[];
  total: number;
  advertencias: string[];
}

const ENLACE: Record<TipoPartida, (id: string) => string> = {
  tesoreria: (id) => `/tesoreria/cuentas/${id}`,
  proveedor: (id) => `/compras/${id}`,
  credito: (id) => `/tesoreria/creditos/${id}`,
  cliente: (id) => `/exportaciones/${id}`,
};

/**
 * Función pura: arma las partidas desde los saldos y el tipo de cambio de cierre de cada moneda. Una moneda sin tipo
 * de cambio deja sus partidas fuera, con advertencia; un valor antiguo se usa igual, con advertencia. Los saldos en 0
 * (en origen y en pesos) no generan partida.
 */
export function armarPartidas(saldos: Saldo[], cierre: Map<MonedaExtranjera, Vigente | null>, fecha: string): Omit<CalculoDiferencias, 'periodo'> {
  const advertencias: string[] = [];
  const avisadas = new Set<string>();
  const partidas: CalculoDiferencias['partidas'] = [];
  for (const s of saldos) {
    if (Math.abs(s.saldoOrigen) < 0.00005 && s.saldoPesos === 0) continue;
    const v = cierre.get(s.moneda) ?? null;
    if (!v) {
      if (!avisadas.has(s.moneda)) advertencias.push(`${mensajeFalta(s.moneda, fecha)}. Sus partidas quedan fuera del ajuste.`);
      avisadas.add(s.moneda);
      continue;
    }
    if (v.advertencia && !avisadas.has(`antiguo:${s.moneda}`)) {
      advertencias.push(v.advertencia);
      avisadas.add(`antiguo:${s.moneda}`);
    }
    const objetivoPesos = aPesos(s.saldoOrigen, v.valor);
    const ajuste = objetivoPesos - s.saldoPesos;
    // Un activo (tesorería o venta por cobrar) que sube es ganancia; un pasivo (documento o crédito) que sube es pérdida.
    const resultado = s.tipo === 'tesoreria' || s.tipo === 'cliente' ? ajuste : -ajuste;
    partidas.push({ ...s, tipoCambio: v.valor, fechaTipoCambio: v.fecha, objetivoPesos, ajuste, resultado: resultado || 0, enlace: ENLACE[s.tipo](s.referencia) });
  }
  return { fecha, partidas, total: partidas.reduce((t, p) => t + p.resultado, 0), advertencias };
}

const etiquetaDocumento = (tipo: string) => (tipo === 'factura_extranjera' ? 'Factura extranjera' : tipo === 'sin_documento' ? 'Compra sin documento' : 'Documento');

/** Origen de los asientos del ajuste mensual (origen_id = AAAA-MM). */
export const ORIGEN_DIFERENCIA = 'diferencia_cambio';

/**
 * Calcula el ajuste del período con los libros tal como están, sin contar el propio ajuste del período: se excluyen sus
 * asientos y reversas, y los valores registrados de documentos y créditos cuentan solo los ajustes fechados antes del
 * cierre. Así el cálculo es el mismo antes y después de registrarlo.
 */
export async function calcularDiferencias(q: Q, periodo: string): Promise<CalculoDiferencias> {
  const fecha = finDeMes(periodo);
  const saldos: Saldo[] = [];

  // Tesorería en moneda extranjera: saldo de su cuenta contable.
  const cuentas = await q<{ id: string; nombre: string; moneda: MonedaExtranjera; cuenta_id: string }>(
    `SELECT id, nombre, moneda, cuenta_id FROM cuentas_tesoreria WHERE moneda <> 'CLP' ORDER BY nombre`,
  );
  if (cuentas.length) {
    const excluir = { origen: ORIGEN_DIFERENCIA, origenId: periodo };
    const ids = [...new Set(cuentas.map((c) => c.cuenta_id))];
    const pesos = await saldosPesos(q, { cuentaIds: ids, hasta: fecha, excluir });
    const origen = await saldosOrigen(q, { cuentaIds: ids, hasta: fecha, excluir });
    for (const c of cuentas) {
      const saldoOrigen = origen.filter((o) => o.cuentaId === c.cuenta_id && o.moneda === c.moneda).reduce((t, o) => t + o.saldoOrigen, 0);
      saldos.push({
        tipo: 'tesoreria', referencia: c.id, nombre: c.nombre, moneda: c.moneda, saldoOrigen: Math.round(saldoOrigen * 10_000) / 10_000,
        saldoPesos: pesos.get(c.cuenta_id) ?? 0, cuentaId: c.cuenta_id,
      });
    }
  }

  // Documentos de proveedores en moneda extranjera emitidos hasta el cierre.
  const docs = await q<{ id: string; tipo: string; folio: string | null; razon_social: string; proveedor_id: string }>(
    `SELECT c.id, c.tipo, c.folio, p.razon_social, c.proveedor_id FROM compras c JOIN proveedores p ON p.id = c.proveedor_id
      WHERE c.moneda <> 'CLP' AND c.estado = 'aceptada' AND c.fecha_emision <= $1::date
      ORDER BY c.fecha_emision, c.folio`,
    [fecha],
  );
  const valores = await valoresDocumentos(q, docs.map((d) => d.id), fecha);
  for (const d of docs) {
    const v = valores.get(d.id);
    if (!v) continue;
    saldos.push({
      tipo: 'proveedor', referencia: d.id, nombre: `${etiquetaDocumento(d.tipo)}${d.folio ? ` N° ${d.folio}` : ''} de ${d.razon_social}`, moneda: v.moneda as MonedaExtranjera,
      saldoOrigen: v.saldoOrigen, saldoPesos: v.saldoPesos, proveedorId: d.proveedor_id,
    });
  }

  // Créditos en UF o dólares desembolsados hasta el cierre.
  const creditos = await q<{ id: string; banco: string; numero: string | null }>(
    `SELECT id, banco, numero FROM creditos_bancarios WHERE moneda <> 'CLP' AND estado <> 'anulado' AND fecha_inicio <= $1::date ORDER BY fecha_inicio`,
    [fecha],
  );
  const vCreditos = await valoresCreditos(q, creditos.map((c) => c.id), fecha);
  for (const c of creditos) {
    const v = vCreditos.get(c.id);
    if (!v) continue;
    saldos.push({
      tipo: 'credito', referencia: c.id, nombre: `Crédito ${c.numero ? `N° ${c.numero} ` : ''}de ${c.banco}`, moneda: v.moneda as MonedaExtranjera,
      saldoOrigen: v.saldoOrigen, saldoPesos: v.saldoPesos,
    });
  }

  // Hito C7.2: ventas en moneda extranjera (facturas de exportación) por cobrar, emitidas hasta el cierre.
  const ventas = await q<{ id: string; numero: string; razon_social: string; cliente_id: string }>(
    `SELECT v.id, v.numero, c.razon_social, v.cliente_id FROM ventas v JOIN clientes c ON c.id = v.cliente_id
      WHERE v.moneda <> 'CLP' AND v.estado = 'pagada' AND v.condicion = 'credito' AND v.estado_cobro IN ('pendiente', 'pagada')
        AND (v.creada_en AT TIME ZONE 'America/Santiago')::date <= $1::date
      ORDER BY v.creada_en, v.numero`,
    [fecha],
  );
  const vVentas = await valoresVentas(q, ventas.map((v) => v.id), fecha);
  for (const v of ventas) {
    const x = vVentas.get(v.id);
    if (!x) continue;
    saldos.push({
      tipo: 'cliente', referencia: v.id, nombre: `Factura de exportación N° ${v.numero} de ${v.razon_social}`, moneda: x.moneda as MonedaExtranjera,
      saldoOrigen: x.saldoOrigen, saldoPesos: x.saldoPesos, clienteId: v.cliente_id,
    });
  }

  const monedas = [...new Set(saldos.map((s) => s.moneda))];
  const cierre = new Map<MonedaExtranjera, Vigente | null>();
  for (const m of monedas) cierre.set(m, await vigenteEn(q, m, fecha));
  return { periodo, ...armarPartidas(saldos, cierre, fecha) };
}

export interface AsientoDiferencia {
  id: string;
  numero: number;
  anio: number;
  fecha: string;
}

/** El asiento vigente del ajuste de un período, si existe. */
export async function asientoDelPeriodo(q: Q, periodo: string): Promise<AsientoDiferencia | null> {
  const [a] = await q<{ id: string; numero: number; anio: number; fecha: Date | string }>(
    `SELECT id, numero, anio, fecha FROM asientos WHERE origen = $1 AND origen_id = $2 AND vigente AND tipo <> 'reversa'`,
    [ORIGEN_DIFERENCIA, periodo],
  );
  return a ? { id: a.id, numero: Number(a.numero), anio: Number(a.anio), fecha: fechaIso(a.fecha)! } : null;
}

export type EstadoDiferencias = 'pendiente' | 'registrado' | 'sin_cambios';

/**
 * Estado del período: registrado si tiene su asiento vigente y lo calculado coincide con lo registrado; pendiente si hay
 * ajustes sin registrar (o cambiaron desde el registro); sin_cambios si no hay nada que ajustar.
 */
export async function estadoDiferencias(q: Q, periodo: string): Promise<CalculoDiferencias & { estado: EstadoDiferencias; asiento: AsientoDiferencia | null }> {
  const c = await calcularDiferencias(q, periodo);
  const asiento = await asientoDelPeriodo(q, periodo);
  const conAjuste = c.partidas.filter((p) => p.ajuste !== 0);
  let estado: EstadoDiferencias;
  if (asiento) {
    const [fila] = await q<{ partidas: { tipo: string; referencia: string; ajuste: number }[] }>(`SELECT partidas FROM diferencias_cambio WHERE periodo = $1`, [periodo]);
    const registradas = new Map((fila?.partidas ?? []).filter((p) => Number(p.ajuste) !== 0).map((p) => [`${p.tipo}:${p.referencia}`, Number(p.ajuste)]));
    const igual = conAjuste.length === registradas.size && conAjuste.every((p) => registradas.get(`${p.tipo}:${p.referencia}`) === p.ajuste);
    estado = igual ? 'registrado' : 'pendiente';
    if (!igual) c.advertencias.push('Los saldos cambiaron desde que se registró el ajuste: regístralo de nuevo');
  } else {
    estado = conAjuste.length ? 'pendiente' : 'sin_cambios';
  }
  return { ...c, estado, asiento };
}

/** ¿La empresa tiene algo en moneda extranjera que ajustar a esa fecha? */
export async function usaMonedaExtranjera(q: Q, fecha: string): Promise<boolean> {
  const [r] = await q<{ usa: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM cuentas_tesoreria WHERE moneda <> 'CLP')
         OR EXISTS (SELECT 1 FROM compras WHERE moneda <> 'CLP' AND estado = 'aceptada' AND fecha_emision <= $1::date)
         OR EXISTS (SELECT 1 FROM creditos_bancarios WHERE moneda <> 'CLP' AND estado <> 'anulado' AND fecha_inicio <= $1::date)
         OR EXISTS (SELECT 1 FROM ventas WHERE moneda <> 'CLP' AND estado = 'pagada' AND (creada_en AT TIME ZONE 'America/Santiago')::date <= $1::date) AS usa`,
    [fecha],
  );
  return Boolean(r?.usa);
}

export const nombreMoneda = (m: Moneda) => nombreCorto(m);
