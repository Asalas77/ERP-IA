import { LARGO_MINIMO_CLAVE } from '@erpia/dominio';
import { z } from 'zod';
import { NuevaEmpresaSchema } from '../empresas/empresas.esquemas';

export const EmailSchema = z.string().trim().toLowerCase().email().max(200);
/** Contraseña que elige o recibe una persona. */
export const ClaveNuevaSchema = z.string().min(LARGO_MINIMO_CLAVE, `Usa al menos ${LARGO_MINIMO_CLAVE} caracteres`).max(200);

export const RegistroSchema = z.object({
  empresa: NuevaEmpresaSchema,
  usuario: z.object({
    nombre: z.string().trim().min(2).max(120),
    email: EmailSchema,
    password: ClaveNuevaSchema,
  }),
});
export type Registro = z.infer<typeof RegistroSchema>;

export const LoginSchema = z.object({
  email: EmailSchema,
  password: z.string().min(1).max(200),
  tenantId: z.string().uuid().optional(),
  /** El valor de «Confiar en este equipo», si lo guardó. */
  equipo: z.string().max(200).optional(),
});
export type Login = z.infer<typeof LoginSchema>;

export const RefrescarSchema = z.object({ refreshToken: z.string().min(1).max(4000) });
export const CambiarEmpresaSchema = z.object({ tenantId: z.string().uuid() });

export const CambiarClaveSchema = z.object({
  actual: z.string().min(1, 'Escribe tu contraseña actual').max(200),
  nueva: ClaveNuevaSchema,
});
export type CambiarClave = z.infer<typeof CambiarClaveSchema>;

export const RecuperarSchema = z.object({ email: EmailSchema });
export const RestablecerSchema = z.object({ token: z.string().min(1).max(200), nueva: ClaveNuevaSchema });
export type Restablecer = z.infer<typeof RestablecerSchema>;

/** Pase que entrega el login a quien no tiene ninguna empresa activa (ver TokensService.emitirPase). */
export const PaseSchema = z.object({ pase: z.string().min(1).max(4000) });
export const EmpresaConPaseSchema = PaseSchema.extend({ empresa: NuevaEmpresaSchema });
