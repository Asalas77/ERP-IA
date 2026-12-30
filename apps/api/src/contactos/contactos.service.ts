import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { anotarEvento } from '../integracion/anotar';
import { textoOpcional } from '../pedidos/comun';

export const USOS_CONTACTO = ['ventas', 'cobranza', 'compras', 'despacho'] as const;
export type UsoContacto = (typeof USOS_CONTACTO)[number];

const Contacto = z.object({
  /** El de uno ya guardado, para conservarlo. */
  id: z.string().uuid().optional(),
  nombre: z.string().trim().min(1, 'Escribe el nombre').max(80),
  cargo: textoOpcional(60),
  correo: z.union([z.string().trim().email('Escribe un correo válido').max(200), z.literal('')]).nullish().transform((v) => v || null),
  telefono: textoOpcional(40),
  usos: z.array(z.enum(USOS_CONTACTO)).max(4).default([]).transform((x) => [...new Set(x)]),
  activo: z.boolean().default(true),
});
export const ContactosSchema = z.object({ contactos: z.array(Contacto).max(30, 'Hasta 30 contactos por ficha') });

const Direccion = z.object({
  id: z.string().uuid().optional(),
  nombre: z.string().trim().min(1, 'Ponle un nombre').max(60),
  direccion: z.string().trim().min(1, 'Escribe la dirección').max(70),
  comuna: textoOpcional(20),
  ciudad: textoOpcional(20),
  /** El contacto del cliente que recibe. */
  contactoId: z.string().uuid().nullish().transform((v) => v ?? null),
  /** Horario o indicaciones. */
  indicaciones: textoOpcional(300),
  principal: z.boolean().default(false),
  activa: z.boolean().default(true),
});
export const DireccionesSchema = z
  .object({ direcciones: z.array(Direccion).max(100, 'Hasta 100 direcciones') })
  .refine((d) => d.direcciones.filter((x) => x.principal).length <= 1, { path: ['direcciones'], message: 'Solo una dirección es la principal' });

type Ficha = 'cliente' | 'proveedor';

export const aContacto = (c: Record<string, any>) => ({
  id: c.id as string, nombre: c.nombre as string, cargo: c.cargo as string | null, correo: c.correo as string | null, telefono: c.telefono as string | null,
  usos: c.usos as UsoContacto[], activo: c.activo as boolean,
});
export const aDireccion = (d: Record<string, any>) => ({
  id: d.id as string, nombre: d.nombre as string, direccion: d.direccion as string, comuna: d.comuna as string | null, ciudad: d.ciudad as string | null,
  contactoId: d.contacto_id as string | null, indicaciones: d.indicaciones as string | null, principal: d.principal as boolean, activa: d.activa as boolean,
});

export const contactosDe = async (q: Q, ficha: Ficha, id: string) =>
  (await q(`SELECT * FROM contactos WHERE ${ficha}_id = $1 ORDER BY orden`, [id])).map(aContacto);
export const direccionesDe = async (q: Q, clienteId: string) =>
  (await q(`SELECT * FROM cliente_direcciones WHERE cliente_id = $1 ORDER BY orden`, [clienteId])).map(aDireccion);

/** Los correos de los contactos activos de un cliente o proveedor para un uso; vacío si no hay ninguno. */
export async function correosPara(q: Q, ficha: Ficha, id: string, uso: UsoContacto): Promise<string[]> {
  const filas = await q<{ correo: string }>(
    `SELECT correo FROM contactos WHERE ${ficha}_id = $1 AND activo AND correo IS NOT NULL AND $2 = ANY(usos) ORDER BY orden`,
    [id, uso],
  );
  return [...new Map(filas.map((f) => [f.correo.toLowerCase(), f.correo])).values()];
}

const TABLA = { cliente: 'clientes', proveedor: 'proveedores' } as const;

@Injectable()
export class ContactosService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  listar(s: Sesion, ficha: Ficha, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.ficha(q, ficha, id);
      return contactosDe(q, ficha, id);
    });
  }

  direcciones(s: Sesion, clienteId: string) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.ficha(q, 'cliente', clienteId);
      return direccionesDe(q, clienteId);
    });
  }

  private async ficha(q: Q, ficha: Ficha, id: string, bloquear = false) {
    const [f] = await q(`SELECT id FROM ${TABLA[ficha]} WHERE id = $1${bloquear ? ' FOR UPDATE' : ''}`, [id]);
    if (!f) throw new NotFoundException(`El ${ficha} no existe`);
  }

  /** Reemplaza la lista completa; los que traen un id ya guardado lo conservan. */
  guardar(s: Sesion, ficha: Ficha, id: string, d: z.infer<typeof ContactosSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.ficha(q, ficha, id, true);
      const previos = new Set((await contactosDe(q, ficha, id)).map((c) => c.id));
      this.exigirPropios(d.contactos, previos);
      const quedan = d.contactos.flatMap((c) => c.id ?? []);
      await q(`DELETE FROM contactos WHERE ${ficha}_id = $1 AND NOT id = ANY($2::uuid[])`, [id, quedan]);
      for (const [orden, c] of d.contactos.entries()) {
        const valores = [c.nombre, c.cargo, c.correo, c.telefono, c.usos, c.activo, orden];
        if (c.id) await q(`UPDATE contactos SET nombre = $2, cargo = $3, correo = $4, telefono = $5, usos = $6, activo = $7, orden = $8 WHERE id = $1`, [c.id, ...valores]);
        else await q(`INSERT INTO contactos (tenant_id, ${ficha}_id, nombre, cargo, correo, telefono, usos, activo, orden) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [s.tenantId, id, ...valores]);
      }
      if (ficha === 'cliente') await q(`UPDATE cliente_direcciones SET contacto_id = NULL WHERE cliente_id = $1 AND contacto_id IS NOT NULL AND NOT contacto_id = ANY($2::uuid[])`, [id, quedan]);
      await this.cambio(q, s, ficha, id, 'contactos', d.contactos.length);
      return contactosDe(q, ficha, id);
    });
  }

  guardarDirecciones(s: Sesion, clienteId: string, d: z.infer<typeof DireccionesSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      await this.ficha(q, 'cliente', clienteId, true);
      this.exigirPropios(d.direcciones, new Set((await direccionesDe(q, clienteId)).map((x) => x.id)));
      const contactos = new Set((await contactosDe(q, 'cliente', clienteId)).map((c) => c.id));
      if (d.direcciones.some((x) => x.contactoId && !contactos.has(x.contactoId))) throw new BadRequestException('El contacto que recibe no es de este cliente');
      await q(`DELETE FROM cliente_direcciones WHERE cliente_id = $1 AND NOT id = ANY($2::uuid[])`, [clienteId, d.direcciones.flatMap((x) => x.id ?? [])]);
      for (const [orden, x] of d.direcciones.entries()) {
        const valores = [x.nombre, x.direccion, x.comuna, x.ciudad, x.contactoId, x.indicaciones, x.principal, x.activa, orden];
        if (x.id) await q(`UPDATE cliente_direcciones SET nombre = $2, direccion = $3, comuna = $4, ciudad = $5, contacto_id = $6, indicaciones = $7, principal = $8, activa = $9, orden = $10 WHERE id = $1`, [x.id, ...valores]);
        else await q(`INSERT INTO cliente_direcciones (tenant_id, cliente_id, nombre, direccion, comuna, ciudad, contacto_id, indicaciones, principal, activa, orden) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`, [s.tenantId, clienteId, ...valores]);
      }
      await this.cambio(q, s, 'cliente', clienteId, 'direcciones', d.direcciones.length);
      return direccionesDe(q, clienteId);
    });
  }

  private exigirPropios(xs: { id?: string }[], previos: Set<string>) {
    const ids = xs.flatMap((x) => x.id ?? []);
    if (ids.some((x) => !previos.has(x)) || new Set(ids).size !== ids.length) throw new BadRequestException('La lista cambió mientras la editabas: actualiza la página');
  }

  /** La ficha cambió para quien la lee desde otro sistema. */
  private async cambio(q: Q, s: Sesion, ficha: Ficha, id: string, que: string, cuantos: number) {
    await q(`UPDATE ${TABLA[ficha]} SET actualizado_en = now() WHERE id = $1`, [id]);
    if (ficha === 'cliente') anotarEvento(q, 'cliente.guardado', id);
    await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: ficha, entidadId: id, accion: `editar_${que}`, cambios: { [que]: cuantos }, ip: s.ip });
  }
}
