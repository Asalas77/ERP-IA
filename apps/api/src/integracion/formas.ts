import { BadRequestException } from '@nestjs/common';
import { type Moneda, normalizarRut } from '@erpia/dominio';
import { z } from 'zod';
import type { ENTIDADES } from '../campos-propios/entidades';
import { deudaDe, DISPONIBLE_COBRO_SQL, saldosAFavor } from '../cobranza/credito';
import { contactosDe, direccionesDe } from '../contactos/contactos.service';
import { Q } from '../comun/db.service';
import { diasEntre, fechaIso, hoyEnChile } from '../comun/fechas';
import { DISPONIBLE_PAGO_SQL } from '../compras/anticipos';
import { SALDOS_SQL } from '../compras/compras.service';
import { cargarAsientos } from '../contabilidad/consultas';
import { comprometidoDe } from '../pedidos/comprometido';
import type {
  AsientoSchema, CategoriaSchema, ClienteSchema, CobroSchema, CompraSchema, CuentaSchema, DespachoSchema, DocumentoSchema, ListaPreciosSchema, PagoProveedorSchema,
  PedidoSchema, PorCobrarSchema, PorPagarSchema, ProductoSchema, ProveedorSchema, SolicitudCompraSchema, ContratoSchema, StockCambiadoSchema, TurnoSchema, VentaSchema,
} from './esquemas';

/**
 * Forma de los datos que ve otro sistema: la misma en las rutas GET de integración y en el campo `datos` de los eventos
 * salientes. Cambiarla rompe a los otros sistemas: se agrega, no se renombra. Cada forma se arma para varios registros a la
 * vez, con las mismas consultas para uno que para una página completa.
 */

export const PREFIJO_INTEGRACION = '/api/integracion/v1';

type Fila = Record<string, any>;
export type ClienteIntegracion = z.infer<typeof ClienteSchema>;
export type ProductoIntegracion = z.infer<typeof ProductoSchema>;

/** Marca de tiempo con microsegundos, para que el cursor no salte ni repita filas con el mismo milisegundo. */
const MARCA = (col: string) => `to_char(${col} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;
const DIA_CHILE = (col: string) => `(${col} AT TIME ZONE 'America/Santiago')::date::text`;

const iso = (f: Date | string): string => new Date(f).toISOString();
const isoONulo = (f: Date | string | null | undefined): string | null => (f ? iso(f) : null);
const numero = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const persona = (f: Fila, prefijo = '') => ({
  id: f[`${prefijo}id`] as string,
  rut: f[`${prefijo}rut`] === null || f[`${prefijo}rut`] === undefined ? null : normalizarRut({ cuerpo: Number(f[`${prefijo}rut`]), dv: f[`${prefijo}dv`] }),
  razonSocial: f[`${prefijo}razon_social`] as string,
});
const PERSONA = (alias: string, prefijo: string) => `${alias}.id AS ${prefijo}id, ${alias}.rut AS ${prefijo}rut, ${alias}.dv AS ${prefijo}dv, ${alias}.razon_social AS ${prefijo}razon_social`;
const DOCUMENTO = (alias: string) => `${alias}.id AS doc_id, ${alias}.tipo_dte AS doc_tipo, ${alias}.folio AS doc_folio, ${alias}.estado AS doc_estado`;
const documentoBreve = (f: Fila) => (f.doc_id ? { id: f.doc_id as string, tipoDte: Number(f.doc_tipo), folio: numero(f.doc_folio), estado: f.doc_estado as string } : null);

const agrupar = (filas: Fila[], por: string) => {
  const grupos = new Map<string, Fila[]>();
  for (const f of filas) {
    const g = grupos.get(f[por]);
    if (g) g.push(f);
    else grupos.set(f[por], [f]);
  }
  return grupos;
};
/** Las filas en el orden de los ids. */
const enOrdenDe = (ids: string[], filas: Fila[]) => {
  const porId = new Map(filas.map((f) => [f.id as string, f]));
  return ids.flatMap((id) => porId.get(id) ?? []);
};

/** Los campos propios activos de una ficha, por nombre y con su tipo; los vacíos van en null. */
const CAMPOS_PROPIOS = (entidad: keyof typeof ENTIDADES, id: string) => `
  COALESCE((SELECT jsonb_object_agg(cp.nombre, CASE WHEN cv.valor IS NULL THEN 'null'::jsonb WHEN cp.tipo = 'numero' THEN to_jsonb(cv.valor::numeric)
                                                    WHEN cp.tipo = 'si_no' THEN to_jsonb(cv.valor::boolean) ELSE to_jsonb(cv.valor) END)
              FROM campos_propios cp LEFT JOIN campos_valores cv ON cv.campo_id = cp.id AND cv.registro_id = ${id}
             WHERE cp.entidad = '${entidad}' AND cp.activo), '{}')`;

/** Una forma: de qué tabla sale, qué columna dice cuándo cambió y cómo se arma, en el orden de los ids. */
export interface Forma<T> {
  tabla: string;
  /** `actualizado_en`, si no se indica. */
  marca?: string;
  cargar(q: Q, ids: string[]): Promise<T[]>;
}

/* ------------------------------------------------------------------ clientes y productos */

export const CLIENTES: Forma<ClienteIntegracion> = {
  tabla: 'clientes',
  async cargar(q, ids) {
    const filas = await q<Fila>(
      `SELECT c.*, ${CAMPOS_PROPIOS('cliente', 'c.id')} AS campos,
              COALESCE((SELECT json_agg(json_build_object('sistema', x.sistema, 'externoId', x.externo_id) ORDER BY x.sistema)
                          FROM ids_externos x WHERE x.recurso = 'cliente' AND x.recurso_id = c.id::text), '[]'::json) AS externos
         FROM clientes c WHERE c.id = ANY($1::uuid[])`,
      [ids],
    );
    const extras = new Map<string, { contactos: Awaited<ReturnType<typeof contactosDe>>; direcciones: Awaited<ReturnType<typeof direccionesDe>> }>();
    for (const c of filas) extras.set(c.id, { contactos: await contactosDe(q, 'cliente', c.id), direcciones: await direccionesDe(q, c.id) });
    return enOrdenDe(ids, filas).map((c) => ({
      ...extras.get(c.id)!,
      id: c.id,
      rut: c.rut === null ? null : normalizarRut({ cuerpo: c.rut, dv: c.dv }),
      razonSocial: c.razon_social,
      giro: c.giro,
      direccion: c.direccion,
      comuna: c.comuna,
      ciudad: c.ciudad,
      email: c.email,
      telefono: c.telefono,
      diasCredito: Number(c.dias_credito),
      limiteCredito: Number(c.limite_credito),
      bloqueado: c.bloqueado,
      camposPropios: c.campos,
      actualizadoEn: iso(c.actualizado_en),
      externos: c.externos ?? [],
    }));
  },
};

/** La ruta cambia con la foto: quien la guardó sabe cuándo pedirla de nuevo. */
const rutaFoto = (productoId: string, fotoId: string) => `${PREFIJO_INTEGRACION}/productos/${productoId}/foto?v=${fotoId.slice(0, 8)}`;

export const PRODUCTOS: Forma<ProductoIntegracion> = {
  tabla: 'productos',
  async cargar(q, ids) {
    const filas = await q<Fila>(
      `SELECT p.id, p.sku, p.nombre, p.tipo, p.unidad, p.precio, p.exento, p.activo, p.foto_id, p.actualizado_en, p.categoria_id, c.nombre AS categoria,
              ${CAMPOS_PROPIOS('producto', 'p.id')} AS campos,
              COALESCE((SELECT array_agg(cb.codigo ORDER BY cb.codigo) FROM codigos_barra cb WHERE cb.producto_id = p.id), '{}') AS codigos
         FROM productos p LEFT JOIN categorias c ON c.id = p.categoria_id WHERE p.id = ANY($1::uuid[])`,
      [ids],
    );
    return enOrdenDe(ids, filas).map((p) => ({
      id: p.id,
      sku: p.sku,
      nombre: p.nombre,
      tipo: p.tipo,
      unidad: p.unidad,
      categoria: p.categoria_id ? { id: p.categoria_id, nombre: p.categoria } : null,
      codigosBarra: p.codigos ?? [],
      precio: Number(p.precio),
      exento: p.exento,
      activo: p.activo,
      foto: p.foto_id ? rutaFoto(p.id, p.foto_id) : null,
      camposPropios: p.campos,
      actualizadoEn: iso(p.actualizado_en),
    }));
  },
};

/* ------------------------------------------------------------------ ventas y documentos */

export const VENTAS: Forma<z.infer<typeof VentaSchema>> = {
  tabla: 'ventas',
  async cargar(q, ids) {
    const filas = await q<Fila>(
      `SELECT v.*, ${DIA_CHILE('v.creada_en')} AS fecha, v.vencimiento::text AS vence, cj.nombre AS caja, u.nombre AS vendedor, ${PERSONA('c', 'cliente_')}, ${DOCUMENTO('d')},
              COALESCE((SELECT sum(dv.total) FROM devoluciones dv WHERE dv.venta_id = v.id), 0) AS devuelto
         FROM ventas v JOIN usuarios u ON u.id = v.vendedor_id LEFT JOIN cajas cj ON cj.id = v.caja_id LEFT JOIN clientes c ON c.id = v.cliente_id
         LEFT JOIN documentos d ON d.venta_id = v.id WHERE v.id = ANY($1::uuid[])`,
      [ids],
    );
    const lineas = agrupar(
      await q<Fila>(
        `SELECT l.*, p.sku, COALESCE((SELECT sum(dl.cantidad) FROM devolucion_lineas dl JOIN devoluciones dv ON dv.id = dl.devolucion_id
                                       WHERE dv.venta_id = l.venta_id AND dl.linea = l.linea), 0) AS devuelta
           FROM venta_lineas l JOIN productos p ON p.id = l.producto_id WHERE l.venta_id = ANY($1::uuid[]) ORDER BY l.linea`,
        [ids],
      ),
      'venta_id',
    );
    const pagos = agrupar(await q<Fila>(`SELECT venta_id, medio, monto FROM pagos WHERE venta_id = ANY($1::uuid[]) ORDER BY id`, [ids]), 'venta_id');
    const devoluciones = agrupar(
      await q<Fila>(
        `SELECT dv.id, dv.venta_id, dv.total, dv.motivo, ${DIA_CHILE('dv.creada_en')} AS fecha, d.id AS documento_id
           FROM devoluciones dv LEFT JOIN documentos d ON d.devolucion_id = dv.id WHERE dv.venta_id = ANY($1::uuid[]) ORDER BY dv.creada_en, dv.id`,
        [ids],
      ),
      'venta_id',
    );
    return enOrdenDe(ids, filas).map((v) => {
      const suyas = (lineas.get(v.id) ?? []).map((l) => ({
        linea: Number(l.linea), productoId: l.producto_id, sku: l.sku, descripcion: l.descripcion, cantidad: Number(l.cantidad), precioUnitario: Number(l.precio_unitario),
        descuentoPorcentaje: Number(l.descuento_porcentaje), descuento: Number(l.descuento), total: Number(l.total), exento: l.exento, devuelta: Number(l.devuelta),
        series: l.series ?? [], pedidoId: l.pedido_id ?? null, despachoId: l.despacho_id ?? null,
      }));
      return {
        id: v.id, numero: Number(v.numero), canal: v.caja_id ? 'pos' as const : 'empresa' as const, tipoDocumento: v.tipo_documento,
        estado: v.estado === 'anulada' || todoDevuelto(suyas) ? 'anulada' as const : 'vigente' as const,
        fecha: v.fecha, sucursalId: v.sucursal_id, caja: v.caja_id ? { id: v.caja_id, nombre: v.caja } : null, turnoId: v.turno_id, vendedor: v.vendedor,
        cliente: v.cliente_id ? persona(v, 'cliente_') : null, pedidoId: v.pedido_id, condicion: v.condicion, vencimiento: v.vence,
        moneda: v.moneda, tipoCambio: numero(v.tipo_cambio), totalOrigen: numero(v.total_origen),
        totales: { descuento: Number(v.descuento), neto: Number(v.neto), exento: Number(v.exento), iva: Number(v.iva), impuestoAdicional: Number(v.impuesto_adicional), total: Number(v.total) },
        redondeo: Number(v.redondeo), propina: Number(v.propina), garantias: Number(v.garantias), saldo: Number(v.saldo), estadoCobro: v.estado_cobro, devuelto: Number(v.devuelto),
        documento: documentoBreve(v), lineas: suyas,
        pagos: (pagos.get(v.id) ?? []).map((p) => ({ medio: p.medio, monto: Number(p.monto) })),
        devoluciones: (devoluciones.get(v.id) ?? []).map((d) => ({ id: d.id, fecha: d.fecha, total: Number(d.total), motivo: d.motivo, documentoId: d.documento_id ?? null })),
        creadaEn: iso(v.creada_en), actualizadoEn: iso(v.actualizado_en),
      };
    });
  },
};
export const todoDevuelto = (lineas: { cantidad: number; devuelta: number }[]) => lineas.length > 0 && lineas.every((l) => l.devuelta >= l.cantidad - 1e-9);

const NOMBRES_DTE: Record<number, string> = {
  33: 'Factura electrónica', 34: 'Factura exenta electrónica', 39: 'Boleta electrónica', 41: 'Boleta exenta electrónica', 52: 'Guía de despacho electrónica',
  56: 'Nota de débito electrónica', 61: 'Nota de crédito electrónica', 110: 'Factura de exportación electrónica', 111: 'Nota de débito de exportación electrónica', 112: 'Nota de crédito de exportación electrónica',
};

export const DOCUMENTOS: Forma<z.infer<typeof DocumentoSchema>> = {
  tabla: 'documentos',
  async cargar(q, ids) {
    const filas = await q<Fila>(
      `SELECT d.*, ${DOCUMENTO('d')}, d.fecha_emision::text AS emision, COALESCE(v.sucursal_id, vd.sucursal_id, de.sucursal_id) AS sucursal_id, ${PERSONA('c', 'cliente_')}
         FROM documentos d LEFT JOIN ventas v ON v.id = d.venta_id LEFT JOIN devoluciones dv ON dv.id = d.devolucion_id LEFT JOIN ventas vd ON vd.id = dv.venta_id
         LEFT JOIN despachos de ON de.id = d.despacho_id LEFT JOIN clientes c ON c.id = COALESCE(v.cliente_id, dv.cliente_id, de.cliente_id)
        WHERE d.id = ANY($1::uuid[])`,
      [ids],
    );
    return enOrdenDe(ids, filas).map((d) => ({
      ...documentoBreve(d)!, tipo: NOMBRES_DTE[Number(d.tipo_dte)] ?? `Documento ${d.tipo_dte}`, fechaEmision: d.emision, montoTotal: Number(d.monto_total),
      estadoSii: d.estado_sii, glosaSii: d.glosa_sii, sucursalId: d.sucursal_id, cliente: d.cliente_id ? persona(d, 'cliente_') : null, ventaId: d.venta_id,
      devolucionId: d.devolucion_id, despachoId: d.despacho_id, referenciaId: d.documento_referencia_id, pdf: d.folio === null ? null : `${PREFIJO_INTEGRACION}/documentos/${d.id}/pdf`,
      creadoEn: iso(d.creado_en), actualizadoEn: iso(d.actualizado_en),
    }));
  },
};

/* ------------------------------------------------------------------ pedidos y despachos */

const avance = <T extends string>(lineas: { cantidad: number }[], hecho: (l: any) => number, completo: T): 'pendiente' | 'parcial' | T =>
  lineas.length && lineas.every((l) => hecho(l) >= l.cantidad) ? completo : lineas.some((l) => hecho(l) > 0) ? 'parcial' : 'pendiente';

export const PEDIDOS: Forma<z.infer<typeof PedidoSchema>> = {
  tabla: 'pedidos',
  async cargar(q, ids) {
    const filas = await q<Fila>(
      `SELECT p.*, p.fecha_entrega::text AS entrega, u.nombre AS vendedor, ${PERSONA('c', 'cliente_')}, ${CAMPOS_PROPIOS('pedido', 'p.id')} AS campos
         FROM pedidos p JOIN clientes c ON c.id = p.cliente_id JOIN usuarios u ON u.id = p.vendedor_id WHERE p.id = ANY($1::uuid[])`,
      [ids],
    );
    const lineas = agrupar(
      await q<Fila>(`SELECT l.*, pr.sku, pr.unidad FROM pedido_lineas l JOIN productos pr ON pr.id = l.producto_id WHERE l.pedido_id = ANY($1::uuid[]) ORDER BY l.linea`, [ids]),
      'pedido_id',
    );
    return enOrdenDe(ids, filas).map((p) => {
      const suyas = (lineas.get(p.id) ?? []).map((l) => ({
        linea: Number(l.linea), productoId: l.producto_id, sku: l.sku, descripcion: l.descripcion, unidad: l.unidad, cantidad: Number(l.cantidad), despachada: Number(l.despachada),
        facturada: Number(l.facturada), precioUnitario: Number(l.precio_unitario), descuentoPorcentaje: Number(l.descuento_porcentaje), descuento: Number(l.descuento), total: Number(l.total), exento: l.exento,
      }));
      return {
        id: p.id, numero: Number(p.numero), estado: p.estado, estadoEntrega: avance(suyas, (l) => l.despachada, 'entregado'), estadoFacturacion: avance(suyas, (l) => l.facturada, 'facturado'),
        sucursalId: p.sucursal_id, cliente: persona(p, 'cliente_'), vendedor: p.vendedor, condicion: p.condicion, fechaEntrega: p.entrega, ordenCliente: p.orden_cliente,
        entrega: { direccion: p.entrega_direccion, comuna: p.entrega_comuna, ciudad: p.entrega_ciudad }, nota: p.nota,
        totales: { descuento: Number(p.descuento), neto: Number(p.neto), exento: Number(p.exento), iva: Number(p.iva), impuestoAdicional: Number(p.impuesto_adicional), total: Number(p.total) },
        lineas: suyas, camposPropios: p.campos, creadoEn: iso(p.creado_en), confirmadoEn: isoONulo(p.confirmado_en), cerradoEn: isoONulo(p.cerrado_en), anuladoEn: isoONulo(p.anulado_en),
        motivo: p.motivo_anulacion ?? p.motivo_cierre ?? null, actualizadoEn: iso(p.actualizado_en),
      };
    });
  },
};

export const DESPACHOS: Forma<z.infer<typeof DespachoSchema>> = {
  tabla: 'despachos',
  async cargar(q, ids) {
    const filas = await q<Fila>(
      `SELECT d.*, d.fecha::text AS dia, ${PERSONA('c', 'cliente_')}, ${DOCUMENTO('doc')}
         FROM despachos d LEFT JOIN clientes c ON c.id = d.cliente_id LEFT JOIN documentos doc ON doc.despacho_id = d.id WHERE d.id = ANY($1::uuid[])`,
      [ids],
    );
    const lineas = agrupar(
      await q<Fila>(`SELECT l.*, pr.sku, pr.unidad FROM despacho_lineas l JOIN productos pr ON pr.id = l.producto_id WHERE l.despacho_id = ANY($1::uuid[]) ORDER BY l.linea`, [ids]),
      'despacho_id',
    );
    return enOrdenDe(ids, filas).map((d) => ({
      id: d.id, numero: Number(d.numero), tipo: d.tipo, estado: d.estado, fecha: d.dia, sucursalId: d.sucursal_id, cliente: d.cliente_id ? persona(d, 'cliente_') : null,
      pedidoId: d.pedido_id, trasladoId: d.traslado_id, ventaId: d.venta_id, destino: { direccion: d.destino_direccion, comuna: d.destino_comuna, ciudad: d.destino_ciudad }, nota: d.nota,
      documento: documentoBreve(d), totales: { neto: Number(d.neto), exento: Number(d.exento), iva: Number(d.iva), impuestoAdicional: Number(d.impuesto_adicional), total: Number(d.total) },
      lineas: (lineas.get(d.id) ?? []).map((l) => ({
        linea: Number(l.linea), productoId: l.producto_id, sku: l.sku, descripcion: l.descripcion, unidad: l.unidad, cantidad: Number(l.cantidad), precioUnitario: Number(l.precio_unitario),
        descuentoPorcentaje: Number(l.descuento_porcentaje), total: Number(l.total), exento: l.exento, pedidoLinea: numero(l.pedido_linea), series: l.series ?? [],
      })),
      creadoEn: iso(d.creado_en), anuladoEn: isoONulo(d.anulado_en), motivoAnulacion: d.motivo_anulacion, actualizadoEn: iso(d.actualizado_en),
    }));
  },
};

/* ------------------------------------------------------------------ cobranza */

export const COBROS: Forma<z.infer<typeof CobroSchema>> = {
  tabla: 'cobros',
  async cargar(q, ids) {
    const filas = await q<Fila>(
      `SELECT cx.*, cx.fecha::text AS dia, ${DISPONIBLE_COBRO_SQL} AS disponible, ${PERSONA('c', 'cliente_')} FROM cobros cx JOIN clientes c ON c.id = cx.cliente_id WHERE cx.id = ANY($1::uuid[])`,
      [ids],
    );
    const aplicaciones = agrupar(await q<Fila>(`SELECT cobro_id, venta_id, cheque_id, monto, monto_origen FROM cobro_aplicaciones WHERE cobro_id = ANY($1::uuid[]) ORDER BY linea`, [ids]), 'cobro_id');
    return enOrdenDe(ids, filas).map((c) => ({
      id: c.id, numero: Number(c.numero), estado: c.estado, fecha: c.dia, cliente: persona(c, 'cliente_'), medio: c.medio, monto: Number(c.monto), moneda: c.moneda ?? 'CLP',
      montoOrigen: numero(c.monto_origen), tipoCambio: numero(c.tipo_cambio), referencia: c.referencia, nota: c.nota, pedidoId: c.pedido_id, saldoAFavor: Number(c.anticipo),
      saldoAFavorDisponible: Number(c.disponible),
      aplicaciones: (aplicaciones.get(c.id) ?? []).map((a) => ({ ventaId: a.venta_id, chequeId: a.cheque_id, monto: Number(a.monto), montoOrigen: numero(a.monto_origen) })),
      creadoEn: iso(c.creado_en), anuladoEn: isoONulo(c.anulado_en), actualizadoEn: iso(c.actualizado_en),
    }));
  },
};

/** Lo que se debe de cada venta a crédito. */
export const POR_COBRAR: Forma<z.infer<typeof PorCobrarSchema>> = {
  tabla: 'ventas',
  async cargar(q, ids) {
    const hoy = hoyEnChile();
    const filas = await q<Fila>(
      `SELECT v.*, ${DIA_CHILE('v.creada_en')} AS fecha, v.vencimiento::text AS vence, ${PERSONA('c', 'cliente_')}, ${DOCUMENTO('d')}
         FROM ventas v JOIN clientes c ON c.id = v.cliente_id LEFT JOIN documentos d ON d.venta_id = v.id WHERE v.id = ANY($1::uuid[])`,
      [ids],
    );
    return enOrdenDe(ids, filas).map((v) => ({
      ventaId: v.id, numero: Number(v.numero), tipoDocumento: v.tipo_documento, documento: documentoBreve(v), cliente: persona(v, 'cliente_'), sucursalId: v.sucursal_id, fecha: v.fecha,
      vencimiento: v.vence, diasAtraso: v.vence ? Math.max(0, diasEntre(v.vence, hoy)) : 0, moneda: v.moneda, total: Number(v.total), saldo: Number(v.saldo), saldoOrigen: numero(v.saldo_origen),
      actualizadoEn: iso(v.actualizado_en),
    }));
  },
};

/** Lo que debe un cliente en total y lo que se le puede vender a crédito; null si no existe. */
export async function deudaDeCliente(q: Q, id: string) {
  const [c] = await q<Fila>(`SELECT id, rut, dv, razon_social, limite_credito, bloqueado FROM clientes WHERE id = $1`, [id]);
  if (!c) return null;
  const deuda = (await deudaDe(q, [id])).get(id) ?? 0;
  const saldoAFavor = (await saldosAFavor(q, [id])).get(id) ?? 0;
  const limiteCredito = Number(c.limite_credito);
  return { ...persona(c), deuda, saldoAFavor, limiteCredito, disponible: c.bloqueado ? 0 : Math.max(0, limiteCredito - deuda + saldoAFavor), bloqueado: c.bloqueado as boolean };
}

/* ------------------------------------------------------------------ compras */

export const PROVEEDORES: Forma<z.infer<typeof ProveedorSchema>> = {
  tabla: 'proveedores',
  async cargar(q, ids) {
    const filas = await q<Fila>(`SELECT p.*, ${CAMPOS_PROPIOS('proveedor', 'p.id')} AS campos FROM proveedores p WHERE p.id = ANY($1::uuid[])`, [ids]);
    const contactos = new Map<string, Awaited<ReturnType<typeof contactosDe>>>();
    for (const p of filas) contactos.set(p.id, await contactosDe(q, 'proveedor', p.id));
    return enOrdenDe(ids, filas).map((p) => ({
      ...persona(p), contactos: contactos.get(p.id)!, extranjero: p.extranjero, pais: p.pais, identificadorFiscal: p.identificador_fiscal, moneda: p.moneda, giro: p.giro, direccion: p.direccion, comuna: p.comuna,
      email: p.email, telefono: p.telefono, contacto: p.contacto, diasCredito: Number(p.dias_credito), activo: p.activo, camposPropios: p.campos, actualizadoEn: iso(p.actualizado_en),
    }));
  },
};

export const COMPRAS: Forma<z.infer<typeof CompraSchema>> = {
  tabla: 'compras',
  async cargar(q, ids) {
    const filas = await q<Fila>(
      `WITH saldos AS (${SALDOS_SQL} WHERE c.id = ANY($1::uuid[]))
       SELECT c.*, sa.saldo, ${PERSONA('p', 'proveedor_')} FROM compras c JOIN saldos sa ON sa.id = c.id JOIN proveedores p ON p.id = c.proveedor_id`,
      [ids],
    );
    const lineas = agrupar(
      await q<Fila>(
        `SELECT l.*, p.sku, g.nombre AS categoria FROM compra_lineas l LEFT JOIN productos p ON p.id = l.producto_id LEFT JOIN categorias_gasto g ON g.id = l.categoria_gasto_id
          WHERE l.compra_id = ANY($1::uuid[]) ORDER BY l.linea`,
        [ids],
      ),
      'compra_id',
    );
    return enOrdenDe(ids, filas).map((c) => ({
      id: c.id, tipo: c.tipo, tipoDte: numero(c.tipo_dte), folio: numero(c.folio), estado: c.estado, estadoSii: c.estado_sii, proveedor: persona(c, 'proveedor_'), sucursalId: c.sucursal_id,
      fechaEmision: fechaIso(c.fecha_emision)!, fechaVencimiento: fechaIso(c.fecha_vencimiento)!, moneda: (c.moneda ?? 'CLP') as Moneda, tipoCambio: numero(c.tipo_cambio), totalOrigen: numero(c.total_origen),
      totales: { neto: Number(c.neto), exento: Number(c.exento), iva: Number(c.iva), otrosImpuestos: Number(c.otros_impuestos), retencion: Number(c.retencion), total: Number(c.total) },
      saldo: Number(c.saldo), ordenCompraId: c.orden_compra_id, referenciaId: c.referencia_id, nota: c.nota,
      lineas: (lineas.get(c.id) ?? []).map((l) => ({
        linea: Number(l.linea), descripcion: l.descripcion, productoId: l.producto_id, sku: l.sku ?? null, categoriaGasto: l.categoria ?? null, cantidad: Number(l.cantidad), factor: Number(l.factor),
        costoUnitario: Number(l.costo_unitario), total: Number(l.total), exento: l.exento,
      })),
      creadaEn: iso(c.creada_en), actualizadoEn: iso(c.actualizado_en),
    }));
  },
};

/** Lo que se debe de cada documento de un proveedor. */
export const POR_PAGAR: Forma<z.infer<typeof PorPagarSchema>> = {
  tabla: 'compras',
  async cargar(q, ids) {
    const hoy = hoyEnChile();
    const filas = await q<Fila>(
      `WITH saldos AS (${SALDOS_SQL} WHERE c.id = ANY($1::uuid[]))
       SELECT c.*, sa.saldo, sa.saldo_origen AS debe_origen, ${PERSONA('p', 'proveedor_')} FROM compras c JOIN saldos sa ON sa.id = c.id JOIN proveedores p ON p.id = c.proveedor_id`,
      [ids],
    );
    return enOrdenDe(ids, filas).map((c) => ({
      compraId: c.id, tipo: c.tipo, folio: numero(c.folio), proveedor: persona(c, 'proveedor_'), sucursalId: c.sucursal_id, fechaEmision: fechaIso(c.fecha_emision)!,
      fechaVencimiento: fechaIso(c.fecha_vencimiento)!, diasAtraso: Math.max(0, diasEntre(fechaIso(c.fecha_vencimiento)!, hoy)), moneda: (c.moneda ?? 'CLP') as string, total: Number(c.total),
      saldo: Number(c.saldo), saldoOrigen: numero(c.debe_origen), actualizadoEn: iso(c.actualizado_en),
    }));
  },
};
/** Condición sobre `x`: el documento todavía se debe (o, si es una nota sin factura, todavía está a favor). */
export const SE_DEBE_SQL = () => `EXISTS (SELECT 1 FROM (${SALDOS_SQL} WHERE c.id = x.id) sa WHERE sa.saldo <> 0)`;

/** Solo los de venta: los de compra llevan costos. */
export const CONTRATOS: Forma<z.infer<typeof ContratoSchema>> = {
  tabla: 'contratos',
  async cargar(q, ids) {
    const filas = await q<Fila>(
      `SELECT c.*, c.desde::text AS desde_texto, c.hasta::text AS hasta_texto, ${PERSONA('cl', 'cliente_')} FROM contratos c JOIN clientes cl ON cl.id = c.cliente_id WHERE c.id = ANY($1::uuid[])`,
      [ids],
    );
    const lineas = agrupar(
      await q<Fila>(`SELECT l.*, p.sku FROM contrato_lineas l JOIN productos p ON p.id = l.producto_id WHERE l.contrato_id = ANY($1::uuid[]) ORDER BY l.linea`, [ids]),
      'contrato_id',
    );
    return enOrdenDe(ids, filas).map((c) => ({
      id: c.id, numero: Number(c.numero), tipo: 'venta' as const, nombre: c.nombre, estado: c.estado, desde: c.desde_texto, hasta: c.hasta_texto, cliente: persona(c, 'cliente_'), sucursalIds: c.sucursal_ids,
      lineas: (lineas.get(c.id) ?? []).map((l) => ({ productoId: l.producto_id, sku: l.sku, cantidad: numero(l.cantidad), precio: Number(l.precio), reservado: Number(l.reservado), consumido: Number(l.consumido) })),
      actualizadoEn: iso(c.actualizado_en),
    }));
  },
};

export const SOLICITUDES_COMPRA: Forma<z.infer<typeof SolicitudCompraSchema>> = {
  tabla: 'solicitudes_compra',
  marca: 'creada_en',
  async cargar(q, ids) {
    const filas = await q<Fila>(
      `SELECT x.*, x.para::text AS dia, u.nombre AS solicitante FROM solicitudes_compra x JOIN usuarios u ON u.id = x.solicitante_id WHERE x.id = ANY($1::uuid[])`,
      [ids],
    );
    const lineas = agrupar(
      await q<Fila>(`SELECT l.*, p.sku FROM solicitud_compra_lineas l LEFT JOIN productos p ON p.id = l.producto_id WHERE l.solicitud_id = ANY($1::uuid[]) ORDER BY l.linea`, [ids]),
      'solicitud_id',
    );
    return enOrdenDe(ids, filas).map((x) => ({
      id: x.id, numero: Number(x.numero), estado: x.estado, sucursalId: x.sucursal_id, solicitante: x.solicitante, para: x.dia, motivo: x.motivo,
      lineas: (lineas.get(x.id) ?? []).map((l) => ({ linea: Number(l.linea), productoId: l.producto_id, sku: l.sku ?? null, descripcion: l.descripcion, cantidad: Number(l.cantidad) })),
      creadaEn: iso(x.creada_en),
    }));
  },
};

export const PAGOS_PROVEEDORES: Forma<z.infer<typeof PagoProveedorSchema>> = {
  tabla: 'pagos_proveedores',
  async cargar(q, ids) {
    const filas = await q<Fila>(
      `SELECT px.*, px.fecha::text AS dia, ${DISPONIBLE_PAGO_SQL} AS disponible, ${PERSONA('p', 'proveedor_')}
         FROM pagos_proveedores px JOIN proveedores p ON p.id = px.proveedor_id WHERE px.id = ANY($1::uuid[])`,
      [ids],
    );
    const aplicaciones = agrupar(await q<Fila>(`SELECT pago_id, compra_id, monto, monto_origen FROM pago_aplicaciones WHERE pago_id = ANY($1::uuid[]) ORDER BY compra_id`, [ids]), 'pago_id');
    return enOrdenDe(ids, filas).map((p) => ({
      id: p.id, numero: Number(p.numero), estado: p.estado, fecha: p.dia, proveedor: persona(p, 'proveedor_'), medio: p.medio, monto: Number(p.monto), moneda: p.moneda ?? 'CLP',
      montoOrigen: numero(p.monto_origen), tipoCambio: numero(p.tipo_cambio), referencia: p.referencia, nota: p.nota, ordenCompraId: p.orden_compra_id, anticipo: Number(p.anticipo),
      anticipoDisponible: Number(p.disponible), aplicaciones: (aplicaciones.get(p.id) ?? []).map((a) => ({ compraId: a.compra_id, monto: Number(a.monto), montoOrigen: numero(a.monto_origen) })),
      creadoEn: iso(p.creado_en), anuladoEn: isoONulo(p.anulado_en), actualizadoEn: iso(p.actualizado_en),
    }));
  },
};

/* ------------------------------------------------------------------ categorías, listas y contabilidad */

export const CATEGORIAS: Forma<z.infer<typeof CategoriaSchema>> = {
  tabla: 'categorias',
  async cargar(q, ids) {
    const filas = await q<Fila>(`SELECT * FROM categorias WHERE id = ANY($1::uuid[])`, [ids]);
    return enOrdenDe(ids, filas).map((c) => ({ id: c.id, nombre: c.nombre, padreId: c.padre_id, orden: Number(c.orden), activa: c.activa, actualizadoEn: iso(c.actualizado_en) }));
  },
};

export const LISTAS_PRECIOS: Forma<z.infer<typeof ListaPreciosSchema>> = {
  tabla: 'listas_precios',
  marca: 'actualizada_en',
  async cargar(q, ids) {
    const filas = await q<Fila>(`SELECT * FROM listas_precios WHERE id = ANY($1::uuid[])`, [ids]);
    const categorias = agrupar(await q<Fila>(`SELECT lista_id, categoria_id, ajuste_porcentaje FROM lista_precio_categorias WHERE lista_id = ANY($1::uuid[]) ORDER BY categoria_id`, [ids]), 'lista_id');
    const productos = agrupar(await q<Fila>(`SELECT lista_id, producto_id, precio FROM lista_precio_productos WHERE lista_id = ANY($1::uuid[]) ORDER BY producto_id`, [ids]), 'lista_id');
    return enOrdenDe(ids, filas).map((l) => ({
      id: l.id, nombre: l.nombre, activa: l.activa, ajustePorcentaje: Number(l.ajuste_porcentaje), redondeo: Number(l.redondeo),
      categorias: (categorias.get(l.id) ?? []).map((c) => ({ categoriaId: c.categoria_id, ajustePorcentaje: Number(c.ajuste_porcentaje) })),
      productos: (productos.get(l.id) ?? []).map((p) => ({ productoId: p.producto_id, precio: Number(p.precio) })),
      actualizadoEn: iso(l.actualizada_en),
    }));
  },
};

export const CUENTAS: Forma<z.infer<typeof CuentaSchema>> = {
  tabla: 'cuentas',
  async cargar(q, ids) {
    const filas = await q<Fila>(`SELECT * FROM cuentas WHERE id = ANY($1::uuid[])`, [ids]);
    return enOrdenDe(ids, filas).map((c) => ({
      id: c.id, codigo: c.codigo, nombre: c.nombre, tipo: c.tipo, padreId: c.padre_id, imputable: c.imputable, exigeAuxiliar: c.exige_auxiliar, exigeCentroCosto: c.exige_centro_costo,
      activa: c.activa, actualizadoEn: iso(c.actualizado_en),
    }));
  },
};

export const ASIENTOS: Forma<z.infer<typeof AsientoSchema>> = {
  tabla: 'asientos',
  async cargar(q, ids) {
    const marcas = new Map((await q<Fila>(`SELECT id, actualizado_en FROM asientos WHERE id = ANY($1::uuid[])`, [ids])).map((a) => [a.id as string, a.actualizado_en as Date]));
    return (await cargarAsientos(q, ids)).map((a) => ({
      id: a.id, anio: a.anio, numero: a.numero, fecha: a.fecha, tipo: a.tipo, glosa: a.glosa, origen: a.origen, origenId: a.origenId, total: a.total, vigente: a.vigente, reversaDe: a.reversaDe,
      reversadoPor: a.reversadoPor,
      lineas: a.lineas.map((l) => ({
        linea: l.linea, cuenta: { codigo: l.cuenta.codigo, nombre: l.cuenta.nombre }, debe: l.debe, haber: l.haber, libro: l.libro,
        centroCosto: l.centroCosto && { codigo: l.centroCosto.codigo, nombre: l.centroCosto.nombre }, auxiliar: l.auxiliar && { tipo: l.auxiliar.tipo, id: l.auxiliar.id, rut: l.auxiliar.rut }, glosa: l.glosa,
      })),
      creadoEn: a.creadoEn, actualizadoEn: iso(marcas.get(a.id)!),
    }));
  },
};

/* ------------------------------------------------------------------ solo en avisos */

export const TURNOS: Forma<z.infer<typeof TurnoSchema>> = {
  tabla: 'turnos_caja',
  async cargar(q, ids) {
    const filas = await q<Fila>(
      `SELECT t.*, c.sucursal_id, c.nombre AS caja, x.ventas, x.total
         FROM turnos_caja t JOIN cajas c ON c.id = t.caja_id
         CROSS JOIN LATERAL (SELECT count(*)::int AS ventas, COALESCE(sum(v.total), 0) AS total FROM ventas v WHERE v.turno_id = t.id AND v.estado = 'pagada') x
        WHERE t.id = ANY($1::uuid[])`,
      [ids],
    );
    return enOrdenDe(ids, filas).map((t) => ({
      id: t.id, sucursalId: t.sucursal_id, caja: { id: t.caja_id, nombre: t.caja }, abiertoEn: iso(t.abierto_en), cerradoEn: iso(t.cerrado_en), ventas: t.ventas, total: Number(t.total),
      diferencia: Number(t.diferencia ?? 0),
    }));
  },
};

/** Cómo quedó el stock de unos productos en una sucursal. */
export async function stockCambiado(q: Q, sucursalId: string, productoIds: string[], motivo: string): Promise<z.infer<typeof StockCambiadoSchema>> {
  const ids = [...productoIds].sort();
  const filas = await q<{ producto_id: string; cantidad: string }>(`SELECT producto_id, cantidad FROM stock WHERE sucursal_id = $1 AND producto_id = ANY($2::uuid[]) ORDER BY producto_id`, [sucursalId, ids]);
  const comprometido = new Map((await comprometidoDe(q, ids)).filter((c) => c.sucursalId === sucursalId).map((c) => [c.productoId, c.cantidad]));
  return {
    sucursalId,
    productos: filas.map((f) => ({ productoId: f.producto_id, cantidad: Number(f.cantidad), disponible: Math.round((Number(f.cantidad) - (comprometido.get(f.producto_id) ?? 0)) * 1000) / 1000 })),
    motivo,
  };
}

/* ------------------------------------------------------------------ uno solo */

export async function uno<T>(q: Q, forma: Forma<T>, id: string): Promise<T | null> {
  return (await forma.cargar(q, [id]))[0] ?? null;
}
export const clienteIntegracion = (q: Q, id: string) => uno(q, CLIENTES, id);
export const productoIntegracion = (q: Q, id: string) => uno(q, PRODUCTOS, id);

/* ------------------------------------------------------------------ paginación */

export const PaginaSchema = z.object({
  desde: z.string().datetime({ offset: true }).optional(),
  cursor: z.string().max(200).optional(),
  limite: z.coerce.number().int().min(1).max(500).default(100),
});
export type Pagina = z.infer<typeof PaginaSchema>;

/** Cursor opaco: base64url de "marca|id". */
export const crearCursor = (marca: string, id: string) => Buffer.from(`${marca}|${id}`, 'utf8').toString('base64url');

export function leerCursor(cursor: string | undefined): { marca: string; id: string } | null {
  if (!cursor) return null;
  const [marca, id] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  if (!marca || !id || Number.isNaN(Date.parse(marca)) || !/^[0-9a-f-]{36}$/i.test(id)) {
    throw new BadRequestException('El cursor no es válido');
  }
  return { marca, id };
}

/**
 * Página ordenada por (última actualización, id), desde una fecha y después de un cursor. `filtro.donde` es una condición sobre
 * `x`, con sus parámetros desde $5.
 */
export async function paginar<T>(q: Q, forma: Forma<T>, f: Pagina, filtro: { donde: string; params: unknown[] } | null = null): Promise<{ datos: T[]; siguiente: string | null }> {
  const c = leerCursor(f.cursor);
  const marca = `x.${forma.marca ?? 'actualizado_en'}`;
  const filas = await q<{ id: string; marca: string }>(
    `SELECT x.id, ${MARCA(marca)} AS marca FROM ${forma.tabla} x
      WHERE ($1::timestamptz IS NULL OR ${marca} >= $1::timestamptz)
        AND ($2::timestamptz IS NULL OR (${marca}, x.id) > ($2::timestamptz, $3::uuid))
        ${filtro ? `AND ${filtro.donde}` : ''}
      ORDER BY ${marca}, x.id
      LIMIT $4`,
    [f.desde ?? null, c?.marca ?? null, c?.id ?? null, f.limite + 1, ...(filtro?.params ?? [])],
  );
  const pagina = filas.slice(0, f.limite);
  const ultima = pagina[pagina.length - 1];
  return { datos: pagina.length ? await forma.cargar(q, pagina.map((x) => x.id)) : [], siguiente: filas.length > f.limite && ultima ? crearCursor(ultima.marca, ultima.id) : null };
}
