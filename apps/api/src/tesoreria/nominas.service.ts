import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { normalizarRut } from '@erpia/dominio';
import { z } from 'zod';
import { AuditoriaService } from '../auditoria/auditoria.service';
import { DbService, Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { hoyEnChile } from '../comun/fechas';
import { siguiente } from '../caja/lineas';
import { pesos } from '../comun/pesos';
import { pagosConAnticipo } from '../compras/anticipos';
import { SALDOS_SQL } from '../compras/compras.service';
import { PagosService } from '../compras/pagos.service';
import { cuentaTesoreria } from './cuentas';
import { aprobacionDe, cancelarDe, elegirFlujo, enCursoDe, flujosDe, leerAprobacion, solicitar } from '../aprobaciones/control';

export const NominaSchema = z.object({
  cuentaTesoreriaId: z.string().uuid(),
  compraIds: z.array(z.string().uuid()).min(1).max(500),
});
export const ListarNominasSchema = z.object({ estado: z.enum(['borrador', 'aprobada', 'anulada']).optional() });

/** Una transferencia de la nómina: un proveedor con todo lo que se le paga. */
export interface TransferenciaNomina {
  rut: string;
  nombre: string;
  banco: string | null;
  tipoCuenta: string | null;
  numeroCuenta: string | null;
  monto: number;
  correo: string | null;
  glosa: string;
}

/**
 * Formato de archivo de una nómina para cargarla en un banco. Hoy solo existe el genérico documentado; los formatos
 * propietarios de cada banco se agregan implementando esta interfaz.
 */
export interface FormatoNomina {
  clave: string;
  nombre: string;
  extension: string;
  tipoContenido: string;
  generar(transferencias: TransferenciaNomina[]): string;
}

const celda = (v: string | number | null) => {
  const t = v === null ? '' : String(v);
  return /[",;\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};

/** CSV genérico: RUT proveedor, nombre, banco, tipo de cuenta, número de cuenta, monto, correo y glosa. */
export const FORMATO_GENERICO: FormatoNomina = {
  clave: 'generico',
  nombre: 'CSV genérico',
  extension: 'csv',
  tipoContenido: 'text/csv; charset=utf-8',
  generar(transferencias) {
    const filas = [
      ['RUT proveedor', 'Nombre', 'Banco', 'Tipo de cuenta', 'Número de cuenta', 'Monto', 'Correo', 'Glosa'],
      ...transferencias.map((t) => [t.rut, t.nombre, t.banco, t.tipoCuenta, t.numeroCuenta, t.monto, t.correo, t.glosa]),
    ];
    return `${filas.map((f) => f.map(celda).join(',')).join('\r\n')}\r\n`;
  },
};

export const FORMATOS_NOMINA: Record<string, FormatoNomina> = { generico: FORMATO_GENERICO };

@Injectable()
export class NominasService {
  constructor(
    private readonly db: DbService,
    private readonly auditoria: AuditoriaService,
    private readonly pagos: PagosService,
  ) {}

  listar(s: Sesion, f: z.infer<typeof ListarNominasSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const filas = await q<{ id: string }>(`SELECT id FROM nominas_pago WHERE ($1::text IS NULL OR estado = $1) ORDER BY numero DESC LIMIT 200`, [f.estado ?? null]);
      return { datos: (await this.varias(q, filas.map((x) => x.id))).map(({ lineas: _l, ...resto }) => resto) };
    });
  }

  obtener(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, (q) => this.obtenerEn(q, id, s));
  }

  private async obtenerEn(q: Q, id: string, s: Sesion) {
    const [n] = await this.varias(q, [id]);
    if (!n) throw new NotFoundException('La nómina no existe');
    return { ...n, aprobacion: await aprobacionDe(q, s, 'nomina_pago', id) };
  }

  private async varias(q: Q, ids: string[]) {
    if (!ids.length) return [];
    const filas = await q<Record<string, any>>(
      `SELECT n.*, ct.nombre AS cuenta_nombre FROM nominas_pago n JOIN cuentas_tesoreria ct ON ct.id = n.cuenta_tesoreria_id WHERE n.id = ANY($1::uuid[])`,
      [ids],
    );
    const lineas = await q<Record<string, any>>(
      `SELECT l.*, c.tipo, c.folio, p.rut, p.dv, p.razon_social, p.banco, p.tipo_cuenta, p.numero_cuenta, p.email, p.email_pagos
         FROM nomina_lineas l JOIN compras c ON c.id = l.compra_id JOIN proveedores p ON p.id = l.proveedor_id
        WHERE l.nomina_id = ANY($1::uuid[]) ORDER BY p.razon_social, c.fecha_vencimiento, c.folio`,
      [ids],
    );
    // En una nómina por aprobar, avisa si a alguien ya se le pagó por adelantado: podría pagarse dos veces.
    const adelantado = new Map<string, number>();
    if (filas.some((n) => n.estado === 'borrador')) {
      for (const p of await pagosConAnticipo(q, {})) if (p.disponible > 0) adelantado.set(p.proveedorId, (adelantado.get(p.proveedorId) ?? 0) + p.disponible);
    }
    const porId = new Map(filas.map((n) => [n.id as string, n]));
    return ids
      .map((id) => porId.get(id))
      .filter((n): n is Record<string, any> => Boolean(n))
      .map((n) => {
        const propias = lineas.filter((l) => l.nomina_id === n.id);
        const sinDatos = (l: Record<string, any>) => !l.banco || !l.numero_cuenta;
        const sinBanco = [...new Set(propias.filter(sinDatos).map((l) => l.razon_social as string))];
        const conAnticipo = n.estado === 'borrador' ? [...new Map(propias.filter((l) => adelantado.has(l.proveedor_id)).map((l) => [l.proveedor_id as string, l.razon_social as string]))] : [];
        return {
          id: n.id as string,
          numero: Number(n.numero),
          cuentaTesoreria: { id: n.cuenta_tesoreria_id as string, nombre: n.cuenta_nombre as string },
          estado: n.estado as string,
          total: Number(n.total),
          proveedores: new Set(propias.map((l) => l.proveedor_id)).size,
          creadaEn: n.creada_en,
          aprobadaEn: n.aprobada_en ?? null,
          advertencias: [
            ...sinBanco.map((p) => `${p} no tiene datos bancarios completos: la transferencia se debe completar a mano`),
            ...conAnticipo.map(([id, p]) => `${p} tiene ${pesos(adelantado.get(id)!)} en anticipos sin usar: aplícalos a sus documentos antes de pagar`),
          ],
          lineas: propias.map((l) => ({
            compraId: l.compra_id as string,
            compra: { tipo: l.tipo as string, folio: l.folio === null ? null : Number(l.folio) },
            proveedor: { id: l.proveedor_id as string, rut: l.rut === null ? '' : normalizarRut({ cuerpo: l.rut, dv: l.dv }), razonSocial: l.razon_social as string },
            monto: Number(l.monto),
            pagoProveedorId: (l.pago_proveedor_id ?? null) as string | null,
            sinDatosBancarios: sinDatos(l),
          })),
        };
      });
  }

  crear(s: Sesion, d: z.infer<typeof NominaSchema>) {
    return this.db.tx(s.tenantId, async (q) => {
      const cuenta = await cuentaTesoreria(q, d.cuentaTesoreriaId, ['banco']);
      const ids = [...new Set(d.compraIds)];
      const compras = await q<{ id: string; proveedor_id: string; tipo: string; folio: string | null; estado: string; saldo: string; moneda: string }>(
        `WITH saldos AS (${SALDOS_SQL}) SELECT c.id, c.proveedor_id, c.tipo, c.folio, c.estado, sa.saldo, c.moneda FROM compras c JOIN saldos sa ON sa.id = c.id WHERE c.id = ANY($1::uuid[])`,
        [ids],
      );
      if (compras.length !== ids.length) throw new BadRequestException('Una de las compras no existe');
      for (const c of compras) {
        const nombre = `${c.tipo.replace('_', ' ')} ${c.folio ?? 's/n'}`;
        if (c.tipo === 'nota_credito') throw new BadRequestException(`La ${nombre} es una nota de crédito: no se paga`);
        // Hito C7.1: la nómina bancaria es en pesos; los documentos en moneda extranjera se pagan uno a uno.
        if (c.moneda !== 'CLP') throw new BadRequestException(`La ${nombre} está en moneda extranjera: págala desde cuentas por pagar`);
        if (c.estado !== 'aceptada' || Number(c.saldo) <= 0) throw new BadRequestException(`La ${nombre} no tiene saldo por pagar`);
      }
      const [enOtra] = await q<{ numero: string }>(
        `SELECT n.numero FROM nomina_lineas l JOIN nominas_pago n ON n.id = l.nomina_id WHERE l.compra_id = ANY($1::uuid[]) AND n.estado = 'borrador' LIMIT 1`,
        [ids],
      );
      if (enOtra) throw new ConflictException(`Una de las compras ya está en la nómina N° ${enOtra.numero}, que sigue en borrador`);
      const total = compras.reduce((t, c) => t + Number(c.saldo), 0);
      const numero = await siguiente(q, s.tenantId, 'nomina');
      const [n] = await q<{ id: string }>(
        `INSERT INTO nominas_pago (tenant_id, numero, cuenta_tesoreria_id, total, creada_por) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [s.tenantId, numero, cuenta.id, total, s.usuarioId],
      );
      for (const c of compras) {
        await q(`INSERT INTO nomina_lineas (tenant_id, nomina_id, compra_id, proveedor_id, monto) VALUES ($1,$2,$3,$4,$5)`, [s.tenantId, n.id, c.id, c.proveedor_id, Number(c.saldo)]);
      }
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'nomina_pago', entidadId: n.id, accion: 'crear', cambios: { numero, total, compras: ids.length }, ip: s.ip });
      return this.obtenerEn(q, n.id, s);
    });
  }

  anular(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const [n] = await q<{ estado: string; numero: string }>(`SELECT estado, numero FROM nominas_pago WHERE id = $1 FOR UPDATE`, [id]);
      if (!n) throw new NotFoundException('La nómina no existe');
      if (n.estado !== 'borrador') throw new ConflictException(`La nómina N° ${n.numero} está ${n.estado}: solo se anula en borrador`);
      await q(`UPDATE nominas_pago SET estado = 'anulada' WHERE id = $1`, [id]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'nomina_pago', entidadId: id, accion: 'anular', cambios: {}, ip: s.ip });
      await cancelarDe(q, s, 'nomina_pago', id);
      return this.obtenerEn(q, id, s);
    });
  }

  /** Aprueba la nómina: registra un pago por transferencia por proveedor, con las mismas reglas que un pago a mano. */
  aprobar(s: Sesion, id: string) {
    return this.db.tx(s.tenantId, async (q) => {
      const porAprobar = await this.pedirAprobacion(q, s, id);
      return porAprobar ? { porAprobar } : this.aprobarEn(q, s, id);
    });
  }

  /**
   * La solicitud, si alguna regla la pide. Sin reglas de nóminas que calcen, valen las de pagos a proveedores sobre cada
   * pago que registraría: aprobar la nómina no puede saltárselas.
   */
  private async pedirAprobacion(q: Q, s: Sesion, id: string) {
    const [deNomina, dePago] = [await flujosDe(q, 'nomina_pago'), await flujosDe(q, 'pago_proveedor')];
    const [n] = await q<{ estado: string; numero: string; total: string }>(`SELECT estado, numero, total FROM nominas_pago WHERE id = $1 FOR UPDATE`, [id]);
    if (n?.estado !== 'borrador') return null;
    const enCurso = await enCursoDe(q, 'nomina_pago', id);
    if (enCurso) return leerAprobacion(q, s, enCurso.id);
    if (!deNomina.length && !dePago.length) return null;
    const lineas = await q<{ proveedor_id: string; razon_social: string; monto: string; sucursal_id: string | null }>(
      `SELECT l.proveedor_id, p.razon_social, l.monto, c.sucursal_id FROM nomina_lineas l JOIN compras c ON c.id = l.compra_id JOIN proveedores p ON p.id = l.proveedor_id
        WHERE l.nomina_id = $1 ORDER BY p.razon_social`,
      [id],
    );
    const sucursalesDe = (ls: typeof lineas) => [...new Set(ls.map((l) => l.sucursal_id).filter((x): x is string => !!x))];
    const porProveedor = new Map<string, typeof lineas>();
    for (const l of lineas) porProveedor.set(l.proveedor_id, [...(porProveedor.get(l.proveedor_id) ?? []), l]);
    const pagos = [...porProveedor.values()].map((ls) => ({ nombre: ls[0].razon_social, monto: ls.reduce((t, l) => t + Number(l.monto), 0), sucursalIds: sucursalesDe(ls) }));
    const flujo =
      elegirFlujo(deNomina, { monto: Number(n.total), sucursalIds: sucursalesDe(lineas) }) ??
      [...pagos].sort((a, b) => b.monto - a.monto).map((p) => elegirFlujo(dePago, p)).find(Boolean);
    if (!flujo) return null;
    return solicitar(q, s, { ...flujo, tipo: 'nomina_pago' }, {
      titulo: `Nómina de pago N° ${n.numero}`, monto: Number(n.total), sucursalIds: sucursalesDe(lineas), documento: { tipo: 'nomina_pago', id }, payload: { id },
      detalle: pagos.slice(0, 30).map((p) => ({ etiqueta: p.nombre, valor: pesos(p.monto) })),
    });
  }

  async aprobarEn(q: Q, s: Sesion, id: string) {
      const [n] = await q<{ estado: string; numero: string; cuenta_tesoreria_id: string }>(`SELECT estado, numero, cuenta_tesoreria_id FROM nominas_pago WHERE id = $1 FOR UPDATE`, [id]);
      if (!n) throw new NotFoundException('La nómina no existe');
      if (n.estado !== 'borrador') throw new ConflictException(`La nómina N° ${n.numero} ya está ${n.estado}`);
      const lineas = await q<{ compra_id: string; proveedor_id: string; monto: string }>(`SELECT compra_id, proveedor_id, monto FROM nomina_lineas WHERE nomina_id = $1`, [id]);
      const porProveedor = new Map<string, { compraId: string; monto: number }[]>();
      for (const l of lineas) porProveedor.set(l.proveedor_id, [...(porProveedor.get(l.proveedor_id) ?? []), { compraId: l.compra_id, monto: Number(l.monto) }]);
      const fecha = hoyEnChile();
      // Todas juntas y en orden de id: los pagos se registran de a un proveedor, y otro pago a la vez podría trabarse con estos.
      await q(`SELECT id FROM compras WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`, [lineas.map((l) => l.compra_id)]);
      for (const [proveedorId, aplicaciones] of porProveedor) {
        const pagoId = await this.pagos.crearEn(q, s, {
          proveedorId, fecha, medio: 'transferencia', referencia: `Nómina N° ${n.numero}`, cuentaTesoreriaId: n.cuenta_tesoreria_id, aplicaciones, moneda: 'CLP',
        });
        await q(`UPDATE nomina_lineas SET pago_proveedor_id = $3 WHERE nomina_id = $1 AND proveedor_id = $2`, [id, proveedorId, pagoId]);
      }
      await q(`UPDATE nominas_pago SET estado = 'aprobada', aprobada_por = $2, aprobada_en = now() WHERE id = $1`, [id, s.usuarioId]);
      await this.auditoria.registrar(q, { tenantId: s.tenantId, actorId: s.usuarioId, entidad: 'nomina_pago', entidadId: id, accion: 'aprobar', cambios: { pagos: porProveedor.size }, ip: s.ip });
      return this.obtenerEn(q, id, s);
  }

  /** Archivo de la nómina (una transferencia por proveedor) en el formato pedido. */
  archivo(s: Sesion, id: string, formato = 'generico') {
    const f = FORMATOS_NOMINA[formato];
    if (!f) throw new BadRequestException(`No existe el formato de nómina «${formato}»`);
    return this.db.tx(s.tenantId, async (q) => {
      const [n] = await q<{ numero: string; estado: string }>(`SELECT numero, estado FROM nominas_pago WHERE id = $1`, [id]);
      if (!n) throw new NotFoundException('La nómina no existe');
      if (n.estado === 'anulada') throw new ConflictException('La nómina está anulada');
      const lineas = await q<Record<string, any>>(
        `SELECT l.proveedor_id, l.monto, c.folio, p.rut, p.dv, p.razon_social, p.banco, p.tipo_cuenta, p.numero_cuenta, p.email, p.email_pagos
           FROM nomina_lineas l JOIN compras c ON c.id = l.compra_id JOIN proveedores p ON p.id = l.proveedor_id
          WHERE l.nomina_id = $1 ORDER BY p.razon_social, c.folio`,
        [id],
      );
      const porProveedor = new Map<string, TransferenciaNomina & { folios: string[] }>();
      for (const l of lineas) {
        let t = porProveedor.get(l.proveedor_id);
        if (!t) {
          t = {
            rut: l.rut === null ? '' : normalizarRut({ cuerpo: l.rut, dv: l.dv }), nombre: l.razon_social, banco: l.banco ?? null, tipoCuenta: l.tipo_cuenta ?? null,
            numeroCuenta: l.numero_cuenta ?? null, monto: 0, correo: l.email_pagos ?? l.email ?? null, glosa: '', folios: [],
          };
          porProveedor.set(l.proveedor_id, t);
        }
        t.monto += Number(l.monto);
        if (l.folio !== null) t.folios.push(String(l.folio));
      }
      const transferencias = [...porProveedor.values()].map(({ folios, ...t }) => ({
        ...t,
        glosa: `Pago nómina ${n.numero}${folios.length ? ` docs ${folios.join(' ')}` : ''}`.slice(0, 100),
      }));
      return { nombre: `nomina-${n.numero}.${f.extension}`, tipoContenido: f.tipoContenido, contenido: f.generar(transferencias) };
    });
  }
}
