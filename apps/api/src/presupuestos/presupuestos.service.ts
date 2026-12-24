import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { lineaEeff, mapeoPorDefecto } from '../contabilidad/eeff-lineas';
import { politicaVigente } from '../contabilidad/estados.service';
import { asegurarPlan } from '../contabilidad/plan';
import {
  aFilas, cerosMeses, CuentaInfo, disponibilidad, FilaControlCalculada, FilaMeses, MESES, parsearTextoPresupuesto, proyectar, realContraPresupuesto,
  sumarFilas, TipoPresupuestable,
} from './calculo';
import { centroDeSucursal, cuentaInventarioDe } from './control-ordenes';
import { baseControl, compromisosPorCelda, cuentasPresupuestables, lineasPresupuesto, presupuestoVigente, realPorCelda } from './datos';
import { parametros } from '../parametros/parametros';

const Anio = z.coerce.number().int().min(2000).max(2100);
const Libro = z.enum(['ifrs', 'tributario']);
const Control = z.enum(['ninguno', 'advertir', 'bloquear']);
const Tolerancia = z.number().min(0).max(100);
const Meses = z.array(z.number().int('Los montos van en pesos enteros').min(0, 'Los montos no pueden ser negativos').max(1e13)).length(MESES, 'Indica los 12 meses');

export const ListarPresupuestosSchema = z.object({ anio: Anio.optional() });

export const CrearPresupuestoSchema = z.object({
  anio: z.number().int().min(2000).max(2100),
  nombre: z.string().trim().min(2).max(80),
  origen: z.enum(['vacio', 'copia', 'real_anterior']),
  desdePresupuestoId: z.string().uuid().optional(),
  ajustePct: z.number().min(-100).max(1000).default(0),
  libro: Libro.default('tributario'),
  control: Control.default('ninguno'),
  toleranciaPct: Tolerancia.default(0),
  nota: z.string().trim().max(500).optional(),
});

export const ActualizarPresupuestoSchema = z.object({
  nombre: z.string().trim().min(2).max(80).optional(),
  control: Control.optional(),
  toleranciaPct: Tolerancia.optional(),
  nota: z.string().trim().max(500).nullable().optional(),
});

const FilaLineasSchema = z.object({
  cuentaId: z.string().uuid(),
  centroCostoId: z.string().uuid().nullish(),
  meses: Meses,
  eliminar: z.boolean().optional(),
});
/** Las filas, o un objeto con las filas y si reemplazan todo el presupuesto. */
export const GuardarLineasSchema = z.union([
  z.array(FilaLineasSchema).max(5000),
  z.object({ filas: z.array(FilaLineasSchema).max(5000), reemplazarTodo: z.boolean().default(false) }),
]);

export const ImportarPresupuestoSchema = z.object({
  texto: z.string().max(2_000_000),
  guardar: z.boolean().default(false),
  reemplazarTodo: z.boolean().default(false),
});

export const ControlSchema = z.object({
  anio: Anio.optional(),
  hasta: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Usa el formato AAAA-MM').optional(),
  centroCostoId: z.string().uuid().optional(),
  libro: Libro.default('tributario'),
  agrupar: z.enum(['cuenta', 'linea_eeff']).default('cuenta'),
});

export const DisponibleSchema = z
  .object({
    anio: Anio,
    mes: z.coerce.number().int().min(1).max(12),
    cuentaId: z.string().uuid().optional(),
    productoId: z.string().uuid().optional(),
    centroCostoId: z.string().uuid().optional(),
    sucursalId: z.string().uuid().optional(),
  })
  .refine((d) => d.cuentaId || d.productoId, { message: 'Indica la cuenta o el producto', path: ['cuentaId'] });

const ESTADO_TEXTO: Record<string, string> = { borrador: 'en borrador', vigente: 'vigente', reemplazado: 'reemplazada' };

interface Cabecera {
  id: string;
  anio: number;
  version: number;
  nombre: string;
  estado: 'borrador' | 'vigente' | 'reemplazado';
  control: 'ninguno' | 'advertir' | 'bloquear';
  toleranciaPct: number;
  nota: string | null;
  total: number;
  creadoPor: string;
  creadoEn: string;
  aprobadoPor: string | null;
  aprobadoEn: string | null;
}

const CABECERA_SQL = `SELECT p.*, u.nombre AS creado_por_nombre, a.nombre AS aprobado_por_nombre,
       COALESCE((SELECT sum(l.monto) FROM presupuesto_lineas l WHERE l.presupuesto_id = p.id), 0) AS total
  FROM presupuestos p JOIN usuarios u ON u.id = p.creado_por LEFT JOIN usuarios a ON a.id = p.aprobado_por`;

function aCabecera(p: Record<string, any>): Cabecera {
  return {
    id: p.id, anio: Number(p.anio), version: Number(p.version), nombre: p.nombre, estado: p.estado, control: p.control, toleranciaPct: Number(p.tolerancia_pct),
    nota: p.nota ?? null, total: Number(p.total), creadoPor: p.creado_por_nombre, creadoEn: new Date(p.creado_en).toISOString(),
    aprobadoPor: p.aprobado_por_nombre ?? null, aprobadoEn: p.aprobado_en ? new Date(p.aprobado_en).toISOString() : null,
  };
}

const sumaMeses = (filas: { meses: number[] }[]) => {
  const meses = cerosMeses();
  for (const f of filas) f.meses.forEach((m, i) => (meses[i] += m));
  return { meses, total: meses.reduce((t, x) => t + x, 0) };
};

/**
 * Presupuestos con versiones (hito C8.1): crear desde cero, copia o el real del año anterior; editar la grilla por
 * cuenta, centro y mes (también pegando desde Excel); aprobar como vigente (una por año); real contra presupuesto con
 * compromisos y semáforo, y el disponible para las órdenes de compra.
 */
@Injectable()
export class PresupuestosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /* ------------------------------------------------------------------ versiones */

  async listar(s: Sesion, f: z.infer<typeof ListarPresupuestosSchema>) {
    const filas = await this.db.tx(s.tenantId, (q) =>
      q(`${CABECERA_SQL} WHERE ($1::int IS NULL OR p.anio = $1) ORDER BY p.anio DESC, p.version DESC`, [f.anio ?? null]),
    );
    return filas.map(aCabecera);
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.detalle(q, id));
  }

  private async cabeceraPara(q: Q, id: string, bloquear = false) {
    const [p] = await q(`SELECT * FROM presupuestos WHERE id = $1${bloquear ? ' FOR UPDATE' : ''}`, [id]);
    if (!p) throw new NotFoundException('El presupuesto no existe');
    return p;
  }

  private async detalle(q: Q, id: string) {
    const [p] = await q(`${CABECERA_SQL} WHERE p.id = $1`, [id]);
    if (!p) throw new NotFoundException('El presupuesto no existe');
    const lineas = await q<{ cuenta_id: string; codigo: string; nombre: string; tipo: TipoPresupuestable; centro_costo_id: string | null; cc_codigo: string | null; cc_nombre: string | null; mes: number; monto: string }>(
      `SELECT l.cuenta_id, c.codigo, c.nombre, c.tipo, l.centro_costo_id, cc.codigo AS cc_codigo, cc.nombre AS cc_nombre, l.mes, l.monto
         FROM presupuesto_lineas l JOIN cuentas c ON c.id = l.cuenta_id LEFT JOIN centros_costo cc ON cc.id = l.centro_costo_id
        WHERE l.presupuesto_id = $1`,
      [id],
    );
    const info = new Map(lineas.map((l) => [`${l.cuenta_id}|${l.centro_costo_id ?? ''}`, l]));
    const filas = aFilas(lineas.map((l) => ({ cuentaId: l.cuenta_id, centroCostoId: l.centro_costo_id, mes: Number(l.mes), monto: Number(l.monto) })))
      .map((f) => {
        const l = info.get(`${f.cuentaId}|${f.centroCostoId ?? ''}`)!;
        return {
          cuenta: { id: f.cuentaId, codigo: l.codigo, nombre: l.nombre, tipo: l.tipo },
          centroCosto: f.centroCostoId ? { id: f.centroCostoId, codigo: l.cc_codigo!, nombre: l.cc_nombre! } : null,
          meses: f.meses,
          total: f.meses.reduce((t, x) => t + x, 0),
        };
      })
      .sort((a, b) => a.cuenta.codigo.localeCompare(b.cuenta.codigo, 'es', { numeric: true }) || (a.centroCosto?.codigo ?? '').localeCompare(b.centroCosto?.codigo ?? ''));
    const deTipo = (tipo: TipoPresupuestable) => sumaMeses(filas.filter((f) => f.cuenta.tipo === tipo));
    const ingresos = deTipo('ingreso'), costos = deTipo('costo'), gastos = deTipo('gasto'), activos = deTipo('activo');
    const resultadoMeses = ingresos.meses.map((x, i) => x - costos.meses[i] - gastos.meses[i]);
    const [vigente] = await q(`SELECT id, version, nombre FROM presupuestos WHERE anio = $1 AND estado = 'vigente' AND id <> $2`, [p.anio, id]);
    return {
      ...aCabecera(p),
      filas,
      totales: {
        porMes: sumaMeses(filas).meses,
        ingresos, costos, gastos, activos,
        resultado: { meses: resultadoMeses, total: resultadoMeses.reduce((t, x) => t + x, 0) },
      },
      vigenteDelAnio: vigente ? { id: vigente.id as string, version: Number(vigente.version), nombre: vigente.nombre as string } : null,
    };
  }

  /**
   * Crea una versión en borrador: vacía, copia de otra (por el ajuste) o desde el real del año anterior por cuenta,
   * centro y mes (solo cuentas de resultados), por (1 + ajuste) y redondeada al peso.
   */
  crear(s: Sesion, d: z.infer<typeof CrearPresupuestoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      let filas: FilaMeses[] = [];
      if (d.origen === 'copia') {
        if (!d.desdePresupuestoId) throw new BadRequestException('Indica la versión que se copia');
        await this.cabeceraPara(q, d.desdePresupuestoId);
        filas = proyectar(aFilas(await lineasPresupuesto(q, d.desdePresupuestoId)), d.ajustePct);
      } else if (d.origen === 'real_anterior') {
        // Solo cuentas de resultados: sin activos en la lista, el real de activo no se consulta.
        const real = await realPorCelda(q, { anio: d.anio - 1, libro: d.libro, activos: [] });
        const presupuestables = await cuentasPresupuestables(q);
        filas = proyectar(aFilas(real.filter((c) => presupuestables.has(c.cuentaId))), d.ajustePct);
      }
      await q(`SELECT pg_advisory_xact_lock(hashtext('presupuesto:' || $1::text || ':' || $2::text))`, [s.tenantId, d.anio]);
      const [{ version }] = await q<{ version: number }>(`SELECT COALESCE(max(version), 0) + 1 AS version FROM presupuestos WHERE anio = $1`, [d.anio]);
      const [p] = await q<{ id: string }>(
        `INSERT INTO presupuestos (tenant_id, anio, version, nombre, control, tolerancia_pct, nota, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [s.tenantId, d.anio, version, d.nombre, d.control, d.toleranciaPct, d.nota ?? null, s.usuarioId],
      );
      await this.insertarFilas(q, s.tenantId, p.id, filas);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'presupuesto', entidadId: p.id, accion: 'crear',
        cambios: { anio: d.anio, version: Number(version), nombre: d.nombre, origen: d.origen, desdePresupuestoId: d.desdePresupuestoId ?? null, ajustePct: d.ajustePct, filas: filas.length },
        ip: s.ip,
      });
      return this.detalle(q, p.id);
    });
  }

  private async insertarFilas(q: Q, tenantId: string, presupuestoId: string, filas: FilaMeses[]) {
    if (!filas.length) return;
    const celdas = filas.flatMap((f) => f.meses.map((monto, i) => ({ cuenta_id: f.cuentaId, centro_costo_id: f.centroCostoId, mes: i + 1, monto })));
    await q(
      `INSERT INTO presupuesto_lineas (tenant_id, presupuesto_id, cuenta_id, centro_costo_id, mes, monto)
       SELECT $1, $2, x.cuenta_id, x.centro_costo_id, x.mes, x.monto FROM jsonb_to_recordset($3::jsonb) AS x(cuenta_id uuid, centro_costo_id uuid, mes int, monto bigint)`,
      [tenantId, presupuestoId, JSON.stringify(celdas)],
    );
  }

  /** Nombre, control, tolerancia y nota. En una versión vigente, solo el control y la tolerancia. */
  actualizar(s: Sesion, id: string, d: z.infer<typeof ActualizarPresupuestoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const p = await this.cabeceraPara(q, id, true);
      if (p.estado === 'reemplazado') throw new ConflictException('La versión está reemplazada: ya no se modifica');
      if (p.estado === 'vigente' && (d.nombre !== undefined || d.nota !== undefined)) {
        throw new ConflictException('En una versión vigente solo se cambian el control y la tolerancia');
      }
      await q(
        `UPDATE presupuestos SET nombre = COALESCE($2, nombre), control = COALESCE($3, control), tolerancia_pct = COALESCE($4, tolerancia_pct),
                nota = CASE WHEN $5 THEN $6 ELSE nota END
          WHERE id = $1`,
        [id, d.nombre ?? null, d.control ?? null, d.toleranciaPct ?? null, d.nota !== undefined, d.nota ?? null],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'presupuesto', entidadId: id, accion: 'editar', cambios: d, ip: s.ip });
      return this.detalle(q, id);
    });
  }

  /** Valida y guarda filas de una versión en borrador (las de PUT /lineas y las importadas). */
  private async guardarFilas(q: Q, s: Sesion, id: string, filas: (FilaMeses & { eliminar?: boolean })[], reemplazarTodo: boolean) {
    const p = await this.cabeceraPara(q, id, true);
    if (p.estado !== 'borrador') throw new ConflictException(`La versión está ${ESTADO_TEXTO[p.estado]}: solo se editan las líneas de un borrador`);
    const vistas = new Set<string>();
    for (const f of filas) {
      const k = `${f.cuentaId}|${f.centroCostoId ?? ''}`;
      if (vistas.has(k)) throw new BadRequestException('Una cuenta con el mismo centro de costo viene repetida');
      vistas.add(k);
    }
    const cuentaIds = [...new Set(filas.map((f) => f.cuentaId))];
    if (cuentaIds.length) {
      const cuentas = await q<{ id: string; codigo: string; nombre: string; tipo: string; imputable: boolean }>(
        `SELECT id, codigo, nombre, tipo, imputable FROM cuentas WHERE id = ANY($1::uuid[])`,
        [cuentaIds],
      );
      if (cuentas.length !== cuentaIds.length) throw new BadRequestException('Una de las cuentas no existe');
      for (const c of cuentas) {
        if (!c.imputable) throw new BadRequestException(`La cuenta ${c.codigo} ${c.nombre} agrupa otras cuentas: se presupuestan las imputables`);
        if (c.tipo === 'pasivo' || c.tipo === 'patrimonio') {
          throw new BadRequestException(`La cuenta ${c.codigo} ${c.nombre} es de ${c.tipo}: se presupuestan ingresos, costos, gastos y activos`);
        }
      }
    }
    const centros = [...new Set(filas.map((f) => f.centroCostoId).filter((v): v is string => !!v))];
    if (centros.length) {
      const [{ n }] = await q<{ n: string }>(`SELECT count(*) AS n FROM centros_costo WHERE id = ANY($1::uuid[])`, [centros]);
      if (Number(n) !== centros.length) throw new BadRequestException('Uno de los centros de costo no existe');
    }
    if (reemplazarTodo) {
      await q(`DELETE FROM presupuesto_lineas WHERE presupuesto_id = $1`, [id]);
    } else if (filas.length) {
      await q(
        `DELETE FROM presupuesto_lineas l USING jsonb_to_recordset($2::jsonb) AS x(cuenta_id uuid, centro_costo_id uuid)
          WHERE l.presupuesto_id = $1 AND l.cuenta_id = x.cuenta_id AND l.centro_costo_id IS NOT DISTINCT FROM x.centro_costo_id`,
        [id, JSON.stringify(filas.map((f) => ({ cuenta_id: f.cuentaId, centro_costo_id: f.centroCostoId })))],
      );
    }
    await this.insertarFilas(q, s.tenantId, id, filas.filter((f) => !f.eliminar));
    await this.auditoria.registrar(q, {
      tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'presupuesto', entidadId: id, accion: 'editar_lineas',
      cambios: { filas: filas.length, eliminadas: filas.filter((f) => f.eliminar).length, reemplazarTodo }, ip: s.ip,
    });
  }

  guardarLineas(s: Sesion, id: string, d: z.infer<typeof GuardarLineasSchema>) {
    const { filas, reemplazarTodo } = Array.isArray(d) ? { filas: d, reemplazarTodo: false } : d;
    return this.db.tx(s.tenantId, async (q) => {
      await this.guardarFilas(q, s, id, filas.map((f) => ({ cuentaId: f.cuentaId, centroCostoId: f.centroCostoId ?? null, meses: f.meses, eliminar: f.eliminar })), reemplazarTodo);
      return this.detalle(q, id);
    });
  }

  /**
   * Texto pegado desde Excel: vista previa con los errores por fila y, con `guardar`, las filas válidas se guardan
   * (solo en borrador). La cuenta se busca por su código y el centro por su código o su nombre.
   */
  importar(s: Sesion, id: string, d: z.infer<typeof ImportarPresupuestoSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const p = await this.cabeceraPara(q, id);
      if (d.guardar && p.estado !== 'borrador') throw new ConflictException(`La versión está ${ESTADO_TEXTO[p.estado]}: solo se editan las líneas de un borrador`);
      const { validos, errores } = parsearTextoPresupuesto(d.texto);
      const cuentas = await q<{ id: string; codigo: string; nombre: string; tipo: string; imputable: boolean }>(
        `SELECT id, codigo, nombre, tipo, imputable FROM cuentas WHERE codigo = ANY($1::text[])`,
        [[...new Set(validos.map((v) => v.codigoCuenta))]],
      );
      const porCodigo = new Map(cuentas.map((c) => [c.codigo, c]));
      const centros = await q<{ id: string; codigo: string; nombre: string }>(`SELECT id, codigo, nombre FROM centros_costo`);
      const normal = (t: string) => t.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
      const centroDe = (t: string) => centros.find((c) => normal(c.codigo) === normal(t)) ?? centros.find((c) => normal(c.nombre) === normal(t));
      const filas = new Map<string, { linea: number; cuenta: { id: string; codigo: string; nombre: string; tipo: TipoPresupuestable }; centroCosto: { id: string; codigo: string; nombre: string } | null; meses: number[]; total: number }>();
      for (const v of validos) {
        const c = porCodigo.get(v.codigoCuenta);
        const error = (mensaje: string) => errores.push({ linea: v.linea, texto: v.texto, mensaje });
        if (!c) {
          error(`La cuenta ${v.codigoCuenta} no existe en el plan de cuentas`);
          continue;
        }
        if (!c.imputable) {
          error(`La cuenta ${c.codigo} ${c.nombre} agrupa otras cuentas: usa una imputable`);
          continue;
        }
        if (c.tipo === 'pasivo' || c.tipo === 'patrimonio') {
          error(`La cuenta ${c.codigo} ${c.nombre} es de ${c.tipo}: no se presupuesta`);
          continue;
        }
        const cc = v.centro ? centroDe(v.centro) : null;
        if (v.centro && !cc) {
          error(`El centro de costo «${v.centro}» no existe`);
          continue;
        }
        filas.set(`${c.id}|${cc?.id ?? ''}`, {
          linea: v.linea, cuenta: { id: c.id, codigo: c.codigo, nombre: c.nombre, tipo: c.tipo as TipoPresupuestable },
          centroCosto: cc ? { id: cc.id, codigo: cc.codigo, nombre: cc.nombre } : null, meses: v.meses, total: v.meses.reduce((t, x) => t + x, 0),
        });
      }
      const lista = [...filas.values()].sort((a, b) => a.linea - b.linea);
      errores.sort((a, b) => a.linea - b.linea);
      let guardados = 0;
      if (d.guardar && lista.length) {
        await this.guardarFilas(q, s, id, lista.map((f) => ({ cuentaId: f.cuenta.id, centroCostoId: f.centroCosto?.id ?? null, meses: f.meses })), d.reemplazarTodo);
        guardados = lista.length;
      }
      return { validos: lista, errores, guardados };
    });
  }

  /** Pasa a vigente; la vigente anterior del mismo año queda reemplazada. */
  aprobar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const p = await this.cabeceraPara(q, id, true);
      if (p.estado !== 'borrador') throw new ConflictException(`La versión ya está ${ESTADO_TEXTO[p.estado]}: solo se aprueba un borrador`);
      const anteriores = await q<{ id: string; version: number }>(
        `UPDATE presupuestos SET estado = 'reemplazado' WHERE anio = $1 AND estado = 'vigente' RETURNING id, version`,
        [p.anio],
      );
      await q(`UPDATE presupuestos SET estado = 'vigente', aprobado_por = $2, aprobado_en = now() WHERE id = $1`, [id, s.usuarioId]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'presupuesto', entidadId: id, accion: 'aprobar',
        cambios: { anio: Number(p.anio), version: Number(p.version), reemplaza: anteriores.map((a) => ({ id: a.id, version: Number(a.version) })) }, ip: s.ip,
      });
      return this.detalle(q, id);
    });
  }

  eliminar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const p = await this.cabeceraPara(q, id, true);
      if (p.estado !== 'borrador') throw new ConflictException(`La versión está ${ESTADO_TEXTO[p.estado]}: solo se eliminan borradores`);
      await q(`DELETE FROM presupuestos WHERE id = $1`, [id]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'presupuesto', entidadId: id, accion: 'eliminar',
        cambios: { anio: Number(p.anio), version: Number(p.version), nombre: p.nombre }, ip: s.ip,
      });
    });
  }

  /* ------------------------------------------------------------------ real contra presupuesto */

  control(s: Sesion, f: z.infer<typeof ControlSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const hoy = hoyEnChile();
      const anio = f.anio ?? (f.hasta ? Number(f.hasta.slice(0, 4)) : Number(hoy.slice(0, 4)));
      const hasta = f.hasta ?? (anio === Number(hoy.slice(0, 4)) ? hoy.slice(0, 7) : `${anio}-12`);
      if (Number(hasta.slice(0, 4)) !== anio) throw new BadRequestException('El mes de corte debe ser del mismo año');
      const mes = Number(hasta.slice(5, 7));
      let centroCosto: { id: string; codigo: string; nombre: string } | null = null;
      if (f.centroCostoId) {
        [centroCosto] = await q(`SELECT id, codigo, nombre FROM centros_costo WHERE id = $1`, [f.centroCostoId]);
        if (!centroCosto) throw new NotFoundException('El centro de costo no existe');
      }
      const p = await presupuestoVigente(q, anio);
      const vacio = { presupuestoMes: 0, realMes: 0, presupuestoAcumulado: 0, realAcumulado: 0, presupuestoAnual: 0, variacion: 0, variacionPct: null };
      const comun = { anio, hasta, mes, libro: f.libro, agrupar: f.agrupar, centroCosto };
      if (!p) {
        return {
          presupuesto: null, mensaje: `No hay un presupuesto vigente para ${anio}: crea uno y apruébalo`, ...comun, filas: [],
          totales: { ingresos: vacio, costos: vacio, gastos: vacio, activos: vacio, resultado: vacio },
          resumen: { gastoEjecutadoPct: null, compromisos: 0, cuentasSobrePresupuesto: 0 },
        };
      }
      const presupuesto = await lineasPresupuesto(q, p.id);
      const cuentas = await cuentasPresupuestables(q);
      const activos = [...new Set(presupuesto.map((c) => c.cuentaId))].filter((id) => cuentas.get(id)?.tipo === 'activo');
      const real = await realPorCelda(q, { anio, libro: f.libro, activos, centroCostoId: f.centroCostoId ?? null });
      const compromisos = await compromisosPorCelda(q, { anio, centroCostoId: f.centroCostoId ?? null });
      const { presupuestoAtencion: atencionPct } = await parametros(q);
      const r = realContraPresupuesto({ presupuesto, real, compromisos, cuentas, mes, toleranciaPct: p.toleranciaPct, atencionPct, centroCostoId: f.centroCostoId ?? null });
      const centros = new Map((await q<{ id: string; codigo: string; nombre: string }>(`SELECT id, codigo, nombre FROM centros_costo`)).map((c) => [c.id, c]));
      const filas =
        f.agrupar === 'cuenta'
          ? r.filas.map((x) => this.filaPorCuenta(x, cuentas, centros))
          : await this.filasPorLinea(q, s.tenantId, hasta, r.filas, cuentas, p.toleranciaPct, atencionPct, centroCosto);
      return {
        presupuesto: { id: p.id, anio: p.anio, version: p.version, nombre: p.nombre, control: p.control, toleranciaPct: p.toleranciaPct },
        ...comun, filas, totales: r.totales, resumen: r.resumen,
      };
    });
  }

  private filaPorCuenta(x: FilaControlCalculada, cuentas: Map<string, CuentaInfo>, centros: Map<string, { id: string; codigo: string; nombre: string }>) {
    const { cuentaId, centroCostoId, ...resto } = x;
    const c = cuentas.get(cuentaId)!;
    return {
      clave: `${cuentaId}|${centroCostoId ?? ''}`,
      cuenta: { id: c.id, codigo: c.codigo, nombre: c.nombre, tipo: c.tipo },
      linea: null,
      centroCosto: centroCostoId ? (centros.get(centroCostoId) ?? null) : null,
      ...resto,
    };
  }

  /** Agrupa las filas por línea de los estados: resultados según la presentación de la política; activos, situación. */
  private async filasPorLinea(
    q: Q, tenantId: string, hasta: string, filas: FilaControlCalculada[], cuentas: Map<string, CuentaInfo>, toleranciaPct: number, atencionPct: number,
    centroCosto: { id: string; codigo: string; nombre: string } | null,
  ) {
    const politica = await politicaVigente(q, tenantId, `${hasta}-01`);
    const propios = new Map(
      (await q<{ cuenta_id: string; linea_situacion: string | null; linea_funcion: string | null; linea_naturaleza: string | null }>(
        `SELECT cuenta_id, linea_situacion, linea_funcion, linea_naturaleza FROM mapeo_eeff`,
      )).map((m) => [m.cuenta_id, m]),
    );
    const lineaDe = (cuentaId: string): string | null => {
      const c = cuentas.get(cuentaId)!;
      const def = mapeoPorDefecto(c);
      const m = propios.get(cuentaId);
      if (c.tipo === 'activo') return m?.linea_situacion ?? def.situacion;
      return politica.presentacionGastos === 'naturaleza' ? (m?.linea_naturaleza ?? def.naturaleza) : (m?.linea_funcion ?? def.funcion);
    };
    const grupos = new Map<string, FilaControlCalculada[]>();
    for (const f of filas) {
      const codigo = lineaDe(f.cuentaId) ?? 'sin_linea';
      grupos.set(codigo, [...(grupos.get(codigo) ?? []), f]);
    }
    return [...grupos.entries()]
      .map(([codigo, xs]) => {
        const l = lineaEeff(codigo);
        const tipo = cuentas.get(xs[0].cuentaId)!.tipo;
        return {
          clave: codigo, cuenta: null, linea: { codigo, nombre: l?.nombre ?? 'Sin línea en los estados' }, centroCosto, orden: l ? (l.estado === 'situacion' ? 1000 : 0) + l.orden : 9999,
          ...sumarFilas(xs, tipo, toleranciaPct, atencionPct),
        };
      })
      .sort((a, b) => a.orden - b.orden)
      .map(({ orden: _o, ...resto }) => resto);
  }

  /** Disponible de una cuenta (o de la cuenta de inventario de un producto) en un centro (o el de una sucursal) y un mes. */
  disponible(s: Sesion, d: z.infer<typeof DisponibleSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      let cuentaId = d.cuentaId;
      if (!cuentaId) {
        cuentaId = (await cuentaInventarioDe(q, [d.productoId!])).get(d.productoId!);
        if (!cuentaId) throw new NotFoundException('El producto no existe o falta la cuenta de inventario en la determinación');
      }
      const [cuenta] = await q<{ id: string; codigo: string; nombre: string; tipo: string }>(`SELECT id, codigo, nombre, tipo FROM cuentas WHERE id = $1`, [cuentaId]);
      if (!cuenta) throw new NotFoundException('La cuenta no existe');
      let centroCosto: { id: string; codigo: string; nombre: string } | null = null;
      if (d.centroCostoId) {
        [centroCosto] = await q(`SELECT id, codigo, nombre FROM centros_costo WHERE id = $1`, [d.centroCostoId]);
        if (!centroCosto) throw new NotFoundException('El centro de costo no existe');
      } else if (d.sucursalId) {
        centroCosto = await centroDeSucursal(q, d.sucursalId);
      }
      const p = await presupuestoVigente(q, d.anio);
      const sin = { presupuesto: null, cuenta, centroCosto, anio: d.anio, mes: d.mes, ambito: null, presupuestoMes: 0, presupuestoConTolerancia: 0, real: 0, compromisos: 0, disponible: 0 };
      if (!p) return sin;
      const base = await baseControl(q, p, [cuenta.id]);
      const x = disponibilidad(base, cuenta.id, centroCosto?.id ?? null, d.mes);
      const cabecera = { id: p.id, version: p.version, nombre: p.nombre, control: p.control, toleranciaPct: p.toleranciaPct };
      if (!x) return { ...sin, presupuesto: cabecera };
      return {
        presupuesto: cabecera, cuenta, centroCosto, anio: d.anio, mes: d.mes, ambito: x.ambito, presupuestoMes: x.presupuesto,
        presupuestoConTolerancia: x.presupuestoConTolerancia, real: x.real, compromisos: x.compromisos, disponible: x.disponible,
      };
    });
  }
}

