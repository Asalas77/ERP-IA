import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizarRut } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { cargarSesion } from '../comun/sesion';
import { haceUnAnio } from '../contabilidad/estados.service';
import { asegurarPlan } from '../contabilidad/plan';
import { fechaTexto, mensajeFalta } from '../monedas/tipos-cambio';
import { tienePermiso } from '../permisos/catalogo';
import {
  ADVERTENCIA_GENERAL, Ajuste, consolidarCorte, EmpresaCorte, EntradaCorte, FILA_ASOCIADAS, FILA_DIFERENCIA_CONVERSION, FILA_NO_CONTROLADORAS, FilaDef,
  FILAS_RESULTADOS, FILAS_SITUACION, LineaAjuste, MonedaGrupo, redondeador, ResultadoCorte, revisarEliminacionManual, TiposEmpresa, Valores,
} from './calculo';
import { patrimonioInicio, saldoCuentaAl, saldosConRuts, tipoCambioEn, tiposCambioCorte, transaccionesConRuts, valoresEmpresa } from './datos';

/** Empresas de un grupo como máximo (además de la matriz). */
export const MAX_MIEMBROS = 20;

const Fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  .refine((f) => !Number.isNaN(Date.parse(`${f}T00:00:00Z`)), 'La fecha no es válida');
const Moneda = z.enum(['CLP', 'USD', 'EUR']);

export const GrupoSchema = z.object({
  nombre: z.string().trim().min(2).max(100),
  /** Moneda de presentación del grupo. */
  moneda: Moneda.default('CLP'),
});

const MiembroSchema = z
  .object({
    empresaId: z.string().uuid(),
    tipo: z.enum(['filial', 'asociada']),
    /** Porcentaje de participación: filial, más de 50; asociada, de 20 a 50. */
    participacion: z.number().gt(0).max(100),
    /** Fecha de adquisición o de inicio del control. */
    desde: Fecha,
    /** Cuenta imputable de activo de la matriz donde está registrada la inversión. */
    cuentaInversionId: z.string().uuid().nullish(),
    /** Tipo de cambio para convertir el capital de esa empresa (si falta, el de `desde`). */
    tipoCambioHistorico: z.number().positive().max(1e9).nullish(),
  })
  .superRefine((m, ctx) => {
    if (m.tipo === 'filial' && m.participacion <= 50) ctx.addIssue({ code: 'custom', path: ['participacion'], message: 'Una filial tiene más del 50 % de participación' });
    if (m.tipo === 'asociada' && (m.participacion < 20 || m.participacion > 50)) {
      ctx.addIssue({ code: 'custom', path: ['participacion'], message: 'Una asociada tiene entre el 20 % y el 50 % de participación' });
    }
  });
const ListaMiembros = z
  .array(MiembroSchema)
  .max(MAX_MIEMBROS, `Un grupo tiene como máximo ${MAX_MIEMBROS} empresas además de la matriz`)
  .superRefine((xs, ctx) => {
    const vistos = new Set<string>();
    xs.forEach((m, i) => {
      if (vistos.has(m.empresaId)) ctx.addIssue({ code: 'custom', path: [i, 'empresaId'], message: 'Una empresa aparece dos veces en el grupo' });
      vistos.add(m.empresaId);
    });
  });
/** La lista completa de miembros (reemplaza la anterior), o `{ miembros }`. */
export const MiembrosSchema = z.union([ListaMiembros, z.object({ miembros: ListaMiembros })]);

export const EstadosConsolidadosSchema = z.object({
  hasta: Fecha.optional(),
  comparativo: z.enum(['si', 'no']).default('si'),
});
export const IntercompaniaSchema = z.object({ hasta: Fecha.optional() });

export const EliminacionSchema = z.object({
  anio: z.number().int().min(2000).max(2100),
  glosa: z.string().trim().min(2).max(200),
  motivo: z.string().trim().min(5).max(300),
  /** Líneas EEFF (sf_* o rf_*) en la moneda del grupo; deben cuadrar. */
  lineas: z
    .array(z.object({ linea: z.string().trim().min(1).max(60), debe: z.number().min(0).max(1e13).default(0), haber: z.number().min(0).max(1e13).default(0) }))
    .min(2, 'Una eliminación tiene al menos dos líneas')
    .max(50),
});

interface Par {
  actual: number;
  anterior: number;
}

interface InfoEmpresa {
  empresaId: string;
  nombre: string;
  rut: string;
  rutNumero: number;
  /** Tiene membresía activa en una empresa no suspendida. */
  miembro: boolean;
  /** Además, su rol tiene consolidacion.ver. */
  accesible: boolean;
}

interface FilaMiembro {
  id: string;
  empresa_id: string;
  tipo: 'filial' | 'asociada';
  participacion: string;
  desde: Date | string;
  cuenta_inversion_id: string | null;
  tipo_cambio_historico: string | null;
  cuenta_codigo: string | null;
  cuenta_nombre: string | null;
}

interface MiembroCalculo {
  empresaId: string;
  tipo: 'filial' | 'asociada';
  participacion: number;
  desde: string;
  cuentaInversionId: string | null;
  tipoCambioHistorico: number | null;
}

const aEliminacion = (e: Record<string, any>) => ({
  id: e.id as string,
  anio: Number(e.anio),
  glosa: e.glosa as string,
  motivo: e.motivo as string,
  lineas: (e.lineas as LineaAjuste[]).map((l) => ({ linea: l.linea, debe: Number(l.debe), haber: Number(l.haber) })),
  creadoPor: (e.creado_por_nombre as string | null) ?? null,
  creadoEn: new Date(e.creado_en).toISOString(),
});

const unicos = (xs: string[]) => [...new Set(xs)];

/**
 * Consolidación de grupos de empresas (hito C9.2). El grupo vive en la empresa matriz (la activa de la sesión); cada
 * empresa del grupo se lee en su propia transacción, con su RLS, y solo si la persona tiene membresía activa y
 * `consolidacion.ver` en ella (como la bandeja del contador). La consolidación no contabiliza nada.
 */
@Injectable()
export class ConsolidacionService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /* ------------------------------------------------------------------ acceso a varias empresas */

  /** Datos y acceso de la persona a cada empresa. membresias y tenants no tienen RLS: el filtro por usuario es explícito. */
  private async infoEmpresas(usuarioId: string, ids: string[]): Promise<Map<string, InfoEmpresa>> {
    const mapa = new Map<string, InfoEmpresa>();
    if (!ids.length) return mapa;
    const filas = await this.db.query<{ id: string; rut: number; dv: string; razon_social: string; nombre_fantasia: string | null; miembro: boolean }>(
      `SELECT t.id, t.rut, t.dv, t.razon_social, t.nombre_fantasia, (m.id IS NOT NULL AND m.activa AND t.estado <> 'suspendida') AS miembro
         FROM tenants t LEFT JOIN membresias m ON m.tenant_id = t.id AND m.usuario_id = $1
        WHERE t.id = ANY($2::uuid[])`,
      [usuarioId, ids],
    );
    for (const f of filas) {
      let accesible = false;
      if (f.miembro) {
        // El rol de la persona en esa empresa, leído dentro de su propia transacción.
        const sesion = await cargarSesion(this.db, usuarioId, f.id);
        accesible = !!sesion && tienePermiso(sesion, 'consolidacion.ver');
      }
      mapa.set(f.id, {
        empresaId: f.id, nombre: f.nombre_fantasia || f.razon_social, rut: normalizarRut({ cuerpo: Number(f.rut), dv: f.dv }), rutNumero: Number(f.rut),
        miembro: f.miembro, accesible,
      });
    }
    return mapa;
  }

  /** Las empresas de la persona (membresía activa, no suspendidas) con consolidacion.ver, salvo la activa. */
  async empresasDisponibles(s: Sesion) {
    const filas = await this.db.query<{ tenant_id: string; rut: number; dv: string; razon_social: string; nombre_fantasia: string | null }>(
      `SELECT t.id AS tenant_id, t.rut, t.dv, t.razon_social, t.nombre_fantasia
         FROM membresias m JOIN tenants t ON t.id = m.tenant_id
        WHERE m.usuario_id = $1 AND m.activa AND t.estado <> 'suspendida' AND t.id <> $2
        ORDER BY t.razon_social`,
      [s.usuarioId, s.tenantId],
    );
    const salida: { empresaId: string; nombre: string; rut: string }[] = [];
    for (const f of filas) {
      const sesion = await cargarSesion(this.db, s.usuarioId, f.tenant_id);
      if (!sesion || !tienePermiso(sesion, 'consolidacion.ver')) continue;
      salida.push({ empresaId: f.tenant_id, nombre: f.nombre_fantasia || f.razon_social, rut: normalizarRut({ cuerpo: Number(f.rut), dv: f.dv }) });
    }
    return salida;
  }

  /* ------------------------------------------------------------------ grupos */

  async listar(s: Sesion) {
    const filas = await this.db.tx(s.tenantId, (q) =>
      q<{ id: string; nombre: string; moneda: MonedaGrupo; miembros: number }>(
        `SELECT g.id, g.nombre, g.moneda, (SELECT count(*) FROM grupo_miembros m WHERE m.grupo_id = g.id)::int AS miembros
           FROM grupos_consolidacion g ORDER BY lower(g.nombre), g.creado_en`,
      ),
    );
    return filas.map((g) => ({ id: g.id, nombre: g.nombre, moneda: g.moneda, miembros: Number(g.miembros) }));
  }

  private async grupoEn(q: Q, id: string) {
    const [g] = await q<{ id: string; nombre: string; moneda: MonedaGrupo }>(`SELECT id, nombre, moneda FROM grupos_consolidacion WHERE id = $1`, [id]);
    if (!g) throw new NotFoundException('El grupo no existe');
    return g;
  }

  private miembrosEn(q: Q, id: string) {
    return q<FilaMiembro>(
      `SELECT m.id, m.empresa_id, m.tipo, m.participacion, m.desde, m.cuenta_inversion_id, m.tipo_cambio_historico, c.codigo AS cuenta_codigo, c.nombre AS cuenta_nombre
         FROM grupo_miembros m LEFT JOIN cuentas c ON c.id = m.cuenta_inversion_id
        WHERE m.grupo_id = $1 ORDER BY m.tipo DESC, m.participacion DESC, m.creado_en`,
      [id],
    );
  }

  async crear(s: Sesion, d: z.infer<typeof GrupoSchema>) {
    const id = await this.db.tx(s.tenantId, async (q) => {
      const [g] = await q<{ id: string }>(`INSERT INTO grupos_consolidacion (tenant_id, nombre, moneda, creado_por) VALUES ($1,$2,$3,$4) RETURNING id`, [
        s.tenantId, d.nombre, d.moneda, s.usuarioId,
      ]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'grupo_consolidacion', entidadId: g.id, accion: 'crear', cambios: d, ip: s.ip });
      return g.id;
    });
    return this.obtener(s, id);
  }

  async obtener(s: Sesion, id: string) {
    const { grupo, miembros, eliminaciones } = await this.db.tx(s.tenantId, async (q) => {
      const grupo = await this.grupoEn(q, id);
      const miembros = await this.miembrosEn(q, id);
      const eliminaciones = await q(
        `SELECT e.*, u.nombre AS creado_por_nombre FROM eliminaciones_manuales e LEFT JOIN usuarios u ON u.id = e.creado_por
          WHERE e.grupo_id = $1 ORDER BY e.anio DESC, e.creado_en, e.id`,
        [id],
      );
      return { grupo, miembros, eliminaciones };
    });
    const info = await this.infoEmpresas(s.usuarioId, [s.tenantId, ...miembros.map((m) => m.empresa_id)]);
    const matriz = info.get(s.tenantId)!;
    return {
      id: grupo.id, nombre: grupo.nombre, moneda: grupo.moneda, miembros: miembros.length,
      matriz: { empresaId: matriz.empresaId, nombre: matriz.nombre, rut: matriz.rut },
      lista: miembros.map((m) => {
        const e = info.get(m.empresa_id);
        return {
          id: m.id, empresaId: m.empresa_id, nombre: e?.nombre ?? '', rut: e?.rut ?? '', tipo: m.tipo, participacion: Number(m.participacion), desde: fechaIso(m.desde)!,
          cuentaInversionId: m.cuenta_inversion_id, cuentaInversion: m.cuenta_inversion_id ? { codigo: m.cuenta_codigo!, nombre: m.cuenta_nombre! } : null,
          tipoCambioHistorico: m.tipo_cambio_historico === null ? null : Number(m.tipo_cambio_historico), accesible: e?.accesible ?? false,
        };
      }),
      eliminaciones: eliminaciones.map(aEliminacion),
    };
  }

  async actualizar(s: Sesion, id: string, d: z.infer<typeof GrupoSchema>) {
    await this.db.tx(s.tenantId, async (q) => {
      const antes = await this.grupoEn(q, id);
      await q(`UPDATE grupos_consolidacion SET nombre = $2, moneda = $3, actualizado_en = now() WHERE id = $1`, [id, d.nombre, d.moneda]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'grupo_consolidacion', entidadId: id, accion: 'editar',
        cambios: this.auditoria.diferencias({ nombre: antes.nombre, moneda: antes.moneda }, d), ip: s.ip,
      });
    });
    return this.obtener(s, id);
  }

  async guardarMiembros(s: Sesion, id: string, d: z.infer<typeof MiembrosSchema>) {
    const lista = Array.isArray(d) ? d : d.miembros;
    if (lista.some((m) => m.empresaId === s.tenantId)) throw new BadRequestException('La matriz no puede ser miembro de su propio grupo');
    await this.db.tx(s.tenantId, (q) => this.grupoEn(q, id));
    // Acceso de la persona a cada empresa (fuera de la transacción de la matriz: cada una se lee en la suya).
    const info = await this.infoEmpresas(s.usuarioId, lista.map((m) => m.empresaId));
    for (const m of lista) {
      const e = info.get(m.empresaId);
      if (!e) throw new BadRequestException(`La empresa ${m.empresaId} no existe`);
      if (!e.miembro) throw new BadRequestException(`No tienes acceso a la empresa ${m.empresaId}: solo puedes agrupar empresas donde participas`);
      if (!e.accesible) throw new BadRequestException(`No tienes acceso a ${e.nombre}: pide el permiso Ver consolidación en esa empresa`);
    }
    await this.db.tx(s.tenantId, async (q) => {
      const cuentas = unicos(lista.map((m) => m.cuentaInversionId).filter((c): c is string => !!c));
      if (cuentas.length) {
        const filas = await q<{ id: string; codigo: string; tipo: string; imputable: boolean }>(`SELECT id, codigo, tipo, imputable FROM cuentas WHERE id = ANY($1::uuid[])`, [cuentas]);
        for (const c of cuentas) {
          const f = filas.find((x) => x.id === c);
          if (!f || !f.imputable || f.tipo !== 'activo') throw new BadRequestException('La cuenta de inversión debe ser una cuenta imputable de activo de la matriz');
        }
      }
      const antes = await this.miembrosEn(q, id);
      await q(`DELETE FROM grupo_miembros WHERE grupo_id = $1`, [id]);
      for (const m of lista) {
        await q(
          `INSERT INTO grupo_miembros (tenant_id, grupo_id, empresa_id, tipo, participacion, desde, cuenta_inversion_id, tipo_cambio_historico)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [s.tenantId, id, m.empresaId, m.tipo, Math.round(m.participacion * 10_000) / 10_000, m.desde, m.cuentaInversionId ?? null, m.tipoCambioHistorico ?? null],
        );
      }
      await q(`UPDATE grupos_consolidacion SET actualizado_en = now() WHERE id = $1`, [id]);
      const resumen = (xs: { empresaId: string; tipo: string; participacion: number; desde: string; cuentaInversionId?: string | null; tipoCambioHistorico?: number | null }[]) =>
        xs.map((m) => ({ empresaId: m.empresaId, tipo: m.tipo, participacion: m.participacion, desde: m.desde, cuentaInversionId: m.cuentaInversionId ?? null, tipoCambioHistorico: m.tipoCambioHistorico ?? null }));
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'grupo_consolidacion', entidadId: id, accion: 'editar_miembros',
        cambios: {
          antes: resumen(antes.map((m) => ({
            empresaId: m.empresa_id, tipo: m.tipo, participacion: Number(m.participacion), desde: fechaIso(m.desde)!, cuentaInversionId: m.cuenta_inversion_id,
            tipoCambioHistorico: m.tipo_cambio_historico === null ? null : Number(m.tipo_cambio_historico),
          }))),
          despues: resumen(lista),
        },
        ip: s.ip,
      });
    });
    return this.obtener(s, id);
  }

  async eliminar(s: Sesion, id: string) {
    await this.db.tx(s.tenantId, async (q) => {
      const g = await this.grupoEn(q, id);
      await q(`DELETE FROM grupos_consolidacion WHERE id = $1`, [id]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'grupo_consolidacion', entidadId: id, accion: 'eliminar', cambios: { nombre: g.nombre }, ip: s.ip });
    });
  }

  /* ------------------------------------------------------------------ eliminaciones manuales */

  async agregarEliminacion(s: Sesion, id: string, d: z.infer<typeof EliminacionSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const g = await this.grupoEn(q, id);
      const lineas = d.lineas.map((l) => ({ linea: l.linea, debe: l.debe, haber: l.haber }));
      const motivo = revisarEliminacionManual(lineas, g.moneda);
      if (motivo) throw new BadRequestException(motivo);
      const [e] = await q(
        `INSERT INTO eliminaciones_manuales (tenant_id, grupo_id, anio, glosa, motivo, lineas, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING *, (SELECT nombre FROM usuarios WHERE id = $7) AS creado_por_nombre`,
        [s.tenantId, id, d.anio, d.glosa, d.motivo, JSON.stringify(lineas), s.usuarioId],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'eliminacion_manual', entidadId: e.id, accion: 'crear', cambios: { grupoId: id, ...d, lineas }, ip: s.ip,
      });
      return aEliminacion(e);
    });
  }

  async quitarEliminacion(s: Sesion, id: string, eliminacionId: string) {
    await this.db.tx(s.tenantId, async (q) => {
      await this.grupoEn(q, id);
      const [e] = await q(`DELETE FROM eliminaciones_manuales WHERE id = $1 AND grupo_id = $2 RETURNING *`, [eliminacionId, id]);
      if (!e) throw new NotFoundException('La eliminación no existe');
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'eliminacion_manual', entidadId: eliminacionId, accion: 'eliminar',
        cambios: { grupoId: id, anio: Number(e.anio), glosa: e.glosa, lineas: e.lineas }, ip: s.ip,
      });
    });
  }

  /* ------------------------------------------------------------------ consolidación */

  /**
   * Consolida el grupo en cada corte (`fechas`; la primera es la actual y sus datos faltantes responden 400; en las
   * otras, faltar un tipo de cambio deja el corte en null con advertencia). Lee la matriz y cada empresa en su propia
   * transacción, revisando antes el acceso de la persona a todas.
   */
  private async consolidar(s: Sesion, id: string, fechas: string[]) {
    const anios = unicos(fechas.map((f) => f.slice(0, 4))).map(Number);
    const { grupo, miembros, manuales } = await this.db.tx(s.tenantId, async (q) => {
      const grupo = await this.grupoEn(q, id);
      const miembros: MiembroCalculo[] = (await this.miembrosEn(q, id)).map((m) => ({
        empresaId: m.empresa_id, tipo: m.tipo, participacion: Number(m.participacion), desde: fechaIso(m.desde)!, cuentaInversionId: m.cuenta_inversion_id,
        tipoCambioHistorico: m.tipo_cambio_historico === null ? null : Number(m.tipo_cambio_historico),
      }));
      const manuales = await q<{ anio: number; glosa: string; lineas: LineaAjuste[] }>(
        `SELECT anio, glosa, lineas FROM eliminaciones_manuales WHERE grupo_id = $1 AND anio = ANY($2::int[]) ORDER BY creado_en, id`,
        [id, anios],
      );
      return { grupo, miembros, manuales };
    });

    const info = await this.infoEmpresas(s.usuarioId, [s.tenantId, ...miembros.map((m) => m.empresaId)]);
    for (const m of miembros) {
      const e = info.get(m.empresaId);
      if (!e?.accesible) throw new ForbiddenException(`No tienes acceso a ${e?.nombre ?? 'una empresa del grupo'}: pide el permiso Ver consolidación en esa empresa`);
    }
    const matriz = info.get(s.tenantId)!;
    const moneda = grupo.moneda;
    const convierte = moneda !== 'CLP';
    const advertencias: string[] = [];
    const activosEn = (fecha: string) => miembros.filter((m) => m.desde <= fecha);
    for (const m of miembros) {
      if (m.desde > fechas[0]) advertencias.push(`${info.get(m.empresaId)!.nombre} entra al grupo el ${fechaTexto(m.desde)}: no se incluye al ${fechaTexto(fechas[0])}`);
    }
    /** RUT de las empresas consolidadas (matriz y filiales) en un corte. */
    const consolidadasEn = (fecha: string) => [s.tenantId, ...activosEn(fecha).filter((m) => m.tipo === 'filial').map((m) => m.empresaId)];
    const rutDe = (empresaId: string) => info.get(empresaId)!.rutNumero;

    type DatosCorte = {
      valores: Valores;
      patrimonioInicio: EmpresaCorte['patrimonioInicio'];
      porCobrar: Map<number, number>;
      porPagar: Map<number, number>;
      anticiposRecibidos: Map<number, number>;
      anticiposEntregados: Map<number, number>;
      ventas: Map<number, number>;
      compras: Map<number, number>;
      destinos: Map<number, Record<string, number>>;
    };
    const vacio = () => new Map<number, number>();
    const leerCorte = async (q: Q, empresaId: string, fecha: string, opciones: { intercompania: boolean; patrimonio: boolean }): Promise<DatosCorte> => {
      const otros = consolidadasEn(fecha).filter((x) => x !== empresaId).map(rutDe);
      const saldos = opciones.intercompania ? await saldosConRuts(q, otros, fecha) : { porCobrar: vacio(), porPagar: vacio(), anticiposRecibidos: vacio(), anticiposEntregados: vacio() };
      const trans = opciones.intercompania ? await transaccionesConRuts(q, otros, fecha) : { ventas: vacio(), compras: vacio(), destinos: new Map<number, Record<string, number>>() };
      return {
        valores: await valoresEmpresa(q, fecha),
        patrimonioInicio: opciones.patrimonio ? await patrimonioInicio(q, fecha) : null,
        ...saldos,
        ...trans,
      };
    };

    // Matriz: sus valores, los saldos de las cuentas de inversión y los tipos de cambio (siempre los de la matriz).
    type TiposCorte = Awaited<ReturnType<typeof tiposCambioCorte>>;
    const datosMatriz = await this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      const cortes: { datos: DatosCorte; inversion: Map<string, number>; tipos: TiposCorte | null; historicos: Map<string, number | null> }[] = [];
      for (const fecha of fechas) {
        const datos = await leerCorte(q, s.tenantId, fecha, { intercompania: true, patrimonio: false });
        const inversion = new Map<string, number>();
        for (const m of activosEn(fecha)) if (m.cuentaInversionId) inversion.set(m.empresaId, await saldoCuentaAl(q, m.cuentaInversionId, fecha));
        const tipos = convierte ? await tiposCambioCorte(q, moneda, fecha) : null;
        const historicos = new Map<string, number | null>();
        if (convierte) for (const m of activosEn(fecha)) historicos.set(m.empresaId, m.tipoCambioHistorico ?? (await tipoCambioEn(q, moneda, m.desde)));
        cortes.push({ datos, inversion, tipos, historicos });
      }
      return cortes;
    });
    // Cada empresa del grupo en su propia transacción.
    const datosMiembros = new Map<string, (DatosCorte | null)[]>();
    for (const m of miembros) {
      const lista = await this.db.tx(m.empresaId, async (q) => {
        await asegurarPlan(q, m.empresaId);
        const salida: (DatosCorte | null)[] = [];
        for (const fecha of fechas) {
          if (m.desde > fecha) {
            salida.push(null);
            continue;
          }
          const filial = m.tipo === 'filial';
          salida.push(await leerCorte(q, m.empresaId, fecha, { intercompania: filial, patrimonio: filial && !!m.cuentaInversionId }));
        }
        return salida;
      });
      datosMiembros.set(m.empresaId, lista);
    }

    // Un corte por fecha.
    const cortes: (ResultadoCorte | null)[] = [];
    fechas.forEach((fecha, i) => {
      const actual = i === 0;
      const dm = datosMatriz[i];
      const adv: string[] = [];
      let tiposMatriz: TiposEmpresa | undefined;
      const historicoDe = new Map<string, number>();
      if (convierte) {
        const t = dm.tipos!;
        const faltas: string[] = [];
        if (!t.cierre) faltas.push(mensajeFalta(moneda, fecha));
        for (const m of activosEn(fecha)) if (!dm.historicos.get(m.empresaId)) faltas.push(mensajeFalta(moneda, m.desde));
        if (faltas.length) {
          if (actual) throw new BadRequestException(faltas[0]);
          advertencias.push(`Comparativo al ${fechaTexto(fecha)} en 0: ${faltas[0].charAt(0).toLowerCase()}${faltas[0].slice(1)}`);
          cortes.push(null);
          return;
        }
        const cierre = t.cierre!.valor;
        if (t.cierre!.advertencia) adv.push(t.cierre!.advertencia);
        let promedio = t.promedio;
        if (!promedio) {
          promedio = cierre;
          adv.push(`No hay tipos de cambio ${moneda === 'USD' ? 'del USD' : 'del EUR'} entre el 01-01-${fecha.slice(0, 4)} y el ${fechaTexto(fecha)}: los resultados se convierten al tipo de cierre`);
        }
        let cierreAnterior = t.cierreAnterior;
        if (!cierreAnterior) {
          cierreAnterior = cierre;
          adv.push(`Falta el tipo de cambio ${moneda === 'USD' ? 'del USD' : 'del EUR'} al 31-12-${Number(fecha.slice(0, 4)) - 1}: los resultados acumulados se convierten al tipo de cierre`);
        }
        const historicoMatriz = t.primero?.valor ?? cierre;
        if (t.primero) adv.push(`El capital de la matriz se convierte al primer tipo de cambio registrado (del ${fechaTexto(t.primero.fecha)})`);
        adv.push('Los resultados acumulados y las otras reservas se convierten al tipo de cierre del año anterior (aproximación)');
        tiposMatriz = { cierre, promedio, historico: historicoMatriz, cierreAnterior };
        for (const m of activosEn(fecha)) historicoDe.set(m.empresaId, dm.historicos.get(m.empresaId)!);
      }
      const tiposDe = (empresaId: string): TiposEmpresa | undefined => (tiposMatriz ? { ...tiposMatriz, historico: historicoDe.get(empresaId) ?? tiposMatriz.historico } : undefined);

      const empresas: EmpresaCorte[] = [{ empresaId: s.tenantId, nombre: matriz.nombre, rol: 'matriz', participacion: 100, valores: dm.datos.valores, tipos: tiposMatriz }];
      for (const m of activosEn(fecha)) {
        const d = datosMiembros.get(m.empresaId)![i]!;
        empresas.push({
          empresaId: m.empresaId, nombre: info.get(m.empresaId)!.nombre, rol: m.tipo, participacion: m.participacion, valores: d.valores,
          patrimonioInicio: d.patrimonioInicio, saldoInversion: m.cuentaInversionId ? (dm.inversion.get(m.empresaId) ?? 0) : null, tipos: tiposDe(m.empresaId),
        });
      }
      // Pares entre empresas consolidadas, por RUT.
      const ids = consolidadasEn(fecha);
      const datosDe = (empresaId: string) => (empresaId === s.tenantId ? dm.datos : datosMiembros.get(empresaId)![i]!);
      const entrada: EntradaCorte = { moneda, hasta: fecha, empresas, saldos: [], transacciones: [], manuales: [] };
      for (const a of ids) {
        for (const b of ids) {
          if (a === b) continue;
          const da = datosDe(a), db = datosDe(b);
          entrada.saldos.push({
            acreedoraId: a, deudoraId: b, porCobrar: da.porCobrar.get(rutDe(b)) ?? 0, porPagar: db.porPagar.get(rutDe(a)) ?? 0,
            anticipoRecibido: da.anticiposRecibidos.get(rutDe(b)) ?? 0, anticipoEntregado: db.anticiposEntregados.get(rutDe(a)) ?? 0,
          });
          entrada.transacciones.push({
            vendedoraId: a, compradoraId: b, ventas: da.ventas.get(rutDe(b)) ?? 0, compras: db.compras.get(rutDe(a)) ?? 0, destino: db.destinos.get(rutDe(a)),
          });
        }
      }
      entrada.manuales = manuales.filter((x) => Number(x.anio) === Number(fecha.slice(0, 4))).map((x) => ({ glosa: x.glosa, lineas: x.lineas }));
      const c = consolidarCorte(entrada);
      c.advertencias.push(...adv);
      cortes.push(c);
    });

    return { grupo, matriz, info, miembros, cortes, advertencias };
  }

  /** Una entrada de auditoría en la matriz por cada consulta consolidada, con las empresas leídas. */
  private async auditarConsulta(s: Sesion, id: string, consulta: string, filtro: Record<string, unknown>, empresas: { empresaId: string; nombre: string }[]) {
    await this.db.tx(s.tenantId, (q) =>
      this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'grupo_consolidacion', entidadId: id, accion: 'consultar', cambios: { consulta, ...filtro, empresas }, ip: s.ip }),
    );
  }

  async estados(s: Sesion, id: string, f: z.infer<typeof EstadosConsolidadosSchema>, consulta = 'estados') {
    const hasta = f.hasta ?? hoyEnChile();
    const comparativo = f.comparativo === 'si';
    const hastaAnterior = comparativo ? haceUnAnio(hasta) : null;
    const r = await this.consolidar(s, id, hastaAnterior ? [hasta, hastaAnterior] : [hasta]);
    const [c1, c2 = null] = r.cortes as [ResultadoCorte, ResultadoCorte | null];
    const moneda = r.grupo.moneda;
    const red = redondeador(moneda);

    const columnas = c1.empresas.map((x) => ({ empresaId: x.empresaId, nombre: x.nombre, rol: x.rol, participacion: x.participacion }));
    const hayNoControladoras = c1.hayNoControladoras || !!c2?.hayNoControladoras;
    const hayAsociadas = c1.asociadas.length > 0 || !!c2?.asociadas.length;
    const incluir = (f: FilaDef) =>
      (f.codigo !== FILA_NO_CONTROLADORAS || hayNoControladoras) && (f.codigo !== FILA_ASOCIADAS || hayAsociadas) && (f.codigo !== FILA_DIFERENCIA_CONVERSION || moneda !== 'CLP');
    const par = (a: number | undefined, b: number | undefined): Par => ({ actual: red(a ?? 0), anterior: red(b ?? 0) });
    const valorEmpresa = (c: ResultadoCorte | null, empresaId: string, codigo: string) => c?.empresas.find((x) => x.empresaId === empresaId)?.valores[codigo] ?? 0;
    const filas = (defs: FilaDef[]) =>
      defs.filter(incluir).map((fd) => ({
        codigo: fd.codigo, nombre: fd.nombre, seccion: fd.seccion, calculada: fd.calculada,
        empresas: columnas.map((col) => par(valorEmpresa(c1, col.empresaId, fd.codigo), valorEmpresa(c2, col.empresaId, fd.codigo))),
        eliminaciones: par(c1.eliminaciones[fd.codigo], c2?.eliminaciones[fd.codigo]),
        consolidado: par(c1.consolidado[fd.codigo], c2?.consolidado[fd.codigo]),
      }));

    const respuesta = {
      grupo: { id: r.grupo.id, nombre: r.grupo.nombre, moneda },
      hasta,
      hastaAnterior,
      columnas,
      situacion: filas(FILAS_SITUACION),
      resultados: filas(FILAS_RESULTADOS),
      totales: {
        activos: par(c1.totales.activos, c2?.totales.activos),
        pasivos: par(c1.totales.pasivos, c2?.totales.pasivos),
        patrimonio: par(c1.totales.patrimonio, c2?.totales.patrimonio),
        diferencia: par(c1.totales.diferencia, c2?.totales.diferencia),
      },
      resultado: {
        consolidado: par(c1.resultado.consolidado, c2?.resultado.consolidado),
        controladora: par(c1.resultado.controladora, c2?.resultado.controladora),
        noControladoras: par(c1.resultado.noControladoras, c2?.resultado.noControladoras),
      },
      asociadas: c1.asociadas,
      conversion: { aplica: moneda !== 'CLP', tipos: c1.conversion },
      ajustes: c1.ajustes as Ajuste[],
      advertencias: unicos([ADVERTENCIA_GENERAL, ...r.advertencias, ...c1.advertencias, ...(c2?.advertencias ?? [])]),
      calculadoEn: new Date().toISOString(),
    };
    await this.auditarConsulta(s, id, consulta, { hasta, comparativo }, this.leidas(r));
    return respuesta;
  }

  private leidas(r: { matriz: InfoEmpresa; miembros: MiembroCalculo[]; info: Map<string, InfoEmpresa> }) {
    return [r.matriz, ...r.miembros.map((m) => r.info.get(m.empresaId)!)].map((e) => ({ empresaId: e.empresaId, nombre: e.nombre }));
  }

  async intercompania(s: Sesion, id: string, f: z.infer<typeof IntercompaniaSchema>) {
    const hasta = f.hasta ?? hoyEnChile();
    const r = await this.consolidar(s, id, [hasta]);
    const c = r.cortes[0]!;
    await this.auditarConsulta(s, id, 'intercompania', { hasta }, this.leidas(r));
    return { hasta, saldos: c.intercompania.saldos, transacciones: c.intercompania.transacciones, advertencias: unicos([...r.advertencias, ...c.intercompania.advertencias]) };
  }

  /** Situación y resultados consolidados en un CSV (punto y coma, UTF-8 con BOM), uno tras otro. */
  async estadosCsv(s: Sesion, id: string, f: z.infer<typeof EstadosConsolidadosSchema>) {
    const e = await this.estados(s, id, f, 'estados_csv');
    const comparativo = e.hastaAnterior !== null;
    const filas: (string | number | null)[][] = [];
    const cabecera = (primera: string[]) => [...primera, ...e.columnas.map((c) => `${c.nombre}${c.rol === 'filial' ? ` (${c.participacion} %)` : ''}`), 'Eliminaciones', 'Consolidado', ...(comparativo ? ['Consolidado año anterior'] : [])];
    const fila = (x: (typeof e.situacion)[number], primera: (string | null)[]) => [
      ...primera, ...x.empresas.map((p) => p.actual), x.eliminaciones.actual, x.consolidado.actual, ...(comparativo ? [x.consolidado.anterior] : []),
    ];
    const SECCION: Record<string, string> = {
      activo_corriente: 'Activos corrientes', activo_no_corriente: 'Activos no corrientes', pasivo_corriente: 'Pasivos corrientes', pasivo_no_corriente: 'Pasivos no corrientes',
      patrimonio: 'Patrimonio',
    };
    filas.push([`Estado de situación financiera consolidado de ${e.grupo.nombre} al ${e.hasta} (${e.grupo.moneda})`], cabecera(['Sección', 'Línea']));
    for (const x of e.situacion) filas.push(fila(x, [SECCION[x.seccion] ?? x.seccion, x.nombre]));
    const total = (nombre: string, p: Par) => [nombre, null, ...e.columnas.map(() => null), null, p.actual, ...(comparativo ? [p.anterior] : [])];
    filas.push(total('Total activos', e.totales.activos), total('Total pasivos', e.totales.pasivos), total('Total patrimonio', e.totales.patrimonio));
    filas.push([], [`Estado de resultados por función consolidado de ${e.grupo.nombre}, ${e.hasta.slice(0, 4)}-01-01 a ${e.hasta} (${e.grupo.moneda})`], cabecera(['Línea', 'Código']));
    for (const x of e.resultados) filas.push(fila(x, [x.nombre, x.codigo]));
    filas.push(
      total('Atribuible a los propietarios de la controladora', e.resultado.controladora),
      total('Atribuible a participaciones no controladoras', e.resultado.noControladoras),
    );
    if (e.advertencias.length) {
      filas.push([], ['Advertencias']);
      for (const a of e.advertencias) filas.push([a]);
    }
    const celda = (v: string | number | null) => {
      if (v === null || v === undefined) return '';
      const t = typeof v === 'number' && !Number.isInteger(v) ? String(v).replace('.', ',') : String(v);
      return /[";\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    };
    const nombre = `consolidado-${e.grupo.nombre.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'grupo'}-${e.hasta}.csv`;
    return { contenido: `\uFEFF${filas.map((x) => x.map(celda).join(';')).join('\r\n')}\r\n`, nombre };
  }
}
