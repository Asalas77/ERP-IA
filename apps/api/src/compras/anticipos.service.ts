import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DevolucionDinero, FechaSchema, MontoSchema } from '../comun/anticipos';
import { DbService } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { pesos } from '../comun/pesos';
import { anularContabilizacion } from '../contabilidad/automaticos';
import { cuentaOBanco, descartarPropuestas } from '../tesoreria/cuentas';
import { bloquearAnticipos, exigirAnticipos, pagosConAnticipo, registrarUsoProveedor, type UsoAnticipoProveedor, usosProveedorPorId } from './anticipos';
import { SALDOS_SQL } from './compras.service';
import { rutProveedor } from './proveedores';

export const ListarAnticiposProveedorSchema = z.object({ proveedorId: z.string().uuid().optional() });
export const AplicarAnticipoProveedorSchema = z.object({
  proveedorId: z.string().uuid(),
  fecha: FechaSchema,
  aplicaciones: z.array(z.object({ compraId: z.string().uuid(), monto: MontoSchema })).min(1, 'Elige al menos un documento').max(200),
});
/** El proveedor devuelve el dinero de un anticipo. */
export const DevolverAnticipoProveedorSchema = z.object({ proveedorId: z.string().uuid(), ...DevolucionDinero });

/** Anticipos a proveedores: verlos, usarlos en documentos por pagar, recibir el dinero de vuelta y anular un uso. */
@Injectable()
export class AnticiposProveedorService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  listar(s: Sesion, f: z.infer<typeof ListarAnticiposProveedorSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const pagos = (await pagosConAnticipo(q, f)).filter((p) => p.disponible > 0);
      const ids = [...new Set(pagos.map((p) => p.proveedorId))];
      const proveedores = ids.length
        ? await q<{ id: string; rut: number | null; dv: string | null; razon_social: string }>(`SELECT id, rut, dv, razon_social FROM proveedores WHERE id = ANY($1::uuid[]) ORDER BY lower(razon_social)`, [ids])
        : [];
      return {
        total: pagos.reduce((t, p) => t + p.disponible, 0),
        proveedores: proveedores.map((p) => {
          const suyos = pagos.filter((x) => x.proveedorId === p.id);
          return {
            proveedor: { id: p.id, rut: rutProveedor(p.rut, p.dv), razonSocial: p.razon_social },
            disponible: suyos.reduce((t, x) => t + x.disponible, 0),
            pagos: suyos.map((x) => ({ pagoId: x.id, numero: x.numero, fecha: x.fecha, medio: x.medio, anticipo: x.anticipo, disponible: x.disponible, ordenCompra: x.ordenCompra })),
          };
        }),
      };
    });
  }

  /** Paga documentos aceptados con lo que ya se le adelantó al proveedor. */
  aplicar(s: Sesion, d: z.infer<typeof AplicarAnticipoProveedorSchema>): Promise<UsoAnticipoProveedor> {
    return this.db.tx(s.tenantId, async (q) => {
      const ids = d.aplicaciones.map((a) => a.compraId);
      if (new Set(ids).size !== ids.length) throw new BadRequestException('Un documento aparece dos veces');
      const pagos = exigirAnticipos(await bloquearAnticipos(q, d.proveedorId), d.aplicaciones.reduce((t, a) => t + a.monto, 0), d.fecha);
      // Con los documentos bloqueados: un pago a la vez no puede pagar el mismo saldo.
      await q(`SELECT id FROM compras WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [ids]);
      const compras = await q<{ id: string; proveedor_id: string; estado: string; tipo: string; folio: string | null; moneda: string; saldo: string }>(
        `WITH saldos AS (${SALDOS_SQL}) SELECT c.id, c.proveedor_id, c.estado, c.tipo, c.folio, c.moneda, sa.saldo FROM compras c JOIN saldos sa ON sa.id = c.id WHERE c.id = ANY($1::uuid[])`,
        [ids],
      );
      for (const a of d.aplicaciones) {
        const c = compras.find((x) => x.id === a.compraId);
        if (!c || c.proveedor_id !== d.proveedorId) throw new BadRequestException('Uno de los documentos no existe o es de otro proveedor');
        const nombre = c.folio ? `El documento N° ${c.folio}` : 'El documento';
        if (c.estado !== 'aceptada') throw new BadRequestException(`${nombre} no está aceptado`);
        if (c.tipo === 'nota_credito') throw new BadRequestException('Una nota de crédito no se paga: rebaja la factura que corrige');
        if (c.moneda !== 'CLP') throw new BadRequestException(`${nombre} está en ${c.moneda}: los anticipos están en pesos y solo pagan documentos en pesos`);
        if (a.monto > Number(c.saldo)) throw new BadRequestException(`El monto supera el saldo ${c.folio ? `del documento N° ${c.folio}` : 'del documento'} (${pesos(Number(c.saldo))})`);
      }
      const id = await registrarUsoProveedor(q, s, this.auditoria, { proveedorId: d.proveedorId, fecha: d.fecha, pagos, aplicaciones: d.aplicaciones });
      return (await usosProveedorPorId(q, [id]))[0];
    });
  }

  devolver(s: Sesion, d: z.infer<typeof DevolverAnticipoProveedorSchema>): Promise<UsoAnticipoProveedor> {
    return this.db.tx(s.tenantId, async (q) => {
      if (d.medio !== 'transferencia' && d.cuentaTesoreriaId) throw new BadRequestException('La cuenta de tesorería solo se indica por transferencia');
      const pagos = exigirAnticipos(await bloquearAnticipos(q, d.proveedorId), d.monto, d.fecha);
      const cuenta = d.medio === 'transferencia' ? await cuentaOBanco(q, s.tenantId, d.cuentaTesoreriaId) : null;
      if (cuenta && cuenta.moneda !== 'CLP') throw new BadRequestException(`La cuenta ${cuenta.nombre} es en ${cuenta.moneda}: los anticipos se devuelven en pesos`);
      const id = await registrarUsoProveedor(q, s, this.auditoria, {
        proveedorId: d.proveedorId, fecha: d.fecha, pagos, aplicaciones: null, dinero: { monto: d.monto, medio: d.medio, cuentaTesoreriaId: cuenta?.id ?? null, nota: d.nota },
      });
      return (await usosProveedorPorId(q, [id]))[0];
    });
  }

  /** Deja sin efecto un uso: los documentos vuelven a deber lo que pagó y el anticipo queda disponible. */
  anular(s: Sesion, id: string, motivo: string): Promise<UsoAnticipoProveedor> {
    return this.db.tx(s.tenantId, async (q) => {
      const [u] = await q<{ numero: string; estado: string; tipo: string; monto: string }>(`SELECT numero, estado, tipo, monto FROM usos_anticipo_proveedor WHERE id = $1 FOR UPDATE`, [id]);
      if (!u) throw new NotFoundException('El uso del anticipo no existe');
      if (u.estado === 'anulado') throw new ConflictException(`El uso N° ${u.numero} ya está anulado`);
      if (u.tipo === 'devolucion') {
        const [conciliado] = await q(`SELECT 1 FROM conciliaciones WHERE referencia_tipo = 'anticipo_proveedor_devuelto' AND referencia_id = $1 AND estado = 'confirmada'`, [id]);
        if (conciliado) throw new ConflictException('La devolución ya está conciliada con la cartola: deshaz la conciliación antes de anularla');
        await descartarPropuestas(q, 'anticipo_proveedor_devuelto', id);
      }
      await q(`UPDATE usos_anticipo_proveedor SET estado = 'anulado', anulado_por = $2, anulado_en = now(), motivo_anulacion = $3 WHERE id = $1`, [id, s.usuarioId, motivo]);
      await anularContabilizacion(q, s.tenantId, { tipo: 'uso_anticipo_proveedor', id }, { glosa: `Anulación del uso N° ${u.numero} de un anticipo a proveedor: ${motivo}`, usuarioId: s.usuarioId });
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'uso_anticipo_proveedor', entidadId: id, accion: 'anular', cambios: { motivo, monto: Number(u.monto) }, ip: s.ip,
      });
      return (await usosProveedorPorId(q, [id]))[0];
    });
  }
}
