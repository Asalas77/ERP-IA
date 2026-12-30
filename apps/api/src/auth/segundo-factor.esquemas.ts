import { z } from 'zod';

export const CodigoSchema = z
  .string()
  .transform((c) => c.replace(/[\s-]/g, ''))
  .pipe(z.string().regex(/^\d{6}$/, 'El código tiene 6 números'));
const PasswordSchema = z.string().min(1, 'Escribe tu contraseña').max(200);

export const IngresoConCodigoSchema = z
  .object({
    pase: z.string().min(1).max(4000),
    codigo: CodigoSchema.optional(),
    respaldo: z.string().min(1).max(40).optional(),
    confiar: z.boolean().optional(),
    tenantId: z.string().uuid().optional(),
  })
  .refine((d) => (d.codigo === undefined) !== (d.respaldo === undefined), { message: 'Escribe el código de la app o uno de respaldo' });
export type IngresoConCodigo = z.infer<typeof IngresoConCodigoSchema>;

export const PrepararSchema = z.object({ password: PasswordSchema });
export const ActivarSchema = z.object({ codigo: CodigoSchema });
export const ConClaveYCodigoSchema = z.object({ password: PasswordSchema, codigo: CodigoSchema });
export type ConClaveYCodigo = z.infer<typeof ConClaveYCodigoSchema>;
