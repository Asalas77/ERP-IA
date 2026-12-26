import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { cargarActivos } from '../activos/calculo';
import { finDeMes, mesAbsoluto, tablaDepreciacion } from '../activos/depreciacion';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { Contexto } from '../contabilidad/automaticos';
import { politicaVigente } from '../contabilidad/estados.service';
import { periodoCerrado, registrarAsiento, reversarAsiento } from '../contabilidad/motor';
import { asegurarPlan } from '../contabilidad/plan';
import {
  ComponenteEnFecha, ComponenteRevisado, INDICIOS_DETERIORO, repartir, repartoResultadoSuperavit, saldosDe, TipoRevision, topeReversion, valorEnUso,
} from './revisiones';
import { pesos } from '../comun/pesos';

const Fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  .refine((f) => !Number.isNaN(Date.parse(`${f}T00:00:00Z`)), 'La fecha no es válida');
const Monto = z.number().int('Los montos son pesos enteros').min(0).max(1e13);
const Nivel = z.union([z.literal(1), z.literal(2), z.literal(3)]);
const Texto = (max: number) => z.string().trim().max(max).nullish();

/** `fecha`: cualquier día del mes; la revisión queda al último día de ese mes. */
export const DeterioroSchema = z.object({
  fecha: Fecha,
  indicios: z.array(z.string().trim().min(2).max(300)).max(30).default([]),
  valorRazonableMenosCostos: Monto.nullish(),
  /** Valor en uso ya calculado; si no viene, se calcula con `flujos` y `tasaDescuento`. */
  valorEnUso: Monto.nullish(),
  flujos: z.array(z.object({ anio: z.number().int().min(1).max(100), monto: z.number().int().min(-1e13).max(1e13) })).min(1).max(100).nullish(),
  /** Porcentaje anual (10 = 10 %). */
  tasaDescuento: z.number().gt(-100).lt(1000).nullish(),
  nivel: Nivel.nullish(),
  fuente: Texto(200),
  observacion: Texto(1000),
});

export const RevaluacionSchema = z.object({
  fecha: Fecha,
  valorRazonable: Monto,
  nivel: Nivel,
  fuente: z.string().trim().min(2).max(200),
  observacion: Texto(1000),
});

export const VidaUtilSchema = z.object({
  fecha: Fecha,
  componentes: z
    .array(z.object({ componenteId: z.string().uuid(), mesesRestantes: z.number().int('Indica meses enteros').min(1).max(1200), valorResidual: Monto }))
    .min(1)
    .max(50),
  observacion: Texto(1000),
});

const mesTexto = (periodo: string) => `${periodo.slice(5, 7)}-${periodo.slice(0, 4)}`;
const POR_VALIDAR = 'Las reglas de deterioro, revaluación y vida útil están por validar con el contador';
const GLOSA: Record<TipoRevision, string> = { deterioro: 'Deterioro', reversion: 'Reversión de deterioro', revaluacion: 'Revaluación', vida_util: 'Revisión de vida útil' };

interface FilaRevision {
  id: string;
  activo_id: string;
  tipo: TipoRevision;
  fecha_txt: string;
  valor_libros_antes: string;
  valor_nuevo: string;
  componentes: ComponenteRevisado[];
  indicios: string[];
  valor_razonable_menos_costos: string | null;
  valor_en_uso: string | null;
  flujos: { anio: number; monto: number }[] | null;
  tasa_descuento: string | null;
  nivel_valor_razonable: number | null;
  fuente: string | null;
  observacion: string | null;
  a_resultado: string;
  a_superavit: string;
  asiento_id: string | null;
  asiento_numero: number | null;
  asiento_anio: number | null;
  anulada: boolean;
  creado_por_nombre: string | null;
  creado_en: Date | string;
}

/** Lo que se necesita de un activo para revisarlo. */
interface Ficha {
  activo: { id: string; codigo: string; descripcion: string; estado: string; fechaAlta: string; valor: number; centroCostoId: string | null; sucursalId: string };
  componentes: { id: string; nombre: string; valor: number; vida: number; residual: number }[];
  depreciaciones: { componenteId: string; periodo: string; monto: number }[];
  revisiones: FilaRevision[];
}

const n = (v: string | number | null) => (v === null ? null : Number(v));
const diferencia = (r: FilaRevision) => Number(r.valor_nuevo) - Number(r.valor_libros_antes);
/** La revisión cambia la depreciación (una prueba de deterioro sin pérdida no). */
const cambiaDepreciacion = (r: FilaRevision) => r.tipo === 'vida_util' || diferencia(r) !== 0;

/**
 * Revisiones de los activos fijos (hito C9.3): pruebas de deterioro y su reversión, revaluaciones y revisiones de vida
 * útil y valor residual. Los asientos van solo al libro IFRS; la depreciación IFRS de los meses siguientes parte de la
 * última revisión vigente (activos/depreciacion.ts).
 */
@Injectable()
export class RevisionesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  private tx<T>(s: Sesion, fn: (q: Q) => Promise<T>): Promise<T> {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      return fn(q);
    });
  }

  /* ------------------------------------------------------------------ datos */

  private async ficha(q: Q, activoId: string, bloquear = false): Promise<Ficha> {
    const [a] = await q<{ id: string; codigo: string; descripcion: string; estado: string; alta: string; valor_compra: string; centro_costo_id: string | null; sucursal_id: string }>(
      `SELECT id, codigo, descripcion, estado, fecha_alta::text AS alta, valor_compra, centro_costo_id, sucursal_id FROM activos WHERE id = $1 ${bloquear ? 'FOR UPDATE' : ''}`,
      [activoId],
    );
    if (!a) throw new NotFoundException('El activo no existe');
    const componentes = await q<{ id: string; nombre: string; valor: string; vida_util_financiera_meses: number; valor_residual: string }>(
      `SELECT id, nombre, valor, vida_util_financiera_meses, valor_residual FROM activo_componentes WHERE activo_id = $1 ORDER BY orden, nombre`,
      [activoId],
    );
    const depreciaciones = await q<{ componente_id: string; periodo: string; monto: string }>(
      `SELECT componente_id, periodo, monto FROM depreciaciones WHERE activo_id = $1 AND libro = 'ifrs'`,
      [activoId],
    );
    const revisiones = await q<FilaRevision>(
      `SELECT r.*, r.fecha::text AS fecha_txt, x.numero AS asiento_numero, x.anio AS asiento_anio, u.nombre AS creado_por_nombre
         FROM activo_revisiones r LEFT JOIN asientos x ON x.id = r.asiento_id LEFT JOIN usuarios u ON u.id = r.creado_por
        WHERE r.activo_id = $1 ORDER BY r.fecha, r.creado_en`,
      [activoId],
    );
    return {
      activo: {
        id: a.id, codigo: a.codigo, descripcion: a.descripcion, estado: a.estado, fechaAlta: fechaIso(a.alta)!, valor: Number(a.valor_compra), centroCostoId: a.centro_costo_id,
        sucursalId: a.sucursal_id,
      },
      componentes: componentes.map((c) => ({ id: c.id, nombre: c.nombre, valor: Number(c.valor), vida: Number(c.vida_util_financiera_meses), residual: Number(c.valor_residual) })),
      depreciaciones: depreciaciones.map((d) => ({ componenteId: d.componente_id, periodo: d.periodo, monto: Number(d.monto) })),
      revisiones,
    };
  }

  /**
   * Cada componente al fin del mes `periodo` (después de su depreciación): valor libros IFRS, meses que le quedan y
   * residual, desde la última revisión que cambió la depreciación (o desde el alta).
   */
  private componentesEn(f: Ficha, periodo: string): ComponenteEnFecha[] {
    const base = f.revisiones.filter((r) => !r.anulada && cambiaDepreciacion(r)).at(-1);
    const basePeriodo = base?.fecha_txt.slice(0, 7);
    const mes = mesAbsoluto(periodo);
    const alta = mesAbsoluto(f.activo.fechaAlta);
    return f.componentes.map((c) => {
      const b = base?.componentes.find((x) => x.id === c.id);
      const depreciado = f.depreciaciones
        .filter((d) => d.componenteId === c.id && d.periodo <= periodo && (!b || d.periodo > basePeriodo!))
        .reduce((t, d) => t + d.monto, 0);
      if (b) {
        return {
          id: c.id, nombre: c.nombre, libros: Number(b.valorNuevo) - depreciado, mesesRestantes: Math.max(0, Number(b.mesesRestantes) - (mes - mesAbsoluto(basePeriodo!))),
          valorResidual: Number(b.valorResidual),
        };
      }
      return { id: c.id, nombre: c.nombre, libros: c.valor - depreciado, mesesRestantes: Math.max(0, c.vida - Math.max(0, mes - alta)), valorResidual: c.residual };
    });
  }

  private saldos(f: Ficha) {
    return saldosDe(f.revisiones.filter((r) => !r.anulada).map((r) => ({ tipo: r.tipo, diferencia: diferencia(r), aResultado: Number(r.a_resultado), aSuperavit: Number(r.a_superavit) })));
  }

  /** La última revisión vigente del activo (la única que se puede anular). */
  private ultima(f: Ficha) {
    return f.revisiones.filter((r) => !r.anulada).at(-1) ?? null;
  }

  private posteriores(f: Ficha, periodo: string) {
    return f.depreciaciones.filter((d) => d.periodo > periodo).map((d) => d.periodo).sort();
  }

  private async aRevision(q: Q, f: Ficha, r: FilaRevision, ultimaId: string | null) {
    const periodo = r.fecha_txt.slice(0, 7);
    const vrmc = n(r.valor_razonable_menos_costos), vu = n(r.valor_en_uso);
    const anulable = !r.anulada && r.id === ultimaId && !(await periodoCerrado(q, r.fecha_txt)) && !this.posteriores(f, periodo).length;
    return {
      id: r.id,
      tipo: r.tipo,
      fecha: r.fecha_txt,
      valorLibrosAntes: Number(r.valor_libros_antes),
      valorNuevo: Number(r.valor_nuevo),
      diferencia: diferencia(r),
      componentes: r.componentes.map((c) => ({
        componenteId: c.id, nombre: c.nombre, librosAntes: Number(c.librosAntes), valorNuevo: Number(c.valorNuevo), mesesRestantes: Number(c.mesesRestantes),
        valorResidual: Number(c.valorResidual),
      })),
      indicios: r.indicios ?? [],
      valorRazonableMenosCostos: vrmc,
      valorEnUso: vu,
      importeRecuperable: vrmc === null && vu === null ? null : Math.max(vrmc ?? -Infinity, vu ?? -Infinity),
      flujos: r.flujos,
      tasaDescuento: n(r.tasa_descuento),
      nivelValorRazonable: (r.nivel_valor_razonable ?? null) as 1 | 2 | 3 | null,
      fuente: r.fuente,
      observacion: r.observacion,
      aResultado: Number(r.a_resultado),
      aSuperavit: Number(r.a_superavit),
      asiento: r.asiento_id ? { id: r.asiento_id, numero: Number(r.asiento_numero), anio: Number(r.asiento_anio) } : null,
      anulada: r.anulada,
      anulable,
      creadoPor: r.creado_por_nombre,
      creadoEn: new Date(r.creado_en).toISOString(),
    };
  }

  /** `RevisionesActivo`: el historial con los saldos del activo. */
  private async estadoEn(q: Q, tenantId: string, activoId: string) {
    const f = await this.ficha(q, activoId);
    const hoy = hoyEnChile();
    const politica = await politicaVigente(q, tenantId, hoy);
    const s = this.saldos(f);
    const ultima = this.ultima(f);
    const revisiones = [];
    for (const r of [...f.revisiones].reverse()) revisiones.push(await this.aRevision(q, f, r, ultima?.id ?? null));
    const depreciado = f.depreciaciones.reduce((t, d) => t + d.monto, 0);
    const ajustes = f.revisiones.filter((r) => !r.anulada).reduce((t, r) => t + diferencia(r), 0);
    const advertencias = [POR_VALIDAR];
    if (politica.modeloPpe === 'revaluacion') {
      advertencias.push('El impuesto diferido de una revaluación debería ir a otros resultados integrales: el ajuste de impuestos diferidos lo lleva a resultado');
    }
    if (f.revisiones.some((r) => !r.anulada && r.tipo === 'reversion')) {
      advertencias.push('El tope de cada reversión descuenta, en línea recta por componente, la depreciación que el activo habría tenido sin el deterioro');
    }
    return {
      activoId,
      modeloPpe: politica.modeloPpe,
      valorLibrosIfrs: f.activo.estado === 'en_uso' ? f.activo.valor - depreciado + ajustes : 0,
      deterioroAcumulado: s.deterioroAcumulado,
      superavit: s.superavit,
      revisiones,
      indiciosSugeridos: INDICIOS_DETERIORO,
      advertencias,
    };
  }

  listar(s: Sesion, activoId: string) {
    return this.tx(s, (q) => this.estadoEn(q, s.tenantId, activoId));
  }

  /* ------------------------------------------------------------------ escritura */

  /**
   * Revisa que se pueda registrar una revisión al fin del mes de `fecha` y devuelve la ficha bloqueada, el período y la
   * fecha de fin de mes. El valor libros es el del fin de mes después de su depreciación: si falta generar la de ese
   * mes (o una anterior), se pide primero.
   */
  private async preparar(q: Q, activoId: string, fecha: string) {
    const f = await this.ficha(q, activoId, true);
    if (f.activo.estado !== 'en_uso') throw new ConflictException(`El activo ${f.activo.codigo} está dado de baja: no se revisa`);
    const periodo = fecha.slice(0, 7);
    const fin = finDeMes(periodo);
    if (periodo < f.activo.fechaAlta.slice(0, 7)) throw new BadRequestException('La revisión no puede ser anterior al alta del activo');
    if (periodo > hoyEnChile().slice(0, 7)) throw new BadRequestException('No se revisa un mes que todavía no empieza');
    const ultima = this.ultima(f);
    if (ultima && ultima.fecha_txt > fin) {
      throw new ConflictException(`El activo ya tiene una revisión al ${ultima.fecha_txt}: la nueva debe ser de ese mes o posterior`);
    }
    const posteriores = this.posteriores(f, periodo);
    if (posteriores.length) {
      throw new ConflictException(`El activo ya tiene depreciación IFRS de ${mesTexto(posteriores[0])}: reversa la depreciación posterior primero`);
    }
    if (await periodoCerrado(q, fin)) throw new ConflictException(`El período ${mesTexto(periodo)} está cerrado: reábrelo para registrar la revisión`);
    // Meses hasta el de la revisión que deberían tener depreciación y no la tienen generada.
    const [cargado] = await cargarActivos(q, { ids: [activoId] });
    const generados = new Map<string, { ifrs: Record<string, number>; tributario: number }>();
    for (const d of f.depreciaciones) {
      const g = generados.get(d.periodo) ?? { ifrs: {}, tributario: 0 };
      g.ifrs[d.componenteId] = (g.ifrs[d.componenteId] ?? 0) + d.monto;
      generados.set(d.periodo, g);
    }
    const pendiente = tablaDepreciacion(cargado, generados).find((x) => x.proyeccion && x.periodo <= periodo && x.ifrs > 0);
    if (pendiente) {
      throw new ConflictException(`Genera primero la depreciación de ${mesTexto(pendiente.periodo)}: la revisión usa el valor libros después de la depreciación del mes`);
    }
    return { f, periodo, fin };
  }

  /** Guarda la revisión y, si cambia el valor, su asiento IFRS. */
  private async guardar(
    q: Q,
    s: Sesion,
    f: Ficha,
    d: {
      tipo: TipoRevision; fecha: string; componentes: ComponenteRevisado[]; aResultado: number; aSuperavit: number; indicios?: string[]; vrmc?: number | null; vu?: number | null;
      flujos?: { anio: number; monto: number }[] | null; tasa?: number | null; nivel?: number | null; fuente?: string | null; observacion?: string | null;
    },
  ) {
    const antes = d.componentes.reduce((t, c) => t + c.librosAntes, 0);
    const nuevo = d.componentes.reduce((t, c) => t + c.valorNuevo, 0);
    const [r] = await q<{ id: string }>(
      `INSERT INTO activo_revisiones (tenant_id, activo_id, tipo, fecha, valor_libros_antes, valor_nuevo, componentes, indicios, valor_razonable_menos_costos, valor_en_uso,
                                      flujos, tasa_descuento, nivel_valor_razonable, fuente, observacion, a_resultado, a_superavit, creado_por)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id`,
      [
        s.tenantId, f.activo.id, d.tipo, d.fecha, antes, nuevo, JSON.stringify(d.componentes), d.indicios ?? [], d.vrmc ?? null, d.vu ?? null,
        d.flujos ? JSON.stringify(d.flujos) : null, d.tasa ?? null, d.nivel ?? null, d.fuente || null, d.observacion || null, d.aResultado, d.aSuperavit, s.usuarioId,
      ],
    );
    let asientoId: string | null = null;
    const dif = nuevo - antes;
    if (dif !== 0) {
      const ctx = new Contexto(q, s.tenantId);
      const p = ctx.partida();
      const centroCostoId = f.activo.centroCostoId ?? (await ctx.centroDeSucursal(f.activo.sucursalId));
      const ifrs = { libro: 'ifrs' as const };
      // El activo: la complementaria de deterioro o la cuenta de revaluación (un monto negativo va al haber).
      await p.debe(d.tipo === 'revaluacion' ? 'revaluacion_ppe' : 'deterioro_acumulado_ppe', dif, ifrs);
      await p.haber('superavit_revaluacion', d.aSuperavit, ifrs);
      if (d.aResultado > 0) await p.haber('reversion_deterioro_activos', d.aResultado, { ...ifrs, centroCostoId });
      if (d.aResultado < 0) await p.debe('perdida_deterioro_activos', -d.aResultado, { ...ifrs, centroCostoId });
      asientoId = await registrarAsiento(
        q,
        s.tenantId,
        {
          fecha: d.fecha, tipo: 'ajuste', origen: 'revision_activo', origenId: r.id,
          glosa: `${GLOSA[d.tipo]} del activo ${f.activo.codigo}: ${f.activo.descripcion}`, lineas: p.resultado(), creadoPor: s.usuarioId,
        },
        { automatico: true },
      );
      await q(`UPDATE activo_revisiones SET asiento_id = $2 WHERE id = $1`, [r.id, asientoId]);
    }
    await this.auditoria.registrar(q, {
      tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'activo_revision', entidadId: r.id, accion: 'crear',
      cambios: { activoId: f.activo.id, tipo: d.tipo, fecha: d.fecha, valorLibrosAntes: antes, valorNuevo: nuevo, aResultado: d.aResultado, aSuperavit: d.aSuperavit, asientoId }, ip: s.ip,
    });
    return this.estadoEn(q, s.tenantId, f.activo.id);
  }

  /**
   * Prueba de deterioro: importe recuperable = máx(valor razonable menos costos de venta, valor en uso). Si es menor que
   * el valor libros, la diferencia es la pérdida; si es mayor y el activo tiene deterioro acumulado, se revierte hasta el
   * tope; si no, la prueba queda guardada sin asiento («no hay deterioro»).
   */
  deterioro(s: Sesion, activoId: string, d: z.infer<typeof DeterioroSchema>) {
    return this.tx(s, async (q) => {
      if (d.flujos?.length && (d.tasaDescuento === null || d.tasaDescuento === undefined)) throw new BadRequestException('Indica la tasa de descuento de los flujos');
      const vu = d.valorEnUso ?? (d.flujos?.length ? valorEnUso(d.flujos, d.tasaDescuento!) : null);
      const vrmc = d.valorRazonableMenosCostos ?? null;
      if (vu === null && vrmc === null) {
        throw new BadRequestException('Indica el valor razonable menos los costos de venta, el valor en uso o los flujos con su tasa para calcularlo');
      }
      const { f, fin, periodo } = await this.preparar(q, activoId, d.fecha);
      const componentes = this.componentesEn(f, periodo);
      const libros = componentes.reduce((t, c) => t + c.libros, 0);
      const recuperable = Math.max(vrmc ?? -Infinity, vu ?? -Infinity);
      const saldos = this.saldos(f);
      let tipo: TipoRevision = 'deterioro';
      let dif = 0;
      if (recuperable < libros) {
        dif = recuperable - libros;
      } else if (recuperable > libros && saldos.deterioroAcumulado > 0) {
        const deterioros = f.revisiones
          .filter((r) => !r.anulada && r.tipo === 'deterioro' && diferencia(r) < 0)
          .map((r) => ({ mes: mesAbsoluto(r.fecha_txt), componentes: r.componentes.map((c) => ({ librosAntes: Number(c.librosAntes), valorNuevo: Number(c.valorNuevo), mesesRestantes: Number(c.mesesRestantes) })) }));
        const revertido = f.revisiones.filter((r) => !r.anulada && r.tipo === 'reversion').reduce((t, r) => t + diferencia(r), 0);
        const tope = Math.min(saldos.deterioroAcumulado, topeReversion(deterioros, revertido, mesAbsoluto(periodo)));
        dif = Math.min(recuperable - libros, tope);
        if (dif > 0) tipo = 'reversion';
        else dif = 0;
      }
      const reparto = repartoResultadoSuperavit(dif, saldos);
      return this.guardar(q, s, f, {
        tipo, fecha: fin, componentes: repartir(componentes, dif), ...reparto, indicios: d.indicios, vrmc, vu, flujos: d.flujos ?? null, tasa: d.tasaDescuento ?? null,
        nivel: d.nivel ?? null, fuente: d.fuente, observacion: d.observacion,
      });
    });
  }

  /** Revaluación (solo con el modelo de revaluación en la política vigente a la fecha). */
  revaluacion(s: Sesion, activoId: string, d: z.infer<typeof RevaluacionSchema>) {
    return this.tx(s, async (q) => {
      const fin = finDeMes(d.fecha.slice(0, 7));
      const politica = await politicaVigente(q, s.tenantId, fin);
      if (politica.modeloPpe !== 'revaluacion') {
        throw new BadRequestException('La política contable vigente usa el modelo del costo: la revaluación solo se registra con el modelo de revaluación');
      }
      const { f, periodo } = await this.preparar(q, activoId, d.fecha);
      const componentes = this.componentesEn(f, periodo);
      const libros = componentes.reduce((t, c) => t + c.libros, 0);
      const dif = d.valorRazonable - libros;
      if (dif === 0) throw new BadRequestException(`El valor razonable es igual al valor libros (${pesos(libros)}): no hay nada que revaluar`);
      return this.guardar(q, s, f, {
        tipo: 'revaluacion', fecha: fin, componentes: repartir(componentes, dif), ...repartoResultadoSuperavit(dif, this.saldos(f)), vrmc: null, vu: null,
        nivel: d.nivel, fuente: d.fuente, observacion: d.observacion,
      });
    });
  }

  /** Cambio de estimación de vida útil y valor residual: sin asiento, cambia la depreciación desde el mes siguiente. */
  vidaUtil(s: Sesion, activoId: string, d: z.infer<typeof VidaUtilSchema>) {
    return this.tx(s, async (q) => {
      const { f, fin, periodo } = await this.preparar(q, activoId, d.fecha);
      const componentes = this.componentesEn(f, periodo);
      const pedidos = new Map(d.componentes.map((c) => [c.componenteId, c]));
      if (pedidos.size !== d.componentes.length) throw new BadRequestException('Un componente viene repetido');
      for (const id of pedidos.keys()) if (!componentes.some((c) => c.id === id)) throw new BadRequestException('Uno de los componentes no es de este activo');
      const revisados: ComponenteRevisado[] = componentes.map((c) => {
        const p = pedidos.get(c.id);
        if (p && p.valorResidual > c.libros) {
          throw new BadRequestException(`El valor residual de ${c.nombre} (${pesos(p.valorResidual)}) supera su valor libros (${pesos(c.libros)})`);
        }
        return { id: c.id, nombre: c.nombre, librosAntes: c.libros, valorNuevo: c.libros, mesesRestantes: p?.mesesRestantes ?? c.mesesRestantes, valorResidual: p?.valorResidual ?? c.valorResidual };
      });
      return this.guardar(q, s, f, { tipo: 'vida_util', fecha: fin, componentes: revisados, aResultado: 0, aSuperavit: 0, observacion: d.observacion });
    });
  }

  /** Anula la última revisión vigente del activo: reversa su asiento (con su período abierto y sin depreciación posterior). */
  anular(s: Sesion, revisionId: string) {
    return this.tx(s, async (q) => {
      const [r] = await q<{ activo_id: string }>(`SELECT activo_id FROM activo_revisiones WHERE id = $1`, [revisionId]);
      if (!r) throw new NotFoundException('La revisión no existe');
      const f = await this.ficha(q, r.activo_id, true);
      const rev = f.revisiones.find((x) => x.id === revisionId)!;
      if (rev.anulada) throw new ConflictException('La revisión ya está anulada');
      if (this.ultima(f)?.id !== revisionId) throw new ConflictException('Solo se anula la última revisión vigente del activo');
      if (await periodoCerrado(q, rev.fecha_txt)) throw new ConflictException(`El período ${mesTexto(rev.fecha_txt)} está cerrado: reábrelo para anular la revisión`);
      const posteriores = this.posteriores(f, rev.fecha_txt.slice(0, 7));
      if (posteriores.length) throw new ConflictException(`El activo ya tiene depreciación IFRS de ${mesTexto(posteriores[0])}: reversa la depreciación posterior primero`);
      let reversaId: string | null = null;
      if (rev.asiento_id) {
        const [a] = await q<{ vigente: boolean }>(`SELECT vigente FROM asientos WHERE id = $1`, [rev.asiento_id]);
        if (a?.vigente) {
          reversaId = await reversarAsiento(q, s.tenantId, rev.asiento_id, { glosa: `Anula: ${GLOSA[rev.tipo].toLowerCase()} del activo ${f.activo.codigo}`, creadoPor: s.usuarioId });
        }
      }
      await q(`UPDATE activo_revisiones SET anulada = true, anulada_por = $2, anulada_en = now() WHERE id = $1`, [revisionId, s.usuarioId]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'activo_revision', entidadId: revisionId, accion: 'anular', cambios: { activoId: f.activo.id, reversaId }, ip: s.ip,
      });
      return this.estadoEn(q, s.tenantId, f.activo.id);
    });
  }
}
