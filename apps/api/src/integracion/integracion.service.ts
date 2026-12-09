import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizarRut, parsearRut } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { CamposClienteSchema, cambiosCliente, guardarClientePorRut, guardarIdExterno } from './clientes-sync';
import { aClienteIntegracion, aProductoIntegracion, clienteIntegracion, PaginaSchema, paginar, SQL_CLIENTE, SQL_PRODUCTO } from './formas';
import type { LlaveIntegracion } from './llave.guard';
import { OutboxService } from './outbox.service';

export const GuardarClienteSchema = CamposClienteSchema.extend({ externoId: z.string().trim().min(1).max(100) });

export const StockSchema = z.object({
  sucursalId: z.string().uuid().optional(),
  productoIds: z
    .string()
    .optional()
    .transform((v) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : undefined))
    .pipe(z.array(z.string().uuid()).max(500).optional()),
});

export const FechaSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD').refine((f) => !Number.isNaN(Date.parse(f)), 'Fecha inválida');

export interface Totales {
  clientesActualizados: number;
  productosActualizados: number;
  eventosEmitidos: number;
}

/** Totales de un día (en hora de Chile) para la cuadratura. Los eventos se cuentan hacia `sistema` (o todos). */
export async function totalesDelDia(q: Q, fecha: string, sistema: string | null): Promise<Totales> {
  const dia = (col: string) =>
    `${col} >= ($1::date::timestamp AT TIME ZONE 'America/Santiago') AND ${col} < (($1::date + 1)::timestamp AT TIME ZONE 'America/Santiago')`;
  const [t] = await q<Totales>(
    `SELECT (SELECT count(*)::int FROM clientes WHERE ${dia('actualizado_en')}) AS "clientesActualizados",
            (SELECT count(*)::int FROM productos WHERE ${dia('actualizado_en')}) AS "productosActualizados",
            (SELECT count(*)::int FROM outbox_eventos WHERE ${dia('creado_en')} AND ($2::text IS NULL OR sistema_destino = $2)
                AND evento <> 'ping') AS "eventosEmitidos"`,
    [fecha, sistema],
  );
  return t;
}

/** Lo que ven y hacen los otros sistemas con su llave (rutas /api/integracion/v1). */
@Injectable()
export class IntegracionService {
  constructor(
    private readonly db: DbService,
    private readonly outbox: OutboxService,
    private readonly auditoria: AuditoriaService,
  ) {}

  private async empresaDe(q: Q, tenantId: string) {
    const [t] = await q(`SELECT rut, dv, razon_social, giro, direccion, comuna, ciudad, rubro FROM tenants WHERE id = $1`, [tenantId]);
    return t;
  }

  ping(l: LlaveIntegracion) {
    return this.db.tx(l.tenantId, async (q) => {
      const t = await this.empresaDe(q, l.tenantId);
      return {
        ok: true,
        sistema: 'erpia',
        empresa: { rut: normalizarRut({ cuerpo: t.rut, dv: t.dv }), razonSocial: t.razon_social },
        llave: { nombre: l.nombre, permisos: l.permisos },
      };
    });
  }

  empresa(l: LlaveIntegracion) {
    return this.db.tx(l.tenantId, async (q) => {
      const t = await this.empresaDe(q, l.tenantId);
      return {
        rut: normalizarRut({ cuerpo: t.rut, dv: t.dv }), razonSocial: t.razon_social, giro: t.giro, direccion: t.direccion,
        comuna: t.comuna, ciudad: t.ciudad, rubro: t.rubro,
      };
    });
  }

  async sucursales(l: LlaveIntegracion) {
    const filas = await this.db.tx(l.tenantId, (q) => q(`SELECT id, nombre, direccion, activa FROM sucursales ORDER BY nombre`));
    return { datos: filas.map((s) => ({ id: s.id, nombre: s.nombre, direccion: s.direccion, activa: s.activa })) };
  }

  clientes(l: LlaveIntegracion, f: z.infer<typeof PaginaSchema>) {
    return this.db.tx(l.tenantId, (q) => paginar(q, SQL_CLIENTE, 'c', f, aClienteIntegracion));
  }

  async clientePorRut(l: LlaveIntegracion, texto: string) {
    const rut = parsearRut(texto);
    if (!rut) throw new BadRequestException('RUT inválido: revisa el dígito verificador');
    const [c] = await this.db.tx(l.tenantId, (q) => q(`${SQL_CLIENTE} WHERE c.rut = $1`, [rut.cuerpo]));
    if (!c) throw new NotFoundException('No hay un cliente con ese RUT');
    return aClienteIntegracion(c);
  }

  /**
   * Crea o actualiza un cliente por RUT. La Idempotency-Key es obligatoria: repetirla devuelve la misma respuesta sin
   * volver a aplicar. No avisa de vuelta al sistema de la llave (sin bucles), pero sí a las otras conexiones activas.
   */
  async guardarCliente(l: LlaveIntegracion, texto: string, clave: string | undefined, cuerpo: unknown) {
    const idem = (clave ?? '').trim();
    if (!idem || idem.length > 200) throw new BadRequestException('Falta el encabezado Idempotency-Key (máximo 200 caracteres)');
    const rut = parsearRut(texto);
    if (!rut) throw new BadRequestException('RUT inválido: revisa el dígito verificador');
    const ruta = `PUT /clientes/por-rut/${normalizarRut(rut)}`;
    const { externoId, ...campos } = GuardarClienteSchema.parse(cuerpo);
    return this.db.tx(l.tenantId, async (q) => {
      const [previa] = await q<{ ruta: string; respuesta: unknown }>(
        `SELECT ruta, respuesta FROM peticiones_integracion WHERE llave_id = $1 AND clave = $2`,
        [l.llaveId, idem],
      );
      if (previa) {
        if (previa.ruta !== ruta) throw new ConflictException('Esa Idempotency-Key ya se usó en otra petición');
        return previa.respuesta;
      }
      const { id, antes } = await guardarClientePorRut(q, l.tenantId, rut, campos);
      await guardarIdExterno(q, l.tenantId, 'cliente', id, l.sistema, externoId);
      await this.auditoria.registrar(q, {
        tenantId: l.tenantId, actorId: null, entidad: 'cliente', entidadId: id, accion: antes ? 'editar' : 'crear',
        cambios: cambiosCliente(antes, campos), ip: l.ip, llave: { nombre: l.nombre, sistema: l.sistema },
      });
      const respuesta = await clienteIntegracion(q, id);
      await this.outbox.encolarEvento(q, l.tenantId, { evento: 'cliente.guardado', recursoId: id, cuerpo: respuesta, excepto: l.sistema });
      await q(
        `INSERT INTO peticiones_integracion (tenant_id, llave_id, clave, ruta, respuesta) VALUES ($1,$2,$3,$4,$5)`,
        [l.tenantId, l.llaveId, idem, ruta, JSON.stringify(respuesta)],
      );
      return respuesta;
    });
  }

  productos(l: LlaveIntegracion, f: z.infer<typeof PaginaSchema>) {
    return this.db.tx(l.tenantId, (q) => paginar(q, SQL_PRODUCTO, 'p', f, aProductoIntegracion));
  }

  async stock(l: LlaveIntegracion, f: z.infer<typeof StockSchema>) {
    const filas = await this.db.tx(l.tenantId, (q) =>
      q(
        `SELECT s.producto_id, s.sucursal_id, s.cantidad, p.costo_promedio
           FROM stock s JOIN productos p ON p.id = s.producto_id
          WHERE ($1::uuid IS NULL OR s.sucursal_id = $1::uuid) AND ($2::uuid[] IS NULL OR s.producto_id = ANY($2::uuid[]))
          ORDER BY s.producto_id, s.sucursal_id
          LIMIT 5000`,
        [f.sucursalId ?? null, f.productoIds ?? null],
      ),
    );
    return {
      datos: filas.map((s) => ({
        productoId: s.producto_id, sucursalId: s.sucursal_id, cantidad: Number(s.cantidad), costoPromedio: Number(s.costo_promedio),
      })),
    };
  }

  async cuadratura(l: LlaveIntegracion, fecha: string) {
    const totales = await this.db.tx(l.tenantId, (q) => totalesDelDia(q, fecha, l.sistema === 'otro' ? null : l.sistema));
    return { fecha, totales };
  }
}
