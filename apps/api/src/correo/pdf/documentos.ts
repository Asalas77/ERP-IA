import { formatearPesos, formatearRut, parsearRut } from '@erpia/dominio';
import type { CotizacionesService } from '../../caja/cotizaciones.service';
import type { EstadoCuenta } from '../../cobranza/estado-cuenta';
import type { OrdenesService } from '../../compras/ordenes.service';
import type { Q } from '../../comun/db.service';
import { hoyEnChile } from '../../comun/fechas';
import { contactoDe, logoDe, marcaDe } from '../marca';
import type { Hoja } from './hoja';
import type { ParaProveedor } from '../../solicitudes-compra/comun';

type Cotizacion = Awaited<ReturnType<CotizacionesService['obtener']>>;
type Orden = Awaited<ReturnType<OrdenesService['obtener']>>;
/** Lo que es igual en todas las hojas de una empresa. */
export type Membrete = Pick<Hoja, 'empresa' | 'logo' | 'pie'>;

/** AAAA-MM-DD como se escribe en Chile. */
export const fechaCorta = (f: string) => f.split('-').reverse().join('-');
export const rutVisible = (rut: string | null) => {
  const r = rut ? parsearRut(rut) : null;
  return r ? formatearRut(r) : (rut ?? '');
};
const cantidad = (n: number) => n.toLocaleString('es-CL', { maximumFractionDigits: 3 });
const costo = (n: number) => (Number.isInteger(n) ? formatearPesos(n) : `$${n.toLocaleString('es-CL', { maximumFractionDigits: 4 })}`);
const lineas = (...textos: (string | null | undefined | false)[]) => textos.filter((t): t is string => Boolean(t)).map((texto) => ({ texto }));

export async function membreteDe(q: Q, tenantId: string): Promise<Membrete> {
  const [t] = await q<{ rut: number; dv: string; razon_social: string; giro: string | null; direccion: string | null; comuna: string | null }>(
    `SELECT rut, dv, razon_social, giro, direccion, comuna FROM tenants WHERE id = $1`, [tenantId],
  );
  const marca = await marcaDe(q);
  const contacto = contactoDe(marca);
  return {
    empresa: {
      nombre: t.razon_social,
      lineas: [`RUT ${formatearRut({ cuerpo: Number(t.rut), dv: t.dv })}`, t.giro, [t.direccion, t.comuna].filter(Boolean).join(', '), contacto.join(' · ')].filter((x): x is string => Boolean(x)),
    },
    logo: marca.logo ? await logoDe(q) : null,
    pie: marca.pie,
  };
}

export function hojaCotizacion(m: Membrete, c: Cotizacion): Hoja {
  const t = c.totales;
  return {
    ...m,
    titulo: 'COTIZACIÓN',
    subtitulo: `N° ${c.numero}`,
    bloques: [
      {
        titulo: 'Cliente',
        lineas: c.cliente
          ? [
              { texto: c.cliente.razonSocial, fuerte: true },
              ...lineas(c.cliente.rut && `RUT ${rutVisible(c.cliente.rut)}`, c.cliente.giro, [c.cliente.direccion, c.cliente.comuna].filter(Boolean).join(', ')),
            ]
          : [{ texto: 'Sin cliente' }],
      },
      {
        titulo: 'Datos',
        lineas: [
          { texto: `Fecha: ${fechaCorta(hoyEnChile(new Date(c.creadaEn)))}` }, { texto: `Válida hasta: ${fechaCorta(c.validaHasta)}`, fuerte: true },
          ...lineas(`Documento: ${c.tipoDocumento === 'factura' ? 'factura' : 'boleta'}`, `Atendió: ${c.vendedor}`, [c.sucursal.nombre, c.sucursal.direccion].filter(Boolean).join(', ')),
        ],
      },
    ],
    secciones: [
      ...(c.estado === 'anulada' ? [{ tipo: 'texto' as const, texto: 'Esta cotización está anulada: sus precios ya no valen.' }] : []),
      {
        tipo: 'tabla',
        columnas: [{ titulo: 'Descripción', ancho: 46 }, { titulo: 'Cantidad', ancho: 13, derecha: true }, { titulo: 'Precio', ancho: 15, derecha: true }, { titulo: 'Desc.', ancho: 10, derecha: true }, { titulo: 'Total', ancho: 16, derecha: true }],
        filas: c.lineas.map((l) => [
          { texto: `${l.descripcion}${l.exento ? ' (exento)' : ''}`, detalle: l.promocion?.nombre },
          cantidad(l.cantidad), formatearPesos(l.precioUnitario), l.descuentoPorcentaje ? `${cantidad(l.descuentoPorcentaje)} %` : '', formatearPesos(l.total),
        ]),
      },
      {
        tipo: 'totales',
        filas: [
          ...(t.descuento > 0 ? [{ etiqueta: 'Descuentos', valor: formatearPesos(-t.descuento) }] : []),
          { etiqueta: 'Neto', valor: formatearPesos(t.neto) },
          ...(t.exento > 0 ? [{ etiqueta: 'Exento', valor: formatearPesos(t.exento) }] : []),
          { etiqueta: 'IVA', valor: formatearPesos(t.iva) },
          ...(t.impuestoAdicional ? [{ etiqueta: 'Impuesto adicional', valor: formatearPesos(t.impuestoAdicional) }] : []),
          { etiqueta: 'Total', valor: formatearPesos(t.total), fuerte: true },
        ],
      },
      ...(c.nota ? [{ tipo: 'texto' as const, texto: c.nota }] : []),
      { tipo: 'texto', tenue: true, texto: 'Precios en pesos chilenos, con el IVA incluido en el total. Sujeto a stock al momento de la compra.' },
    ],
  };
}

export function hojaOrden(m: Membrete, o: Orden, p: { giro: string | null; direccion: string | null; comuna: string | null; contacto: string | null }): Hoja {
  return {
    ...m,
    titulo: 'ORDEN DE COMPRA',
    subtitulo: `N° ${o.numero}`,
    bloques: [
      {
        titulo: 'Proveedor',
        lineas: [
          { texto: o.proveedor.razonSocial, fuerte: true },
          ...lineas(o.proveedor.rut && `RUT ${rutVisible(o.proveedor.rut)}`, p.giro, [p.direccion, p.comuna].filter(Boolean).join(', '), p.contacto && `Atención: ${p.contacto}`),
        ],
      },
      {
        titulo: 'Datos',
        lineas: lineas(`Fecha: ${fechaCorta(hoyEnChile(new Date(o.creadaEn)))}`, `Entregar en: ${o.sucursal.nombre}`, o.fechaEntrega && `Fecha de entrega: ${fechaCorta(o.fechaEntrega)}`, `Pedida por: ${o.creadaPor}`),
      },
    ],
    secciones: [
      ...(o.estado === 'por_aprobar' ? [{ tipo: 'texto' as const, texto: 'Borrador: esta orden todavía no está aprobada.' }] : []),
      ...(o.estado === 'anulada' ? [{ tipo: 'texto' as const, texto: 'Esta orden está anulada.' }] : []),
      {
        tipo: 'tabla',
        columnas: [{ titulo: 'Código', ancho: 15 }, { titulo: 'Descripción', ancho: 42 }, { titulo: 'Cantidad', ancho: 13, derecha: true }, { titulo: 'Costo neto', ancho: 15, derecha: true }, { titulo: 'Total neto', ancho: 15, derecha: true }],
        filas: o.lineas.map((l) => [l.sku, l.descripcion, cantidad(l.cantidad), costo(l.costoUnitario), formatearPesos(Math.round(l.cantidad * l.costoUnitario))]),
      },
      { tipo: 'totales', filas: [{ etiqueta: 'Total neto', valor: formatearPesos(o.neto), fuerte: true }] },
      ...(o.nota ? [{ tipo: 'texto' as const, texto: o.nota }] : []),
      { tipo: 'texto', tenue: true, texto: `Valores netos en pesos chilenos. Indica el número de esta orden (${o.numero}) en la factura y en la guía de despacho.` },
    ],
  };
}

/** Para un proveedor: qué se le pide cotizar. No lleva a los demás invitados ni precios. */
export function hojaSolicitudCotizacion(m: Membrete, c: ParaProveedor): Hoja {
  return {
    ...m,
    titulo: 'SOLICITUD DE COTIZACIÓN',
    subtitulo: `N° ${c.numero}`,
    bloques: [
      {
        titulo: 'Proveedor',
        lineas: [
          { texto: c.razon_social, fuerte: true },
          ...lineas(c.rut && `RUT ${formatearRut({ cuerpo: Number(c.rut), dv: c.dv })}`, c.giro, [c.direccion, c.comuna].filter(Boolean).join(', '), c.contacto && `Atención: ${c.contacto}`),
        ],
      },
      {
        titulo: 'Datos',
        lineas: lineas(`Fecha: ${fechaCorta(hoyEnChile(new Date(c.creada_en)))}`, c.limite && `Responder antes del: ${fechaCorta(c.limite)}`, `Entrega en: ${[c.sucursal, c.sucursal_direccion].filter(Boolean).join(', ')}`),
      },
    ],
    secciones: [
      ...(c.estado === 'anulada' ? [{ tipo: 'texto' as const, texto: 'Esta solicitud está anulada.' }] : []),
      {
        tipo: 'tabla',
        columnas: [{ titulo: 'Código', ancho: 15 }, { titulo: 'Descripción', ancho: 45 }, { titulo: 'Cantidad', ancho: 14, derecha: true }, { titulo: 'Precio neto', ancho: 14, derecha: true }, { titulo: 'Plazo', ancho: 12, derecha: true }],
        filas: c.lineas.map((l) => [l.sku, l.descripcion, cantidad(l.cantidad), '', '']),
      },
      ...(c.nota ? [{ tipo: 'texto' as const, texto: c.nota as string }] : []),
      { tipo: 'texto', tenue: true, texto: 'Indica precios netos en pesos, plazo de entrega y hasta cuándo vale tu oferta.' },
    ],
  };
}

const NOMBRE_MOVIMIENTO: Record<EstadoCuenta['movimientos'][number]['tipo'], string> = {
  factura: 'Factura', boleta: 'Boleta', nota_debito: 'Nota de débito', nota_credito: 'Nota de crédito', cobro: 'Pago', cheque_protestado: 'Cheque protestado', castigo: 'Deuda castigada',
  cesion: 'Cesión a factoring', uso_anticipo: 'Uso del saldo a favor', otro: 'Ajuste',
};
/** Una venta sin folio se nombra por su número, igual que en la lista de pendientes. */
const nombreMovimiento = (m: EstadoCuenta['movimientos'][number]) => {
  const n = m.folio ?? m.numero;
  if (n === null) return NOMBRE_MOVIMIENTO[m.tipo];
  return `${(m.tipo === 'factura' || m.tipo === 'boleta') && m.folio === null ? 'Venta' : NOMBRE_MOVIMIENTO[m.tipo]} N° ${n}`;
};
export const textoAtraso = (dias: number) =>
  dias === 0 ? 'vence hoy' : dias > 0 ? `${dias} ${dias === 1 ? 'día' : 'días'} de atraso` : `vence en ${-dias} ${dias === -1 ? 'día' : 'días'}`;

export function hojaEstadoCuenta(m: Membrete, e: EstadoCuenta): Hoja {
  const c = e.cliente;
  return {
    ...m,
    titulo: 'ESTADO DE CUENTA',
    subtitulo: `al ${fechaCorta(e.hasta)}`,
    bloques: [
      { titulo: 'Cliente', lineas: [{ texto: c.razonSocial, fuerte: true }, ...lineas(c.rut && `RUT ${rutVisible(c.rut)}`, [c.direccion, c.comuna].filter(Boolean).join(', '))] },
      { titulo: 'Período', lineas: [{ texto: `${fechaCorta(e.desde)} al ${fechaCorta(e.hasta)}` }] },
    ],
    secciones: [
      {
        tipo: 'totales',
        filas: [
          { etiqueta: 'Vencido', valor: formatearPesos(e.vencido) }, { etiqueta: 'Por vencer', valor: formatearPesos(e.porVencer) }, { etiqueta: 'Saldo por pagar', valor: formatearPesos(e.saldoFinal), fuerte: true },
          ...(e.saldoAFavor > 0 ? [{ etiqueta: 'Saldo a favor', valor: formatearPesos(e.saldoAFavor) }] : []),
        ],
      },
      ...(e.saldoAFavor > 0 ? [{ tipo: 'texto' as const, tenue: true, texto: 'El saldo a favor es dinero ya recibido que todavía no se usa en una factura. No está descontado del saldo por pagar.' }] : []),
      {
        tipo: 'tabla',
        titulo: 'Facturas por pagar',
        vacia: 'No hay facturas pendientes.',
        columnas: [{ titulo: 'Documento', ancho: 26 }, { titulo: 'Emitida', ancho: 16 }, { titulo: 'Vence', ancho: 24 }, { titulo: 'Total', ancho: 17, derecha: true }, { titulo: 'Saldo', ancho: 17, derecha: true }],
        filas: e.pendientes.map((p) => [
          p.folio === null ? `Venta N° ${p.numero}` : `Factura N° ${p.folio}`, fechaCorta(p.fecha), { texto: fechaCorta(p.vence), detalle: textoAtraso(p.diasAtraso) }, formatearPesos(p.total), formatearPesos(p.saldo),
        ]),
      },
      {
        tipo: 'tabla',
        titulo: 'Movimientos del período',
        columnas: [{ titulo: 'Fecha', ancho: 14 }, { titulo: 'Movimiento', ancho: 41 }, { titulo: 'Cargo', ancho: 15, derecha: true }, { titulo: 'Abono', ancho: 15, derecha: true }, { titulo: 'Saldo', ancho: 15, derecha: true }],
        filas: [
          [fechaCorta(e.desde), 'Saldo anterior', '', '', formatearPesos(e.saldoInicial)],
          ...e.movimientos.map((x) => [
            fechaCorta(x.fecha),
            { texto: nombreMovimiento(x), detalle: [x.detalle, x.vence && `vence el ${fechaCorta(x.vence)}`].filter(Boolean).join(' · ') },
            x.cargo ? formatearPesos(x.cargo) : '', x.abono ? formatearPesos(x.abono) : '', formatearPesos(x.saldo),
          ]),
        ],
      },
      { tipo: 'totales', filas: [{ etiqueta: `Saldo al ${fechaCorta(e.hasta)}`, valor: formatearPesos(e.saldoFinal), fuerte: true }] },
      { tipo: 'texto', tenue: true, texto: 'Documento informativo, sin validez tributaria. Si ya pagaste algo que aparece pendiente, avísanos.' },
    ],
  };
}
