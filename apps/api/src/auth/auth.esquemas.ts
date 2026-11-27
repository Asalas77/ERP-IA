import { z } from 'zod';
import { NuevaEmpresaSchema } from '../empresas/empresas.esquemas';

export const EmailSchema = z.string().trim().toLowerCase().email().max(200);
export const PasswordSchema = z.string().min(8).max(200);

export const RegistroSchema = z.object({
  empresa: NuevaEmpresaSchema,
  usuario: z.object({
    nombre: z.string().trim().min(2).max(120),
    email: EmailSchema,
    password: PasswordSchema,
  }),
});
export type Registro = z.infer<typeof RegistroSchema>;

export const LoginSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1).max(200),
  tenantId: z.string().uuid().optional(),
});
export type Login = z.infer<typeof LoginSchema>;

export const RefrescarSchema = z.object({ refreshToken: z.string().min(1).max(4000) });
export const CambiarEmpresaSchema = z.object({ tenantId: z.string().uuid() });
