import { parsearRut } from '@erpia/dominio';
import { z } from 'zod';
import { RUBROS } from './rubros';

/** Texto opcional: vacío o ausente queda como null. */
const textoOpcional = (max: number) =>
  z.string().trim().max(max).nullish().transform((v) => (v ? v : null));

export const RutSchema = z
  .string()
  .trim()
  .transform((valor, ctx) => {
    const rut = parsearRut(valor);
    if (!rut) {
      ctx.addIssue({ code: 'custom', message: 'RUT inválido: revisa el dígito verificador' });
      return z.NEVER;
    }
    return rut;
  });

// Los largos máximos son los que acepta API_SII (y el SII) para el emisor.
export const NuevaEmpresaSchema = z.object({
  rut: RutSchema,
  razonSocial: z.string().trim().min(2).max(100),
  nombreFantasia: textoOpcional(100),
  giro: textoOpcional(80),
  rubro: z.enum(RUBROS),
  /** Crea la empresa aunque haya otra con el mismo RUT sin verificar (la API responde 409 con `rutRepetido` si falta). */
  confirmaRutRepetido: z.boolean().optional(),
});
export type NuevaEmpresa = z.infer<typeof NuevaEmpresaSchema>;

export const ActualizarEmpresaSchema = z.object({
  razonSocial: z.string().trim().min(2).max(100).optional(),
  nombreFantasia: textoOpcional(100).optional(),
  giro: textoOpcional(80).optional(),
  rubro: z.enum(RUBROS).optional(),
  topeDescuento: z.number().min(0).max(100).optional(),
  /** Pesos que una persona sin caja.retirar puede sacar en un turno sin autorización. 0: siempre la pide. */
  retiroSinAutorizacion: z.number().int().min(0).max(1_000_000_000).optional(),
  /** Pesos que una persona sin devoluciones.crear puede devolver en un día sin autorización. 0: siempre la pide. */
  devolucionSinAutorizacion: z.number().int().min(0).max(1_000_000_000).optional(),
  /** Pesos netos que una persona sin compras.aprobar puede pedir en un día en órdenes de compra sin aprobación. 0: siempre esperan. */
  compraSinAprobacion: z.number().int().min(0).max(1_000_000_000).optional(),
  formatoBalanza: z.enum(['peso', 'precio']).optional(),
  /** Cobra los envases retornables como garantía, fuera de la boleta y sin IVA. Solo si el SII lo permite a la empresa. */
  garantiaEnvases: z.boolean().optional(),
});
export type ActualizarEmpresa = z.infer<typeof ActualizarEmpresaSchema>;
