import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { formatearRut, parsearRut } from '@erpia/dominio';
import { z } from 'zod';
import { ContextoAjuste } from '../ajustes/calculo';
import { AVISO_SUPUESTOS_DEFECTO, calcularTrabajador, SupuestosIndemnizacion, supuestosVigentes } from '../ajustes/indemnizacion';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { politicaVigente } from '../contabilidad/estados.service';
import { asegurarPlan } from '../contabilidad/plan';
import { AVISO_PYMES_ACTUARIAL, FilaTrabajador, historialSupuestos, leerTrabajadores, trabajadoresEnAjustes, ufParaTope } from './datos';
import { parcial } from '../comun/parcial';

const Fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  .refine((f) => !Number.isNaN(Date.parse(`${f}T00:00:00Z`)), 'La fecha no es válida');

export const IndemnizacionesConsultaSchema = z.object({ hasta: Fecha.optional() });

export const SupuestosSchema = z.object({
  vigenteDesde: Fecha,
  /** Porcentajes anuales. */
  tasaDescuento: z.number().min(0).lt(100),
  rotacion: z.number().gt(0).max(100),
  crecimientoSalarial: z.number().min(0).lt(100),
  edadRetiro: z.number().int().min(40).max(90).default(65),
});

const CamposTrabajador = {
  nombre: z.string().trim().min(2).max(100),
  rut: z.string().trim().max(12).nullable().optional(),
  fechaIngreso: Fecha,
  fechaNacimiento: Fecha.nullable().optional(),
  /** Remuneración mensual en pesos. */
  remuneracion: z.number().int().positive().max(1e10),
  /** Pactada a todo evento, o la legal por desvinculación (con su probabilidad). */
  tipo: z.enum(['todo_evento', 'legal']),
  /** Solo la legal (%); a todo evento es 100. */
  probabilidad: z.number().min(0).max(100).optional(),
  /** Sin indicar: 11 en la legal y sin tope en la pactada; null: sin tope. */
  topeAnios: z.number().gt(0).max(100).nullable().optional(),
  /** Tope de la remuneración en UF (sin indicar: 90; null: sin tope). */
  topeUf: z.number().gt(0).max(10_000).nullable().optional(),
  /** Desde el mes del retiro sale del cálculo y su provisión se libera. */
  fechaRetiro: Fecha.nullable().optional(),
};
export const TrabajadorSchema = z.object(CamposTrabajador);
export const EditarTrabajadorSchema = parcial(z.object(CamposTrabajador));

const AVISO_VALIDAR = 'Indemnización por años de servicio: cálculo actuarial simplificado (unidad de crédito proyectada), por validar con el contador';

const aSupuestos = (s: SupuestosIndemnizacion) => ({
  vigenteDesde: s.vigenteDesde, tasaDescuento: s.tasaDescuento, rotacion: s.rotacion, crecimientoSalarial: s.crecimientoSalarial, edadRetiro: s.edadRetiro,
  porDefecto: s.porDefecto,
});

/**
 * Indemnización por años de servicio (hito C9.3): supuestos actuariales y trabajadores ingresados a mano (hasta que
 * RRHH se integre). La provisión la registra el ajuste IFRS mensual 'indemnizacion', solo en el libro IFRS.
 */
@Injectable()
export class BeneficiosService {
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

  private async respuesta(q: Q, tenantId: string, hasta: string) {
    const historial = await historialSupuestos(q);
    const supuestos = supuestosVigentes(historial, hasta);
    const { uf, advertencia } = await ufParaTope(q, hasta);
    const enAjustes = await trabajadoresEnAjustes(q);
    const trabajadores = (await leerTrabajadores(q)).map((t) => this.trabajador(t, supuestos, hasta, uf, enAjustes));
    const norma = (await politicaVigente(q, tenantId, hasta)).norma;
    const advertencias: string[] = [];
    if (supuestos.porDefecto) advertencias.push(AVISO_SUPUESTOS_DEFECTO);
    if (advertencia && trabajadores.some((t) => t.topeUf !== null && t.calculo)) advertencias.push(advertencia);
    if (norma === 'niif_pymes') advertencias.push(AVISO_PYMES_ACTUARIAL);
    advertencias.push(AVISO_VALIDAR);
    return {
      hasta, supuestos: aSupuestos(supuestos), historialSupuestos: historial.map(aSupuestos), trabajadores,
      total: trabajadores.reduce((x, t) => x + (t.calculo?.obligacion ?? 0), 0),
      saldoContable: await new ContextoAjuste(q, tenantId, hasta).saldoIfrs('provision_indemnizacion', true),
      norma, advertencias,
    };
  }

  private trabajador(t: FilaTrabajador, s: SupuestosIndemnizacion, hasta: string, uf: number | null, enAjustes: Set<string>) {
    return {
      id: t.id, nombre: t.nombre, rut: t.rut, fechaIngreso: t.fechaIngreso, fechaNacimiento: t.fechaNacimiento, remuneracion: t.remuneracion, tipo: t.tipo,
      probabilidad: t.probabilidad, topeAnios: t.topeAnios, topeUf: t.topeUf, fechaRetiro: t.fechaRetiro, calculo: calcularTrabajador(t, s, hasta, uf),
      enAjusteRegistrado: enAjustes.has(t.id),
    };
  }

  obtener(s: Sesion, hasta?: string) {
    return this.tx(s, (q) => this.respuesta(q, s.tenantId, hasta ?? hoyEnChile()));
  }

  /** Agrega supuestos al historial (rigen desde `vigenteDesde`). */
  guardarSupuestos(s: Sesion, d: z.infer<typeof SupuestosSchema>) {
    return this.tx(s, async (q) => {
      await q(
        `INSERT INTO indemnizacion_supuestos (tenant_id, vigente_desde, tasa_descuento, rotacion, crecimiento_salarial, edad_retiro, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [s.tenantId, d.vigenteDesde, d.tasaDescuento, d.rotacion, d.crecimientoSalarial, d.edadRetiro, s.usuarioId],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'indemnizacion_supuestos', entidadId: null, accion: 'crear', cambios: d, ip: s.ip });
      return this.respuesta(q, s.tenantId, hoyEnChile());
    });
  }

  /** Normaliza y valida los datos del trabajador; completa la probabilidad y los topes por defecto. */
  private normalizar(d: z.infer<typeof TrabajadorSchema>) {
    let rut: string | null = null;
    if (d.rut) {
      const r = parsearRut(d.rut);
      if (!r) throw new BadRequestException('El RUT no es válido');
      rut = formatearRut(r);
    }
    if (d.fechaNacimiento && d.fechaNacimiento >= d.fechaIngreso) throw new BadRequestException('La fecha de nacimiento debe ser anterior a la de ingreso');
    if (d.fechaRetiro && d.fechaRetiro < d.fechaIngreso) throw new BadRequestException('La fecha de retiro no puede ser anterior a la de ingreso');
    const legal = d.tipo === 'legal';
    if (legal && d.probabilidad === undefined) throw new BadRequestException('Indica la probabilidad de desvinculación (%) de la indemnización legal');
    return {
      nombre: d.nombre, rut, fechaIngreso: d.fechaIngreso, fechaNacimiento: d.fechaNacimiento ?? null, remuneracion: d.remuneracion, tipo: d.tipo,
      probabilidad: legal ? d.probabilidad! : 100, topeAnios: d.topeAnios === undefined ? (legal ? 11 : null) : d.topeAnios,
      topeUf: d.topeUf === undefined ? 90 : d.topeUf, fechaRetiro: d.fechaRetiro ?? null,
    };
  }

  private async unTrabajador(q: Q, id: string) {
    const hoy = hoyEnChile();
    const [t] = await leerTrabajadores(q, id);
    if (!t) throw new NotFoundException('El trabajador no existe');
    const { uf } = await ufParaTope(q, hoy);
    return this.trabajador(t, supuestosVigentes(await historialSupuestos(q), hoy), hoy, uf, await trabajadoresEnAjustes(q));
  }

  crearTrabajador(s: Sesion, d: z.infer<typeof TrabajadorSchema>) {
    return this.tx(s, async (q) => {
      const n = this.normalizar(d);
      const [t] = await q<{ id: string }>(
        `INSERT INTO indemnizacion_trabajadores (tenant_id, nombre, rut, fecha_ingreso, fecha_nacimiento, remuneracion, tipo, probabilidad, tope_anios, tope_uf, fecha_retiro, creado_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [s.tenantId, n.nombre, n.rut, n.fechaIngreso, n.fechaNacimiento, n.remuneracion, n.tipo, n.probabilidad, n.topeAnios, n.topeUf, n.fechaRetiro, s.usuarioId],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'indemnizacion_trabajador', entidadId: t.id, accion: 'crear', cambios: n, ip: s.ip });
      return this.unTrabajador(q, t.id);
    });
  }

  /** Edita el trabajador (también para marcar su fecha de retiro). */
  editarTrabajador(s: Sesion, id: string, cambios: z.infer<typeof EditarTrabajadorSchema>) {
    return this.tx(s, async (q) => {
      const [t] = await leerTrabajadores(q, id);
      if (!t) throw new NotFoundException('El trabajador no existe');
      const actual: z.infer<typeof TrabajadorSchema> = {
        nombre: t.nombre, rut: t.rut, fechaIngreso: t.fechaIngreso, fechaNacimiento: t.fechaNacimiento, remuneracion: t.remuneracion, tipo: t.tipo,
        probabilidad: t.tipo === 'legal' ? t.probabilidad : undefined, topeAnios: t.topeAnios, topeUf: t.topeUf, fechaRetiro: t.fechaRetiro,
      };
      const definidos = Object.fromEntries(Object.entries(cambios).filter(([, v]) => v !== undefined));
      // Al pasar de la pactada a la legal sin indicar el tope de años, vale el de la legal (11).
      if (cambios.tipo === 'legal' && t.tipo !== 'legal' && cambios.topeAnios === undefined) delete (actual as Record<string, unknown>).topeAnios;
      const n = this.normalizar({ ...actual, ...definidos } as z.infer<typeof TrabajadorSchema>);
      await q(
        `UPDATE indemnizacion_trabajadores SET nombre = $2, rut = $3, fecha_ingreso = $4, fecha_nacimiento = $5, remuneracion = $6, tipo = $7, probabilidad = $8,
                tope_anios = $9, tope_uf = $10, fecha_retiro = $11 WHERE id = $1`,
        [id, n.nombre, n.rut, n.fechaIngreso, n.fechaNacimiento, n.remuneracion, n.tipo, n.probabilidad, n.topeAnios, n.topeUf, n.fechaRetiro],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'indemnizacion_trabajador', entidadId: id, accion: 'editar', cambios: { antes: actual, despues: n }, ip: s.ip,
      });
      return this.unTrabajador(q, id);
    });
  }

  /** Solo si nunca entró en un ajuste registrado; si entró, se marca su fecha de retiro. */
  eliminarTrabajador(s: Sesion, id: string) {
    return this.tx(s, async (q) => {
      const [t] = await leerTrabajadores(q, id);
      if (!t) throw new NotFoundException('El trabajador no existe');
      if ((await trabajadoresEnAjustes(q)).has(id)) {
        throw new ConflictException('El trabajador ya entró en un ajuste registrado: en vez de borrarlo, marca su fecha de retiro');
      }
      await q(`DELETE FROM indemnizacion_trabajadores WHERE id = $1`, [id]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'indemnizacion_trabajador', entidadId: id, accion: 'eliminar', cambios: { nombre: t.nombre }, ip: s.ip,
      });
    });
  }
}
