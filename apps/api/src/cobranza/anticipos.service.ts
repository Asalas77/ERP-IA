import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { rutCliente } from '../clientes/clientes';
import { DevolucionDinero, FechaSchema, MontoSchema } from '../comun/anticipos';
import { DbService } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { pesos } from '../comun/pesos';
import { anularContabilizacion } from '../contabilidad/automaticos';
import { cuentaOBanco, descartarPropuestas } from '../tesoreria/cuentas';
import { bloquearSaldoAFavor, cobrosConAnticipo, exigirSaldoAFavor, registrarUsoCliente, type UsoAnticipoCliente, usosClientePorId } from './anticipos';

export const ListarAnticiposClienteSchema = z.object({ clienteId: z.string().uuid().optional() });
export const AplicarAnticipoClienteSchema = z.object({
  clienteId: z.string().uuid(),
  fecha: FechaSchema,
  aplicaciones: z.array(z.object({ ventaId: z.string().uuid(), monto: MontoSchema })).min(1, 'Elige al menos una venta').max(200),
});
export const DevolverAnticipoClienteSchema = z.object({ clienteId: z.string().uuid(), ...DevolucionDinero });

/** Saldo a favor de los clientes: verlo, usarlo en ventas a crédito, devolver el dinero y anular un uso. */
@Injectable()
export class AnticiposClienteService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
  ) {}

  listar(s: Sesion, f: z.infer<typeof ListarAnticiposClienteSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const cobros = (await cobrosConAnticipo(q, f)).filter((c) => c.disponible > 0);
      const ids = [...new Set(cobros.map((c) => c.clienteId))];
      const clientes = ids.length
        ? await q<{ id: string; rut: number | null; dv: string | null; razon_social: string }>(`SELECT id, rut, dv, razon_social FROM clientes WHERE id = ANY($1::uuid[]) ORDER BY lower(razon_social)`, [ids])
        : [];
      return {
        total: cobros.reduce((t, c) => t + c.disponible, 0),
        clientes: clientes.map((c) => {
          const suyos = cobros.filter((x) => x.clienteId === c.id);
          return {
            cliente: { id: c.id, rut: rutCliente(c.rut, c.dv), razonSocial: c.razon_social },
            disponible: suyos.reduce((t, x) => t + x.disponible, 0),
            cobros: suyos.map((x) => ({ cobroId: x.id, numero: x.numero, fecha: x.fecha, medio: x.medio, anticipo: x.anticipo, disponible: x.disponible, pedido: x.pedido })),
          };
        }),
      };
    });
  }

  /** Paga ventas a crédito con el saldo a favor: rebaja su saldo igual que un cobro. */
  aplicar(s: Sesion, d: z.infer<typeof AplicarAnticipoClienteSchema>): Promise<UsoAnticipoCliente> {
    return this.db.tx(s.tenantId, async (q) => {
      const ids = d.aplicaciones.map((a) => a.ventaId);
      if (new Set(ids).size !== ids.length) throw new BadRequestException('Una venta aparece dos veces');
      const saldo = await bloquearSaldoAFavor(q, d.clienteId);
      const cobros = exigirSaldoAFavor(saldo, d.aplicaciones.reduce((t, a) => t + a.monto, 0), d.fecha);
      // En el mismo orden en que las bloquea un cobro.
      const ventas = await q<{ id: string; numero: string; saldo: string; condicion: string; estado: string; estado_cobro: string | null; moneda: string }>(
        `SELECT id, numero, saldo, condicion, estado, estado_cobro, moneda FROM ventas WHERE cliente_id = $1 AND id = ANY($2::uuid[]) ORDER BY vencimiento, creada_en, numero FOR UPDATE`,
        [d.clienteId, ids],
      );
      for (const a of d.aplicaciones) {
        const v = ventas.find((x) => x.id === a.ventaId);
        if (!v || v.condicion !== 'credito') throw new BadRequestException('Una de las ventas no es una venta a crédito de este cliente');
        if (v.moneda !== 'CLP') throw new BadRequestException(`La venta N° ${v.numero} está en ${v.moneda}: el saldo a favor está en pesos y solo paga ventas en pesos`);
        if (v.estado !== 'pagada' || v.estado_cobro !== 'pendiente') throw new BadRequestException(`La venta N° ${v.numero} no tiene saldo por cobrar`);
        if (a.monto > Number(v.saldo)) throw new BadRequestException(`El monto supera el saldo de la venta N° ${v.numero} (${pesos(Number(v.saldo))})`);
      }
      const id = await registrarUsoCliente(q, s, this.auditoria, { clienteId: d.clienteId, fecha: d.fecha, cobros, aplicaciones: d.aplicaciones });
      return (await usosClientePorId(q, [id]))[0];
    });
  }

  /** Le devuelve al cliente el dinero que tiene a favor. */
  devolver(s: Sesion, d: z.infer<typeof DevolverAnticipoClienteSchema>): Promise<UsoAnticipoCliente> {
    return this.db.tx(s.tenantId, async (q) => {
      if (d.medio !== 'transferencia' && d.cuentaTesoreriaId) throw new BadRequestException('La cuenta de tesorería solo se indica por transferencia');
      const cobros = exigirSaldoAFavor(await bloquearSaldoAFavor(q, d.clienteId), d.monto, d.fecha);
      const cuenta = d.medio === 'transferencia' ? await cuentaOBanco(q, s.tenantId, d.cuentaTesoreriaId) : null;
      if (cuenta && cuenta.moneda !== 'CLP') throw new BadRequestException(`La cuenta ${cuenta.nombre} es en ${cuenta.moneda}: el saldo a favor se devuelve en pesos`);
      const id = await registrarUsoCliente(q, s, this.auditoria, {
        clienteId: d.clienteId, fecha: d.fecha, cobros, aplicaciones: null, dinero: { monto: d.monto, medio: d.medio, cuentaTesoreriaId: cuenta?.id ?? null, nota: d.nota },
      });
      return (await usosClientePorId(q, [id]))[0];
    });
  }

  /** Deja sin efecto un uso: las ventas recuperan su saldo y el dinero vuelve a estar a favor del cliente. */
  anular(s: Sesion, id: string, motivo: string): Promise<UsoAnticipoCliente> {
    return this.db.tx(s.tenantId, async (q) => {
      const [u] = await q<{ numero: string; estado: string; tipo: string; monto: string }>(`SELECT numero, estado, tipo, monto FROM usos_anticipo_cliente WHERE id = $1 FOR UPDATE`, [id]);
      if (!u) throw new NotFoundException('El uso del saldo a favor no existe');
      if (u.estado === 'anulado') throw new ConflictException(`El uso N° ${u.numero} ya está anulado`);
      // Los cobros antes que las ventas, como al usar el saldo: dos operaciones a la vez no se traban.
      await q(`SELECT id FROM cobros WHERE id IN (SELECT cobro_id FROM usos_anticipo_cliente_lineas WHERE uso_id = $1) ORDER BY fecha, numero FOR UPDATE`, [id]);
      if (u.tipo === 'devolucion') {
        const [conciliado] = await q(`SELECT 1 FROM conciliaciones WHERE referencia_tipo = 'anticipo_cliente_devuelto' AND referencia_id = $1 AND estado = 'confirmada'`, [id]);
        if (conciliado) throw new ConflictException('La devolución ya está conciliada con la cartola: deshaz la conciliación antes de anularla');
        await descartarPropuestas(q, 'anticipo_cliente_devuelto', id);
      } else {
        await q(
          `UPDATE ventas v SET saldo = v.saldo + x.monto, estado_cobro = CASE WHEN v.estado_cobro = 'pagada' THEN 'pendiente' ELSE v.estado_cobro END
             FROM (SELECT venta_id, sum(monto) AS monto FROM usos_anticipo_cliente_lineas WHERE uso_id = $1 GROUP BY venta_id) x WHERE v.id = x.venta_id`,
          [id],
        );
      }
      await q(`UPDATE usos_anticipo_cliente SET estado = 'anulado', anulado_por = $2, anulado_en = now(), motivo_anulacion = $3 WHERE id = $1`, [id, s.usuarioId, motivo]);
      await anularContabilizacion(q, s.tenantId, { tipo: 'uso_anticipo_cliente', id }, { glosa: `Anulación del uso N° ${u.numero} de un saldo a favor: ${motivo}`, usuarioId: s.usuarioId });
      await this.auditoria.registrar(q, {
        tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'uso_anticipo_cliente', entidadId: id, accion: 'anular', cambios: { motivo, monto: Number(u.monto) }, ip: s.ip,
      });
      return (await usosClientePorId(q, [id]))[0];
    });
  }
}
