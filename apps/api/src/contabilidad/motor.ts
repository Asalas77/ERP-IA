import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Moneda } from '@erpia/dominio';
import { Q } from '../comun/db.service';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { siguiente } from '../caja/lineas';
import { CLAVES_DETERMINACION, ClaveDeterminacion, TipoAuxiliar } from './plan';

export const LIBROS = ['ambos', 'ifrs', 'tributario'] as const;
export type Libro = (typeof LIBROS)[number];
export const TIPOS_ASIENTO = ['apertura', 'automatico', 'manual', 'recurrente', 'reversa', 'ajuste', 'cierre'] as const;
export type TipoAsiento = (typeof TIPOS_ASIENTO)[number];

export interface LineaNueva {
  cuentaId: string;
  debe: number;
  haber: number;
  libro?: Libro;
  centroCostoId?: string | null;
  dimensiones?: Record<string, string>;
  auxiliarTipo?: TipoAuxiliar | null;
  auxiliarId?: string | null;
  glosa?: string | null;
  /** Línea en moneda de origen (hito C7.1): los tres datos o ninguno. El monto de origen va positivo. */
  moneda?: Moneda | null;
  montoOrigen?: number | null;
  tipoCambio?: number | null;
}

export interface AsientoNuevo {
  fecha: string;
  tipo: TipoAsiento;
  origen?: string | null;
  origenId?: string | null;
  glosa: string;
  lineas: LineaNueva[];
  creadoPor: string | null;
  reversaDe?: string | null;
}

export const pesos = (n: number) => `$${Math.round(n).toLocaleString('es-CL')}`;
const periodoTexto = (fecha: string) => `${fecha.slice(5, 7)}-${fecha.slice(0, 4)}`;

/**
 * Lanza 409 si el mes de la fecha está cerrado. El cierre anual y su reapertura registran asientos en diciembre ya
 * cerrado: lo permiten fijando erpia.cierre_anual solo dentro de su transacción (igual que el trigger de la base).
 *
 * Toma la fila del período con FOR SHARE hasta el fin de la transacción: si el mes se está cerrando (FOR UPDATE en
 * cerrarPeriodo), espera el cierre y después lo ve cerrado; y el cierre espera a que terminen los asientos en curso.
 * La fila se crea antes (abierta) si no existe, para que siempre haya algo que bloquear.
 */
export async function exigirPeriodoAbierto(q: Q, fecha: string): Promise<void> {
  const [anio, mes] = [Number(fecha.slice(0, 4)), Number(fecha.slice(5, 7))];
  await q(
    `INSERT INTO periodos (tenant_id, anio, mes) VALUES (NULLIF(current_setting('app.tenant_id', true), '')::uuid, $1, $2) ON CONFLICT DO NOTHING`,
    [anio, mes],
  );
  const [p] = await q<{ estado: string; cierre_anual: boolean }>(
    `SELECT estado, COALESCE(current_setting('erpia.cierre_anual', true), '') = 'on' AS cierre_anual FROM periodos WHERE anio = $1 AND mes = $2 FOR SHARE`,
    [anio, mes],
  );
  if (p?.estado === 'cerrado' && !p.cierre_anual) {
    throw new ConflictException(`El período ${periodoTexto(fecha)} está cerrado: no admite asientos con esa fecha. Reábrelo o usa una fecha de un período abierto.`);
  }
}

export async function periodoCerrado(q: Q, fecha: string): Promise<boolean> {
  const [p] = await q<{ estado: string }>(`SELECT estado FROM periodos WHERE anio = $1 AND mes = $2`, [Number(fecha.slice(0, 4)), Number(fecha.slice(5, 7))]);
  return p?.estado === 'cerrado';
}

/**
 * Registra un asiento después de validarlo: cuentas imputables y activas, montos enteros (debe o haber en cada línea),
 * auxiliar y centro de costo cuando la cuenta los exige, que cuadre en el libro IFRS y en el tributario, y que su
 * período esté abierto. La base de datos vuelve a verificar el cuadre, el período y la inmutabilidad.
 *
 * En los asientos automáticos (`automatico: true`) un centro de costo exigido y faltante se completa con el de la
 * casa matriz, y la falta de auxiliar no los detiene: el hecho ya ocurrió y debe quedar en el libro.
 */
export async function registrarAsiento(q: Q, tenantId: string, a: AsientoNuevo, opciones: { automatico?: boolean } = {}): Promise<string> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.fecha) || Number.isNaN(Date.parse(`${a.fecha}T00:00:00Z`))) throw new BadRequestException('La fecha del asiento no es válida');
  const lineas = await validarLineas(q, a.lineas, opciones);
  await exigirPeriodoAbierto(q, a.fecha);

  const anio = Number(a.fecha.slice(0, 4));
  const numero = await siguiente(q, tenantId, `asiento:${anio}`);
  const [asiento] = await q<{ id: string }>(
    `INSERT INTO asientos (tenant_id, anio, numero, fecha, tipo, origen, origen_id, glosa, total, reversa_de, creado_por)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [tenantId, anio, numero, a.fecha, a.tipo, a.origen ?? null, a.origenId ?? null, a.glosa.slice(0, 300), totalDe(lineas), a.reversaDe ?? null, a.creadoPor],
  ).catch((e) => {
    if (/asientos_origen_idx/.test(String(e?.message))) throw new ConflictException('Ese hecho ya está contabilizado');
    throw e;
  });
  await insertarLineas(q, tenantId, asiento.id, lineas);
  await q(`INSERT INTO periodos (tenant_id, anio, mes) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [tenantId, anio, Number(a.fecha.slice(5, 7))]);
  return asiento.id;
}

/** Suma del debe: la mayor entre el libro IFRS y el tributario. */
export function totalDe(lineas: LineaNueva[]): number {
  return Math.max(
    ...(['ifrs', 'tributario'] as const).map((libro) => lineas.filter((l) => (l.libro ?? 'ambos') === 'ambos' || l.libro === libro).reduce((t, l) => t + l.debe, 0)),
  );
}

async function insertarLineas(q: Q, tenantId: string, asientoId: string, lineas: LineaNueva[]) {
  await q(
    `INSERT INTO asiento_lineas (tenant_id, asiento_id, linea, cuenta_id, debe, haber, libro, centro_costo_id, dimensiones, auxiliar_tipo, auxiliar_id, glosa,
                                 moneda, monto_origen, tipo_cambio)
     SELECT $1, $2, x.linea, x.cuenta_id, x.debe, x.haber, x.libro, x.centro_costo_id, COALESCE(x.dimensiones, '{}'), x.auxiliar_tipo, x.auxiliar_id, x.glosa,
            x.moneda, x.monto_origen, x.tipo_cambio
       FROM jsonb_to_recordset($3::jsonb)
         AS x(linea int, cuenta_id uuid, debe bigint, haber bigint, libro text, centro_costo_id uuid, dimensiones jsonb, auxiliar_tipo text, auxiliar_id uuid, glosa text,
              moneda text, monto_origen numeric, tipo_cambio numeric)`,
    [
      tenantId,
      asientoId,
      JSON.stringify(
        lineas.map((l, i) => ({
          linea: i + 1, cuenta_id: l.cuentaId, debe: l.debe, haber: l.haber, libro: l.libro ?? 'ambos', centro_costo_id: l.centroCostoId ?? null,
          dimensiones: l.dimensiones ?? {}, auxiliar_tipo: l.auxiliarTipo ?? null, auxiliar_id: l.auxiliarId ?? null, glosa: l.glosa ? l.glosa.slice(0, 300) : null,
          ...(l.moneda && l.moneda !== 'CLP' && l.montoOrigen != null && l.tipoCambio
            ? { moneda: l.moneda, monto_origen: l.montoOrigen, tipo_cambio: l.tipoCambio }
            : { moneda: null, monto_origen: null, tipo_cambio: null }),
        })),
      ),
    ],
  );
}

/**
 * Valida las líneas de un asiento (ver registrarAsiento) y devuelve las que tienen monto. Lo usan también los
 * asientos recurrentes al crearse.
 */
export async function validarLineas(q: Q, entrada: LineaNueva[], opciones: { automatico?: boolean } = {}): Promise<LineaNueva[]> {
  const lineas = entrada.filter((l) => l.debe !== 0 || l.haber !== 0);
  if (!lineas.length) throw new BadRequestException('El asiento no tiene líneas con montos');
  lineas.forEach((l, i) => {
    const n = i + 1;
    if (!Number.isSafeInteger(l.debe) || !Number.isSafeInteger(l.haber)) throw new BadRequestException(`Línea ${n}: los montos son pesos enteros`);
    if (l.debe < 0 || l.haber < 0) throw new BadRequestException(`Línea ${n}: los montos no pueden ser negativos`);
    if (l.debe > 0 && l.haber > 0) throw new BadRequestException(`Línea ${n}: indica el monto en el debe o en el haber, no en ambos`);
  });

  const ids = [...new Set(lineas.map((l) => l.cuentaId))];
  const cuentas = new Map(
    (
      await q<{ id: string; codigo: string; nombre: string; imputable: boolean; activa: boolean; exige_auxiliar: TipoAuxiliar | null; exige_centro_costo: boolean }>(
        `SELECT id, codigo, nombre, imputable, activa, exige_auxiliar, exige_centro_costo FROM cuentas WHERE id = ANY($1::uuid[])`,
        [ids],
      )
    ).map((c) => [c.id, c]),
  );
  let centroPorDefecto: string | null | undefined;
  for (const [i, l] of lineas.entries()) {
    const n = i + 1;
    const c = cuentas.get(l.cuentaId);
    if (!c) throw new BadRequestException(`Línea ${n}: la cuenta no existe`);
    if (!c.imputable) throw new BadRequestException(`Línea ${n}: la cuenta ${c.codigo} ${c.nombre} agrupa otras cuentas y no recibe movimientos`);
    if (!c.activa) throw new BadRequestException(`Línea ${n}: la cuenta ${c.codigo} ${c.nombre} está inactiva`);
    const conTipo = Boolean(l.auxiliarTipo);
    const conAuxiliar = Boolean(l.auxiliarId);
    if (conTipo !== conAuxiliar) throw new BadRequestException(`Línea ${n}: indica el tipo y el auxiliar, o ninguno`);
    if (c.exige_auxiliar && !opciones.automatico && (l.auxiliarTipo !== c.exige_auxiliar || !l.auxiliarId)) {
      throw new BadRequestException(`Línea ${n}: la cuenta ${c.codigo} ${c.nombre} exige indicar el ${c.exige_auxiliar}`);
    }
    if (c.exige_centro_costo && !l.centroCostoId) {
      if (!opciones.automatico) throw new BadRequestException(`Línea ${n}: la cuenta ${c.codigo} ${c.nombre} exige centro de costo`);
      if (centroPorDefecto === undefined) {
        const [cc] = await q<{ id: string }>(
          `SELECT c.id FROM centros_costo c LEFT JOIN sucursales s ON s.id = c.sucursal_id WHERE c.activo ORDER BY s.creado_en NULLS LAST, c.codigo LIMIT 1`,
        );
        centroPorDefecto = cc?.id ?? null;
      }
      l.centroCostoId = centroPorDefecto;
    }
  }
  await validarReferencias(q, lineas);

  const suma = (libro: 'ifrs' | 'tributario', campo: 'debe' | 'haber') =>
    lineas.filter((l) => (l.libro ?? 'ambos') === 'ambos' || l.libro === libro).reduce((t, l) => t + l[campo], 0);
  for (const libro of ['ifrs', 'tributario'] as const) {
    const debe = suma(libro, 'debe');
    const haber = suma(libro, 'haber');
    if (debe !== haber) {
      const nombre = libro === 'ifrs' ? 'IFRS' : 'tributario';
      throw new BadRequestException(`El asiento no cuadra en el libro ${nombre}: el debe suma ${pesos(debe)} y el haber ${pesos(haber)} (diferencia ${pesos(Math.abs(debe - haber))})`);
    }
  }
  return lineas;
}

/** Centros de costo activos, valores de dimensiones que correspondan a su dimensión y auxiliares que existan. */
async function validarReferencias(q: Q, lineas: LineaNueva[]) {
  const centros = [...new Set(lineas.map((l) => l.centroCostoId).filter((v): v is string => !!v))];
  if (centros.length) {
    const filas = await q<{ id: string; activo: boolean; nombre: string }>(`SELECT id, activo, nombre FROM centros_costo WHERE id = ANY($1::uuid[])`, [centros]);
    if (filas.length !== centros.length) throw new BadRequestException('Uno de los centros de costo no existe');
    const inactivo = filas.find((c) => !c.activo);
    if (inactivo) throw new BadRequestException(`El centro de costo ${inactivo.nombre} está inactivo`);
  }
  const pares = lineas.flatMap((l) => Object.entries(l.dimensiones ?? {}));
  if (pares.length) {
    const valores = [...new Set(pares.map(([, v]) => v))];
    const filas = await q<{ id: string; dimension_id: string }>(`SELECT id, dimension_id FROM dimension_valores WHERE id = ANY($1::uuid[])`, [valores]);
    const porId = new Map(filas.map((f) => [f.id, f.dimension_id]));
    for (const [dimension, valor] of pares) {
      if (porId.get(valor) !== dimension) throw new BadRequestException('Uno de los valores de dimensión no corresponde a su dimensión');
    }
  }
  for (const tipo of ['cliente', 'proveedor'] as const) {
    const ids = [...new Set(lineas.filter((l) => l.auxiliarTipo === tipo && l.auxiliarId).map((l) => l.auxiliarId!))];
    if (!ids.length) continue;
    const tabla = tipo === 'cliente' ? 'clientes' : 'proveedores';
    const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM ${tabla} WHERE id = ANY($1::uuid[])`, [ids]);
    if (n !== ids.length) throw new BadRequestException(`Uno de los ${tabla} indicados como auxiliar no existe`);
  }
}

/**
 * Reversa un asiento: registra otro con las mismas líneas y el debe y el haber intercambiados, y deja el original como
 * no vigente. Por defecto la reversa lleva la fecha del original si su período sigue abierto, o la de hoy.
 */
export async function reversarAsiento(q: Q, tenantId: string, asientoId: string, o: { fecha?: string; glosa: string; creadoPor: string | null }): Promise<string> {
  const [a] = await q<{ id: string; numero: number; anio: number; fecha: Date | string; tipo: string; origen: string | null; origen_id: string | null; vigente: boolean; reversado_por: string | null }>(
    `SELECT id, numero, anio, fecha, tipo, origen, origen_id, vigente, reversado_por FROM asientos WHERE id = $1 FOR UPDATE`,
    [asientoId],
  );
  if (!a) throw new NotFoundException('El asiento no existe');
  if (!a.vigente || a.reversado_por) throw new ConflictException(`El asiento N° ${a.numero}/${a.anio} ya está reversado`);
  if (a.tipo === 'reversa') throw new ConflictException('Una reversa no se reversa: registra un asiento nuevo');
  const original = fechaIso(a.fecha)!;
  const fecha = o.fecha ?? ((await periodoCerrado(q, original)) ? hoyEnChile() : original);
  if (fecha < original) throw new BadRequestException('La reversa no puede tener una fecha anterior al asiento que reversa');
  const lineas = await q<{ cuenta_id: string; debe: string; haber: string; libro: Libro; centro_costo_id: string | null; dimensiones: Record<string, string>; auxiliar_tipo: TipoAuxiliar | null; auxiliar_id: string | null; glosa: string | null; moneda: Moneda | null; monto_origen: string | null; tipo_cambio: string | null }>(
    `SELECT cuenta_id, debe, haber, libro, centro_costo_id, dimensiones, auxiliar_tipo, auxiliar_id, glosa, moneda, monto_origen, tipo_cambio FROM asiento_lineas WHERE asiento_id = $1 ORDER BY linea`,
    [asientoId],
  );
  // Las cuentas pueden haberse desactivado después: la reversa debe poder registrarse igual.
  const id = await registrarSinValidarCuentas(q, tenantId, {
    fecha,
    tipo: 'reversa',
    origen: a.origen,
    origenId: a.origen_id,
    glosa: o.glosa,
    reversaDe: asientoId,
    creadoPor: o.creadoPor,
    lineas: lineas.map((l) => ({
      cuentaId: l.cuenta_id, debe: Number(l.haber), haber: Number(l.debe), libro: l.libro, centroCostoId: l.centro_costo_id, dimensiones: l.dimensiones,
      auxiliarTipo: l.auxiliar_tipo, auxiliarId: l.auxiliar_id, glosa: l.glosa,
      moneda: l.moneda, montoOrigen: l.monto_origen === null ? null : Number(l.monto_origen), tipoCambio: l.tipo_cambio === null ? null : Number(l.tipo_cambio),
    })),
  });
  await q(`UPDATE asientos SET vigente = false, reversado_por = $2 WHERE id = $1`, [asientoId, id]);
  return id;
}

/**
 * Para reversas y para el cierre anual: las líneas ya fueron validadas (o vienen de saldos del libro, que pueden estar
 * en cuentas desactivadas después); solo se revisa el período. La base de datos verifica el cuadre.
 */
export async function registrarSinValidarCuentas(q: Q, tenantId: string, a: AsientoNuevo): Promise<string> {
  await exigirPeriodoAbierto(q, a.fecha);
  const anio = Number(a.fecha.slice(0, 4));
  const numero = await siguiente(q, tenantId, `asiento:${anio}`);
  const [asiento] = await q<{ id: string }>(
    `INSERT INTO asientos (tenant_id, anio, numero, fecha, tipo, origen, origen_id, glosa, total, reversa_de, creado_por)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [tenantId, anio, numero, a.fecha, a.tipo, a.origen ?? null, a.origenId ?? null, a.glosa.slice(0, 300), totalDe(a.lineas), a.reversaDe ?? null, a.creadoPor],
  );
  await insertarLineas(q, tenantId, asiento.id, a.lineas);
  await q(`INSERT INTO periodos (tenant_id, anio, mes) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [tenantId, anio, Number(a.fecha.slice(5, 7))]);
  return asiento.id;
}

/**
 * Cuentas de la determinación, con caché por transacción. La fila con referencia (categoría) gana a la de por
 * defecto; si la clave no tiene cuenta, el hecho no se puede contabilizar y se avisa qué falta configurar.
 */
export class Determinacion {
  private readonly cache = new Map<string, string>();

  constructor(private readonly q: Q) {}

  async cuenta(clave: ClaveDeterminacion, referenciaId?: string | null): Promise<string> {
    const llave = `${clave}|${referenciaId ?? ''}`;
    const enCache = this.cache.get(llave);
    if (enCache) return enCache;
    const [fila] = await this.q<{ cuenta_id: string }>(
      `SELECT cuenta_id FROM determinacion_cuentas WHERE clave = $1 AND (referencia_id IS NULL OR referencia_id = $2::uuid)
        ORDER BY referencia_id NULLS LAST LIMIT 1`,
      [clave, referenciaId ?? null],
    );
    if (!fila) {
      const d = CLAVES_DETERMINACION.find((c) => c.clave === clave);
      throw new ConflictException(`Falta la cuenta de "${d?.descripcion ?? clave}" en la determinación de cuentas: configúrala en Contabilidad`);
    }
    this.cache.set(llave, fila.cuenta_id);
    return fila.cuenta_id;
  }
}

export interface Extras {
  /** Sin indicar: la línea vale para los dos libros. */
  libro?: 'ifrs' | 'tributario';
  centroCostoId?: string | null;
  auxiliarTipo?: TipoAuxiliar | null;
  auxiliarId?: string | null;
  glosa?: string | null;
  /**
   * Hito C7.1: la línea en moneda de origen (positivo). Las líneas de la misma cuenta y moneda se juntan sumando el
   * monto de origen; el tipo de cambio que queda es el de la primera, o pesos / origen si se juntaron con otro distinto.
   */
  origen?: { moneda: Moneda; monto: number; tipoCambio: number } | null;
}

/**
 * Arma las líneas de un asiento automático: junta las de la misma cuenta, lado y extras, y da vuelta el lado de un
 * monto negativo (un ajuste a la baja va al haber). Los montos se redondean a pesos.
 */
export class Partida {
  private readonly lineas = new Map<string, LineaNueva>();

  constructor(private readonly det: Determinacion) {}

  async debe(clave: ClaveDeterminacion | { cuentaId: string }, monto: number, extras: Extras & { referenciaId?: string | null } = {}) {
    await this.agregar(clave, Math.round(monto), extras);
  }

  async haber(clave: ClaveDeterminacion | { cuentaId: string }, monto: number, extras: Extras & { referenciaId?: string | null } = {}) {
    await this.agregar(clave, -Math.round(monto), extras);
  }

  private async agregar(clave: ClaveDeterminacion | { cuentaId: string }, monto: number, extras: Extras & { referenciaId?: string | null }) {
    if (!monto) return;
    const cuentaId = typeof clave === 'string' ? await this.det.cuenta(clave, extras.referenciaId) : clave.cuentaId;
    const lado = monto > 0 ? 'D' : 'H';
    const origen = extras.origen && extras.origen.moneda !== 'CLP' ? extras.origen : null;
    const llave = [cuentaId, lado, extras.libro ?? 'ambos', extras.centroCostoId ?? '', extras.auxiliarTipo ?? '', extras.auxiliarId ?? '', origen?.moneda ?? ''].join('|');
    const previa = this.lineas.get(llave);
    if (previa) {
      if (lado === 'D') previa.debe += monto;
      else previa.haber += -monto;
      if (origen && previa.montoOrigen != null) {
        previa.montoOrigen = Math.round((previa.montoOrigen + origen.monto) * 10_000) / 10_000;
        if (previa.tipoCambio !== origen.tipoCambio && previa.montoOrigen > 0) {
          previa.tipoCambio = Math.round(((previa.debe + previa.haber) / previa.montoOrigen) * 1e6) / 1e6;
        }
      }
      return;
    }
    this.lineas.set(llave, {
      cuentaId, debe: lado === 'D' ? monto : 0, haber: lado === 'H' ? -monto : 0, libro: extras.libro ?? 'ambos', centroCostoId: extras.centroCostoId ?? null,
      auxiliarTipo: extras.auxiliarTipo ?? null, auxiliarId: extras.auxiliarId ?? null, glosa: extras.glosa ?? null,
      ...(origen ? { moneda: origen.moneda, montoOrigen: Math.abs(origen.monto), tipoCambio: origen.tipoCambio } : {}),
    });
  }

  /** Debe menos haber en un libro (por defecto el IFRS): lo que falta para cuadrar (positivo si falta haber). */
  diferencia(libro: 'ifrs' | 'tributario' = 'ifrs'): number {
    let d = 0;
    for (const l of this.lineas.values()) if ((l.libro ?? 'ambos') === 'ambos' || l.libro === libro) d += l.debe - l.haber;
    return d;
  }

  resultado(): LineaNueva[] {
    // Primero el debe, después el haber, como se lee un asiento.
    return [...this.lineas.values()].filter((l) => l.debe || l.haber).sort((a, b) => (b.debe > 0 ? 1 : 0) - (a.debe > 0 ? 1 : 0));
  }
}

/** Reparte un monto entero en partes proporcionales a los pesos; el resto del redondeo va a la parte mayor. */
export function prorratear(monto: number, pesos: number[]): number[] {
  const total = pesos.reduce((t, p) => t + p, 0);
  if (!pesos.length) return [];
  if (total === 0) return pesos.map((_, i) => (i === 0 ? monto : 0));
  const partes = pesos.map((p) => Math.round((monto * p) / total));
  const resto = monto - partes.reduce((t, p) => t + p, 0);
  if (resto) {
    let mayor = 0;
    pesos.forEach((p, i) => {
      if (Math.abs(p) > Math.abs(pesos[mayor])) mayor = i;
    });
    partes[mayor] += resto;
  }
  return partes;
}
