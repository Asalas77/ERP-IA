import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { z } from 'zod';
import { pasarAdjuntosDeActivosACompra } from '../adjuntos/adjuntos.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { siguiente } from '../caja/lineas';
import { borrarCamposDe } from '../campos-propios/campos-propios.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { contabilizar } from '../contabilidad/automaticos';
import { prorratear } from '../contabilidad/motor';
import { asegurarPlan } from '../contabilidad/plan';
import { periodoAnterior } from '../impuestos/f29';
import { proximoDia1 } from '../impuestos/impuestos.service';
import { TrabajosService } from '../trabajos/trabajos.service';
import { TrabajosWorker } from '../trabajos/trabajos.worker';
import { calcularPeriodo, cargarActivos } from './calculo';
import { mesAbsoluto, tablaDepreciacion } from './depreciacion';

const Fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  .refine((f) => !Number.isNaN(Date.parse(`${f}T00:00:00Z`)), 'La fecha no es válida');
const Periodo = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Usa el formato AAAA-MM');
const Meses = z.number().int('Indica meses enteros').min(1).max(1200);
const Monto = z.number().int('Los montos son pesos enteros').min(0).max(1e13);

export const ClaseSchema = z.object({
  codigo: z.string().trim().min(1).max(20),
  nombre: z.string().trim().min(2).max(80),
  vidaUtilFinancieraMeses: Meses,
  vidaUtilTributariaMeses: Meses,
  valorResidualPct: z.number().min(0).max(99.99).default(0),
  activa: z.boolean().default(true),
});
export const ActualizarClaseSchema = z.object({
  codigo: z.string().trim().min(1).max(20).optional(),
  nombre: z.string().trim().min(2).max(80).optional(),
  vidaUtilFinancieraMeses: Meses.optional(),
  vidaUtilTributariaMeses: Meses.optional(),
  valorResidualPct: z.number().min(0).max(99.99).optional(),
  activa: z.boolean().optional(),
});

const ComponenteSchema = z
  .object({
    nombre: z.string().trim().min(1).max(100),
    valor: Monto,
    vidaUtilFinancieraMeses: Meses,
    valorResidual: Monto.default(0),
  })
  .refine((c) => c.valorResidual <= c.valor, { message: 'El valor residual no puede superar el valor del componente', path: ['valorResidual'] });

export const MetodoTributarioSchema = z.enum(['normal', 'acelerada', 'instantanea']);

export const ActivoSchema = z.object({
  descripcion: z.string().trim().min(2).max(200),
  claseId: z.string().uuid(),
  sucursalId: z.string().uuid(),
  centroCostoId: z.string().uuid().nullish(),
  fechaAlta: Fecha,
  valorCompra: z.number().int('El valor es en pesos enteros').positive().max(1e13),
  metodoTributario: MetodoTributarioSchema.default('normal'),
  componentes: z.array(ComponenteSchema).min(1).max(50).optional(),
  /** Cuenta imputable de contrapartida del alta (por ejemplo, un aporte de capital), o la línea de compra que lo trajo. */
  contrapartida: z.union([z.object({ cuentaId: z.string().uuid() }), z.object({ compraId: z.string().uuid(), linea: z.number().int().min(1).max(32767) })]),
});

export const ActualizarActivoSchema = z.object({
  descripcion: z.string().trim().min(2).max(200).optional(),
  sucursalId: z.string().uuid().optional(),
  centroCostoId: z.string().uuid().nullable().optional(),
  /** Solo sin depreciaciones. */
  metodoTributario: MetodoTributarioSchema.optional(),
  /** Solo sin depreciaciones. */
  componentes: z.array(ComponenteSchema).min(1).max(50).optional(),
});

export const BajaSchema = z.object({ fecha: Fecha, motivo: z.string().trim().min(3).max(300) });
export const DepreciarSchema = z.object({ periodo: Periodo });
export const ListarActivosSchema = z.object({
  estado: z.enum(['en_uso', 'dado_de_baja']).optional(),
  claseId: z.string().uuid().optional(),
  sucursalId: z.string().uuid().optional(),
  buscar: z.string().trim().max(100).optional(),
});

const mesTexto = (periodo: string) => `${periodo.slice(5, 7)}-${periodo.slice(0, 4)}`;
const segundosHasta = (d: Date) => Math.max(60, Math.round((d.getTime() - Date.now()) / 1000));

function aClase(c: Record<string, any>) {
  return {
    id: c.id as string, codigo: c.codigo as string, nombre: c.nombre as string, vidaUtilFinancieraMeses: Number(c.vida_util_financiera_meses),
    vidaUtilTributariaMeses: Number(c.vida_util_tributaria_meses), valorResidualPct: Number(c.valor_residual_pct), activa: c.activa as boolean,
  };
}

const ACTIVO_SQL = `
  SELECT a.*, a.fecha_alta::text AS fecha_alta_txt, a.fecha_baja::text AS fecha_baja_txt, c.codigo AS clase_codigo, c.nombre AS clase_nombre,
         s.nombre AS sucursal_nombre, cc.codigo AS cc_codigo, cc.nombre AS cc_nombre,
         COALESCE((SELECT sum(d.monto) FROM depreciaciones d WHERE d.activo_id = a.id AND d.libro = 'ifrs'), 0) AS dep_ifrs,
         COALESCE((SELECT sum(d.monto) FROM depreciaciones d WHERE d.activo_id = a.id AND d.libro = 'tributario'), 0) AS dep_trib,
         COALESCE((SELECT sum(r.valor_nuevo - r.valor_libros_antes) FROM activo_revisiones r WHERE r.activo_id = a.id AND NOT r.anulada), 0) AS ajuste_revisiones
    FROM activos a JOIN clases_activo c ON c.id = a.clase_id JOIN sucursales s ON s.id = a.sucursal_id LEFT JOIN centros_costo cc ON cc.id = a.centro_costo_id`;

function aActivo(a: Record<string, any>) {
  // Hito C9.3: el valor libro IFRS incluye el deterioro, sus reversiones y las revaluaciones vigentes.
  const valor = Number(a.valor_compra), ifrs = Number(a.dep_ifrs), trib = Number(a.dep_trib), revisiones = Number(a.ajuste_revisiones ?? 0);
  return {
    id: a.id as string,
    codigo: a.codigo as string,
    descripcion: a.descripcion as string,
    estado: a.estado as 'en_uso' | 'dado_de_baja',
    fechaAlta: a.fecha_alta_txt as string,
    valorCompra: valor,
    clase: { id: a.clase_id as string, codigo: a.clase_codigo as string, nombre: a.clase_nombre as string },
    sucursal: { id: a.sucursal_id as string, nombre: a.sucursal_nombre as string },
    centroCosto: a.centro_costo_id ? { id: a.centro_costo_id as string, codigo: a.cc_codigo as string, nombre: a.cc_nombre as string } : null,
    metodoTributario: a.metodo_tributario as 'normal' | 'acelerada' | 'instantanea',
    depreciacionIfrs: ifrs,
    depreciacionTributaria: trib,
    valorLibroIfrs: valor - ifrs + revisiones,
    valorLibroTributario: valor - trib,
    compraId: (a.compra_id ?? null) as string | null,
    linea: a.linea === null || a.linea === undefined ? null : Number(a.linea),
  };
}

interface DatosActivo {
  descripcion: string;
  claseId: string;
  sucursalId: string;
  centroCostoId?: string | null;
  fechaAlta: string;
  valorCompra: number;
  metodoTributario: 'normal' | 'acelerada' | 'instantanea';
  componentes?: { nombre: string; valor: number; vidaUtilFinancieraMeses: number; valorResidual: number }[];
  compraId?: string | null;
  linea?: number | null;
  contrapartidaCuentaId?: string | null;
}

/** Revisa los componentes (o arma uno con los datos de la clase) y los deja guardados. */
async function guardarComponentes(q: Q, tenantId: string, activoId: string, d: Pick<DatosActivo, 'descripcion' | 'valorCompra' | 'componentes'>, clase: Record<string, any>) {
  const componentes = d.componentes?.length
    ? d.componentes
    : [
        {
          nombre: d.descripcion.slice(0, 100), valor: d.valorCompra, vidaUtilFinancieraMeses: Number(clase.vida_util_financiera_meses),
          valorResidual: Math.round((d.valorCompra * Number(clase.valor_residual_pct)) / 100),
        },
      ];
  const suma = componentes.reduce((t, c) => t + c.valor, 0);
  if (suma !== d.valorCompra) {
    throw new BadRequestException(`Los componentes suman $${suma.toLocaleString('es-CL')} y el activo vale $${d.valorCompra.toLocaleString('es-CL')}: deben ser iguales`);
  }
  await q(`DELETE FROM activo_componentes WHERE activo_id = $1`, [activoId]);
  await q(
    `INSERT INTO activo_componentes (tenant_id, activo_id, orden, nombre, valor, vida_util_financiera_meses, valor_residual)
     SELECT $1, $2, x.orden, x.nombre, x.valor, x.vida, x.residual FROM jsonb_to_recordset($3::jsonb) AS x(orden int, nombre text, valor bigint, vida int, residual bigint)`,
    [tenantId, activoId, JSON.stringify(componentes.map((c, i) => ({ orden: i + 1, nombre: c.nombre, valor: c.valor, vida: c.vidaUtilFinancieraMeses, residual: c.valorResidual })))],
  );
}

/** El régimen Pro Pyme admite la depreciación instantánea; los demás no. */
async function exigirMetodo(q: Q, tenantId: string, metodo: string) {
  if (metodo !== 'instantanea') return;
  const [t] = await q<{ regimen_tributario: string }>(`SELECT regimen_tributario FROM tenants WHERE id = $1`, [tenantId]);
  if (!t?.regimen_tributario.startsWith('pro_pyme')) {
    throw new BadRequestException('La depreciación instantánea es solo para las empresas del régimen Pro Pyme: usa la normal o la acelerada');
  }
}

/** Crea el activo con su código AF-0001 y sus componentes. No genera asiento (ver crear y altaDesdeCompra). */
export async function crearActivoEn(q: Q, tenantId: string, d: DatosActivo, usuarioId: string | null): Promise<string> {
  const [clase] = await q(`SELECT * FROM clases_activo WHERE id = $1`, [d.claseId]);
  if (!clase) throw new BadRequestException('La clase de activo no existe');
  if (!clase.activa) throw new BadRequestException(`La clase ${clase.nombre} está inactiva`);
  await exigirMetodo(q, tenantId, d.metodoTributario);
  const codigo = `AF-${String(await siguiente(q, tenantId, 'activo')).padStart(4, '0')}`;
  const [a] = await q<{ id: string }>(
    `INSERT INTO activos (tenant_id, codigo, descripcion, clase_id, sucursal_id, centro_costo_id, fecha_alta, valor_compra, compra_id, linea, contrapartida_cuenta_id,
                          metodo_tributario, creado_por)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [
      tenantId, codigo, d.descripcion.slice(0, 200), d.claseId, d.sucursalId, d.centroCostoId ?? null, d.fechaAlta, d.valorCompra, d.compraId ?? null, d.linea ?? null,
      d.contrapartidaCuentaId ?? null, d.metodoTributario, usuarioId,
    ],
  ).catch((e) => {
    if (/activos_compra_idx/.test(String(e?.message))) throw new ConflictException('Esa línea de la compra ya tiene su activo');
    throw e;
  });
  await guardarComponentes(q, tenantId, a.id, d, clase);
  return a.id;
}

/**
 * Al aceptar una compra: un activo en uso por cada línea clasificada como activo fijo, con la fecha del documento, el
 * neto de la línea (el mismo que cargó el asiento de la compra), la sucursal de la compra y el método normal. Las notas
 * y las boletas de honorarios no dan de alta activos. Devuelve los ids creados.
 */
export async function altaDesdeCompra(q: Q, tenantId: string, compraId: string, usuarioId: string | null): Promise<string[]> {
  const [c] = await q<{ tipo: string; neto: string; exento: string; fecha: string; sucursal_id: string; folio: string | null }>(
    `SELECT tipo, neto, exento, fecha_emision::text AS fecha, sucursal_id, folio FROM compras WHERE id = $1 AND estado = 'aceptada'`,
    [compraId],
  );
  if (!c || ['nota_credito', 'nota_debito', 'boleta_honorarios'].includes(c.tipo)) return [];
  const lineas = await q<{ linea: number; descripcion: string; total: string; clase_activo_id: string | null }>(
    `SELECT linea, descripcion, total, clase_activo_id FROM compra_lineas WHERE compra_id = $1 ORDER BY linea`,
    [compraId],
  );
  if (!lineas.some((l) => l.clase_activo_id)) return [];
  const montos = prorratear(Number(c.neto) + Number(c.exento), lineas.map((l) => Number(l.total)));
  const ids: string[] = [];
  for (const [i, l] of lineas.entries()) {
    if (!l.clase_activo_id || montos[i] <= 0) continue;
    const [existe] = await q(`SELECT 1 FROM activos WHERE compra_id = $1 AND linea = $2`, [compraId, l.linea]);
    if (existe) continue;
    ids.push(
      await crearActivoEn(q, tenantId, {
        descripcion: l.descripcion.length >= 2 ? l.descripcion : `Activo de la compra ${c.folio ?? ''}`.trim(), claseId: l.clase_activo_id, sucursalId: c.sucursal_id,
        fechaAlta: c.fecha, valorCompra: montos[i], metodoTributario: 'normal', compraId, linea: Number(l.linea),
      }, usuarioId),
    );
  }
  return ids;
}

/** Al anular una compra: borra sus activos si aún no tienen depreciación ni baja (409 si la tienen). */
export async function quitarActivosDeCompra(q: Q, compraId: string): Promise<number> {
  const activos = await q<{ id: string; codigo: string; estado: string; depreciado: boolean }>(
    `SELECT a.id, a.codigo, a.estado, EXISTS (SELECT 1 FROM depreciaciones d WHERE d.activo_id = a.id) AS depreciado FROM activos a WHERE a.compra_id = $1`,
    [compraId],
  );
  const usado = activos.find((a) => a.depreciado || a.estado !== 'en_uso');
  if (usado) throw new ConflictException(`El activo ${usado.codigo} de este documento ya tiene depreciación o baja: no se puede anular el documento`);
  if (activos.length) {
    await pasarAdjuntosDeActivosACompra(q, activos.map((a) => a.id), compraId);
    await borrarCamposDe(q, activos.map((a) => a.id));
    await q(`DELETE FROM activos WHERE compra_id = $1`, [compraId]);
  }
  return activos.length;
}

/**
 * Activo fijo: clases, activos con sus componentes, alta manual, edición, baja y la depreciación mensual (a mano o con
 * el trabajo del día 1). El cálculo está en depreciacion.ts y los asientos en contabilidad/automaticos-activos.ts.
 */
@Injectable()
export class ActivosService implements OnApplicationBootstrap {
  private readonly log = new Logger('ActivoFijo');

  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly trabajos: TrabajosService,
    worker: TrabajosWorker,
  ) {
    // El día 1 de cada mes: la depreciación del mes anterior, en las empresas con activos en uso.
    worker.registrarExterno('activos.depreciacion', async ({ tenantId }) => {
      await this.trabajoDepreciacion(tenantId);
      return { repetirEnSegundos: segundosHasta(proximoDia1()) };
    });
  }

  async onApplicationBootstrap() {
    if (process.env.WORKER_ENABLED === 'false') return;
    try {
      const empresas = await this.db.query<{ id: string }>(`SELECT id FROM tenants`);
      for (const e of empresas) await this.db.tx(e.id, (q) => this.programar(q, e.id));
    } catch (e) {
      this.log.warn(`No se pudo programar la depreciación mensual: ${(e as Error).message}`);
    }
  }

  programar(q: Q, tenantId: string) {
    return this.trabajos.encolar(q, tenantId, { tipo: 'activos.depreciacion', claveUnica: 'activos-depreciacion', ejecutarEn: proximoDia1(), maxIntentos: 20 });
  }

  /**
   * Genera la depreciación del mes anterior si la empresa tiene activos en uso, no está generada y el mes sigue
   * abierto. Es idempotente: si ya está, no hace nada.
   */
  async trabajoDepreciacion(tenantId: string, periodo = periodoAnterior(hoyEnChile().slice(0, 7))) {
    return this.db.tx(tenantId, async (q) => {
      const [hay] = await q(`SELECT 1 FROM activos WHERE estado = 'en_uso' LIMIT 1`);
      if (!hay) return null;
      if (await this.generada(q, periodo)) return null;
      const [p] = await q<{ estado: string }>(`SELECT estado FROM periodos WHERE anio = $1 AND mes = $2`, [Number(periodo.slice(0, 4)), Number(periodo.slice(5, 7))]);
      if (p?.estado === 'cerrado') return null;
      if (!(await calcularPeriodo(q, periodo)).length) return null;
      return this.depreciarEn(q, tenantId, periodo, null, null);
    });
  }

  private tx<T>(s: Sesion, fn: (q: Q) => Promise<T>): Promise<T> {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      return fn(q);
    });
  }

  /* ------------------------------------------------------------------ clases */

  listarClases(s: Sesion) {
    return this.tx(s, async (q) => (await q(`SELECT * FROM clases_activo ORDER BY activa DESC, nombre`)).map(aClase));
  }

  crearClase(s: Sesion, d: z.infer<typeof ClaseSchema>) {
    return this.tx(s, async (q) => {
      const [c] = await q(
        `INSERT INTO clases_activo (tenant_id, codigo, nombre, vida_util_financiera_meses, vida_util_tributaria_meses, valor_residual_pct, activa)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [s.tenantId, d.codigo, d.nombre, d.vidaUtilFinancieraMeses, d.vidaUtilTributariaMeses, d.valorResidualPct, d.activa],
      ).catch((e) => {
        if (e?.code === '23505') throw new ConflictException(`Ya existe una clase de activo con el código ${d.codigo}`);
        throw e;
      });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'clase_activo', entidadId: c.id, accion: 'crear', cambios: d, ip: s.ip });
      return aClase(c);
    });
  }

  actualizarClase(s: Sesion, id: string, d: z.infer<typeof ActualizarClaseSchema>) {
    return this.tx(s, async (q) => {
      const [antes] = await q(`SELECT * FROM clases_activo WHERE id = $1`, [id]);
      if (!antes) throw new NotFoundException('La clase de activo no existe');
      const [c] = await q(
        `UPDATE clases_activo SET codigo = COALESCE($2, codigo), nombre = COALESCE($3, nombre), vida_util_financiera_meses = COALESCE($4, vida_util_financiera_meses),
                vida_util_tributaria_meses = COALESCE($5, vida_util_tributaria_meses), valor_residual_pct = COALESCE($6, valor_residual_pct), activa = COALESCE($7, activa)
          WHERE id = $1 RETURNING *`,
        [id, d.codigo ?? null, d.nombre ?? null, d.vidaUtilFinancieraMeses ?? null, d.vidaUtilTributariaMeses ?? null, d.valorResidualPct ?? null, d.activa ?? null],
      ).catch((e) => {
        if (e?.code === '23505') throw new ConflictException(`Ya existe una clase de activo con el código ${d.codigo}`);
        throw e;
      });
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'clase_activo', entidadId: id, accion: 'editar', cambios: this.auditoria.diferencias(aClase(antes), d), ip: s.ip });
      return aClase(c);
    });
  }

  /* ------------------------------------------------------------------ activos */

  listar(s: Sesion, f: z.infer<typeof ListarActivosSchema>) {
    return this.tx(s, async (q) => {
      const filas = await q(
        `${ACTIVO_SQL}
          WHERE ($1::text IS NULL OR a.estado = $1) AND ($2::uuid IS NULL OR a.clase_id = $2) AND ($3::uuid IS NULL OR a.sucursal_id = $3)
            AND ($4::text IS NULL OR a.descripcion ILIKE '%' || $4 || '%' OR a.codigo ILIKE '%' || $4 || '%')
          ORDER BY a.codigo`,
        [f.estado ?? null, f.claseId ?? null, f.sucursalId ?? null, f.buscar || null],
      );
      return filas.map(aActivo);
    });
  }

  obtener(s: Sesion, id: string) {
    return this.tx(s, (q) => this.fichaEn(q, id));
  }

  private async fichaEn(q: Q, id: string) {
    const [a] = await q(`${ACTIVO_SQL} WHERE a.id = $1`, [id]);
    if (!a) throw new NotFoundException('El activo no existe');
    const componentes = await q(`SELECT * FROM activo_componentes WHERE activo_id = $1 ORDER BY orden, nombre`, [id]);
    const [cargado] = await cargarActivos(q, { ids: [id] });
    const reales = await q<{ periodo: string; componente_id: string | null; libro: 'ifrs' | 'tributario'; monto: string; asiento_id: string | null }>(
      `SELECT d.periodo, d.componente_id, d.libro, d.monto,
              (SELECT x.id FROM asientos x WHERE x.origen = 'depreciacion' AND x.origen_id = d.periodo AND x.vigente AND x.tipo <> 'reversa') AS asiento_id
         FROM depreciaciones d WHERE d.activo_id = $1 ORDER BY d.periodo, d.libro`,
      [id],
    );
    const generados = new Map<string, { ifrs: Record<string, number>; tributario: number }>();
    const asientoDe = new Map<string, string | null>();
    for (const r of reales) {
      const g = generados.get(r.periodo) ?? { ifrs: {}, tributario: 0 };
      if (r.libro === 'tributario') g.tributario += Number(r.monto);
      else if (r.componente_id) g.ifrs[r.componente_id] = (g.ifrs[r.componente_id] ?? 0) + Number(r.monto);
      generados.set(r.periodo, g);
      asientoDe.set(r.periodo, r.asiento_id);
    }
    const tabla = tablaDepreciacion(cargado, generados);
    const depreciaciones = tabla.flatMap((f) =>
      (['ifrs', 'tributario'] as const)
        .filter((libro) => f[libro] > 0)
        .map((libro) => ({ periodo: f.periodo, libro, monto: f[libro], asientoId: f.proyeccion ? null : (asientoDe.get(f.periodo) ?? null), proyeccion: f.proyeccion })),
    );
    return {
      ...aActivo(a),
      fechaBaja: fechaIso(a.fecha_baja_txt),
      motivoBaja: (a.motivo_baja ?? null) as string | null,
      contrapartidaCuentaId: (a.contrapartida_cuenta_id ?? null) as string | null,
      asientoAltaId: (a.asiento_alta_id ?? null) as string | null,
      asientoBajaId: (a.asiento_baja_id ?? null) as string | null,
      componentes: componentes.map((c) => ({
        id: c.id as string, nombre: c.nombre as string, valor: Number(c.valor), vidaUtilFinancieraMeses: Number(c.vida_util_financiera_meses), valorResidual: Number(c.valor_residual),
      })),
      depreciaciones,
      tabla,
    };
  }

  /** Alta manual: con una cuenta de contrapartida genera su asiento; desde una línea de compra no (la compra ya lo cargó). */
  crear(s: Sesion, d: z.infer<typeof ActivoSchema>) {
    return this.tx(s, async (q) => {
      await this.validarUbicacion(q, d.sucursalId, d.centroCostoId ?? null);
      let compraId: string | null = null, linea: number | null = null, cuentaId: string | null = null;
      if ('cuentaId' in d.contrapartida) {
        const [c] = await q<{ imputable: boolean; activa: boolean; codigo: string }>(`SELECT imputable, activa, codigo FROM cuentas WHERE id = $1`, [d.contrapartida.cuentaId]);
        if (!c) throw new BadRequestException('La cuenta de contrapartida no existe');
        if (!c.imputable) throw new BadRequestException(`La cuenta ${c.codigo} agrupa otras cuentas: elige una cuenta imputable`);
        if (!c.activa) throw new BadRequestException(`La cuenta ${c.codigo} está inactiva`);
        cuentaId = d.contrapartida.cuentaId;
      } else {
        const [l] = await q<{ estado: string; clase_activo_id: string | null }>(
          `SELECT c.estado, l.clase_activo_id FROM compra_lineas l JOIN compras c ON c.id = l.compra_id WHERE l.compra_id = $1 AND l.linea = $2`,
          [d.contrapartida.compraId, d.contrapartida.linea],
        );
        if (!l) throw new BadRequestException('Esa línea de compra no existe');
        if (l.estado !== 'aceptada') throw new BadRequestException('La compra no está aceptada: el activo se da de alta al aceptarla');
        if (!l.clase_activo_id) {
          throw new BadRequestException('Esa línea de compra no está clasificada como activo fijo: su asiento cargó otra cuenta. Usa esa cuenta como contrapartida');
        }
        compraId = d.contrapartida.compraId;
        linea = d.contrapartida.linea;
      }
      const id = await crearActivoEn(q, s.tenantId, { ...d, compraId, linea, contrapartidaCuentaId: cuentaId }, s.usuarioId);
      let asientoId: string | null = null;
      if (cuentaId) {
        asientoId = await contabilizar(q, s.tenantId, { tipo: 'alta_activo', id }, s.usuarioId);
        await q(`UPDATE activos SET asiento_alta_id = $2 WHERE id = $1`, [id, asientoId]);
      }
      await this.programar(q, s.tenantId);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'activo', entidadId: id, accion: 'crear',
        cambios: { descripcion: d.descripcion, valor: d.valorCompra, fechaAlta: d.fechaAlta, metodoTributario: d.metodoTributario, contrapartida: d.contrapartida, asientoId }, ip: s.ip,
      });
      return this.fichaEn(q, id);
    });
  }

  private async validarUbicacion(q: Q, sucursalId: string | undefined, centroCostoId: string | null | undefined) {
    if (sucursalId) {
      const [suc] = await q(`SELECT 1 FROM sucursales WHERE id = $1`, [sucursalId]);
      if (!suc) throw new BadRequestException('La sucursal no existe');
    }
    if (centroCostoId) {
      const [cc] = await q<{ activo: boolean }>(`SELECT activo FROM centros_costo WHERE id = $1`, [centroCostoId]);
      if (!cc) throw new BadRequestException('El centro de costo no existe');
      if (!cc.activo) throw new BadRequestException('El centro de costo está inactivo');
    }
  }

  /** Descripción, sucursal y centro de costo siempre; método y componentes solo mientras no tenga depreciaciones. */
  actualizar(s: Sesion, id: string, d: z.infer<typeof ActualizarActivoSchema>) {
    return this.tx(s, async (q) => {
      const [a] = await q(`SELECT a.*, EXISTS (SELECT 1 FROM depreciaciones d WHERE d.activo_id = a.id) AS depreciado FROM activos a WHERE a.id = $1 FOR UPDATE`, [id]);
      if (!a) throw new NotFoundException('El activo no existe');
      if (a.estado !== 'en_uso') throw new ConflictException('El activo está dado de baja: no se modifica');
      if ((d.componentes || d.metodoTributario) && a.depreciado) {
        throw new ConflictException('El activo ya tiene depreciaciones: solo se cambian la descripción, la sucursal y el centro de costo');
      }
      await this.validarUbicacion(q, d.sucursalId, d.centroCostoId);
      if (d.metodoTributario) await exigirMetodo(q, s.tenantId, d.metodoTributario);
      await q(
        `UPDATE activos SET descripcion = COALESCE($2, descripcion), sucursal_id = COALESCE($3, sucursal_id),
                centro_costo_id = CASE WHEN $4 THEN $5::uuid ELSE centro_costo_id END, metodo_tributario = COALESCE($6, metodo_tributario)
          WHERE id = $1`,
        [id, d.descripcion ?? null, d.sucursalId ?? null, d.centroCostoId !== undefined, d.centroCostoId ?? null, d.metodoTributario ?? null],
      );
      if (d.componentes) {
        const [clase] = await q(`SELECT * FROM clases_activo WHERE id = $1`, [a.clase_id]);
        await guardarComponentes(q, s.tenantId, id, { descripcion: a.descripcion, valorCompra: Number(a.valor_compra), componentes: d.componentes }, clase);
      }
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'activo', entidadId: id, accion: 'editar', cambios: d, ip: s.ip });
      return this.fichaEn(q, id);
    });
  }

  /** Baja: no se deprecia en el mes de la baja ni después; el asiento lleva la pérdida por el valor libro de cada libro. */
  baja(s: Sesion, id: string, d: z.infer<typeof BajaSchema>) {
    return this.tx(s, async (q) => {
      const [a] = await q<{ estado: string; fecha_alta: string; codigo: string }>(`SELECT estado, fecha_alta::text AS fecha_alta, codigo FROM activos WHERE id = $1 FOR UPDATE`, [id]);
      if (!a) throw new NotFoundException('El activo no existe');
      if (a.estado !== 'en_uso') throw new ConflictException(`El activo ${a.codigo} ya está dado de baja`);
      if (d.fecha < a.fecha_alta) throw new BadRequestException('La baja no puede ser anterior al alta del activo');
      if (d.fecha > hoyEnChile()) throw new BadRequestException('La fecha de baja no puede ser futura');
      const [posterior] = await q<{ periodo: string }>(`SELECT periodo FROM depreciaciones WHERE activo_id = $1 AND periodo >= $2 ORDER BY periodo LIMIT 1`, [id, d.fecha.slice(0, 7)]);
      if (posterior) {
        throw new ConflictException(`El activo ya tiene depreciación de ${mesTexto(posterior.periodo)}: la baja debe ser posterior a ese mes`);
      }
      await q(`UPDATE activos SET estado = 'dado_de_baja', fecha_baja = $2, motivo_baja = $3 WHERE id = $1`, [id, d.fecha, d.motivo]);
      const asientoId = await contabilizar(q, s.tenantId, { tipo: 'baja_activo', id }, s.usuarioId);
      await q(`UPDATE activos SET asiento_baja_id = $2 WHERE id = $1`, [id, asientoId]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'activo', entidadId: id, accion: 'baja', cambios: { ...d, asientoId }, ip: s.ip });
      return this.fichaEn(q, id);
    });
  }

  /* ------------------------------------------------------------------ depreciación */

  private async generada(q: Q, periodo: string) {
    const [a] = await q<{ id: string }>(`SELECT id FROM asientos WHERE origen = 'depreciacion' AND origen_id = $1 AND vigente AND tipo <> 'reversa'`, [periodo]);
    return a?.id ?? null;
  }

  depreciar(s: Sesion, d: z.infer<typeof DepreciarSchema>) {
    if (mesAbsoluto(d.periodo) > mesAbsoluto(hoyEnChile())) throw new BadRequestException('No se deprecia un mes que todavía no empieza');
    return this.tx(s, async (q) => {
      const r = await this.depreciarEn(q, s.tenantId, d.periodo, s.usuarioId, s.ip);
      await this.programar(q, s.tenantId);
      return r;
    });
  }

  /** Guarda las filas del mes y genera un asiento con todas (409 si ya está generada o no hay nada que depreciar). */
  private async depreciarEn(q: Q, tenantId: string, periodo: string, usuarioId: string | null, ip: string | null | undefined) {
    if (await this.generada(q, periodo)) throw new ConflictException(`La depreciación de ${mesTexto(periodo)} ya está generada`);
    // Filas de un mes cuyo asiento se reversó: se calculan de nuevo.
    await q(`DELETE FROM depreciaciones WHERE periodo = $1`, [periodo]);
    const cuotas = await calcularPeriodo(q, periodo);
    if (!cuotas.length) throw new ConflictException(`No hay activos que depreciar en ${mesTexto(periodo)}`);
    const filas = cuotas.flatMap((c) => [
      ...c.cuota.ifrs.filter((x) => x.monto > 0).map((x) => ({ activo_id: c.activo.id, componente_id: x.componenteId, libro: 'ifrs', monto: x.monto })),
      ...(c.tributario > 0 ? [{ activo_id: c.activo.id, componente_id: null, libro: 'tributario', monto: c.tributario }] : []),
    ]);
    await q(
      `INSERT INTO depreciaciones (tenant_id, activo_id, componente_id, periodo, libro, monto)
       SELECT $1, x.activo_id, x.componente_id, $2, x.libro, x.monto FROM jsonb_to_recordset($3::jsonb) AS x(activo_id uuid, componente_id uuid, libro text, monto bigint)`,
      [tenantId, periodo, JSON.stringify(filas)],
    );
    const asientoId = await contabilizar(q, tenantId, { tipo: 'depreciacion', id: periodo }, usuarioId);
    await q(`UPDATE depreciaciones SET asiento_id = $2 WHERE periodo = $1`, [periodo, asientoId]);
    const resumen = {
      periodo,
      asientoId,
      activos: cuotas.length,
      totalIfrs: cuotas.reduce((t, c) => t + c.ifrs, 0),
      totalTributario: cuotas.reduce((t, c) => t + c.tributario, 0),
    };
    await this.auditoria.registrar(q, { tenantId, actorId: usuarioId, entidad: 'depreciacion', entidadId: asientoId, accion: 'generar', cambios: resumen, ip: ip ?? undefined });
    return resumen;
  }
}
