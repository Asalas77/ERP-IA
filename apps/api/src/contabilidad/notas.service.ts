import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizarRut } from '@erpia/dominio';
import { z } from 'zod';
import { ContextoAjuste, tasaEfectiva } from '../ajustes/calculo';
import { NOMBRE_TRAMO, saldosPorTramo, TRAMOS_DETERIORO } from '../ajustes/deterioro-deudores';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { partidasPorCobrar } from '../cobranza/antiguedad';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { diasEntre, hoyEnChile } from '../comun/fechas';
import { EstadosService, SIN_CIERRES } from './estados.service';
import { Determinacion } from './motor';
import { hechosDelAnio } from '../ifrs/hechos-posteriores.service';
import { datosIfrsNotas } from '../ifrs/notas-datos';
import { ActivoNota, CLAVES_NOTA, ClaveNota, DatosNotas, generarNotas, MovimientoCuenta, NotaGenerada } from './notas';
import { asegurarPlan } from './plan';
import { transicionAplicada } from './transicion.service';

const Fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  .refine((f) => !Number.isNaN(Date.parse(`${f}T00:00:00Z`)), 'La fecha no es válida');

export const NotasConsultaSchema = z.object({ hasta: Fecha.optional() });
export const NotaTextoSchema = z.object({ hasta: Fecha, texto: z.string().max(20000) });
export const EmitirNotasSchema = z.object({ hasta: Fecha });
export const ReabrirNotasSchema = z.object({ hasta: Fecha, motivo: z.string().trim().min(5).max(300) });

interface FilaNota {
  clave: ClaveNota;
  orden: number;
  titulo: string;
  datos: NotaGenerada['datos'];
  texto: string;
  estado: 'borrador' | 'emitida';
  emitida_en: Date | string | null;
  emitida_por_nombre: string | null;
}

/**
 * Notas a los estados financieros de una fecha: se generan desde la contabilidad, el contador edita el texto y al
 * emitirlas quedan fijas (datos y texto). Reabrirlas queda auditado.
 */
@Injectable()
export class NotasService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly estados: EstadosService,
  ) {}

  private tx<T>(s: Sesion, fn: (q: Q) => Promise<T>): Promise<T> {
    return this.db.tx(s.tenantId, async (q) => {
      await asegurarPlan(q, s.tenantId);
      return fn(q);
    });
  }

  /* ------------------------------------------------------------------ datos */

  /** Movimiento del año de una cuenta de saldo acreedor (estimaciones y provisiones), libro IFRS. */
  private async movimiento(q: Q, cuentaId: string, nombre: string, desde: string, hasta: string): Promise<MovimientoCuenta> {
    const [m] = await q<{ inicial: string; cargos: string; usos: string }>(
      `SELECT COALESCE(sum(l.haber - l.debe) FILTER (WHERE a.fecha < $2::date), 0) AS inicial,
              COALESCE(sum(l.haber) FILTER (WHERE a.fecha BETWEEN $2::date AND $3::date), 0) AS cargos,
              COALESCE(sum(l.debe) FILTER (WHERE a.fecha BETWEEN $2::date AND $3::date), 0) AS usos
         FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
        WHERE l.cuenta_id = $1 AND l.libro IN ('ambos', 'ifrs') AND a.fecha <= $3::date AND ${SIN_CIERRES}`,
      [cuentaId, desde, hasta],
    );
    const inicial = Number(m.inicial), cargos = Number(m.cargos), usos = Number(m.usos);
    return { nombre, inicial, cargos, usos, final: inicial + cargos - usos };
  }

  async datos(q: Q, tenantId: string, hasta: string): Promise<DatosNotas> {
    const anio = Number(hasta.slice(0, 4));
    const desde = `${anio}-01-01`, finAnterior = `${anio - 1}-12-31`;
    const e = await this.estados.estadosEn(q, tenantId, { hasta, libro: 'ifrs', comparativo: 'si' });
    const det = new Determinacion(q);
    const lineas = e.situacion.secciones.flatMap((s) => s.lineas);
    const linea = (codigo: string) => lineas.find((l) => l.codigo === codigo);
    const cuentasDe = (codigo: string) => (linea(codigo)?.cuentas ?? []) as { id: string | null; codigo: string; nombre: string; actual: number; anterior: number }[];

    const [t] = await q<Record<string, any>>(`SELECT * FROM tenants WHERE id = $1`, [tenantId]);
    const [previo] = await q(`SELECT 1 FROM asientos WHERE fecha < $1::date LIMIT 1`, [desde]);
    const transicion = await transicionAplicada(q);
    const clases = await q<{ nombre: string; vida_util_financiera_meses: number; vida_util_tributaria_meses: number; valor_residual_pct: string }>(
      `SELECT nombre, vida_util_financiera_meses, vida_util_tributaria_meses, valor_residual_pct FROM clases_activo WHERE activa ORDER BY nombre`,
    );

    // Deudores: antigüedad a la fecha y movimiento de la estimación.
    const partidas = await partidasPorCobrar(q, hasta);
    const tramos = saldosPorTramo(partidas.map((p) => ({ saldo: p.saldo, diasAtraso: diasEntre(p.desde, hasta) })));
    const estimacionDeudores = await det.cuenta('estimacion_deudores');
    const estimacionVnr = await det.cuenta('estimacion_vnr');

    const inventario = cuentasDe('sf_inventarios');
    const suma = (xs: { actual: number; anterior: number }[], k: 'actual' | 'anterior') => xs.reduce((s, x) => s + x[k], 0);
    const vnr = inventario.filter((c) => c.id === estimacionVnr);
    const sinVnr = inventario.filter((c) => c.id !== estimacionVnr);

    // PPE: cada activo con su depreciación IFRS antes del ejercicio y en el ejercicio hasta la fecha.
    const activos = await q<{ clase: string; valor: string; fecha_alta: string; fecha_baja: string | null; antes: string; ejercicio: string }>(
      `SELECT c.nombre AS clase, a.valor_compra AS valor, a.fecha_alta::text AS fecha_alta, a.fecha_baja::text AS fecha_baja,
              COALESCE((SELECT sum(d.monto) FROM depreciaciones d WHERE d.activo_id = a.id AND d.libro = 'ifrs' AND d.periodo < $1), 0) AS antes,
              COALESCE((SELECT sum(d.monto) FROM depreciaciones d WHERE d.activo_id = a.id AND d.libro = 'ifrs' AND d.periodo BETWEEN $1 AND $2), 0) AS ejercicio
         FROM activos a JOIN clases_activo c ON c.id = a.clase_id WHERE a.fecha_alta <= $3::date ORDER BY a.codigo`,
      [desde.slice(0, 7), hasta.slice(0, 7), hasta],
    );

    // Provisiones: las cuentas de beneficios a los empleados y otras provisiones, siempre con la de vacaciones.
    const vacaciones = await det.cuenta('provision_vacaciones');
    const idsProvision = new Set([vacaciones, ...[...cuentasDe('sf_beneficios_empleados'), ...cuentasDe('sf_otras_provisiones_no_corrientes')].map((c) => c.id!).filter(Boolean)]);
    const nombres = new Map((await q<{ id: string; codigo: string; nombre: string }>(`SELECT id, codigo, nombre FROM cuentas WHERE id = ANY($1::uuid[])`, [[...idsProvision]])).map((c) => [c.id, c]));
    const provisiones: MovimientoCuenta[] = [];
    for (const id of idsProvision) {
      const m = await this.movimiento(q, id, nombres.get(id)?.nombre ?? 'Provisión', desde, hasta);
      if (id === vacaciones || m.inicial || m.cargos || m.usos) provisiones.push(m);
    }

    // Impuestos diferidos: la última foto de diferencias hasta la fecha y la conciliación de la tasa efectiva.
    const diferencias = await q<{ codigo: string; nombre: string; base_ifrs: string; base_tributaria: string; diferencia: string; activo_pasivo: 'activo' | 'pasivo'; monto: string }>(
      `WITH ultima AS (
         SELECT x.asiento_id FROM diferencias_temporarias x JOIN asientos a ON a.id = x.asiento_id
          WHERE x.periodo <= $1 AND a.vigente ORDER BY x.periodo DESC, x.creada_en DESC LIMIT 1
       )
       SELECT c.codigo, c.nombre, d.base_ifrs, d.base_tributaria, d.diferencia, d.activo_pasivo, d.monto FROM diferencias_temporarias d JOIN cuentas c ON c.id = d.cuenta_id
        WHERE d.asiento_id = (SELECT asiento_id FROM ultima) ORDER BY c.codigo`,
      [hasta.slice(0, 7)],
    );
    const tasa = await tasaEfectiva(new ContextoAjuste(q, tenantId, hasta));
    // Hito C9.3: revisiones de activos, arrendamientos, indemnización, valor razonable y hechos posteriores.
    const ifrs = await datosIfrsNotas(q, desde, hasta);
    const hechos = await hechosDelAnio(q, anio);

    return {
      hasta, desde, finAnterior,
      entidad: {
        razonSocial: t.razon_social, rut: normalizarRut({ cuerpo: t.rut, dv: t.dv }), nombreFantasia: t.nombre_fantasia ?? null, giro: t.giro ?? null,
        direccion: t.direccion ?? null, comuna: t.comuna ?? null, ciudad: t.ciudad ?? null,
      },
      politica: { norma: e.politica.norma, monedaFuncional: e.politica.monedaFuncional, presentacionGastos: e.politica.presentacionGastos, tasaImpuestoRenta: e.politica.tasaImpuestoRenta },
      // Primeros estados: sin asientos antes del ejercicio, o con la transición a IFRS en el ejercicio comparativo o en este.
      primerosEstados: !previo || (!!transicion && transicion.fecha >= `${anio - 1}-01-01`),
      transicion: transicion ? { fecha: transicion.fecha, filas: transicion.conciliacion.filas } : null,
      clases: clases.map((c) => ({ nombre: c.nombre, vidaFinancieraMeses: c.vida_util_financiera_meses, vidaTributariaMeses: c.vida_util_tributaria_meses, residualPct: Number(c.valor_residual_pct) })),
      efectivo: cuentasDe('sf_efectivo').map((c) => ({ codigo: c.codigo, nombre: c.nombre, actual: c.actual, anterior: c.anterior })),
      deudores: {
        tramos: TRAMOS_DETERIORO.map((k) => ({ nombre: NOMBRE_TRAMO[k], saldo: tramos[k] })),
        bruto: TRAMOS_DETERIORO.reduce((s, k) => s + tramos[k], 0),
        estimacion: await this.movimiento(q, estimacionDeudores, 'Estimación de deudores incobrables', desde, hasta),
      },
      inventarios: { bruto: suma(sinVnr, 'actual'), estimacion: 0 - suma(vnr, 'actual'), brutoAnterior: suma(sinVnr, 'anterior'), estimacionAnterior: 0 - suma(vnr, 'anterior') },
      activos: activos.map(
        (a): ActivoNota => ({ clase: a.clase, valor: Number(a.valor), fechaAlta: a.fecha_alta, fechaBaja: a.fecha_baja, depAntes: Number(a.antes), depEjercicio: Number(a.ejercicio) }),
      ),
      provisiones,
      impuestos: {
        diferencias: diferencias.map((d) => ({
          cuenta: `${d.codigo} ${d.nombre}`, baseIfrs: Number(d.base_ifrs), baseTributaria: Number(d.base_tributaria), diferencia: Number(d.diferencia), activoPasivo: d.activo_pasivo,
          monto: Number(d.monto),
        })),
        saldoActivo: linea('sf_impuestos_diferidos_activo')?.actual ?? 0,
        saldoPasivo: linea('sf_impuestos_diferidos_pasivo')?.actual ?? 0,
        tasa: e.politica.tasaImpuestoRenta,
        conciliacion: { resultadoAntesImpuestos: tasa.resultadoAntesImpuestos, impuestoTeorico: tasa.impuestoTeorico, impuestoDiferido: tasa.impuestoDiferido, tasaEfectivaPct: tasa.tasaEfectivaPct },
      },
      patrimonio: e.patrimonio.filas,
      modeloPpe: e.politica.modeloPpe,
      ...ifrs,
      hechosPosteriores: {
        anio, revisada: !!hechos.revision, completada: hechos.revision?.completada ?? false, fechaAutorizacion: hechos.revision?.fechaAutorizacion ?? null,
        hechos: hechos.hechos.filter((h) => h.tipo === 'no_ajusta' && h.revelar).map((h) => ({ fecha: h.fechaHecho, descripcion: h.descripcion, efecto: h.efectoEstimado })),
      },
    };
  }

  /* ------------------------------------------------------------------ notas */

  private guardadas(q: Q, hasta: string) {
    return q<FilaNota>(
      `SELECT n.clave, n.orden, n.titulo, n.datos, n.texto, n.estado, n.emitida_en, u.nombre AS emitida_por_nombre
         FROM notas_eeff n LEFT JOIN usuarios u ON u.id = n.emitida_por WHERE n.fecha_cierre = $1::date ORDER BY n.orden`,
      [hasta],
    );
  }

  /**
   * Las notas de la fecha: emitidas, tal como se congelaron; si no, las generadas con los datos al día y, si hay un
   * borrador guardado, su texto.
   */
  private async notasEn(q: Q, tenantId: string, hasta: string) {
    const guardadas = await this.guardadas(q, hasta);
    const emitida = guardadas.find((g) => g.estado === 'emitida');
    if (emitida) {
      return {
        hasta, estado: 'emitida' as const, emitidaEn: new Date(emitida.emitida_en!).toISOString(), emitidaPor: emitida.emitida_por_nombre,
        notas: guardadas.map((g) => ({ clave: g.clave, orden: g.orden, titulo: g.titulo, datos: g.datos, texto: g.texto, textoSugerido: g.texto, estado: 'emitida' as const, guardada: true, editada: false })),
      };
    }
    const generadas = generarNotas(await this.datos(q, tenantId, hasta));
    const porClave = new Map(guardadas.map((g) => [g.clave, g]));
    return {
      hasta, estado: guardadas.length ? ('borrador' as const) : ('sin_guardar' as const), emitidaEn: null, emitidaPor: null,
      notas: generadas.map((n) => {
        const g = porClave.get(n.clave);
        const texto = g ? g.texto : n.texto;
        return { clave: n.clave, orden: n.orden, titulo: n.titulo, datos: n.datos, texto, textoSugerido: n.texto, estado: 'borrador' as const, guardada: !!g, editada: texto !== n.texto };
      }),
    };
  }

  obtener(s: Sesion, f: z.infer<typeof NotasConsultaSchema>) {
    return this.tx(s, (q) => this.notasEn(q, s.tenantId, f.hasta ?? hoyEnChile()));
  }

  private async exigirBorrador(q: Q, hasta: string) {
    await q(`SELECT 1 FROM notas_eeff WHERE fecha_cierre = $1::date FOR UPDATE`, [hasta]);
    const [emitida] = await q(`SELECT 1 FROM notas_eeff WHERE fecha_cierre = $1::date AND estado = 'emitida' LIMIT 1`, [hasta]);
    if (emitida) throw new ConflictException('Las notas de esa fecha ya están emitidas: reábrelas para editarlas');
  }

  /** Guarda las notas generadas que falten (borrador) y actualiza los datos de todas. */
  private async guardarGeneradas(q: Q, s: Sesion, hasta: string, generadas: NotaGenerada[]) {
    await q(
      `INSERT INTO notas_eeff (tenant_id, fecha_cierre, clave, orden, titulo, datos, texto, actualizado_por)
       SELECT $1, $2::date, x.clave, x.orden, x.titulo, x.datos, x.texto, $4 FROM jsonb_to_recordset($3::jsonb) AS x(clave text, orden int, titulo text, datos jsonb, texto text)
       ON CONFLICT (tenant_id, fecha_cierre, clave) DO UPDATE SET datos = EXCLUDED.datos, orden = EXCLUDED.orden, titulo = EXCLUDED.titulo`,
      [s.tenantId, hasta, JSON.stringify(generadas), s.usuarioId],
    );
  }

  editar(s: Sesion, clave: string, d: z.infer<typeof NotaTextoSchema>) {
    return this.tx(s, async (q) => {
      if (!CLAVES_NOTA.includes(clave as ClaveNota)) throw new NotFoundException('La nota no existe');
      await this.exigirBorrador(q, d.hasta);
      await this.guardarGeneradas(q, s, d.hasta, generarNotas(await this.datos(q, s.tenantId, d.hasta)));
      const [antes] = await q<{ texto: string }>(`SELECT texto FROM notas_eeff WHERE fecha_cierre = $1::date AND clave = $2`, [d.hasta, clave]);
      await q(`UPDATE notas_eeff SET texto = $3, actualizado_por = $4, actualizado_en = now() WHERE fecha_cierre = $1::date AND clave = $2`, [d.hasta, clave, d.texto, s.usuarioId]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'nota_eeff', entidadId: null, accion: 'editar', cambios: { hasta: d.hasta, clave, antes: antes?.texto ?? null, texto: d.texto }, ip: s.ip,
      });
      return this.notasEn(q, s.tenantId, d.hasta);
    });
  }

  /** Congela las notas: los datos de hoy y el texto (el editado o el generado) quedan fijos. */
  emitir(s: Sesion, d: z.infer<typeof EmitirNotasSchema>) {
    return this.tx(s, async (q) => {
      if (d.hasta > hoyEnChile()) throw new BadRequestException('No se emiten notas de una fecha futura');
      await this.exigirBorrador(q, d.hasta);
      await this.guardarGeneradas(q, s, d.hasta, generarNotas(await this.datos(q, s.tenantId, d.hasta)));
      await q(`UPDATE notas_eeff SET estado = 'emitida', emitida_en = now(), emitida_por = $2 WHERE fecha_cierre = $1::date`, [d.hasta, s.usuarioId]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'notas_eeff', entidadId: null, accion: 'emitir', cambios: { hasta: d.hasta }, ip: s.ip });
      return this.notasEn(q, s.tenantId, d.hasta);
    });
  }

  reabrir(s: Sesion, d: z.infer<typeof ReabrirNotasSchema>) {
    return this.tx(s, async (q) => {
      const [emitida] = await q(`SELECT 1 FROM notas_eeff WHERE fecha_cierre = $1::date AND estado = 'emitida' LIMIT 1 FOR UPDATE`, [d.hasta]);
      if (!emitida) throw new ConflictException('Las notas de esa fecha no están emitidas');
      await q(`UPDATE notas_eeff SET estado = 'borrador', emitida_en = NULL, emitida_por = NULL WHERE fecha_cierre = $1::date`, [d.hasta]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'notas_eeff', entidadId: null, accion: 'reabrir', cambios: { hasta: d.hasta, motivo: d.motivo }, ip: s.ip });
      return this.notasEn(q, s.tenantId, d.hasta);
    });
  }
}
