import { finDeMes } from '../activos/depreciacion';
import type { AjusteCalculado, ContextoAjuste } from '../ajustes/calculo';
import { periodoMas } from '../ajustes/arrendamientos';
import {
  AVISO_SUPUESTOS_DEFECTO, calcularIndemnizacion, repartirIndemnizacion, SupuestosIndemnizacion, supuestosVigentes, TrabajadorIndemnizacion,
} from '../ajustes/indemnizacion';
import { Q } from '../comun/db.service';
import { politicaVigente } from '../contabilidad/estados.service';
import { fechaTexto, vigenteEn } from '../monedas/tipos-cambio';

/**
 * Datos de la indemnización por años de servicio (hito C9.3): supuestos, trabajadores, UF y el ajuste mensual
 * 'indemnizacion' (lo llama ajustes/calculo.ts).
 */

export interface FilaTrabajador extends TrabajadorIndemnizacion {
  rut: string | null;
  creadoEn: string;
}

export async function historialSupuestos(q: Q): Promise<(SupuestosIndemnizacion & { id: string })[]> {
  const filas = await q<Record<string, any>>(
    `SELECT id, vigente_desde::text AS desde, tasa_descuento, rotacion, crecimiento_salarial, edad_retiro FROM indemnizacion_supuestos ORDER BY vigente_desde DESC, creado_en DESC`,
  );
  // Si dos filas tienen la misma fecha, vale la última creada (la primera de la lista).
  const vistas = new Set<string>();
  const salida: (SupuestosIndemnizacion & { id: string })[] = [];
  for (const f of filas) {
    if (vistas.has(f.desde)) continue;
    vistas.add(f.desde);
    salida.push({
      id: f.id, vigenteDesde: f.desde, tasaDescuento: Number(f.tasa_descuento), rotacion: Number(f.rotacion), crecimientoSalarial: Number(f.crecimiento_salarial),
      edadRetiro: Number(f.edad_retiro), porDefecto: false,
    });
  }
  return salida;
}

export async function leerTrabajadores(q: Q, id?: string): Promise<FilaTrabajador[]> {
  const filas = await q<Record<string, any>>(
    `SELECT t.*, t.fecha_ingreso::text AS ingreso, t.fecha_nacimiento::text AS nacimiento, t.fecha_retiro::text AS retiro
       FROM indemnizacion_trabajadores t WHERE ($1::uuid IS NULL OR t.id = $1::uuid) ORDER BY t.nombre, t.creado_en`,
    [id ?? null],
  );
  return filas.map((f) => ({
    id: f.id, nombre: f.nombre, rut: f.rut ?? null, fechaIngreso: f.ingreso, fechaNacimiento: f.nacimiento ?? null, remuneracion: Number(f.remuneracion), tipo: f.tipo,
    probabilidad: Number(f.probabilidad), topeAnios: f.tope_anios === null ? null : Number(f.tope_anios), topeUf: f.tope_uf === null ? null : Number(f.tope_uf),
    fechaRetiro: f.retiro ?? null, creadoEn: new Date(f.creado_en).toISOString(),
  }));
}

/** UF para el tope a una fecha: la del día o la última anterior (con advertencia); sin ninguna, null (sin tope en UF). */
export async function ufParaTope(q: Q, fecha: string): Promise<{ uf: number | null; advertencia: string | null }> {
  const v = await vigenteEn(q, 'CLF', fecha);
  if (!v) return { uf: null, advertencia: `No hay valores de la UF al ${fechaTexto(fecha)}: la remuneración se calcula sin el tope en UF` };
  return { uf: v.valor, advertencia: v.fecha !== fecha ? `No hay UF al ${fechaTexto(fecha)}: se usó la del ${fechaTexto(v.fecha)} para el tope` : null };
}

/** Ids de los trabajadores que entraron en un ajuste registrado (asiento vigente). */
export async function trabajadoresEnAjustes(q: Q): Promise<Set<string>> {
  const filas = await q<{ id: string }>(
    `SELECT DISTINCT unnest(x.trabajadores)::text AS id FROM indemnizacion_ajustes x JOIN asientos a ON a.id = x.asiento_id WHERE a.vigente`,
  );
  return new Set(filas.map((f) => f.id));
}

export const AVISO_PYMES_ACTUARIAL =
  'NIIF para las pymes: las ganancias y pérdidas actuariales se reconocen en resultados (la sección 28 permite también otros resultados integrales)';

/**
 * Ajuste del mes (libro IFRS): la obligación al fin del mes menos el saldo IFRS de la provisión. La parte por cambio de
 * supuestos en el mes es actuarial: a otros resultados integrales con NIIF completas, a resultado con NIIF para las
 * pymes. Un trabajador retirado sale del cálculo y su provisión se libera contra el gasto.
 */
export async function ajusteIndemnizacion(c: ContextoAjuste, titulo: string): Promise<AjusteCalculado> {
  const trabajadores = (await leerTrabajadores(c.q)).filter((t) => t.fechaIngreso <= c.fecha);
  const vacio: AjusteCalculado = {
    tipo: 'indemnizacion', titulo, objetivo: 0, saldoActual: 0, ajuste: 0, conCambios: false,
    detalle: { tipo: 'indemnizacion', obligacion: 0, saldoAnterior: 0, gasto: 0, actuarial: 0, actuarialEn: 'resultado', trabajadores: [] }, advertencias: [], lineas: [],
  };
  // Sin trabajadores ni provisión registrada, no hay nada que calcular (ni cuentas que consultar).
  const [hay] = await c.q(`SELECT 1 FROM indemnizacion_ajustes LIMIT 1`);
  if (!trabajadores.length && !hay) return vacio;
  const historial = await historialSupuestos(c.q);
  const nuevos = supuestosVigentes(historial, c.fecha);
  const anteriores = supuestosVigentes(historial, finDeMes(periodoMas(c.fecha.slice(0, 7), -1)));
  const { uf, advertencia: avisoUf } = await ufParaTope(c.q, c.fecha);
  const r = calcularIndemnizacion(trabajadores, nuevos, c.fecha, uf);
  const cambioSupuestos = nuevos.vigenteDesde !== anteriores.vigenteDesde;
  const conAnteriores = cambioSupuestos ? calcularIndemnizacion(trabajadores, anteriores, c.fecha, uf).total : r.total;
  const saldoAnterior = await c.saldoIfrs('provision_indemnizacion', true);
  const reparto = repartirIndemnizacion({ obligacion: r.total, obligacionSupuestosAnteriores: conAnteriores, saldoAnterior, cambioSupuestos });
  const norma = (await politicaVigente(c.q, c.tenantId, c.fecha)).norma;
  const actuarialEn: 'ori' | 'resultado' = norma === 'niif_completas' ? 'ori' : 'resultado';
  const advertencias: string[] = [];
  if (nuevos.porDefecto) advertencias.push(AVISO_SUPUESTOS_DEFECTO);
  if (avisoUf && trabajadores.some((t) => t.topeUf !== null)) advertencias.push(avisoUf);
  if (reparto.actuarial && actuarialEn === 'resultado') advertencias.push(AVISO_PYMES_ACTUARIAL);
  if (reparto.actuarial && actuarialEn === 'ori') {
    advertencias.push('El impuesto diferido de las ganancias y pérdidas actuariales debería ir a otros resultados integrales: el ajuste de impuestos diferidos lo lleva a resultado');
  }
  advertencias.push('Indemnización por años de servicio: cálculo actuarial simplificado, por validar con el contador');
  return {
    tipo: 'indemnizacion', titulo, objetivo: r.total, saldoActual: saldoAnterior, ajuste: reparto.ajuste, conCambios: reparto.ajuste !== 0,
    detalle: {
      tipo: 'indemnizacion', obligacion: r.total, saldoAnterior, gasto: reparto.gasto, actuarial: reparto.actuarial, actuarialEn,
      trabajadores: r.calculos.map((x) => ({ id: x.trabajador.id, nombre: x.trabajador.nombre, obligacion: x.calculo?.obligacion ?? 0, retirado: x.calculo === null })),
    },
    advertencias,
    lineas: [
      { cuenta: 'gasto_indemnizacion', monto: reparto.gasto + (actuarialEn === 'resultado' ? reparto.actuarial : 0), libro: 'ifrs' },
      { cuenta: 'reserva_actuarial', monto: actuarialEn === 'ori' ? reparto.actuarial : 0, libro: 'ifrs' },
      { cuenta: 'provision_indemnizacion', monto: -reparto.ajuste, libro: 'ifrs' },
    ],
  };
}
