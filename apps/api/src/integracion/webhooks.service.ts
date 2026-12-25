import { timingSafeEqual } from 'node:crypto';
import { BadRequestException, HttpException, Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { normalizarRut, parsearRut } from '@erpia/dominio';
import { z, ZodError } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { RutSchema } from '../empresas/empresas.esquemas';
import { descifrar } from '../facturacion/secretos';
import { CamposClienteSchema, cambiosCliente, guardarClientePorRut, guardarIdExterno } from './clientes-sync';
import { clienteIntegracion } from './formas';
import { firmar, OutboxService } from './outbox.service';
import { esSistema, Sistema, SISTEMAS } from './permisos';

export interface ContextoWebhook {
  /** Consultas en la transacción de la empresa (con RLS). */
  q: Q;
  tenantId: string;
  sistema: Sistema;
  evento: string;
  eventoId: string;
  datos: any;
}

export interface ResultadoWebhook {
  resultado: 'aplicado' | 'ignorado';
  detalle?: string;
  /** Se agrega a la respuesta. */
  respuesta?: Record<string, unknown>;
}

export type ManejadorWebhook = (ctx: ContextoWebhook) => Promise<ResultadoWebhook>;

/** Margen de la marca de tiempo de un webhook entrante. */
const VENTANA_SEGUNDOS = 300;

/** Un webhook rechazado: el motivo queda en el log, nunca en la respuesta. */
class Rechazo extends Error {}

const ClienteCrmvSchema = CamposClienteSchema.extend({
  id: z.union([z.string(), z.number()]).transform(String).pipe(z.string().min(1).max(100)),
  rut: RutSchema,
  actualizadoEn: z.string().datetime({ offset: true }),
});

/**
 * Webhooks entrantes (POST /api/integracion/v1/webhooks). Se autentican con la firma HMAC del secreto de la conexión,
 * no con llave. Verifica conexión activa, marca de tiempo (±5 min), firma (secreto actual o anterior vigente) y que el
 * id no se haya recibido antes. Luego despacha al manejador registrado para (sistema, evento).
 */
@Injectable()
export class WebhooksService {
  private readonly log = new Logger('Integraciones');
  private readonly manejadores = new Map<string, ManejadorWebhook>();

  constructor(
    private readonly db: DbService,
    private readonly outbox: OutboxService,
    private readonly auditoria: AuditoriaService,
  ) {
    for (const s of SISTEMAS) this.registrarManejador(s, 'ping', async () => ({ resultado: 'aplicado', respuesta: { ok: true } }));
    this.registrarManejador('crmv', 'cliente.guardado', (ctx) => this.clienteDesdeCrmv(ctx));
  }

  /** Eventos que se aceptan, como "sistema:evento" (la documentación de integración se contrasta con esto). */
  eventosAceptados(): string[] {
    return [...this.manejadores.keys()].sort();
  }

  registrarManejador(sistema: Sistema, evento: string, fn: ManejadorWebhook): void {
    this.manejadores.set(`${sistema}:${evento}`, fn);
  }

  async recibir(encabezados: Record<string, string | string[] | undefined>, crudo: unknown, ip?: string) {
    const h = (n: string) => {
      const v = encabezados[n];
      return (Array.isArray(v) ? v[0] : v ?? '').trim();
    };
    const sistema = h('x-integracion-sistema');
    try {
      if (!Buffer.isBuffer(crudo)) throw new Rechazo('el cuerpo no llegó crudo');
      if (!esSistema(sistema)) throw new Rechazo(`sistema desconocido "${sistema.slice(0, 20)}"`);
      const rut = parsearRut(h('x-integracion-empresa'));
      if (!rut) throw new Rechazo('falta el RUT de la empresa');
      const eventoId = h('x-integracion-id');
      const evento = h('x-integracion-evento');
      if (!eventoId || eventoId.length > 100 || !evento || evento.length > 60) throw new Rechazo('faltan el id o el evento');
      const timestamp = h('x-integracion-timestamp');
      if (!/^\d{1,12}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > VENTANA_SEGUNDOS) {
        throw new Rechazo('marca de tiempo fuera de plazo');
      }
      const firma = h('x-integracion-firma');

      // Mientras nadie verifique el RUT puede haber más de una empresa con él: el evento es de la que tiene el secreto de la firma.
      const candidatas = await this.db.query<{ id: string }>(
        `SELECT id FROM tenants WHERE rut = $1 AND dv = $2 AND estado <> 'suspendida' ORDER BY rut_verificado_en IS NULL, creado_en`,
        [rut.cuerpo, rut.dv],
      );
      let rechazo = new Rechazo(`no hay una empresa con RUT ${normalizarRut(rut)}`);
      const recibirEn = (empresa: { id: string }) => this.db.tx(empresa.id, async (q) => {
        const [c] = await q<{ activa: boolean; secreto_cifrado: string; secreto_anterior_cifrado: string | null; anterior_vigente: boolean }>(
          `SELECT activa, secreto_cifrado, secreto_anterior_cifrado, COALESCE(secreto_anterior_vence_en > now(), false) AS anterior_vigente
             FROM conexiones_integracion WHERE sistema = $1`,
          [sistema],
        );
        if (!c?.activa) throw new Rechazo('la conexión no existe o está apagada');
        const secretos = [descifrar(c.secreto_cifrado, empresa.id)];
        if (c.anterior_vigente && c.secreto_anterior_cifrado) secretos.push(descifrar(c.secreto_anterior_cifrado, empresa.id));
        if (!secretos.some((s) => firmaValida(firmar(s, timestamp, crudo), firma))) throw new Rechazo('firma inválida');

        let cuerpo: any;
        try {
          cuerpo = JSON.parse(crudo.toString('utf8'));
        } catch {
          throw new BadRequestException('El cuerpo no es un JSON válido');
        }
        const [nuevo] = await q(
          `INSERT INTO webhooks_recibidos (tenant_id, sistema, evento_id, evento, resultado) VALUES ($1,$2,$3,$4,'aplicado')
           ON CONFLICT (tenant_id, sistema, evento_id) DO NOTHING RETURNING evento_id`,
          [empresa.id, sistema, eventoId, evento],
        );
        if (!nuevo) return { ok: true, repetido: true };

        const anotar = (resultado: string, detalle: string | null) =>
          q(`UPDATE webhooks_recibidos SET resultado = $3, detalle = $4 WHERE sistema = $1 AND evento_id = $2`, [
            sistema, eventoId, resultado, detalle?.slice(0, 500) ?? null,
          ]);
        const manejador = this.manejadores.get(`${sistema}:${evento}`);
        if (!manejador) {
          await anotar('ignorado', 'Evento desconocido');
          return { ok: true, resultado: 'ignorado' };
        }
        await q('SAVEPOINT manejador_webhook');
        try {
          const datos = cuerpo && typeof cuerpo === 'object' && 'datos' in cuerpo ? cuerpo.datos : cuerpo;
          const r = await manejador({ q, tenantId: empresa.id, sistema, evento, eventoId, datos });
          await anotar(r.resultado, r.detalle ?? null);
          return { ok: true, resultado: r.resultado, ...(r.respuesta ?? {}) };
        } catch (e) {
          // Datos que no se pueden aplicar: reintentar no sirve, así que se anota el error y se responde 200.
          const permanente = e instanceof ZodError || (e instanceof HttpException && e.getStatus() < 500);
          if (!permanente) throw e;
          await q('ROLLBACK TO SAVEPOINT manejador_webhook');
          const mensaje = e instanceof ZodError ? `Datos inválidos: ${e.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ')}` : (e as Error).message;
          await anotar('error', mensaje);
          return { ok: false, resultado: 'error', mensaje };
        }
      });
      for (const empresa of candidatas) {
        try {
          return await recibirEn(empresa);
        } catch (e) {
          if (!(e instanceof Rechazo)) throw e;
          rechazo = e;
        }
      }
      throw rechazo;
    } catch (e) {
      if (!(e instanceof Rechazo)) throw e;
      this.log.warn(`Webhook rechazado desde ${ip ?? 'IP desconocida'} (sistema "${esSistema(sistema) ? sistema : '?'}"): ${e.message}`);
      throw new UnauthorizedException('Webhook no autorizado');
    }
  }

  /**
   * Cliente creado o editado en CRMV. Clave: el RUT. Gana el cambio más reciente: si el cliente de ERP-IA se editó
   * después (actualizado_en posterior a datos.actualizadoEn), se conserva y el cambio de CRMV queda en la auditoría.
   * Guarda el id de CRMV y avisa a las otras conexiones, nunca de vuelta a CRMV.
   */
  private async clienteDesdeCrmv({ q, tenantId, datos }: ContextoWebhook): Promise<ResultadoWebhook> {
    const d = ClienteCrmvSchema.parse(datos);
    const { id: externoId, rut, actualizadoEn, ...campos } = d;
    const [local] = await q<{ id: string; actualizado_en: Date }>(`SELECT id, actualizado_en FROM clientes WHERE rut = $1 FOR UPDATE`, [rut.cuerpo]);
    const llave = { nombre: 'Webhook de CRMV', sistema: 'crmv' };
    if (local && new Date(local.actualizado_en).getTime() >= Date.parse(actualizadoEn)) {
      await guardarIdExterno(q, tenantId, 'cliente', local.id, 'crmv', externoId);
      const [antes] = await q(`SELECT * FROM clientes WHERE id = $1`, [local.id]);
      await this.auditoria.registrar(q, {
        tenantId, actorId: null, entidad: 'cliente', entidadId: local.id, accion: 'conflicto_integracion', llave,
        cambios: { descartados: cambiosCliente(antes, campos), recibidoActualizadoEn: actualizadoEn },
      });
      return { resultado: 'ignorado', detalle: 'El cliente en ERP-IA tiene un cambio más reciente: se conservó el de ERP-IA' };
    }
    const { id, antes } = await guardarClientePorRut(q, tenantId, rut, campos);
    await guardarIdExterno(q, tenantId, 'cliente', id, 'crmv', externoId);
    await this.auditoria.registrar(q, {
      tenantId, actorId: null, entidad: 'cliente', entidadId: id, accion: antes ? 'editar' : 'crear', llave, cambios: cambiosCliente(antes, campos),
    });
    await this.outbox.encolarEvento(q, tenantId, { evento: 'cliente.guardado', recursoId: id, cuerpo: await clienteIntegracion(q, id), excepto: 'crmv' });
    return { resultado: 'aplicado', detalle: `${antes ? 'Actualizado' : 'Creado'} el cliente ${normalizarRut(rut)}` };
  }
}

function firmaValida(esperada: string, recibida: string): boolean {
  const a = Buffer.from(esperada, 'utf8');
  const b = Buffer.from(recibida, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
