import { NotFoundException } from '@nestjs/common';
import { formatearMonedaDominio, formatearPesos, type Moneda } from '@erpia/dominio';
import type { Q } from '../comun/db.service';
import { fechaCorta } from './pdf/documentos';

/** Lo que hace falta para escribirle a alguien sobre un documento. */
export interface DatosDocumento {
  clienteId: string | null;
  proveedorId: string | null;
  /** Su correo, si tiene. */
  para: string[];
  /** Lo que se escribe en lugar de {cliente}, {total} y las demás. */
  variables: Record<string, string>;
  adjunto: string;
  /** Por qué no se debe enviar ahora. */
  impedimento: string | null;
}

/** Documentos que salen solos al emitirse, si la empresa lo activó. Las boletas y las guías se entregan en el momento. */
export const DTE_AUTOMATICOS = [33, 34, 56, 61, 110];

const ARCHIVO_DTE: Record<number, string> = {
  33: 'Factura', 34: 'Factura-exenta', 39: 'Boleta', 41: 'Boleta-exenta', 52: 'Guia-de-despacho', 56: 'Nota-de-debito', 61: 'Nota-de-credito', 110: 'Factura-de-exportacion',
};
const SIN_VENCIMIENTO = 'sin vencimiento';

export async function nombreEmpresa(q: Q, tenantId: string): Promise<string> {
  const [t] = await q<{ nombre: string }>(`SELECT COALESCE(NULLIF(trim(nombre_fantasia), ''), razon_social) AS nombre FROM tenants WHERE id = $1`, [tenantId]);
  return t.nombre;
}

/** Boleta, factura, nota o guía: el PDF lo entrega API_SII, así que necesita folio. */
export async function datosTributario(q: Q, tenantId: string, id: string): Promise<DatosDocumento & { tipoDte: number }> {
  const [d] = await q<Record<string, any>>(
    `SELECT d.tipo_dte, d.folio, d.estado, d.monto_total, COALESCE(v.cliente_id, dv.cliente_id, de.cliente_id) AS cliente_id, dp.proveedor_id,
            COALESCE(c.razon_social, pv.razon_social) AS nombre, COALESCE(c.email, pv.email) AS email, v.vencimiento::text AS vencimiento, v.condicion, v.saldo, v.moneda, v.total_origen, v.saldo_origen,
            de.estado AS despacho_estado
       FROM documentos d
       LEFT JOIN ventas v ON v.id = d.venta_id
       LEFT JOIN devoluciones dv ON dv.id = d.devolucion_id
       LEFT JOIN despachos de ON de.id = d.despacho_id
       LEFT JOIN clientes c ON c.id = COALESCE(v.cliente_id, dv.cliente_id, de.cliente_id)
       LEFT JOIN devoluciones_proveedor dp ON dp.id = de.devolucion_proveedor_id LEFT JOIN proveedores pv ON pv.id = dp.proveedor_id
      WHERE d.id = $1`,
    [id],
  );
  if (!d) throw new NotFoundException('El documento no existe');
  const enOrigen = d.moneda && d.moneda !== 'CLP';
  return {
    tipoDte: Number(d.tipo_dte),
    clienteId: d.cliente_id ?? null,
    proveedorId: d.proveedor_id ?? null,
    para: d.email ? [d.email] : [],
    variables: {
      cliente: d.nombre ?? 'cliente', empresa: await nombreEmpresa(q, tenantId), numero: d.folio === null ? '' : String(d.folio),
      total: enOrigen ? formatearMonedaDominio(Number(d.total_origen), d.moneda as Moneda) : formatearPesos(Number(d.monto_total)),
      vence: d.condicion === 'credito' && d.vencimiento ? fechaCorta(d.vencimiento) : SIN_VENCIMIENTO,
      saldo: enOrigen ? formatearMonedaDominio(Number(d.saldo_origen), d.moneda as Moneda) : formatearPesos(Number(d.saldo ?? 0)),
    },
    adjunto: `${ARCHIVO_DTE[Number(d.tipo_dte)] ?? 'Documento'}-${d.folio ?? 'sin-folio'}.pdf`,
    impedimento:
      d.folio === null ? 'El documento todavía no tiene folio: envíalo cuando esté emitido'
      : d.estado === 'rechazado' ? 'El SII rechazó este documento: no se puede enviar'
      : d.estado === 'anulado' || d.despacho_estado === 'anulado' ? 'El documento está anulado: no se puede enviar'
      : null,
  };
}
