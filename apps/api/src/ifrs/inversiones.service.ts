import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { Contexto } from '../contabilidad/automaticos';
import { SIN_CIERRES } from '../contabilidad/estados.service';
import { periodoCerrado, registrarAsiento, reversarAsiento } from '../contabilidad/motor';
import { asegurarPlan } from '../contabilidad/plan';
import { pesos } from '../comun/pesos';

const Fecha = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD')
  .refine((f) => !Number.isNaN(Date.parse(`${f}T00:00:00Z`)), 'La fecha no es válida');
const Monto = z.number().int('Los montos son pesos enteros').min(0).max(1e13);
const Nivel = z.union([z.literal(1), z.literal(2), z.literal(3)]);
const TIPOS = ['acciones', 'fondo_mutuo', 'deposito', 'bono', 'otro'] as const;

export const InversionSchema = z.object({
  nombre: z.string().trim().min(2).max(150),
  tipo: z.enum(TIPOS),
  /** Cuenta de activo imputable donde está registrada al costo. */
  cuentaId: z.string().uuid(),
  /** `ori` solo para acciones (instrumentos de patrimonio designados así). */
  cambiosEn: z.enum(['resultado', 'ori']).default('resultado'),
  nivel: Nivel,
  tecnica: z.string().trim().max(300).nullish(),
  /** Obligatorio si la cuenta tiene otra inversión; si no, el costo es el saldo IFRS de la cuenta. */
  costo: Monto.nullish(),
});

export const ActualizarInversionSchema = z.object({
  nombre: z.string().trim().min(2).max(150).optional(),
  nivel: Nivel.optional(),
  tecnica: z.string().trim().max(300).nullable().optional(),
  estado: z.enum(['vigente', 'vendida']).optional(),
  /** Solo mientras no tenga valorizaciones vigentes. */
  costo: Monto.nullable().optional(),
});

export const ValorizacionSchema = z.object({ fecha: Fecha, valorRazonable: Monto, fuente: z.string().trim().max(200).nullish() });

const POR_VALIDAR = 'La medición a valor razonable está por validar con el contador';
const fechaTexto = (f: string) => `${f.slice(8, 10)}-${f.slice(5, 7)}-${f.slice(0, 4)}`;

interface FilaInversion {
  id: string;
  nombre: string;
  tipo: (typeof TIPOS)[number];
  cuenta_id: string;
  cuenta_codigo: string;
  cuenta_nombre: string;
  cambios_en: 'resultado' | 'ori';
  nivel: number;
  tecnica: string | null;
  costo: string | null;
  estado: 'vigente' | 'vendida';
  ajustes: string;
  ultima_fecha: string | null;
  ultimo_valor: string | null;
  en_cuenta: number;
}

const INVERSION_SQL = `
  SELECT i.*, c.codigo AS cuenta_codigo, c.nombre AS cuenta_nombre,
         COALESCE((SELECT sum(v.ajuste) FROM inversion_valorizaciones v WHERE v.inversion_id = i.id AND NOT v.anulada), 0) AS ajustes,
         (SELECT v.fecha::text FROM inversion_valorizaciones v WHERE v.inversion_id = i.id AND NOT v.anulada ORDER BY v.fecha DESC, v.creado_en DESC LIMIT 1) AS ultima_fecha,
         (SELECT v.valor_razonable FROM inversion_valorizaciones v WHERE v.inversion_id = i.id AND NOT v.anulada ORDER BY v.fecha DESC, v.creado_en DESC LIMIT 1) AS ultimo_valor,
         (SELECT count(*)::int FROM inversiones_valor_razonable o WHERE o.cuenta_id = i.cuenta_id) AS en_cuenta
    FROM inversiones_valor_razonable i JOIN cuentas c ON c.id = i.cuenta_id`;

/**
 * Inversiones a valor razonable (hito C9.3; NIIF 13 y 9, secciones 11 y 12): cada valorización registra en el libro
 * IFRS la diferencia contra el valor libros (costo + ajustes anteriores), contra resultado o contra la reserva de valor
 * razonable (ORI).
 */
@Injectable()
export class InversionesService {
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

  /**
   * Costo de la inversión a una fecha: el indicado, o el saldo IFRS de su cuenta si es la única inversión de esa cuenta.
   * null si la cuenta tiene varias inversiones y esta no indica su costo.
   */
  private async costoAl(q: Q, i: FilaInversion, fecha: string): Promise<number | null> {
    if (i.costo !== null) return Number(i.costo);
    if (Number(i.en_cuenta) > 1) return null;
    const [r] = await q<{ saldo: string }>(
      `SELECT COALESCE(sum(l.debe - l.haber), 0) AS saldo FROM asiento_lineas l JOIN asientos a ON a.id = l.asiento_id
        WHERE l.cuenta_id = $1 AND l.libro IN ('ambos', 'ifrs') AND a.fecha <= $2::date AND ${SIN_CIERRES}`,
      [i.cuenta_id, fecha],
    );
    return Number(r.saldo);
  }

  private async resumen(q: Q, i: FilaInversion) {
    const costo = (await this.costoAl(q, i, hoyEnChile())) ?? 0;
    return {
      id: i.id,
      nombre: i.nombre,
      tipo: i.tipo,
      cuenta: { id: i.cuenta_id, codigo: i.cuenta_codigo, nombre: i.cuenta_nombre },
      cambiosEn: i.cambios_en,
      nivel: Number(i.nivel) as 1 | 2 | 3,
      tecnica: i.tecnica,
      estado: i.estado,
      costo,
      valorLibros: costo + Number(i.ajustes),
      ultimaValorizacion: i.ultima_fecha ? { fecha: i.ultima_fecha, valorRazonable: Number(i.ultimo_valor) } : null,
    };
  }

  private async fila(q: Q, id: string, bloquear = false): Promise<FilaInversion> {
    if (bloquear) await q(`SELECT 1 FROM inversiones_valor_razonable WHERE id = $1 FOR UPDATE`, [id]);
    const [i] = await q<FilaInversion>(`${INVERSION_SQL} WHERE i.id = $1`, [id]);
    if (!i) throw new NotFoundException('La inversión no existe');
    return i;
  }

  private async detalle(q: Q, id: string) {
    const i = await this.fila(q, id);
    const vals = await q<{
      id: string; fecha: string; valor_razonable: string; fuente: string | null; valor_libros_antes: string; ajuste: string; asiento_id: string | null; numero: number | null;
      anio: number | null; anulada: boolean; creado_por_nombre: string | null; creado_en: Date | string;
    }>(
      `SELECT v.*, v.fecha::text AS fecha, x.numero, x.anio, u.nombre AS creado_por_nombre
         FROM inversion_valorizaciones v LEFT JOIN asientos x ON x.id = v.asiento_id LEFT JOIN usuarios u ON u.id = v.creado_por
        WHERE v.inversion_id = $1 ORDER BY v.fecha DESC, v.creado_en DESC`,
      [id],
    );
    const ultima = vals.find((v) => !v.anulada);
    const valorizaciones = [];
    for (const v of vals) {
      valorizaciones.push({
        id: v.id,
        fecha: v.fecha,
        valorRazonable: Number(v.valor_razonable),
        fuente: v.fuente,
        valorLibrosAntes: Number(v.valor_libros_antes),
        ajuste: Number(v.ajuste),
        asiento: v.asiento_id ? { id: v.asiento_id, numero: Number(v.numero), anio: Number(v.anio) } : null,
        anulada: v.anulada,
        anulable: !v.anulada && v.id === ultima?.id && !(await periodoCerrado(q, v.fecha)),
        creadoPor: v.creado_por_nombre,
        creadoEn: new Date(v.creado_en).toISOString(),
      });
    }
    const advertencias = [POR_VALIDAR];
    if (i.costo === null && Number(i.en_cuenta) > 1) {
      advertencias.push(`La cuenta ${i.cuenta_codigo} tiene más de una inversión: indica el costo de esta para valorizarla`);
    }
    if (i.cambios_en === 'ori') advertencias.push('Con cambios en otros resultados integrales, lo acumulado en la reserva no pasa a resultado al vender la inversión');
    if (i.estado === 'vendida' && Number(i.ajustes) !== 0) {
      advertencias.push('La inversión está vendida y conserva ajustes a valor razonable: dales de baja con un asiento manual junto con la venta');
    }
    return { ...(await this.resumen(q, i)), valorizaciones, advertencias };
  }

  listar(s: Sesion) {
    return this.tx(s, async (q) => {
      const filas = await q<FilaInversion>(`${INVERSION_SQL} ORDER BY i.estado DESC, i.nombre`);
      const salida = [];
      for (const f of filas) salida.push(await this.resumen(q, f));
      return salida;
    });
  }

  obtener(s: Sesion, id: string) {
    return this.tx(s, (q) => this.detalle(q, id));
  }

  crear(s: Sesion, d: z.infer<typeof InversionSchema>) {
    return this.tx(s, async (q) => {
      if (d.cambiosEn === 'ori' && d.tipo !== 'acciones') {
        throw new BadRequestException('Solo las acciones (instrumentos de patrimonio) pueden llevar sus cambios a otros resultados integrales');
      }
      const [c] = await q<{ codigo: string; tipo: string; imputable: boolean; activa: boolean }>(`SELECT codigo, tipo, imputable, activa FROM cuentas WHERE id = $1`, [d.cuentaId]);
      if (!c) throw new BadRequestException('La cuenta no existe');
      if (c.tipo !== 'activo') throw new BadRequestException(`La cuenta ${c.codigo} no es de activo: elige la cuenta donde está registrada la inversión`);
      if (!c.imputable) throw new BadRequestException(`La cuenta ${c.codigo} agrupa otras cuentas: elige una cuenta imputable`);
      if (!c.activa) throw new BadRequestException(`La cuenta ${c.codigo} está inactiva`);
      const otras = await q<{ id: string; costo: string | null }>(`SELECT id, costo FROM inversiones_valor_razonable WHERE cuenta_id = $1`, [d.cuentaId]);
      if (otras.length && (d.costo === null || d.costo === undefined)) {
        throw new BadRequestException(`La cuenta ${c.codigo} ya tiene otra inversión: indica el costo de esta`);
      }
      const [i] = await q<{ id: string }>(
        `INSERT INTO inversiones_valor_razonable (tenant_id, nombre, tipo, cuenta_id, cambios_en, nivel, tecnica, costo, creado_por) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
        [s.tenantId, d.nombre, d.tipo, d.cuentaId, d.cambiosEn, d.nivel, d.tecnica || null, d.costo ?? null, s.usuarioId],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'inversion', entidadId: i.id, accion: 'crear', cambios: d, ip: s.ip });
      const r = await this.detalle(q, i.id);
      if (otras.some((o) => o.costo === null)) {
        r.advertencias.push(`Las otras inversiones de la cuenta ${c.codigo} no tienen costo: indícalo en cada una para valorizarlas`);
      }
      return r;
    });
  }

  actualizar(s: Sesion, id: string, d: z.infer<typeof ActualizarInversionSchema>) {
    return this.tx(s, async (q) => {
      const antes = await this.fila(q, id, true);
      if (d.costo !== undefined) {
        const [v] = await q(`SELECT 1 FROM inversion_valorizaciones WHERE inversion_id = $1 AND NOT anulada LIMIT 1`, [id]);
        if (v) throw new ConflictException('La inversión ya tiene valorizaciones: su costo no se cambia (anúlalas primero)');
        if (d.costo === null && Number(antes.en_cuenta) > 1) throw new BadRequestException(`La cuenta ${antes.cuenta_codigo} tiene más de una inversión: el costo es obligatorio`);
      }
      await q(
        `UPDATE inversiones_valor_razonable SET nombre = COALESCE($2, nombre), nivel = COALESCE($3, nivel), tecnica = CASE WHEN $4 THEN $5 ELSE tecnica END,
                estado = COALESCE($6, estado), costo = CASE WHEN $7 THEN $8::bigint ELSE costo END
          WHERE id = $1`,
        [id, d.nombre ?? null, d.nivel ?? null, d.tecnica !== undefined, d.tecnica || null, d.estado ?? null, d.costo !== undefined, d.costo ?? null],
      );
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'inversion', entidadId: id, accion: 'editar',
        cambios: this.auditoria.diferencias({ nombre: antes.nombre, nivel: Number(antes.nivel), tecnica: antes.tecnica, estado: antes.estado, costo: antes.costo === null ? null : Number(antes.costo) }, d),
        ip: s.ip,
      });
      return this.detalle(q, id);
    });
  }

  /** Registra el valor razonable a una fecha y su diferencia contra el valor libros (asiento IFRS si hay diferencia). */
  valorizar(s: Sesion, id: string, d: z.infer<typeof ValorizacionSchema>) {
    return this.tx(s, async (q) => {
      const i = await this.fila(q, id, true);
      if (i.estado !== 'vigente') throw new ConflictException('La inversión está vendida: no se valoriza');
      if (d.fecha > hoyEnChile()) throw new BadRequestException('La valorización no puede tener una fecha futura');
      if (i.ultima_fecha && d.fecha < i.ultima_fecha) throw new ConflictException(`La inversión ya tiene una valorización al ${fechaTexto(i.ultima_fecha)}: la nueva debe ser de esa fecha o posterior`);
      const costo = await this.costoAl(q, i, d.fecha);
      if (costo === null) throw new BadRequestException(`La cuenta ${i.cuenta_codigo} tiene más de una inversión: indica el costo de esta para valorizarla`);
      const librosAntes = costo + Number(i.ajustes);
      const ajuste = d.valorRazonable - librosAntes;
      const [v] = await q<{ id: string }>(
        `INSERT INTO inversion_valorizaciones (tenant_id, inversion_id, fecha, valor_razonable, fuente, valor_libros_antes, ajuste, creado_por)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
        [s.tenantId, id, d.fecha, d.valorRazonable, d.fuente || null, librosAntes, ajuste, s.usuarioId],
      );
      let asientoId: string | null = null;
      if (ajuste !== 0) {
        const p = new Contexto(q, s.tenantId).partida();
        const ifrs = { libro: 'ifrs' as const };
        await p.debe('ajuste_valor_razonable_inversiones', ajuste, ifrs);
        if (i.cambios_en === 'ori') await p.haber('reserva_valor_razonable', ajuste, ifrs);
        else if (ajuste > 0) await p.haber('ganancia_valor_razonable', ajuste, ifrs);
        else await p.debe('perdida_valor_razonable', -ajuste, ifrs);
        asientoId = await registrarAsiento(
          q,
          s.tenantId,
          {
            fecha: d.fecha, tipo: 'ajuste', origen: 'valorizacion_inversion', origenId: v.id,
            glosa: `Valor razonable de ${i.nombre} al ${fechaTexto(d.fecha)} (${ajuste > 0 ? 'aumento' : 'disminución'} de ${pesos(Math.abs(ajuste))})`, lineas: p.resultado(),
            creadoPor: s.usuarioId,
          },
          { automatico: true },
        );
        await q(`UPDATE inversion_valorizaciones SET asiento_id = $2 WHERE id = $1`, [v.id, asientoId]);
      }
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'inversion_valorizacion', entidadId: v.id, accion: 'crear',
        cambios: { inversionId: id, ...d, valorLibrosAntes: librosAntes, ajuste, asientoId }, ip: s.ip,
      });
      return this.detalle(q, id);
    });
  }

  /** Anula la última valorización vigente (con su período abierto) y reversa su asiento. */
  anularValorizacion(s: Sesion, valorizacionId: string) {
    return this.tx(s, async (q) => {
      const [v] = await q<{ inversion_id: string; fecha: string; anulada: boolean; asiento_id: string | null }>(
        `SELECT inversion_id, fecha::text AS fecha, anulada, asiento_id FROM inversion_valorizaciones WHERE id = $1`,
        [valorizacionId],
      );
      if (!v) throw new NotFoundException('La valorización no existe');
      const i = await this.fila(q, v.inversion_id, true);
      if (v.anulada) throw new ConflictException('La valorización ya está anulada');
      const [ultima] = await q<{ id: string }>(
        `SELECT id FROM inversion_valorizaciones WHERE inversion_id = $1 AND NOT anulada ORDER BY fecha DESC, creado_en DESC LIMIT 1`,
        [v.inversion_id],
      );
      if (ultima?.id !== valorizacionId) throw new ConflictException('Solo se anula la última valorización vigente de la inversión');
      if (await periodoCerrado(q, v.fecha)) throw new ConflictException(`El período de la valorización está cerrado: reábrelo para anularla`);
      let reversaId: string | null = null;
      if (v.asiento_id) {
        const [a] = await q<{ vigente: boolean }>(`SELECT vigente FROM asientos WHERE id = $1`, [v.asiento_id]);
        if (a?.vigente) reversaId = await reversarAsiento(q, s.tenantId, v.asiento_id, { glosa: `Anula la valorización de ${i.nombre} al ${fechaTexto(v.fecha)}`, creadoPor: s.usuarioId });
      }
      await q(`UPDATE inversion_valorizaciones SET anulada = true, anulada_por = $2, anulada_en = now() WHERE id = $1`, [valorizacionId, s.usuarioId]);
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'inversion_valorizacion', entidadId: valorizacionId, accion: 'anular', cambios: { inversionId: v.inversion_id, reversaId }, ip: s.ip,
      });
      return this.detalle(q, v.inversion_id);
    });
  }
}
