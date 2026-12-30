import { randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { correosPara } from '../contactos/contactos.service';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, type Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { cupoDelDia, encolarCorreo, textoTope, topeAlcanzado } from '../correo/cola';
import { CorreoService } from '../correo/correo.service';
import { aCorreo, CORREO_SQL } from '../correo/formas';
import { errorPlantilla } from '../correo/plantillas';
import { parametros } from '../parametros/parametros';
import { TrabajosService } from '../trabajos/trabajos.service';
import { TrabajosWorker } from '../trabajos/trabajos.worker';
import { enHorarioDeAviso, nivelesDe, type Propuesta, proponerAvisos, proximoEnvio, redactarPropuesta, VARIABLES_AVISO } from './avisos';

const TIPO_TRABAJO = 'cobranza.avisos';
/** Clientes por transacción: el candado de los avisos no retiene a los demás correos mientras se arma una lista larga. */
const TANDA = 50;

const NivelSchema = z.object({
  /** El de un nivel que ya existe, o uno nuevo creado por la pantalla. */
  id: z.string().uuid().optional(),
  orden: z.number().int().optional(),
  nombre: z.string().trim().min(1, 'Ponle un nombre').max(60),
  /** Desde el vencimiento de la factura; negativo es antes de vencer. */
  dias: z.number().int().min(-30, 'Hasta 30 días antes de vencer').max(365, 'Hasta 365 días después de vencer'),
  asunto: z.string().trim().min(1, 'Escribe el asunto').max(200),
  mensaje: z.string().trim().min(1, 'Escribe el mensaje').max(5000),
  activo: z.boolean().default(true),
});
export const ConfiguracionAvisosSchema = z.object({
  automatica: z.boolean(),
  /** Hora de Chile, de lunes a viernes. */
  hora: z.number().int().min(8, 'Los avisos salen desde las 8').max(19, 'Los avisos salen hasta las 19'),
  niveles: z.array(NivelSchema).min(1, 'Deja al menos un nivel').max(8, 'Pueden ser hasta 8 niveles'),
});
export const EnviarAvisosSchema = z.object({
  clienteIds: z.array(z.string().uuid()).min(1).max(500),
  /** Avisa también a quien ya se le avisó hace menos días que los que fija la empresa. */
  confirmarSeguidos: z.boolean().optional(),
});
export const ListarAvisosSchema = z.object({
  clienteId: z.string().uuid().optional(),
  limite: z.coerce.number().int().min(1).max(100).default(30),
  desde: z.coerce.number().int().min(0).default(0),
});
export const AvisosClienteSchema = z.object({
  /** Adónde llegan sus avisos y estados de cuenta; vacío: al correo de su ficha. */
  correoCobranza: z.union([z.string().trim().email('Escribe un correo válido').max(80), z.literal(''), z.null()]).transform((v) => v || null).optional(),
  sinAvisos: z.boolean().optional(),
});

@Injectable()
export class AvisosService {
  private readonly log = new Logger('Avisos');

  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly trabajos: TrabajosService,
    private readonly correo: CorreoService,
    worker: TrabajosWorker,
  ) {
    worker.registrarExterno(TIPO_TRABAJO, async ({ tenantId }) => {
      const proxima = await this.correr(tenantId);
      return proxima ? { repetirEnSegundos: Math.max(1, Math.ceil((proxima.getTime() - Date.now()) / 1000)) } : undefined;
    });
  }

  /* ------------------------------------------------------------------ configuración */

  configuracion(s: Sesion) {
    return this.db.tx(s.tenantId, (q) => this.configuracionEn(q));
  }

  private async configuracionEn(q: Q) {
    return { disponible: this.correo.disponible, ...(await horarioDe(q)), niveles: await nivelesDe(q), variables: VARIABLES_AVISO };
  }

  /** Los niveles se reemplazan completos: los que no vienen se quitan, y los avisos ya enviados conservan su nombre. */
  configurar(s: Sesion, d: z.infer<typeof ConfiguracionAvisosSchema>) {
    const niveles = [...d.niveles].sort((a, b) => a.dias - b.dias).map((n, i) => ({ ...n, id: n.id ?? randomUUID(), orden: i + 1 }));
    if (new Set(niveles.map((n) => n.dias)).size !== niveles.length) throw new BadRequestException('Hay dos niveles con los mismos días');
    if (new Set(niveles.map((n) => n.id)).size !== niveles.length) throw new BadRequestException('Hay un nivel repetido');
    for (const n of niveles) {
      const error = errorPlantilla(n, VARIABLES_AVISO);
      if (error) throw new BadRequestException(`«${n.nombre}»: ${error}`);
    }
    return this.db.tx(s.tenantId, async (q) => {
      await this.candado(q, s.tenantId);
      const antes = await this.configuracionEn(q);
      if (d.automatica && !antes.automatica && !this.correo.disponible) throw new ConflictException('Esta instalación no envía correos: no se pueden activar los avisos automáticos');
      for (const n of niveles) {
        // Un id de otra empresa choca con la clave y no se ve: se rechaza sin decir por qué.
        const [guardado] = await q(
          `INSERT INTO cobranza_niveles (id, tenant_id, orden, nombre, dias, asunto, mensaje, activo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING RETURNING id`,
          [n.id, s.tenantId, n.orden, n.nombre, n.dias, n.asunto, n.mensaje, n.activo],
        );
        if (guardado) continue;
        const [cambiado] = await q(
          `UPDATE cobranza_niveles SET orden = $2, nombre = $3, dias = $4, asunto = $5, mensaje = $6, activo = $7, eliminado = false WHERE id = $1 RETURNING id`,
          [n.id, n.orden, n.nombre, n.dias, n.asunto, n.mensaje, n.activo],
        );
        if (!cambiado) throw new BadRequestException(`No se pudo guardar el nivel «${n.nombre}»: quítalo y agrégalo de nuevo`);
      }
      await q(`UPDATE cobranza_niveles SET eliminado = true WHERE NOT eliminado AND NOT (id = ANY($1::uuid[]))`, [niveles.map((n) => n.id)]);
      await q(
        `INSERT INTO cobranza_configuracion (tenant_id, automatica, hora) VALUES ($1,$2,$3) ON CONFLICT (tenant_id) DO UPDATE SET automatica = EXCLUDED.automatica, hora = EXCLUDED.hora`,
        [s.tenantId, d.automatica, d.hora],
      );
      if (d.automatica) await this.programar(q, s.tenantId, proximoEnvio(d.hora));
      const despues = await this.configuracionEn(q);
      const cambios = this.auditoria.diferencias({ ...antes }, { automatica: despues.automatica, hora: despues.hora, niveles: despues.niveles });
      if (Object.keys(cambios).length) await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'avisos_cobranza', accion: 'configurar', cambios, ip: s.ip });
      return despues;
    });
  }

  private async programar(q: Q, tenantId: string, cuando: Date) {
    const claveUnica = 'cobranza-avisos';
    const nuevo = await this.trabajos.encolar(q, tenantId, { tipo: TIPO_TRABAJO, claveUnica, ejecutarEn: cuando, maxIntentos: 1000 });
    if (!nuevo) await q(`UPDATE jobs SET ejecutar_en = $3 WHERE tenant_id = $1 AND clave_unica = $2 AND estado = 'pendiente'`, [tenantId, claveUnica, cuando]);
  }

  cliente(s: Sesion, clienteId: string, d: z.infer<typeof AvisosClienteSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const leer = async () => (await q<{ correoCobranza: string | null; sinAvisos: boolean }>(`SELECT correo_cobranza AS "correoCobranza", sin_avisos AS "sinAvisos" FROM clientes WHERE id = $1 FOR UPDATE`, [clienteId]))[0];
      const antes = await leer();
      if (!antes) throw new NotFoundException('El cliente no existe');
      const n = { ...antes, ...(d.correoCobranza !== undefined ? { correoCobranza: d.correoCobranza } : {}), ...(d.sinAvisos !== undefined ? { sinAvisos: d.sinAvisos } : {}) };
      const cambios = this.auditoria.diferencias(antes, n);
      if (Object.keys(cambios).length) {
        await q(`UPDATE clientes SET correo_cobranza = $2, sin_avisos = $3, actualizado_en = now() WHERE id = $1`, [clienteId, n.correoCobranza, n.sinAvisos]);
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'cliente', entidadId: clienteId, accion: 'editar_avisos', cambios, ip: s.ip });
      }
      return n;
    });
  }

  /* ------------------------------------------------------------------ propuesta, envío e historial */

  propuesta(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => ({
      datos: (await proponerAvisos(q)).map((p) => ({
        cliente: p.cliente, nivel: { id: p.nivel.id, nombre: p.nivel.nombre },
        facturas: p.facturas.map((f) => ({ ventaId: f.ventaId, numero: f.numero, folio: f.folio, vence: f.vence, saldo: f.saldo, diasAtraso: f.diasAtraso })),
        total: p.total, impedimento: p.impedimento, ultimoAviso: p.ultimoAviso,
      })),
    }));
  }

  /** Deja en la cola el aviso de cada cliente elegido. Lo que no corresponde se omite con su motivo. */
  async enviar(s: Sesion, d: z.infer<typeof EnviarAvisosSchema>) {
    if (!this.correo.disponible) throw new ConflictException('Esta instalación no envía correos');
    const ids = [...new Set(d.clienteIds)];
    let encolados = 0;
    let tope: number | null = null;
    const omitidos: { clienteId: string; motivo: string }[] = [];
    for (let i = 0; i < ids.length; i += TANDA) {
      const r = await this.db.tx(s.tenantId, async (q) => {
        const tanda = await this.encolar(q, s.tenantId, ids.slice(i, i + TANDA), { usuarioId: s.usuarioId, seguidos: d.confirmarSeguidos ?? false });
        if (tanda.enviados.length) {
          await this.auditoria.registrar(q, {
            tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'avisos_cobranza', accion: 'enviar', cambios: { clientes: tanda.enviados, ...(d.confirmarSeguidos ? { confirmarSeguidos: true } : {}) }, ip: s.ip,
          });
        }
        return tanda;
      });
      encolados += r.enviados.length;
      omitidos.push(...r.omitidos);
      tope ??= r.tope;
    }
    if (!encolados && tope !== null) throw topeAlcanzado(tope);
    return { encolados, omitidos };
  }

  /** Dos personas, o una y el envío automático, no avisan dos veces lo mismo: el segundo espera y ve lo que hizo el primero. */
  private candado(q: Q, tenantId: string) {
    return q(`SELECT pg_advisory_xact_lock(hashtext('avisos:' || $1::text))`, [tenantId]);
  }

  private async encolar(q: Q, tenantId: string, clienteIds: string[], o: { usuarioId: string | null; seguidos: boolean }) {
    await this.candado(q, tenantId);
    const propuestas = new Map((await proponerAvisos(q, clienteIds)).map((p) => [p.cliente.id, p]));
    const { cupo, tope } = await cupoDelDia(q, tenantId);
    const enviados: string[] = [];
    const omitidos: { clienteId: string; motivo: string }[] = [];
    let sinCupo = false;
    for (const clienteId of clienteIds) {
      const p = propuestas.get(clienteId);
      if (!p) omitidos.push({ clienteId, motivo: 'No tiene facturas por avisar' });
      else if (p.impedimento && !(p.seguido && o.seguidos)) omitidos.push({ clienteId, motivo: p.impedimento });
      else if (enviados.length >= cupo) {
        sinCupo = true;
        omitidos.push({ clienteId, motivo: textoTope(tope) });
      } else {
        await this.guardar(q, tenantId, p, o.usuarioId);
        enviados.push(clienteId);
      }
    }
    return { enviados, omitidos, tope: sinCupo ? tope : null };
  }

  private async guardar(q: Q, tenantId: string, p: Propuesta, usuarioId: string | null) {
    const [correoId, avisoId] = [randomUUID(), randomUUID()];
    const { asunto, mensaje } = await redactarPropuesta(q, tenantId, p);
    await encolarCorreo(q, this.trabajos, tenantId, {
      id: correoId, tipo: 'aviso_cobranza', documentoId: avisoId, clienteId: p.cliente.id, para: [...new Map([p.cliente.email!, ...(await correosPara(q, 'cliente', p.cliente.id, 'cobranza'))].map((c) => [c.toLowerCase(), c])).values()].slice(0, 10), asunto, mensaje, adjuntos: [`Estado-de-cuenta-${hoyEnChile()}.pdf`],
      automatico: usuarioId === null, creadoPor: usuarioId,
    });
    await q(`INSERT INTO cobranza_avisos (id, tenant_id, cliente_id, nivel_id, nivel_nombre, correo_id, total) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [
      avisoId, tenantId, p.cliente.id, p.nivel.id, p.nivel.nombre, correoId, p.total,
    ]);
    await q(
      `INSERT INTO cobranza_aviso_facturas (tenant_id, aviso_id, venta_id, saldo, nueva) SELECT $1, $2, x."ventaId", x.saldo, x.nueva FROM jsonb_to_recordset($3::jsonb) AS x("ventaId" uuid, saldo bigint, nueva boolean)`,
      [tenantId, avisoId, JSON.stringify(p.facturas)],
    );
  }

  listar(s: Sesion, f: z.infer<typeof ListarAvisosSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [{ total }] = await q<{ total: number }>(`SELECT count(*)::int AS total FROM cobranza_avisos WHERE ($1::uuid IS NULL OR cliente_id = $1)`, [f.clienteId ?? null]);
      const avisos = await q<Record<string, any>>(
        `SELECT a.*, c.razon_social, n.eliminado, (SELECT count(*)::int FROM cobranza_aviso_facturas x WHERE x.aviso_id = a.id) AS facturas
           FROM cobranza_avisos a JOIN clientes c ON c.id = a.cliente_id JOIN cobranza_niveles n ON n.id = a.nivel_id
          WHERE ($1::uuid IS NULL OR a.cliente_id = $1) ORDER BY a.creado_en DESC, a.id LIMIT $2 OFFSET $3`,
        [f.clienteId ?? null, f.limite, f.desde],
      );
      const correos = new Map((await q<Record<string, any>>(`${CORREO_SQL} WHERE co.id = ANY($1::uuid[])`, [avisos.map((a) => a.correo_id)])).map((c) => [c.id as string, aCorreo(c)]));
      return {
        datos: avisos.map((a) => {
          const correo = correos.get(a.correo_id)!;
          return {
            id: a.id as string, fecha: new Date(a.creado_en).toISOString(), cliente: { id: a.cliente_id as string, razonSocial: a.razon_social as string },
            // Quitado de la configuración, ya no hay adónde apuntar: queda su nombre.
            nivel: { id: a.eliminado ? null : (a.nivel_id as string), nombre: a.nivel_nombre as string }, total: Number(a.total), facturas: Number(a.facturas), automatico: correo.automatico, correo,
          };
        }),
        total,
      };
    });
  }

  /* ------------------------------------------------------------------ envío automático */

  /**
   * El envío de cada día. Devuelve cuándo toca de nuevo, o null si se apagó. Si el servidor estuvo detenido y ya pasó la hora de
   * avisar, no envía: espera al próximo día hábil.
   */
  async correr(tenantId: string, ahora = new Date()): Promise<Date | null> {
    const { automatica } = await this.db.tx(tenantId, horarioDe);
    if (!automatica) return null;
    if (this.correo.disponible && enHorarioDeAviso(ahora)) {
      const clientes = await this.db.tx(tenantId, async (q) => {
        const listos = (await proponerAvisos(q)).filter((p) => !p.impedimento);
        const malos = await this.conCorreoMalo(q, listos);
        return listos.filter((p) => !malos.has(p.cliente.id)).map((p) => p.cliente.id);
      });
      let encolados = 0;
      for (let i = 0; i < clientes.length; i += TANDA) {
        const r = await this.db.tx(tenantId, (q) => this.encolar(q, tenantId, clientes.slice(i, i + TANDA), { usuarioId: null, seguidos: false }));
        encolados += r.enviados.length;
        if (r.tope !== null) break;
      }
      if (encolados) this.log.log(`Se dejaron ${encolados} aviso(s) de cobranza en la cola de la empresa ${tenantId}`);
    }
    // Se lee otra vez: la hora pudo cambiar mientras se armaban.
    const { automatica: sigue, hora } = await this.db.tx(tenantId, horarioDe);
    return sigue ? proximoEnvio(hora, ahora) : null;
  }

  /** Clientes cuyo último aviso no salió y siguen con la misma dirección: no se insiste todos los días con un correo malo. */
  private async conCorreoMalo(q: Q, propuestas: Propuesta[]): Promise<Set<string>> {
    const { cobranzaDiasEntreAvisos } = await parametros(q);
    const filas = await q<{ cliente_id: string; para: string[] }>(
      `SELECT DISTINCT ON (a.cliente_id) a.cliente_id, co.para FROM cobranza_avisos a JOIN correos_enviados co ON co.id = a.correo_id
        WHERE a.cliente_id = ANY($1::uuid[]) AND co.estado = 'fallido' AND co.intentos > 0 AND a.creado_en > now() - make_interval(days => $2) ORDER BY a.cliente_id, a.creado_en DESC`,
      [propuestas.map((p) => p.cliente.id), cobranzaDiasEntreAvisos],
    );
    const email = new Map(propuestas.map((p) => [p.cliente.id, p.cliente.email]));
    return new Set(filas.filter((f) => f.para[0] === email.get(f.cliente_id)).map((f) => f.cliente_id));
  }
}

export async function horarioDe(q: Q): Promise<{ automatica: boolean; hora: number }> {
  const [c] = await q<{ automatica: boolean; hora: number }>(`SELECT automatica, hora FROM cobranza_configuracion`);
  return { automatica: c?.automatica ?? false, hora: Number(c?.hora ?? 10) };
}
