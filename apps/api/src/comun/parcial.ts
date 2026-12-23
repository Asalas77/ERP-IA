import { z } from 'zod';

type Campos<S extends z.ZodRawShape> = { [K in keyof S]: z.ZodOptional<S[K]> };

/**
 * Como `.partial()`, para las rutas que editan solo lo que se envía: un campo ausente queda ausente. En zod 4, `.partial()`
 * le aplica igual su valor por defecto o su transformación, y editar un dato borraría los demás. No uses `.partial()`.
 */
export function parcial<S extends z.ZodRawShape>(esquema: z.ZodObject<S>): z.ZodObject<Campos<S>> {
  const campos: Record<string, z.ZodType> = {};
  for (const [clave, campo] of Object.entries(esquema.shape) as [string, z.ZodType][]) {
    const opcional = z.optional(campo);
    const interno = opcional._zod;
    const original = interno.parse;
    interno.parse = (dato, ctx) => (dato.value === undefined ? dato : original(dato, ctx));
    interno.run = interno.parse;
    campos[clave] = opcional;
  }
  return z.object(campos) as unknown as z.ZodObject<Campos<S>>;
}
