import { BadRequestException, ConflictException, HttpException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { parsearRut } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { TrabajosService } from '../trabajos/trabajos.service';
import { TrabajosWorker } from '../trabajos/trabajos.worker';
import { contabilizar, contarSinAsiento, Hecho, hechosSinAsiento, Origen } from './automaticos';
import { pasa, verificarCierre } from './cierre';
import { aCuenta, aResumen, Asiento, cargarAsientos, CUENTA_SQL } from './consultas';
import { Libro, LIBROS, periodoCerrado, registrarAsiento, reversarAsiento, totalDe, validarLineas } from './motor';
import { asegurarPlan, AUXILIARES, CLAVES_DETERMINACION, TABLA_REFERENCIA, TipoReferencia, TIPOS_CUENTA } from './plan';

const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD').refine((f) => !Number.isNaN(Date.parse(`${f}T00:00:00Z`)), 'La fecha no es válida');
const Monto = z.number().int('Los montos son pesos enteros').min(0).max(1e13);
const CodigoCuenta = z.string().trim().regex(/^[0-9]+(\.[0-9]+)*$/, 'Usa un código como 1.1.01.001').max(30);

export const LineaNuevaSchema = z.object({
  cuentaId: z.string().uuid(),
  debe: Monto.default(0),
  haber: Monto.default(0),
  libro: z.enum(LIBROS).default('ambos'),
  centroCostoId: z.string().uuid().nullish(),
  dimensiones: z.record(z.string().uuid(), z.string().uuid()).optional(),
  auxiliarTipo: z.enum(AUXILIARES).nullish(),
  auxiliarId: z.string().uuid().nullish(),
  glosa: z.string().trim().max(300).optional(),
});
const Lineas = z.array(LineaNuevaSchema).min(2, 'Un asiento tiene al menos dos líneas').max(500);

export const AsientoManualSchema = z.object({
  fecha: Fecha,
  glosa: z.string().trim().min(2).max(300),
  tipo: z.enum(['manual', 'ajuste']).default('manual'),
  lineas: Lineas,
});
export const ReversarSchema = z.object({ motivo: z.string().trim().min(3).max(200), fecha: Fecha.optional() });
export const RecurrenteSchema = z
  .object({
    glosa: z.string().trim().min(2).max(300),
    diaMes: z.number().int().min(1).max(28),
    desde: Fecha,
    hasta: Fecha.nullish(),
    lineas: Lineas,
  })
  .refine((d) => !d.hasta || d.hasta >= d.desde, { message: 'Debe ser posterior a la fecha de inicio', path: ['hasta'] });
export const AperturaSchema = z.object({
  fecha: Fecha,
  lineas: z
    .array(
      z.object({
        cuentaCodigo: CodigoCuenta,
        debe: Monto.default(0),
        haber: Monto.default(0),
        auxiliarTipo: z.enum(['cliente', 'proveedor']).optional(),
        auxiliarRut: z.string().trim().max(15).optional(),
      }),
    )
    .min(2, 'Un asiento tiene al menos dos líneas')
    .max(5000),
});
export const RecontabilizarSchema = z
  .object({ desde: Fecha, hasta: Fecha, rehacer: z.boolean().default(false) })
  .refine((d) => d.desde <= d.hasta, { message: 'Debe ser posterior a la fecha de inicio', path: ['hasta'] });

export const CuentaSchema = z.object({
  codigo: CodigoCuenta,
  nombre: z.string().trim().min(2).max(100),
  tipo: z.enum(TIPOS_CUENTA),
  padreId: z.string().uuid().nullish(),
  imputable: z.boolean(),
  exigeAuxiliar: z.enum(AUXILIARES).nullish(),
  exigeCentroCosto: z.boolean().default(false),
});
export const ActualizarCuentaSchema = z.object({
  codigo: CodigoCuenta.optional(),
  nombre: z.string().trim().min(2).max(100).optional(),
  activa: z.boolean().optional(),
  imputable: z.boolean().optional(),
  exigeAuxiliar: z.enum(AUXILIARES).nullable().optional(),
  exigeCentroCosto: z.boolean().optional(),
});
export const ListarCuentasSchema = z.object({ todas: z.enum(['1', 'true']).optional() });
export const DeterminacionSchema = z.object({
  clave: z.string().trim().min(2).max(60),
  referenciaId: z.string().uuid().nullish(),
  cuentaId: z.string().uuid().nullable(),
});
export const CentroSchema = z.object({
  codigo: z.string().trim().min(1).max(20),
  nombre: z.string().trim().min(2).max(80),
  sucursalId: z.string().uuid().nullish(),
  activo: z.boolean().default(true),
});
export const ActualizarCentroSchema = z.object({
  codigo: z.string().trim().min(1).max(20).optional(),
  nombre: z.string().trim().min(2).max(80).optional(),
  sucursalId: z.string().uuid().nullable().optional(),
  activo: z.boolean().optional(),
});
export const DimensionSchema = z.object({ nombre: z.string().trim().min(2).max(60) });
export const ActualizarDimensionSchema = z.object({ nombre: z.string().trim().min(2).max(60).optional(), activa: z.boolean().optional() });
export const ValorSchema = z.object({ codigo: z.string().trim().min(1).max(20), nombre: z.string().trim().min(1).max(80) });
export const ActualizarValorSchema = z.object({ nombre: z.string().trim().min(1).max(80).optional(), activo: z.boolean().optional() });
export const PeriodosSchema = z.object({ anio: z.coerce.number().int().min(2000).max(2100).optional() });
export const ReabrirSchema = z.object({ motivo: z.string().trim().min(3).max(300) });
export const ListarAsientosSchema = z.object({
  desde: Fecha.optional(),
  hasta: Fecha.optional(),
  tipo: z.string().trim().max(20).optional(),
  origen: z.string().trim().max(40).optional(),
  cuentaId: z.string().uuid().optional(),
  buscar: z.string().trim().max(100).optional(),
  limite: z.coerce.number().int().min(1).max(200).default(50),
  desde_n: z.coerce.number().int().min(0).default(0),
});

const conflictoUnico = (mensaje: string) => (e: unknown) => {
  if ((e as { code?: string })?.code === '23505') throw new ConflictException(mensaje);
  throw e;
};

/** Primera fecha con el día del mes indicado, desde `desde` inclusive. */
export function primeraFecha(desde: string, dia: number): string {
  const enMes = `${desde.slice(0, 8)}${String(dia).padStart(2, '0')}`;
  return enMes >= desde ? enMes : mesSiguiente(enMes, dia);
}

/** El mismo día del mes siguiente (el día es 1 a 28: existe en todos los meses). */
export function mesSiguiente(fecha: string, dia: number): string {
  let anio = Number(fecha.slice(0, 4));
  let mes = Number(fecha.slice(5, 7)) + 1;
  if (mes > 12) {
    mes = 1;
    anio++;
  }
  return `${anio}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`;
}

function mensajeDe(e: unknown): string {
  if (e instanceof HttpException) {
    const r = e.getResponse() as string | { message?: string | string[] };
    return typeof r === 'string' ? r : Array.isArray(r.message) ? r.message.join(', ') : (r.message ?? e.message);
  }
  return e instanceof Error ? e.message : String(e);
}

/**
 * Contabilidad general: plan de cuentas, determinación, centros de costo y dimensiones, períodos, asientos manuales,
 * reversas, recurrentes, saldos de apertura y recontabilización. Los asientos automáticos están en automaticos.ts
 * y los libros en libros.service.ts.
 */
@Injectable()
export class ContabilidadService {
  private readonly log = new Logger('Contabilidad');

  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly trabajos: TrabajosService,
    worker: TrabajosWorker,
  ) {
    // Genera los asientos recurrentes del día; se repite cada 6 horas mientras haya recurrentes activos.
    worker.registrarExterno('contabilidad.recurrentes', async ({ tenantId }) => {
      const { activos } = await this.generarRecurrentes(tenantId);
      return activos ? { repetirEnSegundos: 6 * 3600 } : undefined;
    });
  }

  /** Transacción de la empresa con su plan de cuentas asegurado (las empresas anteriores al hito C2 lo reciben aquí). */
  private tx<T>(s: Sesion, fn: (q: Q) => Promise<T>): Promise<T> {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      return fn(q);
    });
  }

  /** Para los hechos que se contabilizan desde otros módulos (ver automaticos.ts). */
  contabilizar(q: Q, tenantId: string, hecho: Hecho, usuarioId: string | null) {
    return contabilizar(q, tenantId, hecho, usuarioId);
  }

  /* ------------------------------------------------------------------ resumen */

  resumen(s: Sesion) {
    return this.tx(s, async (q) => {
      const hoy = hoyEnChile();
      const anio = Number(hoy.slice(0, 4)), mes = Number(hoy.slice(5, 7));
      const [ultimo] = await q(`SELECT * FROM asientos ORDER BY creado_en DESC, anio DESC, numero DESC LIMIT 1`);
      const [{ n }] = await q<{ n: number }>(`SELECT count(*)::int AS n FROM asientos WHERE anio = $1 AND extract(month FROM fecha) = $2 AND tipo <> 'cierre' AND COALESCE(origen, '') <> 'cierre_anual'`, [anio, mes]);
      const hace24 = `${anio - 2}${hoy.slice(4)}`;
      return {
        periodoActual: (await this.periodosDe(q, anio, [mes]))[0],
        ultimoAsiento: ultimo ? aResumen(ultimo) : null,
        sinContabilizar: await contarSinAsiento(q, hace24 > hoy ? hoy : hace24, hoy),
        asientosMes: n,
      };
    });
  }

  /* ------------------------------------------------------------------ plan de cuentas */

  listarCuentas(s: Sesion, f: z.infer<typeof ListarCuentasSchema>) {
    return this.tx(s, async (q) => {
      const filas = await q(`SELECT ${CUENTA_SQL} FROM cuentas c WHERE $1 OR c.activa ORDER BY c.codigo`, [Boolean(f.todas)]);
      return filas.map(aCuenta);
    });
  }

  private async cuentaEn(q: Q, id: string) {
    const [c] = await q(`SELECT ${CUENTA_SQL} FROM cuentas c WHERE c.id = $1`, [id]);
    if (!c) throw new NotFoundException('La cuenta no existe');
    return aCuenta(c);
  }

  crearCuenta(s: Sesion, d: z.infer<typeof CuentaSchema>) {
    return this.tx(s, async (q) => {
      const prefijo = d.codigo.includes('.') ? d.codigo.slice(0, d.codigo.lastIndexOf('.')) : null;
      const [padre] = d.padreId
        ? await q(`SELECT ${CUENTA_SQL} FROM cuentas c WHERE c.id = $1`, [d.padreId])
        : prefijo
          ? await q(`SELECT ${CUENTA_SQL} FROM cuentas c WHERE c.codigo = $1`, [prefijo])
          : [];
      if (d.padreId && !padre) throw new BadRequestException('La cuenta padre no existe');
      if (padre) {
        if (!d.codigo.startsWith(`${padre.codigo}.`)) throw new BadRequestException(`El código debe comenzar con el de la cuenta padre (${padre.codigo}.)`);
        if (padre.imputable) throw new BadRequestException(`La cuenta ${padre.codigo} ${padre.nombre} es imputable: no puede tener subcuentas`);
      }
      const [c] = await q<{ id: string }>(
        `INSERT INTO cuentas (tenant_id, codigo, nombre, tipo, padre_id, nivel, imputable, exige_auxiliar, exige_centro_costo)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [s.tenantId, d.codigo, d.nombre, d.tipo, padre?.id ?? null, padre ? Number(padre.nivel) + 1 : 1, d.imputable, d.exigeAuxiliar ?? null, d.exigeCentroCosto],
      ).catch(conflictoUnico(`Ya existe una cuenta con el código ${d.codigo}`));
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cuenta', entidadId: c.id, accion: 'crear', cambios: d, ip: s.ip });
      return this.cuentaEn(q, c.id);
    });
  }

  actualizarCuenta(s: Sesion, id: string, d: z.infer<typeof ActualizarCuentaSchema>) {
    return this.tx(s, async (q) => {
      const antes = await this.cuentaEn(q, id);
      const [{ hijas }] = await q<{ hijas: number }>(`SELECT count(*)::int AS hijas FROM cuentas WHERE padre_id = $1`, [id]);
      if (d.codigo !== undefined && d.codigo !== antes.codigo) {
        if (antes.conMovimientos) throw new ConflictException('La cuenta tiene movimientos: su código no se puede cambiar');
        if (hijas) throw new ConflictException('La cuenta tiene subcuentas: su código no se puede cambiar');
        const [padre] = antes.padreId ? await q<{ codigo: string }>(`SELECT codigo FROM cuentas WHERE id = $1`, [antes.padreId]) : [];
        if (padre && !d.codigo.startsWith(`${padre.codigo}.`)) throw new BadRequestException(`El código debe comenzar con el de la cuenta padre (${padre.codigo}.)`);
      }
      if (d.imputable !== undefined && d.imputable !== antes.imputable) {
        if (antes.conMovimientos) throw new ConflictException('La cuenta tiene movimientos: no puede dejar de ser imputable');
        if (d.imputable && hijas) throw new BadRequestException('La cuenta tiene subcuentas: no puede ser imputable');
      }
      if (d.activa === false && antes.activa) {
        const [usada] = await q<{ clave: string }>(`SELECT clave FROM determinacion_cuentas WHERE cuenta_id = $1 LIMIT 1`, [id]);
        if (usada) {
          const desc = CLAVES_DETERMINACION.find((c) => c.clave === usada.clave)?.descripcion ?? usada.clave;
          throw new ConflictException(`La cuenta se usa en la determinación de cuentas ("${desc}"): cámbiala antes de desactivarla`);
        }
      }
      await q(
        `UPDATE cuentas SET codigo = COALESCE($2, codigo), nombre = COALESCE($3, nombre), activa = COALESCE($4, activa), imputable = COALESCE($5, imputable),
                exige_auxiliar = CASE WHEN $6 THEN $7 ELSE exige_auxiliar END, exige_centro_costo = COALESCE($8, exige_centro_costo)
          WHERE id = $1`,
        [id, d.codigo ?? null, d.nombre ?? null, d.activa ?? null, d.imputable ?? null, d.exigeAuxiliar !== undefined, d.exigeAuxiliar ?? null, d.exigeCentroCosto ?? null],
      ).catch(conflictoUnico(`Ya existe una cuenta con el código ${d.codigo}`));
      const despues = await this.cuentaEn(q, id);
      const cambios = this.auditoria.diferencias({ ...antes }, d);
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cuenta', entidadId: id, accion: 'editar', cambios, ip: s.ip });
      }
      return despues;
    });
  }

  /* ------------------------------------------------------------------ determinación */

  listarDeterminacion(s: Sesion) {
    return this.tx(s, (q) => this.determinacionEn(q));
  }

  private async determinacionEn(q: Q, filtro?: { clave: string; referenciaId: string | null }) {
    const filas = await q<{ clave: string; referencia_id: string | null; id: string; codigo: string; nombre: string }>(
      `SELECT d.clave, d.referencia_id, c.id, c.codigo, c.nombre FROM determinacion_cuentas d JOIN cuentas c ON c.id = d.cuenta_id`,
    );
    const cuenta = (clave: string, ref: string | null) => {
      const f = filas.find((x) => x.clave === clave && x.referencia_id === ref);
      return f ? { id: f.id, codigo: f.codigo, nombre: f.nombre } : null;
    };
    const referencias: Record<TipoReferencia, { id: string; nombre: string }[]> = {
      categoria: await q<{ id: string; nombre: string }>(`SELECT id, nombre FROM categorias ORDER BY orden, nombre`),
      categoria_gasto: await q<{ id: string; nombre: string }>(`SELECT id, nombre FROM categorias_gasto ORDER BY nombre`),
      clase_activo: await q<{ id: string; nombre: string }>(`SELECT id, nombre FROM clases_activo ORDER BY nombre`),
    };
    const salida: { clave: string; descripcion: string; grupo: string; referencia: { tipo: TipoReferencia; id: string; nombre: string } | null; cuenta: { id: string; codigo: string; nombre: string } | null }[] = [];
    for (const c of CLAVES_DETERMINACION) {
      if (!filtro || (filtro.clave === c.clave && !filtro.referenciaId)) {
        salida.push({ clave: c.clave, descripcion: c.descripcion, grupo: c.grupo, referencia: null, cuenta: cuenta(c.clave, null) });
      }
      const tipo = 'referencia' in c ? c.referencia : null;
      if (!tipo) continue;
      for (const r of referencias[tipo]) {
        if (filtro && !(filtro.clave === c.clave && filtro.referenciaId === r.id)) continue;
        salida.push({ clave: c.clave, descripcion: c.descripcion, grupo: c.grupo, referencia: { tipo, id: r.id, nombre: r.nombre }, cuenta: cuenta(c.clave, r.id) });
      }
    }
    return salida;
  }

  guardarDeterminacion(s: Sesion, d: z.infer<typeof DeterminacionSchema>) {
    return this.tx(s, async (q) => {
      const def = CLAVES_DETERMINACION.find((c) => c.clave === d.clave);
      if (!def) throw new BadRequestException('La clave de determinación no existe');
      const referenciaId = d.referenciaId ?? null;
      const tipo = 'referencia' in def ? def.referencia : null;
      if (referenciaId) {
        if (!tipo) throw new BadRequestException('Esta clave no admite una cuenta por categoría');
        const [existe] = await q(`SELECT 1 FROM ${TABLA_REFERENCIA[tipo]} WHERE id = $1`, [referenciaId]);
        if (!existe) throw new BadRequestException(tipo === 'clase_activo' ? 'La clase de activo no existe' : 'La categoría no existe');
      }
      const [antes] = await q<{ cuenta_id: string }>(
        `SELECT cuenta_id FROM determinacion_cuentas WHERE clave = $1 AND referencia_id IS NOT DISTINCT FROM $2::uuid`,
        [d.clave, referenciaId],
      );
      if (d.cuentaId === null) {
        if (!referenciaId) throw new BadRequestException('La cuenta por defecto de una clave no se puede quitar: elige otra cuenta');
        await q(`DELETE FROM determinacion_cuentas WHERE clave = $1 AND referencia_id = $2`, [d.clave, referenciaId]);
      } else {
        const [c] = await q<{ imputable: boolean; activa: boolean; codigo: string }>(`SELECT imputable, activa, codigo FROM cuentas WHERE id = $1`, [d.cuentaId]);
        if (!c) throw new BadRequestException('La cuenta no existe');
        if (!c.imputable) throw new BadRequestException(`La cuenta ${c.codigo} agrupa otras cuentas: elige una cuenta imputable`);
        if (!c.activa) throw new BadRequestException(`La cuenta ${c.codigo} está inactiva`);
        await q(
          `INSERT INTO determinacion_cuentas (tenant_id, clave, referencia_id, cuenta_id) VALUES ($1,$2,$3,$4)
           ON CONFLICT (tenant_id, clave, COALESCE(referencia_id, '00000000-0000-0000-0000-000000000000'::uuid)) DO UPDATE SET cuenta_id = EXCLUDED.cuenta_id`,
          [s.tenantId, d.clave, referenciaId, d.cuentaId],
        );
      }
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'determinacion_cuentas', entidadId: null, accion: 'editar',
        cambios: { clave: d.clave, referenciaId, antes: antes?.cuenta_id ?? null, despues: d.cuentaId }, ip: s.ip,
      });
      const [fila] = await this.determinacionEn(q, { clave: d.clave, referenciaId });
      return fila;
    });
  }

  /* ------------------------------------------------------------------ centros de costo y dimensiones */

  listarCentros(s: Sesion) {
    return this.tx(s, async (q) => (await q(`SELECT * FROM centros_costo ORDER BY codigo`)).map(aCentro));
  }

  crearCentro(s: Sesion, d: z.infer<typeof CentroSchema>) {
    return this.tx(s, async (q) => {
      const [c] = await q(
        `INSERT INTO centros_costo (tenant_id, codigo, nombre, sucursal_id, activo) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [s.tenantId, d.codigo, d.nombre, d.sucursalId ?? null, d.activo],
      ).catch(conflictoUnico('Ya existe un centro de costo con ese código o para esa sucursal'));
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'centro_costo', entidadId: c.id, accion: 'crear', cambios: d, ip: s.ip });
      return aCentro(c);
    });
  }

  actualizarCentro(s: Sesion, id: string, d: z.infer<typeof ActualizarCentroSchema>) {
    return this.tx(s, async (q) => {
      const [antes] = await q(`SELECT * FROM centros_costo WHERE id = $1`, [id]);
      if (!antes) throw new NotFoundException('El centro de costo no existe');
      const [c] = await q(
        `UPDATE centros_costo SET codigo = COALESCE($2, codigo), nombre = COALESCE($3, nombre), activo = COALESCE($4, activo),
                sucursal_id = CASE WHEN $5 THEN $6::uuid ELSE sucursal_id END WHERE id = $1 RETURNING *`,
        [id, d.codigo ?? null, d.nombre ?? null, d.activo ?? null, d.sucursalId !== undefined, d.sucursalId ?? null],
      ).catch(conflictoUnico('Ya existe un centro de costo con ese código o para esa sucursal'));
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'centro_costo', entidadId: id, accion: 'editar', cambios: this.auditoria.diferencias(aCentro(antes), d), ip: s.ip });
      return aCentro(c);
    });
  }

  listarDimensiones(s: Sesion) {
    return this.tx(s, (q) => this.dimensionesEn(q));
  }

  private async dimensionesEn(q: Q, id?: string) {
    const dims = await q(`SELECT * FROM dimensiones WHERE $1::uuid IS NULL OR id = $1 ORDER BY lower(nombre)`, [id ?? null]);
    if (id && !dims.length) throw new NotFoundException('La dimensión no existe');
    const valores = await q(`SELECT * FROM dimension_valores WHERE dimension_id = ANY($1::uuid[]) ORDER BY codigo`, [dims.map((d) => d.id)]);
    return dims.map((d) => ({
      id: d.id as string,
      nombre: d.nombre as string,
      activa: d.activa as boolean,
      valores: valores.filter((v) => v.dimension_id === d.id).map((v) => ({ id: v.id as string, codigo: v.codigo as string, nombre: v.nombre as string, activo: v.activo as boolean })),
    }));
  }

  crearDimension(s: Sesion, d: z.infer<typeof DimensionSchema>) {
    return this.tx(s, async (q) => {
      const [dim] = await q<{ id: string }>(`INSERT INTO dimensiones (tenant_id, nombre) VALUES ($1,$2) RETURNING id`, [s.tenantId, d.nombre]).catch(
        conflictoUnico('Ya existe una dimensión con ese nombre'),
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'dimension', entidadId: dim.id, accion: 'crear', cambios: d, ip: s.ip });
      return (await this.dimensionesEn(q, dim.id))[0];
    });
  }

  actualizarDimension(s: Sesion, id: string, d: z.infer<typeof ActualizarDimensionSchema>) {
    return this.tx(s, async (q) => {
      const [dim] = await q(`UPDATE dimensiones SET nombre = COALESCE($2, nombre), activa = COALESCE($3, activa) WHERE id = $1 RETURNING id`, [id, d.nombre ?? null, d.activa ?? null]).catch(
        conflictoUnico('Ya existe una dimensión con ese nombre'),
      );
      if (!dim) throw new NotFoundException('La dimensión no existe');
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'dimension', entidadId: id, accion: 'editar', cambios: d, ip: s.ip });
      return (await this.dimensionesEn(q, id))[0];
    });
  }

  crearValor(s: Sesion, dimensionId: string, d: z.infer<typeof ValorSchema>) {
    return this.tx(s, async (q) => {
      const [dim] = await q(`SELECT 1 FROM dimensiones WHERE id = $1`, [dimensionId]);
      if (!dim) throw new NotFoundException('La dimensión no existe');
      const [v] = await q<{ id: string }>(`INSERT INTO dimension_valores (tenant_id, dimension_id, codigo, nombre) VALUES ($1,$2,$3,$4) RETURNING id`, [
        s.tenantId, dimensionId, d.codigo, d.nombre,
      ]).catch(conflictoUnico('Ya existe un valor con ese código en la dimensión'));
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'dimension_valor', entidadId: v.id, accion: 'crear', cambios: { dimensionId, ...d }, ip: s.ip });
      return (await this.dimensionesEn(q, dimensionId))[0];
    });
  }

  actualizarValor(s: Sesion, id: string, d: z.infer<typeof ActualizarValorSchema>) {
    return this.tx(s, async (q) => {
      const [v] = await q<{ dimension_id: string }>(
        `UPDATE dimension_valores SET nombre = COALESCE($2, nombre), activo = COALESCE($3, activo) WHERE id = $1 RETURNING dimension_id`,
        [id, d.nombre ?? null, d.activo ?? null],
      );
      if (!v) throw new NotFoundException('El valor de dimensión no existe');
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'dimension_valor', entidadId: id, accion: 'editar', cambios: d, ip: s.ip });
      return (await this.dimensionesEn(q, v.dimension_id))[0];
    });
  }

  /* ------------------------------------------------------------------ períodos */

  listarPeriodos(s: Sesion, f: z.infer<typeof PeriodosSchema>) {
    const anio = f.anio ?? Number(hoyEnChile().slice(0, 4));
    return this.tx(s, (q) => this.periodosDe(q, anio, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]));
  }

  private async periodosDe(q: Q, anio: number, meses: number[]) {
    const filas = await q<{ mes: number; estado: string; cerrado_por: string | null; cerrado_en: Date | null }>(
      `SELECT p.mes, p.estado, u.nombre AS cerrado_por, p.cerrado_en FROM periodos p LEFT JOIN usuarios u ON u.id = p.cerrado_por WHERE p.anio = $1`,
      [anio],
    );
    const conteos = await q<{ mes: number; n: number }>(
      `SELECT extract(month FROM fecha)::int AS mes, count(*)::int AS n FROM asientos WHERE anio = $1 GROUP BY 1`,
      [anio],
    );
    return meses.map((mes) => {
      const p = filas.find((f) => Number(f.mes) === mes);
      return {
        anio,
        mes,
        estado: (p?.estado ?? 'abierto') as 'abierto' | 'cerrado',
        cerradoPor: p?.estado === 'cerrado' ? p.cerrado_por : null,
        cerradoEn: p?.estado === 'cerrado' && p.cerrado_en ? new Date(p.cerrado_en).toISOString() : null,
        asientos: conteos.find((c) => Number(c.mes) === mes)?.n ?? 0,
      };
    });
  }

  /** Lista de verificación del cierre del mes: estado del período, si se puede cerrar y cada verificación. */
  estadoCierre(s: Sesion, anio: number, mes: number) {
    return this.tx(s, async (q) => {
      const [p] = await q<{ estado: string }>(`SELECT estado FROM periodos WHERE anio = $1 AND mes = $2`, [anio, mes]);
      const estado = (p?.estado ?? 'abierto') as 'abierto' | 'cerrado';
      const verificaciones = await verificarCierre(q, anio, mes);
      const hoy = hoyEnChile();
      // Ni un mes futuro ni el mes en curso se pueden cerrar: recién cuando termina.
      const sinTerminar = anio * 100 + mes >= Number(hoy.slice(0, 4)) * 100 + Number(hoy.slice(5, 7));
      const puedeCerrar = estado === 'abierto' && !sinTerminar && verificaciones.filter((v) => v.bloquea).every(pasa);
      return { anio, mes, estado, puedeCerrar, verificaciones };
    });
  }

  /**
   * Cierra el mes si pasan las verificaciones que bloquean (409 con `verificaciones` si no). Las que no bloquean y no
   * están ok vuelven como `advertencias`.
   */
  cerrarPeriodo(s: Sesion, anio: number, mes: number) {
    return this.tx(s, async (q) => {
      const hoy = hoyEnChile();
      const actual = Number(hoy.slice(0, 4)) * 100 + Number(hoy.slice(5, 7));
      if (anio * 100 + mes > actual) throw new BadRequestException('No se puede cerrar un mes que todavía no empieza');
      if (anio * 100 + mes === actual) throw new BadRequestException('El mes en curso no se puede cerrar hasta que termine');
      // La fila se crea si no existe para bloquearla: los asientos toman FOR SHARE sobre ella (exigirPeriodoAbierto), así
      // el cierre espera a los que están en curso y los que llegan después ya lo ven cerrado.
      await q(`INSERT INTO periodos (tenant_id, anio, mes) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [s.tenantId, anio, mes]);
      const [p] = await q<{ estado: string }>(`SELECT estado FROM periodos WHERE anio = $1 AND mes = $2 FOR UPDATE`, [anio, mes]);
      if (p?.estado === 'cerrado') throw new ConflictException('El período ya está cerrado');
      const verificaciones = await verificarCierre(q, anio, mes);
      const bloqueos = verificaciones.filter((v) => v.bloquea && !pasa(v));
      if (bloqueos.length) {
        throw new ConflictException({
          message: `No se puede cerrar ${String(mes).padStart(2, '0')}-${anio}: ${bloqueos.map((v) => v.detalle).join('; ')}`,
          verificaciones,
        });
      }
      await q(
        `INSERT INTO periodos (tenant_id, anio, mes, estado, cerrado_por, cerrado_en) VALUES ($1,$2,$3,'cerrado',$4,now())
         ON CONFLICT (tenant_id, anio, mes) DO UPDATE SET estado = 'cerrado', cerrado_por = EXCLUDED.cerrado_por, cerrado_en = EXCLUDED.cerrado_en`,
        [s.tenantId, anio, mes, s.usuarioId],
      );
      const advertencias = verificaciones.filter((v) => !v.bloquea && !pasa(v)).map((v) => v.detalle);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'periodo', entidadId: null, accion: 'cerrar', cambios: { anio, mes, advertencias }, ip: s.ip });
      return { ...(await this.periodosDe(q, anio, [mes]))[0], advertencias };
    });
  }

  reabrirPeriodo(s: Sesion, anio: number, mes: number, d: z.infer<typeof ReabrirSchema>) {
    return this.tx(s, async (q) => {
      const [p] = await q<{ estado: string }>(`SELECT estado FROM periodos WHERE anio = $1 AND mes = $2 FOR UPDATE`, [anio, mes]);
      if (p?.estado !== 'cerrado') throw new ConflictException('El período no está cerrado');
      const [ejercicio] = await q(`SELECT 1 FROM ejercicios WHERE anio = $1 AND estado = 'cerrado'`, [anio]);
      if (ejercicio) throw new ConflictException(`Reabre primero el ejercicio ${anio}`);
      await q(`UPDATE periodos SET estado = 'abierto', cerrado_por = NULL, cerrado_en = NULL WHERE anio = $1 AND mes = $2`, [anio, mes]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'periodo', entidadId: null, accion: 'reabrir', cambios: { anio, mes, motivo: d.motivo }, ip: s.ip });
      return (await this.periodosDe(q, anio, [mes]))[0];
    });
  }

  /* ------------------------------------------------------------------ asientos */

  listarAsientos(s: Sesion, f: z.infer<typeof ListarAsientosSchema>) {
    return this.tx(s, async (q) => {
      const numero = f.buscar && /^\d+$/.test(f.buscar) ? Number(f.buscar) : null;
      const filtro = `($1::date IS NULL OR a.fecha >= $1) AND ($2::date IS NULL OR a.fecha <= $2) AND ($3::text IS NULL OR a.tipo = $3)
        AND ($4::text IS NULL OR a.origen = $4)
        AND ($5::uuid IS NULL OR EXISTS (SELECT 1 FROM asiento_lineas l WHERE l.asiento_id = a.id AND l.cuenta_id = $5))
        AND ($6::text IS NULL OR a.glosa ILIKE '%' || $6 || '%' OR a.numero = $7)`;
      const params = [f.desde ?? null, f.hasta ?? null, f.tipo ?? null, f.origen ?? null, f.cuentaId ?? null, f.buscar || null, numero ?? -1];
      const filas = await q(`SELECT a.* FROM asientos a WHERE ${filtro} ORDER BY a.fecha DESC, a.anio DESC, a.numero DESC LIMIT $8 OFFSET $9`, [...params, f.limite, f.desde_n]);
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM asientos a WHERE ${filtro}`, params);
      return { datos: filas.map(aResumen), total };
    });
  }

  obtenerAsiento(s: Sesion, id: string) {
    return this.tx(s, (q) => this.asientoEn(q, id));
  }

  private async asientoEn(q: Q, id: string): Promise<Asiento> {
    const [a] = await cargarAsientos(q, [id]);
    if (!a) throw new NotFoundException('El asiento no existe');
    return a;
  }

  crearAsiento(s: Sesion, d: z.infer<typeof AsientoManualSchema>) {
    return this.tx(s, async (q) => {
      const id = await registrarAsiento(q, s.tenantId, { fecha: d.fecha, tipo: d.tipo, glosa: d.glosa, lineas: d.lineas, creadoPor: s.usuarioId });
      const a = await this.asientoEn(q, id);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'asiento', entidadId: id, accion: 'crear',
        cambios: { numero: a.numero, anio: a.anio, fecha: a.fecha, tipo: a.tipo, total: a.total }, ip: s.ip,
      });
      return a;
    });
  }

  reversar(s: Sesion, id: string, d: z.infer<typeof ReversarSchema>) {
    return this.tx(s, async (q) => {
      const [original] = await q<{ numero: number; anio: number }>(`SELECT numero, anio FROM asientos WHERE id = $1`, [id]);
      if (!original) throw new NotFoundException('El asiento no existe');
      const nuevo = await reversarAsiento(q, s.tenantId, id, { fecha: d.fecha, glosa: `Reversa del asiento N° ${original.numero}/${original.anio}: ${d.motivo}`, creadoPor: s.usuarioId });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'asiento', entidadId: id, accion: 'reversar', cambios: { motivo: d.motivo, reversa: nuevo }, ip: s.ip });
      return this.asientoEn(q, nuevo);
    });
  }

  /* ------------------------------------------------------------------ recurrentes */

  listarRecurrentes(s: Sesion) {
    return this.tx(s, async (q) => (await q(`SELECT * FROM asientos_recurrentes ORDER BY activo DESC, creado_en DESC`)).map(aRecurrente));
  }

  crearRecurrente(s: Sesion, d: z.infer<typeof RecurrenteSchema>) {
    return this.tx(s, async (q) => {
      const lineas = await validarLineas(q, d.lineas);
      const proximo = primeraFecha(d.desde, d.diaMes);
      if (d.hasta && proximo > d.hasta) throw new BadRequestException('Entre las fechas indicadas no cae ningún día de generación');
      const [r] = await q(
        `INSERT INTO asientos_recurrentes (tenant_id, glosa, dia_mes, desde, hasta, proximo, lineas, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [s.tenantId, d.glosa, d.diaMes, d.desde, d.hasta ?? null, proximo, JSON.stringify(lineas), s.usuarioId],
      );
      await this.trabajos.encolar(q, s.tenantId, { tipo: 'contabilidad.recurrentes', claveUnica: 'contabilidad-recurrentes', maxIntentos: 20 });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'asiento_recurrente', entidadId: r.id, accion: 'crear', cambios: { glosa: d.glosa, diaMes: d.diaMes, desde: d.desde, hasta: d.hasta ?? null }, ip: s.ip });
      return aRecurrente(r);
    });
  }

  desactivarRecurrente(s: Sesion, id: string) {
    return this.tx(s, async (q) => {
      const [r] = await q(`UPDATE asientos_recurrentes SET activo = false WHERE id = $1 RETURNING *`, [id]);
      if (!r) throw new NotFoundException('El asiento recurrente no existe');
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'asiento_recurrente', entidadId: id, accion: 'desactivar', ip: s.ip });
      return aRecurrente(r);
    });
  }

  /**
   * Genera los asientos recurrentes vencidos hasta hoy, cada recurrente en su propia transacción: si uno falla (por
   * ejemplo, un período cerrado o una cuenta desactivada), los demás se generan igual y ese se reintenta después.
   */
  async generarRecurrentes(tenantId: string, hoy = hoyEnChile()): Promise<{ generados: number; activos: number }> {
    const pendientes = await this.db.tx(tenantId, (q) =>
      q<{ id: string }>(`SELECT id FROM asientos_recurrentes WHERE activo AND proximo <= $1 ORDER BY proximo`, [hoy]),
    );
    let generados = 0;
    for (const { id } of pendientes) {
      try {
        generados += await this.db.tx(tenantId, async (q) => {
          const [r] = await q(`SELECT * FROM asientos_recurrentes WHERE id = $1 AND activo FOR UPDATE`, [id]);
          if (!r) return 0;
          const hasta = fechaIso(r.hasta);
          let proximo = fechaIso(r.proximo)!;
          let n = 0;
          while (proximo <= hoy && (!hasta || proximo <= hasta) && n < 120) {
            await registrarAsiento(q, tenantId, {
              fecha: proximo, tipo: 'recurrente', origen: 'recurrente', origenId: `${id}:${proximo}`, glosa: r.glosa, lineas: r.lineas, creadoPor: r.creado_por,
            });
            n++;
            proximo = mesSiguiente(proximo, Number(r.dia_mes));
          }
          await q(`UPDATE asientos_recurrentes SET proximo = $2, activo = $3 WHERE id = $1`, [id, proximo, !(hasta && proximo > hasta)]);
          return n;
        });
      } catch (e) {
        this.log.warn(`No se pudo generar el asiento recurrente ${id}: ${mensajeDe(e)}`);
      }
    }
    const [{ activos }] = await this.db.tx(tenantId, (q) => q<{ activos: number }>(`SELECT count(*)::int AS activos FROM asientos_recurrentes WHERE activo`));
    return { generados, activos };
  }

  /* ------------------------------------------------------------------ apertura */

  apertura(s: Sesion, d: z.infer<typeof AperturaSchema>) {
    return this.tx(s, async (q) => {
      const codigos = [...new Set(d.lineas.map((l) => l.cuentaCodigo))];
      const cuentas = new Map(
        (await q<{ id: string; codigo: string; exige_auxiliar: string | null }>(`SELECT id, codigo, exige_auxiliar FROM cuentas WHERE codigo = ANY($1::text[])`, [codigos])).map((c) => [c.codigo, c]),
      );
      const lineas = [];
      for (const [i, l] of d.lineas.entries()) {
        const c = cuentas.get(l.cuentaCodigo);
        if (!c) throw new BadRequestException(`Línea ${i + 1}: la cuenta ${l.cuentaCodigo} no existe en el plan de cuentas`);
        let auxiliarTipo: 'cliente' | 'proveedor' | null = null;
        let auxiliarId: string | null = null;
        if (l.auxiliarRut) {
          const rut = parsearRut(l.auxiliarRut);
          if (!rut) throw new BadRequestException(`Línea ${i + 1}: el RUT ${l.auxiliarRut} no es válido`);
          auxiliarTipo = l.auxiliarTipo ?? (c.exige_auxiliar === 'cliente' ? 'cliente' : 'proveedor');
          const [aux] = await q<{ id: string }>(`SELECT id FROM ${auxiliarTipo === 'cliente' ? 'clientes' : 'proveedores'} WHERE rut = $1`, [rut.cuerpo]);
          if (!aux) throw new BadRequestException(`Línea ${i + 1}: no hay un ${auxiliarTipo} con RUT ${l.auxiliarRut}`);
          auxiliarId = aux.id;
        }
        lineas.push({ cuentaId: c.id, debe: l.debe, haber: l.haber, auxiliarTipo, auxiliarId });
      }
      // Los saldos de apertura pueden venir resumidos: no se exige el auxiliar aunque la cuenta lo pida.
      const id = await registrarAsiento(q, s.tenantId, { fecha: d.fecha, tipo: 'apertura', glosa: `Saldos de apertura al ${d.fecha}`, lineas, creadoPor: s.usuarioId }, { automatico: true });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'asiento', entidadId: id, accion: 'apertura', cambios: { fecha: d.fecha, lineas: lineas.length, total: totalDe(lineas) }, ip: s.ip });
      return this.asientoEn(q, id);
    });
  }

  /* ------------------------------------------------------------------ recontabilización */

  /**
   * Lleva al libro los hechos del rango que no tienen asiento vigente (lo registrado antes de la contabilidad, o un
   * asiento automático reversado a mano). Con `rehacer`, además reversa y vuelve a generar los asientos automáticos
   * del rango, para aplicar una determinación nueva. Cada hecho va en su propia transacción: uno que falla (por
   * ejemplo, por un período cerrado) queda en `errores` y no detiene a los demás.
   */
  async recontabilizar(s: Sesion, d: z.infer<typeof RecontabilizarSchema>) {
    const errores: { origen: string; origenId: string; mensaje: string }[] = [];
    let creados = 0, rehechos = 0, omitidos = 0;
    if (d.rehacer) {
      const automaticos = await this.tx(s, (q) =>
        q<{ id: string; origen: Origen; origen_id: string; fecha: Date | string; numero: number; anio: number }>(
          `SELECT id, origen, origen_id, fecha, numero, anio FROM asientos WHERE tipo = 'automatico' AND vigente AND fecha BETWEEN $1 AND $2 ORDER BY fecha, anio, numero`,
          [d.desde, d.hasta],
        ),
      );
      for (const a of automaticos) {
        try {
          const nuevo = await this.db.tx(s.tenantId, async (q) => {
            const fecha = fechaIso(a.fecha)!;
            if (await periodoCerrado(q, fecha)) throw new ConflictException(`El período ${fecha.slice(5, 7)}-${fecha.slice(0, 4)} está cerrado`);
            await reversarAsiento(q, s.tenantId, a.id, { fecha, glosa: `Recontabilización del asiento N° ${a.numero}/${a.anio}`, creadoPor: s.usuarioId });
            return contabilizar(q, s.tenantId, { tipo: a.origen, id: a.origen_id }, s.usuarioId);
          });
          if (nuevo) rehechos++;
          else omitidos++;
        } catch (e) {
          errores.push({ origen: a.origen, origenId: a.origen_id, mensaje: mensajeDe(e) });
        }
      }
    }
    const pendientes = await this.tx(s, (q) => hechosSinAsiento(q, d.desde, d.hasta));
    for (const h of pendientes) {
      try {
        const id = await this.db.tx(s.tenantId, (q) => contabilizar(q, s.tenantId, { tipo: h.origen, id: h.id }, s.usuarioId));
        if (id) creados++;
        else omitidos++;
      } catch (e) {
        errores.push({ origen: h.origen, origenId: h.id, mensaje: mensajeDe(e) });
      }
    }
    await this.db.tx(s.tenantId, (q) =>
      this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'contabilidad', entidadId: null, accion: 'recontabilizar',
        cambios: { desde: d.desde, hasta: d.hasta, rehacer: d.rehacer, creados, rehechos, omitidos, errores: errores.length }, ip: s.ip,
      }),
    );
    return { creados, rehechos, omitidos, errores };
  }
}

function aCentro(c: Record<string, any>) {
  return { id: c.id as string, codigo: c.codigo as string, nombre: c.nombre as string, sucursalId: (c.sucursal_id ?? null) as string | null, activo: c.activo as boolean };
}

function aRecurrente(r: Record<string, any>) {
  const lineas = (r.lineas ?? []) as { debe: number; libro?: string }[];
  return {
    id: r.id as string,
    glosa: r.glosa as string,
    diaMes: Number(r.dia_mes),
    desde: fechaIso(r.desde)!,
    hasta: fechaIso(r.hasta),
    proximo: fechaIso(r.proximo)!,
    activo: r.activo as boolean,
    total: totalDe(lineas.map((l) => ({ cuentaId: '', debe: Number(l.debe), haber: 0, libro: (l.libro ?? 'ambos') as Libro }))),
  };
}

