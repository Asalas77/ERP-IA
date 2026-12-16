import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Moneda } from '@erpia/dominio';
import { Q } from '../comun/db.service';
import { Sesion } from '../comun/decoradores';
import { anularContabilizacion, contabilizar } from '../contabilidad/automaticos';
import { etiquetaTipo, ingresarStockCompra } from '../compras/compras.service';
import { nombreCorto } from '../monedas/tipos-cambio';

/**
 * Vínculos entre compras e importaciones (hito C7.2). Una compra pertenece como máximo a una importación:
 * - la factura del proveedor de la importación (factura extranjera o compra sin documento, en su moneda): mercadería;
 * - un documento chileno en pesos de otro proveedor (agente de aduanas, flete local, almacenaje...): gasto de internación.
 * Mientras está vinculada, su asiento carga mercaderías en tránsito y no mueve stock.
 */

/** Tipos de compra que pueden ser gasto de internación (documentos chilenos con montos de compra). */
const TIPOS_GASTO = ['factura', 'factura_exenta', 'factura_compra', 'boleta', 'sin_documento', 'boleta_honorarios'];
/** Tipos de compra del proveedor extranjero de la importación. */
const TIPOS_MERCADERIA = ['factura_extranjera', 'sin_documento'];

interface FilaImportacion {
  id: string;
  numero: string;
  estado: string;
  proveedor_id: string;
  moneda: string;
}

/** La importación bloqueada, que debe estar abierta para cambiar sus documentos. */
export async function exigirImportacionAbierta(q: Q, importacionId: string, accion = 'cambiar sus documentos'): Promise<FilaImportacion> {
  const [im] = await q<FilaImportacion>(`SELECT id, numero, estado, proveedor_id, moneda FROM importaciones WHERE id = $1 FOR UPDATE`, [importacionId]);
  if (!im) throw new NotFoundException('La importación no existe');
  if (im.estado === 'costeada') {
    throw new ConflictException(
      `La importación N° ${im.numero} ya está costeada: no admite más documentos ni cambios. Un gasto que llega después se registra sin importación (va a gasto)`,
    );
  }
  if (im.estado !== 'abierta') throw new ConflictException(`La importación N° ${im.numero} está anulada: no se puede ${accion}`);
  return im;
}

/** { id, numero, referencia, estado } para mostrar en la compra. */
export async function importacionResumida(q: Q, importacionId: string) {
  const [im] = await q<{ id: string; numero: string; referencia: string; estado: string }>(`SELECT id, numero, referencia, estado FROM importaciones WHERE id = $1`, [importacionId]);
  return im ? { id: im.id, numero: Number(im.numero), referencia: im.referencia, estado: im.estado as 'abierta' | 'costeada' | 'anulada' } : null;
}

/** Rehace el asiento de una compra aceptada (reversa y asiento nuevo), después de cambiar su vínculo. */
async function rehacerAsiento(q: Q, s: Sesion, c: Record<string, any>, motivo: string) {
  await anularContabilizacion(q, s.tenantId, { tipo: 'compra', id: c.id }, {
    glosa: `${etiquetaTipo(c.tipo)}${c.folio ? ` N° ${c.folio}` : ''}: ${motivo}`, usuarioId: s.usuarioId,
  });
  await contabilizar(q, s.tenantId, { tipo: 'compra', id: c.id }, s.usuarioId);
}

/**
 * Vincula una compra a una importación abierta. Si la compra ya estaba aceptada y no movió stock, su asiento se rehace
 * contra mercaderías en tránsito; si ya ingresó mercadería al stock, no se puede.
 */
export async function vincularCompra(q: Q, s: Sesion, importacionId: string, compraId: string): Promise<void> {
  const im = await exigirImportacionAbierta(q, importacionId, 'vincularle documentos');
  const [c] = await q<Record<string, any>>(
    `SELECT c.*, p.extranjero, p.razon_social, i.numero AS importacion_numero
       FROM compras c JOIN proveedores p ON p.id = c.proveedor_id LEFT JOIN importaciones i ON i.id = c.importacion_id
      WHERE c.id = $1 FOR UPDATE OF c`,
    [compraId],
  );
  if (!c) throw new NotFoundException('El documento no existe');
  if (c.importacion_id === importacionId) return;
  const nombre = `${etiquetaTipo(c.tipo)}${c.folio ? ` N° ${c.folio}` : ''} de ${c.razon_social}`;
  if (c.importacion_id) throw new ConflictException(`${nombre} ya está vinculada a la importación N° ${c.importacion_numero}`);
  if (c.estado === 'anulada' || c.estado === 'reclamada') throw new BadRequestException(`${nombre} está ${c.estado}: no se vincula`);
  if (c.extranjero) {
    if (c.proveedor_id !== im.proveedor_id) {
      throw new BadRequestException(`${nombre} es de otro proveedor extranjero: una importación lleva las facturas de su proveedor y gastos chilenos en pesos`);
    }
    if (c.moneda !== im.moneda) {
      throw new BadRequestException(`${nombre} está en ${nombreCorto(c.moneda)} y la importación en ${nombreCorto(im.moneda as Moneda)}`);
    }
    if (!TIPOS_MERCADERIA.includes(c.tipo)) throw new BadRequestException(`${nombre} no es una factura de mercadería`);
  } else {
    if (c.moneda !== 'CLP') throw new BadRequestException(`${nombre} está en ${nombreCorto(c.moneda)}: los gastos de internación van en pesos`);
    if (!TIPOS_GASTO.includes(c.tipo)) throw new BadRequestException(`${nombre} no se puede vincular: las notas de crédito y débito corrigen su documento`);
  }
  if (c.estado === 'aceptada') {
    const [movio] = await q(`SELECT 1 FROM movimientos_stock WHERE origen_tipo = 'compra' AND origen_id = $1 LIMIT 1`, [compraId]);
    if (movio) throw new ConflictException(`${nombre} ya ingresó su mercadería al stock: vincula el documento a la importación antes de aceptarlo`);
    await q(`UPDATE compras SET importacion_id = $2 WHERE id = $1`, [compraId, importacionId]);
    await rehacerAsiento(q, s, c, `se carga a la importación N° ${im.numero}`);
  } else {
    await q(`UPDATE compras SET importacion_id = $2 WHERE id = $1`, [compraId, importacionId]);
  }
}

/**
 * Desvincula una compra de una importación abierta. Si ya estaba aceptada, vuelve a ser una compra normal: su asiento se
 * rehace (inventario o gasto) y su mercadería entra al stock.
 */
export async function desvincularCompra(q: Q, s: Sesion, importacionId: string, compraId: string, accion = 'desvincularle documentos'): Promise<void> {
  const im = await exigirImportacionAbierta(q, importacionId, accion);
  const [c] = await q<Record<string, any>>(`SELECT * FROM compras WHERE id = $1 FOR UPDATE`, [compraId]);
  if (!c || c.importacion_id !== importacionId) throw new NotFoundException('El documento no está vinculado a esta importación');
  await q(`UPDATE compras SET importacion_id = NULL WHERE id = $1`, [compraId]);
  if (c.estado === 'aceptada') {
    await ingresarStockCompra(q, s, { ...c, importacion_id: null });
    await rehacerAsiento(q, s, c, `deja la importación N° ${im.numero}`);
  }
}
