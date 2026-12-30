import { BadRequestException, NotFoundException } from '@nestjs/common';
import { aPesos } from '@erpia/dominio';
import { z } from 'zod';
import { rutCliente } from '../clientes/clientes';
import type { Q } from '../comun/db.service';
import { diasEntre, hoyEnChile, sumarDias } from '../comun/fechas';
import { saldoAFavorCliente } from './credito';

/** JavaScript acepta el 31 de febrero y lo pasa a marzo: existe si vuelve a escribirse igual. */
const existe = (f: string) => {
  const d = new Date(`${f}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(f);
};
const Fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Usa el formato AAAA-MM-DD').refine(existe, 'Esa fecha no existe');
/** Sin fechas, los últimos 90 días. */
export const RangoSchema = z.object({ desde: Fecha.optional(), hasta: Fecha.optional() });
export type Rango = z.infer<typeof RangoSchema>;
const DIAS = 90;

/** El período pedido, con las fechas que falten. */
export function resolverRango(f: Rango): { desde: string; hasta: string } {
  const hasta = f.hasta ?? hoyEnChile();
  const desde = f.desde ?? sumarDias(hasta, -DIAS);
  if (desde > hasta) throw new BadRequestException('La fecha «desde» va antes que la fecha «hasta»');
  return { desde, hasta };
}

type TipoMovimiento = 'factura' | 'boleta' | 'nota_debito' | 'nota_credito' | 'cobro' | 'cheque_protestado' | 'castigo' | 'cesion' | 'uso_anticipo' | 'otro';

export interface EstadoCuenta {
  cliente: { id: string; rut: string | null; razonSocial: string; direccion: string | null; comuna: string | null; email: string | null; telefono: string | null };
  desde: string;
  hasta: string;
  saldoInicial: number;
  saldoFinal: number;
  vencido: number;
  porVencer: number;
  /** Anticipos sin usar: no se restan del saldo. */
  saldoAFavor: number;
  movimientos: { fecha: string; tipo: TipoMovimiento; numero: number | null; folio: number | null; detalle: string; vence: string | null; cargo: number; abono: number; saldo: number }[];
  /** `diasAtraso` es negativo si todavía no vence. */
  pendientes: { ventaId: string; numero: number; folio: number | null; fecha: string; vence: string; total: number; saldo: number; diasAtraso: number }[];
}

type Movimiento = Omit<EstadoCuenta['movimientos'][number], 'saldo'>;
/** Lo que movió la deuda de una venta o de un cheque protestado. Las partes de un mismo cobro o uso comparten `grupo` y se muestran juntas. */
interface Parte {
  de: string;
  fecha: string;
  tipo: TipoMovimiento;
  numero: number | null;
  folio?: number | null;
  detalle: string;
  vence?: string | null;
  cargo?: number;
  abono?: number;
  grupo?: string;
}

const MEDIOS: Record<string, string> = { transferencia: 'Transferencia', cheque: 'Cheque', efectivo: 'Efectivo', tarjeta: 'Tarjeta', compensacion: 'Compensación' };
const TIPOS_VENTA: Record<string, TipoMovimiento> = { factura: 'factura', factura_exportacion: 'factura', boleta: 'boleta', nota_debito: 'nota_debito' };
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** «Paga las facturas N° 12, 13 y 4 más». */
function queCubre(nombres: string[]): string {
  if (!nombres.length) return '';
  const visibles = nombres.slice(0, 4).join(', ');
  return `paga ${visibles}${nombres.length > 4 ? ` y ${nombres.length - 4} más` : ''}`;
}

/**
 * Todo lo que movió la deuda de un cliente, venta por venta. Los saldos no se guardan con fecha, así que se reconstruyen: cada
 * venta parte con su total y se le resta lo que la rebajó. Si algo no calza con el saldo que la venta tiene hoy, la diferencia
 * queda a la vista como ajuste: el estado de cuenta nunca dice otra cosa que la cobranza.
 */
async function partesDe(q: Q, clienteId: string) {
  const ventas = await q<Record<string, any>>(
    `SELECT v.id, v.numero, v.tipo_documento, v.total + v.propina + v.garantias AS cargo, CASE WHEN v.estado_cobro = 'pendiente' THEN v.saldo ELSE 0 END AS saldo, v.vencimiento::text AS vencimiento,
            v.moneda, v.tipo_cambio, v.total_origen, (v.creada_en AT TIME ZONE 'America/Santiago')::date::text AS fecha, d.folio,
            COALESCE((SELECT sum(p.monto) FROM pagos p WHERE p.venta_id = v.id), 0) AS pagado
       FROM ventas v LEFT JOIN documentos d ON d.venta_id = v.id
      WHERE v.cliente_id = $1 AND v.condicion = 'credito' AND v.estado = 'pagada' ORDER BY v.creada_en, v.numero`,
    [clienteId],
  );
  const cheques = await q<Record<string, any>>(
    `SELECT id, numero, banco, monto, motivo_protesto, fecha_protesto::text AS fecha FROM cheques
      WHERE cliente_id = $1 AND tipo = 'recibido' AND estado = 'protestado' AND fecha_protesto IS NOT NULL ORDER BY fecha_protesto, id`,
    [clienteId],
  );
  const cobros = await q<Record<string, any>>(
    `SELECT c.id, c.numero, c.fecha::text AS fecha, c.medio, a.venta_id, a.cheque_id, a.monto, a.monto_origen FROM cobro_aplicaciones a JOIN cobros c ON c.id = a.cobro_id
      WHERE c.cliente_id = $1 AND c.estado = 'vigente' ORDER BY c.fecha, c.numero, a.linea`,
    [clienteId],
  );
  const usos = await q<Record<string, any>>(
    `SELECT u.id, u.numero, u.fecha::text AS fecha, l.venta_id, sum(l.monto) AS monto FROM usos_anticipo_cliente_lineas l JOIN usos_anticipo_cliente u ON u.id = l.uso_id
      WHERE u.cliente_id = $1 AND u.estado = 'vigente' AND l.venta_id IS NOT NULL GROUP BY u.id, u.numero, u.fecha, l.venta_id ORDER BY u.fecha, u.numero`,
    [clienteId],
  );
  const notas = await q<Record<string, any>>(
    `SELECT dv.id, dv.venta_id, dv.aplicado_saldo AS monto, dv.motivo, (dv.creada_en AT TIME ZONE 'America/Santiago')::date::text AS fecha, d.folio
       FROM devoluciones dv JOIN ventas v ON v.id = dv.venta_id LEFT JOIN documentos d ON d.devolucion_id = dv.id
      WHERE v.cliente_id = $1 AND dv.aplicado_saldo > 0 ORDER BY dv.creada_en`,
    [clienteId],
  );
  const castigos = await q<Record<string, any>>(
    `SELECT k.venta_id, k.monto, k.fecha::text AS fecha FROM castigos k JOIN ventas v ON v.id = k.venta_id WHERE v.cliente_id = $1 ORDER BY k.fecha, k.creado_en`, [clienteId],
  );
  // Con responsabilidad, el cliente sigue debiendo hasta que le paga al factoring.
  const cesiones = await q<Record<string, any>>(
    `SELECT ce.venta_id, ce.monto_cedido AS monto, ce.factoring_nombre, ce.con_responsabilidad, CASE WHEN ce.con_responsabilidad THEN ce.fecha_pago_deudor ELSE ce.fecha END::text AS fecha
       FROM cesiones ce JOIN ventas v ON v.id = ce.venta_id WHERE v.cliente_id = $1 AND (NOT ce.con_responsabilidad OR ce.estado = 'pagada_por_deudor') ORDER BY ce.creada_en`,
    [clienteId],
  );

  const nombre = new Map(ventas.map((v) => [v.id as string, v.folio === null ? `la venta N° ${v.numero}` : `la factura N° ${v.folio}`]));
  for (const ch of cheques) nombre.set(ch.id, `el cheque${ch.numero ? ` N° ${ch.numero}` : ''}`);
  const cubre = (filas: Record<string, any>[], id: string) => queCubre(filas.filter((x) => x.id === id).flatMap((x) => nombre.get(x.venta_id ?? x.cheque_id) ?? []));

  const partes: Parte[] = [];
  for (const v of ventas) {
    const propias: Parte[] = [
      { de: v.id, fecha: v.fecha, tipo: TIPOS_VENTA[v.tipo_documento] ?? 'otro', numero: num(v.numero), folio: num(v.folio), detalle: '', vence: v.vencimiento, cargo: Number(v.cargo) },
    ];
    if (Number(v.pagado) > 0) propias.push({ de: v.id, fecha: v.fecha, tipo: 'cobro', numero: null, detalle: `Pagado al comprar, ${nombre.get(v.id)}`, abono: Number(v.pagado) });
    let origen = Number(v.total_origen ?? 0);
    let enPesos = Number(v.cargo);
    for (const c of cobros.filter((x) => x.venta_id === v.id)) {
      let abono = Number(c.monto);
      if (v.moneda !== 'CLP') {
        // La deuda en otra moneda se lleva al tipo de cambio de su documento: la diferencia con lo cobrado no es del cliente.
        origen = Math.round((origen - Number(c.monto_origen)) * 10_000) / 10_000;
        const queda = origen <= 0 ? 0 : aPesos(origen, Number(v.tipo_cambio));
        abono = enPesos - queda;
        enPesos = queda;
      }
      propias.push({ de: v.id, fecha: c.fecha, tipo: 'cobro', numero: num(c.numero), detalle: [MEDIOS[c.medio] ?? c.medio, cubre(cobros, c.id)].filter(Boolean).join(', '), abono, grupo: c.id });
    }
    for (const u of usos.filter((x) => x.venta_id === v.id)) {
      const texto = cubre(usos, u.id);
      propias.push({ de: v.id, fecha: u.fecha, tipo: 'uso_anticipo', numero: num(u.numero), detalle: texto.charAt(0).toUpperCase() + texto.slice(1), abono: Number(u.monto), grupo: u.id });
    }
    for (const n of notas.filter((x) => x.venta_id === v.id)) propias.push({ de: v.id, fecha: n.fecha, tipo: 'nota_credito', numero: null, folio: num(n.folio), detalle: `Rebaja ${nombre.get(v.id)}: ${n.motivo}`, abono: Number(n.monto) });
    for (const k of castigos.filter((x) => x.venta_id === v.id)) propias.push({ de: v.id, fecha: k.fecha, tipo: 'castigo', numero: null, detalle: `Por ${nombre.get(v.id)}`, abono: Number(k.monto) });
    const cesion = cesiones.filter((x) => x.venta_id === v.id).map((ce): Parte => ({
      de: v.id, fecha: ce.fecha, tipo: 'cesion', numero: null, abono: Number(ce.monto),
      detalle: ce.con_responsabilidad ? `Pagó ${nombre.get(v.id)} a ${ce.factoring_nombre}` : `Cedimos ${nombre.get(v.id)} a ${ce.factoring_nombre}`,
    }));
    propias.push(...cesion);

    let diferencia = propias.reduce((t, p) => t + (p.cargo ?? 0) - (p.abono ?? 0), 0) - Number(v.saldo);
    // Si pagó una parte después de ceder la factura, al factoring le pagó solo el resto.
    const ultima = cesion.at(-1);
    if (diferencia < 0 && ultima && ultima.abono! + diferencia >= 0) {
      ultima.abono! += diferencia;
      diferencia = 0;
    }
    if (diferencia) propias.push({ de: v.id, fecha: v.fecha, tipo: 'otro', numero: null, detalle: `Ajuste de ${nombre.get(v.id)}`, ...(diferencia > 0 ? { abono: diferencia } : { cargo: -diferencia }) });
    partes.push(...propias);
  }
  for (const ch of cheques) {
    partes.push({
      de: ch.id, fecha: ch.fecha, tipo: 'cheque_protestado', numero: null, cargo: Number(ch.monto),
      detalle: [[ch.numero && `Cheque N° ${ch.numero}`, ch.banco].filter(Boolean).join(' de '), ch.motivo_protesto].filter(Boolean).join(': '),
    });
    for (const c of cobros.filter((x) => x.cheque_id === ch.id)) {
      partes.push({ de: ch.id, fecha: c.fecha, tipo: 'cobro', numero: num(c.numero), detalle: [MEDIOS[c.medio] ?? c.medio, cubre(cobros, c.id)].filter(Boolean).join(', '), abono: Number(c.monto), grupo: c.id });
    }
  }
  return { ventas, cheques, partes: partes.filter((p) => p.cargo || p.abono) };
}

/** Lo que tenía a favor en una fecha pasada: lo recibido de más hasta ese día menos lo que ya había usado. */
async function saldoAFavorAl(q: Q, clienteId: string, al: string): Promise<number> {
  const [f] = await q<{ saldo: string }>(
    `SELECT COALESCE(sum(GREATEST(0, cx.anticipo - COALESCE((SELECT sum(l.monto) FROM usos_anticipo_cliente_lineas l JOIN usos_anticipo_cliente u ON u.id = l.uso_id
                                                              WHERE l.cobro_id = cx.id AND u.estado = 'vigente' AND u.fecha <= $2::date), 0))), 0) AS saldo
       FROM cobros cx WHERE cx.cliente_id = $1 AND cx.estado = 'vigente' AND cx.anticipo > 0 AND cx.fecha <= $2::date
        -- Con su cheque protestado y sin regularizar, ese dinero no llegó.
        AND NOT EXISTS (SELECT 1 FROM cheques ch WHERE ch.cobro_id = cx.id AND ch.tipo = 'recibido' AND ch.estado = 'protestado' AND ch.fecha_protesto <= $2::date
                                                   AND ch.monto > COALESCE((SELECT sum(a.monto) FROM cobro_aplicaciones a JOIN cobros co ON co.id = a.cobro_id
                                                                             WHERE a.cheque_id = ch.id AND co.estado = 'vigente' AND co.fecha <= $2::date), 0))`,
    [clienteId, al],
  );
  return Number(f.saldo);
}

/** Lo que se le cobró a un cliente y lo que pagó en un período, con su saldo. Hasta hoy, `saldoFinal` es la deuda que muestra la cobranza. */
export async function estadoCuenta(q: Q, clienteId: string, f: Rango = {}): Promise<EstadoCuenta> {
  const hoy = hoyEnChile();
  const { desde, hasta } = resolverRango(f);
  const [c] = await q<Record<string, any>>(`SELECT * FROM clientes WHERE id = $1`, [clienteId]);
  if (!c) throw new NotFoundException('El cliente no existe');
  const { ventas, cheques, partes } = await partesDe(q, clienteId);
  // Hasta hoy entra todo lo registrado, aunque lleve una fecha posterior: ya está descontado de la deuda.
  const vigentes = hasta >= hoy ? partes : partes.filter((p) => p.fecha <= hasta);

  const saldos = new Map<string, number>();
  for (const p of vigentes) saldos.set(p.de, (saldos.get(p.de) ?? 0) + (p.cargo ?? 0) - (p.abono ?? 0));
  const movimientos: Movimiento[] = [];
  const porGrupo = new Map<string, Movimiento>();
  let saldoInicial = 0;
  for (const p of vigentes) {
    if (p.fecha < desde) {
      saldoInicial += (p.cargo ?? 0) - (p.abono ?? 0);
      continue;
    }
    const previo = p.grupo && porGrupo.get(p.grupo);
    if (previo) {
      previo.abono += p.abono ?? 0;
      continue;
    }
    const m: Movimiento = { fecha: p.fecha, tipo: p.tipo, numero: p.numero, folio: p.folio ?? null, detalle: p.detalle, vence: p.vence ?? null, cargo: p.cargo ?? 0, abono: p.abono ?? 0 };
    if (p.grupo) porGrupo.set(p.grupo, m);
    movimientos.push(m);
  }
  // En un mismo día, primero lo que se cobró y después lo que pagó.
  movimientos.sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : Number(b.cargo > 0) - Number(a.cargo > 0) || (a.numero ?? 0) - (b.numero ?? 0)));
  let saldo = saldoInicial;
  const conSaldo = movimientos.map((m) => ({ ...m, saldo: (saldo += m.cargo - m.abono) }));

  const pendientes = ventas
    .map((v) => ({
      ventaId: v.id as string, numero: Number(v.numero), folio: num(v.folio), fecha: v.fecha as string, vence: v.vencimiento as string, total: Number(v.cargo), saldo: saldos.get(v.id) ?? 0,
      diasAtraso: diasEntre(v.vencimiento, hasta),
    }))
    .filter((p) => p.saldo > 0)
    .sort((a, b) => (a.vence < b.vence ? -1 : a.vence > b.vence ? 1 : a.numero - b.numero));
  const vencido = pendientes.filter((p) => p.diasAtraso > 0).reduce((t, p) => t + p.saldo, 0) + cheques.reduce((t, ch) => t + (saldos.get(ch.id) ?? 0), 0);
  return {
    cliente: { id: c.id, rut: rutCliente(c.rut, c.dv), razonSocial: c.razon_social, direccion: c.direccion, comuna: c.comuna, email: c.correo_cobranza ?? c.email, telefono: c.telefono },
    desde, hasta, saldoInicial, saldoFinal: saldo, vencido, porVencer: saldo - vencido,
    saldoAFavor: hasta >= hoy ? await saldoAFavorCliente(q, clienteId) : await saldoAFavorAl(q, clienteId, hasta),
    movimientos: conSaldo, pendientes,
  };
}
