import { BadRequestException } from '@nestjs/common';
import { calcularCobro } from '@erpia/dominio';
import { z } from 'zod';

export const PagoSchema = z.object({
  medio: z.enum(['efectivo', 'debito', 'credito', 'transferencia']),
  monto: z.number().int().positive().max(1_000_000_000),
  recibido: z.number().int().positive().max(1_000_000_000).optional(),
  referencia: z.string().trim().max(60).optional(),
});
export type Pago = z.infer<typeof PagoSchema>;

export const pesos = (n: number) => `$${n.toLocaleString('es-CL')}`;

/** Lo que vale para cualquier cobro: un solo pago en efectivo, y solo él lleva monto recibido. */
export function revisarPagos(pagos: Pago[]) {
  if (pagos.filter((p) => p.medio === 'efectivo').length > 1) throw new BadRequestException('Indica el efectivo en un solo pago');
  if (pagos.some((p) => p.medio !== 'efectivo' && p.recibido !== undefined)) throw new BadRequestException('Solo el efectivo lleva monto recibido');
}

/** Revisa que los pagos cubran justo lo que se cobra, con el efectivo redondeado a $10. Devuelve ese redondeo. */
export function redondeoAlContado(pagos: Pago[], aCobrar: number): number {
  const efectivo = pagos.find((p) => p.medio === 'efectivo');
  const sinEfectivo = pagos.filter((p) => p.medio !== 'efectivo').reduce((t, p) => t + p.monto, 0);
  if (sinEfectivo > aCobrar) throw new BadRequestException(`Los pagos con tarjeta o transferencia superan el total de ${pesos(aCobrar)}`);
  const cobro = calcularCobro(aCobrar, sinEfectivo);
  if (cobro.efectivoACobrar > 0) {
    if (!efectivo) throw new BadRequestException(`Falta pagar ${pesos(cobro.efectivoExacto)}`);
    if (efectivo.monto !== cobro.efectivoACobrar) {
      throw new BadRequestException(`El pago en efectivo debe ser de ${pesos(cobro.efectivoACobrar)} (redondeado a $10)`);
    }
    if ((efectivo.recibido ?? efectivo.monto) < efectivo.monto) throw new BadRequestException('El efectivo recibido no alcanza');
  } else if (efectivo) {
    throw new BadRequestException('La venta ya está pagada con los otros medios: quita el efectivo');
  }
  // Cuando el redondeo a $10 deja el efectivo en cero, la diferencia (de 1 a 5 pesos) se descuenta en la caja.
  return cobro.redondeo;
}
