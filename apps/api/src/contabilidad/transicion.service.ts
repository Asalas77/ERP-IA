import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AjusteCalculado, calcularTipo, efectoIfrs, LineaAjuste, saldosLibros } from '../ajustes/calculo';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { permitirCierreAnual } from './cierre.service';
import { Determinacion, Partida, registrarAsiento } from './motor';
import { fechaTexto } from './notas';
import { asegurarPlan, ClaveDeterminacion } from './plan';

const Fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  .refine((f) => !Number.isNaN(Date.parse(`${f}T00:00:00Z`)), 'La fecha no es válida');

/**
 * Exenciones y excepciones de la primera adopción (NIIF para las pymes, sección 35). Son informativas: quedan anotadas
 * y se mencionan en las notas.
 */
export const EXENCIONES = [
  { clave: 'costo_atribuido_ppe', descripcion: 'Usar como costo atribuido de propiedades, planta y equipo su valor libro a la fecha de transición' },
  { clave: 'combinaciones_negocios', descripcion: 'No reexpresar las combinaciones de negocios anteriores a la fecha de transición' },
  { clave: 'arrendamientos', descripcion: 'Evaluar si un acuerdo contiene un arrendamiento con los hechos a la fecha de transición' },
  { clave: 'diferencias_conversion', descripcion: 'Dejar en cero las diferencias de conversión acumuladas de negocios en el extranjero' },
  { clave: 'estimaciones', descripcion: 'No corregir con información posterior las estimaciones hechas a la fecha de transición (excepción obligatoria)' },
] as const;
const CLAVES_EXENCION = EXENCIONES.map((e) => e.clave) as [string, ...string[]];

export const TransicionSchema = z.object({ fechaTransicion: Fecha, exenciones: z.array(z.enum(CLAVES_EXENCION)).max(EXENCIONES.length) });

/** Cuentas de resultado de los ajustes: en la transición van contra resultados acumulados. */
const RESULTADO_AJUSTE: ClaveDeterminacion[] = ['perdida_deterioro_deudores', 'perdida_vnr', 'gasto_vacaciones', 'impuesto_diferido'];
const TIPOS = ['deterioro_deudores', 'vnr', 'vacaciones', 'impuestos_diferidos'] as const;

export interface Conciliacion {
  fecha: string;
  patrimonioTributario: number;
  diferenciasPrevias: number;
  patrimonioIfrs: number;
  filas: { concepto: string; monto: number }[];
  cuadra: boolean;
}

/**
 * Primera adopción de las NIIF: a la fecha de transición se calculan los ajustes de deterioro, VNR, vacaciones e
 * impuestos diferidos (con las mismas funciones que los mensuales, partiendo de saldo 0), contra resultados
 * acumulados, y se concilia el patrimonio tributario con el IFRS. Aplicarla registra un asiento solo en el libro IFRS.
 */
@Injectable()
export class TransicionService {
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

  private async fila(q: Q) {
    const [f] = await q<Record<string, any>>(
      `SELECT t.*, t.fecha_transicion::text AS fecha_texto, u.nombre AS aplicada_por_nombre FROM transicion_ifrs t LEFT JOIN usuarios u ON u.id = t.aplicada_por`,
    );
    return f ?? null;
  }

  /** Ajustes propuestos a la fecha, las líneas del asiento y la conciliación del patrimonio. */
  async propuesta(q: Q, tenantId: string, fecha: string) {
    const det = new Determinacion(q);
    const ajustes: AjusteCalculado[] = [];
    for (const tipo of TIPOS) {
      if (tipo === 'impuestos_diferidos') {
        // Las diferencias resultantes: los libros a la fecha más los otros tres ajustes propuestos.
        ajustes.push(await calcularTipo(q, tenantId, tipo, fecha, { simulados: await efectoIfrs(q, ajustes) }));
      } else {
        ajustes.push(await calcularTipo(q, tenantId, tipo, fecha, { saldoCero: true }));
      }
    }
    const p = new Partida(det);
    for (const a of ajustes) {
      for (const l of a.lineas as LineaAjuste[]) {
        const cuenta = typeof l.cuenta === 'string' && RESULTADO_AJUSTE.includes(l.cuenta) ? 'resultados_acumulados' : l.cuenta;
        await p.debe(cuenta, l.monto, { libro: 'ifrs' });
      }
    }
    const lineas = p.resultado();
    // Efecto en el patrimonio de cada ajuste: las estimaciones y provisiones lo rebajan; los diferidos, según el lado.
    const efectos = ajustes.map((a) => ({ a, efecto: a.tipo === 'impuestos_diferidos' ? a.ajuste : -a.ajuste }));

    const saldos = await saldosLibros(q, fecha);
    const cuentasBalance = await q<{ id: string }>(`SELECT id FROM cuentas WHERE tipo IN ('activo', 'pasivo')`);
    // Patrimonio = activos − pasivos: la suma de los saldos deudores de las cuentas de activo y pasivo.
    const patrimonio = (libro: 'ifrs' | 'tributario') => cuentasBalance.reduce((t, c) => t + (saldos.get(c.id)?.[libro] ?? 0), 0);
    const tributario = patrimonio('tributario'), ifrsLibro = patrimonio('ifrs');
    const totalAjustes = efectos.reduce((t, e) => t + e.efecto, 0);
    const acumulados = await det.cuenta('resultados_acumulados');
    const efectoAcumulados = lineas.filter((l) => l.cuentaId === acumulados).reduce((t, l) => t + l.haber - l.debe, 0);
    const conciliacion: Conciliacion = {
      fecha,
      patrimonioTributario: tributario,
      diferenciasPrevias: ifrsLibro - tributario,
      patrimonioIfrs: ifrsLibro + totalAjustes,
      filas: [
        { concepto: `Patrimonio tributario al ${fechaTexto(fecha)}`, monto: tributario },
        { concepto: 'Diferencias ya registradas en el libro IFRS (depreciación y otras)', monto: ifrsLibro - tributario },
        ...efectos.map((e) => ({ concepto: e.a.titulo, monto: e.efecto })),
        { concepto: `Patrimonio IFRS al ${fechaTexto(fecha)}`, monto: ifrsLibro + totalAjustes },
      ],
      // El asiento cuadra y su efecto en resultados acumulados es la suma de los ajustes de la conciliación.
      cuadra: lineas.reduce((t, l) => t + l.debe - l.haber, 0) === 0 && efectoAcumulados === totalAjustes,
    };
    return { ajustes: efectos, lineas, conciliacion };
  }

  private async respuesta(q: Q, tenantId: string) {
    const f = await this.fila(q);
    const exenciones = (elegidas: string[]) => EXENCIONES.map((e) => ({ ...e, elegida: elegidas.includes(e.clave) }));
    if (f?.estado === 'aplicada') {
      return {
        estado: 'aplicada' as const, porDefecto: false, fechaTransicion: f.fecha_texto as string, exenciones: exenciones(f.exenciones), propuesta: null,
        conciliacion: f.conciliacion as Conciliacion, asientoId: (f.asiento_id ?? null) as string | null, aplicadaEn: new Date(f.aplicada_en).toISOString(),
        aplicadaPor: (f.aplicada_por_nombre ?? null) as string | null, advertencias: [] as string[],
      };
    }
    // Por defecto: el inicio del ejercicio anterior, el del primer período comparativo.
    const fecha = (f?.fecha_texto as string | undefined) ?? `${Number(hoyEnChile().slice(0, 4)) - 1}-01-01`;
    const p = await this.propuesta(q, tenantId, fecha);
    const cuentas = new Map(
      (await q<{ id: string; codigo: string; nombre: string }>(`SELECT id, codigo, nombre FROM cuentas WHERE id = ANY($1::uuid[])`, [p.lineas.map((l) => l.cuentaId)])).map((c) => [c.id, c]),
    );
    return {
      estado: 'borrador' as const, porDefecto: !f, fechaTransicion: fecha, exenciones: exenciones(f?.exenciones ?? []),
      propuesta: {
        ajustes: p.ajustes.map(({ a, efecto }) => ({ tipo: a.tipo, titulo: a.titulo, efectoPatrimonio: efecto, detalle: a.detalle, advertencias: a.advertencias })),
        lineas: p.lineas.map((l) => ({ cuenta: cuentas.get(l.cuentaId)!, debe: l.debe, haber: l.haber })),
        conciliacion: p.conciliacion,
      },
      conciliacion: null, asientoId: null, aplicadaEn: null, aplicadaPor: null,
      advertencias: [...new Set(p.ajustes.flatMap(({ a }) => a.advertencias))],
    };
  }

  obtener(s: Sesion) {
    return this.tx(s, (q) => this.respuesta(q, s.tenantId));
  }

  guardar(s: Sesion, d: z.infer<typeof TransicionSchema>) {
    return this.tx(s, async (q) => {
      if (d.fechaTransicion > hoyEnChile()) throw new BadRequestException('La fecha de transición no puede ser futura');
      const f = await this.fila(q);
      if (f?.estado === 'aplicada') throw new ConflictException('La transición a IFRS ya está aplicada: no se modifica');
      await q(
        `INSERT INTO transicion_ifrs (tenant_id, fecha_transicion, exenciones, actualizado_por) VALUES ($1,$2,$3,$4)
         ON CONFLICT (tenant_id) DO UPDATE SET fecha_transicion = EXCLUDED.fecha_transicion, exenciones = EXCLUDED.exenciones,
           actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
        [s.tenantId, d.fechaTransicion, JSON.stringify([...new Set(d.exenciones)]), s.usuarioId],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'transicion_ifrs', entidadId: null, accion: 'editar', cambios: d, ip: s.ip });
      return this.respuesta(q, s.tenantId);
    });
  }

  /**
   * Registra el asiento de la transición (tipo ajuste, solo libro IFRS, contra resultados acumulados) fechado en la
   * fecha de transición. Esa fecha suele caer en un período ya cerrado: se usa el mismo permiso especial de la
   * transacción que el cierre anual (erpia.cierre_anual), solo dentro de esta transacción. No se aplica dos veces.
   */
  aplicar(s: Sesion) {
    return this.tx(s, async (q) => {
      let f = await this.fila(q);
      if (f?.estado === 'aplicada') throw new ConflictException('La transición a IFRS ya está aplicada');
      if (!f) {
        await q(`INSERT INTO transicion_ifrs (tenant_id, fecha_transicion, actualizado_por) VALUES ($1,$2,$3)`, [
          s.tenantId, `${Number(hoyEnChile().slice(0, 4)) - 1}-01-01`, s.usuarioId,
        ]);
        f = await this.fila(q);
      }
      await q(`SELECT 1 FROM transicion_ifrs FOR UPDATE`);
      const fecha = f!.fecha_texto as string;
      const p = await this.propuesta(q, s.tenantId, fecha);
      let asientoId: string | null = null;
      if (p.lineas.length) {
        await permitirCierreAnual(q);
        asientoId = await registrarAsiento(
          q, s.tenantId,
          { fecha, tipo: 'ajuste', origen: 'transicion_ifrs', origenId: fecha, glosa: `Transición a IFRS al ${fechaTexto(fecha)} (primera adopción)`, lineas: p.lineas, creadoPor: s.usuarioId },
          { automatico: true },
        );
      }
      const diferidos = p.ajustes.find(({ a }) => a.tipo === 'impuestos_diferidos')?.a.detalle as
        | { diferencias: { cuenta: { id: string }; baseIfrs: number; baseTributaria: number; diferencia: number; tasa: number; activoPasivo: string; monto: number }[] }
        | undefined;
      for (const x of diferidos?.diferencias ?? []) {
        await q(
          `INSERT INTO diferencias_temporarias (tenant_id, periodo, cuenta_id, base_ifrs, base_tributaria, diferencia, tasa, activo_pasivo, monto, asiento_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [s.tenantId, fecha.slice(0, 7), x.cuenta.id, x.baseIfrs, x.baseTributaria, x.diferencia, x.tasa, x.activoPasivo, x.monto, asientoId],
        );
      }
      await q(`UPDATE transicion_ifrs SET estado = 'aplicada', asiento_id = $1, conciliacion = $2, aplicada_en = now(), aplicada_por = $3`, [
        asientoId, JSON.stringify(p.conciliacion), s.usuarioId,
      ]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'transicion_ifrs', entidadId: null, accion: 'aplicar',
        cambios: { fecha, asientoId, conciliacion: p.conciliacion.filas }, ip: s.ip,
      });
      return this.respuesta(q, s.tenantId);
    });
  }
}

/** Transición aplicada (para las notas): la fecha y la conciliación. */
export async function transicionAplicada(q: Q): Promise<{ fecha: string; conciliacion: Conciliacion } | null> {
  const [f] = await q<{ fecha: string; conciliacion: Conciliacion }>(
    `SELECT fecha_transicion::text AS fecha, conciliacion FROM transicion_ifrs WHERE estado = 'aplicada'`,
  );
  return f ? { fecha: f.fecha, conciliacion: f.conciliacion } : null;
}
