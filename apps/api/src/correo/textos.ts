import type { Q } from '../comun/db.service';
import { completar, enUnaLinea, PLANTILLAS, type TextoCorreo, type TipoDocumento } from './plantillas';

/** El texto de la empresa para un tipo de correo, o el inicial si no lo ha cambiado. */
export async function plantillaDe(q: Q, tipo: TipoDocumento): Promise<TextoCorreo> {
  const [propia] = await q<TextoCorreo>(`SELECT asunto, mensaje FROM plantillas_correo WHERE tipo = $1`, [tipo]);
  return propia ?? { asunto: PLANTILLAS[tipo].asunto, mensaje: PLANTILLAS[tipo].mensaje };
}

/** Asunto y mensaje con sus variables ya completadas. */
export async function textoDe(q: Q, tipo: TipoDocumento, variables: Record<string, string>): Promise<TextoCorreo> {
  const p = await plantillaDe(q, tipo);
  const valor = (v: string) => (Object.hasOwn(variables, v) ? variables[v] : undefined);
  return { asunto: enUnaLinea(completar(p.asunto, valor)).slice(0, 200), mensaje: completar(p.mensaje, valor).slice(0, 5000) };
}
