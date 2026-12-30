import { Logger } from '@nestjs/common';
import type { Q } from '../comun/db.service';
import type { TrabajosService } from '../trabajos/trabajos.service';
import { encolarAutomatico } from './cola';
import { correoDisponible } from './correo.service';
import { datosTributario, DTE_AUTOMATICOS } from './documentos';
import { textoDe } from './textos';

const log = new Logger('Correos');

/**
 * Recién emitido un documento, deja en la cola el correo para su cliente, si la empresa lo activó. Corre en la transacción de
 * la emisión, pero nunca la hace fallar: el documento ya tiene folio en el SII.
 */
export async function encolarFacturaEmitida(q: Q, trabajos: TrabajosService, tenantId: string, documentoId: string): Promise<void> {
  if (!correoDisponible()) return;
  await q('SAVEPOINT factura_por_correo');
  try {
    const [c] = await q<{ facturas_automaticas: boolean }>(`SELECT facturas_automaticas FROM correos_configuracion`);
    if (c?.facturas_automaticas) {
      const d = await datosTributario(q, tenantId, documentoId);
      if (DTE_AUTOMATICOS.includes(d.tipoDte) && d.clienteId && d.para.length && !d.impedimento) {
        await encolarAutomatico(q, trabajos, tenantId, {
          tipo: 'documento', documentoId, clienteId: d.clienteId, para: d.para, ...(await textoDe(q, 'documento', d.variables)), adjuntos: [d.adjunto],
        });
      }
    }
    await q('RELEASE SAVEPOINT factura_por_correo');
  } catch (e) {
    await q('ROLLBACK TO SAVEPOINT factura_por_correo');
    log.warn(`El documento ${documentoId} se emitió, pero su correo no quedó en la cola: ${e instanceof Error ? e.message : String(e)}`);
  }
}
