import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { fechaIso, hoyEnChile } from '../comun/fechas';
import { aResumen } from './consultas';
import { Determinacion, LineaNueva, registrarSinValidarCuentas, reversarAsiento } from './motor';
import { asegurarPlan, TipoAuxiliar } from './plan';
import { advertenciaRentaAnual } from '../renta/aviso-cierre';

export const ReabrirEjercicioSchema = z.object({ motivo: z.string().trim().min(5).max(300) });

/** Saldo deudor (debe − haber) de una combinación de cuenta, auxiliar y centro de costo, en cada libro. */
interface Saldo {
  cuentaId: string;
  auxiliarTipo: TipoAuxiliar | null;
  auxiliarId: string | null;
  centroCostoId: string | null;
  ifrs: number;
  tributario: number;
}

/**
 * Líneas que llevan cada saldo a su lado (deudor al debe, acreedor al haber). Si los dos libros dan lo mismo va una
 * línea para ambos; si no, una línea IFRS y otra tributaria.
 */
export function lineasDeSaldos(saldos: Saldo[]): LineaNueva[] {
  const lineas: LineaNueva[] = [];
  const linea = (s: Saldo, monto: number, libro: LineaNueva['libro']) => {
    if (!monto) return;
    lineas.push({
      cuentaId: s.cuentaId, debe: monto > 0 ? monto : 0, haber: monto < 0 ? -monto : 0, libro, centroCostoId: s.centroCostoId,
      auxiliarTipo: s.auxiliarTipo, auxiliarId: s.auxiliarId,
    });
  };
  for (const s of saldos) {
    if (s.ifrs === s.tributario) linea(s, s.ifrs, 'ambos');
    else {
      linea(s, s.ifrs, 'ifrs');
      linea(s, s.tributario, 'tributario');
    }
  }
  // Primero el debe, después el haber.
  return lineas.sort((a, b) => (b.debe > 0 ? 1 : 0) - (a.debe > 0 ? 1 : 0));
}

const SALDOS_SQL = (filtro: string) => `
  SELECT l.cuenta_id, l.auxiliar_tipo, l.auxiliar_id, l.centro_costo_id,
         COALESCE(sum(l.debe - l.haber) FILTER (WHERE l.libro IN ('ambos', 'ifrs')), 0) AS ifrs,
         COALESCE(sum(l.debe - l.haber) FILTER (WHERE l.libro IN ('ambos', 'tributario')), 0) AS tributario
    FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id JOIN cuentas c ON c.id = l.cuenta_id
   WHERE ${filtro}
   GROUP BY l.cuenta_id, l.auxiliar_tipo, l.auxiliar_id, l.centro_costo_id
   ORDER BY min(c.codigo), l.centro_costo_id NULLS FIRST, l.auxiliar_id NULLS FIRST`;

async function saldos(q: Q, filtro: string, params: unknown[]): Promise<Saldo[]> {
  const filas = await q<{ cuenta_id: string; auxiliar_tipo: TipoAuxiliar | null; auxiliar_id: string | null; centro_costo_id: string | null; ifrs: string; tributario: string }>(
    SALDOS_SQL(filtro),
    params,
  );
  return filas
    .map((f) => ({ cuentaId: f.cuenta_id, auxiliarTipo: f.auxiliar_tipo, auxiliarId: f.auxiliar_id, centroCostoId: f.centro_costo_id, ifrs: Number(f.ifrs), tributario: Number(f.tributario) }))
    .filter((s) => s.ifrs !== 0 || s.tributario !== 0);
}

/** Habilita, solo en esta transacción, los asientos en un período cerrado (ver la migración 011): el cierre anual y la transición a IFRS. */
export const permitirCierreAnual = (q: Q) => q(`SELECT set_config('erpia.cierre_anual', 'on', true)`);

/**
 * Cierre anual: salda las cuentas de resultado contra el resultado del ejercicio (asiento de cierre al 31-12) y abre el
 * año siguiente con los saldos de balance (asiento de apertura al 01-01), en una sola transacción. Reabrir reversa los
 * dos asientos.
 */
@Injectable()
export class CierreService {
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

  /** Años con asientos (o con ejercicio registrado) y su estado, del más reciente al más antiguo. */
  listar(s: Sesion) {
    return this.tx(s, async (q) => {
      const filas = await q(
        `SELECT y.anio, e.estado, e.asiento_cierre_id, e.asiento_apertura_id, u.nombre AS cerrado_por, e.cerrado_en,
                (SELECT count(*)::int FROM asientos a WHERE a.anio = y.anio) AS asientos,
                (SELECT count(*)::int FROM periodos p WHERE p.anio = y.anio AND p.estado = 'cerrado') AS meses_cerrados
           FROM (SELECT DISTINCT anio FROM asientos UNION SELECT anio FROM ejercicios) y
           LEFT JOIN ejercicios e ON e.anio = y.anio LEFT JOIN usuarios u ON u.id = e.cerrado_por
          ORDER BY y.anio DESC`,
      );
      return filas.map(aEjercicio);
    });
  }

  private async ejercicioEn(q: Q, anio: number) {
    const [f] = await q(
      `SELECT $1::int AS anio, e.estado, e.asiento_cierre_id, e.asiento_apertura_id, u.nombre AS cerrado_por, e.cerrado_en,
              (SELECT count(*)::int FROM asientos a WHERE a.anio = $1) AS asientos,
              (SELECT count(*)::int FROM periodos p WHERE p.anio = $1 AND p.estado = 'cerrado') AS meses_cerrados
         FROM (SELECT 1) x LEFT JOIN ejercicios e ON e.anio = $1 LEFT JOIN usuarios u ON u.id = e.cerrado_por`,
      [anio],
    );
    return aEjercicio(f);
  }

  cerrar(s: Sesion, anio: number) {
    return this.tx(s, async (q) => {
      if (anio >= Number(hoyEnChile().slice(0, 4))) throw new BadRequestException(`El ejercicio ${anio} aún no termina: se cierra desde el 1 de enero de ${anio + 1}`);
      await q(`INSERT INTO ejercicios (tenant_id, anio) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [s.tenantId, anio]);
      const [e] = await q<{ estado: string }>(`SELECT estado FROM ejercicios WHERE anio = $1 FOR UPDATE`, [anio]);
      if (e.estado === 'cerrado') throw new ConflictException(`El ejercicio ${anio} ya está cerrado`);
      // Se bloquean los 12 meses (en orden) antes de revisarlos: un asiento en curso en un mes abierto y sin asientos
      // termina antes, y uno nuevo espera al cierre y después lo encuentra cerrado (exigirPeriodoAbierto usa FOR SHARE).
      await q(`INSERT INTO periodos (tenant_id, anio, mes) SELECT $1, $2, m FROM generate_series(1, 12) AS m ON CONFLICT DO NOTHING`, [s.tenantId, anio]);
      await q(`SELECT 1 FROM periodos WHERE anio = $1 ORDER BY mes FOR UPDATE`, [anio]);

      // Los 12 meses cerrados; los que no tienen asientos se cierran en este acto.
      const meses = await q<{ mes: number; estado: string | null; asientos: number }>(
        `SELECT m.mes, p.estado, (SELECT count(*)::int FROM asientos a WHERE a.anio = $1
                   AND a.fecha >= make_date($1::int, m.mes, 1) AND a.fecha < (make_date($1::int, m.mes, 1) + interval '1 month')) AS asientos
           FROM generate_series(1, 12) AS m(mes) LEFT JOIN periodos p ON p.anio = $1 AND p.mes = m.mes ORDER BY m.mes`,
        [anio],
      );
      const abiertos = meses.filter((m) => m.estado !== 'cerrado' && m.asientos > 0).map((m) => `${String(m.mes).padStart(2, '0')}-${anio}`);
      if (abiertos.length) throw new ConflictException(`Antes cierra ${abiertos.length === 1 ? 'el mes' : 'los meses'} ${abiertos.join(', ')}: tienen asientos y siguen abiertos`);

      const [apertura] = await q<{ numero: number; anio: number }>(
        `SELECT numero, anio FROM asientos WHERE tipo = 'apertura' AND vigente AND anio = $1 AND origen IS DISTINCT FROM 'apertura_anual' ORDER BY numero LIMIT 1`,
        [anio + 1],
      );
      if (apertura) {
        throw new ConflictException(
          `Ya hay un asiento de apertura en ${anio + 1} (N° ${apertura.numero}/${apertura.anio}) que no viene de un cierre anual: reversalo primero, porque el cierre genera la apertura con los saldos del libro`,
        );
      }

      await permitirCierreAnual(q);
      const det = new Determinacion(q);
      const resultadoEjercicio = await det.cuenta('resultado_ejercicio');
      const acumulados = await det.cuenta('resultados_acumulados');
      const desde = `${anio}-01-01`, hasta = `${anio}-12-31`;

      // 1. Cierre: cada cuenta de resultado del año queda en cero contra el resultado del ejercicio.
      const resultados = await saldos(q, `a.fecha BETWEEN $1 AND $2 AND c.tipo IN ('ingreso', 'costo', 'gasto')`, [desde, hasta]);
      const totalResultado = { ifrs: resultados.reduce((t, x) => t + x.ifrs, 0), tributario: resultados.reduce((t, x) => t + x.tributario, 0) };
      const lineasCierre = lineasDeSaldos([
        ...resultados.map((x) => ({ ...x, ifrs: -x.ifrs, tributario: -x.tributario })),
        { cuentaId: resultadoEjercicio, auxiliarTipo: null, auxiliarId: null, centroCostoId: null, ...totalResultado },
      ]);
      const cierreId = lineasCierre.length
        ? await registrarSinValidarCuentas(q, s.tenantId, {
            fecha: hasta, tipo: 'cierre', origen: 'cierre_anual', origenId: String(anio), glosa: `Cierre del ejercicio ${anio}`, lineas: lineasCierre, creadoPor: s.usuarioId,
          })
        : null;

      // 2. Apertura: saldos de balance al 31-12 desde el origen del libro (sin las aperturas de cierres anteriores, que
      //    repiten saldos), con sus auxiliares y centros de costo. El resultado del ejercicio y los resultados de años
      //    anteriores que no se cerraron pasan a resultados acumulados.
      const balance = await saldos(
        q,
        `a.fecha <= $1 AND COALESCE(a.origen, '') <> 'apertura_anual' AND c.tipo IN ('activo', 'pasivo', 'patrimonio')`,
        [hasta],
      );
      const anteriores = await saldos(q, `a.fecha < $1 AND COALESCE(a.origen, '') <> 'apertura_anual' AND c.tipo IN ('ingreso', 'costo', 'gasto')`, [desde]);
      const traspaso = { ifrs: 0, tributario: 0 };
      for (const x of [...balance.filter((b) => b.cuentaId === resultadoEjercicio), ...anteriores]) {
        traspaso.ifrs += x.ifrs;
        traspaso.tributario += x.tributario;
      }
      const aLlevar = balance.filter((b) => b.cuentaId !== resultadoEjercicio);
      const base = aLlevar.find((b) => b.cuentaId === acumulados && !b.auxiliarId && !b.centroCostoId);
      if (base) {
        base.ifrs += traspaso.ifrs;
        base.tributario += traspaso.tributario;
      } else {
        aLlevar.push({ cuentaId: acumulados, auxiliarTipo: null, auxiliarId: null, centroCostoId: null, ...traspaso });
      }
      const lineasApertura = lineasDeSaldos(aLlevar);
      const aperturaId = lineasApertura.length
        ? await registrarSinValidarCuentas(q, s.tenantId, {
            fecha: `${anio + 1}-01-01`, tipo: 'apertura', origen: 'apertura_anual', origenId: String(anio + 1), glosa: `Apertura del ejercicio ${anio + 1} (cierre de ${anio})`,
            lineas: lineasApertura, creadoPor: s.usuarioId,
          })
        : null;

      await q(
        `UPDATE ejercicios SET estado = 'cerrado', asiento_cierre_id = $2, asiento_apertura_id = $3, cerrado_por = $4, cerrado_en = now() WHERE anio = $1`,
        [anio, cierreId, aperturaId, s.usuarioId],
      );
      await q(
        `INSERT INTO periodos (tenant_id, anio, mes, estado, cerrado_por, cerrado_en)
         SELECT $1, $2, m, 'cerrado', $3, now() FROM generate_series(1, 12) AS m
         ON CONFLICT (tenant_id, anio, mes) DO UPDATE SET estado = 'cerrado', cerrado_por = EXCLUDED.cerrado_por, cerrado_en = EXCLUDED.cerrado_en
          WHERE periodos.estado <> 'cerrado'`,
        [s.tenantId, anio, s.usuarioId],
      );
      const totales = {
        resultadoIfrs: -totalResultado.ifrs,
        resultadoTributario: -totalResultado.tributario,
        cuentas: new Set([...lineasCierre, ...lineasApertura].map((l) => l.cuentaId)).size,
      };
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'ejercicio', entidadId: null, accion: 'cerrar',
        cambios: { anio, asientoCierreId: cierreId, asientoAperturaId: aperturaId, ...totales }, ip: s.ip,
      });
      const resumen = async (id: string | null) => (id ? aResumen((await q(`SELECT * FROM asientos WHERE id = $1`, [id]))[0]) : null);
      // Hito C9.1: la renta anual sin contabilizar no bloquea el cierre, pero se avisa.
      const renta = await advertenciaRentaAnual(q, s.tenantId, anio);
      return {
        ...(await this.ejercicioEn(q, anio)), ...totales, asientoCierre: await resumen(cierreId), asientoApertura: await resumen(aperturaId), totales,
        advertencias: renta ? [renta] : [],
      };
    });
  }

  reabrir(s: Sesion, anio: number, d: z.infer<typeof ReabrirEjercicioSchema>) {
    return this.tx(s, async (q) => {
      const [e] = await q<{ estado: string; asiento_cierre_id: string | null; asiento_apertura_id: string | null }>(
        `SELECT estado, asiento_cierre_id, asiento_apertura_id FROM ejercicios WHERE anio = $1 FOR UPDATE`,
        [anio],
      );
      if (!e) throw new NotFoundException(`El ejercicio ${anio} no está cerrado`);
      if (e.estado !== 'cerrado') throw new ConflictException(`El ejercicio ${anio} no está cerrado`);
      const [enero] = await q<{ estado: string }>(`SELECT estado FROM periodos WHERE anio = $1 AND mes = 1`, [anio + 1]);
      if (enero?.estado === 'cerrado') throw new ConflictException(`Reabre primero 01-${anio + 1}: la apertura del ejercicio ${anio + 1} está en un mes cerrado`);

      await permitirCierreAnual(q);
      const reversas: string[] = [];
      // Cada reversa lleva la fecha de su asiento: diciembre sigue cerrado, pero esta transacción lo admite.
      for (const id of [e.asiento_apertura_id, e.asiento_cierre_id]) {
        if (!id) continue;
        const [a] = await q<{ fecha: Date | string; vigente: boolean }>(`SELECT fecha, vigente FROM asientos WHERE id = $1`, [id]);
        if (!a?.vigente) continue;
        reversas.push(await reversarAsiento(q, s.tenantId, id, { fecha: fechaIso(a.fecha)!, glosa: `Reapertura del ejercicio ${anio}: ${d.motivo}`, creadoPor: s.usuarioId }));
      }
      await q(`UPDATE ejercicios SET estado = 'abierto', asiento_cierre_id = NULL, asiento_apertura_id = NULL, cerrado_por = NULL, cerrado_en = NULL WHERE anio = $1`, [anio]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'ejercicio', entidadId: null, accion: 'reabrir',
        cambios: { anio, motivo: d.motivo, asientoCierreId: e.asiento_cierre_id, asientoAperturaId: e.asiento_apertura_id, reversas }, ip: s.ip,
      });
      return { ...(await this.ejercicioEn(q, anio)), reversas };
    });
  }
}

function aEjercicio(f: Record<string, any>) {
  return {
    anio: Number(f.anio),
    estado: (f.estado ?? 'abierto') as 'abierto' | 'cerrado',
    asientos: Number(f.asientos ?? 0),
    mesesCerrados: Number(f.meses_cerrados ?? 0),
    asientoCierreId: (f.asiento_cierre_id ?? null) as string | null,
    asientoAperturaId: (f.asiento_apertura_id ?? null) as string | null,
    cerradoPor: f.estado === 'cerrado' ? ((f.cerrado_por ?? null) as string | null) : null,
    cerradoEn: f.estado === 'cerrado' && f.cerrado_en ? new Date(f.cerrado_en).toISOString() : null,
  };
}
