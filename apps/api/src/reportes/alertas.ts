import { pesos } from '../comun/pesos';
/**
 * Reglas de las alertas del panel del dueño (hito C5.3), como funciones puras: el servicio junta los datos y estas
 * funciones deciden qué se avisa, con qué gravedad y con qué texto. Son reglas simples; la detección de anomalías con
 * IA de la sección 12 del diseño queda para después.
 */

export type Gravedad = 'alta' | 'media' | 'baja';

export interface Alerta {
  clave: string;
  gravedad: Gravedad;
  texto: string;
  enlace: string | null;
}

const ORDEN: Record<Gravedad, number> = { alta: 0, media: 1, baja: 2 };
export const compararGravedad = (a: Gravedad, b: Gravedad) => ORDEN[a] - ORDEN[b];

/** Ordena por gravedad (alta primero), conservando el orden de las reglas dentro de cada gravedad. */
export const ordenarAlertas = <T extends { gravedad: Gravedad }>(xs: T[]): T[] =>
  xs.map((x, i) => ({ x, i })).sort((a, b) => compararGravedad(a.x.gravedad, b.x.gravedad) || a.i - b.i).map(({ x }) => x);

const plural = (n: number, singular: string, varios: string) => `${n} ${n === 1 ? singular : varios}`;
const mesTexto = (periodo: string) => `${periodo.slice(5, 7)}-${periodo.slice(0, 4)}`;

/** Documentos tributarios rechazados por el SII (últimos 30 días) o que siguen sin emitir (las alertas de /documentos/alertas). */
export function alertasDocumentos(d: { rechazados: number; porEmitir: number }): Alerta[] {
  const r: Alerta[] = [];
  if (d.rechazados > 0) {
    r.push({ clave: 'documentos_rechazados', gravedad: 'alta', texto: `El SII rechazó ${plural(d.rechazados, 'documento', 'documentos')} en los últimos 30 días`, enlace: '/documentos' });
  }
  if (d.porEmitir > 0) {
    r.push({ clave: 'documentos_por_emitir', gravedad: 'media', texto: `${plural(d.porEmitir, 'documento tributario sigue', 'documentos tributarios siguen')} sin emitir`, enlace: '/documentos' });
  }
  return r;
}

/** Compras por revisar cuyo plazo de 8 días para reclamar ante el SII vence en `dias` días o menos. */
export function alertaPlazoReclamo(plazoPronto: number, dias: number): Alerta[] {
  if (plazoPronto <= 0) return [];
  return [{
    clave: 'compras_plazo_reclamo', gravedad: 'alta',
    texto: `${plural(plazoPronto, 'documento de proveedor vence', 'documentos de proveedores vencen')} su plazo de reclamo ${dias === 0 ? 'hoy' : dias === 1 ? 'hoy o mañana' : `en ${dias} días o menos`}: revísalos`,
    enlace: '/compras?estado=por_revisar',
  }];
}

/**
 * F29 del mes anterior: sin presentar pasado el día `diaAviso` del mes (alta), o presentado con monto a pagar y sin pagar (media).
 * `estado` null: no hay declaración calculada.
 */
export function alertaF29(d: { periodo: string; diaDelMes: number; estado: 'borrador' | 'presentada' | 'pagada' | null; totalAPagar: number; diaAviso: number }): Alerta[] {
  const enlace = `/impuestos/f29/${d.periodo}`;
  if ((d.estado === null || d.estado === 'borrador') && d.diaDelMes > d.diaAviso) {
    return [{ clave: 'f29_sin_presentar', gravedad: 'alta', texto: `El F29 de ${mesTexto(d.periodo)} no está presentado`, enlace }];
  }
  if (d.estado === 'presentada' && d.totalAPagar > 0) {
    return [{ clave: 'f29_sin_pagar', gravedad: 'media', texto: `El F29 de ${mesTexto(d.periodo)} está presentado pero sin pagar (${pesos(d.totalAPagar)})`, enlace }];
  }
  return [];
}

/** Facturas de clientes vencidas hace más de `dias` días, con su monto y cantidad. */
export function alertaFacturasVencidas(partidas: { saldo: number; diasVencida: number }[], dias: number): Alerta[] {
  const vencidas = partidas.filter((p) => p.diasVencida > dias && p.saldo > 0);
  if (!vencidas.length) return [];
  const monto = vencidas.reduce((t, p) => t + p.saldo, 0);
  return [{
    clave: 'facturas_vencidas', gravedad: 'media',
    texto: `${plural(vencidas.length, 'factura de cliente vencida', 'facturas de clientes vencidas')} hace más de ${dias} días, por ${pesos(monto)}`,
    enlace: '/cobranza',
  }];
}

/** Productos vendidos con margen negativo en el mes. */
export function alertaMargenNegativo(productos: { nombre: string; margen: number }[]): Alerta[] {
  const negativos = productos.filter((p) => p.margen < 0);
  if (!negativos.length) return [];
  const nombres = negativos.slice(0, 3).map((p) => p.nombre).join(', ');
  return [{
    clave: 'margen_negativo', gravedad: 'media',
    texto: `${plural(negativos.length, 'producto se vendió', 'productos se vendieron')} bajo su costo este mes: ${nombres}${negativos.length > 3 ? ' y otros' : ''}`,
    enlace: '/reportes/margen',
  }];
}

/** Mercadería devuelta a proveedores hace más de `dias` días que sigue sin nota de crédito. `pendiente`: su costo. */
export function alertaDevolucionesSinNota(d: { cantidad: number; pendiente: number }, dias: number): Alerta[] {
  if (d.cantidad <= 0) return [];
  return [{
    clave: 'devoluciones_sin_nota', gravedad: 'media',
    texto: `${plural(d.cantidad, 'devolución a proveedor lleva', 'devoluciones a proveedores llevan')} más de ${dias} ${dias === 1 ? 'día' : 'días'} sin nota de crédito, por ${pesos(d.pendiente)}`,
    enlace: '/devoluciones-proveedor?estado=emitida',
  }];
}

/** Productos con stock bajo el mínimo (las alertas de stock que ya existen). */
export function alertaStockBajo(cantidad: number): Alerta[] {
  if (cantidad <= 0) return [];
  return [{ clave: 'stock_bajo', gravedad: 'baja', texto: `${plural(cantidad, 'producto está', 'productos están')} bajo el stock mínimo`, enlace: '/productos' }];
}

/**
 * Hito C8.1: cuentas del presupuesto vigente (que no son de ingreso) con el real del mes sobre su presupuesto del mes,
 * con la tolerancia. `cantidad` null: no hay presupuesto vigente, y entonces no hay alerta.
 */
export function alertaPresupuesto(cantidad: number | null): Alerta[] {
  if (cantidad === null || cantidad <= 0) return [];
  return [{
    clave: 'presupuesto_excedido', gravedad: 'media',
    texto: cantidad === 1 ? '1 cuenta está sobre el presupuesto del mes' : `${cantidad} cuentas sobre el presupuesto del mes`,
    enlace: '/presupuestos/control',
  }];
}

/** Saldo de caja proyectado negativo en los próximos 30 días. */
export function alertaCajaNegativa(minimo: { fecha: string; saldo: number } | null): Alerta[] {
  if (!minimo || minimo.saldo >= 0) return [];
  return [{
    clave: 'caja_negativa', gravedad: 'alta',
    texto: `La caja proyectada queda en ${pesos(minimo.saldo)} el ${minimo.fecha.slice(8, 10)}-${minimo.fecha.slice(5, 7)}: revisa pagos y cobros de las próximas semanas`,
    enlace: '/tesoreria/flujo',
  }];
}

/** Caída de las ventas del mes de más de `maximo` % contra el mismo período del mes anterior. */
export function alertaCaidaVentas(mes: number, mesAnterior: number, maximo: number): Alerta[] {
  if (mesAnterior <= 0) return [];
  const variacion = (mes - mesAnterior) / mesAnterior;
  if (-variacion * 100 <= maximo + 1e-9) return [];
  return [{
    clave: 'caida_ventas', gravedad: 'media',
    texto: `Las ventas del mes van ${Math.round(-variacion * 100)} % bajo el mismo período del mes anterior (${pesos(mes)} contra ${pesos(mesAnterior)})`,
    enlace: '/reportes/margen',
  }];
}

export interface GastoProveedor {
  proveedorId: string;
  nombre: string;
  /** Gasto neto del mes en curso. */
  mes: number;
  /** Gasto neto de cada uno de los 6 meses anteriores (0 si no hubo). */
  anteriores: number[];
}

/**
 * Gasto de un proveedor en el mes que supera `veces` veces el promedio de sus 6 meses anteriores. Es una señal para revisar,
 * no un error: no avisa por un gasto menor que `minimo`, aunque sea muchas veces lo habitual, y exige que el proveedor tenga compras en alguno de esos meses (sin historia no hay promedio con qué comparar).
 */
export function alertasGastoInusual(gastos: GastoProveedor[], veces: number, minimo: number): Alerta[] {
  return gastos
    .map((g) => ({ g, promedio: g.anteriores.reduce((t, x) => t + x, 0) / 6 }))
    .filter(({ g, promedio }) => promedio > 0 && g.mes >= minimo && g.mes > veces * promedio)
    .sort((a, b) => b.g.mes / b.promedio - a.g.mes / a.promedio)
    .map(({ g, promedio }) => ({
      clave: 'gasto_inusual', gravedad: 'baja' as const,
      texto: `Señal para revisar: las compras a ${g.nombre} este mes (${pesos(g.mes)}) superan ${Math.floor(g.mes / promedio)} veces su promedio de los 6 meses anteriores (${pesos(promedio)})`,
      enlace: `/compras?proveedorId=${g.proveedorId}`,
    }));
}
