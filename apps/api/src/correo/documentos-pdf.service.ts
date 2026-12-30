import { Injectable, NotFoundException } from '@nestjs/common';
import { formatearPesos } from '@erpia/dominio';
import { CotizacionesService } from '../caja/cotizaciones.service';
import { estadoCuenta, type Rango, resolverRango } from '../cobranza/estado-cuenta';
import { OrdenesService } from '../compras/ordenes.service';
import { correosPara } from '../contactos/contactos.service';
import { DbService, type Q } from '../comun/db.service';
import type { Sesion } from '../comun/decoradores';
import { type DatosDocumento, datosTributario, nombreEmpresa } from './documentos';
import { fechaCorta, hojaCotizacion, hojaEstadoCuenta, hojaOrden, hojaSolicitudCotizacion, membreteDe } from './pdf/documentos';
import { generarHoja, type Hoja } from './pdf/hoja';
import type { TipoDocumento, TipoPlantilla } from './plantillas';
import { datosParaProveedor } from '../solicitudes-compra/comun';

/** Los contactos para ese uso; si no hay, el correo de la ficha. */
const conContactos = (contactos: string[], ficha: string | null | undefined) => (contactos.length ? contactos.slice(0, 10) : ficha ? [ficha] : []);

export interface Archivo {
  pdf: Buffer;
  nombre: string;
}
type TipoPropio = Exclude<TipoPlantilla, 'documento'>;

/** Los PDF que hace la app: cotización, orden de compra y estado de cuenta. Los documentos tributarios los entrega API_SII. */
@Injectable()
export class DocumentosPdfService {
  constructor(
    private readonly db: DbService,
    private readonly cotizaciones: CotizacionesService,
    private readonly ordenes: OrdenesService,
  ) {}

  /** Para verlo en pantalla. Los datos se leen en una transacción y la hoja se dibuja después, sin retener la conexión. */
  async archivo(s: Sesion, tipo: TipoPropio, id: string, rango?: Rango, proveedorId?: string): Promise<Archivo> {
    const { hoja, nombre } = await this.db.tx(s.tenantId, (q) => this.hoja(q, s.tenantId, tipo, id, rango, proveedorId));
    return { pdf: await generarHoja(hoja), nombre };
  }

  async hoja(q: Q, tenantId: string, tipo: TipoPropio, id: string, rango?: Rango, proveedorId?: string): Promise<{ hoja: Hoja; nombre: string }> {
    const membrete = await membreteDe(q, tenantId);
    if (tipo === 'solicitud_cotizacion') {
      const d = proveedorId ? await datosParaProveedor(q, id, proveedorId) : null;
      if (!d) throw new NotFoundException('La cotización no existe o ese proveedor no está invitado');
      return { hoja: hojaSolicitudCotizacion(membrete, d), nombre: `Solicitud-de-cotizacion-${d.numero}.pdf` };
    }
    if (tipo === 'cotizacion') {
      const c = await this.cotizaciones.obtenerEn(q, id);
      return { hoja: hojaCotizacion(membrete, c), nombre: `Cotizacion-${c.numero}.pdf` };
    }
    if (tipo === 'orden_compra') {
      const o = await this.ordenes.obtenerEn(q, id);
      const [p] = await q<{ giro: string | null; direccion: string | null; comuna: string | null; contacto: string | null }>(`SELECT giro, direccion, comuna, contacto FROM proveedores WHERE id = $1`, [o.proveedor.id]);
      return { hoja: hojaOrden(membrete, o, p), nombre: `Orden-de-compra-${o.numero}.pdf` };
    }
    const e = await estadoCuenta(q, id, rango);
    return { hoja: hojaEstadoCuenta(membrete, e), nombre: `Estado-de-cuenta-${e.hasta}.pdf` };
  }

  /** A quién se le escribe por un documento y con qué datos. Falla si no existe en la empresa. */
  async datos(q: Q, tenantId: string, tipo: TipoDocumento, id: string, rango?: Rango): Promise<DatosDocumento> {
    if (tipo === 'documento') return datosTributario(q, tenantId, id);
    const empresa = await nombreEmpresa(q, tenantId);
    if (tipo === 'cotizacion') {
      const c = await this.cotizaciones.obtenerEn(q, id);
      return {
        clienteId: c.cliente?.id ?? null, proveedorId: null, para: conContactos(c.cliente ? await correosPara(q, 'cliente', c.cliente.id, 'ventas') : [], c.cliente?.email),
        variables: { cliente: c.cliente?.razonSocial ?? 'cliente', empresa, numero: String(c.numero), total: formatearPesos(c.totales.total), vence: fechaCorta(c.validaHasta) },
        adjunto: `Cotizacion-${c.numero}.pdf`, impedimento: c.estado === 'anulada' ? 'La cotización está anulada: no se puede enviar' : null,
      };
    }
    if (tipo === 'orden_compra') {
      const o = await this.ordenes.obtenerEn(q, id);
      const [p] = await q<{ email: string | null }>(`SELECT email FROM proveedores WHERE id = $1`, [o.proveedor.id]);
      return {
        clienteId: null, proveedorId: o.proveedor.id, para: conContactos(await correosPara(q, 'proveedor', o.proveedor.id, 'compras'), p?.email),
        variables: { cliente: o.proveedor.razonSocial, empresa, numero: String(o.numero), total: formatearPesos(o.neto), vence: o.fechaEntrega ? fechaCorta(o.fechaEntrega) : 'sin fecha de entrega' },
        adjunto: `Orden-de-compra-${o.numero}.pdf`,
        impedimento: o.estado === 'por_aprobar' ? 'La orden aún no está aprobada: apruébala antes de enviarla' : o.estado === 'anulada' ? 'La orden está anulada: no se puede enviar' : null,
      };
    }
    const [c] = await q<{ id: string }>(`SELECT id FROM clientes WHERE id = $1`, [id]);
    if (!c) throw new NotFoundException('El cliente no existe');
    const { desde, hasta } = resolverRango(rango ?? {});
    const e = await estadoCuenta(q, id, { desde, hasta });
    return {
      clienteId: id, proveedorId: null, para: conContactos(await correosPara(q, 'cliente', id, 'cobranza'), e.cliente.email),
      variables: { cliente: e.cliente.razonSocial, empresa, saldo: formatearPesos(e.saldoFinal), vence: e.pendientes[0] ? fechaCorta(e.pendientes[0].vence) : 'sin vencimiento' },
      adjunto: `Estado-de-cuenta-${hasta}.pdf`, impedimento: null,
    };
  }
}
