import { normalizarRut, parsearRut } from '@erpia/dominio';
import { z } from 'zod';
import { hoyEnChile } from '../comun/fechas';
import { Fecha, textoOpcional } from './comun';

/**
 * Datos del traslado que exige la guía de despacho electrónica (Res. Ex. SII 144 de 2026). Son las mismas reglas que
 * aplica API_SII al emitir (dte-core/documento/traslado.ts): se revisan aquí para que un error se vea en el formulario.
 */

const Rut = z.string().trim().transform((v, ctx) => {
  const rut = parsearRut(v);
  if (rut && rut.cuerpo >= 100_000 && rut.cuerpo <= 99_999_999) return normalizarRut(rut);
  ctx.addIssue({ code: z.ZodIssueCode.custom, message: rut ? 'El SII no acepta ese RUT para el transporte' : 'RUT inválido: revisa el dígito verificador' });
  return z.NEVER;
});

const PATENTE = /^(?:[A-Z]{2}\d{4}|[A-Z]{4}\d{2}|[A-Z]{3}\d{2,3}|[A-Z]{2}\d{3})$/;
const Patente = z
  .string()
  .transform((v) => v.replace(/[\s.·-]/g, '').toUpperCase())
  .refine((v) => PATENTE.test(v), 'Patente inválida: por ejemplo, BCDF12 o AB1234');

const Hora = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Usa el formato HH:MM');

export const DestinoSchema = z.object({
  direccion: z.string().trim().min(1).max(70),
  comuna: z.string().trim().min(1).max(20),
  ciudad: textoOpcional(20),
});

export const TransporteSchema = z
  .object({
    /** 'autogestionado': vehículo propio, con todos los datos. 'tercerizado': lo lleva otro; lo que no se sabe se declara en `sinDato`. */
    categoria: z.enum(['autogestionado', 'tercerizado']),
    transportista: z.object({ rut: Rut }).optional(),
    chofer: z.object({ rut: Rut.optional(), nombre: z.string().trim().min(1).max(30).optional() }).optional(),
    patente: Patente.optional(),
    patenteCarro: Patente.optional(),
    fechaSalida: Fecha.optional(),
    horaSalida: Hora.optional(),
    sinDato: z.array(z.enum(['transportista', 'choferRut', 'choferNombre', 'patente', 'fechaSalida'])).max(5).default([]),
  })
  .superRefine((t, ctx) => {
    const propio = t.categoria === 'autogestionado';
    const error = (ruta: string, message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, path: ruta.split('.'), message });
    const datos = [
      ['transportista', 'transportista.rut', t.transportista?.rut, 'el RUT de la empresa que transporta'],
      ['choferRut', 'chofer.rut', t.chofer?.rut, 'el RUT del chofer'],
      ['choferNombre', 'chofer.nombre', t.chofer?.nombre, 'el nombre del chofer'],
      ['patente', 'patente', t.patente, 'la patente del vehículo'],
      ['fechaSalida', 'fechaSalida', t.fechaSalida, 'la fecha de salida'],
    ] as const;
    for (const [campo, ruta, valor, nombre] of datos) {
      const desconocido = t.sinDato.includes(campo);
      if (propio && desconocido) error(ruta, `Con vehículo propio hay que indicar ${nombre}`);
      else if (valor && desconocido) error(ruta, 'Indicaste el dato y también que no lo sabes: deja solo uno');
      else if (!valor && !desconocido) error(ruta, propio ? `Indica ${nombre}` : `Indica ${nombre} o marca que no lo sabes`);
    }
    if (t.horaSalida && !t.fechaSalida) error('horaSalida', 'La hora necesita la fecha de salida');
    if (t.fechaSalida && t.fechaSalida < hoyEnChile()) error('fechaSalida', 'La salida no puede ser anterior a hoy');
  });
