import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { exigirVersion, resumenDe } from '../comun/version';
import { crearCentrosDeSucursales } from '../contabilidad/plan';
import { MODOS_POS } from '../empresas/rubros';
import { cambioDeLista } from '../precios/comun';

const textoOpcional = (max: number) =>
  z.string().trim().max(max).nullish().transform((v) => (v ? v : null));

/** Lista de precios de quienes compran ahí sin tener una propia. Cambiarla exige precios.editar. */
const ListaPrecio = z.string().uuid().nullable().optional();

// Largos máximos de dirección y comuna que acepta el SII.
export const SucursalSchema = z.object({
  nombre: z.string().trim().min(2).max(60),
  direccion: textoOpcional(70),
  comuna: textoOpcional(20),
  codigoSii: z.number().int().positive().nullish().transform((v) => v ?? null),
  listaPrecioId: ListaPrecio,
});
export const ActualizarSucursalSchema = z.object({
  nombre: z.string().trim().min(2).max(60).optional(),
  direccion: textoOpcional(70).optional(),
  comuna: textoOpcional(20).optional(),
  codigoSii: z.number().int().positive().nullable().optional(),
  listaPrecioId: ListaPrecio,
  activa: z.boolean().optional(),
  /** Ubicaciones dentro de la sucursal. Al desactivarlas no se borra nada. */
  usaUbicaciones: z.boolean().optional(),
});
export const CajaSchema = z.object({ nombre: z.string().trim().min(1).max(40), modoPos: z.enum(MODOS_POS) });
export const ActualizarCajaSchema = z.object({
  nombre: z.string().trim().min(1).max(40).optional(),
  modoPos: z.enum(MODOS_POS).optional(),
  /** Seguir vendiendo si se corta internet; las ventas suben al volver. */
  sinConexion: z.boolean().optional(),
  activa: z.boolean().optional(),
});

interface FilaSucursal {
  id: string;
  nombre: string;
  direccion: string | null;
  comuna: string | null;
  codigo_sii: number | null;
  lista_precio_id: string | null;
  activa: boolean;
  usa_ubicaciones: boolean;
}
interface FilaCaja {
  id: string;
  sucursal_id: string;
  nombre: string;
  modo_pos: string;
  activa: boolean;
  sin_conexion: boolean;
  serie_pedido: string | null;
}

const aSucursal = (f: FilaSucursal) => ({
  id: f.id, nombre: f.nombre, direccion: f.direccion, comuna: f.comuna, codigoSii: f.codigo_sii, listaPrecioId: f.lista_precio_id, activa: f.activa, usaUbicaciones: f.usa_ubicaciones,
  /** Sus cajas se editan aparte: no cuentan. */
  version: resumenDe([f.nombre, f.direccion, f.comuna, f.codigo_sii, f.lista_precio_id, f.activa, f.usa_ubicaciones]),
});
const aCaja = (f: FilaCaja) => ({ id: f.id, sucursalId: f.sucursal_id, nombre: f.nombre, modoPos: f.modo_pos, activa: f.activa, sinConexion: f.sin_conexion, seriePedido: f.serie_pedido });

/** Construye un UPDATE solo con los campos presentes. Las columnas vienen del código, nunca del cliente. */
function setParcial(columnas: Record<string, unknown>) {
  const presentes = Object.entries(columnas).filter(([, v]) => v !== undefined);
  return {
    sql: presentes.map(([c], i) => `${c} = $${i + 2}`).join(', '),
    valores: presentes.map(([, v]) => v),
  };
}

@Injectable()
export class SucursalesService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  /** Sucursales con sus cajas. */
  listar(s: Sesion) {
    return this.db.tx(s.tenantId, async (q) => {
      const sucursales = await q<FilaSucursal>(`SELECT * FROM sucursales ORDER BY activa DESC, creado_en`);
      const cajas = await q<FilaCaja>(`SELECT * FROM cajas ORDER BY activa DESC, nombre`);
      return sucursales.map((suc) => ({
        ...aSucursal(suc),
        cajas: cajas.filter((c) => c.sucursal_id === suc.id).map(aCaja),
      }));
    });
  }

  crear(s: Sesion, datos: z.infer<typeof SucursalSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const { listaPrecioId = null, ...propios } = datos;
      const lista = await cambioDeLista(q, s, null, listaPrecioId);
      const [fila] = await q<FilaSucursal>(
        `INSERT INTO sucursales (tenant_id, nombre, direccion, comuna, codigo_sii, lista_precio_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [s.tenantId, datos.nombre, datos.direccion, datos.comuna, datos.codigoSii, listaPrecioId],
      );
      // Cada sucursal nace con su centro de costo.
      await crearCentrosDeSucursales(q, s.tenantId);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'sucursal', entidadId: fila.id, accion: 'crear', cambios: { ...propios, ...lista }, ip: s.ip });
      return { ...aSucursal(fila), cajas: [] };
    });
  }

  actualizar(s: Sesion, id: string, datos: z.infer<typeof ActualizarSucursalSchema>, version?: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [antes] = await q<FilaSucursal>(`SELECT * FROM sucursales WHERE id = $1 FOR UPDATE`, [id]);
      if (!antes) throw new NotFoundException('La sucursal no existe');
      await exigirVersion(q, {
        leida: version, entidad: 'sucursal', id,
        actual: async () => ({ ...aSucursal(antes), cajas: (await q<FilaCaja>(`SELECT * FROM cajas WHERE sucursal_id = $1 ORDER BY activa DESC, nombre`, [id])).map(aCaja) }),
      });
      if (datos.activa === false && antes.activa) {
        const camino = await q<{ numero: string }>(`SELECT numero FROM traslados WHERE destino_id = $1 AND estado = 'en_transito' ORDER BY numero`, [id]);
        if (camino.length) {
          throw new ConflictException(
            `Va mercadería en camino a ${antes.nombre} (${camino.length === 1 ? `traslado N° ${camino[0].numero}` : `${camino.length} traslados, desde el N° ${camino[0].numero}`}): recíbela o anula el traslado antes de desactivarla`,
          );
        }
      }
      const { listaPrecioId, ...propios } = datos;
      const lista = await cambioDeLista(q, s, antes.lista_precio_id, listaPrecioId);
      const { sql, valores } = setParcial({
        nombre: datos.nombre, direccion: datos.direccion, comuna: datos.comuna, codigo_sii: datos.codigoSii, lista_precio_id: listaPrecioId, activa: datos.activa, usa_ubicaciones: datos.usaUbicaciones,
      });
      const [despues] = sql ? await q<FilaSucursal>(`UPDATE sucursales SET ${sql} WHERE id = $1 RETURNING *`, [id, ...valores]) : [antes];
      const cambios = { ...this.auditoria.diferencias(aSucursal(antes), propios), ...lista };
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'sucursal', entidadId: id, accion: 'editar', cambios, ip: s.ip });
      }
      return aSucursal(despues);
    });
  }

  crearCaja(s: Sesion, sucursalId: string, datos: z.infer<typeof CajaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [sucursal] = await q(`SELECT 1 FROM sucursales WHERE id = $1`, [sucursalId]);
      if (!sucursal) throw new NotFoundException('La sucursal no existe');
      const [fila] = await q<FilaCaja>(
        `INSERT INTO cajas (tenant_id, sucursal_id, nombre, modo_pos) VALUES ($1,$2,$3,$4) RETURNING *`,
        [s.tenantId, sucursalId, datos.nombre, datos.modoPos],
      );
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'caja', entidadId: fila.id, accion: 'crear', cambios: { ...datos, sucursalId }, ip: s.ip });
      return aCaja(fila);
    });
  }

  actualizarCaja(s: Sesion, id: string, datos: z.infer<typeof ActualizarCajaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const [antes] = await q<FilaCaja>(`SELECT * FROM cajas WHERE id = $1 FOR UPDATE`, [id]);
      if (!antes) throw new NotFoundException('La caja no existe');
      let serie: string | undefined;
      if (datos.sinConexion ?? antes.sin_conexion) {
        const [t] = await q<{ facturacion_activa: boolean }>(`SELECT facturacion_activa FROM tenants WHERE id = $1`, [s.tenantId]);
        if (t.facturacion_activa) throw new BadRequestException('Tu empresa emite boletas electrónicas y sin conexión todavía no se pueden entregar con folio');
        if ((datos.modoPos ?? antes.modo_pos) === 'restaurante' && !antes.serie_pedido) serie = await this.serieLibre(q, antes.sucursal_id);
      }
      const { sql, valores } = setParcial({ nombre: datos.nombre, modo_pos: datos.modoPos, activa: datos.activa, sin_conexion: datos.sinConexion, serie_pedido: serie });
      const [despues] = sql ? await q<FilaCaja>(`UPDATE cajas SET ${sql} WHERE id = $1 RETURNING *`, [id, ...valores]) : [antes];
      const cambios = this.auditoria.diferencias(aCaja(antes), datos);
      if (Object.keys(cambios).length) {
        await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'caja', entidadId: id, accion: 'editar', cambios, ip: s.ip });
      }
      return aCaja(despues);
    });
  }

  /** La primera letra que no usa otra caja de la sucursal, para numerar sus pedidos sin conexión. */
  private async serieLibre(q: Q, sucursalId: string): Promise<string> {
    // De a una por sucursal: dos cajas que se activan a la vez no toman la misma.
    await q(`SELECT 1 FROM sucursales WHERE id = $1 FOR UPDATE`, [sucursalId]);
    const usadas = new Set((await q<{ serie_pedido: string }>(`SELECT serie_pedido FROM cajas WHERE sucursal_id = $1 AND serie_pedido IS NOT NULL`, [sucursalId])).map((c) => c.serie_pedido));
    const libre = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find((x) => !usadas.has(x));
    if (!libre) throw new BadRequestException('En esta sucursal ya hay 26 cajas de restaurante que venden sin conexión: no quedan letras para sus pedidos');
    return libre;
  }
}
