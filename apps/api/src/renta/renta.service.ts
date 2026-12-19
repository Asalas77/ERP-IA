import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizarRut, parsearRut } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { TASA_POR_REGIMEN } from '../contabilidad/estados.service';
import { Determinacion as DeterminacionCuentas, Partida, registrarAsiento, reversarAsiento } from '../contabilidad/motor';
import { asegurarPlan } from '../contabilidad/plan';
import {
  AjusteRenta, calcularRenta, CLAVES_ESPECIALES, correccionCapital, Determinacion, Regimen, Socio, TratamientoCuenta,
} from './calculo';
import {
  clasesDeActivos, cuentaDeClave, determinacionCerrada, FilaDeterminacion, filaDeterminacion, leerDatos, registrosDelAnio, saldosLibro, socios,
} from './datos';

/*
 * Renta anual (hito C9.1): determinación de la renta líquida imponible con su flujo borrador → aprobada →
 * contabilizada, ajustes manuales, socios y tratamiento tributario de cuentas. Todas las reglas están por validar con
 * el contador (ver calculo.ts).
 */

export const AnioSchema = z.coerce.number().int().min(2000).max(2100);
const Monto = z.number().int('Los montos van en pesos enteros').min(0, 'Los montos no pueden ser negativos').max(1e13);

export const ParametrosRentaSchema = z.object({
  /** Porcentaje (0 a 50); null vuelve a la tasa del régimen. */
  tasa: z.number().min(0).max(50).nullable().optional(),
  perdidaArrastreInicial: Monto.optional(),
});

export const SaldosRegistrosSchema = z.object({ rai: Monto, rex: Monto, sac: Monto, ddan: Monto });

export const AjusteRentaSchema = z
  .object({
    tipo: z.enum(['linea', 'reemplazo']),
    /** reemplazo: la clave de la línea automática (o cm_existencias, ddan_movimiento). */
    clave: z.string().trim().min(1).max(80).optional(),
    /** linea: la sección de la línea manual. */
    seccion: z.enum(['agregado', 'deduccion']).optional(),
    glosa: z.string().trim().min(2).max(200).optional(),
    /** linea: la sección decide el signo (agregado suma, deducción resta; se usa el valor absoluto). reemplazo: el efecto en la RLI, con signo. */
    monto: z.number().int('Los montos van en pesos enteros').min(-1e13).max(1e13),
    motivo: z.string().trim().min(5).max(300),
  })
  .superRefine((d, ctx) => {
    if (d.tipo === 'linea') {
      if (!d.seccion) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['seccion'], message: 'Indica si la línea es un agregado o una deducción' });
      if (!d.glosa) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['glosa'], message: 'Indica la glosa de la línea' });
      if (d.monto === 0) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['monto'], message: 'El monto de una línea manual no puede ser 0' });
    } else if (!d.clave) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['clave'], message: 'Indica la línea que reemplazas' });
    }
  });

export const ReabrirRentaSchema = z.object({ motivo: z.string().trim().min(5).max(300) });

export const SociosSchema = z
  .array(
    z.object({
      rut: z.string().trim().min(3).max(20),
      nombre: z.string().trim().min(2).max(100),
      porcentaje: z.number().gt(0, 'El porcentaje debe ser mayor que 0').max(100),
    }),
  )
  .max(200);

export const TratamientoSchema = z.object({ tratamiento: z.enum(['normal', 'agregado', 'deduccion']) });

const RESULTADO = ['ingreso', 'costo', 'gasto'];
const iso = (f: Date | string | null) => (f ? new Date(f).toISOString() : null);

@Injectable()
export class RentaService {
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

  /* ------------------------------------------------------------------ determinación */

  obtener(s: Sesion, anio: number): Promise<Determinacion> {
    return this.tx(s, async (q) => (await this.determinacionEn(q, s.tenantId, anio)).determinacion);
  }

  /**
   * La determinación vigente de un año: la congelada si está aprobada o contabilizada; si no, calculada en vivo (sin
   * guardar). La usan también el F22 y el cierre anual.
   */
  async determinacionEn(q: Q, tenantId: string, anio: number): Promise<{ determinacion: Determinacion; fila: FilaDeterminacion | undefined }> {
    const fila = await filaDeterminacion(q, anio);
    if (fila && fila.estado !== 'borrador' && fila.resultado) return { determinacion: await this.congelada(q, fila), fila };
    return { determinacion: await this.calcularEn(q, tenantId, anio, fila), fila };
  }

  calcular(s: Sesion, anio: number) {
    return this.tx(s, async (q) => {
      const fila = await this.borrador(q, s, anio);
      const d = await this.guardarCalculo(q, s.tenantId, anio, fila);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'determinacion_renta', entidadId: fila.id, accion: 'calcular',
        cambios: { anio, rli: d.rli, impuesto: d.impuesto, resultado: d.resultado }, ip: s.ip,
      });
      return d;
    });
  }

  parametros(s: Sesion, anio: number, p: z.infer<typeof ParametrosRentaSchema>) {
    return this.tx(s, async (q) => {
      const fila = await this.borrador(q, s, anio);
      if (p.perdidaArrastreInicial !== undefined && (await determinacionCerrada(q, anio - 1))) {
        throw new BadRequestException(`La pérdida de arrastre inicial viene de la determinación aprobada de ${anio - 1}: no se ingresa a mano`);
      }
      if (p.tasa !== undefined) await q(`UPDATE determinaciones_renta SET tasa = $2 WHERE id = $1`, [fila.id, p.tasa]);
      if (p.perdidaArrastreInicial !== undefined) await q(`UPDATE determinaciones_renta SET perdida_arrastre_inicial = $2 WHERE id = $1`, [fila.id, p.perdidaArrastreInicial]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'determinacion_renta', entidadId: fila.id, accion: 'parametros', cambios: { anio, ...p }, ip: s.ip });
      return this.guardarCalculo(q, s.tenantId, anio, (await filaDeterminacion(q, anio))!);
    });
  }

  saldosRegistros(s: Sesion, anio: number, d: z.infer<typeof SaldosRegistrosSchema>) {
    return this.tx(s, async (q) => {
      const fila = await this.borrador(q, s, anio);
      if (await registrosDelAnio(q, anio - 1)) {
        throw new BadRequestException(`Los saldos iniciales de los registros vienen de la determinación aprobada de ${anio - 1}: no se ingresan a mano`);
      }
      await q(`UPDATE determinaciones_renta SET saldos_iniciales_registros = $2 WHERE id = $1`, [fila.id, JSON.stringify(d)]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'determinacion_renta', entidadId: fila.id, accion: 'saldos_registros', cambios: { anio, ...d }, ip: s.ip });
      return this.guardarCalculo(q, s.tenantId, anio, (await filaDeterminacion(q, anio))!);
    });
  }

  agregarAjuste(s: Sesion, anio: number, d: z.infer<typeof AjusteRentaSchema>) {
    return this.tx(s, async (q) => {
      const fila = await this.borrador(q, s, anio);
      let ajustes = fila.ajustes;
      if (d.tipo === 'reemplazo') {
        const clave = d.clave!;
        if (clave === 'base') throw new BadRequestException('El resultado tributario del año (base) no se reemplaza: corrige los asientos o agrega una línea');
        const actual = await this.calcularEn(q, s.tenantId, anio, fila);
        const especial = (CLAVES_ESPECIALES as readonly string[]).includes(clave);
        if (especial && actual.regimen !== 'semi_integrado') throw new BadRequestException(`La clave ${clave} solo aplica al régimen semi integrado`);
        if (!especial && !actual.lineas.some((l) => l.clave === clave && l.origen === 'automatica')) {
          throw new BadRequestException(`No hay una línea automática con la clave ${clave}`);
        }
        ajustes = ajustes.filter((a) => !(a.tipo === 'reemplazo' && a.clave === clave));
      }
      const [u] = await q<{ nombre: string }>(`SELECT nombre FROM usuarios WHERE id = $1`, [s.usuarioId]);
      const ajuste: AjusteRenta = {
        id: randomUUID(), tipo: d.tipo, clave: d.tipo === 'reemplazo' ? d.clave! : null, seccion: d.tipo === 'linea' ? d.seccion! : null,
        glosa: d.glosa ?? null, monto: d.monto, motivo: d.motivo, usuario: u?.nombre ?? null, fecha: new Date().toISOString(),
      };
      ajustes = [...ajustes, ajuste];
      await q(`UPDATE determinaciones_renta SET ajustes = $2 WHERE id = $1`, [fila.id, JSON.stringify(ajustes)]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'determinacion_renta', entidadId: fila.id, accion: 'agregar_ajuste', cambios: { anio, ajuste }, ip: s.ip });
      return this.guardarCalculo(q, s.tenantId, anio, { ...fila, ajustes });
    });
  }

  quitarAjuste(s: Sesion, anio: number, ajusteId: string) {
    return this.tx(s, async (q) => {
      const fila = await filaDeterminacion(q, anio, true);
      const ajuste = fila?.ajustes.find((a) => a.id === ajusteId);
      if (!fila || !ajuste) throw new NotFoundException('El ajuste no existe');
      this.exigirBorrador(fila);
      const ajustes = fila.ajustes.filter((a) => a.id !== ajusteId);
      await q(`UPDATE determinaciones_renta SET ajustes = $2 WHERE id = $1`, [fila.id, JSON.stringify(ajustes)]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'determinacion_renta', entidadId: fila.id, accion: 'quitar_ajuste', cambios: { anio, ajuste }, ip: s.ip });
      return this.guardarCalculo(q, s.tenantId, anio, { ...fila, ajustes });
    });
  }

  /* ------------------------------------------------------------------ flujo */

  aprobar(s: Sesion, anio: number) {
    return this.tx(s, async (q) => {
      if (anio >= Number(hoyEnChile().slice(0, 4))) throw new BadRequestException(`El año ${anio} aún no termina: su renta se aprueba desde el 1 de enero de ${anio + 1}`);
      const fila = await this.borrador(q, s, anio);
      const d = await this.calcularEn(q, s.tenantId, anio, fila);
      const [u] = await q<{ nombre: string }>(`SELECT nombre FROM usuarios WHERE id = $1`, [s.usuarioId]);
      const ahora = new Date().toISOString();
      const congelada: Determinacion = { ...d, estado: 'aprobada', guardada: true, aprobadaPor: u?.nombre ?? null, aprobadaEn: ahora };
      await q(
        `UPDATE determinaciones_renta SET estado = 'aprobada', regimen = $2, resultado = $3, aprobada_por = $4, aprobada_en = $5, actualizada_en = now() WHERE id = $1`,
        [fila.id, d.regimen, JSON.stringify(congelada), s.usuarioId, ahora],
      );
      if (d.registros.aplica) {
        await q(
          `INSERT INTO registros_tributarios (tenant_id, anio, registro, saldo_inicial, reajuste, movimientos, saldo_final)
           SELECT $1, $2, x.registro, x.saldo_inicial, x.reajuste, x.movimientos, x.saldo_final
             FROM jsonb_to_recordset($3::jsonb) AS x(registro text, saldo_inicial bigint, reajuste bigint, movimientos jsonb, saldo_final bigint)`,
          [
            s.tenantId, anio,
            JSON.stringify(d.registros.registros.map((r) => ({ registro: r.registro, saldo_inicial: r.saldoInicial, reajuste: r.reajuste, movimientos: r.movimientos, saldo_final: r.saldoFinal }))),
          ],
        );
      }
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'determinacion_renta', entidadId: fila.id, accion: 'aprobar',
        cambios: { anio, regimen: d.regimen, rli: d.rli, impuesto: d.impuesto, resultado: d.resultado, perdidaArrastreFinal: d.perdidaArrastreFinal }, ip: s.ip,
      });
      return (await this.determinacionEn(q, s.tenantId, anio)).determinacion;
    });
  }

  /**
   * Registra la provisión del impuesto (los dos libros) y la corrección monetaria (solo libro tributario) al 31-12, con
   * los montos congelados al aprobar.
   */
  contabilizar(s: Sesion, anio: number) {
    return this.tx(s, async (q) => {
      const fila = await filaDeterminacion(q, anio, true);
      if (!fila || fila.estado === 'borrador') throw new ConflictException(`Aprueba primero la determinación de la renta de ${anio}`);
      if (fila.estado === 'contabilizada') throw new ConflictException(`La determinación de la renta de ${anio} ya está contabilizada`);
      const r = fila.resultado!;
      if (fila.regimen === 'pro_pyme_transparente') throw new BadRequestException('En el régimen transparente la empresa no paga impuesto de primera categoría');
      if (r.impuesto === 0 && r.ppm.nominal === 0) throw new BadRequestException(`La renta de ${anio} no tiene impuesto ni PPM que provisionar`);
      const [dic] = await q<{ cerrado: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM periodos WHERE anio = $1 AND mes = 12 AND estado = 'cerrado')
             OR EXISTS (SELECT 1 FROM ejercicios WHERE anio = $1 AND estado = 'cerrado') AS cerrado`,
        [anio],
      );
      if (dic.cerrado) throw new ConflictException(`Diciembre de ${anio} está cerrado: reábrelo en Contabilidad › Cierre para registrar la provisión`);

      const fin = `${anio}-12-31`;
      const det = new DeterminacionCuentas(q);
      // Provisión: Debe impuesto a la renta / Haber PPM (saldo tributario al 31-12) y el impuesto por pagar por la diferencia.
      const ppmCuenta = await cuentaDeClave(q, 'ppm');
      const saldoPpm = Math.max(0, ppmCuenta ? ((await saldosLibro(q, 'tributario', null, fin)).get(ppmCuenta) ?? 0) : 0);
      const p = new Partida(det);
      await p.debe('impuesto_renta', r.impuesto);
      await p.haber('ppm', saldoPpm);
      await p.haber('impuesto_renta_por_pagar', r.impuesto - saldoPpm);
      const provision = p.resultado();
      const provisionId = provision.length
        ? await registrarAsiento(
            q, s.tenantId,
            { fecha: fin, tipo: 'automatico', origen: 'renta_anual', origenId: String(anio), glosa: `Provisión del impuesto a la renta ${anio} (año tributario ${anio + 1})`, lineas: provision, creadoPor: s.usuarioId },
            { automatico: true },
          )
        : null;

      // Corrección monetaria (solo libro tributario).
      let cmId: string | null = null;
      const cm = r.correccionMonetaria;
      if (fila.regimen === 'semi_integrado' && cm.aplica) {
        const libro = 'tributario' as const;
        const c = new Partida(det);
        const capital = correccionCapital(cm);
        await c.debe('correccion_monetaria', capital, { libro });
        await c.haber('revalorizacion_capital_propio', capital, { libro });
        const clases = await clasesDeActivos(q, cm.activos.map((a) => a.activoId));
        for (const a of cm.activos) {
          const clase = clases.get(a.activoId);
          if (!clase || !a.correccion) continue;
          await c.debe({ cuentaId: await det.cuenta('activo_fijo', clase) }, a.correccion, { libro, glosa: `Corrección monetaria ${a.codigo}` });
          await c.haber('correccion_monetaria', a.correccion, { libro });
        }
        await c.debe('inventario', cm.existencias, { libro });
        await c.haber('correccion_monetaria', cm.existencias, { libro });
        const lineas = c.resultado();
        if (lineas.length) {
          cmId = await registrarAsiento(
            q, s.tenantId,
            { fecha: fin, tipo: 'automatico', origen: 'correccion_monetaria', origenId: String(anio), glosa: `Corrección monetaria ${anio} (libro tributario)`, lineas, creadoPor: s.usuarioId },
            { automatico: true },
          );
        }
      }
      await q(
        `UPDATE determinaciones_renta SET estado = 'contabilizada', asiento_provision_id = $2, asiento_cm_id = $3, actualizada_en = now() WHERE id = $1`,
        [fila.id, provisionId, cmId],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'determinacion_renta', entidadId: fila.id, accion: 'contabilizar',
        cambios: { anio, asientoProvisionId: provisionId, asientoCmId: cmId, impuesto: r.impuesto, saldoPpm }, ip: s.ip,
      });
      return (await this.determinacionEn(q, s.tenantId, anio)).determinacion;
    });
  }

  /** Vuelve a borrador: reversa los asientos (si los hay) y borra los registros del año. */
  reabrir(s: Sesion, anio: number, d: z.infer<typeof ReabrirRentaSchema>) {
    return this.tx(s, async (q) => {
      const fila = await filaDeterminacion(q, anio, true);
      if (!fila || fila.estado === 'borrador') throw new ConflictException(`La determinación de la renta de ${anio} no está aprobada`);
      if (await determinacionCerrada(q, anio + 1)) {
        throw new ConflictException(`La determinación de ${anio + 1} está aprobada y usa los saldos de ${anio}: reábrela primero`);
      }
      const reversas: string[] = [];
      for (const id of [fila.asiento_cm_id, fila.asiento_provision_id]) {
        if (!id) continue;
        const [a] = await q<{ vigente: boolean }>(`SELECT vigente FROM asientos WHERE id = $1`, [id]);
        if (!a?.vigente) continue;
        reversas.push(await reversarAsiento(q, s.tenantId, id, { glosa: `Reapertura de la renta ${anio}: ${d.motivo}`, creadoPor: s.usuarioId }));
      }
      await q(`DELETE FROM registros_tributarios WHERE anio = $1`, [anio]);
      await q(
        `UPDATE determinaciones_renta SET estado = 'borrador', asiento_provision_id = NULL, asiento_cm_id = NULL, aprobada_por = NULL, aprobada_en = NULL,
                actualizada_en = now() WHERE id = $1`,
        [fila.id],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'determinacion_renta', entidadId: fila.id, accion: 'reabrir',
        cambios: { anio, motivo: d.motivo, estadoAnterior: fila.estado, reversas }, ip: s.ip,
      });
      return this.guardarCalculo(q, s.tenantId, anio, (await filaDeterminacion(q, anio))!);
    });
  }

  /* ------------------------------------------------------------------ socios y tratamientos */

  listarSocios(s: Sesion): Promise<Socio[]> {
    return this.tx(s, (q) => socios(q));
  }

  guardarSocios(s: Sesion, lista: z.infer<typeof SociosSchema>) {
    return this.tx(s, async (q) => {
      const filas = lista.map((x, i) => {
        const rut = parsearRut(x.rut);
        if (!rut) throw new BadRequestException(`Socio ${i + 1}: el RUT ${x.rut} no es válido`);
        return { rut: normalizarRut(rut), nombre: x.nombre, porcentaje: Math.round(x.porcentaje * 10_000) / 10_000 };
      });
      const repetido = filas.find((f, i) => filas.findIndex((g) => g.rut === f.rut) !== i);
      if (repetido) throw new BadRequestException(`El RUT ${repetido.rut} está repetido`);
      const total = Math.round(filas.reduce((t, f) => t + f.porcentaje, 0) * 10_000) / 10_000;
      if (total > 100) throw new BadRequestException(`Los porcentajes de los socios suman ${total.toLocaleString('es-CL')} %: no pueden pasar de 100 %`);
      await q(`DELETE FROM socios`);
      if (filas.length) {
        await q(
          `INSERT INTO socios (tenant_id, rut, nombre, porcentaje) SELECT $1, x.rut, x.nombre, x.porcentaje FROM jsonb_to_recordset($2::jsonb) AS x(rut text, nombre text, porcentaje numeric)`,
          [s.tenantId, JSON.stringify(filas)],
        );
      }
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'socios', entidadId: null, accion: 'guardar', cambios: { socios: filas, total }, ip: s.ip });
      return socios(q);
    });
  }

  listarTratamientos(s: Sesion): Promise<TratamientoCuenta[]> {
    return this.tx(s, async (q) => {
      const filas = await q<{ id: string; codigo: string; nombre: string; tipo: TratamientoCuenta['tipo']; tratamiento: TratamientoCuenta['tratamiento'] | null }>(
        `SELECT c.id, c.codigo, c.nombre, c.tipo, t.tratamiento FROM cuentas c LEFT JOIN tratamientos_tributarios t ON t.cuenta_id = c.id
          WHERE c.imputable AND c.tipo IN ('ingreso', 'costo', 'gasto') AND (c.activa OR t.cuenta_id IS NOT NULL)
          ORDER BY c.codigo`,
      );
      // El impuesto a la renta y la corrección monetaria no entran a la base de la RLI: su tratamiento no aplica.
      const fuera = new Set((await Promise.all((['impuesto_renta', 'correccion_monetaria'] as const).map((c) => cuentaDeClave(q, c)))).filter(Boolean));
      return filas.filter((f) => !fuera.has(f.id)).map((f) => ({ cuentaId: f.id, codigo: f.codigo, nombre: f.nombre, tipo: f.tipo, tratamiento: f.tratamiento ?? 'normal' }));
    });
  }

  guardarTratamiento(s: Sesion, cuentaId: string, d: z.infer<typeof TratamientoSchema>): Promise<TratamientoCuenta> {
    return this.tx(s, async (q) => {
      const [c] = await q<{ id: string; codigo: string; nombre: string; tipo: TratamientoCuenta['tipo']; imputable: boolean }>(
        `SELECT id, codigo, nombre, tipo, imputable FROM cuentas WHERE id = $1`,
        [cuentaId],
      );
      if (!c) throw new BadRequestException('La cuenta no existe');
      if (!c.imputable || !RESULTADO.includes(c.tipo)) {
        throw new BadRequestException(`La cuenta ${c.codigo} ${c.nombre} no es una cuenta imputable de resultado: solo ingresos, costos y gastos tienen tratamiento tributario`);
      }
      if (d.tratamiento === 'normal') await q(`DELETE FROM tratamientos_tributarios WHERE cuenta_id = $1`, [cuentaId]);
      else {
        await q(
          `INSERT INTO tratamientos_tributarios (tenant_id, cuenta_id, tratamiento, actualizado_por) VALUES ($1,$2,$3,$4)
           ON CONFLICT (tenant_id, cuenta_id) DO UPDATE SET tratamiento = EXCLUDED.tratamiento, actualizado_por = EXCLUDED.actualizado_por, actualizado_en = now()`,
          [s.tenantId, cuentaId, d.tratamiento, s.usuarioId],
        );
      }
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'tratamiento_tributario', entidadId: cuentaId, accion: 'guardar', cambios: { cuenta: c.codigo, tratamiento: d.tratamiento }, ip: s.ip,
      });
      return { cuentaId: c.id, codigo: c.codigo, nombre: c.nombre, tipo: c.tipo, tratamiento: d.tratamiento };
    });
  }

  /* ------------------------------------------------------------------ internos */

  /** La fila del año en borrador (la crea si no existe), bloqueada. 409 si está aprobada o contabilizada. */
  private async borrador(q: Q, s: Sesion, anio: number): Promise<FilaDeterminacion> {
    const [t] = await q<{ regimen_tributario: Regimen }>(`SELECT regimen_tributario FROM tenants WHERE id = $1`, [s.tenantId]);
    await q(
      `INSERT INTO determinaciones_renta (tenant_id, anio, regimen, creada_por) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, anio) DO NOTHING`,
      [s.tenantId, anio, t.regimen_tributario, s.usuarioId],
    );
    const fila = (await filaDeterminacion(q, anio, true))!;
    this.exigirBorrador(fila);
    return fila;
  }

  private exigirBorrador(fila: FilaDeterminacion) {
    if (fila.estado !== 'borrador') {
      throw new ConflictException(`La determinación de la renta de ${fila.anio} está ${fila.estado}: reábrela para cambiarla`);
    }
  }

  /** Calcula el borrador con la fila tal como viene y guarda el resultado (también el régimen vigente de la empresa). */
  private async guardarCalculo(q: Q, tenantId: string, anio: number, fila: FilaDeterminacion): Promise<Determinacion> {
    const d = await this.calcularEn(q, tenantId, anio, fila);
    await q(`UPDATE determinaciones_renta SET regimen = $2, resultado = $3, actualizada_en = now() WHERE id = $1`, [fila.id, d.regimen, JSON.stringify(d)]);
    return d;
  }

  /** Cálculo en vivo con los datos de hoy. En borrador el régimen es el de la empresa. */
  private async calcularEn(q: Q, tenantId: string, anio: number, fila: FilaDeterminacion | undefined): Promise<Determinacion> {
    const [t] = await q<{ regimen_tributario: Regimen }>(`SELECT regimen_tributario FROM tenants WHERE id = $1`, [tenantId]);
    const regimen = fila && fila.estado !== 'borrador' ? fila.regimen : t.regimen_tributario;
    const tasaPorDefecto = fila?.tasa === null || fila?.tasa === undefined;
    const tasa = tasaPorDefecto ? (TASA_POR_REGIMEN[regimen] ?? 25) : Number(fila!.tasa);
    const datos = await leerDatos(q, { anio, regimen, tasa, fila });
    const c = calcularRenta(datos.entrada);
    if (regimen === 'pro_pyme_transparente' && !tasaPorDefecto) c.advertencias.push('En el régimen transparente la tasa no aplica: la empresa no paga impuesto de primera categoría');
    return {
      anio, regimen, estado: fila?.estado ?? 'borrador', guardada: !!fila,
      lineas: c.lineas, ajustes: fila?.ajustes ?? [], subtotal: c.subtotal,
      perdidaArrastreInicial: datos.entrada.perdidaInicial, perdidaDesdeAnterior: datos.perdidaDesdeAnterior, perdidaImputada: c.perdidaImputada,
      perdidaArrastreFinal: c.perdidaArrastreFinal, rli: c.rli, tasa: regimen === 'pro_pyme_transparente' ? 0 : tasa, tasaPorDefecto, impuesto: c.impuesto,
      ppm: c.ppm, resultado: c.resultado, correccionMonetaria: c.correccionMonetaria, registros: c.registros, atribucion: c.atribucion,
      conciliacion: c.conciliacion, factores: c.factores, ipcFaltantes: c.ipcFaltantes, advertencias: c.advertencias,
      asientoProvision: await this.asiento(q, fila?.asiento_provision_id ?? null), asientoCm: await this.asiento(q, fila?.asiento_cm_id ?? null),
      aprobadaPor: fila?.aprobada_por ?? null, aprobadaEn: iso(fila?.aprobada_en ?? null), calculadaEn: new Date().toISOString(),
    };
  }

  /** La determinación congelada al aprobar, con el estado y los asientos actuales. */
  private async congelada(q: Q, fila: FilaDeterminacion): Promise<Determinacion> {
    const r = fila.resultado!;
    return {
      ...r, estado: fila.estado, guardada: true, ajustes: fila.ajustes,
      asientoProvision: await this.asiento(q, fila.asiento_provision_id), asientoCm: await this.asiento(q, fila.asiento_cm_id),
      aprobadaPor: fila.aprobada_por, aprobadaEn: iso(fila.aprobada_en),
    };
  }

  private async asiento(q: Q, id: string | null) {
    if (!id) return null;
    const [a] = await q<{ id: string; numero: string; anio: string }>(`SELECT id, numero, anio FROM asientos WHERE id = $1`, [id]);
    return a ? { id: a.id, numero: Number(a.numero), anio: Number(a.anio) } : null;
  }
}
