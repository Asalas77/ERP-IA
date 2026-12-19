import { ConflictException, BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { asegurarPlan } from '../contabilidad/plan';
import { mesesDelAnio, MesIpc, Regimen } from '../renta/calculo';
import { cuentaDeClave, cuentasDeClave, cuentasPorId, saldosLibro } from '../renta/datos';
import { RentaService } from '../renta/renta.service';
import { PERIODO } from './datos';
import { DatosContablesF22, LineaF22, lineasF22 } from './f22-codigos';
import { PresentarSchema } from './impuestos.service';

/*
 * Impuestos anuales (hito C9.1): IPC por mes, propuesta de F22 desde la determinación de la renta y DJ 1879
 * (retenciones de honorarios). ERP-IA no presenta: el usuario declara en sii.cl y aquí anota el folio. Todo está por
 * validar con el contador.
 */

export const IpcConsultaSchema = z.object({ anio: z.coerce.number().int().min(2000).max(2100).optional() });
export const GuardarIpcSchema = z
  .array(
    z.object({
      periodo: z.string().regex(PERIODO, 'Usa el formato AAAA-MM'),
      /** null borra el índice del mes. */
      indice: z.number().positive('El índice debe ser mayor que 0').max(1e6).nullable(),
    }),
  )
  .min(1)
  .max(120);

export interface F22 {
  anio: number;
  anioTributario: number;
  regimen: Regimen;
  estadoDeterminacion: 'borrador' | 'aprobada' | 'contabilizada' | null;
  declaracion: { id: string; estado: 'borrador' | 'presentada' | 'pagada' | 'rectificada'; folio: number | null; presentadaEn: string | null } | null;
  lineas: LineaF22[];
  advertencias: string[];
}

export interface FilaDj1879 {
  rut: string;
  nombre: string;
  meses: { mes: number; bruto: number; retencion: number }[];
  totalBruto: number;
  totalRetencion: number;
}

export interface Dj1879 {
  anio: number;
  filas: FilaDj1879[];
  totales: { bruto: number; retencion: number; informados: number };
  declaracion: { id: string; estado: string; folio: number | null; presentadaEn: string | null } | null;
  advertencias: string[];
}

const AVISO_F22 = 'Los códigos y montos del F22 son sugeridos y están por validar con el contador: ERP-IA no presenta el F22, solo propone una base para comparar';
const AVISO_DJ1879 =
  'El formato del archivo de la DJ 1879 está por validar con el contador: revisa sus columnas antes de cargarlo en sii.cl. Incluye las boletas de honorarios no anuladas, por su mes tributario (el mismo del F29)';
const NOMBRES_MES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

interface FilaDeclaracion {
  id: string;
  estado: 'borrador' | 'presentada' | 'pagada' | 'rectificada';
  lineas: unknown;
  advertencias: string[];
  folio: string | null;
  presentada_en: string | null;
}

@Injectable()
export class ImpuestosAnualesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly renta: RentaService,
  ) {}

  private tx<T>(s: Sesion, fn: (q: Q) => Promise<T>): Promise<T> {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      return fn(q);
    });
  }

  /* ------------------------------------------------------------------ IPC */

  /** Los 12 meses del año (por defecto, el actual) con su índice o null. */
  async ipc(s: Sesion, anio = Number(hoyEnChile().slice(0, 4))): Promise<MesIpc[]> {
    const meses = mesesDelAnio(anio);
    const filas = await this.db.tx(s.tenantId, (q) =>
      q<{ periodo: string; indice: string }>(`SELECT periodo, indice FROM ipc_empresa WHERE periodo = ANY($1::text[])`, [meses]),
    );
    const porPeriodo = new Map(filas.map((f) => [f.periodo, Number(f.indice)]));
    return meses.map((periodo) => ({ periodo, indice: porPeriodo.get(periodo) ?? null }));
  }

  /** Guarda (o borra, con null) el índice de cada mes indicado. Devuelve los meses guardados, en orden. */
  guardarIpc(s: Sesion, d: z.infer<typeof GuardarIpcSchema>): Promise<MesIpc[]> {
    const porPeriodo = new Map(d.map((x) => [x.periodo, x.indice === null ? null : Math.round(x.indice * 10_000) / 10_000]));
    return this.db.tx(s.tenantId, async (q) => {
      for (const [periodo, indice] of porPeriodo) {
        if (indice === null) await q(`DELETE FROM ipc_empresa WHERE periodo = $1`, [periodo]);
        else {
          await q(
            `INSERT INTO ipc_empresa (tenant_id, periodo, indice, actualizado_por) VALUES ($1,$2,$3,$4)
             ON CONFLICT (tenant_id, periodo) DO UPDATE SET indice = EXCLUDED.indice, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
            [s.tenantId, periodo, indice, s.usuarioId],
          );
        }
      }
      const meses = [...porPeriodo].map(([periodo, indice]) => ({ periodo, indice })).sort((a, b) => a.periodo.localeCompare(b.periodo));
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'ipc', entidadId: null, accion: 'guardar', cambios: { meses }, ip: s.ip });
      return meses;
    });
  }

  /* ------------------------------------------------------------------ F22 */

  f22(s: Sesion, anio: number): Promise<F22> {
    return this.tx(s, (q) => this.f22En(q, s.tenantId, anio));
  }

  /** Genera (o recalcula) el borrador de la declaración F22 del año, desde la determinación aprobada o contabilizada. */
  generarF22(s: Sesion, anio: number): Promise<F22> {
    return this.tx(s, async (q) => {
      const { determinacion, fila } = await this.renta.determinacionEn(q, s.tenantId, anio);
      if (!fila || fila.estado === 'borrador') throw new ConflictException(`Aprueba la determinación de la renta de ${anio} antes de generar el F22`);
      const periodo = `${anio}-12`;
      if (await this.vigente(q, 'F22', periodo)) throw new ConflictException(`El F22 del año tributario ${anio + 1} ya está presentado`);
      const lineas = lineasF22(await this.datosContables(q, anio), determinacion);
      const advertencias = [AVISO_F22, ...determinacion.advertencias.filter((a) => a !== AVISO_F22)];
      const [b] = await q<{ id: string }>(`SELECT id FROM declaraciones WHERE formulario = 'F22' AND periodo = $1 AND estado = 'borrador' FOR UPDATE`, [periodo]);
      let id: string;
      if (b) {
        await q(`UPDATE declaraciones SET lineas = $2, advertencias = $3, calculada_en = now() WHERE id = $1`, [b.id, JSON.stringify(lineas), JSON.stringify(advertencias)]);
        id = b.id;
      } else {
        const [d] = await q<{ id: string }>(
          `INSERT INTO declaraciones (tenant_id, formulario, periodo, lineas, advertencias, creada_por) VALUES ($1,'F22',$2,$3,$4,$5) RETURNING id`,
          [s.tenantId, periodo, JSON.stringify(lineas), JSON.stringify(advertencias), s.usuarioId],
        );
        id = d.id;
      }
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'declaracion', entidadId: id, accion: b ? 'recalcular' : 'calcular',
        cambios: { formulario: 'F22', periodo, rli: determinacion.rli, impuesto: determinacion.impuesto, resultado: determinacion.resultado }, ip: s.ip,
      });
      return this.f22En(q, s.tenantId, anio);
    });
  }

  presentarF22(s: Sesion, anio: number, d: z.infer<typeof PresentarSchema>): Promise<F22> {
    if (d.fecha > hoyEnChile()) throw new BadRequestException('La fecha de presentación no puede ser futura');
    return this.tx(s, async (q) => {
      const periodo = `${anio}-12`;
      const [b] = await q<{ id: string }>(`SELECT id FROM declaraciones WHERE formulario = 'F22' AND periodo = $1 AND estado = 'borrador' FOR UPDATE`, [periodo]);
      if (!b) {
        if (await this.vigente(q, 'F22', periodo)) throw new ConflictException(`El F22 del año tributario ${anio + 1} ya está presentado`);
        throw new NotFoundException(`No hay F22 del año tributario ${anio + 1}: genéralo primero`);
      }
      await q(`UPDATE declaraciones SET estado = 'presentada', folio = $2, presentada_en = $3, presentada_por = $4 WHERE id = $1`, [b.id, d.folio, d.fecha, s.usuarioId]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'declaracion', entidadId: b.id, accion: 'presentar', cambios: { formulario: 'F22', periodo, folio: d.folio, fecha: d.fecha }, ip: s.ip,
      });
      return this.f22En(q, s.tenantId, anio);
    });
  }

  private async f22En(q: Q, tenantId: string, anio: number): Promise<F22> {
    const { determinacion, fila } = await this.renta.determinacionEn(q, tenantId, anio);
    const d = await this.actual(q, 'F22', `${anio}-12`);
    let lineas: LineaF22[];
    let advertencias: string[];
    if (d) {
      lineas = d.lineas as LineaF22[];
      advertencias = d.advertencias;
    } else {
      lineas = lineasF22(await this.datosContables(q, anio), determinacion);
      advertencias = [
        AVISO_F22,
        ...(!fila || fila.estado === 'borrador' ? [`La determinación de la renta de ${anio} no está aprobada: la propuesta puede cambiar`] : []),
        ...determinacion.advertencias.filter((a) => a !== AVISO_F22),
      ];
    }
    return {
      anio, anioTributario: anio + 1, regimen: determinacion.regimen, estadoDeterminacion: fila?.estado ?? null,
      declaracion: d ? { id: d.id, estado: d.estado, folio: d.folio === null ? null : Number(d.folio), presentadaEn: d.presentada_en } : null,
      lineas, advertencias,
    };
  }

  /** Datos contables del libro tributario del año (criterio en f22-codigos.ts). */
  private async datosContables(q: Q, anio: number): Promise<DatosContablesF22> {
    const saldos = await saldosLibro(q, 'tributario', `${anio}-01-01`, `${anio}-12-31`);
    const cuentas = await cuentasPorId(q);
    const fuera = new Set(
      [await cuentaDeClave(q, 'correccion_monetaria'), await cuentaDeClave(q, 'impuesto_renta'), await cuentaDeClave(q, 'impuesto_diferido')].filter(Boolean) as string[],
    );
    const depreciacion = new Set(await cuentasDeClave(q, 'depreciacion'));
    const intereses = new Set(await cuentasDeClave(q, 'intereses_pagados'));
    const r: DatosContablesF22 = { ingresosBrutos: 0, costoDirecto: 0, remuneraciones: 0, depreciacion: 0, intereses: 0, otrosGastos: 0 };
    for (const [id, saldo] of saldos) {
      const c = cuentas.get(id);
      if (!c || fuera.has(id)) continue;
      if (c.tipo === 'ingreso') r.ingresosBrutos -= saldo;
      else if (c.tipo === 'costo') r.costoDirecto += saldo;
      else if (c.tipo === 'gasto') {
        if (depreciacion.has(id)) r.depreciacion += saldo;
        else if (intereses.has(id)) r.intereses += saldo;
        else if (c.codigo.startsWith('6.1.05') || /remuneraci|sueldo/i.test(c.nombre)) r.remuneraciones += saldo;
        else r.otrosGastos += saldo;
      }
    }
    return r;
  }

  /* ------------------------------------------------------------------ DJ 1879 */

  dj1879(s: Sesion, anio: number): Promise<Dj1879> {
    return this.db.tx(s.tenantId, (q) => this.dj1879En(q, anio));
  }

  /**
   * CSV de la DJ 1879 (separado por punto y coma, UTF-8 con BOM). Columnas: RUT del prestador; Nombre; por cada mes
   * (enero a diciembre) «<Mes> honorario bruto» y «<Mes> retención»; «Total honorario bruto» y «Total retención».
   * Una fila por prestador, montos en pesos sin separador de miles. El formato está por validar con el contador.
   */
  async dj1879Csv(s: Sesion, anio: number): Promise<{ contenido: string; nombre: string }> {
    const dj = await this.dj1879(s, anio);
    const celda = (v: string | number) => {
      const t = String(v);
      return /[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
    };
    const encabezado = ['RUT', 'Nombre', ...NOMBRES_MES.flatMap((m) => [`${m} honorario bruto`, `${m} retención`]), 'Total honorario bruto', 'Total retención'];
    const filas = dj.filas.map((f) => [f.rut, f.nombre, ...f.meses.flatMap((m) => [m.bruto, m.retencion]), f.totalBruto, f.totalRetencion]);
    const contenido = '﻿' + [encabezado, ...filas].map((f) => f.map(celda).join(';')).join('\r\n') + '\r\n';
    return { contenido, nombre: `dj1879-${anio}.csv` };
  }

  presentarDj1879(s: Sesion, anio: number, d: z.infer<typeof PresentarSchema>): Promise<Dj1879> {
    if (d.fecha > hoyEnChile()) throw new BadRequestException('La fecha de presentación no puede ser futura');
    return this.db.tx(s.tenantId, async (q) => {
      const periodo = `${anio}-12`;
      if (await this.vigente(q, 'DJ1879', periodo)) throw new ConflictException(`La DJ 1879 de ${anio} ya está presentada`);
      const dj = await this.dj1879En(q, anio);
      const [b] = await q<{ id: string }>(`SELECT id FROM declaraciones WHERE formulario = 'DJ1879' AND periodo = $1 AND estado = 'borrador' FOR UPDATE`, [periodo]);
      const id = b
        ? b.id
        : (
            await q<{ id: string }>(`INSERT INTO declaraciones (tenant_id, formulario, periodo, creada_por) VALUES ($1,'DJ1879',$2,$3) RETURNING id`, [
              s.tenantId, periodo, s.usuarioId,
            ])
          )[0].id;
      await q(
        `UPDATE declaraciones SET estado = 'presentada', lineas = $2, advertencias = $3, calculada_en = now(), folio = $4, presentada_en = $5, presentada_por = $6 WHERE id = $1`,
        [id, JSON.stringify(dj.filas), JSON.stringify(dj.advertencias), d.folio, d.fecha, s.usuarioId],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'declaracion', entidadId: id, accion: 'presentar',
        cambios: { formulario: 'DJ1879', periodo, folio: d.folio, fecha: d.fecha, informados: dj.totales.informados, bruto: dj.totales.bruto, retencion: dj.totales.retencion }, ip: s.ip,
      });
      return this.dj1879En(q, anio);
    });
  }

  private async dj1879En(q: Q, anio: number): Promise<Dj1879> {
    const decl = await this.actual(q, 'DJ1879', `${anio}-12`);
    const presentada = decl && decl.estado !== 'borrador';
    let filas: FilaDj1879[];
    if (presentada) filas = decl.lineas as FilaDj1879[];
    else {
      const datos = await q<{ rut: string; dv: string; nombre: string; periodo: string; bruto: string; retencion: string }>(
        `SELECT p.rut, p.dv, p.razon_social AS nombre, COALESCE(c.periodo_tributario, to_char(c.fecha_emision, 'YYYY-MM')) AS periodo,
                sum(c.exento) AS bruto, sum(c.retencion) AS retencion
           FROM compras c JOIN proveedores p ON p.id = c.proveedor_id
          WHERE c.tipo = 'boleta_honorarios' AND c.estado <> 'anulada'
            AND COALESCE(c.periodo_tributario, to_char(c.fecha_emision, 'YYYY-MM')) BETWEEN $1 AND $2
          GROUP BY p.rut, p.dv, p.razon_social, 4
          ORDER BY p.rut, 4`,
        [`${anio}-01`, `${anio}-12`],
      );
      const porRut = new Map<string, FilaDj1879>();
      for (const x of datos) {
        const rut = `${Number(x.rut)}-${x.dv}`;
        let f = porRut.get(rut);
        if (!f) {
          f = { rut, nombre: x.nombre, meses: Array.from({ length: 12 }, (_, i) => ({ mes: i + 1, bruto: 0, retencion: 0 })), totalBruto: 0, totalRetencion: 0 };
          porRut.set(rut, f);
        }
        const m = f.meses[Number(x.periodo.slice(5, 7)) - 1];
        m.bruto += Number(x.bruto);
        m.retencion += Number(x.retencion);
        f.totalBruto += Number(x.bruto);
        f.totalRetencion += Number(x.retencion);
      }
      filas = [...porRut.values()];
    }
    return {
      anio,
      filas,
      totales: { bruto: filas.reduce((t, f) => t + f.totalBruto, 0), retencion: filas.reduce((t, f) => t + f.totalRetencion, 0), informados: filas.length },
      declaracion: decl ? { id: decl.id, estado: decl.estado, folio: decl.folio === null ? null : Number(decl.folio), presentadaEn: decl.presentada_en } : null,
      advertencias: presentada ? decl.advertencias : [AVISO_DJ1879],
    };
  }

  /* ------------------------------------------------------------------ declaraciones */

  /** La declaración con que se trabaja: el borrador si hay uno, o la presentada o pagada. */
  private async actual(q: Q, formulario: 'F22' | 'DJ1879', periodo: string): Promise<FilaDeclaracion | undefined> {
    const [d] = await q<FilaDeclaracion>(
      `SELECT id, estado, lineas, advertencias, folio, presentada_en::text AS presentada_en FROM declaraciones
        WHERE formulario = $1 AND periodo = $2 AND estado <> 'rectificada' ORDER BY CASE estado WHEN 'borrador' THEN 0 ELSE 1 END LIMIT 1`,
      [formulario, periodo],
    );
    return d;
  }

  private async vigente(q: Q, formulario: 'F22' | 'DJ1879', periodo: string) {
    const [d] = await q(`SELECT id FROM declaraciones WHERE formulario = $1 AND periodo = $2 AND estado IN ('presentada', 'pagada')`, [formulario, periodo]);
    return d;
  }
}
